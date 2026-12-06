#!/usr/bin/env node
// Run an npm-exec package binary from the isolated slop-guard cache while preserving the
// consumer checkout as the analyzer's working directory.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [bin, requestedCwd, ...args] = process.argv.slice(2);
const cacheInput = process.env.SLOP_GUARD_NPM_CACHE;
if (!bin || !requestedCwd || !cacheInput) throw new Error('slop-guard: incomplete analyzer launch');

const cache = fs.realpathSync(cacheInput);
const cwd = fs.realpathSync(requestedCwd);
const names = process.platform === 'win32' ? [`${bin}.cmd`, `${bin}.exe`, bin] : [bin];
let executable;
for (const entry of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
  for (const name of names) {
    const candidate = path.resolve(entry, name);
    try {
      const resolved = fs.realpathSync(candidate);
      const relative = path.relative(cache, resolved);
      if (relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        executable = candidate;
        break;
      }
    } catch {
      // Ignore absent PATH entries and continue to the npm-exec cache binary.
    }
  }
  if (executable) break;
}
if (!executable) throw new Error(`slop-guard: npm did not provide the ${bin} binary from its isolated cache`);

const result = spawnSync(executable, args, {
  cwd,
  encoding: 'utf8',
  env: { ...process.env, INIT_CWD: cwd, PWD: cwd },
  maxBuffer: 1 << 28,
  stdio: ['ignore', 'pipe', 'pipe'],
});
if (result.error) throw result.error;
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
process.exitCode = result.status ?? 1;
