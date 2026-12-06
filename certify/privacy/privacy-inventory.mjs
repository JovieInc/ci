// Config-driven privacy crawl. Playwright is loaded only inside crawl from the app checkout.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pageProbe } from './page-probe.mjs';
import { healthFieldKeys, analyzeHealthClaims, HEALTH_CLAIMS } from './health-rules.mjs';
import { analyzePolicy } from './privacy-rules.mjs';
import { assertPublicHttpsUrl, assertPublicWebSocketUrl, fetchPublicPolicy, startPublicProxy } from './public-network.mjs';

export const SCENARIOS = ['us-default', 'us-gpc', 'eu', 'eu-accept'];
export const SNAPSHOT_SCHEMA = 'company.privacy-inventory/v1';

const TRACKER_GLOBALS = [
  'fbq',
  'gtag',
  'dataLayer',
  'ttq',
  'snaptr',
  'twq',
  'pintrk',
  'lintrk',
  'Intercom',
  '$crisp',
  'posthog',
  'hj',
  'clarity',
  'mixpanel',
  'analytics',
  'FS',
  'LogRocket',
  'Sentry',
  '__SENTRY__',
  'statsig',
  'zE',
  'drift',
];
const DNS_LINK =
  /do not sell|your privacy choices|opt[- ]out of (the )?(sale|sharing)/i;
const GPC_CONFIRM = /global privacy control|\bGPC\b/i;

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}


export function isFirstParty(host, firstParty) {
  return firstParty.some(d => host === d || host.endsWith(`.${d}`));
}

async function newContext(browser, scenario, privacy) {
  const gpc = scenario === 'us-gpc';
  const context = await browser.newContext({
    locale: 'en-US',
    timezoneId: scenario.startsWith('eu')
      ? 'Europe/Berlin'
      : 'America/Los_Angeles',
    extraHTTPHeaders: gpc ? { 'Sec-GPC': '1' } : {},
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 CompanyPrivacyInventory/1',
    serviceWorkers: 'block',
  });
  if (gpc) {
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
        get: () => true,
      });
    });
  }
  const cookie = privacy.consentRegionCookie;
  if (cookie) {
    await context.addInitScript(({ name, value }) => {
      document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; path=/`;
    }, { name: cookie.name, value: scenario.startsWith('eu') ? cookie.required : cookie.optional });
  }
  return context;
}

async function crawlOne(browser, surface, scenario, firstParty, privacy, lookupImpl) {
  const context = await newContext(browser, scenario, privacy);
  let blockedRequestError = null;
  await context.route('**/*', async route => {
    try {
      const requestUrl = new URL(route.request().url());
      if (['about:', 'blob:', 'data:'].includes(requestUrl.protocol)) {
        await route.continue();
        return;
      }
      await assertPublicHttpsUrl(requestUrl, lookupImpl);
    } catch (e) {
      blockedRequestError ??= e;
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });
  await context.routeWebSocket('**/*', async route => {
    try {
      await assertPublicWebSocketUrl(route.url(), lookupImpl);
    } catch (e) {
      blockedRequestError ??= e;
      await route.close({ code: 1008, reason: 'Blocked outbound destination' });
      return;
    }
    route.connectToServer();
  });
  const page = await context.newPage();
  const requests = [];
  let requestCaptureError = false;
  page.on('request', req => {
    try {
      const u = new URL(req.url());
      if (!/^https?:$/.test(u.protocol)) return;
      requests.push({
        host: u.hostname,
        type: req.resourceType(),
        phase: 'load',
        health_field_keys: healthFieldKeys({ url: req.url(), body: req.postData() }),
      });
    } catch { requestCaptureError = true; }
  });
  let status = null;
  let error = null;
  try {
    await assertPublicHttpsUrl(surface.url, lookupImpl);
    const res = await page.goto(surface.url, {
      waitUntil: 'load',
      timeout: 45_000,
    });
    status = res?.status() ?? null;
    await page
      .waitForLoadState('networkidle', { timeout: 15_000 })
      .catch(() => {});
    await page.waitForTimeout(2500);
    if (blockedRequestError) throw blockedRequestError;
  } catch (e) {
    error = String(e.message || e).slice(0, 200);
  }
  const probeArgs = {
    globals: TRACKER_GLOBALS,
    dnsSource: DNS_LINK.source,
    gpcSource: GPC_CONFIRM.source,
    healthClaims: HEALTH_CLAIMS,
  };
  let probe = error
    ? null
    : await page
        .evaluate(pageProbe, probeArgs)
        .catch(e => ({ probe_error: String(e).slice(0, 200) }));
  let accepted = null;
  if (scenario === 'eu-accept' && probe?.consent_banner?.visible) {
    const before = requests.length;
    const btn = page
      .getByRole('button', { name: /^(accept|allow|agree)/i })
      .first();
    accepted = await btn.click({ timeout: 5000 }).then(
      () => true,
      () => false
    );
    await page
      .waitForLoadState('networkidle', { timeout: 10_000 })
      .catch(() => {});
    await page.waitForTimeout(2500);
    for (const r of requests.slice(before)) r.phase = 'after-accept';
    probe = await page.evaluate(pageProbe, probeArgs).catch(() => ({ ...probe, probe_error: 'Post-consent DOM probe failed' }));
  }
  if (blockedRequestError) {
    error = String(blockedRequestError.message || blockedRequestError).slice(0, 200);
    probe = null;
  }
  const cookies = (await context.cookies()).map(c => ({
    name: c.name,
    domain: c.domain.replace(/^\./, ''),
    third_party: !isFirstParty(c.domain.replace(/^\./, ''), firstParty),
  }));
  const finalUrl = page.url();
  await context.close();
  const thirdParty = new Map();
  for (const r of requests) {
    if (isFirstParty(r.host, firstParty)) continue;
    const key = `${r.host}|${r.phase}`;
    const cur = thirdParty.get(key) ?? {
      host: r.host,
      phase: r.phase,
      count: 0,
      types: new Set(),
      health_field_keys: new Set(),
    };
    cur.count += 1;
    cur.types.add(r.type);
    r.health_field_keys.forEach(k => cur.health_field_keys.add(k));
    thirdParty.set(key, cur);
  }
  return {
    surface: surface.id,
    product: surface.product,
    url: surface.url,
    scenario,
    status,
    error,
    request_capture_error: requestCaptureError,
    final_url: new URL(finalUrl).origin + new URL(finalUrl).pathname,
    declared_inputs: surface.inputs ?? [],
    young_audience: Boolean(surface.young_audience),
    accepted,
    ...(probe ?? {}),
    cookies: cookies.sort((a, b) => a.name.localeCompare(b.name)),
    third_party_requests: [...thirdParty.values()]
      .map(v => ({ ...v, types: [...v.types].sort(), health_field_keys: [...v.health_field_keys].sort() }))
      .sort((a, b) => a.host.localeCompare(b.host)),
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;
const MAX_POLICY_WIRE_BYTES = 1_048_576;
const MAX_POLICY_TEXT_BYTES = 2_097_152;
const POLICY_MEDIA_TYPES = new Set(['text/html', 'application/xhtml+xml', 'text/plain']);

async function readPolicyText(response) {
  const type = response.headers?.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (!POLICY_MEDIA_TYPES.has(type)) throw new Error('Unsupported policy content type');
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_POLICY_WIRE_BYTES)) {
    throw new Error('Policy response exceeds its wire byte budget or has an invalid length');
  }
  if (!response.body) throw new Error('Policy response body is missing');
  let wireBytes = 0;
  let stream = response.body.pipeThrough(new TransformStream({ transform(chunk, controller) {
    wireBytes += chunk.byteLength;
    if (wireBytes > MAX_POLICY_WIRE_BYTES) throw new Error('Policy response exceeds its wire byte budget');
    controller.enqueue(chunk);
  } }));
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') {
    if (!['gzip', 'deflate', 'br'].includes(encoding)) throw new Error('Unsupported policy content encoding');
    stream = stream.pipeThrough(new DecompressionStream(encoding === 'br' ? 'brotli' : encoding));
  }
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let bytes = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), bytes };
      bytes += value.byteLength;
      if (bytes > MAX_POLICY_TEXT_BYTES) throw new Error('Policy response exceeds its decoded byte budget');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

async function fetchPolicy(url, fetchImpl, lookupImpl) {
  let target = new URL(url);
  const controller = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), controller.signal]);
  try {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const res = fetchImpl === fetchPublicPolicy
        ? await fetchPublicPolicy(target, { signal, lookupImpl })
        : await fetchImpl((await assertPublicHttpsUrl(target, lookupImpl)).href, { redirect: 'manual', signal });
      if (!REDIRECT_STATUSES.has(res.status)) {
        if (!res.ok) return { res };
        const { text, bytes } = await readPolicyText(res);
        if (!text.replace(/<[^<>]*>/g, '').trim()) throw new Error('Empty policy content');
        return { res, text, bytes };
      }
      await res.body?.cancel();
      if (redirects === MAX_REDIRECTS) throw new Error('Too many policy redirects');
      const location = res.headers?.get?.('location');
      if (!location) throw new Error('Policy redirect missing Location');
      target = new URL(location, target);
    }
  } finally {
    controller.abort();
  }
}

async function fetchPolicyVersions(registry, policies, fetchImpl, lookupImpl) {
  const out = {};
  for (const [id, url] of Object.entries(policies)) {
    try {
      const { res, text, bytes } = await fetchPolicy(url, fetchImpl, lookupImpl);
      out[id] = res.ok
        ? {
            url,
            status: res.status,
            sha256: sha256(text),
            bytes,
            analysis: analyzePolicy(text, registry),
            health_claim_hits: analyzeHealthClaims(text),
          }
        : { url, status: res.status, error: `HTTP ${res.status}` };
    } catch (e) {
      out[id] = { url, error: String(e.message || e).slice(0, 160) };
    }
  }
  return out;
}

export async function crawl({
  config,
  cwd = process.cwd(),
  registry,
  fetchImpl = fetchPublicPolicy,
  only,
  scenarios = SCENARIOS,
  chromium,
  lookupImpl,
  createProxy = startPublicProxy,
}) {
  const privacy = config?.privacy;
  if (!config?.app || !privacy?.crawl?.length || !privacy.policyUrl) throw new Error('App privacy config required');
  if (!Array.isArray(privacy.firstPartyDomains) || !privacy.firstPartyDomains.length) throw new Error('privacy.firstPartyDomains required');
  if (!scenarios.length || scenarios.some(s => !SCENARIOS.includes(s))) throw new Error('Invalid scenarios');
  registry ??= loadRegistry(config, cwd);
  const surfaces = privacy.crawl.map((s, i) => ({ ...s, id: s.id ?? `page-${i}`, product: config.app,
    inputs: s.inputs ?? (s.input ? ['text'] : []) })).filter(s => !only || only.includes(s.id));
  if (!surfaces.length) throw new Error('No configured crawl surfaces selected');
  const policies = { [`${config.app}-privacy`]: privacy.policyUrl, ...(privacy.policies ?? {}) };
  if (privacy.healthPolicyUrl) policies[`${config.app}-health`] = privacy.healthPolicyUrl;
  if (!chromium) {
    const require = createRequire(join(cwd, 'package.json'));
    const pw = await import(pathToFileURL(require.resolve('playwright')).href);
    chromium = pw.chromium ?? pw.default?.chromium;
  }
  const startedAt = new Date().toISOString();
  const proxy = await createProxy(lookupImpl);
  let browser;
  const pages = [];
  try {
    browser = await chromium.launch({
      headless: true,
      proxy: { server: proxy.server, bypass: '<-loopback>' },
      args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    });
    for (const surface of surfaces) {
      for (const scenario of scenarios) {
        pages.push(
          await crawlOne(
            browser,
            surface,
            scenario,
            privacy.firstPartyDomains,
            privacy,
            lookupImpl
          )
        );
      }
    }
  } finally {
    try { await browser?.close(); }
    finally { await proxy.close(); }
  }
  return {
    schema: SNAPSHOT_SCHEMA,
    app: config.app,
    run_id: randomUUID(),
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    registry_sha256: sha256(JSON.stringify(registry)),
    policy_versions: await fetchPolicyVersions(registry, policies, fetchImpl, lookupImpl),
    pages,
  };
}


export function loadRegistry(config, cwd = process.cwd()) {
  const root = realpathSync(cwd);
  const path = realpathSync(join(root, config.privacy.registry));
  const rel = relative(root, path);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Registry must be inside the app repo');
  return JSON.parse(readFileSync(path, 'utf8'));
}
