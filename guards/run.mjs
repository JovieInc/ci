#!/usr/bin/env node
// Runs the shared guard suite in a consumer checkout (cwd).
import { readdirSync, readFileSync, existsSync, lstatSync, readlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { run as size, scopeFor } from './size.mjs';
import { checkMentions, DEFAULT_ALLOWLIST } from './mention.mjs';
import { checkBaselineIntegrity } from './baseline-integrity.mjs';

export const POINTER = 'JovieInc/ci canon/COMPANY.md';
export const AUTOMATION_POINTER = 'JovieInc/ci canon/AUTOMATION.md';
const HERE = dirname(fileURLToPath(import.meta.url));
const fails = [];

// A proposed checkout may tighten consumer baselines, but it cannot expand or
// remove the policy inputs used to judge that same change.
fails.push(...checkBaselineIntegrity().map((f) => `baseline-integrity: ${f}`));

// 1. AGENTS.md is the canonical file and points at the company canon.
//    CLAUDE.md, if present, must be a symlink to AGENTS.md (never the reverse).
const isLink = (f) => lstatSync(f, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
if (!existsSync('AGENTS.md')) {
  fails.push('agents-pointer: AGENTS.md is missing (it is the canonical agent doc)');
} else {
  if (isLink('AGENTS.md')) {
    fails.push('agents-pointer: AGENTS.md must be the real file; make CLAUDE.md the symlink to it');
  } else if (!readFileSync('AGENTS.md', 'utf8').includes(POINTER)) {
    fails.push(`agents-pointer: AGENTS.md does not contain "${POINTER}"`);
  }
}
if (existsSync('CLAUDE.md') || isLink('CLAUDE.md')) {
  if (!isLink('CLAUDE.md') || readlinkSync('CLAUDE.md') !== 'AGENTS.md') {
    fails.push('agents-pointer: CLAUDE.md must be a symlink to AGENTS.md (ln -s AGENTS.md CLAUDE.md)');
  }
}


// 3. Size ratchet.
// PR / merge_group: only files changed against SIZE_BASE_SHA fail; the rest warn.
// push to main (or a missing/unusable base): repo-wide, red.
const sizeResult = size({ cwd: '.', scope: scopeFor() });
fails.push(...sizeResult.fails.map((f) => `size-500: ${f}`));
const sizeWarnings = sizeResult.warnings.map((f) => `size-500 (pre-existing, not in this change): ${f}`);

// 4. Plugins (JOV-9975 and later).
// A plugin registered with mode "shadow" in canon/guards.json reports as
// warnings while it qualifies (no consumer goes red on a pin bump); flip the
// registry entry to "ratchet" to enforce. An entry with "required": false also
// only warns, whatever its mode, until it is promoted by removing that flag.
const pdir = join(HERE, 'plugins');
const registry = JSON.parse(readFileSync(join(HERE, '..', 'canon', 'guards.json'), 'utf8'));
const entryOf = (id) => registry.guards.find((g) => g.id === id);
const warnsOnly = (id) => entryOf(id)?.mode === 'shadow' || entryOf(id)?.required === false;
const warnings = [...sizeWarnings];
// 2. PR body mentions. Prose never blocks a merge: an unknown @handle (often
// CSS like @supports) is a warning, and the author can edit the body any time.
if (process.env.PR_BODY) {
  const al = JSON.parse(readFileSync(DEFAULT_ALLOWLIST, 'utf8'));
  for (const v of checkMentions(process.env.PR_BODY, al)) {
    if (v.reason === 'not-allowlisted') warnings.push(`mention: PR body mentions @${v.login}, who is not on the allowlist (wrap in backticks or remove)`);
  }
}
// agents-pointer (automation): shadow while consumers add the line (canon/AUTOMATION.md).
if (existsSync('AGENTS.md') && !isLink('AGENTS.md') && !readFileSync('AGENTS.md', 'utf8').includes(AUTOMATION_POINTER)) {
  warnings.push(`agents-pointer: AGENTS.md does not contain "${AUTOMATION_POINTER}" (see canon/AUTOMATION.md for the line)`);
}
for (const f of readdirSync(pdir).filter((x) => x.endsWith('.mjs'))) {
  const m = await import(pathToFileURL(join(pdir, f)).href);
  const r = await m.run({ cwd: '.', baselineDir: '.company-guards' });
  const sink = warnsOnly(m.name) ? warnings : fails;
  sink.push(...(r.fails || []).map((x) => `${m.name}: ${x}`));
  warnings.push(...(r.warnings || []).map((x) => `${m.name}: ${x}`));
}

for (const w of warnings) console.log(`::warning::${w}`);
for (const f of fails) console.error(`::error::${f}`);
console.log(`company-guards: ${fails.length ? 'FAIL' : 'ok'} (${fails.length})`);
if (fails.length) process.exit(1);
