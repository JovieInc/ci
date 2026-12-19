#!/usr/bin/env node
// Secrets and credentials (canon/SECRETS.md). decide(facts) routes a credential
// a consumer seems to need; redGaps(red) checks a free-text ask to Tim.
//
//   check <facts.json>   print the route for one credential need
//
// Values never pass through this script: it routes on facts, never on secrets.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { secretAskGaps } from '../lib/tim-ask.mjs';

export const ROUTES = ['withhold', 'oidc', 'agent-pipe', 'tim-one-step'];

/**
 * facts: { untrustedConsumer, gateInTrustedContext, oidcAvailable,
 *          agentHeldSource, mintableWithAgentCredential, mintNeedsTimSignIn }
 *   withhold      code we did not write (Dependabot, fork, install scripts,
 *                 merge-group candidates) gets no credential; the binding
 *                 check runs in a trusted context
 *   oidc          the provider federates with the workload: no stored token
 *   agent-pipe    an agent sets the stored secret CLI to CLI, value never shown
 *   tim-one-step  only Tim's own sign-in at the provider can mint it: ask for
 *                 exactly that step
 */
export function decide(facts) {
  if (facts.untrustedConsumer) return 'withhold';
  if (facts.oidcAvailable) return 'oidc';
  if (facts.mintNeedsTimSignIn && !facts.agentHeldSource && !facts.mintableWithAgentCredential) return 'tim-one-step';
  return 'agent-pipe';
}

/** Doctrine-loop red check: a free-text ask to Tim. */
export const redGaps = (red) => secretAskGaps(red.text);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd !== 'check' || !file) {
    console.error('usage: secret-ask.mjs check <facts.json>');
    process.exit(2);
  }
  const facts = JSON.parse(readFileSync(file, 'utf8'));
  process.stdout.write(JSON.stringify({ route: decide(facts) }) + '\n');
}
