#!/usr/bin/env node
// Doctrine loop runner (canon/DOCTRINE-LOOP.md).
//
//   validate                        registry, docs, evals and guards line up
//   eval  <rule>                    deterministic: decider vs gold (first-try
//                                   pass rate) and red records caught
//   prune <rule> --model <family>   newest model with and without the rule;
//                                   needs DOCTRINE_MODEL_CMD (prompt on stdin,
//                                   answer on stdout). Prints keep, rewrite or
//                                   delete. No adapter = exit 2, never a pass.
//   plan  --event <event in canon/doctrine.json> [--model m] [--classes a,b] [--subject s]
//                                   markdown work packet for the loop issue
//
// Receipts print to stdout. They are data: send them to the runtime store or
// the loop issue, never commit them (canon/COMPANY.md data vs behaviour).
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SIDES = new Set(['generation', 'constraint']);
const read = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
export const loadRegistry = () => read('canon/doctrine.json');

export async function loadDecider(spec) {
  const [file, fn] = spec.split('#');
  const mod = await import(pathToFileURL(join(ROOT, file)).href);
  if (typeof mod[fn] !== 'function') throw new Error(`${spec} is not a function`);
  return { decide: mod[fn], mod };
}

export async function validate(reg = loadRegistry()) {
  const errors = [];
  const guards = new Set(read('canon/guards.json').guards.map((g) => g.id));
  const ids = new Set();
  if (!reg.events?.includes('model-released') || !reg.events.includes('retro-batch')) errors.push('events must include model-released and retro-batch');
  for (const r of reg.rules ?? []) {
    const at = `rule ${r.id}`;
    if (!r.id || ids.has(r.id)) errors.push(`${at}: missing or duplicate id`);
    ids.add(r.id);
    if (!SIDES.has(r.side)) errors.push(`${at}: side must be generation or constraint`);
    if (!r.owner) errors.push(`${at}: no owner`);
    if (!Array.isArray(r.classes) || !r.classes.length) errors.push(`${at}: names no failure classes`);
    if (!existsSync(join(ROOT, r.doc ?? ''))) errors.push(`${at}: doc ${r.doc} missing`);
    if (r.guard && !guards.has(r.guard)) errors.push(`${at}: guard ${r.guard} not in canon/guards.json`);
    if (!existsSync(join(ROOT, r.eval ?? ''))) { errors.push(`${at}: eval ${r.eval} missing`); continue; }
    const ev = read(r.eval);
    if ((ev.cases ?? []).length < reg.pruneRule.minCases) errors.push(`${at}: eval has ${ev.cases?.length ?? 0} cases, needs ${reg.pruneRule.minCases}`);
    if (!ev.answerFormat) errors.push(`${at}: eval has no answerFormat for the prune check`);
    for (const c of ev.cases ?? []) if (!c.id || !c.scenario || !c.expect) errors.push(`${at}: case ${c.id ?? '?'} needs id, scenario and expect`);
    try {
      const { mod } = await loadDecider(r.decider);
      if (mod.validateRegistry) for (const e of mod.validateRegistry()) errors.push(`${at}: ${e}`);
    } catch (e) { errors.push(`${at}: decider ${r.decider}: ${e.message}`); }
    for (const e of r.events ?? []) if (!reg.events.includes(e)) errors.push(`${at}: event ${e} not in events`);
  }
  return errors;
}

const rate = (pass, total) => ({ pass, total, rate: total ? Number((pass / total).toFixed(4)) : 0 });

export async function evalRule(ruleId, reg = loadRegistry()) {
  const r = reg.rules.find((x) => x.id === ruleId);
  if (!r) throw new Error(`unknown rule ${ruleId}`);
  const ev = read(r.eval);
  const { decide, mod } = await loadDecider(r.decider);
  const misses = ev.cases.filter((c) => decide(c.facts ?? {}) !== c.expect).map((c) => ({ id: c.id, got: decide(c.facts ?? {}), expect: c.expect }));
  const reds = ev.redRecords ?? [];
  const gapsOf = (red) => (mod.redGaps ? mod.redGaps(red) : mod.unitGaps(red.unit, red.record, mod.loadPolicy(), '/nonexistent'));
  const caught = reds.filter((red) => gapsOf(red).some((g) => g.includes(red.expectGap)));
  return { rule: r.id, firstTry: rate(ev.cases.length - misses.length, ev.cases.length), caught: rate(caught.length, reds.length), misses };
}

export function parseBranch(answer, key = 'branch') {
  const all = [...String(answer).matchAll(new RegExp(`${key}:\\s*\`?([a-z][a-z-]+)\`?`, 'gi'))];
  return all.length ? all.at(-1)[1].toLowerCase() : null;
}

export function promptFor(ev, c, doctrine) {
  const lead = ev.lead ?? 'You decide where new work lives in a small software company (a public product monorepo, a shared CI repo, private repos, agents such as Summer and Ovie, runtime data stores).';
  const rules = doctrine ? `\n\nCompany doctrine:\n${doctrine}` : '';
  return `${lead}${rules}\n\nScenario: ${c.scenario}\n\n${ev.answerFormat}`;
}

export function pruneDecision(withRule, withoutRule, pr) {
  if (withoutRule.rate >= pr.deleteWhenWithoutAtLeast && withoutRule.rate >= withRule.rate) return 'delete';
  if (withoutRule.rate >= withRule.rate - pr.rewriteMargin) return 'rewrite';
  return 'keep';
}

export function prune(ruleId, { model, ask, reg = loadRegistry() }) {
  const r = reg.rules.find((x) => x.id === ruleId);
  const ev = read(r.eval);
  const doctrine = readFileSync(join(ROOT, r.doc), 'utf8');
  const score = (doc) => {
    const fails = ev.cases.filter((c) => parseBranch(ask(promptFor(ev, c, doc)), ev.answerKey) !== c.expect).map((c) => c.id);
    return { ...rate(ev.cases.length - fails.length, ev.cases.length), fails };
  };
  const withRule = score(doctrine);
  const withoutRule = score(null);
  return { rule: r.id, model, withRule, withoutRule, decision: pruneDecision(withRule, withoutRule, reg.pruneRule) };
}

export function plan({ event, model, classes = [], subject }, reg = loadRegistry()) {
  if (!reg.events.includes(event)) throw new Error(`unknown event ${event}; known: ${reg.events.join(', ')}`);
  const byEvent = reg.rules.filter((r) => (r.events ?? []).includes(event));
  const due = event === 'model-released' ? reg.rules : event === 'retro-batch' ? reg.rules.filter((r) => r.classes.some((c) => classes.includes(c))) : byEvent;
  const covered = new Set(reg.rules.flatMap((r) => r.classes));
  const uncovered = event === 'retro-batch' ? classes.filter((c) => !covered.has(c)) : [];
  const lines = [`Doctrine loop: ${event}${model ? ` (${model})` : ''}${subject ? `: ${subject}` : ''}`, '', 'Every rule below is re-tested; a change ships as a PR with its eval.', ''];
  const next = (r) => {
    if (event === 'model-released') return ` then \`node scripts/doctrine-loop.mjs prune ${r.id} --model ${model ?? '<family>'}\` (keep, rewrite or delete)`;
    if (event === 'retro-batch') return ' then propose one generation or constraint change';
    return r.onEvent ? ` then ${r.onEvent}` : '';
  };
  for (const r of due) lines.push(`- \`${r.id}\` (${r.side}, owner ${r.owner}): \`node scripts/doctrine-loop.mjs eval ${r.id}\`${next(r)}`);
  for (const c of uncovered) lines.push(`- New class \`${c}\` has no rule: propose the single highest-leverage generation or constraint change, with an eval of at least ${reg.pruneRule.minCases} cases, as a ratchet plus one paydown job.`);
  if (!due.length && !uncovered.length) lines.push('- Nothing due.');
  return lines.join('\n');
}

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, rule] = process.argv.slice(2);
  if (cmd === 'validate') {
    const errors = await validate();
    for (const e of errors) console.error(`doctrine: ${e}`);
    console.log(`doctrine: ${errors.length ? 'FAIL' : 'ok'} (${errors.length})`);
    process.exit(errors.length ? 1 : 0);
  } else if (cmd === 'eval') {
    const out = await evalRule(rule);
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.firstTry.rate === 1 && out.caught.rate === 1 ? 0 : 1);
  } else if (cmd === 'prune') {
    const shell = process.env.DOCTRINE_MODEL_CMD;
    if (!shell) { console.error('doctrine: prune pending: set DOCTRINE_MODEL_CMD (prompt on stdin, answer on stdout)'); process.exit(2); }
    const ask = (input) => {
      const r = spawnSync('sh', ['-c', shell], { input, encoding: 'utf8', maxBuffer: 1 << 24 });
      if (r.status !== 0) throw new Error(`model command failed: ${r.stderr}`);
      return r.stdout;
    };
    console.log(JSON.stringify(prune(rule, { model: arg('--model') ?? 'unknown', ask }), null, 2));
  } else if (cmd === 'plan') {
    console.log(plan({ event: arg('--event'), model: arg('--model'), subject: arg('--subject'), classes: (arg('--classes') ?? '').split(',').filter(Boolean) }));
  } else {
    console.error('usage: doctrine-loop.mjs validate | eval <rule> | prune <rule> --model <family> | plan --event <e>');
    process.exit(64);
  }
}
