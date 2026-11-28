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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = process.argv.slice(2).join(' ') || readFileSync(0, 'utf8');
  const result = classifyAsk(text);
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.verdict === 'automated') {
    process.stderr.write(`tim-ask: "${result.class}" is automated (canon/AUTOMATION.md). Do it and report; don't ask Tim.\n`);
    process.exitCode = 1;
  }
}
