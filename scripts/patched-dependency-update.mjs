import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { createGunzip } from 'node:zlib';
import { majorKey, pnpmMapping } from '../guards/lib/lockfile.mjs';
import { latestStableNpm } from '../guards/lib/stable-npm.mjs';

const registry = 'https://registry.npmjs.org';
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const archiveLimits = Object.freeze({
  jsonBytes: 32 * 1024 * 1024,
  compressedBytes: 64 * 1024 * 1024,
  expandedBytes: 256 * 1024 * 1024,
  expansionRatio: 100,
  expansionAllowanceBytes: 8 * 1024 * 1024,
  entries: 20000,
  inodes: 20000,
  depth: 32,
  metadataBytes: 1024 * 1024,
  expandTimeoutMs: 30000,
  extractTimeoutMs: 30000
});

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

function checkContentLength(res, maxBytes, label) {
  const header = res.headers.get('content-length');
  if (header === null) return;
  if (!/^\d+$/.test(header) || !Number.isSafeInteger(Number(header))) throw Error(`Invalid ${label} Content-Length`);
  if (Number(header) > maxBytes) throw Error(`${label} exceeds ${maxBytes} bytes`);
}

export async function boundedJson(res, maxBytes = archiveLimits.jsonBytes) {
  checkContentLength(res, maxBytes, 'JSON response');
  if (!res.body) throw Error('JSON response has no body');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    const part = Buffer.from(chunk);
    bytes += part.length;
    if (bytes > maxBytes) throw Error(`JSON response exceeds ${maxBytes} bytes`);
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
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

function byteLimit(maxBytes, label, count) {
  let bytes = 0;
  return new Transform({
    transform(chunk, _, done) {
      bytes += chunk.length;
      if (bytes > maxBytes) return done(Error(`${label} exceeds ${maxBytes} bytes`));
      count(bytes);
      done(null, chunk);
    }
  });
}

export async function saveArchive(res, archive, maxBytes = archiveLimits.compressedBytes) {
  checkContentLength(res, maxBytes, 'Tarball');
  if (!res.body) throw Error('Tarball response has no body');
  const hash = createHash('sha512');
  let bytes = 0;
  const digest = new Transform({
    transform(chunk, _, done) {
      hash.update(chunk);
      done(null, chunk);
    }
  });
  await pipeline(
    res.body,
    byteLimit(maxBytes, 'Tarball', value => (bytes = value)),
    digest,
    createWriteStream(archive, { flags: 'wx' })
  );
  return { bytes, integrity: 'sha512-' + hash.digest('base64') };
}

export async function expandArchive(archive, expanded, compressedBytes, limits = {}) {
  const expandedBytes = limits.expandedBytes ?? archiveLimits.expandedBytes;
  const expansionRatio = limits.expansionRatio ?? archiveLimits.expansionRatio;
  const allowance = limits.expansionAllowanceBytes ?? archiveLimits.expansionAllowanceBytes;
  const timeout = limits.expandTimeoutMs ?? archiveLimits.expandTimeoutMs;
  if (!Number.isSafeInteger(compressedBytes) || compressedBytes <= 0) throw Error('Tarball is empty');
  const maxBytes = Math.min(expandedBytes, compressedBytes * expansionRatio + allowance);
  let bytes = 0;
  await pipeline(
    createReadStream(archive),
    createGunzip(),
    byteLimit(maxBytes, 'Expanded tarball', value => (bytes = value)),
    createWriteStream(expanded, { flags: 'wx' }),
    { signal: AbortSignal.timeout(timeout) }
  );
  return bytes;
}

function readAt(fd, size, position) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(fd, bytes, offset, size - offset, position + offset);
    if (count === 0) throw Error('Truncated tarball');
    offset += count;
  }
  return bytes;
}

function utf8Text(bytes, label) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw Error(`Invalid UTF-8 in tar ${label}`);
  }
}

function tarText(bytes, label) {
  const zero = bytes.indexOf(0);
  return utf8Text(bytes.subarray(0, zero === -1 ? bytes.length : zero), label);
}

function tarOctal(bytes, label) {
  const text = tarText(bytes, label).trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw Error(`Invalid tar ${label}`);
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw Error(`Invalid tar ${label}`);
  return value;
}

function paxFields(bytes) {
  const fields = Object.create(null);
  const allowed = new Set([
    'atime', 'ctime', 'dev', 'devmajor', 'devminor', 'gid', 'gname', 'ino', 'mode', 'mtime', 'nlink', 'path',
    'size', 'uid', 'uname'
  ]);
  let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(0x20, offset);
    if (space < offset || space - offset > 12) throw Error('Invalid PAX record length');
    const digits = bytes.subarray(offset, space).toString('ascii');
    if (!/^[1-9]\d*$/.test(digits)) throw Error('Invalid PAX record length');
    const length = Number(digits), end = offset + length;
    if (!Number.isSafeInteger(length) || end > bytes.length || bytes[end - 1] !== 0x0a)
      throw Error('Invalid PAX record length');
    const record = bytes.subarray(space + 1, end - 1);
    const equals = record.indexOf(0x3d);
    if (equals < 1) throw Error('Invalid PAX record');
    const key = record.subarray(0, equals).toString('ascii');
    if (!allowed.has(key) || Object.hasOwn(fields, key)) throw Error('Unsupported PAX field');
    const value = record.subarray(equals + 1);
    if (value.includes(0)) throw Error('Invalid PAX value');
    fields[key] = utf8Text(value, 'PAX value');
    offset = end;
  }
  return fields;
}

function validateTarPath(path, maxDepth) {
  if (!path || Buffer.byteLength(path) > 4096 || path.startsWith('/') || path.includes('\\') || /[\0\r\n]/.test(path))
    throw Error('Unsafe tar path');
  const parts = path.endsWith('/') ? path.slice(0, -1).split('/') : path.split('/');
  if (!parts.length || parts[0] !== 'package' || parts.some(part => !part || part === '.' || part === '..'))
    throw Error('Tar entries must stay below package/');
  if (parts.length - 1 > maxDepth) throw Error('Tar path exceeds depth limit');
  return parts.join('/');
}

export function inspectTar(file, limits = {}) {
  const maxBytes = limits.expandedBytes ?? archiveLimits.expandedBytes;
  const maxEntries = limits.entries ?? archiveLimits.entries;
  const maxInodes = limits.inodes ?? archiveLimits.inodes;
  const maxDepth = limits.depth ?? archiveLimits.depth;
  const maxMetadata = limits.metadataBytes ?? archiveLimits.metadataBytes;
  const totalBytes = statSync(file).size;
  if (totalBytes > maxBytes || totalBytes % 512 !== 0) throw Error('Expanded tarball exceeds its byte envelope');
  const fd = openSync(file, 'r');
  const paths = new Set(), inodes = new Set();
  let entries = 0, unpackedBytes = 0, position = 0, pax = null, ended = false;
  try {
    while (position < totalBytes) {
      const header = readAt(fd, 512, position);
      position += 512;
      if (header.every(byte => byte === 0)) {
        ended = true;
        continue;
      }
      if (ended) throw Error('Tarball has entries after its end marker');
      entries += 1;
      if (entries > maxEntries) throw Error('Tarball exceeds entry limit');
      const storedChecksum = tarOctal(header.subarray(148, 156), 'checksum');
      let checksum = 0;
      for (let i = 0; i < header.length; i++) checksum += i >= 148 && i < 156 ? 0x20 : header[i];
      if (checksum !== storedChecksum) throw Error('Tar header checksum mismatch');
      if (tarText(header.subarray(257, 263), 'format') !== 'ustar') throw Error('Unsupported tar format');
      const size = tarOctal(header.subarray(124, 136), 'size');
      const padded = Math.ceil(size / 512) * 512;
      if (!Number.isSafeInteger(padded) || position + padded > totalBytes) throw Error('Truncated tar entry');
      const type = String.fromCharCode(header[156] || 0x30);
      if (type === 'x') {
        if (pax || size > maxMetadata) throw Error('Tarball exceeds PAX metadata limit');
        pax = paxFields(readAt(fd, size, position));
        position += padded;
        continue;
      }
      if (!['0', '5'].includes(type)) throw Error('Tarball contains unsupported entry type');
      if (pax?.size !== undefined && (!/^\d+$/.test(pax.size) || Number(pax.size) !== size))
        throw Error('PAX size does not match tar header');
      const name = tarText(header.subarray(0, 100), 'path');
      const prefix = tarText(header.subarray(345, 500), 'prefix');
      const path = validateTarPath(pax?.path ?? (prefix ? prefix + '/' + name : name), maxDepth);
      pax = null;
      if (paths.has(path)) throw Error('Tarball contains duplicate paths');
      paths.add(path);
      const parts = path.split('/');
      let parent = '';
      for (const part of parts) {
        parent += (parent ? '/' : '') + part;
        inodes.add(parent);
      }
      if (inodes.size > maxInodes) throw Error('Tarball exceeds inode limit');
      if (type === '5' && size !== 0) throw Error('Tar directory has a payload');
      unpackedBytes += size;
      if (!Number.isSafeInteger(unpackedBytes) || unpackedBytes > maxBytes) throw Error('Tarball exceeds unpacked byte limit');
      position += padded;
    }
    if (!ended || pax) throw Error('Incomplete tarball');
    return { entries, unpackedBytes };
  } finally {
    closeSync(fd);
  }
}

export async function checkArchive(candidate, patch) {
  const directory = mkdtempSync(join(tmpdir(), 'qualify-npm-'));
  try {
    const archive = join(directory, 'upstream.tgz');
    const downloaded = await saveArchive(await response(candidate.tarball), archive);
    if (downloaded.integrity !== candidate.integrity) throw Error('Tarball SHA-512 mismatch');
    const expanded = join(directory, 'upstream.tar');
    await expandArchive(archive, expanded, downloaded.bytes);
    inspectTar(expanded);
    execFileSync(
      'tar',
      ['--extract', '--file', expanded, '--no-same-owner', '--no-same-permissions', '--'],
      {
        cwd: directory,
        timeout: archiveLimits.extractTimeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    const payload = join(directory, 'package');
    const packedManifest = join(payload, 'package.json');
    if (realpathSync(packedManifest) !== packedManifest || !lstatSync(packedManifest).isFile())
      throw Error('Unexpected linked npm manifest');
    const pkg = json(packedManifest);
    if (pkg.name !== candidate.name || pkg.version !== candidate.to) throw Error('Packed manifest identity mismatch');
    const applied = spawnSync('git', ['apply', '--check', '--verbose', resolve(patch)], {
      cwd: payload,
      encoding: 'utf8'
    });
    if (applied.error) throw applied.error;
    if (applied.status === 0) return '';
    if (applied.status !== 1 || !applied.stderr) throw Error('Could not check patch applicability');
    return applied.stderr;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
  const related = await companions(manifest, candidate, config);
  const failure = await checkArchive(candidate, oldPath);
  if (failure) process.stderr.write(failure);

  if (initial.lockfileVersion !== '9.0' || !Object.hasOwn(initial.importers ?? {}, '.'))
    throw Error('Incomplete base lockfile');
  const importers = new Map();
  for (const key of Object.keys(initial.importers)) {
    const file = join(key, 'package.json');
    const actual = relative(root, realpathSync(file));
    if (actual === '..' || actual.startsWith('..' + sep) || actual !== file) throw Error('Invalid importer ' + key);
    importers.set(file, key === '.' ? manifest : json(file));
  }
  const { name, from, to } = candidate;
  const moved = pinImporters(importers, name, from, to);
  movePolicy(manifest, name, from, to, targetPath, moved.length > 0);
  for (const other of related) manifest.pnpm.overrides[other.name] = other.to;
  for (const file of new Set(['package.json', ...moved])) writeJson(file, importers.get(file));
  renameSync(oldPath, targetPath);
  const args = ['--ignore-scripts', '--ignore-pnpmfile', '--registry=' + registry];
  if (!existsSync('pnpm-workspace.yaml')) args.push('--ignore-workspace');
  execFileSync('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile', ...args], { stdio: 'inherit' });
  checkLock(pnpmMapping(readFileSync('pnpm-lock.yaml', 'utf8')), candidate, related, targetPath);
  if (!failure) execFileSync('pnpm', ['install', '--frozen-lockfile', ...args], { stdio: 'inherit' });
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
    const receipt = join(process.env.RUNNER_TEMP, 'patched-dependency-result.json');
    if (command === 'prepare') writeJson(receipt, await prepare(candidate, manifest, target.patch, config));
    else {
      const result = json(receipt);
      for (const field of Object.keys(candidate))
        if (result[field] !== candidate[field]) throw Error('Stale candidate receipt: ' + field);
      if (JSON.stringify(result.companions) !== JSON.stringify(await companions(manifest, candidate, config)))
        throw Error('Companion receipt is stale');
    }
  } else throw Error('Expected discover, prepare NAME FROM TO SRI, or confirm NAME FROM TO SRI');
}
