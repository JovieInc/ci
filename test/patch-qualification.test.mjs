import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { qualify, verifyCandidate, workdir } from '../scripts/patch-qualification.mjs';
import { qualificationSchema, qualifierProvenance, verifyQualificationRun } from '../scripts/patch-qualification-evidence.mjs';

function fixture(t, nested, documentation = false) {
  const home = mkdtempSync(join(tmpdir(), 'patch-qualification-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'repo');
  const dir = nested ? join(root, 'apps', 'example') : root;
  const output = join(home, 'output');
  mkdirSync(join(dir, 'patches'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C',root,...args], { encoding: 'utf8' }).trim();
  const manifest = (v) => JSON.stringify({ dependencies: { example: v }, pnpm: { patchedDependencies: { ['example@'+v]:'patches/example@'+v+'.patch' } } });
  writeFileSync(join(dir,'package.json'),manifest('1.0.0'));
  writeFileSync(join(dir,'pnpm-lock.yaml'),"lockfileVersion: '9.0'\nimporters:\n  .: {}\n");
  writeFileSync(join(dir,'patches/example@1.0.0.patch'),'patch fixture');
  const verificationMarker = join(home, 'verification-ran');
  if (!nested) writeFileSync(join(root, 'verify.mjs'),
    "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('../verification-ran', import.meta.url), 'yes');\n");
  if (documentation) {
    const patch = 'apps/example/patches/example@1.0.0.patch';
    const config = { schemaVersion: 1, repository: 'owner/repo', entrypoints: ['README.md'],
      output: 'docs/source.md', sources: [{ path: patch, purpose: 'patch' }, { path: 'README.md', purpose: 'other' }], imports: [] };
    writeFileSync(join(root, 'repository-docs.json'), JSON.stringify(config, null, 2) + '\n');
    writeFileSync(join(root, 'README.md'), 'fixture');
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts/repository_docs.py'), readFileSync(new URL('../scripts/repository_docs.py', import.meta.url)));
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs/source.md'), 'pending projection');
  }
  git('init','-q'); git('config','user.email','test@example.invalid'); git('config','user.name','fixture');
  git('add','.'); git('commit','-qm','initial');
  if (documentation) {
    const trusted = git('rev-parse','HEAD');
    execFileSync('python3', ['-I', '-B', join(root, 'scripts/repository_docs.py'), '--root', root,
      '--write', '--trusted-revision', trusted]);
    git('add','.'); git('commit','-qm','generated documentation');
  }
  const base = git('rev-parse','HEAD');
  writeFileSync(join(dir,'package.json'),manifest('1.0.1'));
  writeFileSync(join(dir,'pnpm-lock.yaml'),"lockfileVersion: '9.0'\nimporters:\n  .: {}\npackages:\n  example@1.0.1: {}\n");
  renameSync(join(dir,'patches/example@1.0.0.patch'),join(dir,'patches/example@1.0.1.patch'));
  const receipt={ state:'eligible',name:'example',from:'1.0.0',to:'1.0.1',frozenInstall:true,failure:'' };
  return {root,dir,output,receipt,base,repo:'owner/repo',runId:'101',attempt:'2',verificationMarker,qualifierSha:'a'.repeat(40)};
}

for (const nested of [false,true]) test('bundles the exact '+(nested?'nested':'root')+' scope and receipt', t => {
  const f=fixture(t,nested); qualify(f);
  const record=JSON.parse(readFileSync(join(f.output,'receipt.json')));
  assert.equal(record.stage,'qualified');
  assert.equal(record.schema, qualificationSchema);
  assert.deepEqual(record.qualifier, qualifierProvenance(f.qualifierSha));
  assert.equal(record.directory,nested?'apps/example':'.');
  assert.equal(record.base,f.base);
  const diff=readFileSync(join(f.output,'candidate.patch'));
  assert.equal(record.diffSha256,createHash('sha256').update(diff).digest('hex'));
  assert.match(diff.toString(),/pnpm-lock.yaml/);
});

test('publication checks qualifier provenance against GitHub run metadata and the approved pin', async () => {
  const trusted = { repo: 'owner/repo', base: 'a'.repeat(40), runId: '101', attempt: '2', approvedSha: 'b'.repeat(40) };
  const qualifier = qualifierProvenance(trusted.approvedSha);
  const receipt = { schema: qualificationSchema, stage: 'qualified', qualifier,
    repo: trusted.repo, base: trusted.base, runId: trusted.runId, attempt: trusted.attempt };
  const remote = { id: 101, run_attempt: 2, repository: { full_name: trusted.repo }, head_sha: trusted.base,
    referenced_workflows: [{ path: `${qualifier.repository}/${qualifier.workflowPath}@${qualifier.sha}`, sha: qualifier.sha }] };
  const fetchImpl = async () => Response.json(remote);
  await verifyQualificationRun(receipt, { ...trusted, fetchImpl });
  await assert.rejects(verifyQualificationRun({ ...receipt, qualifier: undefined }, { ...trusted, fetchImpl }), /trusted context/);
  remote.referenced_workflows[0].sha = 'c'.repeat(40);
  await assert.rejects(verifyQualificationRun(receipt, { ...trusted, fetchImpl }), /does not authenticate/);
});

test('rejects conflict, stale base, and unrelated writes without creating a candidate', t => {
  const f=fixture(t,true);
  assert.throws(()=>qualify({...f,base:'f'.repeat(40)}),/base differ/);
  assert.throws(()=>qualify({...f,receipt:{...f.receipt,frozenInstall:false}}),/frozen/);
  writeFileSync(join(f.root,'unrelated'),'wrong');
  assert.throws(()=>qualify(f),/outside/);
});
test('rejects escapes and symlinked working directories', t => {
  const f=fixture(t,true);
  assert.equal(workdir(f.root,'apps/example'),f.dir);
  symlinkSync(f.dir,join(f.root,'linked'));
  for (const path of ['..', f.dir, 'linked', 'apps/../apps/example']) assert.throws(()=>workdir(f.root,path));
});

test('runs trusted consumer verification without materializing an artifact', t => {
  const f = fixture(t, false);
  verifyCandidate({ ...f, verifyScript: 'verify.mjs' });
  assert.equal(readFileSync(f.verificationMarker, 'utf8'), 'yes');
  assert.equal(existsSync(f.output), false);
});
test('qualification records prior verification without executing consumer code', t => {
  const f = fixture(t, false);
  qualify({ ...f, verifiedScript: 'verify.mjs' });
  const record = JSON.parse(readFileSync(join(f.output, 'receipt.json')));
  assert.equal(record.checks.consumerVerificationScript, 'verify.mjs');
  assert.equal(existsSync(f.verificationMarker), false);
});
test('isolates verification and artifact materialization in separate jobs', () => {
  const workflow = readFileSync(new URL('../.github/workflows/patched-dependency-updates.yml', import.meta.url), 'utf8');
  const verifyJob = workflow.slice(workflow.indexOf('\n  verify:'), workflow.indexOf('\n  qualify:'));
  const qualifyJob = workflow.slice(workflow.indexOf('\n  qualify:'), workflow.indexOf('\n  result:'));
  assert.match(verifyJob, /patch-qualification\.mjs verify/);
  assert.doesNotMatch(verifyJob, /upload-artifact/);
  assert.match(qualifyJob, /needs: \[discover, verify\]/);
  assert.match(qualifyJob, /patch-qualification\.mjs qualify/);
  assert.doesNotMatch(qualifyJob, /VERIFY_SCRIPT:/);
});

test('renews only the trusted versioned patch source and proves the regenerated projection', t => {
  const f = fixture(t, true, true);
  const registry = join(f.root, 'repository-docs.json');
  const before = JSON.parse(readFileSync(registry));
  qualify({ ...f, documentation: true });
  const expected = structuredClone(before);
  expected.sources[0].path = 'apps/example/patches/example@1.0.1.patch';
  assert.deepEqual(JSON.parse(readFileSync(registry)), expected);
  const diff = readFileSync(join(f.output, 'candidate.patch'), 'utf8');
  assert.match(diff, /repository-docs\.json/);
  assert.match(diff, /docs\/source\.md/);
});
test('rejects an unrelated documentation registry change before generating the artifact', t => {
  const f = fixture(t, true, true);
  const registry = join(f.root, 'repository-docs.json');
  const config = JSON.parse(readFileSync(registry));
  config.output = 'wrong.md';
  writeFileSync(registry, JSON.stringify(config));
  assert.throws(() => qualify({ ...f, documentation: true }), /configuration changed/);
});
