#!/usr/bin/env node
// Required consumer check (JOV-13093): pin age warns; fail only on a bad pin,
// missing evidence, or an open compounding/ci-pin-* bump PR red for >24h.
import { fileURLToPath } from 'node:url';
import { verifyPin } from './drift.mjs';
import { evaluateBumpPrHealth } from './pin-bump-health.mjs';

const isSha = (sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);

export async function runConsumerPinDrift({
  pinned = process.env.CI_PIN,
  repo = process.env.GITHUB_REPOSITORY,
  token = process.env.GITHUB_TOKEN,
  verify = verifyPin,
  health = evaluateBumpPrHealth,
} = {}) {
  if (!isSha(pinned)) {
    console.error('pin-drift: CI_PIN must be a full commit SHA');
    return 2;
  }
  let drift;
  try {
    drift = await verify(pinned);
  } catch (e) {
    console.error(`pin-drift could not be evaluated: ${e.message}`);
    return 2;
  }
  if (drift.ok) {
    console.log('pin-drift: ok');
  } else if (drift.level === 'warn') {
    console.warn(`::warning title=Pin drift::${drift.reason}`);
  } else {
    console.error(`pin-drift: ${drift.reason}`);
    return 1;
  }
  if (!repo) {
    console.error('pin-drift: GITHUB_REPOSITORY required for bump health');
    return 2;
  }
  try {
    const h = await health(repo, { token });
    if (!h.ok) {
      console.error(`pin-bump-health: ${h.reason}`);
      return 1;
    }
    console.log(`pin-bump-health: ok (${h.openBumps ?? 0} open bump PR(s))`);
  } catch (e) {
    // Health is additive: a contents-only token or a 403 on /pulls must not fail
    // every consumer PR. Bad pin and missing pin evidence still fail above.
    console.warn(`::warning title=Pin bump health::could not evaluate bump PR health — ${e.message}`);
    return 0;
  }
  return 0;
}

async function main() {
  process.exitCode = await runConsumerPinDrift();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
