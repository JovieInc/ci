import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, lstatSync, mkdtempSync, openSync, readFileSync,
  readSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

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

export async function checkArchive(candidate, patch, fetchResponse) {
  const directory = mkdtempSync(join(tmpdir(), 'qualify-npm-'));
  try {
    const archive = join(directory, 'upstream.tgz');
    const downloaded = await saveArchive(await fetchResponse(candidate.tarball), archive);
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
