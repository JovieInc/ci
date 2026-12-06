#!/usr/bin/env node
// Pin drift: fail when the consumer's pinned ci SHA is more than MAX_AGE_H behind
// the newest commit that touched canon/ or guards/. Unknown evidence fails the check.
import { fileURLToPath } from 'node:url';

export const MAX_AGE_H = 72;

export function evaluate(pinned, commits, now = Date.now(), ahead = null) {
  // commits: newest-first list of {sha, date} touching canon/guards on main.
  // ahead: SHAs on main the pin does not contain (compare pin...main), or null when unknown.
  // With it, a pin on a commit that touched neither canon nor guards (main's HEAD, say) is current;
  // without it, a pin is only found when it is itself one of those commits.
  const idx = commits.findIndex((c) => c.sha === pinned);
  const unpulled = ahead ? commits.filter((c) => ahead.has(c.sha)) : idx < 0 ? commits : commits.slice(0, idx);
  if (!unpulled.length) return { ok: true };
  const oldest = unpulled[unpulled.length - 1];
  const ageH = (now - Date.parse(oldest.date)) / 3600_000;
  return ageH > MAX_AGE_H
    ? { ok: false, reason: `pin ${String(pinned).slice(0, 8)} is ${unpulled.length} canon/guard commit(s) behind; oldest unpulled is ${ageH.toFixed(0)}h old (limit ${MAX_AGE_H}h)` }
    : { ok: true };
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
  if (!cmp.commits.length) return { ok: true };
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
  // Every path history must reach a commit the pin already contains, unless
  // GitHub returned a full final page for that path.
  for (const history of histories) {
    if (history.length === 100 && history.every((c) => ahead.has(c.sha))) {
      throw new Error('GitHub returned an incomplete policy history');
    }
  }
  const commits = [...seen.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  return evaluate(pinned, commits, Date.now(), ahead);
}

const isSha = (sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);

async function main() {
  const pinned = process.env.CI_PIN;
  if (!isSha(pinned)) { console.error('pin-drift: CI_PIN must be a full commit SHA'); process.exitCode = 2; return; }
  try {
    const r = await verifyPin(pinned);
    if (!r.ok) { console.error(`pin-drift: ${r.reason}`); process.exit(1); }
    console.log('pin-drift: ok');
  } catch (e) {
    console.error(`pin-drift could not be evaluated: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
