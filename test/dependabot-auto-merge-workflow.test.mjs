import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflow = readFileSync(new URL('../.github/workflows/dependabot-auto-merge.yml', import.meta.url), 'utf8');

test('dependabot lane: runner is a consumer input defaulting to GitHub-hosted', () => {
  assert.match(workflow, /\n      runs-on:\n[\s\S]*?default: '"ubuntu-24\.04"'/);
  assert.match(workflow, /\n    runs-on: \$\{\{ fromJSON\(inputs\.runs-on\) \}\}\n/);
  assert.doesNotMatch(workflow, /\n    runs-on: ubuntu-/);
});

test('dependabot lane: a requested auto-merge that cannot be armed fails the job', () => {
  const arm = workflow.slice(workflow.indexOf('- name: Arm auto-merge on green'), workflow.indexOf('- name: Hold major upgrades'));
  assert.match(arm, /if ! gh pr merge --auto/);
  assert.match(arm, /::error::auto-merge could not be armed/);
  assert.match(arm, /exit 1/);
  assert.doesNotMatch(arm, /\|\| echo "::warning::/);
});
