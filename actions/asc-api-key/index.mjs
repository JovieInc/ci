import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  appendFile,
  chmod,
  lstat,
  mkdtemp,
  open,
  realpath,
  rmdir,
  unlink,
} from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

const DIRECTORY_PREFIX = 'asc-api-key-';
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function apiKeyPayload({ keyId, issuerId, keyContent }) {
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9]{10}$/.test(keyId)) throw new Error('Invalid App Store Connect key ID');
  if (typeof issuerId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(issuerId)) throw new Error('Invalid App Store Connect issuer ID');
  if (typeof keyContent !== 'string' || !keyContent || Buffer.from(keyContent, 'base64').toString('base64') !== keyContent) throw new Error('Invalid base64 key content');
  return { key_id: keyId, issuer_id: issuerId, key: keyContent, is_key_content_base64: true, in_house: false };
}

function required(value, name) {
  if (value === undefined || value === '') throw new Error(`${name} is required`);
  return value;
}

function validateFilename(filename) {
  if (!SAFE_FILENAME.test(filename) || filename === '.' || filename === '..') {
    throw new Error('output-path must be a filename without directory components');
  }
  return filename;
}

async function runnerTempRoot(runnerTemp) {
  if (!runnerTemp || !isAbsolute(runnerTemp)) {
    throw new Error('RUNNER_TEMP must be an absolute path');
  }
  const root = await realpath(runnerTemp);
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('RUNNER_TEMP must resolve to a real directory');
  }
  return root;
}

async function removeFile(path) {
  try {
    await unlink(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function removeDirectory(path) {
  try {
    await rmdir(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function createKeyFile({
  runnerTemp,
  filename,
  keyId,
  issuerId,
  keyContent,
}) {
  const payload = apiKeyPayload({ keyId, issuerId, keyContent });
  const root = await runnerTempRoot(runnerTemp);
  const safeFilename = validateFilename(filename);
  const directory = await mkdtemp(join(root, DIRECTORY_PREFIX));
  await chmod(directory, 0o700);

  const directoryStat = await lstat(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw new Error('temporary key directory is not a real directory');
  }

  const path = join(directory, safeFilename);
  if (constants.O_NOFOLLOW === undefined) throw new Error('No-follow file creation is unavailable');
  const noFollow = constants.O_NOFOLLOW;
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
      0o600
    );
    const contents = `${JSON.stringify(
      payload,
      null,
      2
    )}\n`;
    await handle.writeFile(contents, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await chmod(path, 0o600);
    return { directory, path };
  } catch (error) {
    await handle?.close().catch(() => {});
    await removeFile(path);
    await removeDirectory(directory);
    throw error;
  }
}

export async function removeKeyFile({ runnerTemp, path }) {
  const root = await runnerTempRoot(runnerTemp);
  const resolvedPath = resolve(path);
  const directory = dirname(resolvedPath);
  if (
    dirname(directory) !== root ||
    !basename(directory).startsWith(DIRECTORY_PREFIX) ||
    dirname(path) !== directory
  ) {
    throw new Error('refusing to clean a key outside its RUNNER_TEMP directory');
  }

  let directoryStat;
  try {
    directoryStat = await lstat(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw new Error('refusing to clean a symlinked key directory');
  }

  await removeFile(resolvedPath);
  await removeDirectory(directory);
}

async function appendCommand(commandFile, name, value) {
  const path = required(commandFile, 'GitHub command file');
  const delimiter = `asc_api_key_${randomUUID()}`;
  await appendFile(path, `${name}<<${delimiter}\n${value}\n${delimiter}\n`, 'utf8');
}

async function runMain(env) {
  const created = await createKeyFile({
    runnerTemp: env.RUNNER_TEMP,
    filename: env['INPUT_OUTPUT-PATH'] ?? 'api_key.json',
    keyId: required(env['INPUT_KEY-ID'], 'key-id'),
    issuerId: required(env['INPUT_ISSUER-ID'], 'issuer-id'),
    keyContent: required(env['INPUT_KEY-CONTENT'], 'key-content'),
  });
  try {
    await appendCommand(env.GITHUB_STATE, 'KEY_PATH', created.path);
    await appendCommand(env.GITHUB_OUTPUT, 'path', created.path);
  } catch (error) {
    await removeKeyFile({ runnerTemp: env.RUNNER_TEMP, path: created.path });
    throw error;
  }
}

export async function runPost(env = process.env) {
  const path = env.STATE_KEY_PATH;
  if (path) await removeKeyFile({ runnerTemp: env.RUNNER_TEMP, path });
}

export async function runAction(env = process.env) {
  await runMain(env);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runAction();
}
