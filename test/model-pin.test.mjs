import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile, pinsIn, scannable, violations, tighten, retiredIn, run, name, POLICY } from '../guards/plugins/model-pin.mjs';

const p = compile(JSON.parse(readFileSync(POLICY, 'utf8')));

test('model-pin: versioned ids count, family aliases and CLI aliases do not', () => {
  for (const id of ['claude-opus-5-5', 'anthropic/claude-sonnet-5.5', 'claude-haiku-4-5-20251001', 'gpt-6.1-sol', 'gpt-4o-mini',
    'zai/glm-5.3-flash', 'grok-4.7', 'kimi-k3.1-pro', 'deepseek-v4.1-flash-1017', 'gemini-2.5-flash-image', 'llama-3.3-70b-instruct-fp8-fast']) {
    assert.equal(pinsIn(`model: '${id}'`, p), 1, id);
  }
  for (const alias of ['opus', 'sonnet', 'anthropic:opus@latest', 'openai:sol@latest', 'codex-sol', 'gpt-oss-120b', 'typesafe-ai/jev']) {
    assert.equal(pinsIn(`model: '${alias}'`, p), 0, alias);
  }
  assert.equal(pinsIn('a claude-opus-5-5 b gpt-6.1-sol c', p), 2);
});

test('model-pin: maps, tests, docs and evals are not scanned', () => {
  assert.equal(scannable('apps/web/lib/ai.ts', p), true);
  assert.equal(scannable('ops/registry/capacity.json', p, ['ops/registry/capacity.json']), false);
  for (const f of ['apps/web/tests/a.ts', 'x/__tests__/a.ts', 'a.test.mjs', 'docs/a.json', 'README.md', 'apps/summer/evals/cases.json', 'pnpm-lock.yaml', 'fixtures/a.json']) {
    assert.equal(scannable(f, p), false, f);
  }
});

test('model-pin: ratchet fails only on new or worse files and only shrinks', () => {
  assert.deepEqual(violations({ a: 2, b: 1 }, { a: 2 }).length, 1);
  assert.match(violations({ a: 3 }, { a: 2 })[0], /3 hard-coded model ids, 2 allowed/);
  assert.deepEqual(tighten({ a: 1 }, { a: 2, b: 4 }), { a: 1 });
});

test(`${name}: run warns without a baseline, then holds the line`, async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'model-pin-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(join(d, 'ops'));
  writeFileSync(join(d, 'ops/map.json'), '{"opus": "claude-opus-5-5"}\n');
  writeFileSync(join(d, 'app.ts'), "const m = 'claude-opus-5-5';\n");
  git('add', '-A');
  let r = await run({ cwd: d });
  assert.equal(r.fails.length, 0);
  assert.match(r.warnings[0], /no baseline; 2 hard-coded/);
  mkdirSync(join(d, '.company-guards'));
  writeFileSync(join(d, '.company-guards/model-pin-baseline.json'), JSON.stringify({ maps: ['ops/map.json'], files: {} }));
  r = await run({ cwd: d });
  assert.equal(r.fails.length, 1);
  await run({ cwd: d, update: true });
  assert.deepEqual(JSON.parse(readFileSync(join(d, '.company-guards/model-pin-baseline.json'), 'utf8')).files, {});
  // a baseline that names its maps but no files yet bootstraps today's pins once
  writeFileSync(join(d, '.company-guards/model-pin-baseline.json'), JSON.stringify({ maps: ['ops/map.json'] }));
  await run({ cwd: d, update: true });
  assert.deepEqual(JSON.parse(readFileSync(join(d, '.company-guards/model-pin-baseline.json'), 'utf8')).files, { 'app.ts': 1 });
  writeFileSync(join(d, '.company-guards/model-pin-baseline.json'), JSON.stringify({ maps: ['ops/map.json'], files: { 'app.ts': 1 } }));
  r = await run({ cwd: d });
  assert.equal(r.fails.length, 0);
  writeFileSync(join(d, 'app.ts'), "const m = 'opus';\n");
  r = await run({ cwd: d, update: true });
  assert.deepEqual(JSON.parse(readFileSync(join(d, '.company-guards/model-pin-baseline.json'), 'utf8')), { maps: ['ops/map.json'], files: {} });
});

test('model-pin: retired ids are read from any `retired` key in a map', () => {
  const doc = { families: { a: { retired: ['@cf/x/old-1'] } }, retired: [{ id: '@cf/zai-org/glm-5.3-flash', retiredOn: '2026-11-20' }] };
  assert.deepEqual([...retiredIn(doc)], [['@cf/x/old-1', ''], ['@cf/zai-org/glm-5.3-flash', '2026-11-20']]);
});

test(`${name}: a retired id fails anywhere it is scanned, with no allowance`, async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'model-pin-retired-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(join(d, 'ops'));
  mkdirSync(join(d, '.company-guards'));
  writeFileSync(join(d, 'ops/map.json'), JSON.stringify({ retired: [{ id: '@cf/zai-org/glm-5.3-flash', retiredOn: '2026-11-20' }] }));
  writeFileSync(join(d, 'swarm.yml'), "models: ${{ vars.M || '@cf/zai-org/glm-5.3-flash' }}\n");
  writeFileSync(join(d, 'live.ts'), "const m = '@cf/zai-org/glm-5.3-flash-2';\n");
  writeFileSync(join(d, 'call.ts'), "fetch('/ai/run/@cf/zai-org/glm-5.3-flash');\n");
  writeFileSync(join(d, 'a.test.ts'), "expect('@cf/zai-org/glm-5.3-flash').toBeRetired();\n");
  writeFileSync(join(d, '.company-guards/model-pin-baseline.json'), JSON.stringify({ maps: ['ops/map.json'], files: { 'swarm.yml': 1, 'live.ts': 1, 'call.ts': 1 } }));
  git('add', '-A');
  let r = await run({ cwd: d });
  assert.deepEqual(r.fails.map((f) => f.split(':')[0]), ['call.ts', 'swarm.yml']);
  assert.match(r.fails[1], /^swarm\.yml: names @cf\/zai-org\/glm-5\.3-flash, which its provider retired on 2026-11-20/);
  r = await run({ cwd: d, update: true });
  assert.equal(r.fails.length, 2, '--update never grandfathers a retired id');
  writeFileSync(join(d, 'call.ts'), "fetch('/ai/run/@cf/deepseek-ai/deepseek-v4.1-flash-1017');\n");
  writeFileSync(join(d, 'swarm.yml'), "models: ${{ vars.M || '@cf/deepseek-ai/deepseek-v4.1-flash-1017' }}\n");
  r = await run({ cwd: d });
  assert.equal(r.fails.length, 0);
});
