import { posix } from 'node:path';

const registry = 'https://registry.npmjs.org';
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const packageVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/;
const sha512 = /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
const manifestSections = [...sections, 'peerDependencies'];
const packageMaps = new Set(['catalog', 'catalogs', 'overrides', 'patchedDependencies', 'packageExtensions', 'peerDependencyRules']);

function registryPackageKey(key) {
  if (typeof key !== 'string' || /[\r\n\\:]/.test(key)) return false;
  const suffixAt = key.indexOf('(');
  const base = suffixAt === -1 ? key : key.slice(0, suffixAt);
  const split = base.lastIndexOf('@');
  const suffix = suffixAt === -1 ? '' : key.slice(suffixAt);
  let depth = 0;
  for (const character of suffix) {
    if (character === '(') {
      depth++;
      continue;
    }
    if (character === ')') {
      if (--depth < 0) return false;
      continue;
    }
    if (depth === 0) return false;
  }
  return split > 0 && npmName.test(base.slice(0, split)) && packageVersion.test(base.slice(split + 1)) &&
    depth === 0;
}

function assertRegistrySpecifier(value, label) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value))
    throw Error('Invalid dependency specifier in ' + label);
  if (value.startsWith('$')) {
    if (!npmName.test(value.slice(1))) throw Error('Invalid dependency reference in ' + label);
    return;
  }
  if (value.startsWith('workspace:')) {
    const selector = value.slice(10);
    if (selector.trimStart().startsWith('.') || !/^[A-Za-z0-9_*+<>=^~|.,\-\s]*$/.test(selector))
      throw Error('Non-registry dependency source in ' + label);
    return;
  }
  if (value.startsWith('catalog:')) {
    if (!/^[a-z0-9._-]*$/i.test(value.slice(8))) throw Error('Invalid catalog reference in ' + label);
    return;
  }
  if (value.startsWith('npm:')) {
    const split = value.lastIndexOf('@');
    const selector = value.slice(split + 1);
    if (split <= 4 || !npmName.test(value.slice(4, split)) ||
        selector.trimStart().startsWith('.') || !/^[A-Za-z0-9_*+<>=^~|.,\-\s]+$/.test(selector))
      throw Error('Non-registry npm alias in ' + label);
    return;
  }
  if (value.trimStart().startsWith('.') || !/^[A-Za-z0-9_*+<>=^~|.,\-\s]+$/.test(value))
    throw Error('Non-registry dependency source in ' + label);
}

function dependencySpecifiers(manifest) {
  const found = [];
  const add = (record, label) => {
    for (const [name, value] of Object.entries(record ?? {})) {
      if (value && typeof value === 'object') add(value, label + '.' + name);
      else found.push([value, label + '.' + name]);
    }
  };
  for (const section of manifestSections) add(manifest?.[section], section);
  add(manifest?.pnpm?.overrides, 'pnpm.overrides');
  add(manifest?.resolutions, 'resolutions');
  for (const [selector, extension] of Object.entries(manifest?.pnpm?.packageExtensions ?? {}))
    for (const section of manifestSections) add(extension?.[section], `pnpm.packageExtensions.${selector}.${section}`);
  return found;
}

function leaves(value) {
  if (value && typeof value === 'object') return Object.values(value).flatMap(leaves);
  return [value];
}

function assertRegistryEndpoint(value, label) {
  if (typeof value !== 'string' || value.replace(/\/$/, '') !== registry)
    throw Error('Untrusted package registry in ' + label);
}

function trustedRegistryTarball(value) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === registry && !url.username && !url.password && !url.search && !url.hash;
}

function checkPackageManagerConfiguration(value, label) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const path = label + '.' + key;
    if (packageMaps.has(key)) continue;
    const lower = key.toLowerCase();
    const normalized = lower.replace(/[-_]/g, '');
    if (lower === 'registry' || lower === 'registries' || lower.endsWith(':registry')) {
      for (const endpoint of leaves(child)) assertRegistryEndpoint(endpoint, path);
      continue;
    }
    if (normalized.includes('proxy') || normalized.includes('mirror')) {
      if (leaves(child).some((item) => item != null && item !== ''))
        throw Error('Untrusted package-manager endpoint in ' + path);
    } else {
      for (const item of leaves(child))
        if (typeof item === 'string' && /(?:[a-z][a-z\d+.-]*:\/\/|git@)/i.test(item))
          throw Error('Untrusted package-manager URL in ' + path);
    }
    checkPackageManagerConfiguration(child, path);
  }
}

function checkWorkspaceConfiguration(workspace, source) {
  checkPackageManagerConfiguration(workspace, 'pnpm-workspace.yaml');
  if (/^\s*[^#\r\n]+:\s*[>|][+-]?\s*(?:#.*)?$/m.test(source))
    throw Error('Unsupported multiline package-manager configuration');
  for (const match of source.matchAll(/(?:[a-z][a-z\d+.-]*:\/\/|git@)[^\s'",}\]]*/gi))
    assertRegistryEndpoint(match[0], 'pnpm-workspace.yaml');
  for (const key of ['overrides', 'catalog', 'catalogs']) {
    if (!Object.hasOwn(workspace ?? {}, key)) continue;
    for (const [value, label] of leaves(workspace[key]).map((value, i) => [value, `pnpm-workspace.yaml.${key}.${i}`]))
      assertRegistrySpecifier(value, label);
  }
}

function checkNpmrc(text) {
  for (const [index, source] of String(text ?? '').split(/\r?\n/).entries()) {
    const line = source.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const split = line.indexOf('=');
    const key = (split === -1 ? line : line.slice(0, split)).trim().toLowerCase();
    const value = (split === -1 ? 'true' : line.slice(split + 1)).trim().replace(/^(['"])(.*)\1$/, '$2');
    const normalized = key.replace(/[-_]/g, '');
    const label = `.npmrc line ${index + 1}`;
    if (key === 'registry' || key.endsWith(':registry')) assertRegistryEndpoint(value, label);
    else if (normalized.includes('proxy') || normalized.includes('mirror')) {
      if (value) throw Error('Untrusted package-manager endpoint in ' + label);
    } else if (/(?:[a-z][a-z\d+.-]*:\/\/|git@)/i.test(value)) {
      throw Error('Untrusted package-manager URL in ' + label);
    }
  }
}

function checkWorkspaceLink(lock, importer, specifier, version, label) {
  if (!specifier.startsWith('workspace:') || !version.startsWith('link:'))
    throw Error('Non-registry dependency source in ' + label);
  const link = version.slice(5);
  const target = posix.normalize(posix.join(importer, link));
  if (!link || link.includes('\\') || posix.isAbsolute(link) || target === '..' || target.startsWith('../') ||
      !Object.hasOwn(lock.importers ?? {}, target === '' ? '.' : target))
    throw Error('Workspace link escapes the locked importers in ' + label);
}

function checkLockedCatalogs(value, label = 'pnpm lock catalogs') {
  for (const [key, child] of Object.entries(value ?? {})) {
    const path = label + '.' + key;
    if (child && typeof child === 'object') checkLockedCatalogs(child, path);
    else if (key === 'version') {
      if (typeof child !== 'string' ||
          (!registryPackageKey('catalog@' + child) && !registryPackageKey(child)))
        throw Error('Non-registry catalog resolution in ' + path);
    } else assertRegistrySpecifier(child, path);
  }
}

export function checkResolutionInputs(lock, manifests, workspace = {}, npmrc = '', workspaceSource = '') {
  if (lock?.lockfileVersion !== '9.0') throw Error('Expected pnpm 9 lockfile');
  for (const manifest of manifests) {
    for (const [value, label] of dependencySpecifiers(manifest)) assertRegistrySpecifier(value, label);
    checkPackageManagerConfiguration(manifest?.pnpm, 'package.json.pnpm');
  }
  checkWorkspaceConfiguration(workspace, workspaceSource);
  checkNpmrc(npmrc);
  for (const [value, label] of leaves(lock.overrides ?? {}).map((value, i) => [value, `pnpm lock overrides.${i}`]))
    assertRegistrySpecifier(value, label);
  checkLockedCatalogs(lock.catalogs);

  const registryKeys = new Set();
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!registryPackageKey(key)) throw Error('Non-registry package resolution for ' + key);
    const fields = Object.keys(entry?.resolution ?? {});
    if (!fields.includes('integrity') || fields.some((field) => !['integrity', 'tarball'].includes(field)) ||
        !sha512.test(entry.resolution.integrity) ||
        (fields.includes('tarball') && !trustedRegistryTarball(entry.resolution.tarball)))
      throw Error('Expected registry SHA-512 resolution for ' + key);
    registryKeys.add(key);
  }
  for (const key of Object.keys(lock.snapshots ?? {})) {
    if (!registryPackageKey(key)) throw Error('Non-registry package snapshot for ' + key);
    registryKeys.add(key);
  }
  for (const [importer, record] of Object.entries(lock.importers ?? {})) {
    for (const section of sections) {
      for (const [name, dependency] of Object.entries(record?.[section] ?? {})) {
        const specifier = typeof dependency === 'object' ? dependency.specifier : dependency;
        const version = typeof dependency === 'object' ? dependency.version : dependency;
        const label = `lock importer ${importer} ${section}.${name}`;
        assertRegistrySpecifier(specifier, label);
        if (typeof version !== 'string') throw Error('Missing locked dependency in ' + label);
        if (version.startsWith('link:')) checkWorkspaceLink(lock, importer, specifier, version, label);
        else if (!registryKeys.has(name + '@' + version) && !registryKeys.has(version))
          throw Error('Dependency does not resolve to a registry package in ' + label);
      }
    }
  }
  for (const [key, snapshot] of Object.entries(lock.snapshots ?? {})) {
    for (const section of ['dependencies', 'optionalDependencies'])
      for (const [name, version] of Object.entries(snapshot?.[section] ?? {}))
        if (typeof version !== 'string' || (!registryKeys.has(name + '@' + version) && !registryKeys.has(version)))
          throw Error(`Non-registry ${section} resolution in snapshot ${key}`);
  }
}

export function pnpmEnvironment(environment, configFile) {
  const clean = Object.fromEntries(Object.entries(environment).filter(([key]) => !/^(?:npm|pnpm)_config_/i.test(key)));
  return {
    ...clean,
    NPM_CONFIG_GLOBALCONFIG: configFile,
    NPM_CONFIG_REGISTRY: registry,
    NPM_CONFIG_USERCONFIG: configFile
  };
}
