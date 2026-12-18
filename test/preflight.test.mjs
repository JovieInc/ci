import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { evaluate, loadPreflight, preflight, render, validate } from '../lib/preflight.mjs';

const pf = loadPreflight();
const repo = new URL('../', import.meta.url);

test('rows validate', () => {
  assert.deepEqual(validate(pf), []);
});

test('eval: every case passes, every limit has a case, and the set never shrinks', () => {
  const r = evaluate(pf);
  assert.deepEqual(r.misses, []);
  assert.deepEqual(r.uncovered, []);
  assert.ok(r.total >= 20, 'at least 20 past asks');
  assert.ok(r.total >= pf.manifest.minEvalCases, 'eval cases ' + r.total + ' < minEvalCases ' + pf.manifest.minEvalCases);
});

test('the Opus/Capy captain case yields the catch and Tim\'s step', () => {
  const r = preflight('Put all the Capy captains on Opus 5.5', { pf });
  const c = r.catches.find((x) => x.id === 'capy-captain-model');
  assert.ok(c, JSON.stringify(r.catches));
  assert.match(c.catch, /can't switch captain models/);
  assert.ok(r.timSteps.some((s) => /open each captain/.test(s)));
  assert.equal(r.matchedBy, 'rules');
  assert.match(render(r), /^Pre-flight [0-9a-f]{12} \(rules/);
  assert.match(render(r), /Catches for Tim/);
});

test('version is a content hash of the rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'preflight-'));
  for (const f of pf.manifest.files) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    cpSync(new URL(f, repo), join(dir, f));
  }
  const root = pathToFileURL(dir + '/');
  assert.equal(loadPreflight(root).version, pf.version);
  const limits = join(dir, 'canon/preflight/limits.jsonl');
  writeFileSync(limits, readFileSync(limits, 'utf8').replace('cannot change', 'can not change'));
  assert.notEqual(loadPreflight(root).version, pf.version);
});

test('deliberate red: bad rows fail validation', () => {
  const bad = { ...pf, limits: [...pf.limits, { id: 'capy-captain-model', kinds: ['nope'], tellTim: true, limit: 'x', regex: [] }] };
  const errors = validate(bad).join('\n');
  for (const want of ['duplicate id', 'unknown ask kind nope', 'needs source and an ISO date', 'needs catch']) assert.match(errors, new RegExp(want));
});

test('deliberate red: a case the matcher misses fails the eval', () => {
  const broken = { ...pf, limits: pf.limits.filter((l) => l.id !== 'capy-captain-model') };
  const r = evaluate(broken);
  assert.ok(r.misses.some((m) => m.id === 'opus-captains'));
});

test('no rule matched: classifier only then, unknown ids ignored, still a miss', () => {
  const ask = 'Make the thing better';
  let prompts = 0;
  const r = preflight(ask, { pf, classify: (p) => { prompts += 1; assert.match(p, /Ask: Make the thing better/); return 'design-taste, bogus'; } });
  assert.equal(prompts, 1);
  assert.equal(r.matchedBy, 'classifier');
  assert.deepEqual(r.kinds, ['design-taste']);
  assert.equal(r.miss, true);
  const ruled = preflight('Put the captains on Opus', { pf, classify: () => assert.fail('classifier must not run when a rule matches') });
  assert.equal(ruled.miss, false);
  assert.equal(preflight(ask, { pf }).matchedBy, 'none');
});

test('reserved list comes from canon/automation.json, not a fork', () => {
  assert.equal(preflight('Email the ten pilot artists this draft', { pf }).reserved.class, 'outbound');
  assert.equal(preflight('Should I merge the auth fix now that CI is green?', { pf }).reserved, null);
});

test('watch asks route to the event registry, never a timer', () => {
  const r = preflight('Watch the release and let me know when it is live', { pf });
  assert.deepEqual(r.routes.map((x) => x.id), ['event-registry']);
  assert.ok(r.agentLimits.some((l) => l.id === 'event-not-timer'));
});

test('cli: text, --json, and a logged miss', () => {
  const cli = new URL('../lib/preflight.mjs', import.meta.url).pathname;
  const text = spawnSync(process.execPath, [cli, 'Put all the Capy captains on Opus 5.5'], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /capy-captain-model/);
  const json = JSON.parse(spawnSync(process.execPath, [cli, '--json', 'Put the captains on Opus'], { encoding: 'utf8' }).stdout);
  assert.equal(json.schema, 'company-preflight-result/v1');
  const log = join(mkdtempSync(join(tmpdir(), 'preflight-miss-')), 'misses.jsonl');
  const miss = spawnSync(process.execPath, [cli, 'Make the thing better'], { encoding: 'utf8', env: { ...process.env, PREFLIGHT_MISS_LOG: log, PREFLIGHT_CLASSIFY_CMD: '' } });
  assert.equal(miss.status, 0);
  assert.match(miss.stderr, /^preflight-miss /);
  assert.equal(JSON.parse(readFileSync(log, 'utf8')).ask, 'Make the thing better');
  const classified = spawnSync(process.execPath, [cli, '--json', 'Make the thing better'], { encoding: 'utf8', env: { ...process.env, PREFLIGHT_CLASSIFY_CMD: 'echo design-taste' } });
  assert.equal(JSON.parse(classified.stdout).matchedBy, 'classifier');
  const failing = spawnSync(process.execPath, [cli, 'Make the thing better'], { encoding: 'utf8', env: { ...process.env, PREFLIGHT_CLASSIFY_CMD: 'exit 3' } });
  assert.notEqual(failing.status, 0, 'a broken classifier fails loud');
});
