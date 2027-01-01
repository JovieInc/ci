#!/usr/bin/env node
// Build where the industry accelerates us (canon/BUILD-WHERE-ACCELERATED.md).
// decide(facts) routes a dependency choice; choiceGaps(choice) says what a
// structured choice is missing; dependencyTextGaps(text) checks a PR body in
// prose (used by guard dependency-velocity).
//
//   lint "<PR body or plan>"   print the gaps for prose
//
// Choices, benchmarks and latency readings are data: they go to the PR or the
// runtime store, never here.
import { fileURLToPath } from 'node:url';

export const ROUTES = ['search-native', 'ship-fastest', 'build-now', 'probe-first', 'park-for-model', 'add-loop', 'check-velocity', 'pick-another', 'benchmark', 'switch', 'score', 'schedule', 'defer', 'keep'];

/** Share of a repeated step's build time spent looking for a native port before shipping a slow one (rule 10). */
export const NATIVE_SEARCH_SHARE = 0.2;

/** A switch that pays back within this many weeks is scheduled now, even when large. */
export const PAYBACK_WEEKS = 4;

/**
 * Weeks until a switch pays for itself: (migration + risk hours) over hours saved
 * per week (speedup fraction x planned hours per week through that step).
 * Infinity when nothing is saved or the payback lands past the planned horizon.
 */
export function paybackWeeks({ speedup, plannedHoursPerWeek, migrationHours, riskHours = 0, horizonWeeks = Infinity }) {
  const saved = speedup * plannedHoursPerWeek;
  if (!(saved > 0)) return Infinity;
  const weeks = (migrationHours + riskHours) / saved;
  return weeks > horizonWeeks ? Infinity : Number(weeks.toFixed(2));
}

/**
 * facts: { agentWorkstream, loopFeasible, hasEvalLoop, adding, velocityChecked,
 *          maintained, fasterAltExists, benchmarked, altFaster, altCovers,
 *          namedReasonToKeep, cheapBounded, unblocksRevenue, paybackWeeks }
 *          (altFaster: faster or measurably better)
 *   search-native   (implementation) a repeated step, no native port searched
 *                   yet, search budget (NATIVE_SEARCH_SHARE of build time) left
 *   ship-fastest    (implementation) ship the fastest covering implementation
 *                   found; a one-off run needs no search
 *   build-now       (work item) on or blocking the revenue path, a verified win,
 *                   value that decays, or today's model handled the probe
 *   probe-first     (work item) not yet tried with today's model: probe it,
 *                   time-boxed, before any thought of waiting
 *   park-for-model  (work item) off the revenue path, probe failed: wait on
 *                   the model-released event, re-probe on each release
 *   add-loop        an agent-run workstream with no eval/RSI/memory loop where
 *                   one is feasible: build the loop
 *   check-velocity  adding a dependency with no maintenance/velocity check
 *   pick-another    the pick is unmaintained or slow-moving, with no named reason
 *   benchmark       a faster drop-in exists and nobody measured it on our work
 *   switch          measured better, and cheap and bounded or it unblocks
 *                   revenue work: switch now (canon/FLIP-THE-SWITCH.md)
 *   score           a larger switch with no payback score yet: score it
 *   schedule        pays back within PAYBACK_WEEKS: schedule it now, even when
 *                   large, beside revenue work
 *   defer           slower payback: it waits behind revenue priorities and is
 *                   rescored on every benchmark or frontier-watch event
 *   keep            ours is fastest, the alternative misses something we use,
 *                   or there is a named reason other than "we already have it"
 */
export function decide(facts) {
  // Rule 10, move fast: repeated steps get the fastest implementation, after a bounded native search.
  if (facts.implementation) {
    if (facts.runsRepeatedly && !facts.searchedNative && !facts.searchBudgetSpent) return 'search-native';
    return 'ship-fastest';
  }
  // Rule 9, tech credit: a work item may wait for the next model only off the revenue path.
  if (facts.workItem) {
    if (facts.revenuePath || facts.blocksRevenue || facts.verifiedWin || facts.valueDecays) return 'build-now';
    if (!facts.probedToday) return 'probe-first';
    return facts.probeLanded ? 'build-now' : 'park-for-model';
  }
  if (facts.agentWorkstream && facts.loopFeasible && !facts.hasEvalLoop) return 'add-loop';
  if (facts.adding && !facts.velocityChecked) return 'check-velocity';
  if (facts.adding && !facts.maintained && !facts.namedReasonToKeep) return 'pick-another';
  if (facts.fasterAltExists && !facts.benchmarked) return 'benchmark';
  if (facts.fasterAltExists && facts.altFaster && facts.altCovers && !facts.namedReasonToKeep) {
    if (facts.cheapBounded || facts.unblocksRevenue) return 'switch';
    if (typeof facts.paybackWeeks !== 'number') return 'score';
    return facts.paybackWeeks <= PAYBACK_WEEKS ? 'schedule' : 'defer';
  }
  return 'keep';
}

const FAMILIARITY = /\b(already (have|use|using|in place|knows?)|familiar|we know (it|this)|everyone knows|incumbent|what we (have|use)|team (already )?knows|habit|it works fine)\b/i;
const DATED = /^\d{4}-\d{2}(-\d{2})?$/;

/**
 * choice: { kind: 'implementation'|'add'|'keep'|'workstream'|'migration'|'backlog'|'parked', dependency, velocity: { lastRelease,
 *           activity }, pipelineStep, latency: { msPerRun }, alternatives:
 *           [{ name, benchmarked, msPerRun, better, covers }], ours: { msPerRun },
 *           reason, loop: { evals, rsi, memory }, loopFeasible,
 *           cheapBounded, unblocksRevenue, displacesRevenueWork, paybackWeeks,
 *           items: [{ name, paybackWeeks, state }] (kind 'backlog'),
 *           revenuePath, blocksRevenue, verifiedWin, probe: { model, at, landed },
 *           trigger, releasesWaited (kind 'parked'),
 *           runsRepeatedly, buildHours, searchHours, chosen: { name, msPerRun },
 *           frontierWatch (kind 'implementation'; alternatives as above, with native) }
 */
export function choiceGaps(choice) {
  const gaps = [];
  if (choice.kind === 'implementation') implementationGaps(choice, gaps);
  if (choice.kind === 'migration' && !(choice.cheapBounded || choice.unblocksRevenue)) {
    const weeks = choice.paybackWeeks;
    if (typeof weeks !== 'number') gaps.push('larger migration without a payback score');
    else if (weeks > PAYBACK_WEEKS && choice.displacesRevenueWork) gaps.push(`tooling migration with a ${weeks}-week payback displaces revenue work: it waits behind revenue priorities`);
  }
  if (choice.kind === 'parked') {
    if (choice.revenuePath || choice.blocksRevenue) gaps.push('revenue work parked for a future model: build it now');
    if (choice.verifiedWin) gaps.push('verified win parked for a future model: turn it on now');
    if (!choice.probe?.model || !choice.probe?.at) gaps.push("parked without a probe on today's model");
    else if (choice.probe.landed) gaps.push("today's model handled the probe but the work is parked: ship it");
    if (choice.trigger !== 'model-released') gaps.push('parked without the model-released trigger');
    if ((choice.releasesWaited ?? 0) >= 2) gaps.push('parked through two model releases without re-deciding by payback');
  }
  if (choice.kind === 'backlog') {
    for (const item of choice.items ?? []) {
      if (typeof item.paybackWeeks !== 'number') gaps.push(`${item.name}: candidate switch sits unscored in the backlog`);
      else if (item.paybackWeeks <= PAYBACK_WEEKS && item.state === 'deferred') gaps.push(`${item.name}: pays back in ${item.paybackWeeks} weeks but sits in the backlog: schedule it now`);
    }
  }
  if (choice.kind === 'workstream' && choice.loopFeasible !== false) {
    const missing = ['evals', 'rsi', 'memory'].filter((k) => !choice.loop?.[k]);
    if (missing.length) gaps.push(`agent workstream without its loop (missing ${missing.join(', ')}): make it eval-backed with RSI and memory`);
  }
  const v = choice.velocity ?? {};
  if (choice.kind === 'add' && !(DATED.test(v.lastRelease ?? '') && v.activity)) gaps.push('no maintenance/velocity check (last release date and recent activity)');
  if (choice.pipelineStep && typeof choice.latency?.msPerRun !== 'number') gaps.push('agent pipeline step without per-run latency');
  const oursMs = choice.ours?.msPerRun;
  const wins = (a) => a.better === true || (typeof a.msPerRun === 'number' && typeof oursMs === 'number' && a.msPerRun < oursMs);
  const faster = (choice.alternatives ?? []).filter((a) => a.benchmarked && a.covers && wins(a));
  if (choice.kind === 'keep' && faster.length) {
    gaps.push(`keeps a measurably slower or worse tool (${faster.map((a) => a.name).join(', ')} benchmarked better): adopt it now`);
    if (FAMILIARITY.test(choice.reason ?? '')) gaps.push('"we already have it" is not a reason to keep a slower or worse tool');
  }
  return gaps;
}

function implementationGaps(c, gaps) {
  const ms = c.chosen?.msPerRun;
  const faster = (c.alternatives ?? []).filter((a) => a.benchmarked && a.covers && typeof a.msPerRun === 'number' && typeof ms === 'number' && a.msPerRun < ms);
  if (faster.length) gaps.push(`ships a slower implementation (${faster.map((a) => a.name).join(', ')} benchmarked faster on our work): use the fastest`);
  if (!c.runsRepeatedly) return;
  if (typeof ms !== 'number') gaps.push('repeated step without a per-run benchmark of the chosen implementation');
  const budget = NATIVE_SEARCH_SHARE * (c.buildHours ?? 0);
  const searched = (c.alternatives ?? []).some((a) => a.native);
  if (!searched && !c.chosen?.native && (c.searchHours ?? 0) < budget) gaps.push(`repeated step shipped without looking for a native port (Go, Rust): spend up to ${NATIVE_SEARCH_SHARE * 100}% of build time searching first`);
  if (budget > 0 && (c.searchHours ?? 0) > budget) gaps.push(`native search ran past ${NATIVE_SEARCH_SHARE * 100}% of build time: ship the fastest found and put the step on frontier watch`);
  if (!c.chosen?.native && !faster.length && !c.frontierWatch) gaps.push('slow implementation shipped without a frontier-watch entry for a native port');
}

const KEEP_FOR_FAMILIARITY = new RegExp(`\\b(keep|stay (on|with)|stick with|not switch(ing)?|leave)\\b.{0,80}${FAMILIARITY.source}`, 'i');
const SLOWER = /\b(slower|faster|ms\b|seconds?\b|latency|benchmark\w*|warm-?up|cold start)\b/i;

/** Gaps in a PR body written as prose. */
export function dependencyTextGaps(text) {
  const t = String(text ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/`[^`]*`/g, (m) => m.slice(1, -1));
  const gaps = [];
  const flat = t.replace(/\s+/g, ' ');
  if (KEEP_FOR_FAMILIARITY.test(flat) && SLOWER.test(flat)) gaps.push('keeps a slower tool because we already have it: benchmark the faster one and switch (canon/BUILD-WHERE-ACCELERATED.md)');
  const added = [...t.matchAll(/^\s*(?:[-*]\s*)?Dependency-Add:\s*(\S+)/gim)].map((m) => m[1]);
  const vetted = new Set([...t.matchAll(/^\s*(?:[-*]\s*)?Velocity:\s*(\S+)\s+\S/gim)].map((m) => m[1]));
  for (const name of added) if (!vetted.has(name)) gaps.push(`Dependency-Add: ${name} has no "Velocity: ${name} <last release>, <activity>" line`);
  return gaps;
}

/** Doctrine-loop red check: prose or a structured choice. */
export const redGaps = (red) => (red.text ? dependencyTextGaps(red.text) : choiceGaps(red.record));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'lint' && rest.length) {
    const gaps = dependencyTextGaps(rest.join(' '));
    process.stdout.write(JSON.stringify({ gaps }) + '\n');
    process.exitCode = gaps.length ? 1 : 0;
  } else {
    process.stderr.write('usage: dependency-choice.mjs lint "<PR body or plan>"\n');
    process.exitCode = 2;
  }
}
