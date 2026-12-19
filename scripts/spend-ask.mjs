#!/usr/bin/env node
// Spend asks (canon/SPEND-ASKS.md). decide(facts) routes a proposed spend;
// callGaps(ask) says what a structured spend ask is missing before it goes to
// Tim; autonomy(records) says which spend classes have earned a thumbs up or
// down to stop asking. Free-text asks are checked by lib/tim-ask.mjs --lint.
//
//   check <ask.json>          print the route and gaps for one ask
//   autonomy <records.jsonl>  print each class's standing against the bar
//
// Ask records and autonomy runs are data: they go to the runtime store (Ovie
// spend cards) and the loop issue, never into this repo.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spendAskGaps } from '../lib/tim-ask.mjs';

export const ROUTES = ['no-ask', 'own-first', 'reshape', 'ask-tim'];
const POLICY = new URL('../canon/spend-autonomy.json', import.meta.url);
export const loadPolicy = (path = POLICY) => JSON.parse(readFileSync(path, 'utf8'));

/**
 * facts: { insideIncluded, classAutonomous, withinClassBudget, rentsCompute,
 *          ownedMeasured, rentingPaysMetric, projection, budget,
 *          recommendation, valueCase }
 *   no-ask     inside what is already bought, or a class Tim made autonomous
 *              and inside its budget: agents proceed and report
 *   own-first  rents or buys compute before owned machines were measured and
 *              a metric shows renting pays: run on what we own
 *   reshape    asks Tim without projection, budget, recommendation and value
 *              case (including "do Y and see what it costs"): fix it first
 *   ask-tim    a complete ask: send it once
 */
export function decide(facts) {
  if (facts.insideIncluded) return 'no-ask';
  if (facts.classAutonomous && facts.withinClassBudget) return 'no-ask';
  if (facts.rentsCompute && !(facts.ownedMeasured && facts.rentingPaysMetric)) return 'own-first';
  if (!(facts.projection && facts.budget && facts.recommendation && facts.valueCase)) return 'reshape';
  return 'ask-tim';
}

const PERIODS = ['one-time', 'day', 'week', 'month', 'year'];

/** What a structured spend ask needs before it goes to Tim. */
export function callGaps(ask) {
  const gaps = [];
  if (!ask.class) gaps.push('no spend class');
  const p = ask.projection ?? {};
  if (typeof p.usd !== 'number' || !PERIODS.includes(p.period)) gaps.push(`projection needs usd and a period (${PERIODS.join(', ')})`);
  const b = ask.budget ?? {};
  if (typeof b.capUsd !== 'number' || !b.atCap) gaps.push('budget needs capUsd and what happens at the cap');
  else if (typeof p.usd === 'number' && b.capUsd < p.usd) gaps.push('budget cap is below the projection');
  if (!['yes', 'no'].includes(ask.recommendation)) gaps.push('recommendation must be yes or no');
  if (!ask.valueCase) gaps.push('no value case');
  if (ask.seeWhatItCosts) gaps.push('never "do Y and see what it costs"');
  if (ask.rentsCompute && !(ask.owned?.measured && ask.owned?.metric)) gaps.push('renting compute needs the owned-machine measurement and the metric that says renting pays');
  return gaps;
}

/** Doctrine-loop red check: a free-text ask or a structured one. */
export const redGaps = (red) => (red.text ? spendAskGaps(red.text) : callGaps(red.record));

/**
 * records: [{ class, recommendation: 'yes'|'no', answer: 'yes'|'no', at }]
 * Returns one row per class: decided, agreement, state, and propose (send Tim
 * one thumbs up or down to stop asking on this class).
 */
export function autonomy(records, policy = loadPolicy()) {
  const { minDecided, minAgreement, recentMustAgree } = policy.bar;
  const granted = new Map(policy.classes.map((c) => [c.id, c.state]));
  const byClass = new Map();
  for (const r of records) {
    if (!r.class || !['yes', 'no'].includes(r.answer) || !['yes', 'no'].includes(r.recommendation)) continue;
    if (!byClass.has(r.class)) byClass.set(r.class, []);
    byClass.get(r.class).push(r);
  }
  return [...byClass].map(([id, rows]) => {
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const agree = rows.filter((r) => r.recommendation === r.answer).length;
    const agreement = Number((agree / rows.length).toFixed(4));
    const recent = rows.slice(-recentMustAgree);
    const recentAgree = recent.length === recentMustAgree && recent.every((r) => r.recommendation === r.answer);
    const state = granted.get(id) ?? 'asking';
    const propose = state === 'asking' && rows.length >= minDecided && agreement >= minAgreement && recentAgree;
    return { class: id, decided: rows.length, agreement, recentAgree, state, propose };
  });
}

/** Checked by scripts/doctrine-loop.mjs validate. */
export function validateRegistry(policy = loadPolicy()) {
  const errors = [];
  const bar = policy.bar ?? {};
  if (!(bar.minDecided >= 5)) errors.push('spend-autonomy: bar.minDecided must be at least 5');
  if (!(bar.minAgreement >= 0.8 && bar.minAgreement <= 1)) errors.push('spend-autonomy: bar.minAgreement must be between 0.8 and 1');
  if (!(bar.recentMustAgree >= 1 && bar.recentMustAgree <= bar.minDecided)) errors.push('spend-autonomy: bar.recentMustAgree must be between 1 and minDecided');
  for (const c of policy.classes ?? []) {
    const at = `spend-autonomy class ${c.id ?? '?'}`;
    if (!c.id) errors.push(`${at}: no id`);
    if (!policy.states.includes(c.state)) errors.push(`${at}: state must be one of ${policy.states.join(', ')}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date ?? '') || !c.words) errors.push(`${at}: needs Tim's words and an ISO date`);
    if (c.state === 'autonomous' && typeof c.budgetUsdPerMonth !== 'number') errors.push(`${at}: autonomous needs budgetUsdPerMonth`);
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'check' && file) {
    const ask = JSON.parse(readFileSync(file, 'utf8'));
    const gaps = callGaps(ask);
    process.stdout.write(JSON.stringify({ route: ask.facts ? decide(ask.facts) : null, gaps }) + '\n');
    process.exitCode = gaps.length ? 1 : 0;
  } else if (cmd === 'autonomy' && file) {
    const records = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    for (const row of autonomy(records)) process.stdout.write(JSON.stringify(row) + '\n');
  } else {
    process.stderr.write('usage: spend-ask.mjs check <ask.json> | autonomy <records.jsonl>\n');
    process.exitCode = 2;
  }
}
