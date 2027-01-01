#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function pinBumpTargets(repos, { eventName, requestedConsumer } = {}) {
  if (!Array.isArray(repos) || repos.some((r) => typeof r !== 'string' || !r)) {
    throw new Error('consumers.repos must be a non-empty string list');
  }
  const requested = typeof requestedConsumer === 'string' ? requestedConsumer.trim() : '';
  if (eventName === 'repository_dispatch' && requested) {
    if (!repos.includes(requested)) throw new Error(`unknown consumer: ${requested}`);
    return [requested];
  }
  return [...repos];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { repos } = JSON.parse(readFileSync(new URL('../canon/consumers.json', import.meta.url), 'utf8'));
  process.stdout.write(`${pinBumpTargets(repos, {
    eventName: process.env.GITHUB_EVENT_NAME,
    requestedConsumer: process.env.REQUESTED_CONSUMER,
  }).join(' ')}\n`);
}
