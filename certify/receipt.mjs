import { createHash, createHmac, randomUUID, sign as signData, timingSafeEqual, verify as verifyData } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { foldVerdict } from './lib/outcome-verifier.mjs';
import { signDeploymentSummary } from './deployment-summary.mjs';
import { verifyReceiptSignature as verifyBuyerAuthorization } from './judge/receipt.mjs';

export const RECEIPT_SCHEMA = 'company.cert-receipt/v2';
export const EVIDENCE_SCHEMA = 'company.cert-evidence/v1';
const RECEIPT_SIGNATURE_ALGORITHM = 'hmac-sha256-attested-v2';
const RECEIPT_SIGNATURE_CONTEXT = `${RECEIPT_SCHEMA}:attested:v1\0`;
const EVIDENCE_STAGES = ['walk', 'privacy', 'buyer'];
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const evidencePresent = x => nonempty(x) || (x && typeof x === 'object' && Object.keys(x).length > 0);
export function canonicalJSON(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort()
    .filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonicalJSON(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export function receiptDigest(value) {
  return createHash('sha256').update(canonicalJSON(value)).digest('hex');
}

export function retainReceipt(receipt, directory) {
  const root = resolve(directory);
  const stat = statSync(root);
  if (realpathSync(root) !== root || !stat.isDirectory() || (stat.mode & 0o077)) {
    throw new Error('Certification receipt storage must be an existing private directory');
  }
  const digest = receiptDigest(receipt);
  const destination = join(root, `${digest}.json`);
  const temporary = join(root, `.${randomUUID()}.tmp`);
  writeFileSync(temporary, canonicalJSON(receipt) + '\n', { mode: 0o600, flag: 'wx' });
  try {
    linkSync(temporary, destination);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const fd = openSync(destination, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const existing = fstatSync(fd);
      if (!existing.isFile() || (existing.mode & 0o077) ||
          receiptDigest(JSON.parse(readFileSync(fd, 'utf8'))) !== digest) {
        throw new Error('Stored certification receipt does not match its digest or access policy');
      }
    } finally {
      closeSync(fd);
    }
  } finally {
    unlinkSync(temporary);
  }
  return digest;
}

function evidenceBody(evidence) {
  const { signature, ...body } = evidence;
  return body;
}

function validProvenance(provenance) {
  return provenance?.schema === EVIDENCE_SCHEMA &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(provenance?.repository ?? '') &&
    /^[a-f0-9]{64}$/.test(provenance?.configDigest ?? '') &&
    Array.isArray(provenance?.evidence) && provenance.evidence.length === EVIDENCE_STAGES.length &&
    EVIDENCE_STAGES.every(stage => {
      const rows = provenance.evidence.filter(row => row?.stage === stage);
      return rows.length === 1 && /^[a-f0-9]{64}$/.test(rows[0]?.artifactDigest) &&
        /^[a-f0-9]{64}$/.test(rows[0]?.attestationDigest) && nonempty(rows[0]?.keyId);
    });
}

export function attestEvidence(stage, artifact, { app, repository, sha, runId, configDigest,
  privateKey, keyId = 'default' } = {}) {
  if (!EVIDENCE_STAGES.includes(stage) || !artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
    throw new Error('Certification evidence stage and artifact required');
  }
  if (!nonempty(app) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? '') ||
      !/^[a-f0-9]{40,64}$/i.test(sha ?? '') || !nonempty(runId) ||
      !/^[a-f0-9]{64}$/.test(configDigest ?? '') || !privateKey) {
    throw new Error('Certification evidence bindings and private key required');
  }
  const body = { schema: EVIDENCE_SCHEMA, stage, app, repository, sha, runId, configDigest,
    artifactDigest: receiptDigest(artifact), artifact: structuredClone(artifact) };
  return { ...body, signature: { algorithm: 'ed25519', keyId,
    value: signData(null, Buffer.from(canonicalJSON(body)), privateKey).toString('base64') } };
}

export function verifyEvidence(evidence, { stage, app, repository, sha, runId, configDigest,
  publicKey } = {}) {
  try {
    if (!evidence || evidence.schema !== EVIDENCE_SCHEMA || evidence.stage !== stage ||
        evidence.app !== app || evidence.repository !== repository || evidence.sha !== sha ||
        evidence.runId !== runId || evidence.configDigest !== configDigest ||
        !evidence.artifact || typeof evidence.artifact !== 'object' || Array.isArray(evidence.artifact) ||
        evidence.artifactDigest !== receiptDigest(evidence.artifact) ||
        evidence.signature?.algorithm !== 'ed25519' || !nonempty(evidence.signature.keyId) ||
        !nonempty(evidence.signature.value) || !publicKey) return false;
    const signature = Buffer.from(evidence.signature.value, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== evidence.signature.value) return false;
    return verifyData(null, Buffer.from(canonicalJSON(evidenceBody(evidence))), publicKey, signature);
  } catch { return false; }
}

export function receiptChecks(receipt, config, { judgeSigningKey = process.env.CERT_JUDGE_SIGNING_KEY } = {}) {
  const checks = [];
  const add = (id, pass) => checks.push({ id, status: pass === true ? 'passed' : 'blocked' });
  add('identity', receipt.schema === RECEIPT_SCHEMA && nonempty(config?.app) && receipt.app === config.app &&
    /^[a-f0-9]{40,64}$/i.test(receipt.sha) && nonempty(receipt.runId));
  add('timestamps', Number.isFinite(Date.parse(receipt.startedAt)) &&
    Date.parse(receipt.finishedAt) >= Date.parse(receipt.startedAt));
  const expected = config?.goldenPath?.stages ?? [];
  const stages = receipt.stages ?? [];
  add('stages-present', expected.length > 0 && stages.length === expected.length &&
    new Set(expected.map(s => s.id)).size === expected.length);
  for (const stage of expected) {
    const matches = stages.filter(s => s.id === stage.id);
    const row = matches[0];
    add(`stage:${stage.id}`, matches.length === 1 && row.kind === stage.kind && row.verdict === 'passed' &&
      Number.isFinite(row.tStartMs) && row.tStartMs >= 0 && Number.isFinite(row.tEndMs) &&
      row.tEndMs >= row.tStartMs && evidencePresent(row.evidence));
  }
  add('privacy', receipt.privacy?.pass === true && /^[a-f0-9]{64}$/.test(receipt.privacy?.digest));
  const b = receipt.buyer;
  add('buyer-recorded', Array.isArray(b?.verdicts) && b.verdicts.length > 0 &&
    Array.from(b.verdicts).every(v => v?.role === 'advisory' &&
      ['pay', 'no_pay', 'abstain', 'error'].includes(v.verdict)));
  const positiveCanaries = config?.calibration?.positiveCanaries ?? config?.buyer?.positiveCanaries ?? [];
  add('positive-calibration-config', config?.calibration !== null &&
    (config?.calibration === undefined || (typeof config.calibration === 'object' && !Array.isArray(config.calibration))) &&
    Array.isArray(positiveCanaries));
  if (positiveCanaries.length > 0) {
    const auth = b?.authorization;
    add('buyer-ready', b?.gate === 'ready' && verifyBuyerAuthorization(auth, judgeSigningKey) &&
      auth?.schema === 'company.buyer-authorization/v1' && auth.approved === true &&
      auth.source === 'deterministic-walk' && auth.app === receipt.app && auth.sourceSha === receipt.sha &&
      nonempty(auth.walkId) && /^[a-f0-9]{64}$/i.test(auth.certDigest ?? '') &&
      auth.controlVersion === 'company.deterministic-dom-oracle/v1');
  }
  const channels = config?.customerVoice?.channels ?? [];
  add('voice', channels.length > 0 && channels.every(ch => nonempty(ch.id) && receipt.voice?.channelsCovered?.includes(ch.id)));
  add('waste', nonempty(config?.waste?.appId) && receipt.waste?.appId === config.waste.appId);
  add('capacity', nonempty(config?.capacity?.appId) && receipt.capacity?.appId === config.capacity.appId);
  const provenance = receipt.provenance;
  add('provenance', config && validProvenance(provenance) &&
    provenance.configDigest === receiptDigest(config));
  return checks;
}

export function buildReceipt(config, { walk = {}, buyer = {}, privacy = {}, voice = walk.voice ?? {},
  sha = walk.sha, runId = walk.runId ?? walk.run_id, startedAt = walk.startedAt ?? walk.started_at,
  finishedAt = walk.finishedAt ?? walk.finished_at } = {}) {
  const privacyPass = privacy.schema === 'company.privacy-record/v1' && privacy.app === config.app &&
    privacy.pass === true && privacy.controls_ok === true && privacy.controls?.length > 0 &&
    privacy.controls.every(c => c.ok === true) && privacy.results?.length > 0 &&
    privacy.results.every(r => r.status === 'pass');
  const receipt = {
    schema: RECEIPT_SCHEMA, app: config.app, sha, runId, startedAt, finishedAt,
    stages: (walk.stages ?? []).map(s => ({ id: s.id, kind: s.kind, verdict: s.verdict,
      tStartMs: s.tStartMs, tEndMs: s.tEndMs, evidence: s.evidence })),
    buyer: { verdicts: buyer.verdicts ?? [], calibration: {
      holdoutsNoPay: buyer.calibration?.holdoutsNoPay ?? 0,
      controlNoPay: buyer.calibration?.controlNoPay === true,
      positiveCanary: buyer.calibration?.positiveCanary === true,
    }, gate: buyer.gate ?? 'blocked', authorization: buyer.authorization ?? null },
    privacy: { digest: receiptDigest(privacy), pass: privacyPass === true },
    voice: { channelsCovered: voice.channelsCovered ?? [] },
    waste: { appId: config.waste?.appId }, capacity: { appId: config.capacity?.appId },
    verdict: 'blocked',
  };
  receipt.checks = receiptChecks(receipt, config);
  return receipt;
}

function unsigned(receipt) {
  const { signature, ...body } = receipt;
  return body;
}
function receiptMac(body, key) {
  return createHmac('sha256', key).update(RECEIPT_SIGNATURE_CONTEXT).update(canonicalJSON(body)).digest();
}
export function signReceipt(evidence, { config, repository, sha, runId, publicKeys,
  cwd = process.cwd(), key = process.env.CERT_RECEIPT_SIGNING_KEY,
  judgeSigningKey = process.env.CERT_JUDGE_SIGNING_KEY } = {}) {
  if (!nonempty(key)) throw new Error('CERT_RECEIPT_SIGNING_KEY required');
  if (!config) throw new Error('App config required when signing');
  if (!config.calibration && typeof config.buyer?.calibration === 'string') {
    config = { ...config, calibration: JSON.parse(readFileSync(resolve(cwd, config.buyer.calibration), 'utf8')) };
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? '') ||
      !/^[a-f0-9]{40,64}$/i.test(sha ?? '') || !nonempty(runId)) {
    throw new Error('Trusted repository, SHA and run ID required when signing');
  }
  const configDigest = receiptDigest(config);
  const artifacts = {};
  for (const stage of EVIDENCE_STAGES) {
    const attestation = evidence?.[stage];
    if (!verifyEvidence(attestation, { stage, app: config.app, repository, sha, runId,
      configDigest, publicKey: publicKeys?.[stage] })) {
      throw new Error(`Valid signed ${stage} evidence required`);
    }
    artifacts[stage] = attestation.artifact;
  }
  if (artifacts.walk.sha !== sha || (artifacts.walk.runId ?? artifacts.walk.run_id) !== runId) {
    throw new Error('Signed walk evidence context mismatch');
  }
  const body = buildReceipt(config, { ...artifacts, sha, runId });
  body.provenance = { schema: EVIDENCE_SCHEMA, repository, configDigest,
    evidence: EVIDENCE_STAGES.map(stage => ({ stage,
      artifactDigest: evidence[stage].artifactDigest,
      attestationDigest: receiptDigest(evidence[stage]),
      keyId: evidence[stage].signature.keyId })) };
  body.checks = receiptChecks(body, config, { judgeSigningKey });
  body.verdict = foldVerdict(body.checks.map(c => c.status)) === 'passed' ? 'certified' : 'blocked';
  return { ...body, signature: { algorithm: RECEIPT_SIGNATURE_ALGORITHM,
    value: receiptMac(body, key).toString('hex') } };
}
export function verifyReceipt(receipt, { key = process.env.CERT_RECEIPT_SIGNING_KEY, config, repository,
  judgeSigningKey = process.env.CERT_JUDGE_SIGNING_KEY } = {}) {
  if (!nonempty(key) || receipt?.signature?.algorithm !== RECEIPT_SIGNATURE_ALGORITHM ||
    !/^[a-f0-9]{64}$/.test(receipt.signature.value)) return false;
  const expected = receiptMac(unsigned(receipt), key);
  if (!timingSafeEqual(expected, Buffer.from(receipt.signature.value, 'hex'))) return false;
  if (receipt.schema !== RECEIPT_SCHEMA || !['certified', 'blocked'].includes(receipt.verdict)) return false;
  if (receipt.verdict === 'certified') {
    if (!validProvenance(receipt.provenance) ||
        (repository !== undefined && receipt.provenance.repository !== repository)) return false;
    const checks = config ? receiptChecks(receipt, config, { judgeSigningKey }) : receipt.checks;
    if (!Array.isArray(checks) || foldVerdict(checks.map(c => c.status)) !== 'passed') return false;
  }
  return true;
}

export async function publishReceipt(receipt, { repo, token, key = process.env.CERT_RECEIPT_SIGNING_KEY,
  sha, runId, fetchImpl = globalThis.fetch } = {}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? '') || !nonempty(token)) throw new Error('GitHub repo and token required');
  if (receipt?.sha !== sha || receipt?.runId !== runId) throw new Error('Receipt SHA and run ID must match publication context');
  if (!verifyReceipt(receipt, { key, repository: repo })) throw new Error('Valid signed receipt required');
  const base = `https://api.github.com/repos/${repo}/deployments`;
  async function post(url, body) {
    const res = await fetchImpl(url, { method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`GitHub certification publish failed: HTTP ${res.status}`);
    return res.json();
  }
  const deployment = await post(base, { environment: 'certification', ref: receipt.sha,
    auto_merge: false, required_contexts: [], production_environment: false,
    description: `Certification ${receipt.app}: ${receipt.verdict}`.slice(0, 140),
    payload: signDeploymentSummary(receipt, { repository: repo, digest: receiptDigest(receipt), key }) });
  if (!Number.isSafeInteger(deployment.id) || deployment.id <= 0) throw new Error('GitHub deployment id missing');
  const status = await post(`${base}/${deployment.id}/statuses`, {
    state: receipt.verdict === 'certified' ? 'success' : 'failure', auto_inactive: false,
    description: `${receipt.app}: ${receipt.verdict} (${receipt.runId})`.slice(0, 140),
  });
  return { deployment, status };
}
