import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decide, experimentGaps, registryGaps } from '../scripts/offer-gate.mjs';
import { evalRule } from '../scripts/doctrine-loop.mjs';
import { preflight } from '../lib/preflight.mjs';

// Tim, 2026-12-19: "a strict release date for certifying that whole flow first... make this how we do it all the time."
const flow = ['landing', 'signup', 'onboarding', 'checkout', 'delivery'];
const good = { id: 'offer-v1', startedAt: '2026-12-19', certifyBy: '2026-12-23', flow, built: true, certification: { at: '2026-12-22', receipt: 'walk', steps: flow }, released: { at: '2026-12-22' }, outreach: { sent: true, timYes: true }, exit: { length: '14d', event: 'Jan 6 re-measure' } };

test('green: a record built now, certified end to end before release, outreach on Tim\'s yes', () => {
  assert.deepEqual(experimentGaps(good, '2026-12-24'), []);
});

test('deliberate red: release before whole-flow certification, a missing date, a missed date with no repair', () => {
  assert.match(experimentGaps({ ...good, certification: { at: '2026-12-21', receipt: 'walk', steps: flow.slice(0, 3) } }, '2026-12-22').join(), /covers only part of the flow[\s\S]*released before the whole flow was certified/);
  assert.match(experimentGaps({ ...good, certifyBy: undefined }, '2026-12-20').join(), /no certification date/);
  const overdue = { ...good, certification: undefined, released: undefined };
  assert.match(experimentGaps(overdue, '2026-12-25').join(), /date passed with no certification and no repair job/);
  assert.doesNotMatch(experimentGaps({ ...overdue, repair: 'JOV-1' }, '2026-12-25').join(), /no repair job/);
  assert.match(experimentGaps({ ...good, outreach: { sent: true } }, '2026-12-24').join(), /without Tim's yes/);
});

test('decide: set the date, build now, hold, repair when overdue, release when certified', () => {
  assert.equal(decide({ built: true }), 'set-date');
  assert.equal(decide({ certifyBy: 'x' }), 'build-now');
  assert.equal(decide({ certifyBy: 'x', built: true }), 'hold');
  assert.equal(decide({ certifyBy: 'x', built: true, pastCertifyBy: true }), 'repair-overdue');
  assert.equal(decide({ certifyBy: 'x', built: true, certifiedWholeFlow: true }), 'release');
});

test('ratchet: experiments started before 2026-12-19 are not reopened', () => {
  const old = { id: 'old', startedAt: '2026-11-01' };
  assert.deepEqual(registryGaps([old], '2026-12-24'), []);
  assert.ok(registryGaps([{ id: 'new', startedAt: '2026-12-20' }], '2026-12-24').every((g) => g.startsWith('new: ')));
});

test('offer-release-gate doctrine eval: 100% first try and every red record caught', async () => {
  const r = await evalRule('offer-release-gate');
  assert.equal(r.firstTry.rate, 1, JSON.stringify(r.misses));
  assert.equal(r.caught.rate, 1);
  assert.ok(r.caught.total >= 8);
});

test('pre-flight surfaces the gate on an offer experiment; canon points at it', () => {
  const r = preflight('Start the first offer experiment for unhappy MusicFetch customers with its own landing page');
  assert.ok(r.kinds.includes('offer-experiment'));
  assert.ok(r.answers.some((a) => a.id === 'offer-release-gate'));
  assert.match(readFileSync('canon/COMPANY.md', 'utf8'), /Offer release gate: `canon\/OFFER-RELEASE-GATE\.md` \(applies in full\)/);
  assert.match(readFileSync('canon/AUTOMATION.md', 'utf8'), /canon\/OFFER-RELEASE-GATE\.md/);
});
