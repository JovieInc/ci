#!/usr/bin/env node
// Per-loop usage report against canon/agent-budget.json (canon/AGENT-BUDGET.md).
// Soft by design: it flags loops for a restart or a review, it never fails a
// build or stops a session. Thresholds are fractions of each session's own
// context window and shares of fleet spend, so they scale as models change.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runCost } from './run-cost.mjs';

const CANON = new URL('../canon/agent-budget.json', import.meta.url);

export function loadBudget(path = CANON) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function median(values) {
  const xs = values.filter((v) => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function validateSnapshot(snapshot) {
  const problems = [];
  if (!snapshot || !Array.isArray(snapshot.loops)) return ['loops must be an array'];
  snapshot.loops.forEach((loop, i) => {
    const at = `loops[${i}]`;
    if (!loop?.id) problems.push(`${at}.id missing`);
    if (num(loop?.costUsd) === null) problems.push(`${at}.costUsd must be a number`);
    if (loop?.contextUsed !== undefined && num(loop.contextUsed) === null)
      problems.push(`${at}.contextUsed must be a number`);
    if (loop?.contextWindow !== undefined && !(num(loop.contextWindow) > 0))
      problems.push(`${at}.contextWindow must be > 0`);
  });
  return problems;
}

// spend = costUsd minus costUsdStart (both lifetime counters), so one snapshot
// can cover any window. outcomes null means the loop reports no outcome yet.
export function report(snapshot, budget = loadBudget()) {
  const problems = validateSnapshot(snapshot);
  if (problems.length) throw new Error(`agent-budget: bad snapshot: ${problems.join('; ')}`);
  const rows = snapshot.loops.map((loop) => {
    const inference = Math.max(0, loop.costUsd - (num(loop.costUsdStart) ?? 0));
    const cost = runCost(inference, loop.externalHits === undefined ? [] : loop.externalHits);
    const spend = cost.totalUsd;
    const outcomes = num(loop.outcomes);
    return {
      id: loop.id,
      title: loop.title ?? loop.id,
      cost,
      spend,
      outcomes,
      costPerOutcome: outcomes === null || spend === null ? null : outcomes > 0 ? spend / outcomes : Infinity,
      contextUsed: num(loop.contextUsed),
      contextWindow: num(loop.contextWindow),
      wakes: num(loop.wakes),
      noopWakes: num(loop.noopWakes),
      share: num(loop.budgetShare) ?? num(budget.budgets?.[loop.id]) ?? budget.defaultWeeklyShare,
    };
  });
  const knownUsd = rows.reduce((sum, r) => sum + r.cost.knownUsd, 0);
  const total = rows.some((r) => r.spend === null) ? null : knownUsd;
  const fleetMedian = median(rows.map((r) => r.costPerOutcome));
  for (const r of rows) {
    r.spendShare = total === null ? null : total > 0 ? r.spend / total : 0;
    r.flags = [];
    if (r.spend === null) r.flags.push('unknown-price');
    if (
      r.contextUsed !== null &&
      r.contextWindow !== null &&
      r.contextUsed >= budget.restartFraction * r.contextWindow
    ) {
      r.flags.push('restart-from-notes');
    }
    if (r.spendShare > r.share) {
      // Over its share: it keeps the budget when it ships at or below the fleet's cost per outcome.
      const efficient = r.costPerOutcome !== null && fleetMedian !== null && r.costPerOutcome <= fleetMedian;
      r.flags.push(efficient ? 'over-share-claimed' : 'over-share-review');
    }
    if (r.outcomes === null) r.flags.push('no-outcome-metric');
    if (r.wakes && r.noopWakes !== null && r.noopWakes / r.wakes > budget.noopWakeShareFlag) r.flags.push('noop-wakes');
  }
  rows.sort((a, b) => b.cost.knownUsd - a.cost.knownUsd);
  return {
    window: snapshot.window ?? null,
    knownUsd,
    totalSpend: total,
    fleetCostPerOutcome: fleetMedian,
    loops: rows,
  };
}

const pct = (x) => (x === null ? 'unknown share' : `${Math.round(x * 100)}%`);
const money = (x) => (x === null ? 'unknown' : `$${Number(x.toFixed(9))}`);
const kTokens = (x) => (x === null ? '-' : `${Math.round(x / 1000)}K`);

export function formatReport(r) {
  const span = r.window ? ` ${r.window.from} to ${r.window.to}` : '';
  const lines = [`Agent usage${span}: ${money(r.totalSpend)} inference + external API usage`];
  for (const l of r.loops) {
    const cpo =
      l.costPerOutcome === null
        ? l.spend === null
          ? 'unknown cost'
          : 'no outcome metric'
        : l.costPerOutcome === Infinity
          ? 'no outcomes yet'
          : `${money(l.costPerOutcome)}/outcome`;
    const flags = l.flags.length ? `, ${l.flags.join(', ')}` : '';
    lines.push(
      `- ${l.title}: ${pct(l.spendShare)} (${money(l.spend)}), ${cpo}, context ${kTokens(l.contextUsed)}/${kTokens(l.contextWindow)}${flags}`,
    );
  }
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd !== 'report' || !file) {
    process.stderr.write('usage: node lib/agent-budget.mjs report <snapshot.json> [--json]\n');
    process.exit(2);
  }
  try {
    const r = report(JSON.parse(readFileSync(file, 'utf8')));
    process.stdout.write(`${process.argv.includes('--json') ? JSON.stringify(r, null, 2) : formatReport(r)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
}
