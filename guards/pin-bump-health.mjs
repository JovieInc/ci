#!/usr/bin/env node
// Fail consumer CI only when an open compounding/ci-pin-* bump PR has been red >24h.
import { fileURLToPath } from 'node:url';

export const STALE_RED_MS = 24 * 3_600_000;

const isSha = (sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);

async function gh(path, token) {
  const r = await fetch(`https://api.github.com${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

async function listOpenPulls(owner, repo, token, ghFn) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await ghFn(`/repos/${owner}/${repo}/pulls?state=open&per_page=100&page=${page}`, token);
    if (!Array.isArray(batch) || !batch.length) break;
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

/**
 * @param {string} ownerRepo - e.g. JovieInc/Jovie
 * @param {object} [opts]
 * @param {string} [opts.token]
 * @param {number} [opts.now]
 */
export async function evaluateBumpPrHealth(ownerRepo, { token = process.env.GITHUB_TOKEN, now = Date.now(), gh: ghFn = gh } = {}) {
  if (!token) throw new Error('GITHUB_TOKEN required for bump PR health');
  const [owner, repo] = ownerRepo.split('/');
  // GitHub's `head` query is an exact owner:branch, not a prefix — list then filter.
  const prs = await listOpenPulls(owner, repo, token, ghFn);
  const bumps = prs.filter((p) => p.head?.ref?.startsWith('compounding/ci-pin-'));
  if (!bumps.length) {
    return { ok: true, level: 'ok', openBumps: 0 };
  }

  for (const pr of bumps) {
    const rollup = await ghFn(`/repos/${owner}/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`, token);
    const runs = rollup.check_runs ?? [];
    const failing = runs.filter((c) => c.status === 'completed' && c.conclusion === 'failure');
    if (!failing.length) continue;
    const failedAt = Math.max(...failing.map((c) => (c.completed_at ? Date.parse(c.completed_at) : Number.NaN)).filter(Number.isFinite));
    const ageMs = now - failedAt;
    if (Number.isFinite(failedAt) && ageMs > STALE_RED_MS) {
      return {
        ok: false,
        level: 'fail',
        reason: `open bump PR #${pr.number} (${pr.head.ref}) has been failing checks for ${(ageMs / 3_600_000).toFixed(0)}h (limit 24h)`,
        pr: pr.number,
        headRef: pr.head.ref,
      };
    }
  }
  return { ok: true, level: 'ok', openBumps: bumps.length };
}

export async function requestPinBumpDispatch({ consumerRepo = process.env.GITHUB_REPOSITORY, pinned = process.env.CI_PIN, token = process.env.GITHUB_TOKEN } = {}) {
  if (!token || !consumerRepo) return { dispatched: false, reason: 'missing token or repository' };
  if (!isSha(pinned)) return { dispatched: false, reason: 'invalid CI_PIN' };
  const r = await fetch('https://api.github.com/repos/JovieInc/ci/dispatches', {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      event_type: 'ci-pin-bump',
      client_payload: { consumer: consumerRepo.split('/')[1], pinned },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 204) return { dispatched: true };
  const text = await r.text();
  return { dispatched: false, reason: `HTTP ${r.status}: ${text.slice(0, 200)}` };
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    console.error('pin-bump-health: GITHUB_REPOSITORY required');
    process.exitCode = 2;
    return;
  }
  try {
    const r = await evaluateBumpPrHealth(repo);
    if (!r.ok) {
      console.error(`pin-bump-health: ${r.reason}`);
      process.exitCode = 1;
      return;
    }
    console.log(`pin-bump-health: ok (${r.openBumps ?? 0} open bump PR(s))`);
  } catch (e) {
    console.error(`pin-bump-health could not be evaluated: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();