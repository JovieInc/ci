#!/usr/bin/env node
// Classifies an ask an agent wants to send to Tim against canon/AUTOMATION.md.
// verdict: 'reserved' (fine to ask), 'automated' (defect: do it, don't ask) or
// 'unclassified' (no rule matched; ask only if it is really on the reserved list).
// A reserved match wins over an automated one.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CANON = new URL('../canon/automation.json', import.meta.url);

export function loadAutomation(path = CANON) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const compile = (rows) => rows.map((r) => ({ ...r, regex: r.patterns.map((p) => new RegExp(p, 'i')) }));
  return { reserved: compile(raw.reserved), automated: compile(raw.automated) };
}

const firstMatch = (rows, text) => {
  for (const row of rows) for (const re of row.regex) if (re.test(text)) return row;
  return null;
};

export function classifyAsk(text, canon = loadAutomation()) {
  const ask = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!ask) return { verdict: 'unclassified', class: null };
  const reserved = firstMatch(canon.reserved, ask);
  if (reserved) return { verdict: 'reserved', class: reserved.id, blocking: reserved.blocking };
  const automated = firstMatch(canon.automated, ask);
  if (automated) return { verdict: 'automated', class: automated.id };
  return { verdict: 'unclassified', class: null };
}

// Shape of a message to Tim ("Talking to Tim" in canon/AUTOMATION.md): what he
// needs first, then why. Returns the problems found; empty means it reads right.
const BACKSTORY = /^(?:(?:hey|hi|ok|okay|so)[,!.]?\s+)?(?:(?:i'?m (?:so )?sorry|sorry|apologies|as you know|as background|i wanted to|just wanted to|just a heads up|long story)\b|so,|(?:quick |some |a bit of )?(?:background|context)\s*[:,—-])/i;
const HEX = /(?:^|[^\w&/])#(?=[0-9a-f]*[a-f])(?:[0-9a-f]{6}|[0-9a-f]{3})\b/i;

export function lintTimMessage(text) {
  const msg = String(text ?? '').trim();
  const problems = [];
  if (!msg) return problems;
  if (BACKSTORY.test(msg)) problems.push('opens-with-backstory');
  if (HEX.test(msg)) problems.push('hex-code');
  const sentences = msg.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim());
  const firstAsk = sentences.findIndex((s) => s.trim().endsWith('?'));
  if (firstAsk > 1) problems.push('ask-buried');
  problems.push(...spendAskGaps(msg));
  problems.push(...secretAskGaps(msg));
  return problems;
}

// A spend ask to Tim arrives answered (canon/SPEND-ASKS.md, Tim 2026-12-19):
// projection, budget, our recommendation, value case; owned machines first.
// Applies only to a message that asks Tim for spend beyond what is bought.
const ASKS = /\?|\b(approve|ok(ay)? to|go ahead|green ?light|sign off|your call)\b/i;
const INCLUDED = /\b(inside|within|on|under) (the |our )?(existing |included |prepaid )?(plan|subscription|credits?|tokens|quota|limit|seats?)\b/i;
const SEE_WHAT_IT_COSTS = /\b(see|find out|learn|check) (what|how much) (it|that|this|the bill)( (would|will))? (costs?|comes? to|run)\b|\bsee what (it|the bill) (costs|comes to|looks like)\b|\btry it and see\b/i;
const SPEND_CHECKS = [
  ['spend-no-projection', /\$\s?\d|\b\d[\d,.]*k?\s?(usd|dollars)\b/i],
  ['spend-no-budget', /\b(budget|cap(ped)?|ceiling|hard stop|stop at|no more than|up to \$|max(imum)? (of )?\$|limit (of|at) \$|kill (it )?at)\b/i],
  ['spend-no-recommendation', /\b(recommend\w*|we suggest|i suggest|our call|my call|we should|we'd|i'd|go with|worth it|not worth)\b/i],
  ['spend-no-value-case', /\b(worth|because|so (that|we)|unlocks?|saves?|pays? (for itself|back|off)|payback|roi|faster|\d+x|pmf|revenue|instead of|than|catch(es)?|prevents?|protects?|cuts?)\b|\b(recommend\w*|we suggest|our call)\W+(yes|no)\s*[:,;]\s*\w+/i],
];
const RENTS_COMPUTE = /\b(rent\w*|lease|buy|purchase|add|upgrade|scale( up)?|move to)\b.{0,40}\b(runners?|machines?|servers?|gpus?|vms?|instances?|compute|build (boxes|machines)|mac ?minis?|hosted (macos|ci|runners?))\b/i;
const OWNED_FIRST = /\b(our (own )?(macs?|linux box|machines?|hardware)|machines? we (already )?own|owned (machines?|hardware|capacity)|self-hosted|on the (mac|linux box))\b/i;

export function spendAskGaps(text, canon = loadAutomation()) {
  const msg = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!msg || !ASKS.test(msg) || INCLUDED.test(msg)) return [];
  if (classifyAsk(msg, canon).class !== 'money' && !SEE_WHAT_IT_COSTS.test(msg)) return [];
  const gaps = SPEND_CHECKS.filter(([, re]) => !re.test(msg)).map(([id]) => id);
  if (SEE_WHAT_IT_COSTS.test(msg)) gaps.unshift('spend-see-what-it-costs');
  if (RENTS_COMPUTE.test(msg) && !OWNED_FIRST.test(msg)) gaps.push('spend-owned-first');
  return gaps;
}

// Secrets (canon/SECRETS.md, Tim 2026-12-19): an agent sets a stored secret
// CLI to CLI without showing the value, or uses OIDC. Asking Tim to set or
// paste one is a defect unless only his own sign-in at the provider can mint
// it, and then the ask names that one step.
const SECRET_I = /\b(secrets?|tokens?|api[ -]?keys?|credentials?|passwords?|private keys?|[A-Z][A-Z0-9_]*_(TOKEN|KEY|SECRET|PASSWORD|PAT))\b/i;
const ASKS_TIM = /\?|\b(approve|please|could you|can you|would you|need(s|ed)? (you|tim)|blocked (on|until) (you|tim)|waiting (on|for) (you|tim)|tim (to|needs to|must))\b/i;
const SETS = /\b(add|set|paste|put|create|enter|update|store|upload|configure|provide|rotate)\b/i;
const STORE = /\b(github|gh|actions|dependabot|vercel|doppler|cloudflare|wrangler|ci|repo(sitory)?|env(ironment)?( var(iable)?s?)?|secrets? store)\b/i;
const PASTE = /\b(paste|send|share|dm|give)\b.{0,30}\b(here|in (the )?(chat|thread|linear|slack|this)|(to|with) (me|us)|me|us)\b/i;
const SIGNIN_ONLY = /\b(only (your|tim'?s) (own )?(sign[- ]?in|login|log[- ]?in|account|session)|can only be (minted|created|issued|generated) (by|from|in) your|needs your own sign[- ]?in at)\b/i;

export function secretAskGaps(text) {
  const msg = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!msg || !SECRET_I.test(msg) || !ASKS_TIM.test(msg)) return [];
  const gaps = [];
  if (PASTE.test(msg)) gaps.push('secret-paste-in-chat');
  if (SETS.test(msg) && STORE.test(msg) && !SIGNIN_ONLY.test(msg)) gaps.push('secret-ask-cli-settable');
  return gaps;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--lint') {
  const text = process.argv.slice(3).join(' ') || readFileSync(0, 'utf8');
  const problems = lintTimMessage(text);
  process.stdout.write(JSON.stringify({ problems }) + '\n');
  if (problems.length) {
    const spend = problems.some((p) => p.startsWith('spend-'));
    const secret = problems.some((p) => p.startsWith('secret-'));
    const why = secret
      ? 'Set the secret yourself CLI to CLI without showing the value, or use OIDC; ask Tim only for a sign-in only he can do (canon/SECRETS.md).'
      : spend
        ? 'A spend ask carries projection, budget, our recommendation and value case; owned machines first (canon/SPEND-ASKS.md).'
        : 'Lead with what Tim needs, then why (canon/AUTOMATION.md "Talking to Tim").';
    process.stderr.write(`tim-ask: ${problems.join(', ')}. ${why}\n`);
    process.exitCode = 1;
  }
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = process.argv.slice(2).join(' ') || readFileSync(0, 'utf8');
  const result = classifyAsk(text);
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.verdict === 'automated') {
    process.stderr.write(`tim-ask: "${result.class}" is automated (canon/AUTOMATION.md). Do it and report; don't ask Tim.\n`);
    process.exitCode = 1;
  }
}
