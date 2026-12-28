import test from 'node:test';
import assert from 'node:assert/strict';
import { callGaps, decide, rank } from '../scripts/allocation-audit.mjs';

const good = (o = {}) => ({
  kind: 'shift', resource: 'agents', evidence: [{ source: 'run ledger', date: '2026-12-18' }],
  gain: { metric: 'kept PRs per day', delta: 4 }, cost: { usdPerMonth: 0 }, test: 'one lane for a week',
  exit: { length: '7d', event: 'captain review' }, facts: { evidence: 1 }, route: 'ship', ...o,
});

test('routing: correctness calls ship, spend/outbound/taste/cancel go to Tim, hunches drop', () => {
  assert.equal(decide({ evidence: 2 }), 'ship');
  assert.equal(decide({ evidence: 1, spendsBeyondIncluded: true }), 'tim-inbox');
  assert.equal(decide({ evidence: 1, outbound: true }), 'tim-inbox');
  assert.equal(decide({ evidence: 1, taste: true }), 'tim-inbox');
  assert.equal(decide({ evidence: 1, cancelsPaidService: true }), 'tim-inbox');
  assert.equal(decide({ evidence: 0, spendsBeyondIncluded: true }), 'drop');
});
test('a complete call has no gaps', () => assert.deepEqual(callGaps(good()), []));
test('deliberate red: missing evidence, metric, cost, exit, or a mis-routed spend is caught', () => {
  assert.match(callGaps(good({ evidence: [] })).join(), /no evidence/);
  assert.match(callGaps(good({ gain: {} })).join(), /metric/);
  assert.match(callGaps(good({ cost: {} })).join(), /usdPerMonth/);
  assert.match(callGaps(good({ exit: {} })).join(), /exit plan/);
  assert.match(callGaps(good({ facts: { evidence: 1, outbound: true }, route: 'ship' })).join(), /does not match/);
});
test('rank drops incomplete calls and orders by gain per dollar', () => {
  const r = rank([good({ id: 'a', gain: { metric: 'm', delta: 2 }, cost: { usdPerMonth: 100 } }), good({ id: 'b' }), good({ id: 'c', evidence: [] })]);
  assert.deepEqual(r.map((c) => c.id), ['b', 'a']);
});
