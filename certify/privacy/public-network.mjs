import { lookup as dnsLookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { BlockList, connect, isIP } from 'node:net';
import { Readable } from 'node:stream';
import { once } from 'node:events';

const NON_PUBLIC_IPV4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  [[10, 0, 0, 0].join('.'), 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  [[172, 16, 0, 0].join('.'), 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  [[192, 168, 0, 0].join('.'), 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) NON_PUBLIC_IPV4.addSubnet(network, prefix, 'ipv4');

const GLOBAL_IPV6 = new BlockList();
GLOBAL_IPV6.addSubnet('2000::', 3, 'ipv6');

const NON_PUBLIC_IPV6 = new BlockList();
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['2620:4f:8000::', 48],
  ['3fff::', 20],
]) NON_PUBLIC_IPV6.addSubnet(network, prefix, 'ipv6');

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !NON_PUBLIC_IPV4.check(address, 'ipv4');
  if (family === 6) {
    return GLOBAL_IPV6.check(address, 'ipv6') &&
      !NON_PUBLIC_IPV6.check(address, 'ipv6');
  }
  return false;
}

async function publicEndpoint(value, protocol, lookupImpl = dnsLookup) {
  let url;
  try {
    url = new URL(value instanceof URL ? value.href : value);
  } catch {
    throw new Error('Outbound URL must be valid');
  }
  if (url.protocol !== protocol) {
    throw new Error(`Outbound URL must use ${protocol === 'https:' ? 'HTTPS' : 'WSS'}`);
  }
  if (url.username || url.password) throw new Error('Outbound URL credentials are not allowed');
  if (url.port) throw new Error('Outbound URL must use the default TLS port');

  const hostname = url.hostname.startsWith('[')
    ? url.hostname.slice(1, -1)
    : url.hostname;
  const normalizedHostname = hostname.toLowerCase().replace(/\.$/, '');
  if (normalizedHostname === 'localhost' || normalizedHostname.endsWith('.localhost')) {
    throw new Error('Outbound URL hostname is not public');
  }

  const family = isIP(hostname);
  const answers = family
    ? [{ address: hostname }]
    : await lookupImpl(normalizedHostname, { all: true, order: 'verbatim' });
  if (!Array.isArray(answers) || !answers.length) {
    throw new Error('Outbound URL hostname has no addresses');
  }
  if (answers.some(answer => !isPublicAddress(answer?.address))) {
    throw new Error('Outbound URL resolves to a non-public address');
  }
  const address = answers[0].address;
  return { url, address, family: isIP(address) };
}

export async function assertPublicHttpsUrl(value, lookupImpl) {
  return (await publicEndpoint(value, 'https:', lookupImpl)).url;
}

export async function assertPublicWebSocketUrl(value, lookupImpl) {
  return (await publicEndpoint(value, 'wss:', lookupImpl)).url;
}

// Keep TLS hostname verification but connect only to the checked DNS answer.
export async function fetchPublicPolicy(value, { signal, lookupImpl }) {
  const { url, address, family } = await publicEndpoint(value, 'https:', lookupImpl);
  return new Promise((resolve, reject) => {
    const req = request(url, {
      signal, family, agent: false,
      headers: { 'accept-encoding': 'identity' },
      lookup: (_hostname, options, callback) => callback(null, options.all ? [{ address, family }] : address, family),
    }, (res) => {
      resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        headers: new Headers(res.headers),
        body: Readable.toWeb(res),
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// Chromium can reuse connections across redirects and resolve hosts separately
// from Playwright's request hooks. The CONNECT proxy validates and pins the
// actual destination address for every tunnel.
export async function startPublicProxy(lookupImpl) {
  const server = createServer((_req, res) => res.writeHead(403).end());
  const sockets = new Set();
  function track(socket) {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  }
  server.on('connection', track);
  server.on('connect', async (req, client, head) => {
    try {
      if (!/^(?:\[[\da-f:.]+\]|[\w.-]+):443$/i.test(req.url)) throw new Error('Invalid CONNECT destination');
      const { address, family } = await publicEndpoint(`https://${req.url}`, 'https:', lookupImpl);
      if (client.destroyed) return;
      const upstream = connect({ host: address, family, port: 443 });
      track(upstream);
      upstream.on('close', () => client.destroy());
      client.on('close', () => upstream.destroy());
      // Let the crawler finish its navigation and consent observation before
      // reclaiming an idle connection.
      upstream.setTimeout(120_000, () => upstream.destroy());
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(client).pipe(upstream);
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server: `http://127.0.0.1:${server.address().port}`,
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
