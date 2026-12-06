import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { boundedJson, expandArchive, inspectTar, saveArchive } from '../scripts/package-archive.mjs';
import { checkResolutionInputs, pnpmEnvironment } from '../scripts/pnpm-resolution-security.mjs';
import { proxyTarget } from '../scripts/registry-egress-guard.mjs';
import {
  assessRelease,
  checkLock,
  checkBaseLock,
  companionNames,
  discover,
  movePolicy,
  patchedPackages,
  pinImporters
} from '../scripts/patched-dependency-update.mjs';

const sri = 'sha512-' + 'A'.repeat(86) + '==';
const time = Date.parse('2026-12-04T00:00:00.000Z');
const publishedAt = new Date(time).toISOString();
const policy = {
  immediateStable: { npm: ['eve'], minReleaseAgeDays: 0 },
  tiers: { major: { minReleaseAgeDays: 7 }, minor: { minReleaseAgeDays: 3 }, patch: { minReleaseAgeDays: 1 } }
};

test('qualification accepts registry releases and confined nested workspace links', () => {
  const lock = { lockfileVersion: '9.0', importers: {
    '.': { dependencies: { JSONStream: { specifier: '^1.3.5', version: '1.3.5' } } },
    'apps/web': { dependencies: { core: { specifier: 'workspace:*', version: 'link:../../packages/core' } } },
    'packages/core': {},
  }, packages: { 'JSONStream@1.3.5': { resolution: { integrity: 'sha512-' + 'A'.repeat(86) + '==' } } } };
  const npmrc = 'registry=https://registry.npmjs.org/\nfetch-retries=3\n';
  const manifest = { pnpm: { overrides: { 'proxy-from-env': '1.1.0' }, patchedDependencies: { 'mirror@1.2.3': 'patches/mirror.patch' } } };
  checkResolutionInputs(lock, [manifest], {}, npmrc);
  assert.throws(() => checkResolutionInputs(lock, [], {}, 'registry=https://packages.example/'), /Untrusted package registry/);
  assert.equal(pnpmEnvironment({ NPM_CONFIG_STRICT_SSL: 'false', HTTPS_PROXY: 'proxy' }, 'trusted').NPM_CONFIG_STRICT_SSL, undefined);
  assert.deepEqual(proxyTarget('CONNECT registry.npmjs.org:443 HTTP/1.1'), { host: 'registry.npmjs.org', port: 443 });
  assert.equal(proxyTarget('CONNECT packages.example:443 HTTP/1.1'), null);
});
function registry(name, version) {
  return {
    name,
    'dist-tags': { latest: version },
    time: { [version]: publishedAt },
    versions: {
      [version]: {
        name,
        version,
        dist: { integrity: sri, tarball: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` }
      },
      '90.0.0': { name, version: '90.0.0' }
    }
  };
}

function tarEntry(name, content = Buffer.alloc(0), type = '0') {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(body.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

function paxRecord(key, value) {
  const field = `${key}=${value}\n`;
  let length = Buffer.byteLength(field) + 2;
  while (length !== Buffer.byteLength(String(length)) + 1 + Buffer.byteLength(field))
    length = Buffer.byteLength(String(length)) + 1 + Buffer.byteLength(field);
  return Buffer.from(`${length} ${field}`);
}

function tarFile(t, ...entries) {
  const directory = mkdtempSync(join(tmpdir(), 'patched-dependency-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'archive.tar');
  writeFileSync(file, Buffer.concat([...entries, Buffer.alloc(1024)]));
  return { directory, file };
}

test('bounds response bodies while preserving ordinary registry JSON and tarball bytes', async (t) => {
  assert.deepEqual(await boundedJson(new Response('{"ok":true}'), 32), { ok: true });
  await assert.rejects(boundedJson(new Response('x'.repeat(33)), 32), /JSON response exceeds 32 bytes/);
  await assert.rejects(
    boundedJson(new Response('{}', { headers: { 'content-length': '33' } }), 32),
    /JSON response exceeds 32 bytes/
  );
  const directory = mkdtempSync(join(tmpdir(), 'patched-download-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bytes = gzipSync('ordinary package');
  const saved = join(directory, 'saved.tgz');
  const result = await saveArchive(new Response(bytes), saved, bytes.length);
  assert.equal(result.bytes, bytes.length);
  assert.deepEqual(readFileSync(saved), bytes);
  await assert.rejects(saveArchive(new Response(Buffer.alloc(33)), join(directory, 'large.tgz'), 32), /Tarball exceeds 32 bytes/);
});

test('bounds gzip expansion while preserving an ordinary compressed archive', async (t) => {
  const { directory } = tarFile(t);
  const ordinary = Buffer.from('ordinary archive bytes');
  const compressed = gzipSync(ordinary);
  const archive = join(directory, 'ordinary.tgz');
  const expanded = join(directory, 'ordinary.tar');
  writeFileSync(archive, compressed);
  assert.equal(
    await expandArchive(archive, expanded, compressed.length, {
      expandedBytes: 1024,
      expansionRatio: 4,
      expansionAllowanceBytes: 128,
      expandTimeoutMs: 1000
    }),
    ordinary.length
  );
  assert.deepEqual(readFileSync(expanded), ordinary);
  const repetitive = gzipSync('x'.repeat(2048));
  const repetitiveArchive = join(directory, 'repetitive.tgz');
  writeFileSync(repetitiveArchive, repetitive);
  await assert.rejects(
    expandArchive(repetitiveArchive, join(directory, 'repetitive.tar'), repetitive.length, {
      expandedBytes: 4096,
      expansionRatio: 2,
      expansionAllowanceBytes: 0,
      expandTimeoutMs: 1000
    }),
    /Expanded tarball exceeds/
  );
});

test('accepts an ordinary package tar and rejects unsafe member shapes', (t) => {
  const manifest = Buffer.from('{"name":"example","version":"1.0.0"}');
  const ordinary = tarFile(
    t,
    tarEntry('package/', Buffer.alloc(0), '5'),
    tarEntry('package/package.json', manifest),
    tarEntry('package/lib/index.js', 'export default true;')
  );
  assert.deepEqual(
    inspectTar(ordinary.file, { expandedBytes: 8192, entries: 8, depth: 4, metadataBytes: 1024 }),
    { entries: 3, unpackedBytes: manifest.length + Buffer.byteLength('export default true;') }
  );
  const linked = tarFile(t, tarEntry('package/link', Buffer.alloc(0), '2'));
  assert.throws(() => inspectTar(linked.file), /unsupported entry type/);
  const deep = tarFile(t, tarEntry('package/a/b/file.js', 'x'));
  assert.throws(() => inspectTar(deep.file, { depth: 2 }), /depth limit/);
  const crowded = tarFile(t, tarEntry('package/a', 'a'), tarEntry('package/b', 'b'));
  assert.throws(() => inspectTar(crowded.file, { entries: 1 }), /entry limit/);
  const branched = tarFile(t, tarEntry('package/a/one.js', 'a'), tarEntry('package/b/two.js', 'b'));
  assert.throws(() => inspectTar(branched.file, { inodes: 4 }), /inode limit/);
  assert.throws(() => inspectTar(ordinary.file, { expandedBytes: 1024 }), /byte envelope/);
});

test('accepts bounded PAX paths used by ordinary long package members', (t) => {
  const path = 'package/' + 'generated/'.repeat(12) + 'index.js';
  const archive = tarFile(t, tarEntry('PaxHeader/path', paxRecord('path', path), 'x'), tarEntry('placeholder', 'ok'));
  assert.deepEqual(
    inspectTar(archive.file, { expandedBytes: 8192, entries: 4, depth: 16, metadataBytes: 1024 }),
    { entries: 2, unpackedBytes: 2 }
  );
});

test('starts promoted existing integrations immediately and preserves compatibility review', () => {
  const result = assessRelease('eve', '0.1.0', registry('eve', '0.2.0'), policy, time);
  assert.equal(result.to, '0.2.0');
  assert.equal(result.state, 'eligible');
  assert.equal(result.compatibility, true);
  assert.equal(assessRelease('eve', '0.0.1', registry('eve', '0.0.2'), policy, time).compatibility, true);
  const other = assessRelease('other', '1.0.0', registry('other', '1.0.1'), policy, time);
  assert.equal(other.state, 'deferred');
  assert.equal(Date.parse(other.eligibleAt) - time, 86400000);
});
test('deprecation, rollback, and a missing version cannot silently become current', () => {
  const doc = registry('eve', '1.0.0');
  assert.throws(() => assessRelease('eve', '1.0.1', doc, policy, time));
  doc.versions['1.0.0'].deprecated = 'withdrawn';
  assert.throws(() => assessRelease('eve', '1.0.0', doc, policy, time));
  delete doc.versions['1.0.0'];
  assert.throws(() => assessRelease('eve', '1.0.0', doc, policy, time));
});
test('returns a complete package denominator despite a provider outage', async () => {
  const rows = await discover(
    [
      { name: 'x', from: '1.0.0' },
      { name: 'y', from: '1.0.0' }
    ],
    policy,
    async (name) => {
      if (name === 'x') throw Error('unavailable');
      return { name, state: 'eligible' };
    }
  );
  assert.deepEqual(
    rows.observations.map((x) => x.state),
    ['blocked', 'eligible']
  );
  assert.equal(rows.candidates.length, 1);
  assert.equal(rows.blocked.length, 1);
});
test('moves all importer pins, exact patch paths and live overrides with unrelated policies preserved', () => {
  const pkg = {
    pnpm: {
      patchedDependencies: { '@x/p@1.0.0': 'patches/old.patch' },
      overrides: { '@x/p@0.9.0': '1.0.0', 'other>@x/p': '1.0.0', '@x/p@2.0.0': '2.1.0' }
    }
  };
  const apps = new Map(
    Array.from({ length: 5 }, (_, i) => ['app' + i, { dependencies: { '@x/p': i % 2 ? '^1.0.0' : '1.0.0' } }])
  );
  assert.equal(pinImporters(apps, '@x/p', '1.0.0', '1.1.0').length, 5);
  for (const m of apps.values()) assert.equal(m.dependencies['@x/p'], '1.1.0');
  movePolicy(pkg, '@x/p', '1.0.0', '1.1.0', 'patches/new.patch', true);
  assert.deepEqual(patchedPackages(pkg), [{ name: '@x/p', from: '1.1.0', patch: 'patches/new.patch' }]);
  assert.deepEqual(pkg.pnpm.overrides, { '@x/p@0.9.0': '1.1.0', 'other>@x/p': '1.1.0', '@x/p@2.0.0': '2.1.0' });
});
test('checks companion origins and binds its SRI and the patch snapshot to the target', () => {
  const m = { pnpm: { overrides: { first: '1.0.0', second: '1.0.0' } } };
  assert.deepEqual(companionNames(m, 'first', '1.0.0', { first: ['second'] }), ['second']);
  assert.throws(() => companionNames(m, 'first', '1.0.0', { first: ['third'] }));
  const one = { name: 'first', to: '1.0.1', integrity: sri },
    two = { ...one, name: 'second' };
  const doc = {
    lockfileVersion: '9.0',
    patchedDependencies: { 'first@1.0.1': { hash: 'abc', path: 'patches/first.patch' } },
    packages: { 'first@1.0.1': { resolution: { integrity: sri } }, 'second@1.0.1': { resolution: { integrity: sri } } },
    snapshots: { 'first@1.0.1(patch_hash=abc)': {} }
  };
  checkLock(doc, one, [two], 'patches/first.patch');
  assert.throws(() => checkLock(doc, one, [{ ...two, integrity: 'bad' }], 'patches/first.patch'));
  assert.throws(() => checkLock(doc, one, [two], 'patches/wrong.patch'));
  assert.throws(() => checkLock({ ...doc, snapshots: {} }, one, [two], 'patches/first.patch'));
});

test('a current source observation requires the existing exact patch path, snapshot and matching official integrity', () => {
  const entry = { name: 'example', from: '1.0.0', patch: 'patches/example.patch' };
  const spec = 'example@1.0.0';
  const base = { lockfileVersion: '9.0', packages: { [spec]: { resolution: { integrity: sri } } },
    patchedDependencies: { [spec]: { hash: 'abc', path: entry.patch } },
    snapshots: { [spec + '(patch_hash=abc)']: {} } };
  checkBaseLock(base, entry, { state: 'current', integrity: sri });
  assert.throws(() => checkBaseLock(base, entry, { state: 'current', integrity: 'sha512-' + 'B'.repeat(85) + 'A==' }));
  assert.throws(() => checkBaseLock({ ...base, snapshots: {} }, entry, { state: 'eligible' }));
  assert.throws(() => checkBaseLock({ ...base, packages: {} }, entry, { state: 'eligible' }));
});
