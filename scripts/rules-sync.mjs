#!/usr/bin/env node
// Writes or checks the generated copies of the company rules in canon/rules/
// (canon/placement.json itemHomes.generatedRules, canon/PLACEMENT.md).
//
//   node scripts/rules-sync.mjs --root <consumer checkout> [--repo owner/name] [--write]
//
// Without --write it is the drift check: exit 1 when any copy for the repo is
// missing or differs from the canon render. --write stamps each copy with the
// ci commit it is run from (run it from a ci checkout at the pin you ship).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copiesFor, loadPolicy, renderRule, repoOf, sameCopy } from '../guards/plugins/item-homes.mjs';

const CI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function sync({ root, repo = repoOf(root), write = false, sha }) {
  if (!repo) throw new Error('rules-sync: cannot tell the repo; pass --repo owner/name');
  const stamp = sha ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: CI_ROOT, encoding: 'utf8' }).trim();
  const results = [];
  for (const { rule, path } of copiesFor(repo, loadPolicy())) {
    const want = renderRule(rule, repo, stamp);
    const file = join(root, path);
    const have = existsSync(file) ? readFileSync(file, 'utf8') : null;
    const state = have === null ? 'missing' : sameCopy(have, want) ? 'ok' : 'drift';
    if (write && have !== want) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, want);
    }
    results.push({ rule: rule.id, path, state });
  }
  return { repo, results };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const write = process.argv.includes('--write');
  const { repo, results } = sync({ root: resolve(arg('--root') ?? '.'), repo: arg('--repo'), write });
  if (!results.length) console.log(`rules-sync: no generated rules for ${repo}`);
  for (const r of results) console.log(`rules-sync: ${repo} ${r.path} (${r.rule}): ${write && r.state !== 'ok' ? `${r.state}, written` : r.state}`);
  if (!write && results.some((r) => r.state !== 'ok')) {
    console.error('rules-sync: a copy differs from JovieInc/ci canon/rules/; edit the canon and run with --write (canon/PLACEMENT.md#one-home-per-item)');
    process.exit(1);
  }
}
