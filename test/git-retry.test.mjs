import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('../actions/git-retry/run.sh', import.meta.url));
const gitBinary = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'git-retry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'origin');
  const clone = join(root, 'clone');
  const bin = join(root, 'bin');
  const calls = join(root, 'calls');
  for (const path of [origin, bin]) mkdirSync(path, { recursive: true });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (cwd, ...args) => execFileSync(gitBinary, args, { cwd, env, encoding: 'utf8' }).trim();
  git(origin, 'init', '-q', '--initial-branch=main');
  git(origin, 'config', 'user.name', 'Retry fixture');
  git(origin, 'config', 'user.email', 'retry@example.invalid');
  writeFileSync(join(origin, 'a.txt'), 'one\n');
  git(origin, 'add', '.');
  git(origin, 'commit', '-qm', 'one');
  git(root, 'clone', '-q', origin, clone);
  writeFileSync(join(origin, 'a.txt'), 'two\n');
  git(origin, 'commit', '-qam', 'two');
  const tip = git(origin, 'rev-parse', 'HEAD');
  writeFileSync(join(bin, 'git'), `#!/usr/bin/env bash
if [[ "$1" == fetch ]]; then
  count=$(wc -l < "$CALLS")
  echo fetch >> "$CALLS"
  if [[ "$FAIL" == always || "$FAIL" == once && "$count" == 0 ]]; then
    echo 'fatal: unable to access: The requested URL returned error: 503' >&2
    exit 128
  fi
  if env | grep -q '^GIT_CONFIG_VALUE_[0-9]*=AUTHORIZATION'; then echo auth >> "$CALLS"; fi
fi
exec "$REAL_GIT" "$@"
`, { mode: 0o755 });
  writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'timeout'), `#!/usr/bin/env bash
echo "$2 stall=$GIT_HTTP_LOW_SPEED_LIMIT/$GIT_HTTP_LOW_SPEED_TIME" >> "$TIMEOUTS"
if [[ "$HANG" == always ]]; then echo fetch >> "$CALLS"; exit 124; fi
shift 2
exec "$@"
`, { mode: 0o755 });
  const timeouts = join(root, 'timeouts');
  const run = overrides => {
    writeFileSync(calls, '');
    writeFileSync(timeouts, '');
    return spawnSync('bash', [script], {
      cwd: clone,
      env: {
        ...env,
        PATH: `${bin}:${env.PATH}`,
        REAL_GIT: gitBinary,
        CALLS: calls,
        TIMEOUTS: timeouts,
        FAIL: '',
        HANG: '',
        RUNNER_TEMP: root,
        GITHUB_SERVER_URL: pathToFileURL(root).href,
        GIT_RETRY_ARGS: 'fetch\n  --no-tags\norigin\n\nmain',
        GIT_RETRY_STAGE: 'fetch-base',
        GIT_RETRY_BUDGET: '480',
        GIT_RETRY_TOKEN: '',
        ...overrides,
      },
      encoding: 'utf8',
      timeout: 10000,
    });
  };
  return { calls, clone, git, run, timeouts, tip };
}

test('a 503 blip is retried and the fetch lands', t => {
  const f = fixture(t);
  const result = f.run({ FAIL: 'once' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'fetch\nfetch\n');
  assert.equal(f.git(f.clone, 'rev-parse', 'origin/main'), f.tip);
  assert.match(result.stderr, /Git transport blip.*fetch-base attempt 1 exited 128/);
});

test('an exhausted budget exits 75 with a named infra annotation', t => {
  const f = fixture(t);
  const result = f.run({ FAIL: 'always' });
  assert.equal(result.status, 75, result.stderr);
  assert.equal(readFileSync(f.calls, 'utf8'), 'fetch\n'.repeat(12));
  assert.match(result.stderr, /::error title=Infra failure \(exit 75\): Git transport::.*fetch-base still failing after 12 attempt/);
});

test('a token is sent per command, never persisted, and skipped when credentials are already persisted', t => {
  const f = fixture(t);
  assert.equal(f.run({ GIT_RETRY_TOKEN: 'mock-fixture' }).status, 0);
  assert.equal(readFileSync(f.calls, 'utf8'), 'fetch\nauth\n');
  assert.doesNotMatch(readFileSync(join(f.clone, '.git/config'), 'utf8'), /extraheader|mock-fixture/i);
  f.git(f.clone, 'config', `http.${pathToFileURL(join(f.clone, '..')).href}/.extraheader`, 'AUTHORIZATION: basic persisted');
  assert.equal(f.run({ GIT_RETRY_TOKEN: 'mock-fixture' }).status, 0);
  assert.equal(readFileSync(f.calls, 'utf8'), 'fetch\n');
});

test('bad inputs are rejected before any git call', t => {
  const f = fixture(t);
  for (const overrides of [{ GIT_RETRY_ARGS: '\n  \n' }, { GIT_RETRY_STAGE: 'bad stage' }, { GIT_RETRY_BUDGET: '1000' }]) {
    const result = f.run(overrides);
    assert.notEqual(result.status, 0, JSON.stringify(overrides));
    assert.equal(readFileSync(f.calls, 'utf8'), '', JSON.stringify(overrides));
  }
});

test('a hung attempt gets a third of the budget, so a stall still leaves room to retry', t => {
  const f = fixture(t);
  for (const [budget, cap] of [['180', '60s'], ['45', '30s'], ['900', '180s']]) {
    const result = f.run({ HANG: 'always', GIT_RETRY_BUDGET: budget });
    assert.equal(result.status, 75, result.stderr);
    const limits = readFileSync(f.timeouts, 'utf8').trim().split('\n');
    assert.ok(limits.length > 1, `${budget}: ${limits}`);
    assert.equal(limits[0], `${cap} stall=1024/45`, budget);
    assert.match(result.stderr, /attempt 1 exited 124; retrying/);
  }
});
