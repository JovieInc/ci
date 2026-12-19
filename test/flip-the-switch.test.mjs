import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decide, planGaps, rolloutTextGaps } from '../scripts/flip-the-switch.mjs';
import { run } from '../guards/plugins/pre-scale-rollout.mjs';
import { evalRule } from '../scripts/doctrine-loop.mjs';
import { preflight } from '../lib/preflight.mjs';
import { classifyAsk } from '../lib/tim-ask.mjs';

// Tim, 2026-12-19: "once we confirm that it's superior to the thing we have, just fucking flip the switch."
test('deliberate red: a verified win left off, and a slow phased rollout with no real users', () => {
  assert.deepEqual(rolloutTextGaps('The build cache measured three minutes faster per PR; we will leave it off until Tim signs off.'), ['verified win left off: turn it on now']);
  assert.match(rolloutTextGaps('Split this into 50 PRs that ship one a day, then roll it out gradually to users.').join(), /phased rollout/);
  assert.match(rolloutTextGaps('Phase 1 of 4 exposes 10% of users. Users at risk: 2.').join(), /phased rollout/);
  assert.deepEqual(planGaps({ measuredBetter: true, state: 'off', waitingOn: 'Tim' }), ['verified win left off (waiting on Tim): turn it on now']);
  assert.match(planGaps({ state: 'on', citesUserImpact: true }).join(), /without checking who the users are/);
});

test('green: shipping whole, and a phased plan that protects 10+ named paying customers', () => {
  for (const ok of [
    'Turn on the remote build cache for every PR; it measured three minutes faster.',
    'Ship the onboarding rewrite whole and fix forward.',
    'Phase 1 of 3 exposes 25% of customers. Users at risk: 40 (Stripe, Dec 19).',
    'Class: verified-win-left-off, pre-scale-phased-rollout.',
    'Run `node scripts/flip-the-switch.mjs lint "leave it off until Tim approves"` to check.',
  ]) assert.deepEqual(rolloutTextGaps(ok), [], ok);
  assert.deepEqual(planGaps({ state: 'phased', phases: 3, citesUserImpact: true, users: { payingCustomers: 40, source: 'Stripe' } }), []);
});

test('decide: flip-now pre-scale, phase only for 10+ customers at risk, reserved untouched', () => {
  assert.equal(decide({ measuredBetter: true, payingCustomers: 0 }), 'flip-now');
  assert.equal(decide({ materialImprovement: true, payingCustomers: 3, realUsersAtRisk: true }), 'flip-now');
  assert.equal(decide({ measuredBetter: true, payingCustomers: 40, realUsersAtRisk: true }), 'phase');
  assert.equal(decide({ payingCustomers: 0 }), 'measure-first');
  assert.equal(decide({ reserved: true, measuredBetter: true }), 'reserved');
});

test('guard pre-scale-rollout reads only the PR body and skips outside a PR', async () => {
  assert.deepEqual((await run({ body: '' })).fails, []);
  assert.equal((await run({ body: 'Roll it out gradually over 5 PRs.' })).fails.length, 1);
  assert.deepEqual((await run({ body: '<!-- phase 1 of 4 template -->\nShip it whole.' })).fails, []);
  const reg = JSON.parse(readFileSync('canon/guards.json', 'utf8')).guards.find((g) => g.id === 'pre-scale-rollout');
  assert.equal(reg.mode, 'shadow');
});

test('flip-the-switch doctrine eval: 100% first try and every red record caught', async () => {
  const r = await evalRule('flip-the-switch');
  assert.equal(r.firstTry.rate, 1, JSON.stringify(r.misses));
  assert.equal(r.caught.rate, 1);
  assert.ok(r.caught.total >= 8);
});

test('asking Tim to turn on a measured win is automated; pre-flight surfaces the rule', () => {
  assert.deepEqual(classifyAsk('Should I turn on the build cache now that it measured 3 minutes faster?'), { verdict: 'automated', class: 'proven-switch' });
  assert.equal(classifyAsk('Should we upgrade the Vercel plan?').class, 'money');
  const r = preflight('The remote build cache measured faster; plan a gradual rollout to turn it on');
  assert.ok(r.kinds.includes('rollout'));
  assert.ok(r.answers.some((a) => a.id === 'flip-proven-switch'));
});

test('AUTOMATION.md and COMPANY.md point at FLIP-THE-SWITCH.md and leave reserved rules alone', () => {
  const doc = readFileSync('canon/FLIP-THE-SWITCH.md', 'utf8');
  assert.match(doc, /Nothing here loosens outbound to customers, production data, spending or\s+security/);
  assert.match(readFileSync('canon/AUTOMATION.md', 'utf8'), /`proven-switch`/);
  assert.match(readFileSync('canon/COMPANY.md', 'utf8'), /Flip the switch: `canon\/FLIP-THE-SWITCH\.md` \(applies in full\)/);
});
