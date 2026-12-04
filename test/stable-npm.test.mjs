import test from 'node:test';
import assert from 'node:assert/strict';
import { latestStableNpm } from '../guards/lib/stable-npm.mjs';
import { versionReport } from '../scripts/tooling-drift.mjs';
import { loadPolicy } from '../guards/plugins/auto-update.mjs';

const name = '@vercel/blob';
const version = '2.9.1';
const now = Date.parse('2026-12-04T23:00:00Z');
const publishedAt = '2026-12-04T22:59:59.000Z';
const integrity = 'sha512-' + 'A'.repeat(86) + '==';
function packument(pkg = name, ver = version) {
  const tarball = 'https://registry.npmjs.org/' + pkg + '/-/' + pkg.split('/').at(-1) + '-' + ver + '.tgz';
  return { name: pkg, 'dist-tags': { latest: ver }, time: { [ver]: publishedAt },
    versions: { [ver]: { name: pkg, version: ver, dist: { integrity, tarball } } } };
}

test('reads exact channel, package, publication, registry tarball and sha512', () => {
  const doc = packument();
  doc.versions['9.0.0'] = {};
  assert.deepEqual(latestStableNpm(name, doc, now), { version, publishedAt, integrity, tarball: doc.versions[version].dist.tarball });
  for (const change of [
    d => { delete d['dist-tags']; }, d => { d.versions[version].deprecated = 'withdrawn'; },
    d => { d.time.unpublished = {}; }, d => { d.time[version] = '2026-02-30T00:00:00Z'; },
    d => { d.versions[version].dist.tarball = 'https://example.com/x'; }, d => { d.versions[version].dist.integrity = 'sha512-fake'; },
    d => { d.versions[version].name = 'eve'; }, d => { d.versions[version].version = '2.9.2'; },
  ]) {
    const changed = packument();
    change(changed);
    assert.throws(() => latestStableNpm(name, changed, now));
  }
});

test('tooling drift reports an observed allowlisted release immediately and rejects unverified evidence', () => {
  const id = 'worker:eve';
  const reg = { entries: [{ id, kind: 'worker', status: 'active', runtime: {} }] };
  const readback = { [id]: { version: '1.3.0', observedDate: '2026-12-04' } };
  const source = { version: '1.9.0', releasedDate: '2026-12-04', security: false };
  const get = (release) => versionReport(reg, readback, { [id]: release }, loadPolicy(), new Date(now))[0];
  assert.equal(get(source).status, 'unverified-upstream');
  assert.equal(get({ ...source, npm: packument('eve', '1.9.0') }).status, 'drift');
});
