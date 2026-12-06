#!/usr/bin/env node
// Launch guard and freshness scan for public apps (canon/PUBLIC-APP-CERTIFICATION.md).
//
// 1. Classification: every canonical domain and company Vercel project in
//    canon/resources.json is either a surface of a registered app or listed in
//    notApps with a reason. A new public surface cannot appear unclassified.
// 2. Receipts (daily run only, --receipts): every app at stage "public" has a
//    passing certification receipt younger than maxReceiptAgeDays, read from its
//    repo's GitHub deployments (environment "certification"). Before an app's
//    enforceFrom date a missing receipt is a warning; after it, a failure. This
//    reads the GitHub API, so PR runs skip it and stay hermetic; the daily run
//    keeps one open issue while any public app lacks a fresh passing receipt.
import { readFileSync } from 'node:fs';
import { DEPLOYMENT_SUMMARY_SCHEMA, verifyDeploymentSummary } from '../certify/deployment-summary.mjs';
import { fileURLToPath } from 'node:url';
import { RECEIPT_SCHEMA, receiptDigest, verifyReceipt } from '../certify/receipt.mjs';

const root = new URL('..', import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

export function classify(registry, resources, consumers = { repos: [] }) {
  const fails = [];
  // A registered app's repo must get pin bumps, or it never receives the scaffold and guards.
  for (const a of registry.apps) {
    const name = a.repo.split('/')[1];
    if (!consumers.repos.includes(name)) fails.push(`${a.id}: repo ${a.repo} is not in canon/consumers.json, so it never gets the certification scaffold`);
  }
  const covered = new Set();
  for (const a of registry.apps) for (const s of a.surfaces || []) if (s.name) covered.add(`${s.kind}:${s.name}`);
  for (const n of registry.notApps || []) {
    if (!n.reason) fails.push(`notApps ${n.kind}:${n.name} has no reason`);
    covered.add(`${n.kind}:${n.name}`);
  }
  for (const r of resources.resources) {
    const surface = (r.kind === 'domain' || (r.kind === 'vercel-project' && r.team === 'jovie')) && r.status === 'canonical';
    if (surface && !covered.has(`${r.kind}:${r.name}`)) {
      fails.push(`${r.kind} ${r.name} (${r.purpose}) is not classified in canon/public-apps.json: register it as an app surface or list it in notApps with a reason`);
    }
  }
  const ids = registry.apps.map((a) => a.id);
  for (const id of new Set(ids)) if (ids.filter((x) => x === id).length > 1) fails.push(`duplicate app id ${id}`);
  for (const a of registry.apps) {
    if (!['prelaunch', 'public', 'dormant'].includes(a.stage)) fails.push(`${a.id}: bad stage ${a.stage}`);
    if (!['standard', 'health'].includes(a.dataClass)) fails.push(`${a.id}: bad dataClass ${a.dataClass}`);
    if (a.stage !== 'dormant' && !a.enforceFrom) fails.push(`${a.id}: enforceFrom required (default: registration + ${registry.defaultEnforceDays} days)`);
  }
  return fails;
}

/**
 * Decide receipt authenticity and freshness for one app from its latest certification deployment.
 * @param {{ app: any, latest: null | { state: string, createdAt: string, description?: string,
 *   repository: string, ref: string, sha: string, payload: any }, maxAgeDays: number,
 *   key?: string, now?: number }} input
 */
export function receiptVerdict({ app, latest, maxAgeDays,
  key = process.env.CERT_RECEIPT_SIGNING_KEY, now = Date.now() }) {
  if (app.stage !== 'public') return { ok: true, level: 'skip' };
  const grace = app.enforceFrom && Date.parse(app.enforceFrom) > now;
  const level = grace ? 'warn' : 'fail';
  if (!latest) return { ok: false, level, reason: `${app.id}: no certification receipt yet` };
  if (latest.state !== 'success') return { ok: false, level, reason: `${app.id}: latest certification is ${latest.state} (${latest.description ?? 'no detail'})` };
  const payload = latest.payload;
  const summary = payload?.schema === DEPLOYMENT_SUMMARY_SCHEMA;
  const receipt = summary ? payload : payload?.receipt;
  const authentic = summary
    ? verifyDeploymentSummary(payload, { key, repository: app.repo })
    : verifyReceipt(receipt, { key, repository: app.repo });
  if (!authentic || receipt.verdict !== 'certified') {
    return { ok: false, level, reason: `${app.id}: latest certification receipt is not authentic and certified` };
  }
  if (!summary && (payload.schema !== RECEIPT_SCHEMA || payload.digest !== receiptDigest(receipt) ||
      payload.app !== receipt.app || payload.verdict !== receipt.verdict || payload.runId !== receipt.runId)) {
    return { ok: false, level, reason: `${app.id}: deployment payload does not match its signed receipt` };
  }
  if (receipt.app !== app.id) return { ok: false, level, reason: `${app.id}: certification receipt is for ${receipt.app}` };
  if (typeof receipt.runId !== 'string' || !receipt.runId.trim()) {
    return { ok: false, level, reason: `${app.id}: certification receipt has no run id` };
  }
  if (latest.repository?.toLowerCase() !== app.repo?.toLowerCase()) {
    return { ok: false, level, reason: `${app.id}: certification receipt came from the wrong repository` };
  }
  const receiptSha = typeof receipt.sha === 'string' && /^[a-f0-9]{40,64}$/i.test(receipt.sha)
    ? receipt.sha.toLowerCase() : null;
  if (!receiptSha || (typeof latest.ref === 'string' ? latest.ref.toLowerCase() : null) !== receiptSha || (typeof latest.sha === 'string' ? latest.sha.toLowerCase() : null) !== receiptSha) {
    return { ok: false, level, reason: `${app.id}: certification deployment does not match receipt SHA ${receipt.sha}` };
  }
  for (const [name, value] of [['receipt', receipt.finishedAt], ['deployment', latest.createdAt]]) {
    const ageDays = (now - Date.parse(value)) / 86_400_000;
    if (!Number.isFinite(ageDays) || ageDays < 0) {
      return { ok: false, level, reason: `${app.id}: certification ${name} time is invalid` };
    }
    if (ageDays > maxAgeDays) {
      return { ok: false, level, reason: `${app.id}: certification ${name} is ${ageDays.toFixed(1)} days old (max ${maxAgeDays})` };
    }
  }
  return { ok: true, level: 'ok' };
}

function deploymentPayload(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

async function latestReceipt(repo, env, token) {
  const h = { Accept: 'application/vnd.github+json', 'User-Agent': 'public-app-scan', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const deps = await fetch(`https://api.github.com/repos/${repo}/deployments?environment=${env}&per_page=1`, { headers: h });
  if (!deps.ok) throw new Error(`${repo}: deployments ${deps.status}`);
  const [d] = await deps.json();
  if (!d) return null;
  const st = await fetch(`https://api.github.com/repos/${repo}/deployments/${d.id}/statuses?per_page=1`, { headers: h });
  if (!st.ok) throw new Error(`${repo}: statuses ${st.status}`);
  const [s] = await st.json();
  return { state: s?.state ?? 'pending', createdAt: d.created_at, description: s?.description,
    repository: repo, ref: d.ref, sha: d.sha, payload: deploymentPayload(d.payload) };
}

async function main({ receipts = false } = {}) {
  const registry = read('canon/public-apps.json');
  const fails = classify(registry, read('canon/resources.json'), read('canon/consumers.json'));
  const warns = [];
  for (const app of receipts ? registry.apps.filter((a) => a.stage === 'public') : []) {
    let latest;
    try {
      latest = await latestReceipt(app.repo, registry.receiptEnvironment, process.env.GITHUB_TOKEN);
    } catch (err) {
      // Cannot read the store: not green. Strict fold.
      fails.push(`${app.id}: cannot read certification receipts (${err.message})`);
      continue;
    }
    const v = receiptVerdict({ app, latest, maxAgeDays: registry.maxReceiptAgeDays,
      key: process.env.CERT_RECEIPT_SIGNING_KEY });
    if (!v.ok) (v.level === 'warn' ? warns : fails).push(v.reason + (v.level === 'warn' ? ` (enforced from ${app.enforceFrom})` : ''));
  }
  for (const w of warns) console.log(`::warning::${w}`);
  for (const f of fails) console.error(`::error::${f}`);
  console.log(`public-app-scan: ${fails.length ? 'FAIL' : 'ok'} (${fails.length} failing, ${warns.length} warnings${receipts ? '' : '; receipts not checked, daily run only'})`);
  if (fails.length) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main({ receipts: process.argv.includes('--receipts') });
