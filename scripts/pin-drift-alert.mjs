#!/usr/bin/env node
// Alert when a consumer pin is >24h behind with no open bump PR (JOV-13093).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parsePin } from './consumer-selftest.mjs';
import { verifyPin } from '../guards/drift.mjs';
import { evaluateBumpPrHealth, requestPinBumpDispatch } from '../guards/pin-bump-health.mjs';

export function consumerPinFromWorkflow(text) {
  try {
    return parsePin(text);
  } catch {
    return null;
  }
}

export async function alertStaleConsumerPins({
  consumers,
  token,
  now = Date.now(),
  warnAgeH = 24,
  fetchWorkflow,
  verify = verifyPin,
  health = evaluateBumpPrHealth,
  dispatch = requestPinBumpDispatch,
} = {}) {
  let alerted = 0;
  for (const repo of consumers) {
    const ownerRepo = `JovieInc/${repo}`;
    let text;
    try {
      text = await fetchWorkflow(ownerRepo);
    } catch {
      continue;
    }
    if (typeof text !== 'string') continue;
    const pin = consumerPinFromWorkflow(text);
    if (!pin) continue;
    let drift;
    try {
      drift = await verify(pin);
    } catch (e) {
      console.warn(`::warning title=Pin drift alert::${ownerRepo}: could not evaluate pin — ${e.message}`);
      continue;
    }
    if (drift.ok) continue;
    const bumpHealth = await health(ownerRepo, { token, now });
    if ((bumpHealth.openBumps ?? 0) > 0) continue;
    if ((drift.ageH ?? 0) <= warnAgeH) continue;
    console.warn(`::warning title=Stale CI pin::${ownerRepo} pin ${pin.slice(0, 8)} ${drift.reason}; no open bump PR`);
    const d = await dispatch({ consumerRepo: ownerRepo, pinned: pin, token });
    if (d.dispatched) {
      alerted++;
      console.log(`dispatched ci-pin-bump for ${ownerRepo}`);
    } else {
      console.warn(`::warning::dispatch failed for ${ownerRepo}: ${d.reason}`);
    }
  }
  return alerted;
}

async function main() {
  const token = process.env.GH_TOKEN;
  if (!token) {
    console.log('jovie-bot not configured; skipping alerts');
    return;
  }
  const consumers = JSON.parse(readFileSync(new URL('../canon/consumers.json', import.meta.url), 'utf8')).repos;
  const alerted = await alertStaleConsumerPins({
    consumers,
    token,
    fetchWorkflow: async (ownerRepo) => {
      const wf = await fetch(`https://api.github.com/repos/${ownerRepo}/contents/.github/workflows/company-guards.yml`, {
        headers: { accept: 'application/vnd.github.raw+json', authorization: `Bearer ${token}` },
      });
      if (!wf.ok) throw new Error(String(wf.status));
      return wf.text();
    },
    verify: (pin) => verifyPin(pin, async (path) => {
      const r = await fetch(`https://api.github.com/repos/JovieInc/ci/${path}`, {
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
      });
      if (!r.ok) throw new Error(path);
      return r.json();
    }),
  });
  console.log(`pin-drift-alert: ${alerted} dispatch(es)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
