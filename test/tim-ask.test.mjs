import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { classifyAsk } from '../lib/tim-ask.mjs';

// Deliberate red: real shapes of asks agents sent Tim that canon says are automated.
const automated = [
  ['Can you review PR #26806 before I merge it?', 'pr-review'],
  ['Should I merge the auth fix now that CI is green?', 'pr-merge'],
  ['Is it ok to merge?', 'pr-merge'],
  ['Could you mark the PR ready for review?', 'pr-ready'],
  ['Please mark the task done when you get a sec', 'pr-ready'],
  ['Does this fix look right to you?', 'correctness-call'],
  ['Which approach should we take for the retry bug, A or B?', 'correctness-call'],
  ['Want me to put the new onboarding behind a feature flag?', 'feature-flag'],
  ['Can you re-run the CI checks on main?', 'ci-and-tooling'],
  ['Can you set the GBRAIN_HEALTH_URL env var on Vercel?', 'ci-and-tooling'],
  ['Should I close the duplicate Linear issues?', 'routine-writes'],
];

const reserved = [
  ['OK to email the ten pilot artists this draft?', 'outbound'],
  ['Approve the $5.15/mo compute upgrade?', 'money'],
  ['Please rotate the Typefully API key', 'secrets-access'],
  ['Turn on two-factor for the Stripe account?', 'account-security'],
  ['Yes to delete the prod test accounts?', 'destructive-prod-data'],
  ['Should we sign the Speedrun contract?', 'legal-holds'],
  ['Which headline do you like for the homepage hero?', 'taste'],
  // Reserved wins when an ask mixes both.
  ['Can you review the PR that adds a new API key?', 'secrets-access'],
];

test('asks canon calls automated are flagged', () => {
  for (const [ask, cls] of automated) {
    const r = classifyAsk(ask);
    assert.equal(r.verdict, 'automated', ask);
    assert.equal(r.class, cls, ask);
  }
});

test('reserved asks pass, taste is non-blocking', () => {
  for (const [ask, cls] of reserved) {
    const r = classifyAsk(ask);
    assert.equal(r.verdict, 'reserved', ask);
    assert.equal(r.class, cls, ask);
  }
  assert.equal(classifyAsk('Which headline do you like?').blocking, false);
  assert.equal(classifyAsk('Approve $40 for the domain?').blocking, true);
});

test('empty or unrelated asks are unclassified', () => {
  assert.equal(classifyAsk('').verdict, 'unclassified');
  assert.equal(classifyAsk('How was the investor meeting?').verdict, 'unclassified');
});

test('CLI exits 1 on an automated ask and 0 on a reserved one', () => {
  const cli = new URL('../lib/tim-ask.mjs', import.meta.url).pathname;
  assert.equal(spawnSync(process.execPath, [cli, 'Should I merge this PR?']).status, 1);
  assert.equal(spawnSync(process.execPath, [cli, 'OK to email the artists?']).status, 0);
});

test('every class in automation.json is named in AUTOMATION.md', () => {
  const doc = readFileSync(new URL('../canon/AUTOMATION.md', import.meta.url), 'utf8');
  const canon = JSON.parse(readFileSync(new URL('../canon/automation.json', import.meta.url), 'utf8'));
  assert.equal(canon.doc, 'canon/AUTOMATION.md');
  assert.match(doc, /Automation: JovieInc\/ci canon\/AUTOMATION\.md\./);
  assert.ok(canon.reserved.length >= 7 && canon.automated.length >= 6);
});
