import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { choiceGaps, decide, dependencyTextGaps } from '../scripts/dependency-choice.mjs';
import { run } from '../guards/plugins/dependency-velocity.mjs';
import { evalRule } from '../scripts/doctrine-loop.mjs';
import { preflight } from '../lib/preflight.mjs';

// Tim, 2026-12-19: "we should be under the ethos of like trying to build where the industry accelerates us."
test('deliberate red: a slower library kept for familiarity, and a dependency added with no velocity check', () => {
  assert.match(dependencyTextGaps('We benchmarked the Go port at 5 ms versus 5 seconds, but we will stick with the current library because the team already knows it.').join(), /because we already have it/);
  assert.deepEqual(dependencyTextGaps('Dependency-Add: fast-scraper\nAdds the scraper.'), ['Dependency-Add: fast-scraper has no "Velocity: fast-scraper <last release>, <activity>" line']);
  const slow = { kind: 'keep', ours: { msPerRun: 5000 }, alternatives: [{ name: 'parse-rs', benchmarked: true, msPerRun: 5, covers: true }], reason: 'we already use it' };
  assert.equal(choiceGaps(slow).length, 2);
  assert.deepEqual(choiceGaps({ kind: 'add' }), ['no maintenance/velocity check (last release date and recent activity)']);
  assert.deepEqual(choiceGaps({ kind: 'keep', pipelineStep: true }), ['agent pipeline step without per-run latency']);
  // Tim, 1:07 PM: compounding quality, not only speed.
  assert.match(choiceGaps({ kind: 'workstream', loop: { evals: true } }).join(), /missing rsi, memory/);
  assert.match(choiceGaps({ kind: 'keep', alternatives: [{ name: 'verifier-next', benchmarked: true, better: true, covers: true }] }).join(), /benchmarked better/);
});

test('green: a vetted add, a switch to the faster port, a keep with a named gap', () => {
  for (const ok of [
    'Dependency-Add: fast-scraper\nVelocity: fast-scraper 2026-12-12, weekly releases, 14 active maintainers',
    '- `Dependency-Add: zod`\n- `Velocity: zod 2026-12-01, monthly releases`',
    'Switch the HTML parser to its Rust port: 5 ms versus 5 s warm-up on our 200-run benchmark.',
    'Keep the current validator: the faster one mis-handles a draft feature our API contract uses.',
  ]) assert.deepEqual(dependencyTextGaps(ok), [], ok);
  assert.deepEqual(choiceGaps({ kind: 'add', velocity: { lastRelease: '2026-12-12', activity: 'weekly releases' }, pipelineStep: true, latency: { msPerRun: 12 } }), []);
  assert.deepEqual(choiceGaps({ kind: 'keep', ours: { msPerRun: 5 }, alternatives: [{ name: 'x', benchmarked: true, msPerRun: 9, covers: true }] }), []);
  assert.deepEqual(choiceGaps({ kind: 'workstream', loop: { evals: true, rsi: true, memory: true } }), []);
  assert.deepEqual(choiceGaps({ kind: 'workstream', loopFeasible: false }), []);
});

test('decide: an agent workstream without its loop gets one', () => {
  assert.equal(decide({ agentWorkstream: true, loopFeasible: true }), 'add-loop');
  assert.equal(decide({ agentWorkstream: true, loopFeasible: true, hasEvalLoop: true }), 'keep');
});

test('decide: velocity first, benchmark an unmeasured drop-in, switch when faster and covering', () => {
  assert.equal(decide({ adding: true }), 'check-velocity');
  assert.equal(decide({ adding: true, velocityChecked: true, maintained: false }), 'pick-another');
  assert.equal(decide({ fasterAltExists: true }), 'benchmark');
  assert.equal(decide({ fasterAltExists: true, benchmarked: true, altFaster: true, altCovers: true }), 'switch');
  assert.equal(decide({ fasterAltExists: true, benchmarked: true, altFaster: true, altCovers: false }), 'keep');
});

test('guard dependency-velocity reads only the PR body and is shadow', async () => {
  assert.deepEqual((await run({ body: '' })).fails, []);
  assert.equal((await run({ body: 'Dependency-Add: left-pad' })).fails.length, 1);
  const reg = JSON.parse(readFileSync('canon/guards.json', 'utf8')).guards.find((g) => g.id === 'dependency-velocity');
  assert.equal(reg.mode, 'shadow');
});

test('build-where-accelerated doctrine eval: 100% first try and every red record caught', async () => {
  const r = await evalRule('build-where-accelerated');
  assert.equal(r.firstTry.rate, 1, JSON.stringify(r.misses));
  assert.equal(r.caught.rate, 1);
  assert.ok(r.caught.total >= 8);
});

test('pre-flight surfaces the rule on a dependency choice', () => {
  const r = preflight('Should we swap the HTML parser library for its new Rust port?');
  assert.ok(r.kinds.includes('tooling'));
  assert.ok(r.answers.some((a) => a.id === 'build-where-accelerated'));
});

test('the tooling rule links to BUILD-WHERE-ACCELERATED.md instead of repeating it', () => {
  const auto = readFileSync('canon/AUTOMATION.md', 'utf8');
  assert.match(auto, /\*\*Tooling choices\.\*\*[\s\S]{0,1600}canon\/BUILD-WHERE-ACCELERATED\.md/);
  assert.match(readFileSync('canon/COMPANY.md', 'utf8'), /`canon\/BUILD-WHERE-ACCELERATED\.md`\s+\(applies in full\)/);
  const doc = readFileSync('canon/BUILD-WHERE-ACCELERATED.md', 'utf8');
  for (const want of [/\*\*Compound quality, not only speed\.\*\*/, /\*\*Frontier watch, on events\.\*\*/, /canon\/update-policy\.json/]) assert.match(doc, want);
});
