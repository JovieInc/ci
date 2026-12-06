import { digestOf, signReceipt as signAuthorization } from '../judge/receipt.mjs';
import { RUBRIC_VERSION } from './rubric.mjs';
import { validReceipt } from './store.mjs';
export { readReceipts } from './store.mjs';

export const MIN_HOLDOUTS = 3;
export const MAX_AGE_DAYS = 3;

export function buyerReady({ subject, sha, receipts, cert, config, timYes = false, now = Date.now(),
  signingKey = process.env.CERT_JUDGE_SIGNING_KEY,
  signingKeyId = process.env.CERT_JUDGE_SIGNING_KEY_ID ?? 'default' }) {
  const reasons = [];
  if (!sha) reasons.push('no-sha');
  if (!subject) reasons.push('no-subject');
  const certAge = now - Date.parse(cert?.judgedAt);
  if (cert?.allow !== true || cert.sourceSha !== sha || cert.app !== config.app || !Number.isFinite(certAge) ||
      certAge < 0 || certAge > MAX_AGE_DAYS * 86_400_000) reasons.push('golden-path-cert-blocked-or-missing');
  if (!cert?.walkId || !cert?.digest || cert.controlVersion !== 'company.deterministic-dom-oracle/v1') {
    reasons.push('deterministic-walk-authorization-missing');
  }
  if (typeof signingKey !== 'string' || !signingKey) reasons.push('buyer-authorization-signing-key-missing');
  const current = receipts.filter(row => validReceipt(row) && row.app === config.app && row.rubric === RUBRIC_VERSION && row.configDigest === digestOf(config));
  const fresh = row => { const age = now - Date.parse(row.at); return Number.isFinite(age) && age >= 0 && age <= MAX_AGE_DAYS * 86_400_000; };
  const latest = predicate => current.filter(predicate).sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1);
  const own = latest(row => row.sha === sha && !row.holdout && row.subject === subject &&
    row.walkSubject === subject && row.persona?.control !== true && row.decisionRole === 'advisory');
  if (!own || !fresh(own) || own.walkId !== cert?.walkId) reasons.push('no-fresh-own-deterministic-walk');
  const machineReady = reasons.length === 0;
  if (timYes !== true) reasons.push('tim-approval-required');
  const ready = machineReady && timYes === true;
  const authorization = ready ? signAuthorization({ schema: 'company.buyer-authorization/v1', approved: true,
    source: 'deterministic-walk', app: config.app, sourceSha: sha, walkId: cert.walkId,
    certDigest: cert.digest, controlVersion: cert.controlVersion }, signingKey, signingKeyId) : null;
  return { ready, machineReady,
    next: machineReady ? 'ask-tim' : 'keep-cooking', reasons, receipt: own?.id ?? null,
    authorization, advisory: own ? { verdict: own.verdict, pPay: own.pPay } : null };
}
