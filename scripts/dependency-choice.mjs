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

export const ROUTES = ['add-loop', 'check-velocity', 'pick-another', 'benchmark', 'switch', 'keep'];

/**
 * facts: { agentWorkstream, loopFeasible, hasEvalLoop, adding, velocityChecked,
 *          maintained, fasterAltExists, benchmarked, altFaster, altCovers,
 *          namedReasonToKeep }  (altFaster: faster or measurably better)
 *   add-loop        an agent-run workstream with no eval/RSI/memory loop where
 *                   one is feasible: build the loop
 *   check-velocity  adding a dependency with no maintenance/velocity check
 *   pick-another    the pick is unmaintained or slow-moving, with no named reason
 *   benchmark       a faster drop-in exists and nobody measured it on our work
 *   switch          the drop-in measured faster and covers what we use: switch
 *                   now (canon/FLIP-THE-SWITCH.md)
 *   keep            ours is fastest, the alternative misses something we use,
 *                   or there is a named reason other than "we already have it"
 */
export function decide(facts) {
  if (facts.agentWorkstream && facts.loopFeasible && !facts.hasEvalLoop) return 'add-loop';
  if (facts.adding && !facts.velocityChecked) return 'check-velocity';
  if (facts.adding && !facts.maintained && !facts.namedReasonToKeep) return 'pick-another';
  if (facts.fasterAltExists && !facts.benchmarked) return 'benchmark';
  if (facts.fasterAltExists && facts.altFaster && facts.altCovers && !facts.namedReasonToKeep) return 'switch';
  return 'keep';
}

const FAMILIARITY = /\b(already (have|use|using|in place|knows?)|familiar|we know (it|this)|everyone knows|incumbent|what we (have|use)|team (already )?knows|habit|it works fine)\b/i;
const DATED = /^\d{4}-\d{2}(-\d{2})?$/;

/**
 * choice: { kind: 'add'|'keep'|'workstream', dependency, velocity: { lastRelease,
 *           activity }, pipelineStep, latency: { msPerRun }, alternatives:
 *           [{ name, benchmarked, msPerRun, better, covers }], ours: { msPerRun },
 *           reason, loop: { evals, rsi, memory }, loopFeasible }
 */
export function choiceGaps(choice) {
  const gaps = [];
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
