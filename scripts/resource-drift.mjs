#!/usr/bin/env node
// Daily resource drift scan. Lists actual GitHub repos (JovieInc, meetjovie, personal),
// Vercel projects and Doppler projects, compares with canon/resources.json and emits a
// report of duplicates / unregistered / orphaned resources with a PROPOSED action.
// Never deletes anything. Sources without credentials are reported as skipped.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { keyOf } from '../guards/resources.mjs';

const GITHUB_REPOSITORIES_QUERY = `
  query ResourceDriftRepositories($owner: String!, $after: String) {
    repositoryOwner(login: $owner) {
      repositories(first: 100, after: $after, orderBy: { field: NAME, direction: ASC }) {
        nodes { name isArchived }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;
const VERCEL_SCOPES = ['jovie', 'tim-white-s-team'];
const PAGE_SIZE = 100;

export function classify(registry, actual) {
  const findings = [];
  const byKey = new Map(registry.resources.map((r) => [`${r.kind}:${r.name.toLowerCase()}`, r]));
  const seen = new Set();
  for (const [kind, names] of Object.entries(actual)) {
    for (const name of names) {
      const key = `${kind}:${name.toLowerCase()}`;
      seen.add(key);
      const e = byKey.get(key);
      if (!e) {
        const nonCanon = kind === 'github-repo' && registry.nonCanonicalGithubOwners.includes(name.split('/')[0]);
        findings.push({ kind, name, type: 'unregistered', proposedAction: nonCanon ? 'migrate to JovieInc if needed, else archive (needs Tim\'s yes)' : 'register with owner and purpose, or delete (needs Tim\'s yes)' });
      } else if (['duplicate', 'unregistered', 'dormant', 'shadow', 'deleted'].includes(e.status)) {
        findings.push({ kind, name, type: e.status, proposedAction: e.proposedAction || 'review (needs Tim\'s yes)' });
      }
    }
  }
  for (const r of registry.resources) {
    if (['canonical', 'missing'].includes(r.status) && actual[r.kind] && !seen.has(`${r.kind}:${r.name.toLowerCase()}`)) {
      // GitHub API results are credential-scoped and exclude archived repos.
      // Absence from that observation cannot prove a registered repo is gone.
      const unknown = r.kind === 'github-repo';
      findings.push({ kind: r.kind, name: r.name, type: unknown ? 'unknown' : 'orphaned', proposedAction: unknown
        ? 'repository not observed: verify access, archival status and listing coverage before changing the registry'
        : 'registry entry has no live resource: remove entry or recreate' });
    }
  }
  // Live near-duplicates: two observed resources of a kind whose names normalize to the same
  // key (jovie / jovie-v1, v0-new-project-<random> x2) are flagged even if both are registered.
  for (const [kind, names] of Object.entries(actual)) {
    const byNorm = new Map();
    for (const n of names) { const k = keyOf(kind, n); byNorm.set(k, [...(byNorm.get(k) || []), n]); }
    for (const [k, ns] of byNorm) if (k && ns.length > 1) findings.push({ kind, name: ns.join(' + '), type: 'near-duplicate', proposedAction: `names normalize to "${k}"; keep one canonical, mark the rest duplicateOf (deletes need Tim's yes)` });
  }
  return findings;
}

async function requestJson(request, url, init, source) {
  const response = await request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`);
  return response.json();
}

function token(value, source) {
  if (!value) throw new Error(`${source}: token is not configured`);
  return value;
}

async function githubRepositories(request, auth, owners) {
  const repos = [];
  for (const owner of owners) {
    let after = null;
    do {
      const payload = await requestJson(request, 'https://api.github.com/graphql', {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${auth}`,
          'Content-Type': 'application/json',
          'User-Agent': 'resource-drift-scan',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: JSON.stringify({ query: GITHUB_REPOSITORIES_QUERY, variables: { owner, after } }),
      }, `github owner ${owner}`);
      if (payload.errors?.length) throw new Error(`github owner ${owner}: ${payload.errors[0].message}`);
      const connection = payload.data?.repositoryOwner?.repositories;
      if (!connection) throw new Error(`github owner ${owner}: repository list unavailable`);
      for (const repo of connection.nodes) if (!repo.isArchived) repos.push(`${owner}/${repo.name}`);
      if (connection.pageInfo.hasNextPage && !connection.pageInfo.endCursor) {
        throw new Error(`github owner ${owner}: missing pagination cursor`);
      }
      after = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    } while (after);
  }
  return repos;
}

async function vercelProjects(request, auth) {
  const names = [];
  for (const scope of VERCEL_SCOPES) {
    let from = null;
    do {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE), slug: scope });
      if (from) query.set('from', from);
      const payload = await requestJson(request, `https://api.vercel.com/v9/projects?${query}`, {
        headers: { Authorization: `Bearer ${auth}` },
      }, `vercel scope ${scope}`);
      if (!Array.isArray(payload.projects)) throw new Error(`vercel scope ${scope}: project list unavailable`);
      names.push(...payload.projects.map((project) => project.name));
      const next = payload.pagination?.next;
      if (next != null && String(next) === from) throw new Error(`vercel scope ${scope}: repeated pagination cursor`);
      from = next == null ? null : String(next);
    } while (from);
  }
  return [...new Set(names)];
}

async function dopplerProjects(request, auth) {
  const names = [];
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({ page: String(page), per_page: String(PAGE_SIZE) });
    const payload = await requestJson(request, `https://api.doppler.com/v3/projects?${query}`, {
      headers: { Authorization: `Bearer ${auth}` },
    }, 'doppler');
    if (!Array.isArray(payload.projects)) throw new Error('doppler: project list unavailable');
    names.push(...payload.projects.map((project) => project.slug ?? project.name));
    if (payload.projects.length < PAGE_SIZE) return names;
  }
}

const errorLine = (error) => String(error?.message ?? error).split('\n')[0];

export async function collect(registry, { request = globalThis.fetch, env = process.env } = {}) {
  const actual = {}; const skipped = [];
  try {
    actual['github-repo'] = await githubRepositories(request, token(env.GH_TOKEN, 'github'), ['JovieInc', ...registry.nonCanonicalGithubOwners]);
  } catch (error) { skipped.push(`github: ${errorLine(error)}`); }
  try {
    actual['vercel-project'] = await vercelProjects(request, token(env.VERCEL_TOKEN, 'vercel'));
  } catch (error) { skipped.push(`vercel: ${errorLine(error)}`); }
  try {
    actual['doppler-project'] = await dopplerProjects(request, token(env.DOPPLER_TOKEN, 'doppler'));
  } catch (error) { skipped.push(`doppler: ${errorLine(error)}`); }
  return { actual, skipped };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const registry = JSON.parse(readFileSync(new URL('../canon/resources.json', import.meta.url), 'utf8'));
  const { actual, skipped } = await collect(registry);
  const findings = classify(registry, actual);
  console.log(JSON.stringify({ scannedAt: new Date().toISOString(), skipped, counts: Object.fromEntries(Object.entries(actual).map(([k, v]) => [k, v.length])), findings }, null, 1));
}
