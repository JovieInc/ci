#!/usr/bin/env node
// Credential-boundary writer for auto-shrink. The analyzer never imports this token-bearing process:
// seal runs without credentials, and write accepts only a sealed, shrink-only baseline proposal.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_BASELINE_BYTES = 10 * 1024 * 1024;
const MAX_POLICY_BYTES = 1024 * 1024;
const MAX_PROPOSAL_BYTES = 25 * 1024 * 1024;
const KNOWN_RULES = new Set(['size', 'prefix', 'passthrough', 'single-impl', 'knip', 'jscpd']);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const fail = (message) => { throw new Error(message); };
const requireValue = (value, message) => value || fail(message);

export const digest = (content) => createHash('sha256').update(content, 'utf8').digest('hex');

function validateRepository(repository) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) fail('invalid repository identity');
  if (repository.split('/').some((part) => part === '.' || part === '..')) fail('invalid repository identity');
  return repository;
}

function validateSha(sha, label) {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) fail(`invalid ${label}`);
  return sha;
}

function validateRef(ref) {
  const forbidden = typeof ref === 'string' && [...ref].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x20 || code === 0x7f || '~^:?*[\\'.includes(character);
  });
  if (typeof ref !== 'string' || !ref || ref.length > 255 || forbidden
    || ref.startsWith('/') || ref.endsWith('/') || ref.endsWith('.') || ref.includes('..')
    || ref.includes('//') || ref.includes('@{')
    || ref.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) {
    fail('invalid head ref');
  }
  return ref;
}

function normalizeRelative(value, label, allowDot = false) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || path.posix.isAbsolute(value)) {
    fail(`invalid ${label}`);
  }
  const normalized = path.posix.normalize(value);
  if ((!allowDot && normalized === '.') || normalized === '..' || normalized.startsWith('../')) fail(`invalid ${label}`);
  return normalized;
}

function readBoundedRegularFile(file, maximumBytes, label) {
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maximumBytes) fail(`${label} is not a bounded regular file`);
    return fs.readFileSync(descriptor, 'utf8');
  } finally {
    fs.closeSync(descriptor);
  }
}

export function resolveBaselinePath(policyPath, expectedDigest) {
  const content = readBoundedRegularFile(policyPath, MAX_POLICY_BYTES, 'policy');
  if (!/^[0-9a-f]{64}$/.test(expectedDigest) || digest(content) !== expectedDigest) fail('policy integrity check failed');
  const policy = JSON.parse(content);
  const workdir = normalizeRelative(policy.workdir ?? '.', 'policy workdir', true);
  const baseline = normalizeRelative(policy.baseline ?? '.slop-baseline.json', 'baseline path');
  const repositoryPath = normalizeRelative(path.posix.join(workdir, baseline), 'repository baseline path');
  return { repositoryPath, workdir };
}

export function parseBaseline(content, label = 'baseline', canonical = false) {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_BASELINE_BYTES) fail(`${label} is not a bounded string`);
  let baseline;
  try { baseline = JSON.parse(content); } catch { fail(`${label} is not valid JSON`); }
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) fail(`${label} must be an object`);
  let entries = 0;
  for (const [rule, values] of Object.entries(baseline)) {
    if (!rule || !values || typeof values !== 'object' || Array.isArray(values)) fail(`${label} rule ${rule || '<empty>'} must be an object`);
    for (const [key, value] of Object.entries(values)) {
      entries++;
      if (!key || !Number.isSafeInteger(value) || value < 0) fail(`${label} entry ${rule}:${key || '<empty>'} must be a non-negative integer`);
      if (entries > 100_000) fail(`${label} has too many entries`);
    }
  }
  if (canonical && JSON.stringify(baseline, null, 2) + '\n' !== content) fail(`${label} is not canonical JSON`);
  return baseline;
}

const keyPath = (key) => key.split(/[:# ]/)[0];

function migrateEntries(entries, renames) {
  const migrated = Object.create(null);
  for (const [key, value] of Object.entries(entries ?? {})) {
    const oldPath = keyPath(key);
    const nextPath = renames.get(oldPath);
    const nextKey = nextPath ? nextPath + key.slice(oldPath.length) : key;
    if (has(migrated, nextKey)) fail(`rename collision at ${nextKey}`);
    migrated[nextKey] = value;
  }
  return migrated;
}

export function assertShrink(previous, candidate, renames = new Map()) {
  for (const rule of Object.keys(previous)) {
    if (!has(candidate, rule)) fail(`baseline removed rule ${rule}`);
  }
  for (const [rule, entries] of Object.entries(candidate)) {
    if (!has(previous, rule)) {
      if (!KNOWN_RULES.has(rule) || Object.keys(entries).length) fail(`baseline added rule entries for ${rule}`);
      continue;
    }
    const oldEntries = migrateEntries(previous[rule], renames);
    for (const [key, value] of Object.entries(entries)) {
      if (!has(oldEntries, key)) fail(`baseline added entry ${rule}:${key}`);
      if (value > oldEntries[key]) fail(`baseline raised entry ${rule}:${key}`);
    }
  }
}

export function assertRevisionShrink(previous, candidate, renames = new Map()) {
  const migratedPrevious = Object.fromEntries(Object.entries(previous).map(([rule, entries]) => [rule, migrateEntries(entries, renames)]));
  const migratedCandidate = Object.fromEntries(Object.entries(candidate).map(([rule, entries]) => [rule, migrateEntries(entries, renames)]));
  assertShrink(migratedPrevious, migratedCandidate);
}

function toWorkdirPath(repositoryPath, workdir) {
  const normalized = normalizeRelative(repositoryPath, 'renamed path');
  if (workdir === '.') return normalized;
  return normalized.startsWith(`${workdir}/`) ? normalized.slice(workdir.length + 1) : null;
}

export function parseGitRenames(output, workdir) {
  const fields = output.split('\0');
  const renames = new Map();
  for (let index = 0; index < fields.length && fields[index];) {
    const status = fields[index++];
    if (status.startsWith('R')) {
      const from = toWorkdirPath(fields[index++], workdir);
      const to = toWorkdirPath(fields[index++], workdir);
      if (from && to) renames.set(from, to);
    } else {
      index++;
    }
  }
  return renames;
}

export function createProposal({ repository, baseSha, headSha, baselinePath, content }) {
  validateRepository(repository);
  validateSha(baseSha, 'base SHA');
  validateSha(headSha, 'head SHA');
  normalizeRelative(baselinePath, 'proposal baseline path');
  parseBaseline(content, 'proposed baseline', true);
  return { version: 1, repository, baseSha, headSha, path: baselinePath, content, digest: digest(content) };
}

export function validateProposal(proposal, expected) {
  const fields = ['baseSha', 'content', 'digest', 'headSha', 'path', 'repository', 'version'];
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)
    || Object.keys(proposal).sort().join(',') !== fields.join(',')) fail('proposal has unexpected fields');
  if (proposal.version !== 1) fail('unsupported proposal version');
  validateRepository(proposal.repository);
  validateSha(proposal.baseSha, 'proposal base SHA');
  validateSha(proposal.headSha, 'proposal head SHA');
  normalizeRelative(proposal.path, 'proposal baseline path');
  if (proposal.repository !== expected.repository || proposal.baseSha !== expected.baseSha
    || proposal.headSha !== expected.headSha || proposal.path !== expected.path) fail('proposal identity mismatch');
  const actualDigest = digest(proposal.content);
  if (!/^[0-9a-f]{64}$/.test(proposal.digest) || proposal.digest !== actualDigest
    || expected.digest !== actualDigest) fail('proposal digest mismatch');
  return parseBaseline(proposal.content, 'proposed baseline', true);
}

export function sealProposal({ policyPath, policyDigest, workspace, proposalPath, repository, baseSha, headSha, gitPath }) {
  validateRepository(repository);
  validateSha(baseSha, 'base SHA');
  validateSha(headSha, 'head SHA');
  if (!path.isAbsolute(workspace) || !path.isAbsolute(proposalPath) || !path.isAbsolute(gitPath)) fail('seal paths must be absolute');
  const { repositoryPath, workdir } = resolveBaselinePath(policyPath, policyDigest);
  const baselinePath = path.resolve(workspace, ...repositoryPath.split('/'));
  const workspacePrefix = path.resolve(workspace) + path.sep;
  if (!baselinePath.startsWith(workspacePrefix)) fail('baseline escapes the workspace');
  const content = fs.readFileSync(baselinePath, 'utf8');
  const candidate = parseBaseline(content, 'proposed baseline', true);
  let previousContent;
  try {
    previousContent = execFileSync(gitPath, ['show', `HEAD:${repositoryPath}`], { cwd: workspace, encoding: 'utf8', maxBuffer: MAX_BASELINE_BYTES });
  } catch {
    fail('tracked baseline is unavailable at HEAD');
  }
  if (content === previousContent) return { ready: false };
  const previous = parseBaseline(previousContent, 'HEAD baseline');
  const renameOutput = execFileSync(gitPath, ['diff', '-M', '--name-status', '-z', baseSha, 'HEAD'], {
    cwd: workspace, encoding: 'utf8', maxBuffer: MAX_BASELINE_BYTES,
  });
  assertShrink(previous, candidate, parseGitRenames(renameOutput, workdir));
  const proposal = createProposal({ repository, baseSha, headSha, baselinePath: repositoryPath, content });
  fs.writeFileSync(proposalPath, JSON.stringify(proposal), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return { ready: true, digest: proposal.digest };
}

class GitHubApi {
  constructor(apiUrl, repository, token, fetchImpl) {
    const url = new URL(apiUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) fail('invalid GitHub API URL');
    this.base = url.href.replace(/\/+$/, '');
    this.repository = validateRepository(repository).split('/').map(encodeURIComponent).join('/');
    this.token = requireValue(token, 'missing writer token');
    this.fetch = fetchImpl;
  }

  async request(method, endpoint, body, allowNotFound = false) {
    const response = await this.fetch(`${this.base}${endpoint}`, {
      method,
      redirect: 'error',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (allowNotFound && response.status === 404) return null;
    if (!response.ok) fail(`GitHub API ${method} ${endpoint.split('?')[0]} returned ${response.status}`);
    return response.status === 204 ? null : response.json();
  }

  repo(endpoint) { return `/repos/${this.repository}${endpoint}`; }
  refPath(ref, plural = false) { return `/git/${plural ? 'refs' : 'ref'}/${['heads', ...ref.split('/')].map(encodeURIComponent).join('/')}`; }

  async ref(ref) {
    const value = await this.request('GET', this.repo(this.refPath(ref)));
    return requireValue(value?.object?.sha, 'head ref response omitted its SHA');
  }

  async file(repositoryPath, revision, optional = false) {
    const encodedPath = repositoryPath.split('/').map(encodeURIComponent).join('/');
    const value = await this.request('GET', this.repo(`/contents/${encodedPath}?ref=${encodeURIComponent(revision)}`), undefined, optional);
    if (value === null) return null;
    if (value.type !== 'file') fail('baseline API response is not a file');
    if (value.encoding === 'base64' && typeof value.content === 'string' && value.content) {
      return Buffer.from(value.content.replace(/\s/g, ''), 'base64').toString('utf8');
    }
    if (!/^[0-9a-f]{40,64}$/.test(value.sha)) fail('baseline API response omitted its blob SHA');
    const blob = await this.request('GET', this.repo(`/git/blobs/${value.sha}`));
    if (blob.encoding !== 'base64' || typeof blob.content !== 'string') fail('baseline blob response is not base64');
    return Buffer.from(blob.content.replace(/\s/g, ''), 'base64').toString('utf8');
  }

  async renames(baseSha, headSha, workdir) {
    const comparison = await this.request('GET', this.repo(`/compare/${baseSha}...${headSha}?per_page=100`));
    const renames = new Map();
    for (const file of comparison.files ?? []) {
      if (file.status !== 'renamed' || typeof file.previous_filename !== 'string' || typeof file.filename !== 'string') continue;
      const from = toWorkdirPath(file.previous_filename, workdir);
      const to = toWorkdirPath(file.filename, workdir);
      if (from && to) renames.set(from, to);
    }
    return renames;
  }

  async commitBaseline({ headRef, headSha, repositoryPath, content }) {
    const headCommit = await this.request('GET', this.repo(`/git/commits/${headSha}`));
    const treeSha = requireValue(headCommit?.tree?.sha, 'head commit response omitted its tree');
    const blob = await this.request('POST', this.repo('/git/blobs'), { content, encoding: 'utf-8' });
    const blobSha = requireValue(blob?.sha, 'blob response omitted its SHA');
    const tree = await this.request('POST', this.repo('/git/trees'), {
      base_tree: treeSha,
      tree: [{ path: repositoryPath, mode: '100644', type: 'blob', sha: blobSha }],
    });
    const nextTreeSha = requireValue(tree?.sha, 'tree response omitted its SHA');
    const commit = await this.request('POST', this.repo('/git/commits'), {
      message: 'chore(slop-guard): lower baseline for fixed debt',
      tree: nextTreeSha,
      parents: [headSha],
    });
    const commitSha = requireValue(commit?.sha, 'commit response omitted its SHA');
    if (await this.ref(headRef) !== headSha) fail('head branch changed before baseline write');
    await this.request('PATCH', this.repo(this.refPath(headRef, true)), { sha: commitSha, force: false });
  }
}

export async function writeProposal({ proposal, expected, policyPath, policyDigest, headRef, apiUrl, token, fetchImpl = fetch }) {
  validateRef(headRef);
  const { repositoryPath, workdir } = resolveBaselinePath(policyPath, policyDigest);
  if (expected.path !== repositoryPath) fail('writer policy path mismatch');
  const candidate = validateProposal(proposal, expected);
  const api = new GitHubApi(apiUrl, expected.repository, token, fetchImpl);
  if (await api.ref(headRef) !== expected.headSha) fail('head branch no longer matches the analyzed commit');
  const headContent = await api.file(repositoryPath, expected.headSha);
  const baseContent = await api.file(repositoryPath, expected.baseSha, true);
  const head = parseBaseline(headContent, 'head baseline');
  const base = baseContent === null ? null : parseBaseline(baseContent, 'base baseline');
  if (proposal.content === headContent) return { changed: false };
  const renames = await api.renames(expected.baseSha, expected.headSha, workdir);
  if (base) assertRevisionShrink(base, head, renames);
  assertShrink(head, candidate, renames);
  await api.commitBaseline({ headRef, headSha: expected.headSha, repositoryPath, content: proposal.content });
  return { changed: true };
}

function environmentIdentity() {
  return {
    repository: requireValue(process.env.SLOP_REPOSITORY, 'missing repository identity'),
    baseSha: requireValue(process.env.SLOP_BASE_SHA, 'missing base SHA'),
    headSha: requireValue(process.env.SLOP_HEAD_SHA, 'missing head SHA'),
  };
}

export async function main(selectedMode) {
  const mode = selectedMode ?? process.argv[2];
  const policyPath = requireValue(process.env.SLOP_POLICY, 'missing policy path');
  const policyDigest = requireValue(process.env.SLOP_POLICY_DIGEST, 'missing policy digest');
  const proposalPath = requireValue(process.env.SLOP_PROPOSAL, 'missing proposal path');
  const identity = environmentIdentity();
  if (mode === 'seal') {
    const result = sealProposal({
      policyPath,
      policyDigest,
      proposalPath,
      ...identity,
      workspace: requireValue(process.env.SLOP_WORKSPACE, 'missing workspace'),
      gitPath: requireValue(process.env.SLOP_GIT, 'missing git path'),
    });
    fs.appendFileSync(requireValue(process.env.GITHUB_OUTPUT, 'missing step output'),
      result.ready ? `ready=true\ndigest=${result.digest}\npath=${proposalPath}\n` : 'ready=false\n');
    if (!result.ready) console.log('baseline already minimal');
    return;
  }
  if (mode === 'write') {
    const proposal = JSON.parse(readBoundedRegularFile(proposalPath, MAX_PROPOSAL_BYTES, 'proposal'));
    const { repositoryPath } = resolveBaselinePath(policyPath, policyDigest);
    const result = await writeProposal({
      proposal,
      policyPath,
      policyDigest,
      headRef: requireValue(process.env.SLOP_HEAD_REF, 'missing head ref'),
      apiUrl: requireValue(process.env.SLOP_API_URL, 'missing API URL'),
      token: process.env.GH_TOKEN,
      expected: {
        ...identity,
        path: repositoryPath,
        digest: requireValue(process.env.SLOP_EXPECTED_DIGEST, 'missing proposal digest'),
      },
    });
    console.log(result.changed ? `baseline lowered on ${process.env.SLOP_HEAD_REF}` : 'baseline already minimal');
    return;
  }
  fail('expected seal or write mode');
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) main().catch((error) => {
  console.error(`slop-guard baseline writer: ${error.message}`);
  process.exitCode = 1;
});
