import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, evaluate, listUnits, loadPolicy, run, starterGaps, unitGaps } from '../guards/plugins/placement.mjs';

const policy = loadPolicy();
const record = { branch: 'monorepo-deploy-unit', owner: 'Fleet', why: 'Must keep working when Summer is down; own failure domain.', trigger: 'event:github.workflow_run' };

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'placement-'));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  return dir;
}

const starterFiles = {
  'README.md': '# x',
  'AGENTS.md': 'Company canon: JovieInc/ci canon/COMPANY.md',
  LICENSE: '© Jovie Technology Inc. All rights reserved.',
  '.github/workflows/company-guards.yml': 'on: pull_request',
  '.github/workflows/secret.yml': 'uses: JovieInc/ci/.github/workflows/secret-scan.yml@abc',
  '.github/dependabot.yml': 'version: 2',
};

test('decide: data and privacy win before everything else', () => {
  assert.equal(decide({ isData: true, ownRuntime: true }), 'runtime-store');
  assert.equal(decide({ mustBePrivate: true, surfaceOfExistingProduct: true }), 'private-home');
});
test('decide: a new repo needs an incompatible toolchain, not just its own runtime', () => {
  assert.equal(decide({ ownRuntime: true }), 'monorepo-deploy-unit');
  assert.equal(decide({ ownRuntime: true, toolchainIncompatible: true }), 'new-repo');
});
test('decide: shared code inside a repo is a package; no facts asks the Fleet captain', () => {
  assert.equal(decide({ sharedWithinProduct: true }), 'monorepo-package');
  assert.equal(decide({}), 'ask-fleet');
});
test('decide: every eval case matches its gold answer', () => {
  const ev = JSON.parse(readFileSync(new URL('../evals/doctrine/placement.json', import.meta.url)));
  for (const c of ev.cases) assert.equal(decide(c.facts), c.expect, c.id);
});

test('a complete record with a README has no gaps', () => {
  const dir = repo({ 'workers/w/README.md': '# w' });
  assert.deepEqual(unitGaps('workers/w', record, policy, dir), []);
  rmSync(dir, { recursive: true });
});
test('deliberate red: missing record, unknown branch, clock trigger, short why, no owner, no README', () => {
  const dir = repo({ 'workers/w/README.md': '# w' });
  assert.match(unitGaps('workers/w', undefined, policy, dir)[0], /no placement record/);
  assert.match(unitGaps('workers/w', { ...record, branch: 'own-thing' }, policy, dir).join(), /not in canon\/placement.json/);
  assert.match(unitGaps('workers/w', { ...record, trigger: 'every 5 minutes' }, policy, dir).join(), /trigger must be/);
  assert.match(unitGaps('workers/w', { ...record, why: 'own' }, policy, dir).join(), /why of at least/);
  assert.match(unitGaps('workers/w', { ...record, owner: '' }, policy, dir).join(), /no owner/);
  assert.match(unitGaps('workers/x', record, policy, dir).join(), /README\.md/);
  assert.match(unitGaps('workers/w', { ...record, branch: 'ask-fleet' }, policy, dir).join(), /decide with the Fleet captain/);
  rmSync(dir, { recursive: true });
});

test('listUnits finds immediate children of unit roots only', () => {
  const dir = repo({ 'workers/a/x.js': '', 'packages/b/src/c.ts': '', 'docs/d/e.md': '', 'workers/.hidden/f': '' });
  assert.deepEqual(listUnits(dir, policy), ['workers/a', 'packages/b']);
  rmSync(dir, { recursive: true });
});

test('starter: a complete repo passes the provable items', () => {
  const dir = repo(starterFiles);
  assert.deepEqual(starterGaps(dir, policy), []);
  rmSync(dir, { recursive: true });
});
test('deliberate red: MIT license, OSS package license and missing secret scan are caught', () => {
  const mit = repo({ ...starterFiles, LICENSE: 'MIT License\nPermission is hereby granted, free of charge' });
  assert.ok(starterGaps(mit, policy).includes('license'));
  const pkg = repo({ ...starterFiles, 'package.json': '{"license": "MIT"}' });
  assert.ok(starterGaps(pkg, policy).includes('license'));
  const noScan = repo({ ...starterFiles, '.github/workflows/secret.yml': 'on: push' });
  assert.ok(starterGaps(noScan, policy).includes('secret-scan'));
  for (const d of [mit, pkg, noScan]) rmSync(d, { recursive: true });
});

test('ratchet: baselined gaps pass, new gaps fail, fixed entries are reported stale', () => {
  const r = evaluate({ unitGapsByUnit: { 'workers/old': ['g'], 'workers/new': ['workers/new: no placement record'], 'workers/fixed': [] }, starter: ['ruleset-x', 'readme'], baseline: { units: ['workers/old', 'workers/fixed'], starter: ['readme', 'license'] } });
  assert.deepEqual(r.fails, ['workers/new: no placement record', 'starter checklist: "ruleset-x" is missing (canon/PLACEMENT.md#new-repo-starter-checklist)']);
  assert.deepEqual(r.stale.sort(), ['license', 'workers/fixed']);
});

test('run: no baseline warns; --update baselines today; a new unplaced unit then fails', async () => {
  const dir = repo({ ...starterFiles, 'workers/old/x.js': '' });
  const first = await run({ cwd: dir });
  assert.equal(first.fails.length, 0);
  assert.match(first.warnings[0], /no baseline; 1 unplaced units/);
  await run({ cwd: dir, update: true });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, policy.baselineFile), 'utf8')).units, ['workers/old']);
  assert.equal((await run({ cwd: dir })).fails.length, 0);
  mkdirSync(join(dir, 'workers/capy-watchdog'));
  writeFileSync(join(dir, 'workers/capy-watchdog/index.js'), '');
  assert.match((await run({ cwd: dir })).fails.join(), /workers\/capy-watchdog: no placement record/);
  await run({ cwd: dir, update: true });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, policy.baselineFile), 'utf8')).units, ['workers/old'], '--update never adds new debt');
  writeFileSync(join(dir, policy.recordFile), JSON.stringify({ units: { 'workers/capy-watchdog': record } }));
  writeFileSync(join(dir, 'workers/capy-watchdog/README.md'), '# watchdog');
  assert.equal((await run({ cwd: dir })).fails.length, 0);
  rmSync(dir, { recursive: true });
});
