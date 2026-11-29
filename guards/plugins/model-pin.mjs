// Every model tracks the latest of its family (canon/MODELS.md). A concrete,
// versioned model id (a provider family plus a version number) lives
// only in the repo's one model map; anywhere else it is a hard-coded pin that
// goes stale the day a newer model ships.
//
// Ratchet. Consumer file .company-guards/model-pin-baseline.json:
//   { "maps": ["ops/registry/capacity.json"], "files": { "path": count } }
// `maps` are the repo's model maps (never scanned). `files` grandfathers
// today's pins per file and may only shrink; a new file allows none. A missing
// baseline warns with the count. `node guards/plugins/model-pin.mjs --update`
// writes the baseline: it lowers counts, drops clean files, and only adds
// files when the baseline has no `files` yet (declare `maps` first, then --update).
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const name = 'model-pin';
const HERE = dirname(fileURLToPath(import.meta.url));
export const POLICY = join(HERE, '../../canon/models.json');
export const BASELINE = '.company-guards/model-pin-baseline.json';

export function compile(policy) {
  return {
    ids: policy.versionedIdPatterns.map((s) => new RegExp(s, 'gi')),
    exempt: policy.exemptPaths.map((s) => new RegExp(s)),
    ext: new RegExp(`\\.(?:${policy.scannedExtensions.join('|')})$`),
  };
}

export function scannable(path, p, maps = []) {
  return p.ext.test(path) && !p.exempt.some((re) => re.test(path)) && !maps.includes(path);
}

/** Distinct match positions, so overlapping patterns never double count. */
export function pinsIn(text, p) {
  const at = new Set();
  for (const re of p.ids) for (const m of text.matchAll(re)) at.add(m.index);
  return at.size;
}

export function scan(cwd, files, p, maps = []) {
  const counts = {};
  for (const file of files) {
    if (!scannable(file, p, maps)) continue;
    let text;
    try { text = readFileSync(join(cwd, file), 'utf8'); } catch { continue; }
    const n = pinsIn(text, p);
    if (n) counts[file] = n;
  }
  return counts;
}

export function violations(counts, allowed) {
  return Object.entries(counts)
    .filter(([file, n]) => n > (allowed[file] ?? 0))
    .map(([file, n]) => `${file}: ${n} hard-coded model id${n > 1 ? 's' : ''}, ${allowed[file] ?? 0} allowed. ` +
      'Name the family and resolve it from the repo model map, or use a latest alias (canon/MODELS.md).');
}

export function tighten(counts, allowed) {
  const next = {};
  for (const [file, n] of Object.entries(allowed)) if ((counts[file] ?? 0) > 0) next[file] = Math.min(n, counts[file]);
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
}

export async function run({ cwd = '.', update = false } = {}) {
  const p = compile(JSON.parse(readFileSync(POLICY, 'utf8')));
  const bpath = join(cwd, BASELINE);
  const baseline = existsSync(bpath) ? JSON.parse(readFileSync(bpath, 'utf8')) : null;
  const maps = baseline?.maps ?? [];
  const tracked = execFileSync('git', ['ls-files'], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter(Boolean);
  const counts = scan(cwd, tracked, p, maps);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (update) {
    mkdirSync(join(cwd, '.company-guards'), { recursive: true });
    const files = baseline?.files ? tighten(counts, baseline.files) : Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(bpath, JSON.stringify({ maps, files }, null, 2) + '\n');
    return { fails: [], current: counts };
  }
  if (!baseline) return { fails: [], warnings: [`no baseline; ${total} hard-coded model ids in ${Object.keys(counts).length} files (declare the model map and run --update)`], current: counts };
  const warnings = [];
  const slack = Object.entries(baseline.files ?? {}).filter(([f, n]) => (counts[f] ?? 0) < n).length;
  if (slack) warnings.push(`${slack} files have fewer pins than the baseline allows; run --update to lower it`);
  return { fails: violations(counts, baseline.files ?? {}), warnings, current: counts };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await run({ update: process.argv.includes('--update') });
  for (const w of r.warnings ?? []) console.warn(`model-pin: ${w}`);
  for (const f of r.fails) console.error(`model-pin: ${f}`);
  if (r.fails.length) process.exit(1);
}
