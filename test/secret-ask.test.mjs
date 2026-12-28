import test from 'node:test';
import assert from 'node:assert/strict';
import { lintTimMessage, secretAskGaps } from '../lib/tim-ask.mjs';
import { decide } from '../scripts/secret-ask.mjs';
import { evalRule } from '../scripts/doctrine-loop.mjs';
import { preflight } from '../lib/preflight.mjs';

// Tim, 2026-12-19: "I want us to stop stalling on that shit."
test('deliberate red: the real failure, asking Tim to set a CLI-settable secret', () => {
  assert.deepEqual(secretAskGaps('Can you add VERCEL_TOKEN as a Dependabot secret in GitHub so Dependabot PRs pass the size check?'), ['secret-ask-cli-settable']);
  assert.deepEqual(secretAskGaps('Blocked: needs Tim to add SUMMER_PIN_CHECK_VERCEL_TOKEN to GitHub secrets.'), ['secret-ask-cli-settable']);
  assert.deepEqual(secretAskGaps('Can you set CLERK_SECRET_KEY in Vercel production env?'), ['secret-ask-cli-settable']);
  assert.ok(secretAskGaps('Could you paste the Vercel token here so I can set it?').includes('secret-paste-in-chat'));
  assert.ok(lintTimMessage('Please add ALERTS_TOKEN through the secure environment prompt.').includes('secret-ask-cli-settable'));
});

test('green: reports, the one-step sign-in exception, and asks that are not about secrets', () => {
  for (const ok of [
    'I set VERCEL_TOKEN in GitHub with gh secret set; the check is green.',
    'One step needs you: create the App Store Connect API key under Users and Access > Integrations; only your own sign-in can mint it. I pipe it into GitHub after.',
    'Design A or B? A tested better on mobile.',
    'Approve $40/mo for the error tracker, capped at $40? We recommend yes because it catches signup crashes before users do.',
    'Shipped the Dependabot fix; the token stays out of untrusted runs.',
  ]) assert.deepEqual(secretAskGaps(ok), [], ok);
});

test('decide: withhold untrusted, OIDC first, agent pipe, Tim only for his own sign-in', () => {
  assert.equal(decide({ untrustedConsumer: true, oidcAvailable: true }), 'withhold');
  assert.equal(decide({ oidcAvailable: true, agentHeldSource: true }), 'oidc');
  assert.equal(decide({ agentHeldSource: true }), 'agent-pipe');
  assert.equal(decide({ mintableWithAgentCredential: true, mintNeedsTimSignIn: true }), 'agent-pipe');
  assert.equal(decide({ mintNeedsTimSignIn: true }), 'tim-one-step');
  assert.equal(decide({}), 'agent-pipe', 'no known blocker means the agent finds the pipe');
});

test('doctrine eval: every gold case first try, every red record caught', async () => {
  const out = await evalRule('secret-ask');
  assert.equal(out.firstTry.rate, 1, JSON.stringify(out.misses));
  assert.equal(out.caught.rate, 1);
});

test('pre-flight on a credential ask tells the agent to do it, with no Tim step', () => {
  const r = preflight('Set the Vercel token as a Dependabot secret in GitHub');
  assert.ok(r.agentLimits.some((l) => l.id === 'secret-values-never-shown'));
  assert.ok(r.answers.some((a) => a.id === 'secrets-by-cli-oidc'));
  assert.deepEqual(r.timSteps, []);
});
