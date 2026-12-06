import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { validateConfig } from '../certify/config.mjs';
import { receiptDigest } from '../certify/receipt.mjs';
import { signDeploymentSummary } from '../certify/deployment-summary.mjs';
import { check } from '../guards/plugins/public-app-certification.mjs';
import { classify, receiptVerdict } from '../scripts/public-app-scan.mjs';
import { plan, writePlanned } from '../templates/public-app/bootstrap.mjs';
import { appConfig, receiptInput, signFixtureReceipt } from './certify/fixtures/app.mjs';

const registry = JSON.parse(readFileSync(new URL('../canon/public-apps.json', import.meta.url)));
const resources = JSON.parse(readFileSync(new URL('../canon/resources.json', import.meta.url)));
const consumers = JSON.parse(readFileSync(new URL('../canon/consumers.json', import.meta.url)));
const SHA = 'a'.repeat(40);

test('a deployment summary is checked without downloading private receipt evidence', () => {
  const now = Date.parse('2026-11-02T00:00:00Z');
  const app = { id: 'demo-app', repo: 'example/app', stage: 'public' };
  const key = 'synthetic-certification-test-key';
  const payload = signDeploymentSummary({ app: app.id, sha: SHA, runId: 'run-52',
    verdict: 'certified', finishedAt: '2026-11-01T00:00:00Z' }, { repository: app.repo, digest: 'b'.repeat(64), key });
  const latest = { payload, repository: app.repo, sha: SHA, ref: SHA, state: 'success', createdAt: '2026-11-01T01:00:00Z' };
  assert.equal(receiptVerdict({ app, latest, key, now, maxAgeDays: 7 }).ok, true);
  assert.equal(receiptVerdict({ app, latest, key: 'wrong-key', now, maxAgeDays: 7 }).ok, false);
  assert.equal(receiptVerdict({ app, latest: { ...latest, sha: 'c'.repeat(40) }, key, now, maxAgeDays: 7 }).ok, false);
  assert.equal(receiptVerdict({ app, latest: { ...latest, repository: 'example/other' }, key, now, maxAgeDays: 7 }).ok, false);
  const legacy = { ...latest, payload: { ...payload, schema: 'company.certification-deployment/v1' } };
  assert.equal(receiptVerdict({ app, latest: legacy, key, now, maxAgeDays: 7 }).ok, false);
});
const NOW = Date.parse('2026-11-01T00:00:00Z');
const RECEIPT_KEY = 'synthetic-public-app-receipt-key';

function certifiedLatest({ startedAt = '2026-10-31T10:00:00Z', finishedAt = '2026-10-31T10:01:00Z',
  createdAt = '2026-10-31T10:02:00Z' } = {}) {
  const config = appConfig();
  const input = receiptInput(config);
  Object.assign(input.walk, { startedAt, finishedAt });
  const receipt = signFixtureReceipt(config, input, RECEIPT_KEY);
  return { state: 'success', createdAt, repository: 'example/app', ref: receipt.sha, sha: receipt.sha,
    payload: { schema: receipt.schema, digest: receiptDigest(receipt), app: receipt.app,
      verdict: receipt.verdict, runId: receipt.runId, receipt } };
}

function filled(app = 'logyourbody') {
  return {
    schema: 'company.public-app-cert/v1', app, stage: 'prelaunch', dataClass: 'health',
    goldenPath: {
      stages: ['entry', 'signup', 'onboarding', 'first-value', 'paid-conversion'].map((k) => ({ id: k, kind: k,
        oracle: `canary sees ${k} for itself`, oraclePattern: `canary sees ${k} for itself` })),
      flows: { web: 'certification/flows/web.mjs' },
      accounts: { policy: 'canary-only', source: 'doppler:lyb/prd' },
    },
    paidOutcome: { plan: 'Premium', price: 9.99, currency: 'USD', interval: 'month', priceSource: 'p.storekit', freeAlternative: 'Apple Health' },
    buyer: { personas: 'certification/personas.json', calibration: 'certification/calibration.json' },
    privacy: { profile: 'health', registry: 'certification/tracker-registry.json', crawl: [{ url: 'https://x' }], policyUrl: 'https://x/privacy', healthPolicyUrl: 'https://x/health' },
    customerVoice: { channels: [{ id: 'mail', kind: 'email', route: 'apps/web/inbound' }], approval: 'tim' },
    waste: { appId: 'logyourbody' }, capacity: { appId: 'logyourbody' },
  };
}

function scaffold(repo = 'JovieInc/LogYourBody') {
  const dir = mkdtempSync(join(tmpdir(), 'pubapp-'));
  const writes = plan({ registry, repo, target: dir, sha: SHA });
  writePlanned({ target: dir, writes });
  return dir;
}

function syntheticApp(overrides = {}) {
  return { id: 'safe-app', repo: 'JovieInc/Synthetic', config: 'certification/app.json', stage: 'prelaunch', dataClass: 'standard', ...overrides };
}

test('config: a filled config is valid', () => {
  assert.deepEqual(validateConfig(filled()).errors, []);
});

test('config: deterministic stage oracles are required and must compile', () => {
  const missing = filled(); delete missing.goldenPath.stages[0].oraclePattern;
  assert.ok(validateConfig(missing).errors.some(error => error.includes('oraclePattern')));
  const invalid = filled(); invalid.goldenPath.stages[0].oraclePattern = '[';
  assert.ok(validateConfig(invalid).errors.some(error => error.includes('invalid regular expression')));
});

test('config (negative control): the scaffold stub is rejected, so a new app is red until filled', () => {
  const dir = scaffold();
  const stub = JSON.parse(readFileSync(join(dir, 'certification/app.json'), 'utf8'));
  const { errors } = validateConfig(stub, { cwd: dir });
  assert.ok(errors.some((e) => e.includes('TODO')), errors.join('\n'));
});

test('config: health data needs the health privacy profile and a health policy', () => {
  const c = filled();
  c.privacy.profile = 'standard';
  delete c.privacy.healthPolicyUrl;
  assert.ok(validateConfig(c).errors.some((e) => e.includes('must be "health"')));
});

test('config: missing paid-conversion stage, non-canary accounts and non-Tim approval fail', () => {
  const c = filled();
  c.goldenPath.stages = c.goldenPath.stages.filter((s) => s.kind !== 'paid-conversion');
  c.goldenPath.accounts.policy = 'real-users';
  c.customerVoice.approval = 'auto';
  const e = validateConfig(c).errors.join('\n');
  assert.match(e, /paid-conversion/);
  assert.match(e, /canary-only/);
  assert.match(e, /approval must be "tim"/);
});

test('guard: registered app with no config warns before enforceFrom and fails after', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pubapp-'));
  const before = check({ registry, repo: 'JovieInc/LogYourBody', cwd: dir, now: Date.parse('2026-11-01') });
  assert.equal(before.fails.length, 0);
  assert.ok(before.warnings.some((w) => w.includes('missing')));
  const after = check({ registry, repo: 'JovieInc/LogYourBody', cwd: dir, now: Date.parse('2026-11-08') });
  assert.ok(after.fails.some((f) => f.includes('missing')));
});

test('guard: an unregistered certification config fails (registration is the company layer)', () => {
  const r = check({ registry, repo: 'JovieInc/Ops', cwd: '.', listCertFiles: () => ['certification/app.json'] });
  assert.ok(r.fails.some((f) => f.includes('not registered')));
});

test('guard: a repo with no public app has nothing to check', () => {
  assert.deepEqual(check({ registry, repo: 'JovieInc/ci', cwd: '.' }).fails, []);
});

test('launch scan: the live registry classifies every public surface', () => {
  assert.deepEqual(classify(registry, resources, consumers), []);
});

test('launch scan (negative control): a new canonical domain that is not classified fails', () => {
  const r = { resources: [...resources.resources, { kind: 'domain', name: 'newapp.com', purpose: 'New app', status: 'canonical' }] };
  assert.ok(classify(registry, r, consumers).some((f) => f.includes('newapp.com')));
});

test('launch scan: an app repo outside consumers.json fails', () => {
  const reg = { ...registry, apps: [...registry.apps, { id: 'x', repo: 'JovieInc/NewApp', stage: 'prelaunch', dataClass: 'standard', enforceFrom: '2026-12-01', surfaces: [] }] };
  assert.ok(classify(reg, resources, consumers).some((f) => f.includes('consumers.json')));
});

test('receipts: only a fresh authenticated receipt bound to its app, repo and SHA passes', () => {
  const app = { id: 'sample-app', repo: 'example/app', stage: 'public', enforceFrom: '2026-10-01' };
  const fresh = certifiedLatest();
  const verdict = (latest, overrides = {}) => receiptVerdict({ app, latest, key: RECEIPT_KEY,
    maxAgeDays: 7, now: NOW, ...overrides });
  assert.equal(verdict(fresh).ok, true);
  assert.equal(verdict(null).level, 'fail');
  assert.equal(verdict({ ...fresh, state: 'failure' }).ok, false);
  assert.equal(verdict(fresh, { key: 'wrong-publisher-key' }).ok, false);
  assert.equal(verdict(fresh, { app: { ...app, id: 'other-app' } }).ok, false);
  assert.equal(verdict({ ...fresh, repository: 'example/other' }).ok, false);
  assert.equal(verdict({ ...fresh, sha: 'b'.repeat(40) }).ok, false);
  assert.equal(verdict({ ...fresh, ref: 'refs/heads/main' }).ok, false);
  assert.equal(verdict({ ...fresh, sha: undefined, ref: undefined }).ok, false);
});

test('receipts: status-only, tampered and replayed certification evidence stays red', () => {
  const app = { id: 'sample-app', repo: 'example/app', stage: 'public', enforceFrom: '2026-10-01' };
  const verdict = (latest) => receiptVerdict({ app, latest, key: RECEIPT_KEY, maxAgeDays: 7, now: NOW });
  const statusOnly = { state: 'success', createdAt: '2026-10-31T10:02:00Z',
    repository: app.repo, ref: SHA, sha: SHA };
  assert.equal(verdict(statusOnly).ok, false);
  const tampered = structuredClone(certifiedLatest());
  tampered.payload.receipt.runId = 'forged-run';
  assert.equal(verdict(tampered).ok, false);
  const badDigest = structuredClone(certifiedLatest());
  badDigest.payload.digest = '0'.repeat(64);
  assert.equal(verdict(badDigest).ok, false);
  const badRun = structuredClone(certifiedLatest());
  badRun.payload.runId = 'different-run';
  assert.equal(verdict(badRun).ok, false);
  const staleReceipt = certifiedLatest({ startedAt: '2026-10-01T10:00:00Z',
    finishedAt: '2026-10-01T10:01:00Z' });
  assert.equal(verdict(staleReceipt).ok, false);
  const staleDeployment = { ...certifiedLatest(), createdAt: '2026-10-01T10:02:00Z' };
  assert.equal(verdict(staleDeployment).ok, false);
  assert.equal(receiptVerdict({ app: { ...app, enforceFrom: '2026-12-01' }, latest: null,
    key: RECEIPT_KEY, maxAgeDays: 7, now: NOW }).level, 'warn');
  assert.equal(receiptVerdict({ app: { ...app, stage: 'prelaunch' }, latest: null,
    key: RECEIPT_KEY, maxAgeDays: 7, now: NOW }).ok, true);
});

test('scaffold: writes every inherited piece with values filled and never overwrites', () => {
  const dir = scaffold();
  const wf = readFileSync(join(dir, '.github/workflows/public-app-certification.yml'), 'utf8');
  assert.ok(wf.includes(`public-app-certification.yml@${SHA}`));
  const cfg = JSON.parse(readFileSync(join(dir, 'certification/app.json'), 'utf8'));
  assert.equal(cfg.app, 'logyourbody');
  assert.equal(cfg.dataClass, 'health');
  for (const f of ['personas.json', 'calibration.json', 'tracker-registry.json', 'flows/web.mjs']) readFileSync(join(dir, 'certification', f));
  assert.equal(plan({ registry, repo: 'JovieInc/LogYourBody', target: dir, sha: SHA }).length, 0);
});

test('scaffold: a repo with several apps gets one config per app at its registry path', () => {
  const dir = scaffold('JovieInc/Jovie');
  for (const f of ['jovie-web.json', 'jovie-ios.json', 'should-i-make.json']) {
    assert.equal(JSON.parse(readFileSync(join(dir, 'canon/certification', f), 'utf8')).schema, 'company.public-app-cert/v1');
  }
  const ios = JSON.parse(readFileSync(join(dir, 'canon/certification/jovie-ios.json'), 'utf8'));
  assert.equal(ios.buyer.personas, 'canon/certification/jovie-ios-personas.json');
  assert.equal(ios.goldenPath.flows.web, 'canon/certification/flows/jovie-ios.mjs');
  readFileSync(join(dir, 'canon/certification/jovie-ios-personas.json'));
});

test('scaffold: an app that is already configured only gets repo-level files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pubapp-'));
  mkdirSync(join(dir, 'certification'), { recursive: true });
  writeFileSync(join(dir, 'certification/app.json'), '{}');
  const rels = plan({ registry, repo: 'JovieInc/LogYourBody', target: dir, sha: SHA }).map((w) => w.rel);
  assert.deepEqual(rels, ['.github/workflows/public-app-certification.yml']);
});

test('scaffold: rejects unsafe registry path components', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pubapp-paths-'));
  const options = (app) => ({ registry: { apps: [app] }, repo: 'JovieInc/Synthetic', target: dir, sha: SHA });
  for (const config of ['../outside/app.json', '/tmp/app.json', 'certification/../app.json', 'certification\\app.json', '.git/app.json']) {
    assert.throws(() => plan(options(syntheticApp({ config }))), /safe repository-relative path/);
  }
  for (const id of ['..', '/absolute', 'nested/app', 'nested\\app']) {
    assert.throws(() => plan(options(syntheticApp({ id }))), /safe (repository-relative path|path component)/);
  }
  const rootRels = plan(options(syntheticApp({ config: 'app.json' }))).map((write) => write.rel);
  assert.ok(rootRels.includes('app.json'));
  assert.ok(rootRels.includes('safe-app-personas.json'));
  assert.ok(rootRels.includes('flows/safe-app.mjs'));
});

test('scaffold: rejects linked targets and external symlink parents', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pubapp-links-'));
  const target = join(dir, 'consumer');
  const sibling = join(dir, 'sibling');
  mkdirSync(target);
  mkdirSync(sibling);
  const options = { registry: { apps: [syntheticApp()] }, repo: 'JovieInc/Synthetic', target, sha: SHA };
  const writes = plan(options);
  symlinkSync(sibling, join(target, 'certification'), 'dir');
  assert.throws(() => plan(options), /symbolic link/);
  assert.throws(() => writePlanned({ target, writes }), /symbolic link/);
  assert.equal(existsSync(join(sibling, 'app.json')), false);
  symlinkSync(target, join(dir, 'linked-consumer'), 'dir');
  assert.throws(() => plan({ ...options, target: join(dir, 'linked-consumer') }), /real, non-symlink directory/);
});

test('scaffold: exclusive writes preserve files created after planning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pubapp-exclusive-'));
  const options = { registry: { apps: [syntheticApp()] }, repo: 'JovieInc/Synthetic', target: dir, sha: SHA };
  const writes = plan(options);
  const raced = writes[0];
  mkdirSync(dirname(raced.dest), { recursive: true });
  writeFileSync(raced.dest, 'consumer-owned');
  assert.throws(() => writePlanned({ target: dir, writes }), { code: 'EEXIST' });
  assert.equal(readFileSync(raced.dest, 'utf8'), 'consumer-owned');
});

// Exercise the workflow's actual CLI, not just the guard's separate implementation.
test('CLI: grace warns before the deadline, fails at and after it, and never passes unregistered repos', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pubapp-cli-'));
  const app = registry.apps.find(a => a.repo === 'JovieInc/LogYourBody');
  const deadline = Date.parse(app.enforceFrom);
  assert.ok(Number.isFinite(deadline));
  const clock = join(dir, 'clock.mjs');
  const cli = fileURLToPath(new URL('../certify/cli.mjs', import.meta.url));
  const run = (now, repo = app.repo) => {
    writeFileSync(clock, `Date.now = () => ${now};`);
    return spawnSync(process.execPath, ['--import', pathToFileURL(clock).href, cli, 'validate'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: repo },
    });
  };
  const before = run(deadline - 1);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /::warning::.*enforced from/);
  for (const now of [deadline, deadline + 1]) {
    const result = run(now);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /::error::.*missing/);
  }
  const unknown = run(deadline - 1, 'JovieInc/UnregisteredFixture');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no non-dormant app registered/);
});

test('scan: PR runs classify only (hermetic); --receipts reads receipts', () => {
  const run = (...a) => spawnSync('node', [fileURLToPath(new URL('../scripts/public-app-scan.mjs', import.meta.url)), ...a], { encoding: 'utf8', env: { PATH: process.env.PATH, HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9' } });
  const pr = run();
  assert.match(pr.stdout, /receipts not checked, daily run only/);
  assert.doesNotMatch(pr.stdout + pr.stderr, /certification receipt/);
});
