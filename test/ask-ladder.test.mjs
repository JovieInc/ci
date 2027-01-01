import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, filedAskGaps, ROUTES } from '../scripts/ask-ladder.mjs';
import { evalRule, validate } from '../scripts/doctrine-loop.mjs';

test('a correctness problem goes up the ladder and never reaches Tim', () => {
  const steps = [{}, { contextRetried: true }, { contextRetried: true, strongerModelTried: true }];
  assert.deepEqual(steps.map((s) => decide({ kind: 'correctness', ...s })), ['more-context', 'stronger-model', 'hand-over']);
});

test('no step goes around a check, whatever was tried', () => {
  for (const kind of ['correctness', 'business', 'tim']) assert.equal(decide({ kind, checkSaysNo: true, ready: true, ycAnswered: true }), 'fix-the-work');
});

test('green: a filed question that says what was tried and why it is his', () => {
  assert.deepEqual(filedAskGaps('Hero A or B?\nOptions: A | B\nTried: both pass the design rules, no clear winner\nWhy you: taste'), []);
  assert.deepEqual(filedAskGaps('**Tried:** drafted the filing with counsel notes\n- **Why you:** it can’t be undone'), []);
});

test('ask-ladder doctrine eval: 100% first try and every red record caught', async () => {
  const r = await evalRule('ask-ladder');
  assert.equal(r.firstTry.rate, 1, JSON.stringify(r.misses));
  assert.equal(r.caught.rate, 1);
  assert.deepEqual(await validate(), []);
  assert.ok(ROUTES.includes('ask-tim'));
});
