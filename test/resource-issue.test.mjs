import assert from 'node:assert/strict';
import test from 'node:test';
import { issueBody, scanVerdict } from '../scripts/resource-issue.mjs';

test('only complete resource inventories can report a clean scan', () => {
  assert.equal(scanVerdict({ findings: [], skipped: [] }), 'clean');
  assert.equal(scanVerdict({ findings: [{}], skipped: [] }), 'findings');
  assert.equal(scanVerdict({ findings: [] }), 'incomplete');
  const report = { findings: [], skipped: ['provider unavailable'] };
  assert.equal(scanVerdict(report), 'incomplete');
  assert.match(issueBody(report), /incomplete[\s\S]+provider unavailable/);
});
