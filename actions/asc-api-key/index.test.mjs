import assert from 'node:assert/strict';
import {
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { apiKeyPayload, createKeyFile, removeKeyFile, runAction, runPost } from './index.mjs';

const SYNTHETIC_KEY = Buffer.from('synthetic test key').toString('base64');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'asc-api-key-test-'));
  const runnerTemp = join(root, 'runner-temp');
  const checkout = join(root, 'checkout');
  await mkdir(runnerTemp);
  await mkdir(join(checkout, 'fastlane'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, runnerTemp, checkout };
}

test('checkout symlink cannot redirect the private-key write', async (t) => {
  const f = await fixture(t);
  const target = join(f.root, 'collected.json');
  await writeFile(target, 'unchanged');
  await symlink(target, join(f.checkout, 'fastlane', 'api_key.json'));

  const created = await createKeyFile({
    runnerTemp: f.runnerTemp,
    filename: 'api_key.json',
    keyId: 'ABC123DEF4',
    issuerId: '12345678-1234-1234-1234-123456789abc',
    keyContent: SYNTHETIC_KEY,
  });

  assert.equal(await readFile(target, 'utf8'), 'unchanged');
  assert.equal(relative(f.runnerTemp, created.path).startsWith('..'), false);
  assert.deepEqual(JSON.parse(await readFile(created.path, 'utf8')), {
    key_id: 'ABC123DEF4',
    issuer_id: '12345678-1234-1234-1234-123456789abc',
    key: SYNTHETIC_KEY,
    is_key_content_base64: true,
    in_house: false,
  });
  assert.equal((await lstat(created.path)).mode & 0o777, 0o600);
  assert.equal((await lstat(dirname(created.path))).mode & 0o777, 0o700);
});

test('malformed signing values and shell syntax fail before key allocation', async (t) => {
  const f = await fixture(t);
  const valid = { runnerTemp: f.runnerTemp, filename: 'key.json', keyId: 'ABC123DEF4',
    issuerId: '12345678-1234-1234-1234-123456789abc', keyContent: SYNTHETIC_KEY };
  for (const [field, value] of [['keyId', "ABC'$(id)"], ['issuerId', '`id`'],
    ['keyContent', 'QUJD$(id)'], ['keyContent', 'AB==']]) {
    await assert.rejects(createKeyFile({ ...valid, [field]: value }), /Invalid/);
  }
  assert.equal(apiKeyPayload(valid).key_id, valid.keyId);
  const action = await readFile(new URL('./action.yml', import.meta.url), 'utf8');
  assert.match(action, /using: node24/);
  assert.doesNotMatch(action, /\$\{\{\s*inputs\.|^\s*run:/m);
});

test('post after a failed main is a no-op without saved key state', async () => {
  await runPost({});
});

test('path forms cannot escape the fresh temporary directory', async (t) => {
  const f = await fixture(t);
  for (const filename of [
    '../api_key.json',
    '/tmp/api_key.json',
    'nested/key.json',
    '..\\api_key.json',
    'C:\\api_key.json',
    'api:key.json',
  ]) {
    await assert.rejects(
      createKeyFile({
        runnerTemp: f.runnerTemp,
        filename,
        keyId: 'ABC123DEF4',
        issuerId: '12345678-1234-1234-1234-123456789abc',
        keyContent: SYNTHETIC_KEY,
      }),
      /filename without directory components/
    );
  }
});

test('post-action cleanup removes only the generated key directory', async (t) => {
  const f = await fixture(t);
  const created = await createKeyFile({
    runnerTemp: f.runnerTemp,
    filename: 'api_key.json',
    keyId: 'ABC123DEF4',
    issuerId: '12345678-1234-1234-1234-123456789abc',
    keyContent: SYNTHETIC_KEY,
  });

  await removeKeyFile({ runnerTemp: f.runnerTemp, path: created.path });

  await assert.rejects(lstat(created.path), { code: 'ENOENT' });
  await assert.rejects(lstat(dirname(created.path)), { code: 'ENOENT' });
  const outside = join(f.root, 'outside.json');
  await writeFile(outside, 'keep');
  await assert.rejects(
    removeKeyFile({ runnerTemp: f.runnerTemp, path: outside }),
    /outside its RUNNER_TEMP directory/
  );
  assert.equal(await readFile(outside, 'utf8'), 'keep');
});

test('action output identifies the key until post-action cleanup', async (t) => {
  const f = await fixture(t);
  const state = join(f.root, 'state');
  const output = join(f.root, 'output');
  await writeFile(state, '');
  await writeFile(output, '');

  await runAction({
    RUNNER_TEMP: f.runnerTemp,
    GITHUB_STATE: state,
    GITHUB_OUTPUT: output,
    'INPUT_OUTPUT-PATH': 'private_key.json',
    'INPUT_KEY-ID': 'ABC123DEF4',
    'INPUT_ISSUER-ID': '12345678-1234-1234-1234-123456789abc',
    'INPUT_KEY-CONTENT': SYNTHETIC_KEY,
  });

  const stateLines = (await readFile(state, 'utf8')).trimEnd().split('\n');
  const outputLines = (await readFile(output, 'utf8')).trimEnd().split('\n');
  assert.match(stateLines[0], /^KEY_PATH<</);
  assert.match(outputLines[0], /^path<</);
  assert.equal(stateLines[1], outputLines[1]);
  assert.deepEqual(await readFile(outputLines[1], 'utf8').then(JSON.parse), {
    key_id: 'ABC123DEF4',
    issuer_id: '12345678-1234-1234-1234-123456789abc',
    key: SYNTHETIC_KEY,
    is_key_content_base64: true,
    in_house: false,
  });

  await runPost({ RUNNER_TEMP: f.runnerTemp, STATE_KEY_PATH: stateLines[1] });
  await assert.rejects(lstat(stateLines[1]), { code: 'ENOENT' });
});

test('cleanup refuses a substituted temporary-directory symlink', async (t) => {
  const f = await fixture(t);
  const created = await createKeyFile({
    runnerTemp: f.runnerTemp,
    filename: 'api_key.json',
    keyId: 'ABC123DEF4',
    issuerId: '12345678-1234-1234-1234-123456789abc',
    keyContent: SYNTHETIC_KEY,
  });
  const outside = join(f.root, 'outside');
  await mkdir(outside);
  await rm(dirname(created.path), { recursive: true });
  await symlink(outside, dirname(created.path));

  await assert.rejects(
    removeKeyFile({ runnerTemp: f.runnerTemp, path: created.path }),
    /symlinked key directory/
  );
  assert.equal((await lstat(dirname(created.path))).isSymbolicLink(), true);
});
