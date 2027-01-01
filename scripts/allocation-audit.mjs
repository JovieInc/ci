#!/usr/bin/env node
// Resource-allocation audit (canon/ALLOCATION-AUDIT.md).
//
// A re-allocation call moves agents, money, Tim's attention, vendors or
// go-to-market effort from one use to another. decide(facts) routes a call;
// callGaps(call) says what a call is missing before it can be ranked.
//
//   route <call.json>   print the route and gaps for one call
//
// Calls and audit runs are data: they go to the Strategy captain's issue and
// the Ovie inbox, never into this repo.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const RESOURCES = ['agents', 'money', 'tim', 'vendors', 'gtm', 'credits'];
export const KINDS = ['shift', 'start', 'stop', 'keep'];
export const ROUTES = ['ship', 'tim-inbox', 'drop'];

/**
 * facts: { evidence (count of sourced, dated items), spendsBeyondIncluded,
 *          outbound, taste, cancelsPaidService }
 *   drop       no evidence: a hunch is not a call
 *   tim-inbox  spends past included limits, reaches real people, is a taste
 *              call, or cancels a paid service: Tim says yes in the Ovie inbox
 *   ship       a correctness call inside what is already paid for: the owning
 *              captain ships it as a PR or a Linear change
 */
export function decide(facts) {
  if (!(facts.evidence > 0)) return 'drop';
  if (facts.spendsBeyondIncluded || facts.outbound || facts.taste || facts.cancelsPaidService) return 'tim-inbox';
  return 'ship';
}

const DATED = /^\d{4}-\d{2}-\d{2}/;

/** What a call needs before it is ranked. */
export function callGaps(call) {
  const gaps = [];
  if (!KINDS.includes(call.kind)) gaps.push(`kind must be one of ${KINDS.join(', ')}`);
  if (!RESOURCES.includes(call.resource)) gaps.push(`resource must be one of ${RESOURCES.join(', ')}`);
  const ev = call.evidence ?? [];
  if (!ev.length) gaps.push('no evidence');
  for (const e of ev) if (!e.source || !DATED.test(e.date ?? '')) gaps.push('evidence needs a source and a date');
  if (!call.gain?.metric || typeof call.gain?.delta !== 'number') gaps.push('gain needs a metric and a numeric delta');
  if (!call.cost || typeof call.cost.usdPerMonth !== 'number') gaps.push('cost needs usdPerMonth (0 when inside included limits)');
  if (!call.test) gaps.push('no cheapest test');
  if (!call.exit?.length || !call.exit?.event) gaps.push('exit plan needs a length and an end event');
  if (call.route && call.facts && call.route !== decide(call.facts)) gaps.push(`route ${call.route} does not match decide() = ${decide(call.facts)}`);
  return gaps;
}

/** Doctrine-loop red check. */
export const redGaps = (red) => callGaps(red.record);

/** Rank calls that have no gaps: expected gain per dollar, then gain. */
export function rank(calls) {
  return calls
    .filter((c) => !callGaps(c).length && decide(c.facts ?? {}) !== 'drop')
    .map((c) => ({ ...c, score: c.gain.delta / Math.max(1, c.cost.usdPerMonth) }))
    .sort((a, b) => b.score - a.score || b.gain.delta - a.gain.delta);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd !== 'route' || !file) { console.error('usage: allocation-audit.mjs route <call.json>'); process.exit(64); }
  const call = JSON.parse(readFileSync(file, 'utf8'));
  const gaps = callGaps(call);
  console.log(JSON.stringify({ route: decide(call.facts ?? {}), gaps }, null, 2));
  process.exit(gaps.length ? 1 : 0);
}
