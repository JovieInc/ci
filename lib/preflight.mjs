#!/usr/bin/env node
// Deterministic pre-flight for an ask (canon/PREFLIGHT.md, JOV-17526).
//
//   node lib/preflight.mjs "<ask>" [--json]   catches, Tim's steps, prior answers, questions
//   node lib/preflight.mjs validate           rows, kinds and regexes line up
//   node lib/preflight.mjs eval               eval set vs the matcher (must be 100%)
//
// Rules first: ask kinds match by regex, limits and answers by kind plus their
// own regex. Only an ask no rule matches goes to PREFLIGHT_CLASSIFY_CMD (prompt
// on stdin, kind ids on stdout), and that miss is always reported on stderr and
// appended to PREFLIGHT_MISS_LOG when set. The reserved list is not forked: it
// is canon/automation.json through lib/tim-ask.mjs.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classifyAsk, loadAutomation } from './tim-ask.mjs';

const ROOT = new URL('../', import.meta.url);
const MANIFEST = 'canon/preflight/manifest.json';
const readText = (root, path) => readFileSync(new URL(path, root), 'utf8');
const parseJsonl = (text, path) => text.split('\n').filter((l) => l.trim()).map((l, i) => {
  try { return JSON.parse(l); } catch (e) { throw new Error(path + ':' + (i + 1) + ': ' + e.message); }
});
const compile = (sources = []) => sources.map((s) => new RegExp(s, 'i'));

export function loadPreflight(root = ROOT) {
  const manifest = JSON.parse(readText(root, MANIFEST));
  const hash = createHash('sha256');
  const rows = {};
  for (const path of manifest.rows) {
    const text = readText(root, path);
    hash.update(path + '\0' + text + '\0');
    rows[path.split('/').pop().replace('.jsonl', '')] = parseJsonl(text, path);
  }
  hash.update(readText(root, 'canon/automation.json'));
  const withRegex = (list, key) => list.map((r) => ({ ...r, regex: compile(r[key]) }));
  return {
    manifest,
    version: hash.digest('hex').slice(0, 12),
    kinds: withRegex(rows['ask-kinds'], 'patterns'),
    limits: withRegex(rows.limits, 'requires'),
    answers: withRegex(rows.answers, 'requires'),
    automation: loadAutomation(new URL('canon/automation.json', root)),
  };
}

export function validate(pf = loadPreflight()) {
  const errors = [];
  const kindIds = new Set();
  for (const k of pf.kinds) {
    if (!k.id || kindIds.has(k.id)) errors.push('ask-kind ' + (k.id ?? '?') + ': missing or duplicate id');
    kindIds.add(k.id);
    if (!k.patterns?.length) errors.push('ask-kind ' + k.id + ': no patterns');
    if (!Array.isArray(k.checks) || !k.checks.length) errors.push('ask-kind ' + k.id + ': no checks');
    if (k.route && !pf.manifest.routes?.[k.route]) errors.push('ask-kind ' + k.id + ': route ' + k.route + ' not in manifest.routes');
  }
  const rowIds = (list, label, need) => {
    const seen = new Set();
    for (const r of list) {
      const at = label + ' ' + (r.id ?? '?');
      if (!r.id || seen.has(r.id)) errors.push(at + ': missing or duplicate id');
      seen.add(r.id);
      if (!r.kinds?.length) errors.push(at + ': names no ask kinds');
      for (const k of r.kinds ?? []) if (!kindIds.has(k)) errors.push(at + ': unknown ask kind ' + k);
      if (!r.source || !/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '')) errors.push(at + ': needs source and an ISO date');
      for (const f of need(r)) if (!r[f] || (Array.isArray(r[f]) && !r[f].length && f !== 'timSteps')) errors.push(at + ': needs ' + f);
    }
  };
  rowIds(pf.limits, 'limit', (r) => (r.tellTim ? ['limit', 'catch', 'timSteps'] : ['limit']));
  rowIds(pf.answers, 'answer', () => ['words', 'rule']);
  for (const r of pf.limits) if (typeof r.tellTim !== 'boolean') errors.push('limit ' + r.id + ': tellTim must be true or false');
  return errors;
}

const matches = (row, ask, kinds) => row.kinds.some((k) => kinds.has(k)) && (!row.regex.length || row.regex.some((re) => re.test(ask)));
const uniq = (list) => [...new Set(list)];

export function preflight(text, { pf = loadPreflight(), classify } = {}) {
  const ask = String(text ?? '').replace(/\s+/g, ' ').trim();
  let kindIds = pf.kinds.filter((k) => k.regex.some((re) => re.test(ask))).map((k) => k.id);
  let matchedBy = kindIds.length ? 'rules' : 'none';
  if (!kindIds.length && ask && classify) {
    const known = new Set(pf.kinds.map((k) => k.id));
    kindIds = uniq(String(classify(classifierPrompt(ask, pf)) ?? '').split(/[\s,]+/).filter((id) => known.has(id)));
    if (kindIds.length) matchedBy = 'classifier';
  }
  const kinds = new Set(kindIds);
  const kindRows = pf.kinds.filter((k) => kinds.has(k.id));
  const hit = pf.limits.filter((l) => matches(l, ask, kinds));
  const reserved = classifyAsk(ask, pf.automation);
  return {
    schema: 'company-preflight-result/v1',
    version: pf.version,
    ask,
    kinds: kindIds,
    matchedBy,
    miss: matchedBy !== 'rules',
    reserved: reserved.verdict === 'reserved' ? { class: reserved.class, blocking: reserved.blocking } : null,
    catches: hit.filter((l) => l.tellTim).map(({ id, catch: c, timSteps, source }) => ({ id, catch: c, timSteps, source })),
    agentLimits: hit.filter((l) => !l.tellTim).map(({ id, limit, source }) => ({ id, limit, source })),
    answers: pf.answers.filter((a) => matches(a, ask, kinds)).map(({ id, date, words, rule, source }) => ({ id, date, words, rule, source })),
    timSteps: uniq(hit.filter((l) => l.tellTim).flatMap((l) => l.timSteps)),
    questions: uniq(kindRows.flatMap((k) => k.questions ?? [])),
    checks: uniq(kindRows.flatMap((k) => k.checks)),
    routes: uniq(kindRows.map((k) => k.route).filter(Boolean)).map((id) => ({ id, how: pf.manifest.routes[id] })),
  };
}

export function classifierPrompt(ask, pf) {
  const list = pf.kinds.map((k) => '- ' + k.id + ': ' + k.checks[0]).join('\n');
  return 'Classify this ask to a software company agent fleet into zero or more ask kinds.\n' + list + '\n\nAsk: ' + ask + '\n\nAnswer with the matching kind ids, comma-separated, and nothing else.';
}

export function render(r) {
  const lines = ['Pre-flight ' + r.version + ' (' + r.matchedBy + (r.kinds.length ? ': ' + r.kinds.join(', ') : '') + ')'];
  const section = (title, items) => { if (items.length) lines.push('', title, ...items.map((i) => '- ' + i)); };
  section('Catches for Tim (say these in your first reply, before work starts):', r.catches.map((c) => c.catch + ' [' + c.id + ']'));
  if (r.reserved) section('Reserved for Tim:', [r.reserved.class + (r.reserved.blocking ? ' (blocking: prepare it, then ask once)' : ' (non-blocking: ship the default, then ask)')]);
  section("Tim's steps:", r.timSteps);
  section('Ask Tim now:', r.questions);
  section('Prior answers:', r.answers.map((a) => a.date + ' "' + a.words + '" → ' + a.rule));
  section('Agent limits:', r.agentLimits.map((l) => l.limit + ' [' + l.id + ']'));
  section('Checks before acting:', r.checks);
  section('Route:', r.routes.map((x) => x.id + ': ' + x.how));
  if (r.miss) lines.push('', 'No rule matched this ask' + (r.matchedBy === 'classifier' ? ' (classifier used)' : '') + ': add an ask-kind row and an eval case (canon/PREFLIGHT.md).');
  return lines.join('\n');
}

export function evaluate(pf = loadPreflight(), root = ROOT) {
  const ev = JSON.parse(readText(root, pf.manifest.eval));
  const misses = [];
  for (const c of ev.cases) {
    const r = preflight(c.ask, { pf });
    const ids = new Set([...r.catches, ...r.agentLimits].map((l) => l.id));
    const answerIds = new Set(r.answers.map((a) => a.id));
    const problems = [
      ...(c.expect.kinds ?? []).filter((k) => !r.kinds.includes(k)).map((k) => 'kind ' + k + ' missing'),
      ...(c.expect.limits ?? []).filter((l) => !ids.has(l)).map((l) => 'limit ' + l + ' missing'),
      ...(c.expect.answers ?? []).filter((a) => !answerIds.has(a)).map((a) => 'answer ' + a + ' missing'),
      ...(c.expect.notLimits ?? []).filter((l) => ids.has(l)).map((l) => 'limit ' + l + ' should not match'),
    ];
    if ('reserved' in c.expect && (r.reserved?.class ?? null) !== c.expect.reserved) problems.push('reserved ' + (r.reserved?.class ?? null) + ' != ' + c.expect.reserved);
    if (problems.length) misses.push({ id: c.id, problems });
  }
  const covered = new Set(ev.cases.flatMap((c) => c.expect.limits ?? []));
  const uncovered = pf.limits.map((l) => l.id).filter((id) => !covered.has(id));
  return { version: pf.version, total: ev.cases.length, pass: ev.cases.length - misses.length, misses, uncovered, minCases: pf.manifest.minEvalCases };
}

function classifierFromEnv() {
  const cmd = process.env.PREFLIGHT_CLASSIFY_CMD;
  if (!cmd) return undefined;
  return (prompt) => {
    const out = spawnSync(cmd, { input: prompt, shell: true, encoding: 'utf8' });
    if (out.status !== 0) throw new Error('PREFLIGHT_CLASSIFY_CMD exited ' + out.status + ': ' + (out.stderr ?? '').trim());
    return out.stdout;
  };
}

export function reportMiss(r, log = process.env.PREFLIGHT_MISS_LOG) {
  const record = { kind: 'preflight-miss', version: r.version, matchedBy: r.matchedBy, kinds: r.kinds, ask: r.ask, at: new Date().toISOString() };
  process.stderr.write('preflight-miss ' + JSON.stringify(record) + '\n');
  if (log) appendFileSync(log, JSON.stringify(record) + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const rest = args.filter((a) => a !== '--json');
  if (rest[0] === 'validate') {
    const errors = validate();
    for (const e of errors) console.error('preflight: ' + e);
    console.log('preflight: ' + (errors.length ? 'FAIL' : 'ok') + ' (' + errors.length + ')');
    process.exit(errors.length ? 1 : 0);
  } else if (rest[0] === 'eval') {
    const r = evaluate();
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.misses.length || r.uncovered.length || r.total < r.minCases ? 1 : 0);
  } else {
    const ask = rest.join(' ') || readFileSync(0, 'utf8');
    if (!ask.trim()) { console.error('usage: node lib/preflight.mjs "<ask>" [--json]'); process.exit(2); }
    const r = preflight(ask, { classify: classifierFromEnv() });
    if (r.miss) reportMiss(r);
    console.log(json ? JSON.stringify(r, null, 2) : render(r));
  }
}
