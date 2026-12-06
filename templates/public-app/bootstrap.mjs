#!/usr/bin/env node
// Scaffold the public-app certification layer into an app repo (on by default).
//
//   node templates/public-app/bootstrap.mjs --repo JovieInc/X --target <checkout> --sha <ci sha> [--app id]
//
// For every app canon/public-apps.json registers to --repo (or just --app),
// copy each skeleton file that does not exist yet. Existing files are never
// overwritten, so the pin bump can run this on every consumer every time.
// Stubs carry TODO markers; certify/config.mjs rejects any TODO, so a scaffolded
// app cannot pass until a person or agent fills it in.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKELETON = join(HERE, 'skeleton');

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function safeTargetRoot(target) {
  const root = resolve(target);
  const info = lstatSync(root);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(root) !== root) {
    throw new Error(`scaffold target must be a real, non-symlink directory: ${target}`);
  }
  return root;
}

function assertSafeRelativePath(path, label) {
  if (typeof path !== 'string' || !path || path.includes('\0') || path.includes('\\') || isAbsolute(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error(`${label} must be a safe repository-relative path`);
  }
}

function assertSafeComponent(component, label) {
  assertSafeRelativePath(component, label);
  if (component.includes('/')) throw new Error(`${label} must be a single safe path component`);
}

function safeDestination(root, path, label) {
  assertSafeRelativePath(path, label);
  const destination = resolve(root, path);
  const fromRoot = relative(root, destination);
  if (!fromRoot || isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) {
    throw new Error(`${label} escapes the scaffold target`);
  }
  return destination;
}

function assertNoSymlinks(root, destination) {
  const parts = relative(root, destination).split(sep);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (info.isSymbolicLink()) throw new Error(`scaffold destination contains a symbolic link: ${current}`);
    if (index < parts.length - 1 && !info.isDirectory()) {
      throw new Error(`scaffold destination parent is not a directory: ${current}`);
    }
  }
}

export function plan({ registry, repo, app: only, target, sha }) {
  const root = safeTargetRoot(target);
  const apps = registry.apps.filter((a) => a.repo.toLowerCase() === repo.toLowerCase() && (!only || a.id === only));
  const writes = [];
  for (const app of apps) {
    assertSafeRelativePath(app.config, `config path for ${app.id}`);
    assertSafeComponent(app.id, 'app id');
    const vars = { APP_ID: app.id, STAGE: app.stage, DATA_CLASS: app.dataClass, CI_SHA: sha };
    // An app whose config exists is set up; only repo-level files (the workflow) are still added.
    const config = safeDestination(root, app.config, `config path for ${app.id}`);
    assertNoSymlinks(root, config);
    const configured = existsSync(config);
    // Repos with several apps namespace every per-app file (<app>-personas.json, flows/<app>.mjs).
    // Per-app files live next to the config (default certification/, or e.g. canon/certification/
    // in a repo whose root is allowlisted).
    const dir = dirname(app.config);
    const prefix = dir === '.' ? '' : `${dir}/`;
    const single = app.config === 'certification/app.json';
    const renames = single ? {} : {
      'certification/personas.json': `${prefix}${app.id}-personas.json`,
      'certification/calibration.json': `${prefix}${app.id}-calibration.json`,
      'certification/tracker-registry.json': `${prefix}${app.id}-tracker-registry.json`,
      'certification/flows/web.mjs': `${prefix}flows/${app.id}.mjs`,
      'certification/README.md': `${prefix}README.md`,
    };
    for (const src of walk(SKELETON)) {
      let rel = relative(SKELETON, src);
      const perApp = rel.startsWith('certification/');
      if (perApp && configured) continue;
      if (rel === 'certification/app.json') rel = app.config;
      rel = renames[rel] ?? rel;
      const dest = safeDestination(root, rel, `scaffold path for ${app.id}`);
      assertNoSymlinks(root, dest);
      if (existsSync(dest) || writes.some((w) => w.dest === dest)) continue;
      let body = readFileSync(src, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);
      for (const [from, to] of Object.entries(renames)) body = body.split(from).join(to);
      writes.push({ app: app.id, rel, dest, body });
    }
  }
  return writes;
}

export function writePlanned({ target, writes }) {
  const root = safeTargetRoot(target);
  const checked = writes.map((write) => {
    const dest = safeDestination(root, write.rel, `scaffold path for ${write.app}`);
    if (dest !== write.dest) throw new Error(`planned destination changed for ${write.rel}`);
    assertNoSymlinks(root, dest);
    return { ...write, dest };
  });
  for (const write of checked) {
    mkdirSync(dirname(write.dest), { recursive: true });
    assertNoSymlinks(root, write.dest);
    writeFileSync(write.dest, write.body, { flag: 'wx' });
  }
}

function main(argv) {
  const get = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = get('--repo');
  const target = get('--target') || '.';
  const sha = get('--sha');
  if (!repo || !/^[0-9a-f]{40}$/.test(sha || '')) { console.error('usage: bootstrap.mjs --repo JovieInc/X --target DIR --sha <40-hex ci sha> [--app id]'); process.exit(2); }
  const registry = JSON.parse(readFileSync(join(HERE, '..', '..', 'canon', 'public-apps.json'), 'utf8'));
  const writes = plan({ registry, repo, app: get('--app'), target, sha });
  writePlanned({ target, writes });
  for (const w of writes) console.log(`scaffolded ${w.rel} (${w.app})`);
  if (!writes.length) console.log('nothing to scaffold');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
