#!/usr/bin/env node
// Pin drift: warn when the consumer pin is behind canon/guards on ci main.
// Hard fail is reserved for bump-bot health (pin-bump-health.mjs), not age alone.
import { fileURLToPath } from 'node:url';

export const WARN_AGE_H = 24;
/** @deprecated Age alone no longer fails consumer CI; kept for alerts and docs. */
export const MAX_AGE_H = 72;

export function evaluate(pinned, commits, now = Date.now(), ahead = null) {
  // commits: newest-first list of {sha, date} touching canon/guards on main.
  // ahead: SHAs on main the pin does not contain (compare pin...main), or null when unknown.
  const idx = commits.findIndex((c) => c.sha === pinned);
  const unpulled = ahead ? commits.filter((c) => ahead.has(c.sha)) : idx < 0 ? commits : commits.slice(0, idx);
  if (!unpulled.length) return { ok: true, level: 'ok' };
  const oldest = unpulled[unpulled.length - 1];
  const ageH = (now - Date.parse(oldest.date)) / 3600_000;
  const reason = `pin ${String(pinned).slice(0, 8)} is ${unpulled.length} canon/guard commit(s) behind; oldest unpulled is ${ageH.toFixed(0)}h old`;
  return {
    ok: false,
    level: 'warn',
    reason,
    ageH,
    warnAge: ageH > WARN_AGE_H,
    unpulledCount: unpulled.length,
  };
}

async function api(path) {
  const r = await fetch(`https://api.github.com/repos/JovieInc/ci/${path}`, {
    headers: { accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

export async function verifyPin(pinned, readApi = api) {
  const { sha: main } = await readApi('commits/main');
  if (!isSha(main)) throw new Error('GitHub did not identify the main revision');
  const cmp = await readApi(`compare/${encodeURIComponent(pinned)}...${main}`);
  if (!['ahead', 'identical'].includes(cmp.status) || !Array.isArray(cmp.commits) ||
      cmp.ahead_by !== cmp.commits.length || cmp.commits.some((c) => !isSha(c.sha))) {
    throw new Error('GitHub did not provide a complete comparison from the pin to main');
  }
  if (!cmp.commits.length) return { ok: true, level: 'ok' };
  const seen = new Map();
  const histories = await Promise.all(['canon', 'guards', '.github/workflows/company-guards.yml'].map(
    (path) => readApi(`commits?sha=${main}&path=${encodeURIComponent(path)}&per_page=100`),
  ));
  for (const history of histories) {
    if (!Array.isArray(history) || history.some((c) => !isSha(c.sha) || !Number.isFinite(Date.parse(c.commit?.committer?.date)))) {
      throw new Error('GitHub did not provide valid policy history');
    }
    for (const c of history) seen.set(c.sha, { sha: c.sha, date: c.commit.committer.date });
  }
  const ahead = new Set(cmp.commits.map((c) => c.sha));
  for (const history of histories) {
    if (history.length === 100 && history.every((c) => ahead.has(c.sha))) {
      throw new Error('GitHub returned an incomplete policy history');
    }
  }
  const commits = [...seen.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  return evaluate(pinned, commits, Date.now(), ahead);
}

const isSha = (sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);

/** @returns {Promise<number>} exit code: 0 ok, 3 warn (behind), 2 unknown evidence */
export async function runPinDriftCli(pinned = process.env.CI_PIN) {
  if (!isSha(pinned)) {
    console.error('pin-drift: CI_PIN must be a full commit SHA');
    return 2;
  }
  try {
    const r = await verifyPin(pinned);
    if (r.ok) {
      console.log('pin-drift: ok');
      return 0;
    }
    if (r.level === 'warn') {
      console.warn(`pin-drift: warning: ${r.reason}`);
      return 3;
    }
    console.error(`pin-drift: ${r.reason}`);
    return 1;
  } catch (e) {
    console.error(`pin-drift could not be evaluated: ${e.message}`);
    return 2;
  }
}

async function main() {
  process.exitCode = await runPinDriftCli();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();