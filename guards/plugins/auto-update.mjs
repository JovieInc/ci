// Company guard: every repo updates itself on the company policy.
// Policy: canon/update-policy.json (rules + limits), prose policy/UPDATE-POLICY.md.
// Checks the consumer checkout (tracked files only, no network):
//   1. an update config exists (.github/dependabot.yml or a Renovate config),
//   2. each shipped ecosystem (npm, pip, docker, github-actions) has an entry,
//      and each package.json with dependencies sits under an npm directory,
//   3. ordinary version updates retain their cooldown and immediate-stable names are exempt,
//   4. third-party `uses:` refs are full 40-char SHAs,
//   5. a workflow lands Dependabot PRs (fetch-metadata or the shared wrapper),
//   6. each hold identifies a reproduced blocker, owner, target and review trigger,
//   7. .nvmrc / .node-version major is the Active LTS major,
//   8. wrangler compatibility_date is not stale.
// Registered in shadow (warnings) until consumers are clean, then ratchet.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix, join } from 'node:path';

export const name = 'auto-update';
const POLICY = new URL('../../canon/update-policy.json', import.meta.url);
const DAY = 86_400_000;
const SHA = /^[0-9a-f]{40}$/;
const RENOVATE = ['renovate.json', 'renovate.json5', '.renovaterc', '.renovaterc.json', '.github/renovate.json', '.github/renovate.json5'];

export const loadPolicy = () => JSON.parse(readFileSync(POLICY, 'utf8'));

/** Minimal line parser for .github/dependabot.yml update entries. */
export function parseDependabot(text) {
  const entries = [];
  let cur = null;
  let list = null;
  let cooldownIndent = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    let m;
    if ((m = line.match(/^\s*-\s*package-ecosystem:\s*['"]?([\w-]+)['"]?/))) {
      cur = { ecosystem: m[1], directories: [], cooldown: false, cooldownInclude: [], cooldownExclude: [], limit: null };
      entries.push(cur); list = null; cooldownIndent = null; continue;
    }
    if (!cur || !line.trim() || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (cooldownIndent !== null && indent <= cooldownIndent) { cooldownIndent = null; list = null; }
    if (cooldownIndent !== null) {
      const patterns = line.match(/^\s*(include|exclude):\s*(.*)$/);
      if (patterns) {
        list = patterns[1] === 'include' ? 'cooldownInclude' : 'cooldownExclude';
        if (patterns[2]) {
          const values = patterns[2].match(/^\[(.*)\]$/);
          if (values) cur[list].push(...values[1].split(',').map(value => value.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean));
        }
      } else if (list && (m = line.match(/^\s*-\s*['"]?([^'"\s]+)['"]?\s*$/))) {
        cur[list].push(m[1]);
      } else list = null;
      continue;
    }
    if ((m = line.match(/^\s*directory:\s*['"]?([^'"\s]+)['"]?/))) { cur.directories.push(m[1]); list = null; continue; }
    if (/^\s*directories:\s*$/.test(line)) { list = 'dirs'; continue; }
    if (list === 'dirs' && (m = line.match(/^\s*-\s*['"]?([^'"\s]+)['"]?\s*$/))) { cur.directories.push(m[1]); continue; }
    if (/^\s*cooldown:/.test(line)) { cur.cooldown = true; cooldownIndent = indent; list = null; continue; }
    if ((m = line.match(/^\s*open-pull-requests-limit:\s*(\d+)/))) cur.limit = Number(m[1]);
    if (/^\s*[\w-]+:/.test(line)) list = null;
  }
  return entries;
}

const norm = (d) => posix.normalize(`/${d}`).replace(/\/+$/, '') || '/';
const dirGlob = (g) => new RegExp(`^${norm(g).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]+').replace(/\u0000/g, '.*')}$`);
const covers = (entryDir, dir, isWorkspace) => {
  const e = norm(entryDir);
  if (dirGlob(e).test(dir)) return true;
  return isWorkspace(e) && (e === '/' ? true : dir.startsWith(`${e}/`));
};

const packageMatches = (pattern, name) => new RegExp('^' + pattern.split('*').map(part =>
  part.replace(/[^a-zA-Z0-9/@_-]/g, char => '\\' + char)).join('.*') + '$').test(name);

// Ignore metadata belongs to the individual item, immediately above dependency-name.
// The guard reads committed policy offline. A claimed replacement needs verification
// from its existing runtime evidence store before anyone can count the package covered.
export function holdFindings(text, { now, maxAgeDays }) {
  const out = [];
  let ignoreIndent = null;
  let notes = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const indent = raw.length - raw.trimStart().length;
    if (!line) continue;
    if (/^ignore:(?:\s+#.*)?$/.test(line)) { ignoreIndent = indent; notes = []; continue; }
    if (ignoreIndent === null) continue;
    if (line.startsWith('#')) { notes.push(line.slice(1).trim()); continue; }
    const item = line.match(/^-\s*dependency-name:\s*['"]?([^'"\s#]+)/);
    if (indent < ignoreIndent || (indent === ignoreIndent && !item)) { ignoreIndent = null; notes = []; continue; }
    if (item) {
      const name = item[1];
      const hold = Object.fromEntries(notes.flatMap(note => {
        const field = note.match(/^hold-([a-z-]+):\s*(\S.*)$/);
        return field ? [[field[1], field[2]]] : [];
      }));
      const missing = ['target', 'blocker', 'evidence', 'accepted-owner', 'acceptance', 'next', 'review-by']
        .filter(key => !hold[key]);
      if (missing.length) out.push('hold on ' + name + ' missing ' + missing.join(', '));
      if (hold['review-by']) {
        const date = hold['review-by'];
        const deadline = Date.parse(date + 'T00:00:00Z');
        if (!Number.isFinite(deadline) || new Date(deadline).toISOString().slice(0, 10) !== date)
          out.push('hold on ' + name + ' has an invalid review date');
        else if (deadline < Math.floor(now / DAY) * DAY)
          out.push('hold on ' + name + ' expired ' + date + '; requalify or escalate the blocker');
        else if (deadline > now + maxAgeDays * DAY)
          out.push('hold on ' + name + ' exceeds the review horizon of ' + maxAgeDays + ' days');
      }
      if (hold.replacement) out.push('hold on ' + name + ': verify current operating receipt for ' + hold.replacement + ' before counting coverage');
    }
    notes = [];
  }
  return out;
}

/** Third-party action refs that are not full commit SHAs. */
export function unpinnedActions(path, text) {
  const out = [];
  for (const m of text.matchAll(/^\s*(?:-\s*)?uses:\s*['"]?([^'"\s#]+)/gm)) {
    const ref = m[1];
    if (ref.startsWith('./') || ref.startsWith('docker://')) continue;
    const at = ref.lastIndexOf('@');
    const pin = at === -1 ? '' : ref.slice(at + 1);
    if (pin.startsWith('<') || pin.startsWith('${{')) continue; // template placeholder
    if (!SHA.test(pin)) out.push(`${path}: ${ref} is not pinned to a full commit SHA`);
  }
  return out;
}

const tracked = (cwd) => {
  try { return execFileSync('git', ['ls-files'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean); }
  catch { return []; }
};

export async function run({ cwd = '.', now = Date.now(), files } = {}) {
  const policy = loadPolicy();
  const { maxHoldAgeDays, wranglerMaxAgeDays, nodeActiveLtsMajor } = policy.limits;
  const list = (files ?? tracked(cwd)).filter((f) => !f.startsWith('.company-ci/') && !f.includes('node_modules/'));
  const read = (f) => readFileSync(join(cwd, f), 'utf8');
  const fails = [];

  const workflows = list.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));
  const actionFiles = list.filter((f) => /(^|\/)action\.ya?ml$/.test(f) && !f.startsWith('templates/'));
  for (const f of [...workflows, ...actionFiles]) fails.push(...unpinnedActions(f, read(f)));

  const hasRenovate = RENOVATE.some((f) => list.includes(f));
  const depPath = ['.github/dependabot.yml', '.github/dependabot.yaml'].find((f) => list.includes(f));
  if (!depPath && !hasRenovate) {
    fails.push('no auto-update config: add .github/dependabot.yml covering every ecosystem (policy/UPDATE-POLICY.md)');
  } else if (depPath) {
    const text = read(depPath);
    const entries = parseDependabot(text);
    const isWorkspace = (dir) => {
      const base = dir === '/' ? '' : dir.slice(1) + '/';
      if (list.includes(`${base}pnpm-workspace.yaml`)) return true;
      const pkg = `${base}package.json`;
      try { return list.includes(pkg) && Boolean(JSON.parse(read(pkg)).workspaces); } catch { return false; }
    };
    const npmManifests = [];
    const need = new Map(); // ecosystem -> [dirs]
    const add = (eco, f) => need.set(eco, [...(need.get(eco) ?? []), norm(posix.dirname(f))]);
    for (const f of list) {
      const b = posix.basename(f);
      if (b === 'package.json') {
        let pkg = {};
        try { pkg = JSON.parse(read(f)); } catch { continue; }
        const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
        if (names.length) add('npm', f);
        const overrides = Object.keys(pkg.pnpm?.overrides ?? {}).filter(key => policy.immediateStable.npm.includes(key));
        npmManifests.push({ dir: norm(posix.dirname(f)), names: [...names, ...overrides] });
      } else if (/^requirements[\w.-]*\.txt$/.test(b) || b === 'pyproject.toml') add('pip', f);
      else if (/^Dockerfile/.test(b)) add('docker', f);
    }
    if (workflows.length || actionFiles.length) need.set('github-actions', ['/', ...actionFiles.map((f) => norm(posix.dirname(f)))]);
    for (const [eco, dirs] of need) {
      const mine = entries.filter((e) => e.ecosystem === eco);
      if (!mine.length) { fails.push(`${depPath}: no ${eco} entry, but the repo ships ${eco} manifests (${dirs[0]})`); continue; }
      for (const d of new Set(dirs)) {
        const ws = eco === 'github-actions' ? () => false : isWorkspace;
        if (!mine.some((e) => e.directories.some((x) => covers(x, d, ws)))) fails.push(`${depPath}: ${eco} manifest in ${d} is not covered by any update directory`);
      }
    }
    for (const e of entries) {
      if (!['npm', 'pip'].includes(e.ecosystem) || e.limit === 0) continue;
      const names = new Set(e.ecosystem === 'npm' ? npmManifests.filter(m =>
        e.directories.some(dir => covers(dir, m.dir, isWorkspace))).flatMap(m => m.names) : []);
      if (!e.cooldown && (!names.size || [...names].some(name => !policy.immediateStable.npm.includes(name))))
        fails.push(`${depPath}: ${e.ecosystem} ${e.directories.join(',')} has no cooldown for ordinary updates`);
      for (const name of names) {
        if (e.cooldown && policy.immediateStable.npm.includes(name) &&
            (!e.cooldownInclude.length || e.cooldownInclude.some(p => packageMatches(p, name))) &&
            !e.cooldownExclude.some(p => packageMatches(p, name)))
          fails.push(`${depPath}: ${name} in ${e.directories.join(',')} is subject to a release-age wait; exempt it for immediate qualification`);
      }
    }
    fails.push(...holdFindings(text, { now, maxAgeDays: maxHoldAgeDays }).map((x) => `${depPath}: ${x}`));
    const lane = workflows.some((f) => /dependabot\/fetch-metadata|JovieInc\/ci\/\.github\/workflows\/dependabot-auto-merge\.yml/.test(read(f)));
    if (!lane) fails.push('no Dependabot auto-merge lane: add a workflow that lands patch/minor PRs on green (see JovieInc/ci dependabot-auto-merge.yml)');
  }

  for (const f of ['.nvmrc', '.node-version'].filter((x) => list.includes(x))) {
    const major = Number(read(f).trim().replace(/^v/, '').split('.')[0]);
    if (Number.isFinite(major) && major < nodeActiveLtsMajor) fails.push(`${f}: Node ${major} is behind the Active LTS major ${nodeActiveLtsMajor}`);
  }
  for (const f of list.filter((x) => /(^|\/)wrangler\.toml$/.test(x))) {
    const m = read(f).match(/^\s*compatibility_date\s*=\s*"(\d{4}-\d\d-\d\d)"/m);
    if (!m) continue;
    const age = Math.floor((now - Date.parse(`${m[1]}T00:00:00Z`)) / DAY);
    if (age > wranglerMaxAgeDays) fails.push(`${f}: compatibility_date ${m[1]} is ${age} days old (limit ${wranglerMaxAgeDays})`);
  }
  return { fails };
}
