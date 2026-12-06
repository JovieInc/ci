import { execFileSync, spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const allowedHosts = new Set(['api.github.com', 'registry.npmjs.org']);

export function proxyTarget(request) {
  const first = String(request).split('\r\n', 1)[0];
  const match = /^CONNECT ([a-z0-9.-]+):(\d+) HTTP\/1\.[01]$/.exec(first);
  if (!match || Number(match[2]) !== 443 || !allowedHosts.has(match[1])) return null;
  return { host: match[1], port: 443 };
}

function serveProxy() {
  const server = createServer((client) => {
    let buffered = Buffer.alloc(0);
    const receive = (bytes) => {
      buffered = Buffer.concat([buffered, bytes]);
      const end = buffered.indexOf('\r\n\r\n');
      if (end === -1) {
        if (buffered.length > 8192) client.destroy();
        return;
      }
      client.off('data', receive);
      const target = proxyTarget(buffered.subarray(0, end).toString('latin1'));
      if (!target) {
        client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      client.pause();
      const upstream = createConnection(target);
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        const remainder = buffered.subarray(end + 4);
        if (remainder.length) upstream.write(remainder);
        client.pipe(upstream).pipe(client);
        client.resume();
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    };
    client.on('data', receive);
    client.setTimeout(90000, () => client.destroy());
  });
  server.listen(0, '127.0.0.1', () => process.stdout.write(`PORT ${server.address().port}\n`));
  process.on('SIGTERM', () => server.close());
}

function proxyPort(child) {
  return new Promise((accept, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(Error('Registry proxy did not start')), 10000);
    child.stdout.on('data', (bytes) => {
      output += bytes;
      const end = output.indexOf('\n');
      if (end === -1) return;
      const match = /^PORT (\d+)$/.exec(output.slice(0, end).trim());
      clearTimeout(timeout);
      if (match) accept(Number(match[1]));
      else reject(Error('Registry proxy returned an invalid port'));
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(Error('Registry proxy exited with status ' + code));
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

function firewall(tool, operation, rule) {
  execFileSync('sudo', ['-n', tool, operation, 'OUTPUT', ...rule], { stdio: 'inherit' });
}

async function guarded(command, args) {
  if (!command || typeof process.getuid !== 'function' || process.getuid() === 0)
    throw Error('Registry egress guard requires an unprivileged Linux runner');
  const script = fileURLToPath(import.meta.url);
  const proxy = spawn('sudo', ['-n', '-u', 'nobody', process.execPath, script, '--proxy'], {
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const cleanup = [];
  let failure;
  try {
    const port = await proxyPort(proxy);
    const uid = String(process.getuid());
    const accept = ['-p', 'tcp', '-d', '127.0.0.1', '--dport', String(port), '-m', 'owner', '--uid-owner', uid,
      '-j', 'ACCEPT'];
    const reject = ['-m', 'owner', '--uid-owner', uid, '-j', 'REJECT'];
    firewall('iptables', '-I', ['1', ...accept]);
    cleanup.unshift(() => firewall('iptables', '-D', accept));
    firewall('iptables', '-I', ['2', ...reject]);
    cleanup.unshift(() => firewall('iptables', '-D', reject));
    firewall('ip6tables', '-I', ['1', ...reject]);
    cleanup.unshift(() => firewall('ip6tables', '-D', reject));
    const endpoint = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      ALL_PROXY: endpoint,
      HTTP_PROXY: endpoint,
      HTTPS_PROXY: endpoint,
      NO_PROXY: '',
      NODE_USE_ENV_PROXY: '1',
      all_proxy: endpoint,
      http_proxy: endpoint,
      https_proxy: endpoint,
      no_proxy: ''
    };
    execFileSync(command, args, { env, stdio: 'inherit' });
  } catch (error) {
    failure = error;
  } finally {
    let cleanupFailure;
    for (const remove of cleanup) {
      try {
        remove();
      } catch (error) {
        cleanupFailure ??= error;
        process.stderr.write(`Could not restore qualification egress rules: ${error.message}\n`);
      }
    }
    proxy.kill('SIGTERM');
    failure ??= cleanupFailure;
  }
  if (failure) throw failure;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv[2] === '--proxy') serveProxy();
  else await guarded(process.argv[2], process.argv.slice(3));
}
