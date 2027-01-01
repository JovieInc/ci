import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runConsumerPinDrift } from '../guards/pin-drift-consumer.mjs';
import { evaluateBumpPrHealth, STALE_RED_MS } from '../guards/pin-bump-health.mjs';
import { pinBumpTargets } from '../scripts/pin-bump-targets.mjs';
import { consumerPinFromWorkflow } from '../scripts/pin-drift-alert.mjs';

const SHA = 'a'.repeat(40);
const repos = ['Jovie', 'summer-config', 'LogYourBody'];
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('shared company-guards Pin drift uses consumer gate, not fail-on-warn CLI', () => {
  const yml = read('.github/workflows/company-guards.yml');
  const job = yml.split('jobs:')[1] ?? '';
  assert.match(yml, /node \.company-ci\/guards\/pin-drift-consumer\.mjs/);
  assert.doesNotMatch(yml, /^\s+run:\s+node \.company-ci\/guards\/drift\.mjs\s*$/m);
  assert.match(job, /pull-requests:\s*read/);
  assert.match(job, /checks:\s*read/);
});

test('consumer pin drift gate: warn is success; stale bump and missing evidence still fail', async () => {
  const warn = { ok: false, level: 'warn', reason: 'behind' };
  const okHealth = async () => ({ ok: true, openBumps: 0 });
  assert.equal(await runConsumerPinDrift({
    pinned: SHA, repo: 'JovieInc/Jovie', token: 't', verify: async () => warn, health: okHealth,
  }), 0);
  assert.equal(await runConsumerPinDrift({
    pinned: SHA, repo: 'JovieInc/Jovie', token: 't',
    verify: async () => warn, health: async () => ({ ok: false, reason: 'stale red bump' }),
  }), 1);
  assert.equal(await runConsumerPinDrift({ pinned: 'not-a-sha', repo: 'JovieInc/Jovie' }), 2);
  assert.equal(await runConsumerPinDrift({
    pinned: SHA, repo: 'JovieInc/Jovie', token: 't',
    verify: async () => { throw new Error('GitHub evidence unavailable'); }, health: okHealth,
  }), 2);
  assert.equal(await runConsumerPinDrift({
    pinned: SHA, repo: 'JovieInc/Jovie', token: 't',
    verify: async () => ({ ok: true, level: 'ok' }),
    health: async () => { throw new Error('/repos/JovieInc/Jovie/pulls: HTTP 403'); },
  }), 0);
});

test('evaluateBumpPrHealth lists open PRs then prefix-filters SHA-suffixed bump branches', async () => {
  const paths = [];
  const gh = async (path) => {
    paths.push(path);
    if (path.includes('/pulls?')) {
      assert.equal(path.includes('head='), false, 'head= is an exact branch, not a prefix');
      return [{ number: 12, head: { ref: 'compounding/ci-pin-98e5f25c', sha: SHA } }];
    }
    return { check_runs: [] };
  };
  const r = await evaluateBumpPrHealth('JovieInc/Jovie', { token: 't', gh });
  assert.equal(r.ok, true);
  assert.equal(r.openBumps, 1);
  assert.ok(paths.some((p) => p.includes('page=1')));
});

test('evaluateBumpPrHealth fails when a bump PR has been red longer than 24h', async () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const gh = async (path) => {
    if (path.includes('/pulls?')) {
      return [{ number: 9, head: { ref: 'compounding/ci-pin-deadbeef', sha: 'b'.repeat(40) } }];
    }
    return {
      check_runs: [{
        status: 'completed',
        conclusion: 'failure',
        completed_at: new Date(now - STALE_RED_MS - 60_000).toISOString(),
      }],
    };
  };
  const r = await evaluateBumpPrHealth('JovieInc/Jovie', { token: 't', now, gh });
  assert.equal(r.ok, false);
  assert.match(r.reason, /#9/);
});

test('evaluateBumpPrHealth uses the earliest failing check, not the newest', async () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const gh = async (path) => {
    if (path.includes('/pulls?')) {
      return [{ number: 4, head: { ref: 'compounding/ci-pin-oldred', sha: 'c'.repeat(40) } }];
    }
    return {
      check_runs: [
        { status: 'completed', conclusion: 'failure', completed_at: new Date(now - STALE_RED_MS - 6 * 3_600_000).toISOString() },
        { status: 'completed', conclusion: 'failure', completed_at: new Date(now - 60_000).toISOString() },
      ],
    };
  };
  const stale = await evaluateBumpPrHealth('JovieInc/Jovie', { token: 't', now, gh });
  assert.equal(stale.ok, false);
  const recentGh = async (path) => {
    if (path.includes('/pulls?')) {
      return [{ number: 5, head: { ref: 'compounding/ci-pin-fresh', sha: 'd'.repeat(40) } }];
    }
    return {
      check_runs: [
        { status: 'completed', conclusion: 'failure', completed_at: new Date(now - 60_000).toISOString() },
        { status: 'completed', conclusion: 'failure', completed_at: new Date(now - 3_600_000).toISOString() },
      ],
    };
  };
  const fresh = await evaluateBumpPrHealth('JovieInc/Jovie', { token: 't', now, gh: recentGh });
  assert.equal(fresh.ok, true);
});

test('alert pin parser accepts workflow input pins and comment pins', () => {
  const sha = '1'.repeat(40);
  assert.equal(consumerPinFromWorkflow(`jobs:\n  guards:\n    with:\n      ci-ref: ${sha}\n`), sha);
  assert.equal(consumerPinFromWorkflow(`    ci-ref: '${sha}' # pin\n`), sha);
  assert.equal(consumerPinFromWorkflow(`# Shared suite\n# ci-ref: ${sha}\n`), sha);
  assert.equal(consumerPinFromWorkflow('name: Company Guards\n'), null);
  assert.match(read('.github/workflows/pin-drift-alert.yml'), /scripts\/pin-drift-alert\.mjs/);
});

test('pin-bump dispatch scopes to a requested consumer; unknown payload fails closed', () => {
  assert.deepEqual(pinBumpTargets(repos, { eventName: 'push' }), repos);
  assert.deepEqual(pinBumpTargets(repos, { eventName: 'repository_dispatch', requestedConsumer: 'LogYourBody' }), ['LogYourBody']);
  assert.throws(() => pinBumpTargets(repos, { eventName: 'repository_dispatch', requestedConsumer: 'not-a-consumer' }), /unknown consumer/);
  const yml = read('.github/workflows/pin-bump.yml');
  assert.match(yml, /REQUESTED_CONSUMER/);
  assert.match(yml, /scripts\/pin-bump-targets\.mjs/);
  assert.match(yml, /already exists; continuing remaining consumers/);
});
