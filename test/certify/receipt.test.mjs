import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appConfig, receiptInput } from './fixtures/app.mjs';
import { attestEvidence, buildReceipt, canonicalJSON, signReceipt, verifyEvidence,
  verifyReceipt, publishReceipt, receiptDigest, retainReceipt } from '../../certify/receipt.mjs';
import { signReceipt as signBuyerAuthorization } from '../../certify/judge/receipt.mjs';
const key = 'synthetic-receipt-test-key';
const judgeKey = 'synthetic-judge-test-key';
const repository = 'example/app';
const sourceSha = 'a'.repeat(40);
const workflowRun = 'walk-test';
const evidenceKeys = Object.fromEntries(['walk', 'privacy', 'buyer'].map(stage =>
  [stage, generateKeyPairSync('ed25519')]));
function setup() { const config = appConfig(); return { config, input: receiptInput(config) }; }
function evidenceFor(config, input, evidenceConfig = config) {
  const sha = sourceSha, runId = workflowRun, configDigest = receiptDigest(evidenceConfig);
  const evidence = Object.fromEntries(['walk', 'privacy', 'buyer'].map(stage => [stage,
    attestEvidence(stage, input[stage], { app: config.app, repository, sha, runId, configDigest,
      privateKey: evidenceKeys[stage].privateKey, keyId: `${stage}-fixture` })]));
  return { evidence, options: { repository, sha, runId,
    publicKeys: Object.fromEntries(Object.entries(evidenceKeys).map(([stage, pair]) => [stage, pair.publicKey])), key } };
}
function signed(config, input) {
  const prepared = evidenceFor(config, input);
  return signReceipt(prepared.evidence, { config, ...prepared.options, judgeSigningKey: judgeKey });
}

test('unsigned receipt is blocked; signed full evidence certifies without buyer pay before a positive canary', () => {
  const { config, input } = setup(); const draft = buildReceipt(config, input);
  assert.equal(draft.verdict, 'blocked'); assert.equal(verifyReceipt(draft, { key }), false);
  const receipt = signed(config, input);
  assert.equal(receipt.verdict, 'certified'); assert.equal(verifyReceipt(receipt, { key, config }), true);
  assert.equal(receipt.buyer.verdicts[0].objections[0], 'insufficient value');
  assert.equal(receipt.privacy.digest, receiptDigest(input.privacy));
  assert.equal(draft.signature, undefined);
});
const violations = {
  'missing stage': i => i.walk.stages.pop(),
  'zero stages': i => { i.walk.stages = []; },
  'duplicate stage': i => { i.walk.stages[1] = i.walk.stages[0]; },
  'wrong stage kind': i => { i.walk.stages[0].kind = 'wrong'; },
  'missing verdict': i => { delete i.walk.stages[0].verdict; },
  'skipped stage': i => { i.walk.stages[0].verdict = 'skipped'; },
  'failed stage': i => { i.walk.stages[0].verdict = 'failed'; },
  'blocked stage': i => { i.walk.stages[0].verdict = 'blocked'; },
  'error stage': i => { i.walk.stages[0].verdict = 'error'; },
  'missing evidence': i => { i.walk.stages[0].evidence = {}; },
  'reversed stage time': i => { i.walk.stages[0].tEndMs = -1; },
  'missing stage time': i => { delete i.walk.stages[0].tStartMs; },
  'bad timestamps': i => { i.walk.finishedAt = '2000-01-01'; },
  'privacy failed': i => { i.privacy.pass = false; },
  'privacy wrong app': i => { i.privacy.app = 'other'; },
  'privacy missing results': i => { i.privacy.results = []; },
  'privacy warning': i => { i.privacy.results[0].status = 'warn'; },
  'privacy missing controls': i => { i.privacy.controls = []; },
  'privacy broken control': i => { i.privacy.controls[0].ok = false; },
  'missing buyer verdict': i => { i.buyer.verdicts = [{}]; },
  'buyer verdict without advisory role': i => { i.buyer.verdicts = [{ verdict: 'error' }]; },
  'no buyer verdicts': i => { i.buyer.verdicts = []; },
  'missing voice channel': i => { i.walk.voice.channelsCovered.pop(); },
};
for (const [name, mutate] of Object.entries(violations)) test(`certification blocks ${name}`, () => {
  const { config, input } = setup(); mutate(input);
  const r = signed(config, input); assert.equal(r.verdict, 'blocked'); assert.equal(verifyReceipt(r, { key }), true);
});
test('configured positive canaries require deterministic buyer authorization, not a model pay', () => {
  const { config, input } = setup(); config.calibration.positiveCanaries = ['known-good'];
  assert.equal(signed(config, input).verdict, 'blocked');
  input.buyer.calibration.positiveCanary = true;
  input.buyer.verdicts[0].verdict = 'pay';
  assert.equal(signed(config, input).verdict, 'blocked');
  input.buyer.gate = 'ready'; assert.equal(signed(config, input).verdict, 'blocked');
  input.buyer.verdicts[0].verdict = 'no_pay';
  input.buyer.authorization = signBuyerAuthorization({ schema: 'company.buyer-authorization/v1', approved: true,
    source: 'deterministic-walk',
    app: config.app, sourceSha: input.walk.sha, walkId: 'walk-test', certDigest: 'b'.repeat(64),
    controlVersion: 'company.deterministic-dom-oracle/v1' }, judgeKey);
  const receipt = signed(config, input);
  assert.equal(receipt.verdict, 'certified');
  assert.equal(verifyReceipt(receipt, { key, config, judgeSigningKey: judgeKey }), true);
  input.buyer.authorization.app = 'other';
  assert.equal(signed(config, input).verdict, 'blocked');
});
for (const verdict of ['pay', 'no_pay', 'abstain', 'error']) test(`advisory buyer ${verdict} does not authorize or block`, () => {
  const { config, input } = setup(); input.buyer.verdicts[0].verdict = verdict;
  assert.equal(signed(config, input).verdict, 'certified');
});
test('advisory model calibration does not authorize or block', () => {
  for (const mutate of [i => { i.buyer.calibration.holdoutsNoPay = 0; },
    i => { i.buyer.calibration.controlNoPay = false; }, i => { i.buyer.calibration.positiveCanary = false; }]) {
    const { config, input } = setup(); mutate(input);
    assert.equal(signed(config, input).verdict, 'certified');
  }
});
test('missing config stages, channels, waste and capacity never certify', () => {
  for (const mutate of [c => { c.goldenPath.stages = []; }, c => { c.customerVoice.channels = []; },
    c => { c.waste = {}; }, c => { c.capacity = {}; }]) {
    const { config, input } = setup(); mutate(config); assert.equal(signed(config, input).verdict, 'blocked');
  }
});
test('signing requires authority and rejects caller-authored or tampered evidence', () => {
  const { config, input } = setup(); const prepared = evidenceFor(config, input);
  assert.throws(() => signReceipt(prepared.evidence, { config, ...prepared.options, key: '' }), /SIGNING_KEY/);
  assert.throws(() => signReceipt(prepared.evidence, { ...prepared.options }), /config/);
  assert.throws(() => signReceipt({ walk: input.walk, privacy: input.privacy, buyer: input.buyer },
    { config, ...prepared.options }), /signed walk evidence/);
  for (const stage of ['walk', 'privacy', 'buyer']) {
    const tampered = evidenceFor(config, input);
    tampered.evidence[stage].artifact.forged = true;
    assert.equal(verifyEvidence(tampered.evidence[stage], { stage, app: config.app,
      configDigest: receiptDigest(config), publicKey: evidenceKeys[stage].publicKey,
      repository, sha: input.walk.sha, runId: input.walk.runId }), false);
    assert.throws(() => signReceipt(tampered.evidence, { config, ...tampered.options }),
      new RegExp(`signed ${stage} evidence`));
  }
});

test('evidence bindings reject cross-repository, stale SHA, run and config reuse', () => {
  const { config, input } = setup(); const prepared = evidenceFor(config, input);
  for (const patch of [{ repository: 'other/app' }, { sha: 'b'.repeat(40) }, { runId: 'other-run' }]) {
    assert.throws(() => signReceipt(prepared.evidence, { config, ...prepared.options, ...patch }), /signed walk evidence/);
  }
  const changed = structuredClone(config); changed.waste.appId = 'changed';
  assert.throws(() => signReceipt(prepared.evidence, { config: changed, ...prepared.options }), /signed walk evidence/);
});
test('walk artifact identity must match its signed context', () => {
  for (const field of ['sha', 'runId']) {
    const { config, input } = setup(); delete input.walk[field];
    const prepared = evidenceFor(config, input);
    assert.throws(() => signReceipt(prepared.evidence, { config, ...prepared.options }), /walk evidence context/);
  }
});
test('tampering, wrong keys, malformed signatures and unsigned certified claims are rejected', () => {
  const { config, input } = setup(); const receipt = signed(config, input);
  assert.equal(verifyReceipt(receipt, { key: 'wrong' }), false);
  assert.equal(verifyReceipt({ ...receipt, sha: 'b'.repeat(40) }, { key }), false);
  assert.equal(verifyReceipt({ ...receipt, signature: undefined }, { key }), false);
  assert.equal(verifyReceipt({ ...receipt, signature: { algorithm: 'hmac-sha256', value: 'a' } }, { key }), false);
  const legacyBody = structuredClone(receipt);
  delete legacyBody.signature; delete legacyBody.provenance;
  legacyBody.checks = [{ id: 'legacy-claims', status: 'passed' }];
  const legacy = { ...legacyBody, signature: { algorithm: 'hmac-sha256-attested-v1',
    value: createHmac('sha256', key).update(canonicalJSON(legacyBody)).digest('hex') } };
  assert.equal(verifyReceipt(legacy, { key }), false);
  config.customerVoice.channels.push({ id: 'new' }); assert.equal(verifyReceipt(receipt, { key, config }), false);
  assert.equal(receiptDigest({ b: 2, a: 1 }), receiptDigest({ a: 1, b: 2 }));
});
for (const certified of [true, false]) test(`publish uses certification deployment and ${certified ? 'success' : 'failure'} status`, async () => {
  const { config, input } = setup(); if (!certified) input.walk.stages = [];
  const receipt = signed(config, input); const calls = [];
  const result = await publishReceipt(receipt, { repo: 'example/app', token: 'test-token', key,
    sha: input.walk.sha, runId: input.walk.runId,
    fetchImpl: async (url, init) => { calls.push({ url, ...init, body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ id: 42 }) }; } });
  assert.equal(result.deployment.id, 42); assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.github.com/repos/example/app/deployments');
  assert.equal(calls[0].body.ref, receipt.sha); assert.equal(calls[0].body.environment, 'certification');
  assert.equal(calls[0].body.auto_merge, false); assert.deepEqual(calls[0].body.required_contexts, []);
  assert.equal(calls[0].body.payload.digest, receiptDigest(receipt));
  assert.deepEqual(Object.keys(calls[0].body.payload).sort(), ['app', 'authentication', 'digest', 'finishedAt', 'repository', 'runId', 'schema', 'sha', 'verdict']);
  assert.equal(calls[1].url.endsWith('/42/statuses'), true);
  assert.equal(calls[1].body.state, certified ? 'success' : 'failure');
  assert.ok(calls[1].body.description.length <= 140);
});
test('full receipts are retained at their digest in private storage and safely retried', t => {
  const { config, input } = setup();
  const receipt = signed(config, input);
  const dir = mkdtempSync(join(tmpdir(), 'private-certification-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const digest = retainReceipt(receipt, dir);
  assert.equal(digest, receiptDigest(receipt));
  const artifact = join(dir, `${digest}.json`);
  assert.equal(statSync(artifact).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(artifact)), receipt);
  assert.equal(retainReceipt(receipt, dir), digest);
  writeFileSync(artifact, '{}');
  assert.throws(() => retainReceipt(receipt, dir), /does not match/);
});

test('publish rejects missing authority, unsigned receipts, HTTP failure and missing deployment id', async () => {
  const { config, input } = setup(); const r = signed(config, input);
  const opts = { repo: 'example/app', token: 'test-token', key, sha: input.walk.sha,
    runId: input.walk.runId, fetchImpl: () => { assert.fail('must not call'); } };
  for (const patch of [{ repo: '../bad' }, { repo: 'other/app' }, { token: '' }, { key: '' },
    { sha: 'b'.repeat(40) }, { runId: 'other-run' }]) await assert.rejects(publishReceipt(r, { ...opts, ...patch }));
  await assert.rejects(publishReceipt(buildReceipt(config, input), opts), /signed/);
  await assert.rejects(publishReceipt(r, { ...opts, fetchImpl: async () => ({ ok: false, status: 403 }) }), /403/);
  await assert.rejects(publishReceipt(r, { ...opts, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }), /id missing/);
  let n = 0;
  await assert.rejects(publishReceipt(r, { ...opts, fetchImpl: async () => ++n === 1 ? { ok: true, json: async () => ({ id: 42 }) } : { ok: false, status: 503 } }), /503/);
});

test('signing loads the app calibration file and fails closed on a missing file', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'certkit-calibration-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const { config, input } = setup(); delete config.calibration;
  assert.throws(() => signReceipt({}, { config, key, cwd }), /ENOENT/);
  const positive = { positiveCanaries: ['known-good'] };
  writeFileSync(join(cwd, config.buyer.calibration), JSON.stringify(positive));
  let prepared = evidenceFor(config, input, { ...config, calibration: positive });
  assert.equal(signReceipt(prepared.evidence, { config, cwd, ...prepared.options }).verdict, 'blocked');
  for (const invalid of [[], null, 'invalid', 12]) {
    writeFileSync(join(cwd, config.buyer.calibration), JSON.stringify(invalid));
    prepared = evidenceFor(config, input, { ...config, calibration: invalid });
    assert.equal(signReceipt(prepared.evidence, { config, cwd, ...prepared.options }).verdict, 'blocked');
  }
});
