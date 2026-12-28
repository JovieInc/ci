import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('../actions/merge-group-checkout/checkout.sh', import.meta.url));
const gitBinary = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'queue-checkout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'fixture/jovie.git');
  const workspace = join(root, 'workspace');
  const bin = join(root, 'bin');
  const calls = join(root, 'calls');
  const output = join(root, 'output');
  for (const path of [origin, workspace, bin]) mkdirSync(path, { recursive: true });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (cwd, ...args) => execFileSync(gitBinary, args, { cwd, env, encoding: 'utf8' }).trim();
  const write = (file, text) => writeFileSync(join(origin, file), text);
  const commit = name => {
    git(origin, 'add', '.');
    git(origin, 'commit', '-qm', name);
    return git(origin, 'rev-parse', 'HEAD');
  };
  git(origin, 'init', '-q', '--initial-branch=main');
  git(origin, 'config', 'user.name', 'Checkout fixture');
  git(origin, 'config', 'user.email', 'checkout@example.invalid');
  git(origin, 'config', 'uploadpack.allowFilter', 'true');
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  write('guard.mjs', 'trusted guard\n');
  write('payload.yml', 'protected policy input\n');
  write('old.txt', 'line '.repeat(80) + '\n');
  write('unchanged.txt', 'not selected for history hydration\n');
  const main = commit('protected main');
  git(origin, 'switch', '-qc', 'predecessor');
  write('payload.yml', 'predecessor policy input\n');
  const base = commit('speculative predecessor');
  write('guard.mjs', 'candidate is not the trusted guard\n');
  write('payload.yml', 'candidate policy input\n');
  rmSync(join(origin, 'old.txt'));
  write('new.txt', 'line '.repeat(80) + '\none candidate addition\n');
  const head = commit('candidate');
  git(origin, 'switch', '-q', 'main');
  write('payload.yml', 'advanced protected policy input\n');
  const mainTip = commit('advanced protected main');
  writeFileSync(join(bin, 'git'), `#!/usr/bin/env bash
kind=
for arg in "$@"; do
  case "$arg" in
    fetch) kind=metadata ;;
    --stdin) kind=objects ;;
    checkout) kind=checkout ;;
  esac
done
if [[ -n "$kind" ]]; then
  count=$(grep -c "^$kind$" "$CALLS" || true)
  echo "$kind" >> "$CALLS"
  if [[ "$kind" == objects ]] && [[ "$FAIL_OBJECTS" == always || "$FAIL_OBJECTS" == once && "$count" == 0 ]]; then
    echo 'error: RPC failed; HTTP/2 stream was not closed cleanly: CANCEL' >&2
    exit 128
  fi
  if [[ "$kind" == objects && "$FAIL_OBJECTS" == pack-header && "$count" == 0 ]]; then
    echo 'fatal: protocol error: bad pack header' >&2
    exit 128
  fi
  if [[ "$kind" == checkout && "$FAIL_CHECKOUT" == always ]]; then
    echo 'fatal: could not fetch requested blob from promisor remote' >&2
    exit 128
  fi
  if [[ "$kind" == metadata && ( "$FAIL_METADATA" == always || "$FAIL_METADATA" == once && "$count" == 0 ) ]]; then
    echo 'fatal: unable to access: Failed to connect to github.com port 443 after 11 ms' >&2
    exit 128
  fi
  if [[ "$kind" == metadata && "$FAIL_METADATA" == ref ]]; then
    echo "fatal: remote error: upload-pack: not our ref" >&2
    exit 128
  fi
fi
exec "$REAL_GIT" "$@"
`, { mode: 0o755 });
  writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const run = overrides => {
    writeFileSync(calls, '');
    writeFileSync(output, '');
    return spawnSync('bash', [script], {
      cwd: workspace,
      env: {
        ...env,
        PATH: `${bin}:${env.PATH}`,
        REAL_GIT: gitBinary,
        CALLS: calls,
        FAIL_METADATA: '',
        FAIL_OBJECTS: '',
        FAIL_CHECKOUT: '',
        GITHUB_REPOSITORY: 'fixture/jovie',
        GITHUB_SERVER_URL: pathToFileURL(root).href,
        GITHUB_WORKSPACE: workspace,
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: root,
        CHECKOUT_REF: head,
        CHECKOUT_BASE: base,
        CHECKOUT_MAIN: 'true',
        CHECKOUT_DEPTH: '2',
        CHECKOUT_LOCATION: 'workspace',
        CHECKOUT_BUDGET: '50',
        ...overrides,
      },
      encoding: 'utf8',
      timeout: 10000,
    });
  };
  return { base, calls, git, head, main, mainTip, origin, output, run, workspace };
}

test('metadata and object packs recover independently, with an offline worktree', t => {
  const f = fixture(t);
  const result = f.run({ FAIL_METADATA: 'once', FAIL_OBJECTS: 'once', CHECKOUT_TOKEN: 'mock-fixture' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\nmetadata\nobjects\nobjects\ncheckout\n');
  assert.equal(f.git(f.workspace, 'rev-parse', 'HEAD'), f.head);
  assert.equal(f.git(f.workspace, 'rev-parse', 'refs/remotes/origin/main'), f.mainTip);
  assert.equal(f.git(f.workspace, '--no-lazy-fetch', 'cat-file', '-t', f.base), 'commit');
  assert.doesNotMatch(readFileSync(join(f.workspace, '.git/config'), 'utf8'), /extraheader|mock-fixture/i);
  assert.match(readFileSync(f.output, 'utf8'), new RegExp(`sha=${f.head}`));
});

test('persistent selected-object failure ends as a named infra failure (exit 75) without touching the worktree', t => {
  const f = fixture(t);
  const result = f.run({ FAIL_OBJECTS: 'always' });
  assert.equal(result.status, 75, result.stdout + result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\n' + 'objects\n'.repeat(5));
  assert.equal(readFileSync(f.output, 'utf8'), '');
  assert.match(result.stderr, /Infra failure \(exit 75\).*selected-blobs still failing after 5 attempt/);
});

test('persistent sparse materialization failure fails closed without writing a receipt', t => {
  const f = fixture(t);
  const result = f.run({ CHECKOUT_SPARSE: '/guard.mjs', FAIL_CHECKOUT: 'always' });
  assert.equal(result.status, 75, result.stdout + result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\n' + 'checkout\n'.repeat(5));
  assert.equal(readFileSync(f.output, 'utf8'), '');
  assert.match(result.stderr, /worktree still failing after 5 attempt/);
});

test('trusted sparse checkout exposes no candidate code and hydrates exact comparison inputs', t => {
  const f = fixture(t);
  const result = f.run({
    CHECKOUT_REF: 'main',
    CHECKOUT_HEAD: f.head,
    CHECKOUT_HYDRATE: 'guard.mjs\npayload.yml',
    CHECKOUT_SPARSE: '/guard.mjs',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  renameSync(f.origin, `${f.origin}.offline`);
  assert.equal(f.git(f.workspace, 'rev-parse', 'HEAD'), f.mainTip);
  assert.equal(readFileSync(join(f.workspace, 'guard.mjs'), 'utf8'), 'trusted guard\n');
  assert.equal(f.git(f.workspace, '--no-lazy-fetch', 'show', `${f.head}:payload.yml`), 'candidate policy input');
  assert.equal(f.git(f.workspace, '--no-lazy-fetch', 'show', `${f.base}:payload.yml`), 'predecessor policy input');
  f.git(f.workspace, '--no-lazy-fetch', 'switch', '--detach', f.head);
  assert.equal(readFileSync(join(f.workspace, 'guard.mjs'), 'utf8'), 'candidate is not the trusted guard\n');
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\nobjects\ncheckout\n');
});

test('coalesced history prehydrates the protected merge base and preserves offline rename and copy detection', t => {
  const f = fixture(t);
  const args = ['diff', '--name-status', '-M', '-C', f.main, f.head];
  const expected = f.git(f.origin, ...args);
  assert.match(expected, /\bR\d+\s+old\.txt\s+new\.txt/);
  const result = f.run({
    CHECKOUT_DEPTH: '0',
    CHECKOUT_HYDRATE_MERGE_BASE: 'true',
    CHECKOUT_HYDRATE_DIFF: 'true',
    CHECKOUT_HYDRATE: 'payload.yml',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  renameSync(f.origin, `${f.origin}.offline`);
  assert.equal(f.git(f.workspace, 'merge-base', 'origin/main', f.head), f.main);
  assert.equal(f.git(f.workspace, '--no-lazy-fetch', 'show', `${f.main}:payload.yml`), 'protected policy input');
  assert.equal(f.git(f.workspace, '--no-lazy-fetch', ...args), expected);
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\nobjects\ncheckout\n');
});

test('a connect outage retries with backoff for the whole default budget, then exits 75', t => {
  const f = fixture(t);
  const result = f.run({ FAIL_METADATA: 'always', CHECKOUT_BUDGET: '480' });
  assert.equal(result.status, 75, result.stdout + result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\n'.repeat(12));
  assert.match(result.stderr, /retrying in 60s/);
  assert.equal(readFileSync(f.output, 'utf8'), '');
});

test('a download cut off with a bad pack header is retried', t => {
  const f = fixture(t);
  const result = f.run({ FAIL_OBJECTS: 'pack-header' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\nobjects\nobjects\ncheckout\n');
  assert.match(result.stderr, /selected-blobs attempt 1 exited 128; retrying in 5s/);
  assert.match(result.stderr, /selected-blobs succeeded on attempt 2/);
});

test('a non-transport Git error fails fast with its own status and no retry', t => {
  const f = fixture(t);
  const result = f.run({ FAIL_METADATA: 'ref' });
  assert.equal(result.status, 128, result.stdout + result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'metadata\n');
  assert.match(result.stderr, /non-transport error on attempt 1; not retrying/);
});

test('budgets outside 15-900 seconds are rejected before any network operation', t => {
  const f = fixture(t);
  for (const budget of ['14', '901', '1000', '05']) {
    const result = f.run({ CHECKOUT_BUDGET: budget });
    assert.notEqual(result.status, 0, budget);
    assert.equal(readFileSync(f.calls, 'utf8'), '', budget);
  }
});

test('invalid candidate ref is rejected before any network operation', t => {
  const f = fixture(t);
  const result = f.run({ CHECKOUT_REF: 'main', CHECKOUT_HEAD: 'refs/heads/predecessor' });
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(f.calls, 'utf8'), '');
  assert.equal(readFileSync(f.output, 'utf8'), '');
});
