import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { report, formatReport, loadBudget, validateSnapshot } from '../lib/agent-budget.mjs';
import { monthlyDrift, runCost, withinGoalBudget } from '../lib/run-cost.mjs';

test('one window of external usage affects outcomes, shares and daily admission', () => {
  const externalHits = [{ provider: 'capy', unit: 'overage-machine-hour-4gb', count: 30 }];
  const r = report({
    loops: [
      { id: 'one', costUsd: 10, costUsdStart: 5, externalHits, outcomes: 2 },
      { id: 'two', costUsd: 2, outcomes: 1 },
    ],
  });
  assert.equal(r.totalSpend, 10);
  assert.equal(r.loops[0].spendShare, 0.8);
  assert.equal(r.loops[0].costPerOutcome, 4);
  assert.equal(withinGoalBudget([runCost(0.5, [])], runCost(0.5, [])), true);
  assert.equal(withinGoalBudget([runCost(0.5, [])], runCost(0.5, externalHits)), false);
});

test('unknown prices never look free, mocked calls and test mode do', () => {
  const hit = { provider: 'acrcloud', unit: 'recognition', count: 3 };
  const cost = runCost(5, [
    { ...hit, mocked: true },
    { provider: 'stripe-test', unit: 'request', count: 1 },
  ]);
  assert.equal(cost.totalUsd, 5);
  assert.equal(cost.items[0].mocked, true);
  const r = report({ loops: [{ id: 'one', costUsd: 5, outcomes: 2, externalHits: [hit] }] });
  assert.equal(r.totalSpend, null);
  assert.equal(r.knownUsd, 5);
  assert.equal(r.loops[0].costPerOutcome, null);
  assert.match(formatReport(r), /unknown-price/);
  assert.equal(withinGoalBudget([], runCost(0, [hit])), false);
  assert.throws(() => runCost(0, [{ ...hit, count: -1 }]));
  assert.throws(() => runCost(0, [{ ...hit, mocked: 'false' }]));
});

test('reconcile matching metered amounts, excluding mocks and inference', () => {
  const hit = { provider: 'capy', unit: 'overage-machine-hour-4gb', count: 12 };
  const records = [runCost(10, [hit, { ...hit, mocked: true }])];
  assert.equal(monthlyDrift(records, { capy: 1 })[0].needsFix, false);
  assert.equal(monthlyDrift(records, { capy: 0.99 })[0].needsFix, true);
  assert.equal(monthlyDrift(records, { capy: 0 })[0].needsFix, true);
  assert.equal(monthlyDrift(records, {})[0].needsFix, null);
});

const budget = { restartFraction: 0.4, defaultWeeklyShare: 0.3, noopWakeShareFlag: 0.25, budgets: {} };

test('restart threshold is a fraction of each session window, not a fixed count', () => {
  const r = report(
    {
      loops: [
        { id: 'small', costUsd: 10, contextUsed: 210_000, contextWindow: 500_000, outcomes: 1 },
        { id: 'big', costUsd: 10, contextUsed: 210_000, contextWindow: 1_000_000, outcomes: 1 },
      ],
    },
    budget,
  );
  const byId = Object.fromEntries(r.loops.map((l) => [l.id, l]));
  assert.ok(byId.small.flags.includes('restart-from-notes'));
  assert.ok(!byId.big.flags.includes('restart-from-notes'));
});

test('over share: efficient loops keep the budget, the rest get a review', () => {
  const r = report(
    {
      loops: [
        { id: 'efficient', costUsd: 60, outcomes: 6 },
        { id: 'wasteful', costUsd: 60, outcomes: 1 },
        { id: 'mid', costUsd: 20, outcomes: 1 },
        { id: 'small', costUsd: 10, outcomes: 1 },
      ],
    },
    budget,
  );
  const byId = Object.fromEntries(r.loops.map((l) => [l.id, l]));
  assert.ok(byId.efficient.flags.includes('over-share-claimed'));
  assert.ok(byId.wasteful.flags.includes('over-share-review'));
  assert.deepEqual(byId.small.flags, []);
});

test('spend covers the window from costUsdStart, and zero outcomes is never efficient', () => {
  const r = report(
    {
      loops: [
        { id: 'idle', costUsd: 500, costUsdStart: 400, outcomes: 0 },
        { id: 'other', costUsd: 50, costUsdStart: 0, outcomes: 2 },
      ],
    },
    budget,
  );
  const idle = r.loops.find((l) => l.id === 'idle');
  assert.equal(idle.spend, 100);
  assert.equal(idle.costPerOutcome, Infinity);
  assert.ok(idle.flags.includes('over-share-review'));
});

test('no-op wakes and missing outcome metrics are flagged', () => {
  const r = report({ loops: [{ id: 'a', costUsd: 1, wakes: 10, noopWakes: 9 }] }, budget);
  assert.ok(r.loops[0].flags.includes('noop-wakes'));
  assert.ok(r.loops[0].flags.includes('no-outcome-metric'));
});

test('a per-loop budget entry overrides the default share', () => {
  const r = report(
    {
      loops: [
        { id: 'cert', costUsd: 90, outcomes: 1 },
        { id: 'b', costUsd: 10, outcomes: 1 },
      ],
    },
    { ...budget, budgets: { cert: 0.95 } },
  );
  assert.deepEqual(r.loops.find((l) => l.id === 'cert').flags, []);
});

test('malformed snapshots fail loud', () => {
  assert.deepEqual(validateSnapshot({}), ['loops must be an array']);
  assert.throws(() => report({ loops: [{ id: 'x' }] }, budget), /costUsd must be a number/);
  const dir = mkdtempSync(join(tmpdir(), 'agent-budget-'));
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, JSON.stringify({ loops: [{ costUsd: 'x' }] }));
  const run = spawnSync(process.execPath, ['lib/agent-budget.mjs', 'report', bad], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  const good = join(dir, 'good.json');
  writeFileSync(good, JSON.stringify({ loops: [{ id: 'a', title: 'Loop A', costUsd: 5, outcomes: 1 }] }));
  const ok = spawnSync(process.execPath, ['lib/agent-budget.mjs', 'report', good], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /Loop A: 100% \(\$5\), \$5\/outcome/);
});

test('canon json and doc agree', () => {
  const canon = loadBudget();
  const doc = readFileSync(new URL('../canon/AGENT-BUDGET.md', import.meta.url), 'utf8');
  assert.equal(canon.doc, 'canon/AGENT-BUDGET.md');
  assert.ok(canon.restartFraction > 0 && canon.restartFraction < 1);
  assert.ok(canon.defaultWeeklyShare > 0 && canon.defaultWeeklyShare <= 1);
  for (const key of ['restartFraction', 'defaultWeeklyShare', 'handoffMaxBytes', 'lastTuned', 'budgets']) {
    assert.ok(doc.includes(key), `AGENT-BUDGET.md names ${key}`);
  }
  for (const flag of [
    'restart-from-notes',
    'over-share-review',
    'over-share-claimed',
    'noop-wakes',
    'no-outcome-metric',
  ]) {
    assert.ok(doc.includes(flag), `AGENT-BUDGET.md names ${flag}`);
  }
  const company = readFileSync(new URL('../canon/COMPANY.md', import.meta.url), 'utf8');
  assert.ok(company.includes('canon/AGENT-BUDGET.md'), 'COMPANY.md points every agent at the budget');
});

test('formatReport lists loops by spend', () => {
  const text = formatReport(
    report(
      {
        loops: [
          { id: 'a', costUsd: 1 },
          { id: 'b', costUsd: 3 },
        ],
      },
      budget,
    ),
  );
  assert.ok(text.indexOf('- b:') < text.indexOf('- a:'));
});
