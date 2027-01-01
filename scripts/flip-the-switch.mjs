#!/usr/bin/env node
// Flip the switch (canon/FLIP-THE-SWITCH.md). decide(facts) routes a change;
// planGaps(plan) says what a rollout plan gets wrong; rolloutTextGaps(text)
// checks a plan or PR body in prose (used by guard pre-scale-rollout).
//
//   lint "<plan text>"   print the gaps for a plan written as prose
//
// Plans and their results are data: they go to the issue or PR, never here.
import { fileURLToPath } from 'node:url';

/** Paying customers below which user impact is no reason to go slow. */
export const PRE_SCALE_CUSTOMERS = 10;
export const ROUTES = ['flip-now', 'phase', 'measure-first', 'reserved'];

/**
 * facts: { reserved, measuredBetter, materialImprovement, payingCustomers,
 *          realUsersAtRisk }
 *   reserved       outbound to customers, production data, spend or security:
 *                  those rules decide, not this one
 *   flip-now       measured better, or a material improvement before about 10
 *                  paying customers: turn it on whole and fix forward
 *   phase          10+ paying customers whose use this could break: a phased
 *                  rollout that names them is fine
 *   measure-first  not shown better yet and no material gain: measure it
 */
export function decide(facts) {
  if (facts.reserved) return 'reserved';
  const scaled = (facts.payingCustomers ?? 0) >= PRE_SCALE_CUSTOMERS;
  if (scaled && facts.realUsersAtRisk && (facts.measuredBetter || facts.materialImprovement)) return 'phase';
  if (facts.measuredBetter) return 'flip-now';
  if (facts.materialImprovement && !scaled) return 'flip-now';
  return 'measure-first';
}

/**
 * plan: { measuredBetter, state: 'on'|'off'|'phased', phases, waitingOn,
 *         citesUserImpact, users: { payingCustomers, source } }
 */
export function planGaps(plan) {
  const gaps = [];
  const paying = plan.users?.payingCustomers;
  if (plan.measuredBetter && plan.state === 'off') gaps.push(`verified win left off${plan.waitingOn ? ` (waiting on ${plan.waitingOn})` : ''}: turn it on now`);
  if (plan.citesUserImpact && !(typeof paying === 'number' && plan.users?.source)) gaps.push('cites impact to users without checking who the users are (paying customers and the source)');
  if (plan.state === 'phased' && (plan.phases ?? 2) > 1 && !(typeof paying === 'number' && paying >= PRE_SCALE_CUSTOMERS)) gaps.push(`phased rollout with fewer than ${PRE_SCALE_CUSTOMERS} paying customers at risk: ship it whole and fix forward`);
  return gaps;
}

const PHASED = /\b(phased? (rollout|crossover|migration|plan)|phase \d+ of \d+|roll(ed|ing)? (it )?out (gradually|slowly|in (phases|stages|waves))|gradual(ly)? (rollout|exposure|ramp)|ramp (it )?up (to|over)|percentage rollout|\d+% (of users|rollout|cohort)|one (pr|change) (a|per) day|over (the next )?\d+ (prs|days|weeks)|split (it |this )?into \d+ prs|wait (for|on) (approval|sign-?off|tim) (to|before) (turn|enabl|flip))/i;
const USERS_NAMED = /\busers at risk\s*:\s*(\d+)/i;
const LEFT_OFF = /\b(measured|verified|proven|benchmarked)\b.{0,80}\b(leave|left|keep|kept|stay(s|ed)?)\b.{0,20}\b(off|disabled|behind a flag)\b|\b(leave|left|keep|kept)\b.{0,40}\boff\b.{0,40}\buntil\b.{0,40}\b(approv|sign-?off|tim|someone)/i;

/** Gaps in a plan or PR body written as prose. */
export function rolloutTextGaps(text) {
  // Inline code and hyphenated ids (class names like verified-win-left-off) are not plans.
  const t = String(text ?? '').replace(/`[^`]*`/g, ' ').replace(/\b\w+(?:-\w+){2,}\b/g, ' ').replace(/\s+/g, ' ');
  const gaps = [];
  if (LEFT_OFF.test(t)) gaps.push('verified win left off: turn it on now');
  if (PHASED.test(t)) {
    const named = t.match(USERS_NAMED);
    if (!named || Number(named[1]) < PRE_SCALE_CUSTOMERS) gaps.push(`phased rollout without "Users at risk: <paying customers>" of ${PRE_SCALE_CUSTOMERS} or more: ship it whole and fix forward (canon/FLIP-THE-SWITCH.md)`);
  }
  return gaps;
}

/** Doctrine-loop red check: a prose plan or a structured one. */
export const redGaps = (red) => (red.text ? rolloutTextGaps(red.text) : planGaps(red.record));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'lint' && rest.length) {
    const gaps = rolloutTextGaps(rest.join(' '));
    process.stdout.write(JSON.stringify({ gaps }) + '\n');
    process.exitCode = gaps.length ? 1 : 0;
  } else {
    process.stderr.write('usage: flip-the-switch.mjs lint "<plan text>"\n');
    process.exitCode = 2;
  }
}
