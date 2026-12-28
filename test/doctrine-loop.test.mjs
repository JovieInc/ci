import test from 'node:test';
import assert from 'node:assert/strict';
import { evalRule, loadRegistry, parseBranch, plan, prune, pruneDecision, promptFor, validate } from '../scripts/doctrine-loop.mjs';

const reg = loadRegistry();

test('registry validates', async () => {
  assert.deepEqual(await validate(), []);
});
test('deliberate red: a rule without eval, side, owner or classes fails validation', async () => {
  const bad = { ...reg, rules: [{ id: 'x', doc: 'canon/PLACEMENT.md', side: 'vibes', classes: [], eval: 'evals/doctrine/nope.json', decider: 'guards/plugins/placement.mjs#decide' }] };
  const errors = (await validate(bad)).join('\n');
  for (const want of ['side must be', 'no owner', 'names no failure classes', 'eval evals/doctrine/nope.json missing']) assert.match(errors, new RegExp(want));
});
test('deliberate red: events must include model-released and retro-batch', async () => {
  assert.match((await validate({ ...reg, events: ['nightly'] })).join(), /events must include/);
});
test('placement eval: 100% first-try pass rate and every red record caught', async () => {
  const r = await evalRule('placement');
  assert.equal(r.firstTry.rate, 1, JSON.stringify(r.misses));
  assert.equal(r.caught.rate, 1);
  assert.ok(r.caught.total >= 6);
});

test('parseBranch takes the last branch line', () => {
  assert.equal(parseBranch('maybe branch: new-repo\n...\nbranch: `monorepo-deploy-unit`'), 'monorepo-deploy-unit');
  assert.equal(parseBranch('no answer'), null);
});
test('prompt with the rule includes the doctrine; without it does not', () => {
  const ev = { answerFormat: 'branch: <id>' };
  const c = { scenario: 'S' };
  assert.match(promptFor(ev, c, 'DOC'), /DOC/);
  assert.doesNotMatch(promptFor(ev, c, null), /DOC/);
});
test('prune decision: delete only when the model is good without the rule', () => {
  const pr = reg.pruneRule;
  assert.equal(pruneDecision({ rate: 0.98 }, { rate: 0.97 }, pr), 'rewrite');
  assert.equal(pruneDecision({ rate: 1 }, { rate: 0.97 }, pr), 'keep');
  assert.equal(pruneDecision({ rate: 0.96 }, { rate: 0.97 }, pr), 'delete');
  assert.equal(pruneDecision({ rate: 1 }, { rate: 0.6 }, pr), 'keep');
  assert.equal(pruneDecision({ rate: 0.8 }, { rate: 0.79 }, pr), 'rewrite');
});
test('prune with a stub model: a model that only knows the answer with the doctrine keeps the rule', () => {
  const ask = (p) => {
    const scenario = p.split('Scenario: ')[1];
    if (!p.includes('Company doctrine:')) return 'branch: new-repo';
    if (scenario.includes('Capy watchdog: when')) return 'branch: module-in-owner';
    return 'branch: ask-fleet';
  };
  const r = prune('placement', { model: 'stub', ask });
  assert.ok(r.withRule.rate > r.withoutRule.rate);
  assert.equal(r.decision, 'keep');
});
test('plan: model release re-tests every rule; retro batch flags classes no rule covers', () => {
  assert.match(plan({ event: 'model-released', model: 'anthropic:opus' }), /prune placement --model anthropic:opus/);
  const p = plan({ event: 'retro-batch', classes: ['non-convergent-loop'] });
  assert.match(p, /New class `non-convergent-loop` has no rule/);
  assert.match(plan({ event: 'retro-batch', classes: [] }), /Nothing due/);
});

test('every rule eval is at 100% first try and caught', async () => {
  for (const r of reg.rules) {
    const out = await evalRule(r.id);
    assert.equal(out.firstTry.rate, 1, `${r.id} ${JSON.stringify(out.misses)}`);
    assert.equal(out.caught.rate, 1, r.id);
  }
});
test('new events re-run only the rules that list them', () => {
  const p = plan({ event: 'spend-changed', subject: 'Codex sub ends' });
  assert.match(p, /allocation-audit/);
  assert.doesNotMatch(p, /`placement`/);
  assert.match(plan({ event: 'standard-released', subject: 'X' }), /open-standards/);
  assert.throws(() => plan({ event: 'nightly' }), /unknown event/);
});
test('parseBranch reads other answer keys', () => {
  assert.equal(parseBranch('verdict: build-on', 'verdict'), 'build-on');
});
