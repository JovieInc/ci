import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pnpmMapping } from '../guards/lib/lockfile.mjs';
import { qualificationSchema, qualifierProvenance } from './patch-qualification-evidence.mjs';

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { maxBuffer: 64 * 1024 * 1024 });
const sha = /^[0-9a-f]{40}$/;
const json = path => JSON.parse(readFileSync(path));
const tracked = (root, revision, file) => git(root, 'show', revision + ':' + file).toString();

export function workdir(root, input) {
  if (!input || isAbsolute(input) || input.split(/[\\/]/).includes('..') || /[\r\n\0]/.test(input))
    throw Error('Working directory must be relative to the consumer checkout');
  const absolute = resolve(root, input);
  if (realpathSync(absolute) !== absolute || !lstatSync(absolute).isDirectory()) throw Error('Invalid or linked workspace directory');
  return absolute;
}

// All bytes in the diff are bounded to the package's existing lock scope.
// A publication job must validate the immutable run, base, target and receipt
// again before applying this candidate. This read-only workflow publishes no PR.
function candidateContext({ root, dir, receipt, base, documentation = false }) {
  if (!sha.test(base) || git(root, 'rev-parse', 'HEAD').toString().trim() !== base)
    throw Error('Consumer checkout and candidate base differ');
  if (receipt.state !== 'eligible' || receipt.frozenInstall !== true || receipt.failure)
    throw Error('Patch applicability and frozen installation must succeed before accepting the diff');
  const relativeDir = relative(root, dir);
  const lock = join(relativeDir, 'pnpm-lock.yaml');
  const manifest = join(relativeDir, 'package.json');
  const old = JSON.parse(tracked(root, base, manifest));
  const spec = receipt.name + '@' + receipt.from;
  const oldPatch = old.pnpm?.patchedDependencies?.[spec];
  if (typeof oldPatch !== 'string') throw Error('Patch missing from trusted base');
  const newPatch = join(relativeDir, 'patches', receipt.name.replace('/', '__') + '@' + receipt.to + '.patch');
  const allowed = new Set([lock, manifest, join(relativeDir, oldPatch), newPatch]);
  const baseLock = pnpmMapping(tracked(root, base, lock));
  for (const importer of Object.keys(baseLock.importers ?? {})) allowed.add(join(relativeDir, importer, 'package.json'));
  const docOutput = documentation ? JSON.parse(tracked(root, base, 'repository-docs.json')).output : null;
  const inputDigest = () => createHash('sha256')
    .update(git(root, 'diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--', '.', ...(docOutput ? [':(exclude,literal)' + docOutput] : [])))
    .update(readFileSync(resolve(root, newPatch))).digest('hex');
  return { relativeDir, lock, manifest, oldPatch, newPatch, allowed, inputDigest };
}

// Consumer verification runs in a dedicated workflow job. Its runner never
// materializes or uploads the qualified artifact produced by a later job.
export function verifyCandidate({ root, dir, receipt, base, verifyScript }) {
  if (!verifyScript) throw Error('Verification script is required');
  const { relativeDir, inputDigest } = candidateContext({ root, dir, receipt, base });
  const script = join(relativeDir, verifyScript);
  if (!verifyScript.endsWith('.mjs') || isAbsolute(verifyScript) || verifyScript.split(/[\\/]/).includes('..') ||
      !git(root, 'show', base + ':' + script).equals(readFileSync(resolve(root, script))) ||
      realpathSync(resolve(root, script)) !== resolve(root, script))
    throw Error('Verification script must be unchanged consumer source');
  const qualifiedInputs = inputDigest();
  execFileSync(process.execPath, [resolve(root, script)], { cwd: dir, stdio: 'inherit' });
  if (qualifiedInputs !== inputDigest()) throw Error('Verification script modified the frozen candidate');
}

export function qualify({ root, dir, receipt, base, runId, attempt, repo, output, documentation, verifiedScript, qualifierSha }) {
  const qualifier = qualifierProvenance(qualifierSha);
  const { relativeDir, lock, manifest, oldPatch, newPatch, allowed, inputDigest } =
    candidateContext({ root, dir, receipt, base, documentation });
  let qualifiedInputs = inputDigest();
  if (documentation) {
    const config = JSON.parse(tracked(root, base, 'repository-docs.json'));
    const configPath = resolve(root, 'repository-docs.json');
    const script = resolve(root, 'scripts/repository_docs.py');
    if (!git(root, 'show', base + ':repository-docs.json').equals(readFileSync(configPath)) ||
        !git(root, 'show', base + ':scripts/repository_docs.py').equals(readFileSync(script)))
      throw Error('Documentation generator or configuration changed');
    const oldSource = join(relativeDir, oldPatch);
    const matching = config.sources.filter(source => source.path === oldSource);
    if (matching.length) {
      if (config.sources.some(source => source.path === newPatch)) throw Error('New patch path already has a documentation source');
      for (const source of matching) source.path = newPatch;
      writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
      allowed.add('repository-docs.json');
      qualifiedInputs = inputDigest();
    }
    execFileSync('python3', ['-I', '-B', script, '--root', root, '--write', '--trusted-revision', base], { stdio: 'inherit' });
    execFileSync('python3', ['-I', '-B', script, '--root', root], { stdio: 'inherit' });
    allowed.add(config.output);
  }
  if (qualifiedInputs !== inputDigest()) throw Error('Qualification or documentation script modified the frozen candidate');
  const modified = git(root, 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', 'HEAD').toString().split('\0').filter(Boolean);
  const extra = git(root, 'ls-files', '--others', '--exclude-standard', '-z').toString().split('\0').filter(Boolean);
  if (!extra.includes(newPatch) || !modified.includes(lock) || !modified.includes(manifest) ||
      !modified.includes(join(relativeDir, oldPatch)) || [...modified, ...extra].some(file => !allowed.has(file)))
    throw Error('Candidate changes are incomplete or outside its verified package scope');
  for (const file of extra) {
    if (!lstatSync(resolve(root, file)).isFile() || realpathSync(resolve(root, file)) !== resolve(root, file))
      throw Error('Unexpected linked candidate file');
  }
  git(root, 'add', '--', ...modified, ...extra);
  const diff = git(root, 'diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', base);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'candidate.patch'), diff);
  const record = { schema: qualificationSchema, stage: 'qualified', repo, base, qualifier, directory: relativeDir || '.',
    runId, attempt, candidate: receipt, checks: { frozenInstall: true, documentationParity: Boolean(documentation),
      consumerVerificationScript: verifiedScript || null }, diffSha256: createHash('sha256').update(diff).digest('hex') };
  writeFileSync(join(output, 'receipt.json'), JSON.stringify(record, null, 2) + '\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const env = process.env;
  const root = resolve(env.GITHUB_WORKSPACE, 'consumer');
  const dir = workdir(root, env.PROJECT_DIR);
  const mode = process.argv[2];
  if (mode === 'discover') {
    const result = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./patched-dependency-update.mjs', import.meta.url)), 'discover'],
      { cwd: dir, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }));
    if (!result.observations.length) throw Error('Selected workspace declares no patched packages');
    const selected = name => !env.PACKAGE_FILTER || name === env.PACKAGE_FILTER;
    if (!result.observations.some(row => selected(row.name))) throw Error('Requested package is absent from the trusted patch inventory');
    const candidates = result.candidates.filter(row => selected(row.name));
    const blocked = result.blocked.filter(row => selected(row.name));
    writeFileSync(join(env.RUNNER_TEMP, 'patch-discovery.json'), JSON.stringify(result, null, 2) + '\n');
    appendFileSync(env.GITHUB_OUTPUT, 'candidates=' + JSON.stringify(candidates) + '\nblocked=' + blocked.length + '\n');
  } else if (mode === 'verify' || mode === 'qualify') {
    const update = fileURLToPath(new URL('./patched-dependency-update.mjs', import.meta.url));
    const guard = fileURLToPath(new URL('./registry-egress-guard.mjs', import.meta.url));
    execFileSync(process.execPath, [guard, process.execPath, update, 'prepare', env.PACKAGE, env.FROM, env.TO,
      env.INTEGRITY], { cwd: dir, stdio: 'inherit' });
    const receipt = json(join(env.RUNNER_TEMP, 'patched-dependency-result.json'));
    if (mode === 'verify') verifyCandidate({ root, dir, base: env.GITHUB_SHA, receipt, verifyScript: env.VERIFY_SCRIPT });
    else qualify({ root, dir, base: env.GITHUB_SHA, receipt,
      runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, repo: env.GITHUB_REPOSITORY,
      output: join(env.RUNNER_TEMP, 'qualified-patch'), documentation: env.REFRESH_DOCS === 'true',
      verifiedScript: env.VERIFIED_SCRIPT, qualifierSha: env.QUALIFIER_SHA });
  } else throw Error('Unknown qualification mode');
}
