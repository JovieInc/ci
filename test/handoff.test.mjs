import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { checkHandoff, extractHandoff } from '../lib/handoff.mjs';

const good = `Some issue text a person wrote.

## Handoff v1
- Goal: keep agents shipping when Claude usage runs out
- Owner: codex
- Next: run the drill scorecard
- Trigger: 2026-12-06T23:30Z
- Updated: 2026-12-05T23:40Z by claude
### State
- canon written: done
- drill: in flight
### Open PRs
jovieinc/ci#73 (claude/x): waits on CI
### Rules
"PRs merge on green"
### Decisions
Linear holds the handoff because every agent can read it.

## Unrelated section
not part of the handoff
`;

test('a complete handoff passes and stops at the next h2', () => {
  assert.deepEqual(checkHandoff(good), []);
  assert.ok(!extractHandoff(good).includes('Unrelated'));
});

// Deliberate red: shapes that leave the next agent guessing.
test('missing section, empty field, bad owner and placeholder all fail', () => {
  assert.deepEqual(checkHandoff('no handoff here'), ['missing "## Handoff v1" section']);
  const broken = good
    .replace('- Next: run the drill scorecard', '- Next: TBD')
    .replace('- Owner: codex', '- Owner: whoever')
    .replace(/### Rules\n"PRs merge on green"\n/, '');
  const problems = checkHandoff(broken);
  assert.ok(problems.includes('"Next" is empty'), problems.join('; '));
  assert.ok(problems.some((p) => p.startsWith('Owner "whoever"')), problems.join('; '));
  assert.ok(problems.includes('missing "### Rules" section'), problems.join('; '));
});

test('empty sections must say none', () => {
  const p = checkHandoff(good.replace('jovieinc/ci#73 (claude/x): waits on CI', ''));
  assert.ok(p.includes('"### Open PRs" is empty (write "none")'), p.join('; '));
});

test('secrets and oversize handoffs fail', () => {
  const leaked = good.replace('waits on CI', 'token: ghp_abcdefghijklmnopqrstuvwxyz0123');
  assert.ok(checkHandoff(leaked).includes('looks like it holds a secret or token'));
  const big = good.replace('### Decisions\n', `### Decisions\n${'x'.repeat(9000)}\n`);
  assert.ok(checkHandoff(big).some((p) => p.includes('over the 8192 byte limit')));
});

test('cli exits 1 on problems and 0 when resumable', () => {
  const bin = new URL('../lib/handoff.mjs', import.meta.url).pathname;
  assert.equal(spawnSync('node', [bin, 'check', '-'], { input: good }).status, 0);
  const bad = spawnSync('node', [bin, 'check', '-'], { input: 'nothing', encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /missing "## Handoff v1"/);
});

// Deliberate red before the fix: Linear rewrites "- " bullets as "* " and adds
// blank lines after headings, which the first checker rejected.
test('a handoff as Linear stores it still passes', () => {
  const linear = good
    .replace(/^- /gm, '* ')
    .replace(/^(###? .*)$/gm, '$1\n');
  assert.deepEqual(checkHandoff(linear), []);
});

test('a handoff saved with Windows line endings still passes', async () => {
  const { checkHandoff } = await import('../lib/handoff.mjs');
  const text = [
    '## Handoff v1',
    '- Goal: ship it',
    '- Owner: codex',
    '- Next: open the PR',
    '- Trigger: now',
    '- Updated: 2026-12-05T23:40Z by claude',
    '### State', 'started', '### Open PRs', 'none', '### Rules', 'none', '### Decisions', 'none', '',
  ].join('\r\n');
  assert.deepEqual(checkHandoff(text), []);
});
