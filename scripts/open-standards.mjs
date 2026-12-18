#!/usr/bin/env node
// Open-standards pre-flight and registry check (canon/OPEN-STANDARDS.md).
//
//   check --area <area> [--own]   what to build on before designing an
//                                 agent-facing interface; --own = we would
//                                 define our own protocol/format there
//   list                          registry by area
//   validate                      registry integrity (labs, evidence, areas)
//
// decide(facts) is the doctrine-loop decider; redGaps(red) checks a red
// registry entry for the eval's "caught" score.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTRY_PATH = 'canon/open-standards.json';
export const loadRegistry = () => JSON.parse(readFileSync(join(ROOT, REGISTRY_PATH), 'utf8'));
const STATUSES = new Set(['adopted', 'contested', 'watch']);

/** Standards that bind an area, strongest first. */
export function standardsFor(area, reg = loadRegistry()) {
  const all = reg.standards.filter((s) => s.area === area);
  return {
    adopted: all.filter((s) => s.status === 'adopted'),
    contested: all.filter((s) => s.status === 'contested'),
    watch: all.filter((s) => s.status === 'watch'),
  };
}

/**
 * facts: { area, ownProtocol, exception }
 *   build-on   an adopted standard covers the area: use it
 *   adapter    rival standards, one lab each: thin adapter over them, no own protocol
 *   free       no consensus standard yet (watch entries are context, not a bar)
 *   violation  own protocol where a consensus or contested standard exists, no exception
 *   exception  own protocol with a recorded need the standard can't meet
 */
export function decide(facts, reg = loadRegistry()) {
  const { adopted, contested } = standardsFor(facts.area, reg);
  const bound = adopted.length > 0 || contested.length > 0;
  if (!bound) return 'free';
  if (facts.ownProtocol) return facts.exception ? 'exception' : 'violation';
  return adopted.length ? 'build-on' : 'adapter';
}

const labsOf = (s) => new Set((s.labs ?? []).map((l) => l.lab));
const URL_RE = /^https:\/\/\S+$/;

/** Problems with one registry entry. */
export function entryGaps(s, reg = loadRegistry()) {
  const gaps = [];
  const frontier = new Set(reg.frontierLabs);
  if (!s.id || !s.name) gaps.push('missing id or name');
  if (!reg.areas[s.area]) gaps.push(`unknown area ${s.area}`);
  if (!STATUSES.has(s.status)) gaps.push(`status must be adopted, contested or watch`);
  if (!s.buildOn || s.buildOn.length < 30) gaps.push('buildOn must say what to build on (>=30 chars)');
  for (const l of s.labs ?? []) {
    if (!frontier.has(l.lab)) gaps.push(`lab ${l.lab} is not in frontierLabs`);
    if (!URL_RE.test(l.evidence ?? '')) gaps.push(`lab ${l.lab} has no evidence url`);
  }
  const n = [...labsOf(s)].filter((l) => frontier.has(l)).length;
  if (s.status === 'adopted' && n < reg.consensusMin) gaps.push(`adopted needs ${reg.consensusMin} frontier labs, has ${n}`);
  if (s.status === 'contested' && !(s.rivals ?? []).length) gaps.push('contested needs rivals');
  return gaps;
}

export function validateRegistry(reg = loadRegistry()) {
  const errors = [];
  const ids = new Set();
  for (const s of reg.standards) {
    if (ids.has(s.id)) errors.push(`${s.id}: duplicate id`);
    ids.add(s.id);
    for (const g of entryGaps(s, reg)) errors.push(`${s.id}: ${g}`);
    for (const r of s.rivals ?? []) if (!reg.standards.some((x) => x.id === r)) errors.push(`${s.id}: rival ${r} not in registry`);
  }
  return errors;
}

/** Doctrine-loop red check: a deliberately bad entry must produce the expected gap. */
export const redGaps = (red) => entryGaps(red.record, loadRegistry());

export function preflight(area, own = false, reg = loadRegistry()) {
  const verdict = decide({ area, ownProtocol: own }, reg);
  const { adopted, contested, watch } = standardsFor(area, reg);
  const lines = [`open-standards pre-flight: area ${area} -> ${verdict}`];
  if (!reg.areas[area]) lines.push(`  area not in registry; if a standard is emerging, add it (canon/OPEN-STANDARDS.md)`);
  for (const s of [...adopted, ...contested, ...watch]) lines.push(`  ${s.status} ${s.id} (${[...labsOf(s)].join(', ')}): ${s.buildOn}`);
  if (verdict === 'violation') lines.push('  own protocol here needs a recorded exception: what the standard cannot do, owner, and the upstream issue filed.');
  return { verdict, text: lines.join('\n') };
}

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'check') {
    const area = arg('--area');
    if (!area) { console.error('usage: open-standards.mjs check --area <area> [--own]'); process.exit(64); }
    const r = preflight(area, process.argv.includes('--own'));
    console.log(r.text);
    process.exit(r.verdict === 'violation' ? 1 : 0);
  } else if (cmd === 'list') {
    const reg = loadRegistry();
    for (const area of Object.keys(reg.areas)) console.log(preflight(area, false, reg).text);
  } else if (cmd === 'validate') {
    const errors = validateRegistry();
    for (const e of errors) console.error(`open-standards: ${e}`);
    console.log(`open-standards: ${errors.length ? 'FAIL' : 'ok'} (${errors.length})`);
    process.exit(errors.length ? 1 : 0);
  } else {
    console.error('usage: open-standards.mjs check --area <area> [--own] | list | validate');
    process.exit(64);
  }
}
