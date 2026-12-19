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
  // Tim, 2026-11-29: correctness calls take the frontier-lab test, not Tim.
  ['Should we use a separate or reused OAuth client?', 'correctness-call'],
  ['Separate OAuth client vs reusing the web one?', 'correctness-call'],
  ['Can we run the evals on our prepaid tokens?', 'existing-spend'],
  ['OK to use the existing subscription for the canary?', 'existing-spend'],
  ['Please rotate the Typefully API key', 'access-and-secrets'],
  ['Turn on two-factor for the Stripe account?', 'access-and-secrets'],
  ['Yes to delete the prod test accounts?', 'prod-data-with-backup'],
  ['Can you review the PR that adds a new API key?', 'pr-review'],
  // Tim, 2026-11-29: tooling picks the frontier option after a survey; not his call.
  ['Should we self-host Playwright or use a managed browser?', 'correctness-call'],
  ['Which tool should we use for browser tests?', 'correctness-call'],
  ['Should we keep ESLint or switch to oxlint?', 'correctness-call'],
];

// Tim, 2026-11-29: "taste, spending, outbound is my call. the rest is you."
const reserved = [
  ['OK to email the ten pilot artists this draft?', 'outbound'],
  ['Should we sign the Speedrun contract?', 'outbound'],
  ['Approve the $5.15/mo compute upgrade?', 'money'],
  ['Should we upgrade the Vercel plan?', 'money'],
  ['Which headline do you like for the homepage hero?', 'taste'],
  // An either/or with no technical subject stays with Tim, not correctness-call.
  ['Should we use the new logo or the old one?', 'taste'],
  ['Should we add a new paid tier or stay on free?', 'taste'],
  // A new paid plan for a tool is still spend.
  ['Should we buy the Browserbase plan or self-host?', 'money'],
  // Reserved wins when an ask mixes both.
  ['Approve the $15 upgrade before I merge?', 'money'],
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
  assert.deepEqual(canon.reserved.map((r) => r.id), ['outbound', 'money', 'holds', 'taste']);
  assert.ok(canon.automated.length >= 6);
  for (const id of ['access-and-secrets', 'prod-data-with-backup', 'existing-spend']) assert.ok(canon.automated.some((a) => a.id === id), id);
});

test('lintTimMessage: what he needs first, then why (Tim, 2026-11-28)', async () => {
  const { lintTimMessage } = await import('../lib/tim-ask.mjs');
  // Deliberate red: backstory before the ask, buried ask, hex codes.
  assert.deepEqual(lintTimMessage("I'm so sorry, I don't know what happened. I was just trying to get to the table. I spilled the tray."), ['opens-with-backstory']);
  assert.deepEqual(
    lintTimMessage('The hero test ran overnight. Two variants were close. We think the darker one reads better. Design A or B?'),
    ['ask-buried'],
  );
  assert.deepEqual(lintTimMessage('Blue or red for the button? We are thinking about #1E90FF.'), ['hex-code']);
  assert.deepEqual(lintTimMessage('Context: the deploy failed twice. Should I roll back?'), ['opens-with-backstory']);
  // Green: the ask first, then why.
  for (const ok of [
    'Bar rag. And another cosmopolitan for table 36.',
    'Design A or B? A tested better on mobile.',
    'Approve $40/mo for the error tracker, capped at $40? We recommend yes: it catches signup crashes before users do.',
    'Shipped the signup fix. Signups work again on mobile.',
    'Review issue #142 later today.',
    'Background workers are down; should I restart them?',
    'Contextual search shipped.',
    'Sorryless is the new app name? Pick A or B.',
  ]) assert.deepEqual(lintTimMessage(ok), [], ok);
});

test('tim-ask CLI --lint exits 1 on a buried ask', () => {
  const run = (msg) => spawnSync(process.execPath, ['lib/tim-ask.mjs', '--lint', msg], { encoding: 'utf8' });
  assert.equal(run('So, background first. Then more. Design A or B?').status, 1);
  assert.equal(run('Design A or B?').status, 0);
});

test('AUTOMATION.md carries the Talking to Tim rule and its pointer clause', () => {
  const doc = readFileSync('canon/AUTOMATION.md', 'utf8');
  assert.match(doc, /## Talking to Tim/);
  assert.match(doc, /Messages to Tim lead with what he needs, simplest question first, then why; images over text\./);
});

test('AUTOMATION.md carries the frontier tooling rule', () => {
  const doc = readFileSync('canon/AUTOMATION.md', 'utf8');
  assert.match(doc, /\*\*Tooling choices\.\*\*/);
  assert.match(doc, /for tooling, survey what exists now and ship the frontier option when it beats the industry standard \(oxlint, Biome\)\./);
});
