// Company guard: item-homes (canon/PLACEMENT.md#one-home-per-item,
// canon/placement.json itemHomes).
//
// Tim 2026-12-21 (JOV-17774): "one source of truth for things". Every kind of
// item (work task, personal task, ask for Tim, rule, spec, file, status,
// knowledge) has one home. decide() names it from facts; scan() finds the
// strays a repo can prove: task and Tim-ask files in git, hand-kept status
// pages, the same agent rule in two rule folders with neither pointing at the
// other, and references to a dead store. The metric is duplicateHomes (kinds
// with at least one stray) plus the stray count. Ratchet: today's strays are
// baselined in .company-guards/item-homes-baseline.json ({ "strays": [...] });
// only new strays fail and the list only shrinks. `--update` writes it; a
// missing baseline warns with the counts. Stale runtime copies (a Linear status
// that disagrees with GitHub) are counted by the owning sync, not here.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename, extname } from 'node:path';

export const name = 'item-homes';
const HERE = dirname(fileURLToPath(import.meta.url));
export const POLICY_PATH = join(HERE, '../../canon/placement.json');
export const loadPolicy = () => JSON.parse(readFileSync(POLICY_PATH, 'utf8')).itemHomes;

/** First branch whose `when` facts all hold (missing facts count as false). */
export function decide(facts, policy = loadPolicy()) {
  for (const b of policy.branches) {
    if (Object.entries(b.when).every(([k, v]) => Boolean(facts[k]) === v)) return b.id;
  }
  return policy.fallback.id;
}

/** Registry self-check for the doctrine loop. */
export function validateRegistry(policy = loadPolicy()) {
  const errors = [];
  const facts = new Set(Object.keys(policy.facts));
  const ids = new Set();
  for (const b of policy.branches) {
    if (ids.has(b.id)) errors.push(`itemHomes branch ${b.id} is duplicated`);
    ids.add(b.id);
    for (const k of Object.keys(b.when)) if (!facts.has(k)) errors.push(`itemHomes branch ${b.id} uses unknown fact ${k}`);
    if (!b.home) errors.push(`itemHomes branch ${b.id} names no home`);
  }
  const stores = new Set((policy.deadStores ?? []).map((s) => s.id));
  for (const s of policy.strays) {
    if (!s.kind || !s.why) errors.push(`itemHomes stray ${s.id} needs kind and why`);
    if (s.deadStore && !stores.has(s.deadStore)) errors.push(`itemHomes stray ${s.id} names unknown dead store ${s.deadStore}`);
    if (!s.path && !s.ruleDirs && !s.deadStore) errors.push(`itemHomes stray ${s.id} has no signature`);
  }
  return errors;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'coverage', '.turbo']);
const MAX_BYTES = 1_000_000;

function walk(cwd, rel = '') {
  const out = [];
  for (const n of readdirSync(join(cwd, rel)).sort()) {
    if (SKIP_DIRS.has(n)) continue;
    const r = rel ? `${rel}/${n}` : n;
    const st = statSync(join(cwd, r), { throwIfNoEntry: false });
    if (st?.isDirectory()) out.push(...walk(cwd, r));
    else if (st?.isFile()) out.push(r);
  }
  return out;
}

/** Tracked files when cwd is a git checkout, else every file under cwd. */
export function listFiles(cwd) {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (top === execFileSync('realpath', [cwd], { encoding: 'utf8' }).trim()) {
      return execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean).sort();
    }
  } catch {}
  return walk(cwd);
}

const readText = (p) => {
  const st = statSync(p, { throwIfNoEntry: false });
  if (!st?.isFile() || st.size > MAX_BYTES) return null;
  const buf = readFileSync(p);
  return buf.includes(0) ? null : buf.toString('utf8');
};

/** A same-named rule file counts as a pointer when it names another copy's path. */
function ruleCopies(files, dirs, cwd) {
  const byStem = new Map();
  for (const f of files) {
    const dir = dirs.find((d) => f.startsWith(`${d}/`) && !f.slice(d.length + 1).includes('/'));
    if (!dir) continue;
    const stem = basename(f, extname(f));
    if (!byStem.has(stem)) byStem.set(stem, []);
    byStem.get(stem).push(f);
  }
  const strays = [];
  for (const [stem, paths] of byStem) {
    if (paths.length < 2) continue;
    const homes = paths.filter((p) => {
      const text = readText(join(cwd, p)) ?? '';
      return !paths.some((o) => o !== p && text.includes(o));
    });
    if (homes.length > 1) strays.push(stem);
  }
  return strays.sort();
}

/** Every stray in the repo, as "<stray id>:<path or rule stem>". */
export function scan(cwd, policy = loadPolicy(), files = listFiles(cwd)) {
  const ignored = (f) => policy.ignore.some((i) => (i.endsWith('/') ? f.startsWith(i) : f === i));
  const live = files.filter((f) => !ignored(f));
  const stores = Object.fromEntries((policy.deadStores ?? []).map((s) => [s.id, new RegExp(s.pattern, s.flags ?? '')]));
  const strays = [];
  for (const s of policy.strays) {
    if (s.path) {
      const re = new RegExp(s.path, s.flags ?? '');
      for (const f of live) if (re.test(f)) strays.push(`${s.id}:${f}`);
    } else if (s.ruleDirs) {
      for (const stem of ruleCopies(live, s.ruleDirs, cwd)) strays.push(`${s.id}:${stem}`);
    } else if (s.deadStore) {
      const re = stores[s.deadStore];
      for (const f of live) {
        const text = readText(join(cwd, f));
        if (text !== null && re.test(text)) strays.push(`${s.id}:${f}`);
      }
    }
  }
  return strays;
}

/** Doctrine-loop red record: a small repo ({ files: { path: text } }) scanned for strays. */
export function redGaps(red) {
  const dir = mkdtempSync(join(tmpdir(), 'item-homes-red-'));
  try {
    for (const [p, body] of Object.entries(red.files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), body);
    }
    return scan(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The duplicate-homes metric: kinds with at least one stray, and the stray count. */
export function metric(strays, policy = loadPolicy()) {
  const kindOf = Object.fromEntries(policy.strays.map((s) => [s.id, s.kind]));
  const byKind = {};
  for (const k of strays) {
    const kind = kindOf[k.slice(0, k.indexOf(':'))];
    byKind[kind] = (byKind[kind] ?? 0) + 1;
  }
  return { duplicateHomes: Object.keys(byKind).length, strays: strays.length, byKind };
}

/** Pure fold: current strays against a baseline. */
export function evaluate({ strays, baseline, policy = loadPolicy() }) {
  const base = new Set(baseline?.strays ?? []);
  const why = Object.fromEntries(policy.strays.map((s) => [s.id, s]));
  const fails = strays.filter((k) => !base.has(k)).map((k) => {
    const s = why[k.slice(0, k.indexOf(':'))];
    return `${k}: second home for ${s.kind}. ${s.why} (canon/PLACEMENT.md#one-home-per-item)`;
  });
  const now = new Set(strays);
  return { fails, stale: [...base].filter((k) => !now.has(k)) };
}

const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);

export async function run({ cwd = '.', update = false } = {}) {
  const policy = loadPolicy();
  const strays = scan(cwd, policy);
  const m = metric(strays, policy);
  const summary = `duplicate homes: ${m.duplicateHomes} kinds, ${m.strays} strays (${Object.entries(m.byKind).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'})`;
  const bpath = join(cwd, policy.baselineFile);
  const baseline = readJson(bpath, null);
  if (update) {
    mkdirSync(dirname(bpath), { recursive: true });
    const keep = baseline ? strays.filter((k) => baseline.strays.includes(k)) : strays;
    writeFileSync(bpath, JSON.stringify({ strays: keep }, null, 2) + '\n');
    return { fails: [], warnings: [summary], current: { strays, metric: m } };
  }
  if (!baseline) return { fails: [], warnings: [`no baseline; ${summary} (run --update, then file the paydown)`], current: { strays, metric: m } };
  const { fails, stale } = evaluate({ strays, baseline, policy });
  const warnings = [summary];
  if (stale.length) warnings.push(`${stale.length} baseline entries are now fixed; run --update to shrink the baseline`);
  return { fails, warnings, current: { strays, metric: m } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await run({ update: process.argv.includes('--update') });
  if (process.argv.includes('--json')) console.log(JSON.stringify(r.current, null, 2));
  for (const w of r.warnings ?? []) console.warn(`item-homes: ${w}`);
  for (const f of r.fails) console.error(`item-homes: ${f}`);
  if (r.fails.length) process.exit(1);
}
