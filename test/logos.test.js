import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { getLogo, isPrivateAddress, normalizeDomain, parseIconLinks, sniffImage } from '../server/logos.js';

test('normalizeDomain', () => {
  assert.equal(normalizeDomain('https://www.Netflix.com/browse?x=1'), 'www.netflix.com');
  assert.equal(normalizeDomain('spotify.com'), 'spotify.com');
  assert.equal(normalizeDomain('localhost'), null);
  assert.equal(normalizeDomain('127.0.0.1'), null);
  assert.equal(normalizeDomain('foo.internal'), null);
  assert.equal(normalizeDomain('not a domain'), null);
  assert.equal(normalizeDomain('file:///etc/passwd'), null);
});

test('private address detection', () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '::1', 'fd00::1', '::ffff:10.0.0.1', '100.64.0.1']) {
    assert.ok(isPrivateAddress(ip), ip);
  }
  for (const ip of ['8.8.8.8', '151.101.1.1', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
});

test('parseIconLinks prefers large icons', () => {
  const html = `<head>
    <link rel="icon" href="/favicon.ico">
    <link rel="icon" type="image/png" sizes="32x32" href="/f32.png">
    <link rel='apple-touch-icon' href='https://cdn.example.com/apple.png?a=1&amp;b=2'>
    <link rel="icon" sizes="192x192" href="icons/192.png">
    <link rel="mask-icon" href="/mask.svg">
    <link rel="stylesheet" href="/x.css">
  </head>`;
  const urls = parseIconLinks(html, 'https://example.com/home/');
  assert.deepEqual(urls, [
    'https://example.com/home/icons/192.png',
    'https://cdn.example.com/apple.png?a=1&b=2',
    'https://example.com/f32.png',
    'https://example.com/favicon.ico',
  ]);
});

test('sniffImage reads PNG and ICO sizes and rejects HTML', () => {
  const png = Buffer.alloc(24);
  png.writeUInt32BE(0x89504e47, 0);
  png.writeUInt32BE(180, 16);
  png.writeUInt32BE(180, 20);
  assert.deepEqual(sniffImage(png), { type: 'image/png', width: 180, height: 180 });

  const ico = Buffer.alloc(6 + 32);
  ico.writeUInt32LE(0x00010000, 0);
  ico.writeUInt16LE(2, 4);
  ico[6] = 16;
  ico[22] = 0; // 0 means 256
  assert.equal(sniffImage(ico).width, 256);

  assert.equal(sniffImage(Buffer.from('<!doctype html><html></html>')), null);
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).type, 'image/svg+xml');
});

test('getLogo caches hits and misses', async () => {
  const db = openDb(':memory:');
  let calls = 0;
  const discover = async (d) => { calls++; return d === 'hit.com' ? { type: 'image/png', data: Buffer.from('x'), source: 's', width: 100 } : null; };
  assert.equal((await getLogo(db, 'hit.com', { discover })).content_type, 'image/png');
  await getLogo(db, 'hit.com', { discover });
  assert.equal(calls, 1);
  assert.equal(await getLogo(db, 'miss.com', { discover }), null);
  assert.equal(await getLogo(db, 'miss.com', { discover }), null);
  assert.equal(calls, 2);
  // After the miss TTL it retries
  await getLogo(db, 'miss.com', { discover, now: Date.now() + 4 * 86400000 });
  assert.equal(calls, 3);
  // A failed refresh of a stale hit keeps the old logo
  const stale = await getLogo(db, 'hit.com', { discover: async () => null, now: Date.now() + 40 * 86400000 });
  assert.equal(stale.content_type, 'image/png');
});

test('discoverLogo walks site icons, then favicon services, keeping the biggest', async () => {
  const { discoverLogo } = await import('../server/logos.js');
  const png = (w) => ({ type: 'image/png', width: w, height: w, data: Buffer.from('p'), source: '' });
  const tried = [];
  const fetchPage = async (url) => {
    if (url !== 'https://example.com/') throw new Error('nope');
    return { url: 'https://www.example.com/', body: Buffer.from('<link rel="icon" sizes="32x32" href="/f32.png">') };
  };
  const fetchImage = async (url) => {
    tried.push(url);
    if (url.endsWith('/f32.png')) return { ...png(32), source: url };
    if (url.includes('google.com')) return { ...png(128), source: url };
    return null;
  };
  const best = await discoverLogo('example.com', { fetchPage, fetchImage });
  assert.match(best.source, /google\.com/);
  assert.deepEqual(tried.map(u => new URL(u).pathname), ['/f32.png', '/apple-touch-icon.png', '/s2/favicons']);

  // A big apple-touch-icon on the site wins without touching third parties.
  tried.length = 0;
  const big = await discoverLogo('example.com', {
    fetchPage,
    fetchImage: async (url) => { tried.push(url); return url.endsWith('apple-touch-icon.png') ? { ...png(180), source: url } : null; },
  });
  assert.equal(big.width, 180);
  assert.ok(!tried.some(u => u.includes('google')));
});
