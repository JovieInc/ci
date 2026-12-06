// knip and jscpd adapters. Both return { key: number } with deterministic key order.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ACTION_DIR = import.meta.dirname;
const NPX = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npx.cmd' : 'npx');
const PACKAGE_RUNNER = path.join(ACTION_DIR, 'package-runner.mjs');
const TRUSTED_NPM_CONFIG = path.join(ACTION_DIR, 'trusted.npmrc');
const TRUSTED_NPM_REGISTRY = 'https://registry.npmjs.org/';
const EXACT_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const BIN_NAME = /^[a-zA-Z0-9._-]+$/;
let npmCache;

function execute(file, args, options) {
  try {
    return execFileSync(file, args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  } catch (e) {
    if (e.stdout) return e.stdout; // both tools exit non-zero when they find issues
    throw e;
  }
}

export function run(cmd, args, cwd) {
  return execute(cmd[0], [...cmd.slice(1), ...args], { cwd });
}

// Resolve centrally pinned analyzers outside the consumer checkout. The private cache and
// action-owned npm configuration keep project .npmrc files, package-manager environment, and
// consumer-local binaries out of the executable selection path.
export function createPackageLaunch(spec, bin, args, cwd, cache) {
  if (!EXACT_PACKAGE.test(spec)) throw new Error(`slop-guard: analyzer package must use an exact version: ${spec}`);
  if (!BIN_NAME.test(bin)) throw new Error(`slop-guard: invalid analyzer binary name: ${bin}`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)));
  Object.assign(env, { INIT_CWD: ACTION_DIR, PWD: ACTION_DIR, SLOP_GUARD_NPM_CACHE: cache });
  return {
    file: NPX,
    args: [
      '--yes',
      '--ignore-scripts',
      '--registry', TRUSTED_NPM_REGISTRY,
      '--userconfig', TRUSTED_NPM_CONFIG,
      '--globalconfig', path.join(ACTION_DIR, 'trusted-global.npmrc'),
      '--cache', cache,
      '--package', spec,
      '--', process.execPath, PACKAGE_RUNNER, bin, path.resolve(cwd), ...args,
    ],
    options: { cwd: ACTION_DIR, env },
  };
}

export function runPackage(spec, bin, args, cwd) {
  npmCache ??= fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'slop-guard-npm-'));
  const launch = createPackageLaunch(spec, bin, args, cwd, npmCache);
  return execute(launch.file, launch.args, launch.options);
}

export function knip(config, cwd) {
  const args = ['--reporter', 'json', ...(config.knipArgs ?? [])];
  const output = config.knipPackage
    ? runPackage(config.knipPackage, 'knip', args, cwd)
    : run(config.knipCommand ?? ['pnpm', 'exec', 'knip'], args, cwd);
  const out = JSON.parse(output);
  const skip = new Set(config.knipIgnoreCategories ?? ['dependencies', 'devDependencies', 'binaries', 'unlisted', 'optionalPeerDependencies', 'owners']);
  const res = {};
  for (const i of out.issues ?? []) for (const [cat, v] of Object.entries(i)) if (Array.isArray(v) && v.length && !skip.has(cat)) res[`${i.file}:${cat}`] = v.length;
  return sortKeys(res);
}

// Per-file duplicated line count = size of the union of line ranges the file has inside any clone,
// so overlapping clones and which side jscpd reports first never change the number.
export function jscpd(config, cwd, root) {
  const j = config.jscpd ?? {};
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'jscpd-'));
  const args = [...(j.paths ?? config.roots), '--config', config.jscpdConfig, '--reporters', 'json', '--output', dir, '--silent', '--absolute', '--min-lines', String(j.minLines ?? 8), '--min-tokens', String(j.minTokens ?? 70), '--ignore', (j.ignore ?? ['**/node_modules/**', '**/*.test.*', '**/tests/**']).join(',')];
  if (config.jscpdPackage) runPackage(config.jscpdPackage, 'jscpd', args, cwd);
  else run(config.jscpdCommand ?? ['pnpm', 'exec', 'jscpd'], args, cwd);
  const file = path.join(dir, 'jscpd-report.json');
  if (!fs.existsSync(file)) throw new Error('slop-guard: jscpd produced no report (is jscpd installed for this repo?)');
  const lines = new Map();
  for (const d of JSON.parse(fs.readFileSync(file, 'utf8')).duplicates ?? []) {
    for (const side of [d.firstFile, d.secondFile]) {
      const from = side.startLoc?.line ?? side.start, to = side.endLoc?.line ?? side.end;
      const rel = path.relative(root, path.resolve(cwd, side.name)).split(path.sep).join('/');
      const set = lines.get(rel) ?? new Set();
      for (let n = from; n <= to; n++) set.add(n);
      lines.set(rel, set);
    }
  }
  return sortKeys(Object.fromEntries([...lines].map(([k, v]) => [k, v.size])));
}

export const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
