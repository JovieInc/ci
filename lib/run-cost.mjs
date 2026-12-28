import { readFileSync } from 'node:fs';

const prices = JSON.parse(readFileSync(new URL('../canon/api-prices.json', import.meta.url), 'utf8'));

function amount(value) {
  if (!Number.isFinite(value) || value < 0) throw new Error('Expected a finite nonnegative amount');
  return value;
}

export function runCost(inferenceUsd, externalHits) {
  if (inferenceUsd !== null) amount(inferenceUsd);
  if (!Array.isArray(externalHits)) throw new Error('externalHits must be an array');
  const items = externalHits.map(({ provider, unit, count, mocked = false }) => {
    if (typeof mocked !== 'boolean' || ![provider, unit].every((v) => typeof v === 'string' && v.trim())) {
      throw new Error('Invalid external hit');
    }
    amount(count);
    const price = prices.find((p) => p.provider === provider && p.unit === unit);
    const usd = mocked || !count ? 0 : price?.unitUsd == null ? null : amount(count * amount(price.unitUsd));
    return { provider, unit, count, mocked, usd };
  });
  const knownUsd = items.reduce((sum, item) => amount(sum + (item.usd ?? 0)), inferenceUsd ?? 0);
  const unknown = items.filter((item) => item.usd === null).map((item) => `${item.provider}:${item.unit}`);
  if (inferenceUsd === null) unknown.push('inference');
  return { inferenceUsd, items, unknown, knownUsd, totalUsd: unknown.length ? null : knownUsd };
}

export function withinGoalBudget(today, proposed) {
  const costs = [...today, proposed];
  return (
    costs.every((cost) => cost.totalUsd != null) && costs.reduce((sum, cost) => sum + amount(cost.totalUsd), 0) <= 1
  );
}

export function monthlyDrift(records, billedByProvider) {
  const predicted = new Map();
  for (const { items } of records) {
    for (const { provider, usd, mocked } of items) {
      if (mocked) continue;
      const prior = predicted.get(provider);
      predicted.set(provider, prior === null || usd === null ? null : amount((prior ?? 0) + amount(usd)));
    }
  }
  return [...new Set([...predicted.keys(), ...Object.keys(billedByProvider)])].map((provider) => {
    const estimate = predicted.has(provider) ? predicted.get(provider) : 0;
    const billed = Object.hasOwn(billedByProvider, provider) ? billedByProvider[provider] : null;
    const needsFix =
      estimate == null || billed == null
        ? null
        : Math.abs(estimate - amount(billed)) > billed * 0.2 + Number.EPSILON * Math.max(estimate, billed);
    return { provider, estimate, billed, needsFix };
  });
}
