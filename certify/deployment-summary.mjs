import { createHmac, timingSafeEqual } from 'node:crypto';

export const DEPLOYMENT_SUMMARY_SCHEMA = 'company.certification-deployment/v1';
const identity = /^[a-z0-9._:-]{1,128}$/i;
const hexDigest = /^[a-f0-9]{64}$/;
const gitSha = /^[a-f0-9]{40,64}$/i;

function sign(body, key) {
  return createHmac('sha256', key).update(`${DEPLOYMENT_SUMMARY_SCHEMA}\0`).update(JSON.stringify(body)).digest();
}

function bodyOf({ schema, repository, digest, app, sha, verdict, runId, finishedAt }) {
  return { schema, repository, digest, app, sha, verdict, runId, finishedAt };
}

function valid(body) {
  return body.schema === DEPLOYMENT_SUMMARY_SCHEMA &&
    typeof body.repository === 'string' && /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(body.repository) && body.repository.length <= 256 &&
    typeof body.digest === 'string' && hexDigest.test(body.digest) &&
    typeof body.app === 'string' && identity.test(body.app) &&
    typeof body.sha === 'string' && gitSha.test(body.sha) && ['certified', 'blocked'].includes(body.verdict) &&
    typeof body.runId === 'string' && identity.test(body.runId) &&
    typeof body.finishedAt === 'string' && body.finishedAt.length <= 40 && Number.isFinite(Date.parse(body.finishedAt));
}

export function signDeploymentSummary(receipt, { repository, digest, key }) {
  const body = bodyOf({ ...receipt, schema: DEPLOYMENT_SUMMARY_SCHEMA, repository, digest });
  if (!valid(body) || typeof key !== 'string' || !key.trim()) throw new Error('Invalid certification deployment summary');
  return { ...body, authentication: sign(body, key).toString('hex') };
}

export function verifyDeploymentSummary(summary, { key, repository }) {
  if (typeof key !== 'string' || !key.trim() || !summary || typeof summary.authentication !== 'string' ||
      !hexDigest.test(summary.authentication) || summary.repository !== repository) return false;
  const body = bodyOf(summary);
  return valid(body) && timingSafeEqual(sign(body, key), Buffer.from(summary.authentication, 'hex'));
}
