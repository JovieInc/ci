import test from 'node:test';
import assert from 'node:assert/strict';
import { buyerReady } from '../../certify/buyer/gate.mjs';
import { calibrate } from '../../certify/buyer/calibrate.mjs';
import { sealReceipt } from '../../certify/buyer/store.mjs';
import { verifyReceiptSignature } from '../../certify/judge/receipt.mjs';
import { fixture, APPS, gateFixture, NOW, SHA } from './fixtures/support.mjs';

for (const app of APPS) test(`${app.app}: ready requires deterministic own-walk authorization and Tim yes`, t => {
  const f = fixture(t, app, { paths: true });
  const input = { ...gateFixture(f.config), cwd: f.cwd };
  const ready = buyerReady(input);
  assert.equal(ready.ready, true);
  assert.equal(ready.authorization.source, 'deterministic-walk');
  assert.equal(verifyReceiptSignature(ready.authorization, input.signingKey), true);
  assert.deepEqual(ready.advisory, { verdict: 'pay', pPay: 0.7 });
  const waiting = buyerReady({ ...input, timYes: false });
  assert.equal(waiting.ready, false); assert.equal(waiting.machineReady, true);
  assert.equal(waiting.authorization, null);
  assert.equal(waiting.next, 'ask-tim'); assert.ok(waiting.reasons.includes('tim-approval-required'));
  assert.equal(buyerReady({ ...input, timYes: 'yes' }).ready, false);
});

const mutations = [
  ['no SHA', input => { input.sha = null; }],
  ['no subject', input => { input.subject = null; }],
  ['no certification', input => { input.cert = null; }],
  ['cert blocked', input => { input.cert.allow = false; }],
  ['cert SHA missing', input => { delete input.cert.sourceSha; }],
  ['cert SHA mismatch', input => { input.cert.sourceSha = 'other'; }],
  ['cert app mismatch', input => { input.cert.app = 'other'; }],
  ['cert walk missing', input => { delete input.cert.walkId; }],
  ['cert digest missing', input => { delete input.cert.digest; }],
  ['cert deterministic control missing', input => { delete input.cert.controlVersion; }],
  ['authorization signing key missing', input => { input.signingKey = ''; }],
  ['cert invalid date', input => { input.cert.judgedAt = 'invalid'; }],
  ['cert future date', input => { input.cert.judgedAt = new Date(NOW + 1).toISOString(); }],
  ['cert stale', input => { input.cert.judgedAt = new Date(NOW - 4 * 86_400_000).toISOString(); }],
  ['missing own walk', input => { input.receipts.pop(); }],
  ['stand-in own walk', input => { input.receipts.at(-1).walkSubject = null; }],
  ['own wrong SHA', input => { input.receipts.at(-1).sha = 'other'; }],
  ['own walk mismatch', input => { input.receipts.at(-1).walkId = 'other-walk'; }],
  ['own advisory role missing', input => { delete input.receipts.at(-1).decisionRole; }],
  ['own stale', input => { input.receipts.at(-1).at = new Date(NOW - 4 * 86_400_000).toISOString(); }],
  ['own future', input => { input.receipts.at(-1).at = new Date(NOW + 1).toISOString(); }],
  ['own invalid time', input => { input.receipts.at(-1).at = 'invalid'; }],
  ['own outdated rubric', input => { input.receipts.at(-1).rubric = 'old'; }],
  ['own company-config drift', input => { input.receipts.at(-1).configDigest = 'old'; }],
  ['own receipt app mismatch', input => { input.receipts.at(-1).app = 'other'; }],
  ['no receipts', input => { input.receipts = []; }],
];
for (const [name, mutate] of mutations) test(`negative control: ready gate rejects ${name}`, t => {
  const f = fixture(t); const input = { ...gateFixture(f.config), cwd: f.cwd };
  mutate(input); input.receipts = input.receipts.map(sealReceipt);
  const result = buyerReady(input);
  assert.equal(result.ready, false, name); assert.equal(result.machineReady, false, name);
  assert.equal(result.next, 'keep-cooking'); assert.ok(result.reasons.length);
});
for (const verdict of ['pay', 'no_pay', 'abstain']) test(`model ${verdict} remains advisory at the buyer gate`, t => {
  const f = fixture(t); const input = { ...gateFixture(f.config), cwd: f.cwd };
  const own = input.receipts.pop();
  own.verdict = verdict; own.pPay = verdict === 'pay' ? 1 : null; own.strong = null;
  input.receipts.push(sealReceipt(own));
  const result = buyerReady(input);
  assert.equal(result.ready, true);
  assert.equal(result.advisory.verdict, verdict);
});
test('model-only pay cannot mint buyer authorization', t => {
  const f = fixture(t); const input = { ...gateFixture(f.config), cwd: f.cwd, cert: null };
  const result = buyerReady(input);
  assert.equal(result.advisory.verdict, 'pay');
  assert.equal(result.ready, false);
  assert.equal(result.authorization, null);
});
test('receipt integrity is checked by pure gate as well as the file reader', t => {
  const f = fixture(t); const input = { ...gateFixture(f.config), cwd: f.cwd };
  input.receipts.at(-1).pPay = 0.99;
  assert.equal(buyerReady(input).ready, false);
});
for (const spec of APPS) test(`${spec.app}: calibrate executes all holdouts, positives and off-audience controls`, async t => {
  const f = fixture(t, spec); const seen = [];
  const result = await calibrate({ ...f, walk: 'own', sha: SHA, evaluateRun: async args => {
    seen.push(args);
    return { verdict: args.expect === 'pay' ? 'pay' : 'no_pay', pPay: args.expect === 'pay' ? 0.7 : 0.03, holdoutHolds: true, sha: SHA };
  } });
  assert.equal(result.status, 'passed'); assert.equal(seen.length, 5);
  assert.equal(seen.filter(row => row.holdout).length, 4);
  assert.equal(seen.at(-1).persona, 'control');
});
test('calibration fails closed on a seeded false positive, outage, missing positive or control', async t => {
  const f = fixture(t);
  const falsePositive = await calibrate({ ...f, walk: 'own', sha: SHA,
    evaluateRun: async () => ({ verdict: 'pay', pPay: 0.8, holdoutHolds: true, sha: SHA }) });
  assert.equal(falsePositive.status, 'failed');
  const outage = await calibrate({ ...f, evaluateRun: async () => { throw new Error('offline'); } });
  assert.equal(outage.status, 'failed');
  f.config.buyer.calibration.positiveCanaries = [];
  const missing = await calibrate({ ...f, evaluateRun: async () => ({ verdict: 'no_pay', pPay: 0.01, holdoutHolds: true }) });
  assert.equal(missing.status, 'failed');
  f.config.buyer.calibration.holdouts[0].expect = 'pay';
  await assert.rejects(calibrate(f), /invalid calibration/);
});
