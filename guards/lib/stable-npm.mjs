// Official npm stable-channel evidence shared by discovery and lockfile qualification.
const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sha512 = /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/;

export function latestStableNpm(name, doc, nowMillis = Date.now()) {
  if (!namePattern.test(name) || doc?.name !== name)
    throw new Error('npm package identity mismatch');
  const version = doc['dist-tags']?.latest;
  if (typeof version !== 'string' || !stable.test(version) ||
      !version.split('.').every(part => Number.isSafeInteger(Number(part))))
    throw new Error('npm latest is missing or is not a stable version');
  const record = doc.versions?.[version];
  if (record?.name !== name || record.version !== version || record.deprecated || doc.time?.unpublished)
    throw new Error('npm latest version record is absent, deprecated, withdrawn or inconsistent');
  const publishedAt = doc.time?.[version];
  const time = Date.parse(publishedAt);
  if (typeof publishedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(publishedAt) ||
      !Number.isFinite(time) || !Number.isFinite(nowMillis) || time > nowMillis ||
      new Date(time).toISOString() !== publishedAt.replace(/:\d\dZ$/, suffix => suffix.slice(0, -1) + '.000Z'))
    throw new Error('npm latest publication time is absent, invalid or in the future');
  const { integrity, tarball } = record.dist ?? {};
  const filename = name.split('/').at(-1) + '-' + version + '.tgz';
  if (typeof integrity !== 'string' || !sha512.test(integrity) ||
      tarball !== 'https://registry.npmjs.org/' + name + '/-/' + filename)
    throw new Error('npm latest tarball or sha512 integrity is missing or inconsistent');
  return { version, publishedAt, integrity, tarball };
}
