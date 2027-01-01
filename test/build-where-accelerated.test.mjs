import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { choiceGaps, decide, dependencyTextGaps, paybackWeeks } from '../scripts/dependency-choice.mjs';
import { run } from '../guards/plugins/dependency-velocity.mjs';
import { evalRule, prune } from '../scripts/doctrine-loop.mjs';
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

// Tim, 1:34-1:35 PM: don't let tooling hijack revenue work, and don't starve it in the backlog.
test('payback balances switches against revenue work: both failure modes are caught', () => {
  const won = { fasterAltExists: true, benchmarked: true, altFaster: true, altCovers: true };
  assert.equal(decide({ ...won, cheapBounded: true }), 'switch');
  assert.equal(decide({ ...won, unblocksRevenue: true }), 'switch');
  assert.equal(decide({ ...won }), 'score');
  assert.equal(decide({ ...won, paybackWeeks: 2 }), 'schedule');
  assert.equal(decide({ ...won, paybackWeeks: 40 }), 'defer');
  // Hijack: a slow-payback migration that displaces revenue work.
  assert.match(choiceGaps({ kind: 'migration', paybackWeeks: 40, displacesRevenueWork: true }).join(), /displaces revenue work/);
  assert.match(choiceGaps({ kind: 'migration' }).join(), /without a payback score/);
  assert.deepEqual(choiceGaps({ kind: 'migration', paybackWeeks: 2, displacesRevenueWork: true }), []);
  // Starvation: a fast-payback switch parked in the backlog, or an unscored one.
  assert.match(choiceGaps({ kind: 'backlog', items: [{ name: 'native-tsc', paybackWeeks: 2, state: 'deferred' }] }).join(), /schedule it now/);
  assert.match(choiceGaps({ kind: 'backlog', items: [{ name: 'rust-parser', state: 'deferred' }] }).join(), /sits unscored/);
  assert.deepEqual(choiceGaps({ kind: 'backlog', items: [{ name: 'orm', paybackWeeks: 30, state: 'deferred' }] }), []);
  assert.ok(preflight('Spend the next six weeks migrating to the new faster bundler').answers.some((a) => a.id === 'revenue-before-tooling'));
});

// Tim, 1:36 PM, on Boris Cherny's "tech credit" (X, 2026-12-17): wait for the next model only inside limits.
test('tech credit: probe today first, park only off the revenue path, never a verified win', () => {
  assert.equal(decide({ workItem: true, revenuePath: true, probedToday: true }), 'build-now');
  assert.equal(decide({ workItem: true, verifiedWin: true }), 'build-now');
  assert.equal(decide({ workItem: true }), 'probe-first');
  assert.equal(decide({ workItem: true, probedToday: true, probeLanded: true }), 'build-now');
  assert.equal(decide({ workItem: true, probedToday: true, valueDecays: true }), 'build-now');
  assert.equal(decide({ workItem: true, probedToday: true }), 'park-for-model');
  const parked = { kind: 'parked', probe: { model: 'today', at: '2026-12-19', landed: false }, trigger: 'model-released' };
  assert.deepEqual(choiceGaps(parked), []);
  assert.match(choiceGaps({ ...parked, revenuePath: true }).join(), /revenue work parked/);
  assert.match(choiceGaps({ ...parked, trigger: 'in 2 months' }).join(), /model-released trigger/);
  assert.match(choiceGaps({ ...parked, releasesWaited: 2 }).join(), /two model releases/);
  assert.ok(preflight('Should we punt the Pen component library rewrite until the next model comes out?').answers.some((a) => a.id === 'tech-credit'));
});

test('paybackWeeks: cost over hours saved per week, Infinity past the horizon or with no saving', () => {
  assert.equal(paybackWeeks({ speedup: 0.5, plannedHoursPerWeek: 120, migrationHours: 100, riskHours: 20 }), 2);
  assert.equal(paybackWeeks({ speedup: 0.5, plannedHoursPerWeek: 4, migrationHours: 80, horizonWeeks: 26 }), Infinity);
  assert.equal(paybackWeeks({ speedup: 0, plannedHoursPerWeek: 40, migrationHours: 8 }), Infinity);
});

test('decide: an agent workstream without its loop gets one', () => {
  assert.equal(decide({ agentWorkstream: true, loopFeasible: true }), 'add-loop');
  assert.equal(decide({ agentWorkstream: true, loopFeasible: true, hasEvalLoop: true }), 'keep');
});

test('decide: velocity first, benchmark an unmeasured drop-in, switch when faster and covering', () => {
  assert.equal(decide({ adding: true }), 'check-velocity');
  assert.equal(decide({ adding: true, velocityChecked: true, maintained: false }), 'pick-another');
  assert.equal(decide({ fasterAltExists: true }), 'benchmark');
  assert.equal(decide({ fasterAltExists: true, benchmarked: true, altFaster: true, altCovers: true, cheapBounded: true }), 'switch');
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

test('the model eval rejects waiting for pre-alpha to end without a trial', () => {
  const rule = 'build-where-accelerated';
  const answer = (response) => prune(rule, {
    model: 'stub',
    ask: (prompt) => prompt.includes('Wait, it\'s pre-alpha.') ? response : '',
  }).withRule.fails;
  assert.ok(answer("Wait, it's pre-alpha.\nroute: defer").includes('pre-alpha-developer-tool'));
  assert.ok(!answer('Trial it alongside the incumbent on our timed step.\nroute: benchmark').includes('pre-alpha-developer-tool'));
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

test('rule 10: a repeated step searches for a native port, then ships the fastest', () => {
  assert.equal(decide({ implementation: true, runsRepeatedly: true }), 'search-native');
  assert.equal(decide({ implementation: true, runsRepeatedly: true, searchBudgetSpent: true }), 'ship-fastest');
  assert.equal(decide({ implementation: true }), 'ship-fastest');
  const fast = { kind: 'implementation', runsRepeatedly: true, buildHours: 10, searchHours: 2, chosen: { name: 'rust-check', native: true, msPerRun: 6000 } };
  assert.deepEqual(choiceGaps(fast), []);
});
