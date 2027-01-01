import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { lintTimMessage, spendAskGaps } from '../lib/tim-ask.mjs';
import { autonomy, callGaps, decide, validateRegistry } from '../scripts/spend-ask.mjs';
import { evalRule } from '../scripts/doctrine-loop.mjs';
import { preflight } from '../lib/preflight.mjs';

// Tim, 2026-12-19: "make that company wide because we're very bad at that."
test('deliberate red: the real failure, a projection then "see what it costs"', () => {
  const gaps = spendAskGaps('Projected about $1,000 for faster CI runners. Should we do Y and see what it costs?');
  for (const g of ['spend-see-what-it-costs', 'spend-no-budget', 'spend-no-recommendation']) assert.ok(gaps.includes(g), g);
  assert.ok(lintTimMessage('Approve the $40 charge? It covers one month of the error tracker.').includes('spend-no-recommendation'));
  assert.deepEqual(spendAskGaps('Should we upgrade the Vercel plan for $150/mo, capped at $150? We recommend yes.'), ['spend-no-value-case']);
});

test('deliberate red: renting compute without the owned-machine check', () => {
  assert.deepEqual(
    spendAskGaps('Approve renting two hosted macOS runners at about $300/mo, capped at $350? We recommend yes because iOS ships 3x faster.'),
    ['spend-owned-first'],
  );
});

test('green: a complete ask, and asks that are not spend asks', () => {
  for (const ok of [
    'Approve $40/mo for the error tracker, capped at $40? We recommend yes because it catches signup crashes before users do.',
    'Approve renting a hosted macOS runner at about $300/mo, capped at $350? We recommend yes: our own Macs show 6h a day of queue wait, and it pays back in faster iOS ships.',
    'Can we run the evals on our prepaid tokens?',
    'Design A or B? A tested better on mobile.',
    'Shipped the signup fix; it cost $0 inside the plan.',
    'OK to email the ten pilot artists this draft?',
  ]) assert.deepEqual(spendAskGaps(ok), [], ok);
});

test('decide routes included, owned-first, reshape and ask-tim', () => {
  assert.equal(decide({ insideIncluded: true }), 'no-ask');
  assert.equal(decide({ classAutonomous: true, withinClassBudget: true }), 'no-ask');
  assert.equal(decide({ rentsCompute: true, projection: true, budget: true, recommendation: true, valueCase: true }), 'own-first');
  assert.equal(decide({ projection: true }), 'reshape');
  assert.equal(decide({ projection: true, budget: true, recommendation: true, valueCase: true }), 'ask-tim');
});

test('callGaps: a complete structured ask has none; a cap below the projection is a gap', () => {
  const ask = { class: 'ci-runners', projection: { usd: 300, period: 'month' }, budget: { capUsd: 350, atCap: 'fall back to owned Macs' }, recommendation: 'yes', valueCase: 'iOS ships faster', rentsCompute: true, owned: { measured: true, metric: 'queue wait 6h/day on owned Macs' } };
  assert.deepEqual(callGaps(ask), []);
  assert.deepEqual(callGaps({ ...ask, budget: { capUsd: 100, atCap: 'pause' } }), ['budget cap is below the projection']);
});

test('autonomy: a class is proposed only after enough decided asks where our call matched Tim', () => {
  const policy = { bar: { minDecided: 10, minAgreement: 0.9, recentMustAgree: 5 }, states: ['asking', 'autonomous'], classes: [] };
  const rec = (i, answer = 'yes') => ({ class: 'gateway-topup', recommendation: 'yes', answer, at: `2026-12-${String(i + 1).padStart(2, '0')}` });
  const ten = Array.from({ length: 10 }, (_, i) => rec(i));
  assert.equal(autonomy(ten, policy)[0].propose, true);
  assert.equal(autonomy(ten.slice(0, 9), policy)[0].propose, false, 'too few decided');
  assert.equal(autonomy([...ten.slice(0, 9), rec(9, 'no')], policy)[0].propose, false, 'latest call disagreed');
  assert.equal(autonomy(ten, { ...policy, classes: [{ id: 'gateway-topup', state: 'autonomous' }] })[0].propose, false, 'already granted');
});

test('spend-autonomy registry validates; deliberate red catches a weak bar and an unbudgeted grant', () => {
  assert.deepEqual(validateRegistry(), []);
  const bad = { bar: { minDecided: 2, minAgreement: 0.5, recentMustAgree: 9 }, states: ['asking', 'autonomous'], classes: [{ id: 'x', state: 'autonomous', date: '2026-12-19', words: 'ok' }] };
  const errors = validateRegistry(bad).join('\n');
  for (const want of ['minDecided', 'minAgreement', 'recentMustAgree', 'budgetUsdPerMonth']) assert.match(errors, new RegExp(want));
});

test('spend-ask doctrine eval: 100% first try and every red record caught', async () => {
  const r = await evalRule('spend-ask');
  assert.equal(r.firstTry.rate, 1, JSON.stringify(r.misses));
  assert.equal(r.caught.rate, 1);
  assert.ok(r.caught.total >= 8);
});

test('pre-flight surfaces the rule on a spend ask', () => {
  const r = preflight('Rent bigger CI runners so typecheck gets under 10 seconds');
  assert.ok(r.kinds.includes('spend'));
  assert.ok(r.answers.some((a) => a.id === 'spend-ask-answered'));
  assert.ok(r.checks.some((c) => c.includes('canon/SPEND-ASKS.md')));
});

test('CLI --lint exits 1 on an unanswered spend ask and names SPEND-ASKS', () => {
  const out = spawnSync(process.execPath, ['lib/tim-ask.mjs', '--lint', 'Projected about $1,000. Should we do it and see what it costs?'], { encoding: 'utf8' });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /canon\/SPEND-ASKS\.md/);
});

test('AUTOMATION.md and COMPANY.md point at SPEND-ASKS.md', () => {
  assert.match(readFileSync('canon/AUTOMATION.md', 'utf8'), /canon\/SPEND-ASKS\.md/);
  assert.match(readFileSync('canon/COMPANY.md', 'utf8'), /Spend asks: `canon\/SPEND-ASKS\.md` \(applies in full\)/);
});
