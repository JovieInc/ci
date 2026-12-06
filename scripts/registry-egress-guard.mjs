import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const allowedHosts = new Set(['api.github.com', 'registry.npmjs.org']);

export function proxyTarget(request) {
  const first = String(request).split('\r\n', 1)[0];
  const match = /^CONNECT ([a-z0-9.-]+):(443) HTTP\/1\.[01]$/.exec(first);
  return match && allowedHosts.has(match[1]) ? { host: match[1], port: 443 } : null;
}

function link(client, upstream) {
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.pipe(upstream).pipe(client);
}

function trackSockets(server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    socket.setTimeout(90_000, () => socket.destroy());
  });
  return () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
}

function hostProxy() {
  const server = createHttpServer((_request, response) => response.writeHead(403).end());
  server.on('connect', (request, client, head) => {
    const target = proxyTarget(`CONNECT ${request.url} HTTP/${request.httpVersion}`);
    if (!target) return client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    client.pause();
    const upstream = createConnection(target);
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      link(client, upstream);
      client.resume();
    });
  });
  return server;
}

async function runChild(command, args, options, input) {
  const child = spawn(command, args, options);
  if (input !== undefined) {
    child.stdin.on('error', () => child.stdin.destroy());
    child.stdin.end(input);
  }
  const [code, signal] = await once(child, 'exit');
  if (code !== 0) throw Error(`Package qualification process exited with ${signal ?? code}`);
}

async function isolated(socketPath, command, args) {
  const env = JSON.parse(readFileSync(0, 'utf8'));
  const relay = createServer(client => link(client, createConnection(socketPath)));
  const close = trackSockets(relay);
  relay.listen(0, '127.0.0.1');
  try {
    await once(relay, 'listening');
    const endpoint = `http://127.0.0.1:${relay.address().port}`;
    await runChild(command, args, { stdio: ['ignore', 'inherit', 'inherit'], env: {
      ...env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: endpoint, HTTPS_PROXY: endpoint, NO_PROXY: '',
      http_proxy: endpoint, https_proxy: endpoint, no_proxy: '',
    } });
  } finally {
    close();
  }
}

async function guard(command, args) {
  if (!command || process.platform !== 'linux' || !process.getuid() || !process.getgid())
    throw Error('Package qualification requires an unprivileged Linux runner');
  const directory = mkdtempSync(join(tmpdir(), 'qualification-egress-'));
  const socketPath = join(directory, 'registry');
  const proxy = hostProxy();
  const close = trackSockets(proxy);
  proxy.listen(socketPath);
  try {
    await once(proxy, 'listening');
    // The package manager sees only the isolated loopback relay. The runner's
    // network remains available, and the child runs without privilege escalation.
    const enter = '/usr/sbin/ip link set lo up; uid=$1; gid=$2; shift 2; exec /usr/bin/setpriv --no-new-privs --reuid "$uid" --regid "$gid" --init-groups -- "$@"';
    const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'RUNNER_TEMP', 'PATCH_COMPANION_OVERRIDES', 'LANG', 'CI']
      .filter(key => Object.hasOwn(process.env, key)).map(key => [key, process.env[key]]));
    await runChild('sudo', ['-n', '/usr/bin/unshare', '--net', '--', '/bin/sh', '-ec', enter, 'qualify',
      String(process.getuid()), String(process.getgid()), process.execPath, fileURLToPath(import.meta.url),
      '--isolated', socketPath, command, ...args], { stdio: ['pipe', 'inherit', 'inherit'] }, JSON.stringify(env));
  } finally {
    close();
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === '--isolated') await isolated(args[0], args[1], args.slice(2));
  else await guard(mode, args);
}
