// Company guard: placement (canon/PLACEMENT.md, canon/placement.json).
//
// Tim 2026-12-17: nothing said where a new tool such as the Capy watchdog lives
// (inside Ovie, Jovie, Summer, its own app, a monorepo lane), so agents decided
// each time. Two checks, both ratchets:
//   1. units: every top-level unit (an immediate child of a unitRoot such as
//      workers/ or packages/) has a placement record in the consumer's
//      .company-guards/placement.json naming its branch, owner, why (>= 30
//      chars) and trigger ("event:<source>" or "schedule:<registration>"),
//      and the unit carries its own README.md.
//   2. starter: the repo meets the new-repo starter checklist items a file or
//      grep can prove (readme, license, company guards, secret scan, update
//      config, tests on pull_request). Guard- and evidence-backed items are
//      checked by their own guards or the placement record.
// Today's gaps are baselined in .company-guards/placement-baseline.json
// ({ "units": [...], "starter": [...] }); only new gaps fail and the lists only
// shrink. `node guards/plugins/placement.mjs --update` writes it. A missing
// baseline warns with the counts.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const name = 'placement';
const HERE = dirname(fileURLToPath(import.meta.url));
export const POLICY_PATH = join(HERE, '../../canon/placement.json');
export const loadPolicy = () => JSON.parse(readFileSync(POLICY_PATH, 'utf8'));

/** First branch whose `when` facts all hold (missing facts count as false). */
export function decide(facts, policy = loadPolicy()) {
  for (const b of policy.branches) {
    if (Object.entries(b.when).every(([k, v]) => Boolean(facts[k]) === v)) return b.id;
  }
  return policy.fallback.id;
}

const isDir = (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Immediate children of each unit root, as "root/name". */
export function listUnits(cwd, policy) {
  const units = [];
  for (const root of policy.unitRoots) {
    const dir = join(cwd, root);
    if (!isDir(dir)) continue;
    for (const n of readdirSync(dir).sort()) {
      if (!n.startsWith('.') && isDir(join(dir, n))) units.push(`${root}/${n}`);
    }
  }
  return units;
}

const branchIds = (policy) => new Set([...policy.branches.map((b) => b.id), policy.fallback.id]);
const TRIGGER = /^(?:event:\S.+|schedule:\S.+)$/;

/** Problems with one unit's record and files; empty means placed. */
export function unitGaps(unit, record, policy, cwd) {
  const gaps = [];
  if (!record) return [`${unit}: no placement record in ${policy.recordFile}`];
  if (!branchIds(policy).has(record.branch)) gaps.push(`${unit}: branch "${record.branch}" is not in canon/placement.json`);
  if (record.branch === policy.fallback.id) gaps.push(`${unit}: placed as ${policy.fallback.id}; decide with the Fleet captain and record the branch`);
  if (!record.owner) gaps.push(`${unit}: record has no owner`);
  if (typeof record.why !== 'string' || record.why.trim().length < policy.whyMin) gaps.push(`${unit}: record needs a why of at least ${policy.whyMin} characters`);
  if (!TRIGGER.test(record.trigger ?? '')) gaps.push(`${unit}: trigger must be "event:<source>" or "schedule:<registration>" (event is the default)`);
  if (!existsSync(join(cwd, unit, 'README.md'))) gaps.push(`${unit}: missing ${unit}/README.md (purpose, owner, events, tests)`);
  return gaps;
}

function walkFiles(dir) {
  if (!isDir(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return isDir(p) ? walkFiles(p) : [p];
  });
}

const OSS = /"license"\s*:\s*"(?:MIT|Apache-2\.0|ISC|BSD-[23]-Clause|GPL-[23]\.0[\w-]*|MPL-2\.0)"/;

/** Starter checklist items a file or grep can prove, as ids that are missing. */
export function starterGaps(cwd, policy) {
  const missing = [];
  for (const item of policy.starterChecklist) {
    if (item.check === 'file') {
      if (!item.paths.some((p) => existsSync(join(cwd, p)))) missing.push(item.id);
    } else if (item.check === 'grep') {
      const re = new RegExp(item.pattern);
      const files = item.paths.flatMap((p) => (isDir(join(cwd, p)) ? walkFiles(join(cwd, p)) : [join(cwd, p)]));
      if (!files.some((f) => existsSync(f) && re.test(readFileSync(f, 'utf8')))) missing.push(item.id);
    } else if (item.check === 'license') {
      const lic = join(cwd, 'LICENSE');
      const pkg = join(cwd, 'package.json');
      const ossPkg = existsSync(pkg) && OSS.test(readFileSync(pkg, 'utf8'));
      if (!existsSync(lic) || /\bMIT License\b|Permission is hereby granted, free of charge/.test(readFileSync(lic, 'utf8')) || ossPkg) missing.push(item.id);
    }
  }
  return missing;
}

const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);

/** Pure fold: current gaps against a baseline. */
export function evaluate({ unitGapsByUnit, starter, baseline }) {
  const fails = [];
  const baseUnits = new Set(baseline?.units ?? []);
  const baseStarter = new Set(baseline?.starter ?? []);
  for (const [unit, gaps] of Object.entries(unitGapsByUnit)) {
    if (gaps.length && !baseUnits.has(unit)) fails.push(...gaps);
  }
  for (const id of starter) if (!baseStarter.has(id)) fails.push(`starter checklist: "${id}" is missing (canon/PLACEMENT.md#new-repo-starter-checklist)`);
  const stale = [...baseUnits].filter((u) => !(unitGapsByUnit[u]?.length)).concat([...baseStarter].filter((s) => !starter.includes(s)));
  return { fails, stale };
}

export async function run({ cwd = '.', update = false } = {}) {
  const policy = loadPolicy();
  const records = readJson(join(cwd, policy.recordFile), { units: {} }).units ?? {};
  const unitGapsByUnit = Object.fromEntries(listUnits(cwd, policy).map((u) => [u, unitGaps(u, records[u], policy, cwd)]));
  const starter = starterGaps(cwd, policy);
  const bpath = join(cwd, policy.baselineFile);
  const baseline = readJson(bpath, null);
  const current = { units: Object.keys(unitGapsByUnit).filter((u) => unitGapsByUnit[u].length), starter };
  if (update) {
    mkdirSync(dirname(bpath), { recursive: true });
    const keep = (list, prev) => (prev ? list.filter((x) => prev.includes(x)) : list);
    writeFileSync(bpath, JSON.stringify({ units: keep(current.units, baseline?.units), starter: keep(current.starter, baseline?.starter) }, null, 2) + '\n');
    return { fails: [], current };
  }
  if (!baseline) return { fails: [], warnings: [`no baseline; ${current.units.length} unplaced units, ${starter.length} missing starter items (run --update, then file the paydown)`], current };
  const { fails, stale } = evaluate({ unitGapsByUnit, starter, baseline });
  const warnings = stale.length ? [`${stale.length} baseline entries are now fixed; run --update to shrink the baseline`] : [];
  return { fails, warnings, current };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await run({ update: process.argv.includes('--update') });
  for (const w of r.warnings ?? []) console.warn(`placement: ${w}`);
  for (const f of r.fails) console.error(`placement: ${f}`);
  if (r.fails.length) process.exit(1);
}
