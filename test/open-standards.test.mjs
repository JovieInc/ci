import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, entryGaps, loadRegistry, preflight, standardsFor, validateRegistry } from '../scripts/open-standards.mjs';

const reg = loadRegistry();

test('registry is valid: every adopted standard has 2+ frontier labs with evidence', () => {
  assert.deepEqual(validateRegistry(reg), []);
  for (const s of reg.standards.filter((x) => x.status === 'adopted')) assert.ok(new Set(s.labs.map((l) => l.lab)).size >= 2, s.id);
});
test('first registry covers the agent areas Tim named', () => {
  for (const id of ['mcp', 'mcp-apps', 'agent-skills', 'agents-md', 'a2a']) assert.equal(reg.standards.find((s) => s.id === id)?.status, 'adopted', id);
  assert.equal(standardsFor('agent-commerce', reg).contested.length, 2);
});
test('decide: build on adopted, adapter on contested, free elsewhere', () => {
  assert.equal(decide({ area: 'agent-tools' }, reg), 'build-on');
  assert.equal(decide({ area: 'agent-commerce' }, reg), 'adapter');
  assert.equal(decide({ area: 'internal-data', ownProtocol: true }, reg), 'free');
  assert.equal(decide({ area: 'agent-payments', ownProtocol: true }, reg), 'free');
});
test('deliberate red: own protocol where a standard exists is a violation unless recorded', () => {
  assert.equal(decide({ area: 'agent-ui', ownProtocol: true }, reg), 'violation');
  assert.equal(decide({ area: 'agent-commerce', ownProtocol: true }, reg), 'violation');
  assert.equal(decide({ area: 'agent-tools', ownProtocol: true, exception: true }, reg), 'exception');
});
test('deliberate red: one-lab adopted entry and unknown lab are caught', () => {
  const g = entryGaps({ id: 'x', name: 'X', area: 'agent-tools', status: 'adopted', buildOn: 'Build all agent tools on X.', labs: [{ lab: 'Nobody', evidence: 'https://e.com' }] }, reg).join();
  assert.match(g, /adopted needs 2/);
  assert.match(g, /not in frontierLabs/);
});
test('pre-flight prints what to build on and flags a violation', () => {
  const ok = preflight('agent-tools', false, reg);
  assert.equal(ok.verdict, 'build-on');
  assert.match(ok.text, /mcp/);
  assert.match(preflight('agent-tools', true, reg).text, /recorded exception/);
});
