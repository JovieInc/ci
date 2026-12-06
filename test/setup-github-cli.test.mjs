import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const installer = fileURLToPath(new URL('../actions/setup-github-cli/install.sh', import.meta.url));
const registry = JSON.parse(readFileSync(new URL('../canon/tooling.json', import.meta.url), 'utf8'));
const { declaredVersion, pinSource } = registry.entries.find(entry => entry.id === 'cli:gh').runtime;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'jovie-gh-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const commands = join(root, 'commands');
  mkdirSync(bin);
  mkdirSync(commands);
  const run = () => spawnSync('bash', [installer, bin], {
    encoding: 'utf8',
    env: { ...process.env, PATH: commands + ':' + process.env.PATH },
  });
  return { bin, commands, run };
}

function shellFile(path, lines) {
  writeFileSync(path, ['#!/usr/bin/env bash', ...lines, ''].join('\n'), { mode: 0o755 });
}

test('uses the registered pin and keeps a working installation without downloading', t => {
  assert.equal(pinSource, 'actions/setup-github-cli/install.sh');
  const { bin, commands, run } = fixture(t);
  shellFile(join(bin, 'gh'), [
    'if [ "$1" = --version ]; then',
    '  echo "gh version ' + declaredVersion + ' (fixture)"',
    'else',
    '  echo "  --slurp   Aggregate pages"',
    'fi',
  ]);
  shellFile(join(commands, 'curl'), ['exit 42']);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /is ready/);
});

test('rejects a corrupt release and preserves the previous executable', t => {
  const { bin, commands, run } = fixture(t);
  const target = join(bin, 'gh');
  shellFile(target, ['echo "gh version 2.46.0"']);
  const previous = readFileSync(target, 'utf8');
  shellFile(join(commands, 'curl'), [
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = --output ]; then',
    '    echo "corrupt release" > "$2"',
    '    exit 0',
    '  fi',
    '  shift',
    'done',
    'exit 1',
  ]);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release checksum mismatch/);
  assert.equal(readFileSync(target, 'utf8'), previous);
});
