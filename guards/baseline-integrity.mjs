// Consumer ratchet baselines are policy inputs. On proposed changes, compare
// them with the trusted base commit before any guard consumes the checkout's
// copies. A proposal may remove allowances, but cannot authorize itself.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASELINES = [
  { path: '.company-guards/size-baseline.json', sourcePath: 'scripts/company-guards/size-baseline.json', empty: {}, compare: compareNumericMap },
  { path: '.company-guards/model-pin-baseline.json', sourcePath: 'scripts/company-guards/model-pin-baseline.json', empty: {}, compare: compareModelPin },
  { path: '.company-guards/tracker-registry-baseline.json', empty: [], compare: compareStringList },
  { path: '.company-guards/data-paths-baseline.json', empty: { files: [] }, compare: compareDataPaths },
];
const PROPOSED_EVENTS = new Set(['pull_request', 'merge_group']);
const SHA = /^[a-f\d]{40}$/i;
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function compareNumericMap(trusted, proposed, label = 'allowance') {
  if (!record(trusted) || !record(proposed)) return [`must be an object of ${label} counts`];
  for (const [key, count] of [...Object.entries(trusted), ...Object.entries(proposed)]) {
    if (!Number.isInteger(count) || count < 0) return [`${key}: ${label} must be a non-negative integer`];
  }
  const failures = [];
  for (const [key, count] of Object.entries(proposed)) {
    if (!own(trusted, key)) failures.push(`${key}: adds ${label}`);
    else if (count > trusted[key]) failures.push(`${key}: grows ${label} ${trusted[key]} -> ${count}`);
  }
  return failures;
}

function compareStringList(trusted, proposed, label = 'allowance') {
  if (!Array.isArray(trusted) || !Array.isArray(proposed) ||
      [...trusted, ...proposed].some((value) => typeof value !== 'string')) {
    return [`must be an array of ${label} strings`];
  }
  const allowed = new Set(trusted);
  return [...new Set(proposed)].filter((value) => !allowed.has(value)).map((value) => `${value}: adds ${label}`);
}

function compareModelPin(trusted, proposed) {
  if (!record(trusted) || !record(proposed)) return ['must be an object'];
  return [
    ...compareStringList(trusted.maps ?? [], proposed.maps ?? [], 'model-map exemption'),
    ...compareNumericMap(trusted.files ?? {}, proposed.files ?? {}, 'model-pin allowance'),
  ];
}

function compareDataPaths(trusted, proposed) {
  if (!record(trusted) || !record(proposed)) return ['must be an object'];
  return compareStringList(trusted.files, proposed.files, 'data-path allowance');
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
}

function baseSha(cwd, env) {
  const supplied = env.GUARDS_BASE_SHA || env.SIZE_BASE_SHA;
  if (supplied) return supplied;
  const parents = git(cwd, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ').slice(1);
  if (parents.length < 2) throw new Error('checkout is not a pull-request merge commit');
  return parents[0];
}

function readJson(text, path, source) {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { error: `${path}: ${source} baseline is not valid JSON` };
  }
}

function trustedJson(cwd, sha, path) {
  const entry = git(cwd, ['ls-tree', '--name-only', '-z', sha, '--', path]);
  if (!entry) return { value: null };
  return readJson(git(cwd, ['show', `${sha}:${path}`]), path, 'trusted-base');
}

function proposedJson(cwd, path) {
  const file = join(cwd, path);
  if (!existsSync(file)) return { value: null };
  try {
    return readJson(readFileSync(file, 'utf8'), path, 'proposed');
  } catch {
    return { error: `${path}: proposed baseline cannot be read` };
  }
}

export function checkBaselineIntegrity({ cwd = '.', env = process.env } = {}) {
  if (!env.GUARDS_BASE_SHA && !PROPOSED_EVENTS.has(env.GITHUB_EVENT_NAME)) return [];
  let sha;
  try {
    sha = baseSha(cwd, env);
    if (!SHA.test(sha)) throw new Error('base SHA is not a full commit ID');
    git(cwd, ['cat-file', '-e', `${sha}^{commit}`]);
  } catch (error) {
    return [`trusted base unavailable: ${error.message}`];
  }

  const failures = [];
  for (const baseline of BASELINES) {
    let trusted;
    try {
      trusted = trustedJson(cwd, sha, baseline.path);
      // Jovie commits these baselines under scripts/ and materializes the guard
      // inputs in its workflow. Only a source already in the trusted base can
      // authorize inherited allowances; validate its proposed copy as well.
      if (!trusted.error && trusted.value === null && baseline.sourcePath) {
        const source = trustedJson(cwd, sha, baseline.sourcePath);
        if (source.error || source.value !== null) trusted = { ...source, path: baseline.sourcePath };
      }
    } catch (error) {
      failures.push(`${baseline.path}: trusted-base baseline cannot be read: ${error.message}`);
      continue;
    }
    const proposedPaths = [baseline.path];
    // Validate a proposed source even before a workflow materializes it, so a
    // source-only PR cannot stage allowances for a later pin or workflow edit.
    if (baseline.sourcePath && (trusted.path === baseline.sourcePath || existsSync(join(cwd, baseline.sourcePath)))) {
      proposedPaths.push(baseline.sourcePath);
    }
    for (const path of proposedPaths) {
      const proposed = proposedJson(cwd, path);
      if (trusted.error || proposed.error) {
        failures.push(trusted.error ?? proposed.error);
        continue;
      }
      if (trusted.value !== null && proposed.value === null) {
        failures.push(`${path}: proposed change removes the trusted-base baseline`);
        continue;
      }
      if (proposed.value === null) continue;
      for (const failure of baseline.compare(trusted.value ?? baseline.empty, proposed.value)) {
        failures.push(`${path}: ${failure}`);
      }
    }
  }
  return failures;
}
