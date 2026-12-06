import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkBaselineIntegrity } from '../guards/baseline-integrity.mjs';

const BASELINES = {
  '.company-guards/size-baseline.json': { 'legacy.ts': 650, 'gone.ts': 600 },
  '.company-guards/model-pin-baseline.json': {
    maps: ['ops/model-map.json', 'ops/old-map.json'],
    files: { 'legacy-model.ts': 2, 'gone-model.ts': 1 },
  },
  '.company-guards/tracker-registry-baseline.json': ['tracker:legacy:pixel.ts', 'tracker:gone:old.ts'],
  '.company-guards/data-paths-baseline.json': { files: ['canon/wins/legacy.jsonl', 'canon/wins/gone.jsonl'] },
};

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function write(cwd, path, value) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
}
function commit(cwd, message) {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', message);
  return git(cwd, 'rev-parse', 'HEAD');
}
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'baseline-integrity-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.invalid');
  git(cwd, 'config', 'user.name', 'fixture');
  for (const [path, baseline] of Object.entries(BASELINES)) write(cwd, path, baseline);
  return { cwd, base: commit(cwd, 'trusted base') };
}
const env = (base, event = 'pull_request') => ({ GITHUB_EVENT_NAME: event, GUARDS_BASE_SHA: base });

test('same-change violations cannot expand their ratchet baselines', (t) => {
  const { cwd, base } = fixture(t);
  write(cwd, 'big.ts', '// oversized proposed source\n'.repeat(600));
  write(cwd, 'model.ts', "const model = 'claude-opus-5-5';\n");
  write(cwd, 'ops/new-model-map.json', '{"model":"claude-opus-5-5"}\n');
  write(cwd, 'pixel.ts', "fbq('init', id);\n");
  write(cwd, 'canon/wins/new.jsonl', '{}\n');
  write(cwd, '.company-guards/size-baseline.json', {
    ...BASELINES['.company-guards/size-baseline.json'], 'legacy.ts': 700, 'big.ts': 600,
  });
  write(cwd, '.company-guards/model-pin-baseline.json', {
    maps: [...BASELINES['.company-guards/model-pin-baseline.json'].maps, 'ops/new-model-map.json'],
    files: { ...BASELINES['.company-guards/model-pin-baseline.json'].files, 'legacy-model.ts': 3, 'model.ts': 1 },
  });
  write(cwd, '.company-guards/tracker-registry-baseline.json',
    [...BASELINES['.company-guards/tracker-registry-baseline.json'], 'tracker:meta:pixel.ts']);
  write(cwd, '.company-guards/data-paths-baseline.json', {
    files: [...BASELINES['.company-guards/data-paths-baseline.json'].files, 'canon/wins/new.jsonl'],
  });
  commit(cwd, 'proposed bypass');

  const failures = checkBaselineIntegrity({ cwd, env: env(base) }).join('\n');
  for (const path of Object.keys(BASELINES)) assert.match(failures, new RegExp(path.replaceAll('.', '\\.')));
  assert.match(failures, /model-map exemption/);
  assert.match(failures, /big\.ts: adds allowance/);
  assert.match(failures, /legacy\.ts: grows allowance 650 -> 700/);
  assert.match(failures, /legacy-model\.ts: grows model-pin allowance 2 -> 3/);
  assert.match(checkBaselineIntegrity({ cwd, env: env(base, 'workflow_call') }).join('\n'), /big\.ts: adds allowance/);
});

test('removing a trusted baseline fails closed', (t) => {
  const { cwd, base } = fixture(t);
  for (const path of Object.keys(BASELINES)) rmSync(join(cwd, path));
  commit(cwd, 'remove baselines');
  const failures = checkBaselineIntegrity({ cwd, env: env(base) });
  assert.equal(failures.length, Object.keys(BASELINES).length);
  assert.ok(failures.every((failure) => failure.includes('removes the trusted-base baseline')));
});

test('a proposed event without a trusted base fails closed', (t) => {
  const { cwd } = fixture(t);
  assert.match(checkBaselineIntegrity({ cwd, env: { GITHUB_EVENT_NAME: 'pull_request' } })[0], /trusted base unavailable/);
});

test('unchanged and shrink-only baselines remain valid', (t) => {
  const { cwd, base } = fixture(t);
  assert.deepEqual(checkBaselineIntegrity({ cwd, env: env(base) }), []);
  write(cwd, '.company-guards/size-baseline.json', { 'legacy.ts': 600 });
  write(cwd, '.company-guards/model-pin-baseline.json', { maps: ['ops/model-map.json'], files: { 'legacy-model.ts': 1 } });
  write(cwd, '.company-guards/tracker-registry-baseline.json', ['tracker:legacy:pixel.ts']);
  write(cwd, '.company-guards/data-paths-baseline.json', { files: ['canon/wins/legacy.jsonl'] });
  commit(cwd, 'shrink baselines');
  assert.deepEqual(checkBaselineIntegrity({ cwd, env: env(base, 'merge_group') }), []);
  assert.deepEqual(checkBaselineIntegrity({ cwd, env: { GITHUB_EVENT_NAME: 'push' } }), []);
});
