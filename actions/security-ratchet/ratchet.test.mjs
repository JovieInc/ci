import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCurrentAnalysis, newBlocking, baselineVerdict, countBySeverity, severityOf, main } from './ratchet.mjs';
const al = (id, path, sev, rsev = 'warning', number = 42) => ({ number, rule: { id, security_severity_level: sev, severity: rsev }, tool: { name: 't' }, most_recent_instance: { location: { path } } });
test('only new critical/high blocks; existing backlog does not', () => {
  const base = [al('a', 'x', 'critical')];
  const pr = [al('a', 'x', 'critical'), al('b', 'y', 'high', 'warning', 43), al('c', 'z', 'medium')];
  assert.deepEqual(newBlocking(pr, base).map((a) => a.rule.id), ['b']);
});
test('semgrep error maps to high', () => assert.equal(severityOf(al('s', 'p', null, 'error')), 'high'));
test('baseline only shrinks', () => {
  const b = { critical: 3, high: 10, medium: 5, low: 1, total: 20 };
  assert.equal(baselineVerdict(countBySeverity([al('a', 'p', 'high')]), b).ok, true);
  assert.equal(baselineVerdict(countBySeverity([al('a', 'p', 'high')]), b).lowered.high, 1);
  const grown = baselineVerdict({ critical: 4, high: 1, medium: 0, low: 0, total: 5 }, b);
  assert.equal(grown.ok, false);
});

test('additional instance of same rule and file is new', () => {
  const a = al('a', 'x', 'high');
  assert.equal(newBlocking([a, a], [a]).length, 1);
  assert.equal(newBlocking([a], [a, a]).length, 0);
});
test('alert identity follows moved alerts and distinguishes separate alerts', () => {
  const existing = al('a', 'old.mjs', 'high');
  const moved = al('a', 'new.mjs', 'high');
  const separate = al('a', 'old.mjs', 'high', 'warning', 43);
  assert.deepEqual(newBlocking([moved, separate], [existing]), [separate]);
});
test('stale analysis cannot certify current commit', () => {
  assert.equal(hasCurrentAnalysis([{commit_sha: 'old'}], 'new'), false);
  assert.equal(hasCurrentAnalysis([{commit_sha: 'new'}], 'new'), true);
  assert.equal(hasCurrentAnalysis([{commit_sha: undefined}], undefined), false);
  assert.equal(hasCurrentAnalysis([{commit_sha: 'new', error: 'analysis failed'}], 'new'), false);
});

const runPr = async ({ request, waitMinutes = '1' }) => {
  const exits = [], messages = [];
  await main({
    args: ['pr'],
    env: {
      GITHUB_REPOSITORY: 'owner/repo',
      PR_NUMBER: '7',
      BASE_REF: 'main',
      GITHUB_SHA: 'current',
      WAIT_MINUTES: waitMinutes,
    },
    request,
    now: () => 0,
    sleep: async () => {},
    exit: (code) => exits.push(code),
    log: (message) => messages.push(message),
    error: (message) => messages.push(message),
  });
  assert.equal(exits.length, 1);
  return { code: exits[0], messages };
};

test('missing current analysis is indeterminate', async () => {
  const result = await runPr({
    waitMinutes: '0',
    request: async () => assert.fail('timed-out analysis must not fetch alerts'),
  });
  assert.equal(result.code, 2);
  assert.match(result.messages[0], /indeterminate: no code-scanning analysis/);
});

test('unreadable code scanning is indeterminate', async () => {
  for (const status of [403, 404]) {
    const result = await runPr({
      request: async () => { throw Object.assign(new Error(`${status} analyses`), { status }); },
    });
    assert.equal(result.code, 2);
    assert.match(result.messages[0], /indeterminate: .*code scanning unreadable or disabled/);
  }
});

test('current clean analysis still succeeds', async () => {
  const result = await runPr({
    request: async (path) => path.includes('/analyses?') ? [{ commit_sha: 'current' }] : [],
  });
  assert.equal(result.code, 0);
  assert.deepEqual(result.messages, []);
});

test('new blocking alert still fails', async () => {
  const result = await runPr({
    request: async (path) => {
      if (path.includes('/analyses?')) return [{ commit_sha: 'current' }];
      if (path.includes('refs%2Fpull%2F7%2Fmerge')) return [al('new-high', 'src/new.mjs', 'high')];
      return [];
    },
  });
  assert.equal(result.code, 1);
  assert.match(result.messages[0], /new high new-high/);
});
