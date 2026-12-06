import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appConfig } from './fixtures/app.mjs';
import { crawl, loadRegistry, isFirstParty } from '../../certify/privacy/privacy-inventory.mjs';
import { assertPublicHttpsUrl, assertPublicWebSocketUrl, isPublicAddress } from '../../certify/privacy/public-network.mjs';
import { pageProbe } from '../../certify/privacy/page-probe.mjs';
import { CONTROL_REGISTRY, evaluate } from '../../certify/privacy/privacy-rules.mjs';

function mockBrowser({ navigationError, probeError, status = 200, fatal = false, accept = true,
  subresourceUrl = 'https://cdn.test/event?token=synthetic-secret&bodyFat=20', webSocketUrl } = {}) {
  const blocked = [], blockedSockets = [], connectedSockets = [], contexts = [], requested = [], scripts = [];
  let closed = false;
  const browser = {
    async close() { closed = true; },
    async newContext(opts) {
      contexts.push(opts); let listener, routeHandler, webSocketHandler; let url = 'about:blank';
      const request = async (target, body) => {
        const req = { url: () => target, postData: () => body, resourceType: () => 'fetch' };
        let action;
        await routeHandler({ request: () => req, continue: async () => { action = 'continue'; },
          abort: async reason => { action = 'abort'; blocked.push({ url: target, reason }); } });
        listener(req);
        return action === 'continue';
      };
      const webSocket = async target => {
        let connected = false;
        await webSocketHandler({ url: () => target, connectToServer: () => {
          connected = true; connectedSockets.push(target);
        }, close: async options => { blockedSockets.push({ url: target, ...options }); } });
        return connected;
      };
      const page = {
        on(name, fn) { assert.equal(name, 'request'); listener = fn; },
        url: () => url,
        async goto(target) {
          if (!await request(target, null)) throw new Error('Navigation blocked');
          url = target; requested.push(target);
          if (navigationError) throw new Error('Navigation timeout');
          await request('https://example.test/api?weight=123', '{"email":"canary@example.test"}');
          await request(subresourceUrl, '{"weight":77,"email":"canary@example.test"}');
          await request('https://cdn.test/image', null);
          await request('data:text/plain,ignore', null);
          if (webSocketUrl) await webSocket(webSocketUrl);
          return { status: () => status };
        },
        async waitForLoadState() {}, async waitForTimeout() {},
        async evaluate() {
          if (probeError) throw new Error('DOM unavailable');
          return { input_kinds: [], prechecked: [], links: ['https://example.test/health'], health_claim_hits: [],
            consent_banner: { visible: true, accept: 1, reject: 1 }, gpc_confirmation: true, local_storage_keys: ['test-key'] };
        },
        getByRole() { return { first: () => ({ click: async () => {
          if (!accept) throw new Error('no button');
          await request('https://cdn.test/after', '{"height":180}');
        } }) }; },
      };
      return { async route(pattern, handler) { assert.equal(pattern, '**/*'); routeHandler = handler; },
        async routeWebSocket(pattern, handler) { assert.equal(pattern, '**/*'); webSocketHandler = handler; },
        async newPage() { if (fatal) throw new Error('browser fatal'); return page; },
        async addInitScript(fn, arg) { scripts.push({ fn, arg }); },
        async cookies() { return [{ name: 'session', domain: '.example.test', value: 'synthetic-secret' }, { name: 'vendor', domain: '.cdn.test', value: 'synthetic-secret' }]; },
        async close() {} };
    },
  };
  return { blocked, blockedSockets, connectedSockets, chromium: { launch: async () => browser }, contexts,
    requested, scripts, get closed() { return closed; } };
}
const policyResponse = body => new Response(body, { headers: { 'content-type': 'text/html' } });
const fetchImpl = async () => policyResponse('<p>Privacy policy. Meta</p>');
const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];
const createProxy = async () => ({ server: 'http://127.0.0.1:1', close: async () => {} });
const runCrawl = options => crawl({ lookupImpl, createProxy, ...options });
test('crawler covers config surfaces/scenarios, records request field names, and drops all values', async () => {
  const config = appConfig(); config.privacy.profile = 'health'; config.privacy.healthPolicyUrl = 'https://example.test/health';
  config.privacy.consentRegionCookie = { name: 'test_region', required: 'yes', optional: 'no' };
  config.privacy.crawl.push({ url: 'https://example.test/signup', input: true });
  const mock = mockBrowser();
  const s = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mock.chromium, fetchImpl });
  assert.equal(s.schema, 'company.privacy-inventory/v1'); assert.equal(s.app, config.app);
  assert.equal(s.pages.length, 8); assert.equal(mock.closed, true);
  assert.equal(s.pages[4].declared_inputs[0], 'text');
  assert.deepEqual(s.pages[0].third_party_requests[0].health_field_keys, ['bodyfat', 'weight']);
  assert.equal(s.pages[3].third_party_requests[1].phase, 'after-accept');
  assert.deepEqual(s.pages[3].third_party_requests[1].health_field_keys, ['height']);
  assert.doesNotMatch(JSON.stringify(s), /synthetic-secret|canary@example|"weight":77|bodyFat=20/);
  assert.equal(s.pages[0].cookies.find(c => c.name === 'vendor').third_party, true);
  assert.equal(mock.contexts.filter(c => c.extraHTTPHeaders['Sec-GPC'] === '1').length, 2);
  assert.equal(mock.contexts.every(c => c.serviceWorkers === 'block'), true);
  assert.ok(mock.scripts.some(s => s.arg?.name === 'test_region' && s.arg.value === 'yes'));
  assert.equal(Object.keys(s.policy_versions).length, 2);
  assert.ok(evaluate(s, CONTROL_REGISTRY, config).some(r => r.rule === 'health-no-health-fields-to-third-parties' && r.status === 'fail'));
  for (const script of mock.scripts) {
    const sandbox = { arg: script.arg, document: {}, Navigator: function Navigator() {} };
    const prior = { document: globalThis.document, Navigator: globalThis.Navigator };
    Object.assign(globalThis, { document: sandbox.document, Navigator: sandbox.Navigator });
    try { script.fn(script.arg); } finally { Object.assign(globalThis, prior); }
    if (script.arg) assert.match(sandbox.document.cookie, /^test_region=/);
    else assert.equal(new sandbox.Navigator().globalPrivacyControl, true);
  }
});
for (const fault of [{ navigationError: true }, { probeError: true }, { status: 503 }]) test(`failed crawl remains red: ${JSON.stringify(fault)}`, async () => {
  const config = appConfig(), mock = mockBrowser(fault);
  const s = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mock.chromium, fetchImpl });
  assert.ok(evaluate(s, CONTROL_REGISTRY, config).some(r => r.rule === 'crawl-complete' && r.status === 'fail'));
  assert.equal(mock.closed, true);
});
test('policy fetch errors and rejected Accept remain evidence, not success', async () => {
  for (const policyFetch of [async () => ({ ok: false, status: 502, text: async () => 'failed' }), async () => { throw new Error('network'); }]) {
    const config = appConfig(), mock = mockBrowser({ accept: false });
    const s = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mock.chromium, fetchImpl: policyFetch });
    assert.ok(Object.values(s.policy_versions)[0].error);
    assert.equal(s.pages[3].accepted, false);
  }
});
test('browser is closed on unexpected errors and invalid selectors are rejected', async () => {
  const mock = mockBrowser({ fatal: true });
  await assert.rejects(runCrawl({ config: appConfig(), registry: CONTROL_REGISTRY, chromium: mock.chromium, fetchImpl }), /browser fatal/);
  assert.equal(mock.closed, true);
  for (const patch of [{ config: {} }, { scenarios: [] }, { scenarios: ['unknown'] }, { only: ['absent'] },
    { config: { ...appConfig(), privacy: { ...appConfig().privacy, firstPartyDomains: [] } } }]) {
    await assert.rejects(runCrawl({ config: appConfig(), registry: CONTROL_REGISTRY, chromium: mock.chromium, fetchImpl, ...patch }));
  }
});
test('module imports without Playwright; crawl dynamically resolves it from the app repo only', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'certkit-app-'));
  try {
    const config = appConfig();
    writeFileSync(join(cwd, 'registry.json'), JSON.stringify(CONTROL_REGISTRY));
    assert.deepEqual(loadRegistry(config, cwd), CONTROL_REGISTRY);
    await assert.rejects(runCrawl({ config, cwd, fetchImpl }), /playwright/);
    mkdirSync(join(cwd, 'node_modules/playwright'), { recursive: true });
    writeFileSync(join(cwd, 'node_modules/playwright/package.json'), '{"type":"module","main":"index.mjs"}');
    writeFileSync(join(cwd, 'node_modules/playwright/index.mjs'), 'export const chromium = { launch() { throw new Error("APP-LOCAL-PLAYWRIGHT"); } };');
    await assert.rejects(runCrawl({ config, cwd, fetchImpl }), /APP-LOCAL-PLAYWRIGHT/);
    symlinkSync(join(cwd, 'registry.json'), join(cwd, 'linked.json'));
    assert.deepEqual(loadRegistry({ privacy: { registry: 'linked.json' } }, cwd), CONTROL_REGISTRY);
    assert.throws(() => loadRegistry({ privacy: { registry: '../' } }, cwd), /inside the app repo/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
  assert.equal(isFirstParty('sub.example.test', ['example.test']), true);
  assert.equal(isFirstParty('evilexample.test', ['example.test']), false);
});
test('DOM probe sees typed fields, prechecks, links, health claims and consent choices', () => {
  const el = (tagName, attrs = {}, textContent = '') => ({ tagName, textContent, id: '', disabled: false, checked: attrs.checked,
    href: attrs.href, src: attrs.src, hidden: attrs.hidden,
    getAttribute: key => attrs[key] ?? null, closest: () => null, matches: sel => sel === 'input' && tagName === 'INPUT',
    getBoundingClientRect: () => ({ width: attrs.hidden ? 0 : 100, height: 20 }) });
  const inputs = [el('INPUT', { type: 'email' }), el('INPUT', { type: 'password' }), el('INPUT', { type: 'tel' }),
    el('INPUT', { type: 'search' }), el('TEXTAREA'), el('DIV'), el('INPUT', { type: 'text' }),
    el('INPUT', { type: 'hidden' }), el('INPUT', { type: 'text', hidden: true })];
  const boxes = [el('INPUT', { checked: true, name: 'newsletter' }), el('DIV', { 'aria-checked': 'true', 'aria-label': 'marketing' })];
  const links = [el('A', { href: 'https://example.test/health' }, 'Consumer health policy'),
    el('A', { href: '/choices' }, 'Do Not Sell or Share'), el('BUTTON', {}, 'Accept'), el('BUTTON', {}, 'Reject')];
  const sandbox = { args: { globals: ['tracker', 'absent'], dnsSource: 'do not sell', gpcSource: 'GPC', healthClaims: ['HIPAA[- ]compliant'] },
    document: { body: { innerText: 'Privacy cookies GPC HIPAA compliant' }, querySelectorAll: selector => {
      if (selector === 'a, button') return links;
      if (selector === 'a[href]') return links.filter(e => e.tagName === 'A');
      if (selector === 'iframe') return [el('IFRAME', { src: 'https://js.stripe.com/' })];
      if (selector.startsWith('input[type=checkbox]')) return boxes;
      return inputs;
    } }, window: { tracker: true }, localStorage: { one: 'secret' }, sessionStorage: { two: 'secret' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) };
  const prior = Object.fromEntries(Object.keys(sandbox).map(k => [k, globalThis[k]]));
  Object.assign(globalThis, sandbox);
  let probe;
  try { probe = pageProbe(sandbox.args); } finally { Object.assign(globalThis, prior); }
  assert.deepEqual(probe.input_kinds, ['email', 'freeform', 'password', 'payment', 'search', 'tel', 'text']);
  assert.deepEqual(probe.prechecked, ['newsletter', 'marketing']);
  assert.equal(probe.consent_banner.accept, 1); assert.equal(probe.consent_banner.reject, 1);
  assert.equal(probe.gpc_confirmation, true); assert.ok(probe.health_claim_hits.length);
  assert.deepEqual(probe.globals, ['tracker']); assert.deepEqual(probe.local_storage_keys, ['one']);
  assert.doesNotMatch(JSON.stringify(probe), /secret/);
});
test('empty policy bodies are never usable evidence', async () => {
  const mock = mockBrowser(), config = appConfig();
  const s = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mock.chromium,
    fetchImpl: async () => policyResponse('<html><body> </body></html>') });
  assert.match(Object.values(s.policy_versions)[0].error, /Empty policy/);
});

test('outbound URL validation accepts public HTTPS and rejects local or special destinations', async () => {
  assert.equal(isPublicAddress('93.184.216.34'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  const privateIPv4 = [[10, 0, 0, 1], [172, 16, 0, 1], [192, 168, 0, 1]].map(bytes => bytes.join('.'));
  for (const address of ['0.0.0.0', '100.64.0.1', '127.0.0.1', '169.254.169.254',
    ...privateIPv4, '198.51.100.1', '224.0.0.1', '::1', '2001:db8::1', 'fe80::1', 'fc00::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal((await assertPublicHttpsUrl('https://public.example/path', lookupImpl)).hostname, 'public.example');
  assert.equal((await assertPublicWebSocketUrl('wss://public.example/events', lookupImpl)).protocol, 'wss:');
  for (const url of ['http://public.example/', 'https://user:pass@public.example/', 'https://localhost/',
    'https://127.0.0.1/', 'https://2130706433/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/']) {
    await assert.rejects(assertPublicHttpsUrl(url, lookupImpl), /HTTPS|credentials|public/);
  }
  await assert.rejects(assertPublicHttpsUrl('https://rebind.example/', async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ]), /non-public/);
});

test('browser interception blocks non-public destinations before continuation', async () => {
  const config = appConfig();
  const mock = mockBrowser({ subresourceUrl: 'https://127.0.0.1/admin' });
  const snapshot = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mock.chromium, fetchImpl,
    scenarios: ['us-default'] });
  assert.deepEqual(mock.blocked, [{ url: 'https://127.0.0.1/admin', reason: 'blockedbyclient' }]);
  assert.match(snapshot.pages[0].error, /non-public/);

  const initialConfig = appConfig();
  initialConfig.privacy.crawl[0].url = 'https://169.254.169.254/latest';
  const initialMock = mockBrowser();
  const initial = await runCrawl({ config: initialConfig, registry: CONTROL_REGISTRY,
    chromium: initialMock.chromium, fetchImpl, scenarios: ['us-default'] });
  assert.deepEqual(initialMock.requested, []);
  assert.match(initial.pages[0].error, /non-public/);

  const socketMock = mockBrowser({ webSocketUrl: 'wss://127.0.0.1/events' });
  const socketSnapshot = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: socketMock.chromium,
    fetchImpl, scenarios: ['us-default'] });
  assert.deepEqual(socketMock.blockedSockets, [{ url: 'wss://127.0.0.1/events', code: 1008,
    reason: 'Blocked outbound destination' }]);
  assert.match(socketSnapshot.pages[0].error, /non-public/);

  const publicSocketMock = mockBrowser({ webSocketUrl: 'wss://socket.example.test/events' });
  await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: publicSocketMock.chromium,
    fetchImpl, scenarios: ['us-default'] });
  assert.deepEqual(publicSocketMock.connectedSockets, ['wss://socket.example.test/events']);
});

test('policy redirects revalidate each destination while public redirects still work', async () => {
  const config = appConfig(), mock = mockBrowser(), blockedCalls = [];
  const blocked = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mock.chromium,
    scenarios: ['us-default'], fetchImpl: async (url, init) => {
      blockedCalls.push({ url, redirect: init.redirect });
      return { ok: false, status: 302, headers: { get: () => 'https://169.254.169.254/latest' } };
    } });
  assert.deepEqual(blockedCalls, [{ url: 'https://example.test/privacy', redirect: 'manual' }]);
  assert.match(Object.values(blocked.policy_versions)[0].error, /non-public/);

  const allowedCalls = [];
  const allowed = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mockBrowser().chromium,
    scenarios: ['us-default'], fetchImpl: async (url, init) => {
      allowedCalls.push({ url, redirect: init.redirect });
      if (allowedCalls.length === 1) {
        return { ok: false, status: 302, headers: { get: () => 'https://policy.example.test/current' } };
      }
      return policyResponse('<p>Current privacy policy</p>');
    } });
  assert.deepEqual(allowedCalls, [
    { url: 'https://example.test/privacy', redirect: 'manual' },
    { url: 'https://policy.example.test/current', redirect: 'manual' },
  ]);
  assert.equal(Object.values(allowed.policy_versions)[0].status, 200);
});

test('policy analysis requires a supported, bounded response stream', async () => {
  const config = appConfig();
  for (const [response, expected] of [
    [new Response('policy', { headers: { 'content-type': 'application/octet-stream' } }), /content type/],
    [policyResponse(new Uint8Array(1_048_577)), /wire byte budget/],
  ]) {
    const snapshot = await runCrawl({ config, registry: CONTROL_REGISTRY, chromium: mockBrowser().chromium,
      scenarios: ['us-default'], fetchImpl: async () => response });
    assert.match(Object.values(snapshot.policy_versions)[0].error, expected);
  }
});
