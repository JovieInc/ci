import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { majorKey, pnpmMapping } from '../guards/lib/lockfile.mjs';
import { boundedJson, checkArchive } from './package-archive.mjs';
import { latestStableNpm } from '../guards/lib/stable-npm.mjs';
import { checkResolutionInputs, pnpmEnvironment } from './pnpm-resolution-security.mjs';
import { verifyQualificationRun } from './patch-qualification-evidence.mjs';

const registry = 'https://registry.npmjs.org';
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
export function assessRelease(name, from, doc, policy, now = Date.now()) {
  if (!stable.test(from) || !from.split('.').every((n) => Number.isSafeInteger(Number(n))))
    throw Error('Invalid base version');
  const { version: to, publishedAt, tarball, integrity } = latestStableNpm(name, doc, now);
  const evidence = { name, from, to, integrity, publishedAt, tarball };
  if (to === from) return { state: 'current', ...evidence };
  const before = from.split('.').map(Number);
  const after = to.split('.').map(Number);
  const first = before.findIndex((v, i) => v !== after[i]);
  if (after[first] < before[first]) throw Error('Registry stable channel moved behind the base');
  const compatibility = majorKey(from) !== majorKey(to);
  const tier = compatibility ? 'major' : first === 1 ? 'minor' : 'patch';
  const days = policy.immediateStable.npm.includes(name)
    ? policy.immediateStable.minReleaseAgeDays
    : policy.tiers[tier].minReleaseAgeDays;
  if (!Number.isSafeInteger(days) || days < 0) throw Error('Invalid minimum release age');
  const eligibleAt = new Date(Date.parse(publishedAt) + days * 86400000).toISOString();
  return { state: now < Date.parse(eligibleAt) ? 'deferred' : 'eligible', ...evidence, compatibility, eligibleAt };
}

async function response(url) {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(90000) });
  if (!res.ok) throw Error(`${url}: HTTP ${res.status}`);
  return res;
}

async function responseJson(url) {
  return boundedJson(await response(url));
}

async function registryDocument(name) {
  if (!npmName.test(name)) throw Error('Invalid npm package identity');
  return responseJson(registry + '/' + encodeURIComponent(name));
}

async function resolveRelease(name, from, policy) {
  const candidate = assessRelease(name, from, await registryDocument(name), policy);
  const sources = { eve: ['vercel/eve', 'eve@'], next: ['vercel/next.js', 'v'] };
  if (Object.hasOwn(sources, name)) {
    const [repo, prefix] = sources[name];
    const tag = prefix + candidate.to;
    const record = await responseJson(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
    const time = Date.parse(record.published_at);
    if (
      record.tag_name !== tag ||
      record.draft !== false ||
      record.prerelease !== false ||
      !Number.isFinite(time) ||
      time > Date.now()
    )
      throw Error('Official source does not confirm this release');
  }
  return candidate;
}

export function patchedPackages(manifest) {
  const seen = new Set();
  return Object.entries(manifest.pnpm?.patchedDependencies ?? {}).map(([key, patch]) => {
    const split = key.lastIndexOf('@');
    const name = key.slice(0, split),
      from = key.slice(split + 1);
    if (
      !npmName.test(name) ||
      !stable.test(from) ||
      seen.has(name) ||
      typeof patch !== 'string' ||
      dirname(patch) !== 'patches' ||
      !patch.endsWith('.patch')
    )
      throw Error('Expected a single exact patch for ' + key);
    seen.add(name);
    return { name, from, patch };
  });
}

export async function discover(entries, policy, resolveOne = resolveRelease) {
  const candidates = [],
    blocked = [],
    observations = [];
  const outcomes = await Promise.allSettled(entries.map(({ name, from }) => resolveOne(name, from, policy)));
  outcomes.forEach((item, i) => {
    if (item.status === 'rejected') {
      const row = {
        name: entries[i].name,
        from: entries[i].from,
        state: 'blocked',
        reason: String(item.reason?.message ?? item.reason)
      };
      blocked.push(row);
      observations.push(row);
    } else {
      observations.push(item.value);
      if (item.value.state === 'eligible') candidates.push(item.value);
    }
  });
  return { candidates, blocked, observations };
}

async function exactRelease(name, from, to, integrity, policy) {
  const observed = await resolveRelease(name, from, policy);
  if (observed.state !== 'eligible' || observed.to !== to || observed.integrity !== integrity)
    throw Error('Release superseded or integrity changed');
  return observed;
}

export function companionNames(manifest, name, from, config) {
  const names = Object.hasOwn(config, name) ? config[name] : [];
  if (
    !Array.isArray(names) ||
    new Set(names).size !== names.length ||
    names.some((pkg) => !npmName.test(pkg) || pkg === name || manifest.pnpm?.overrides?.[pkg] !== from)
  )
    throw Error('Companions must already have the same exact override in the base manifest');
  return names;
}

async function companions(manifest, candidate, config) {
  return Promise.all(
    companionNames(manifest, candidate.name, candidate.from, config).map(async (name) => {
      const resolved = latestStableNpm(name, await registryDocument(name));
      if (resolved.version !== candidate.to) throw Error(name + ' is on a different stable release');
      return { name, to: resolved.version, integrity: resolved.integrity };
    })
  );
}

export function movePolicy(manifest, name, from, to, patch, direct) {
  const settings = manifest.pnpm;
  const before = name + '@' + from,
    after = name + '@' + to;
  if (!Object.hasOwn(settings.patchedDependencies, before) || Object.hasOwn(settings.patchedDependencies, after))
    throw Error('Patch base changed');
  settings.patchedDependencies = Object.fromEntries(
    Object.entries(settings.patchedDependencies).map(([key, path]) => (key === before ? [after, patch] : [key, path]))
  );
  const overrides = (settings.overrides ??= {});
  let unscopedOverride = false;
  for (const selector of Object.keys(overrides)) {
    const dep = selector.split('>').at(-1);
    if (overrides[selector] === from && (dep === name || dep.startsWith(name + '@'))) {
      overrides[selector] = to;
      if (dep === selector) unscopedOverride = true;
    }
  }
  if (!direct && !unscopedOverride) overrides[before] = to;
}

export function checkLock(doc, candidate, related, patchPath) {
  if (doc.lockfileVersion !== '9.0') throw Error('Expected pnpm 9 lockfile');
  for (const { name, to, integrity } of [candidate, ...related]) {
    const spec = name + '@' + to;
    if (doc.packages?.[spec]?.resolution?.integrity !== integrity) throw Error('Wrong locked integrity for ' + spec);
  }
  const spec = candidate.name + '@' + candidate.to;
  const patch = doc.patchedDependencies?.[spec];
  if (
    typeof patch?.hash !== 'string' ||
    !patch.hash ||
    patch.path !== patchPath ||
    !Object.keys(doc.snapshots ?? {}).some((key) => key.startsWith(spec + '(patch_hash=' + patch.hash + ')'))
  )
    throw Error('The patched target is absent from lockfile snapshots');
}

// A registry dist-tag can match an orphaned manifest key. Only report an
// observed current source pin after checking the existing lock snapshot too.
export function checkBaseLock(lock, entry, observation) {
  const spec = entry.name + '@' + entry.from;
  const integrity = observation.state === 'current'
    ? observation.integrity : lock.packages?.[spec]?.resolution?.integrity;
  if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(integrity))
    throw Error('Missing base package integrity for ' + spec);
  checkLock(lock, { name: entry.name, to: entry.from, integrity }, [], entry.patch);
}

export function pinImporters(importers, name, from, to) {
  const changed = [];
  for (const [path, manifest] of importers) {
    let touched = false;
    for (const section of sections) {
      const deps = manifest[section];
      if (!deps || !Object.hasOwn(deps, name)) continue;
      if (![from, '^' + from, '~' + from, to].includes(deps[name])) throw Error('Conflicting pin in ' + path);
      deps[name] = to;
      touched = true;
    }
    if (touched) changed.push(path);
  }
  return changed;
}

async function prepare(candidate, manifest, oldPath, config) {
  const root = realpathSync('.');
  const targetPath = 'patches/' + candidate.name.replace('/', '__') + '@' + candidate.to + '.patch';
  if (lstatSync('patches').isSymbolicLink() || !lstatSync(oldPath).isFile() || existsSync(targetPath))
    throw Error('Unexpected patch file layout');
  const initial = pnpmMapping(readFileSync('pnpm-lock.yaml', 'utf8'));
  checkBaseLock(initial, { name: candidate.name, from: candidate.from, patch: oldPath }, candidate);
  if (initial.lockfileVersion !== '9.0' || !Object.hasOwn(initial.importers ?? {}, '.'))
    throw Error('Incomplete base lockfile');
  const importers = new Map();
  for (const key of Object.keys(initial.importers)) {
    const file = join(key, 'package.json');
    const actual = relative(root, realpathSync(file));
    if (actual === '..' || actual.startsWith('..' + sep) || actual !== file) throw Error('Invalid importer ' + key);
    importers.set(file, key === '.' ? manifest : json(file));
  }
  const workspaceSource = existsSync('pnpm-workspace.yaml') ? readFileSync('pnpm-workspace.yaml', 'utf8') : '';
  const workspace = pnpmMapping(workspaceSource);
  const npmrc = existsSync('.npmrc') ? readFileSync('.npmrc', 'utf8') : '';
  checkResolutionInputs(initial, importers.values(), workspace, npmrc, workspaceSource);
  const related = await companions(manifest, candidate, config);
  const failure = await checkArchive(candidate, oldPath, response);
  if (failure) process.stderr.write(failure);

  const { name, from, to } = candidate;
  const moved = pinImporters(importers, name, from, to);
  movePolicy(manifest, name, from, to, targetPath, moved.length > 0);
  for (const other of related) manifest.pnpm.overrides[other.name] = other.to;
  for (const file of new Set(['package.json', ...moved])) writeJson(file, importers.get(file));
  renameSync(oldPath, targetPath);
  const configDirectory = mkdtempSync(join(tmpdir(), 'qualify-pnpm-config-'));
  try {
    const configFile = join(configDirectory, 'npmrc');
    writeFileSync(configFile, 'registry=' + registry + '/\nstrict-ssl=true\n');
    const args = ['--ignore-scripts', '--ignore-pnpmfile', '--strict-ssl=true', '--registry=' + registry,
      '--userconfig=' + configFile, '--globalconfig=' + configFile];
    if (!existsSync('pnpm-workspace.yaml')) args.push('--ignore-workspace');
    const options = { stdio: 'inherit', env: pnpmEnvironment(process.env, configFile) };
    execFileSync('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile', ...args], options);
    const updated = pnpmMapping(readFileSync('pnpm-lock.yaml', 'utf8'));
    checkResolutionInputs(updated, importers.values(), workspace, npmrc, workspaceSource);
    checkLock(updated, candidate, related, targetPath);
    if (!failure) execFileSync('pnpm', ['install', '--frozen-lockfile', ...args], options);
  } finally {
    rmSync(configDirectory, { recursive: true, force: true });
  }
  return { ...candidate, companions: related, failure, frozenInstall: !failure };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, name, from, to, integrity] = process.argv.slice(2);
  const manifest = json('package.json');
  const entries = patchedPackages(manifest).filter(entry => !process.env.PACKAGE_FILTER || entry.name === process.env.PACKAGE_FILTER);
  const policy = json(new URL('../canon/update-policy.json', import.meta.url));
  if (command === 'discover') {
    const base = pnpmMapping(readFileSync('pnpm-lock.yaml', 'utf8'));
    const byName = new Map(entries.map(entry => [entry.name, entry]));
    const observed = await discover(entries, policy, async (name, from) => {
      const candidate = await resolveRelease(name, from, policy);
      const entry = byName.get(name);
      if (!lstatSync(entry.patch).isFile() || realpathSync(entry.patch) !== resolve(entry.patch))
        throw Error('Expected an existing base patch for ' + name);
      checkBaseLock(base, entry, candidate);
      return candidate;
    });
    console.log(JSON.stringify(observed));
  } else if (command === 'prepare' || command === 'confirm') {
    const target = entries.find((item) => item.name === name && item.from === from);
    if (!target) throw Error('Target does not match a patched package on the trusted base');
    const config = JSON.parse(process.env.PATCH_COMPANION_OVERRIDES ?? '{}');
    const candidate = await exactRelease(name, from, to, integrity, policy);
    if (command === 'prepare') {
      const receipt = join(process.env.RUNNER_TEMP, 'patched-dependency-result.json');
      writeJson(receipt, await prepare(candidate, manifest, target.patch, config));
    }
    else {
      const env = process.env;
      if (!env.PATCH_QUALIFICATION_ARTIFACT) throw Error('PATCH_QUALIFICATION_ARTIFACT is required');
      const artifact = resolve(env.PATCH_QUALIFICATION_ARTIFACT);
      const evidence = json(join(artifact, 'receipt.json'));
      await verifyQualificationRun(evidence, {
        repo: env.GITHUB_REPOSITORY, base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        runId: env.PATCH_QUALIFICATION_RUN_ID, attempt: env.PATCH_QUALIFICATION_RUN_ATTEMPT,
        approvedSha: env.PATCH_QUALIFIER_PIN, token: env.GITHUB_TOKEN,
      });
      const diffDigest = createHash('sha256').update(readFileSync(join(artifact, 'candidate.patch'))).digest('hex');
      if (diffDigest !== evidence.diffSha256) throw Error('Qualification patch digest does not match its receipt');
      const result = evidence.candidate;
      for (const field of Object.keys(candidate))
        if (result[field] !== candidate[field]) throw Error('Stale candidate receipt: ' + field);
      if (JSON.stringify(result.companions) !== JSON.stringify(await companions(manifest, candidate, config)))
        throw Error('Companion receipt is stale');
    }
  } else throw Error('Expected discover, prepare NAME FROM TO SRI, or confirm NAME FROM TO SRI');
}
