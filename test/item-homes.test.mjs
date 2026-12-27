import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { copiesFor, decide, evaluate, loadPolicy, metric, redGaps, renderRule, run, sameCopy, scan, validateRegistry } from '../guards/plugins/item-homes.mjs';
import { sync } from '../scripts/rules-sync.mjs';

const policy = loadPolicy();

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'item-homes-'));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  return dir;
}

test('registry: facts, branches and strays line up', () => {
  assert.deepEqual(validateRegistry(), []);
  assert.deepEqual(validateRegistry({ ...policy, branches: [{ id: 'x', when: { nope: true }, home: 'h' }] }), ['itemHomes branch x uses unknown fact nope']);
});

test('decide: an ask for Tim goes to the Ovie inbox even when it is a task', () => {
  assert.equal(decide({ forTim: true, isTask: true, isPersonal: true }), 'ovie-inbox');
  assert.equal(decide({ isTask: true, isPersonal: true }), 'hermes-board');
  assert.equal(decide({ isTask: true }), 'linear-jov');
});
test('decide: company rules live in ci, product rules in the product repo, unknown asks Truth', () => {
  assert.equal(decide({ isAgentRule: true, usedByMultipleRepos: true }), 'company-rule');
  assert.equal(decide({ isAgentRule: true }), 'product-rule');
  assert.equal(decide({}), 'ask-truth');
});
test('decide: every eval case matches its gold answer and every red record is caught', () => {
  const ev = JSON.parse(readFileSync(new URL('../evals/doctrine/item-homes.json', import.meta.url)));
  assert.ok(ev.cases.length >= 8);
  for (const c of ev.cases) assert.equal(decide(c.facts), c.expect, c.id);
  for (const red of ev.redRecords) assert.ok(redGaps(red).includes(red.expectGap), red.id);
});

test('scan: a repo with one home per item has no strays', () => {
  const dir = repo({
    'README.md': '# x',
    '.claude/rules/db.md': '# db\nUse Drizzle.\n',
    '.cursor/rules/db.mdc': 'Read .claude/rules/db.md first.\n',
    'docs/todo-policy.md': 'Tasks live in Linear.\n',
  });
  assert.deepEqual(scan(dir), []);
  rmSync(dir, { recursive: true });
});
test('deliberate red: task list, Tim queue, status page, rule copy and dead store are strays', () => {
  const dir = repo({
    'TODO.md': '- a',
    'ops/needs-tim.md': '- approve',
    'docs/STATUS.md': 'green',
    '.claude/rules/gstack.md': 'one',
    '.cursor/rules/gstack.mdc': 'two',
    'AGENTS.md': 'GBrain runs on Supabase.',
  });
  assert.deepEqual(scan(dir).sort(), [
    'agent-rule-copy:gstack',
    'dead-store:AGENTS.md',
    'hand-kept-status:docs/STATUS.md',
    'repo-task-list:TODO.md',
    'repo-tim-queue:ops/needs-tim.md',
  ]);
  rmSync(dir, { recursive: true });
});
test('scan: telling agents to read GBrain is not a stray, only its old Supabase route is', () => {
  const dir = repo({
    'AGENTS.md': 'Query GBrain before architecture (max 5).',
    'docs/db.md': 'Supabase holds nothing now.\nGBrain runs on Gem.',
    'docs/old.md': 'The Supabase-backed gbrain pool.',
  });
  assert.deepEqual(scan(dir), ['dead-store:docs/old.md']);
  rmSync(dir, { recursive: true });
});
test('scan: the policy file and the baseline never count as strays', () => {
  const dir = repo({ 'canon/placement.json': '{"gbrain": "supabase"}', '.company-guards/item-homes-baseline.json': '{"strays":["dead-store:x"]}' });
  assert.deepEqual(scan(dir), []);
  rmSync(dir, { recursive: true });
});

test('metric: duplicate homes counts kinds, not strays', () => {
  assert.deepEqual(metric(['dead-store:a', 'dead-store:b', 'repo-task-list:TODO.md']), { duplicateHomes: 2, strays: 3, byKind: { knowledge: 2, 'work-task': 1 } });
});

test('ratchet: baselined strays pass, new strays fail with their home, fixed ones are stale', () => {
  const r = evaluate({ strays: ['dead-store:old', 'repo-tim-queue:needs-tim.md'], baseline: { strays: ['dead-store:old', 'dead-store:fixed'] } });
  assert.equal(r.fails.length, 1);
  assert.match(r.fails[0], /^repo-tim-queue:needs-tim\.md: second home for tim-ask/);
  assert.deepEqual(r.stale, ['dead-store:fixed']);
});

test('run: no baseline warns; --update baselines today; a new stray then fails; --update never adds it', async () => {
  const dir = repo({ 'AGENTS.md': 'gbrain on supabase' });
  const first = await run({ cwd: dir });
  assert.equal(first.fails.length, 0);
  assert.match(first.warnings[0], /no baseline; duplicate homes: 1 kinds, 1 strays/);
  await run({ cwd: dir, update: true });
  assert.equal((await run({ cwd: dir })).fails.length, 0);
  writeFileSync(join(dir, 'TODOS.md'), '- a');
  assert.match((await run({ cwd: dir })).fails.join(), /repo-task-list:TODOS\.md/);
  await run({ cwd: dir, update: true });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, policy.baselineFile), 'utf8')).strays, ['dead-store:AGENTS.md']);
  writeFileSync(join(dir, 'AGENTS.md'), 'Linear holds decisions.');
  rmSync(join(dir, 'TODOS.md'));
  const fixed = await run({ cwd: dir });
  assert.equal(fixed.fails.length, 0);
  assert.match(fixed.warnings.join(), /1 baseline entries are now fixed/);
  rmSync(dir, { recursive: true });
});

test('generated rules: each repo gets the shared body plus only its own blocks', () => {
  const [rule] = policy.generatedRules;
  const jovie = renderRule(rule, 'JovieInc/Jovie', 'a'.repeat(40));
  const summer = renderRule(rule, 'jovieinc/summer-config', 'b'.repeat(40));
  assert.match(jovie, /^---\ndescription: .+\nalwaysApply: true\n---\n\n<!-- Generated from JovieInc\/ci@a{40} canon\/rules\/capy-autonomy\.md/);
  assert.match(jovie, /pnpm pr:open/);
  assert.doesNotMatch(jovie, /company-size-local/);
  assert.match(summer, /company-size-local\.sh/);
  assert.doesNotMatch(summer, /pnpm pr:open|<!-- only|<!-- end/);
  for (const text of [jovie, summer]) assert.match(text, /never enter git\./);
  assert.ok(sameCopy(jovie, renderRule(rule, 'JovieInc/Jovie', 'c'.repeat(40))), 'only the stamp differs');
  assert.deepEqual(copiesFor('JovieInc/ci'), []);
});
test('generated rules: a fresh copy is clean; a hand edit or a missing copy is a stray', () => {
  const [rule] = policy.generatedRules;
  const path = '.cursor/rules/capy-autonomy.mdc';
  const dir = repo({ [path]: renderRule(rule, 'JovieInc/Jovie', 'd'.repeat(40)) });
  assert.deepEqual(scan(dir, policy, undefined, 'JovieInc/Jovie'), []);
  writeFileSync(join(dir, path), readFileSync(join(dir, path), 'utf8') + '- One more routine step.\n');
  assert.deepEqual(scan(dir, policy, undefined, 'JovieInc/Jovie'), [`generated-rule-copy:${path}`]);
  rmSync(join(dir, path));
  assert.deepEqual(scan(dir, policy, undefined, 'JovieInc/Jovie'), [`generated-rule-copy:${path}`]);
  assert.deepEqual(scan(dir, policy, undefined, 'JovieInc/ci'), []);
  rmSync(dir, { recursive: true });
});
test('rules-sync: --write renders the copies and the check then passes', () => {
  const dir = repo({ '.capy/rules/autonomy.md': 'hand kept\n' });
  assert.deepEqual(sync({ root: dir, repo: 'JovieInc/summer-config', sha: 'e'.repeat(40) }).results.map((r) => r.state), ['drift']);
  sync({ root: dir, repo: 'JovieInc/summer-config', sha: 'e'.repeat(40), write: true });
  assert.deepEqual(sync({ root: dir, repo: 'JovieInc/summer-config', sha: 'f'.repeat(40) }).results.map((r) => r.state), ['ok']);
  assert.match(readFileSync(join(dir, '.capy/rules/autonomy.md'), 'utf8'), /JovieInc\/ci@e{40}/);
  rmSync(dir, { recursive: true });
});
