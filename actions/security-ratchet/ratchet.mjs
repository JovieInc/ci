// Security ratchet. "Never add, baseline shrinks only."
//   pr:       fail when the PR ref has code-scanning alerts that the base ref does not, at critical/high.
//   baseline: fail when open alerts on the default branch exceed .github/security-baseline.json; --write lowers it.
// Pure helpers are exported for tests. Secret values are never read or printed.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

export const BLOCKING = new Set(['critical', 'high']);

export function severityOf(alert) {
  const s = alert.rule?.security_severity_level;
  if (s) return s;
  return alert.rule?.severity === 'error' ? 'high' : alert.rule?.severity || 'note';
}

// The alert number identifies the same GitHub alert across branch instances,
// including when its location moves between the base and PR analyses.
export const keyOf = (a) => Number.isSafeInteger(a.number) && a.number > 0 ? a.number : null;

export function newBlocking(prAlerts, baseAlerts) {
  const base = new Map();
  for (const a of baseAlerts.filter((a) => BLOCKING.has(severityOf(a)))) {
    const key = keyOf(a);
    if (key !== null) base.set(key, (base.get(key) || 0) + 1);
  }
  return prAlerts.filter((a) => {
    if (!BLOCKING.has(severityOf(a))) return false;
    const key = keyOf(a), remaining = base.get(key) || 0;
    if (remaining) { base.set(key, remaining - 1); return false; }
    return true;
  });
}

export function hasCurrentAnalysis(analyses, sha) {
  return Boolean(sha) && analyses.some((a) => a.commit_sha === sha && !a.error);
}

export function countBySeverity(alerts) {
  const c = { critical: 0, high: 0, medium: 0, low: 0, total: 0 };
  for (const a of alerts) {
    const s = severityOf(a);
    c[s] = (c[s] || 0) + 1;
    c.total += 1;
  }
  return c;
}

export function baselineVerdict(current, baseline) {
  const grew = [];
  for (const k of ['critical', 'high', 'total']) {
    if (current[k] > (baseline[k] ?? Infinity)) grew.push(`${k}: ${baseline[k]} -> ${current[k]}`);
  }
  const lowered = { ...baseline };
  for (const k of ['critical', 'high', 'medium', 'low', 'total']) lowered[k] = Math.min(baseline[k] ?? Infinity, current[k]);
  return { ok: grew.length === 0, grew, lowered };
}

async function api(path) {
  const out = [];
  for (let p = 1; p < 30; p++) {
    const r = await fetch(`https://api.github.com/${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${p}`, {
      headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw Object.assign(new Error(`${r.status} ${path}`), { status: r.status });
    const page = await r.json();
    if (!Array.isArray(page)) throw new Error('GitHub returned invalid code-scanning evidence');
    out.push(...page);
    if (page.length < 100) return out;
  }
  throw new Error('GitHub code-scanning evidence exceeded the pagination budget');
}

export async function main({
  args = process.argv.slice(2),
  env = process.env,
  request = api,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  exit = process.exit,
  log = console.log,
  error = console.error,
} = {}) {
  const [mode, ...rest] = args;
  const repo = env.GITHUB_REPOSITORY;
  const file = env.BASELINE_FILE || '.github/security-baseline.json';
  const indeterminate = (why) => {
    error(`::error::security-ratchet indeterminate: ${why}`);
    return exit(2);
  };
  try {
    if (mode === 'pr') {
      const pr = env.PR_NUMBER, base = env.BASE_REF || 'main';
      const ref = encodeURIComponent(`refs/pull/${pr}/merge`);
      const deadline = now() + Number(env.WAIT_MINUTES || 20) * 60000;
      let ready = false;
      while (now() < deadline && !ready) {
        ready = hasCurrentAnalysis(await request(`repos/${repo}/code-scanning/analyses?ref=${ref}`), env.GITHUB_SHA);
        if (!ready) await sleep(30000);
      }
      if (!ready) return indeterminate('no code-scanning analysis for the current PR commit before timeout');
      const prA = await request(`repos/${repo}/code-scanning/alerts?state=open&ref=${ref}`);
      const baseA = await request(`repos/${repo}/code-scanning/alerts?state=open&ref=${encodeURIComponent('refs/heads/' + base)}`);
      const added = newBlocking(prA, baseA);
      for (const a of added) log(`::error file=${a.most_recent_instance?.location?.path}::new ${severityOf(a)} ${a.rule?.id} (${a.html_url})`);
      return exit(added.length ? 1 : 0);
    }
    if (mode === 'baseline') {
      const alerts = await request(`repos/${repo}/code-scanning/alerts?state=open`);
      const cur = countBySeverity(alerts);
      if (!existsSync(file)) { writeFileSync(file, JSON.stringify(cur, null, 2) + '\n'); log('baseline created', cur); return; }
      const v = baselineVerdict(cur, JSON.parse(readFileSync(file, 'utf8')));
      if (rest.includes('--write')) writeFileSync(file, JSON.stringify(v.lowered, null, 2) + '\n');
      log(JSON.stringify({ current: cur, ok: v.ok }));
      if (!v.ok) { log(`::error::open alerts grew past baseline: ${v.grew.join(', ')}`); return exit(1); }
      return;
    }
    error('usage: ratchet.mjs pr|baseline [--write]'); return exit(2);
  } catch (e) {
    if ([403, 404].includes(e.status)) return indeterminate(`${e.message} (code scanning unreadable or disabled)`);
    throw e;
  }
}
if (import.meta.url === `file://${process.argv[1]}`) await main();
