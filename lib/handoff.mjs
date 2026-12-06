#!/usr/bin/env node
// Checks that a work handoff (canon/HANDOFF.md) is resumable by any agent.
// checkHandoff(text) returns problems; an empty list means it reads right.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUDGET = new URL('../canon/agent-budget.json', import.meta.url);
export const HEADING = '## Handoff v1';
export const FIELDS = ['Goal', 'Owner', 'Next', 'Trigger', 'Updated'];
export const SECTIONS = ['State', 'Open PRs', 'Rules', 'Decisions'];
export const OWNERS = ['any', 'codex', 'claude', 'summer', 'tim'];
const SECRET = [
  /\b(?:sk|pk|rk)[-_](?:live|test|ant|proj)?[-_]?[A-Za-z0-9]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/,
  /\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S{6,}/i,
];
const PLACEHOLDER = /^<.*>$|^(?:tbd|todo|\?+|-+)$/i;

export function maxBytes(path = BUDGET) {
  return JSON.parse(readFileSync(path, 'utf8')).handoffMaxBytes;
}

/** The `## Handoff v1` section of a Linear description or notes file, or null. */
export function extractHandoff(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const at = src.indexOf(HEADING);
  if (at === -1) return null;
  const rest = src.slice(at + HEADING.length);
  const end = rest.search(/^#{1,2} (?!#)/m);
  return (HEADING + (end === -1 ? rest : rest.slice(0, end))).trimEnd();
}

export function checkHandoff(text, { limit = maxBytes() } = {}) {
  const section = extractHandoff(text);
  if (!section) return [`missing "${HEADING}" section`];
  const problems = [];
  const bytes = Buffer.byteLength(section, 'utf8');
  if (bytes > limit) problems.push(`handoff is ${bytes} bytes, over the ${limit} byte limit`);
  for (const field of FIELDS) {
    const m = section.match(new RegExp(`^[-*] ${field}:[ \\t]*(.*)$`, 'm'));
    if (!m) problems.push(`missing "- ${field}:" line`);
    else if (!m[1].trim() || PLACEHOLDER.test(m[1].trim())) problems.push(`"${field}" is empty`);
  }
  const owner = section.match(/^[-*] Owner:[ \t]*(\S+)/m)?.[1]?.toLowerCase();
  if (owner && !PLACEHOLDER.test(owner) && !OWNERS.includes(owner))
    problems.push(`Owner "${owner}" is not one of ${OWNERS.join(', ')}`);
  for (const name of SECTIONS) {
    const m = section.match(new RegExp(`^### ${name}[ \\t]*\\n([\\s\\S]*?)(?=^### |(?![\\s\\S]))`, 'm'));
    if (!m) problems.push(`missing "### ${name}" section`);
    else if (!m[1].trim()) problems.push(`"### ${name}" is empty (write "none")`);
  }
  if (SECRET.some((re) => re.test(section))) problems.push('looks like it holds a secret or token');
  return problems;
}

function cli([cmd, file]) {
  if (cmd !== 'check' || !file) {
    process.stderr.write('usage: node lib/handoff.mjs check <file|->\n');
    return 2;
  }
  const text = readFileSync(file === '-' ? 0 : file, 'utf8');
  const problems = checkHandoff(text);
  for (const p of problems) process.stdout.write(`handoff: ${p}\n`);
  if (!problems.length) process.stdout.write('handoff: ok\n');
  return problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = cli(process.argv.slice(2));
