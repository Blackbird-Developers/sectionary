// npm test: the crawler stays on the public internet (src/private-address.ts), and crawlerFetch refuses a local server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { hostIsPrivate, isPrivateAddress, socketRefusal } from './private-address.js';
import { crawlerFetch } from './polite.js';

test('private, local and reserved addresses are refused', () => {
  for (const ip of [
    '127.0.0.1', '127.8.8.8', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.169.254', '169.254.170.2',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fe80::1%eth0', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::a00:1', '64:ff9b::10.0.0.1',
    '[::1]', 'not-an-ip',
  ]) assert.equal(isPrivateAddress(ip), true, ip);
});

test('public addresses pass', () => {
  for (const ip of ['1.1.1.1', '8.8.8.8', '172.32.0.1', '23.227.38.65', '2606:4700::1111', '2a00:1450:4009::200e', '::ffff:1.1.1.1', '64:ff9b::808:808']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('localhost names and bare IPs are private without a lookup', async () => {
  assert.equal(await hostIsPrivate('localhost'), true);
  assert.equal(await hostIsPrivate('shop.localhost'), true);
  assert.equal(await hostIsPrivate('127.0.0.1'), true);
  assert.equal(await hostIsPrivate('[::1]'), true);
  assert.equal(await hostIsPrivate('1.1.1.1'), false);
});

test('a socket is refused by the address it reached, unless private addresses are allowed', () => {
  assert.ok(socketRefusal('10.0.0.1', 'evil.example'));
  assert.ok(socketRefusal(undefined, 'evil.example'));
  assert.equal(socketRefusal('23.227.38.65', 'shop.example'), null);
  process.env.CRAWLER_ALLOW_PRIVATE = '1';
  try {
    assert.equal(socketRefusal('10.0.0.1', 'evil.example'), null);
  } finally {
    delete process.env.CRAWLER_ALLOW_PRIVATE;
  }
});

let server: Server;
let origin = '';
let hits = 0;
before(async () => {
  server = createServer((_req, res) => {
    hits++;
    res.end('internal');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

test('crawlerFetch does not reach a server on a private address', async () => {
  hits = 0;
  await assert.rejects(crawlerFetch(`${origin}/`), (e: Error & { cause?: { code?: string } }) => e.cause?.code === 'PRIVATE_ADDRESS');
  assert.equal(hits, 0, 'no HTTP request reached the server');
  process.env.CRAWLER_ALLOW_PRIVATE = '1';
  try {
    assert.equal(await (await crawlerFetch(`${origin}/`)).text(), 'internal');
  } finally {
    delete process.env.CRAWLER_ALLOW_PRIVATE;
  }
});
