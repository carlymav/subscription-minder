// Logo discovery. For a domain we try, in order:
//   1. the site's own declared icons (apple-touch-icon, <link rel=icon sizes=...>)
//   2. /apple-touch-icon.png
//   3. Google's favicon service (128px)
//   4. DuckDuckGo's icon service
// and keep the first image that is reasonably large (falling back to the
// biggest one we saw). Results — including "nothing found" — are cached.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const UA = 'Mozilla/5.0 (compatible; SubscriptionMinder/0.1; +logo-fetch)';
const MAX_HTML = 512 * 1024;
const MAX_IMAGE = 512 * 1024;
const TIMEOUT_MS = 6000;
const GOOD_SIZE = 64;
const CACHE_OK_MS = 30 * 86400 * 1000;   // re-fetch found logos monthly
const CACHE_MISS_MS = 3 * 86400 * 1000;  // retry misses after 3 days

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/** Normalise user input ("https://www.Netflix.com/browse") to a bare hostname, or null. */
export function normalizeDomain(input) {
  if (!input || typeof input !== 'string') return null;
  let s = input.trim().toLowerCase();
  if (!s) return null;
  try {
    if (!/^[a-z]+:\/\//.test(s)) s = `https://${s}`;
    s = new URL(s).hostname;
  } catch {
    return null;
  }
  s = s.replace(/\.$/, '');
  if (isIP(s) || !DOMAIN_RE.test(s)) return null;
  if (s === 'localhost' || s.endsWith('.localhost') || s.endsWith('.local') || s.endsWith('.internal')) return null;
  return s;
}

export function isPrivateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6 === '::' || v6 === '::1') return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v6);
}

async function assertPublicHost(hostname) {
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new Error('private address');
    return;
  }
  // Behind an egress proxy the proxy resolves names, and local DNS may not work.
  if (process.env.LOGO_SKIP_DNS_CHECK === '1') return;
  const addrs = await lookup(hostname, { all: true });
  if (!addrs.length || addrs.some(a => isPrivateAddress(a.address))) throw new Error('private address');
}

/** fetch() with a timeout, a size cap, and SSRF checks on every redirect hop. */
export async function safeFetch(url, { maxBytes, accept } = {}) {
  let current = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    if (current.protocol !== 'https:' && current.protocol !== 'http:') throw new Error('bad protocol');
    await assertPublicHost(current.hostname);
    const res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': UA, accept: accept || '*/*' },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current);
      await res.body?.cancel();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) {
      await res.body?.cancel();
      throw new Error('too large');
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new Error('too large');
      chunks.push(chunk);
    }
    return { url: current.href, headers: res.headers, body: Buffer.concat(chunks) };
  }
  throw new Error('too many redirects');
}

/** Pull icon candidates out of a page's <head>, best guesses first. */
export function parseIconLinks(html, baseUrl) {
  const out = [];
  const linkRe = /<link\b[^>]*>/gi;
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
    return m ? (m[2] ?? m[3] ?? m[4] ?? '') : null;
  };
  for (const [tag] of html.matchAll(linkRe)) {
    const rel = (attr(tag, 'rel') || '').toLowerCase().split(/\s+/);
    const href = attr(tag, 'href');
    if (!href) continue;
    let score;
    if (rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')) score = 180;
    else if (rel.includes('icon')) score = 16; // unsized: usually a tiny favicon
    else if (rel.includes('mask-icon')) continue; // monochrome; poor as a logo
    else continue;
    const sizes = attr(tag, 'sizes');
    if (sizes) {
      const m = sizes.match(/(\d+)x(\d+)/i);
      if (m) score = Number(m[1]);
      else if (/any/i.test(sizes)) score = 256;
    }
    const type = (attr(tag, 'type') || '').toLowerCase();
    if (type.includes('svg') || /\.svg(\?|$)/i.test(href)) score = Math.max(score, 200);
    try {
      out.push({ url: new URL(href.replace(/&amp;/g, '&'), baseUrl).href, score });
    } catch { /* ignore bad hrefs */ }
  }
  // Prefer the biggest icon, but anything above 512 is no better for us.
  return out.sort((a, b) => Math.min(b.score, 512) - Math.min(a.score, 512)).map(c => c.url);
}

/** Identify an image by its bytes and read its pixel size where cheap. */
export function sniffImage(buf) {
  if (buf.length < 12) return null;
  // PNG
  if (buf.readUInt32BE(0) === 0x89504e47) {
    return { type: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf.toString('ascii', 0, 4) === 'GIF8') {
    return { type: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // ICO: pick the largest entry
  if (buf.readUInt32LE(0) === 0x00010000) {
    const count = buf.readUInt16LE(4);
    let best = 0;
    for (let i = 0; i < count && 6 + i * 16 + 16 <= buf.length; i++) {
      const w = buf[6 + i * 16] || 256;
      best = Math.max(best, w);
    }
    return { type: 'image/x-icon', width: best, height: best };
  }
  // WebP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    let width = 0;
    if (chunk === 'VP8X' && buf.length >= 30) width = 1 + buf.readUIntLE(24, 3);
    else if (chunk === 'VP8L' && buf.length >= 25) width = 1 + (buf.readUInt16LE(21) & 0x3fff);
    else if (chunk === 'VP8 ' && buf.length >= 30) width = buf.readUInt16LE(26) & 0x3fff;
    return { type: 'image/webp', width, height: width };
  }
  // JPEG: walk segments to the first SOF marker
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'image/jpeg', width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return { type: 'image/jpeg', width: 0, height: 0 };
  }
  // SVG (scalable, so treat as large)
  const head = buf.toString('utf8', 0, Math.min(buf.length, 1024)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return { type: 'image/svg+xml', width: 512, height: 512 };
  }
  return null;
}

async function tryImage(url) {
  try {
    const { body } = await safeFetch(url, { maxBytes: MAX_IMAGE, accept: 'image/*' });
    const info = sniffImage(body);
    if (!info) return null;
    return { ...info, data: body, source: url };
  } catch {
    return null;
  }
}

/** Find the best logo for a domain. Network only; no caching. */
export async function discoverLogo(domain, { fetchImage = tryImage, fetchPage = safeFetch } = {}) {
  const seen = new Set();
  let best = null;
  const consider = async (url) => {
    if (seen.has(url)) return false;
    seen.add(url);
    const img = await fetchImage(url);
    if (!img) return false;
    if (!best || img.width > best.width) best = img;
    return img.width >= GOOD_SIZE;
  };

  // 1. Declared icons on the home page (try the bare domain, then www.)
  for (const host of domain.startsWith('www.') ? [domain] : [domain, `www.${domain}`]) {
    let page;
    try {
      page = await fetchPage(`https://${host}/`, { maxBytes: MAX_HTML, accept: 'text/html' });
    } catch {
      continue;
    }
    const html = page.body.toString('utf8');
    for (const url of parseIconLinks(html, page.url).slice(0, 4)) {
      if (await consider(url)) return best;
    }
    if (await consider(new URL('/apple-touch-icon.png', page.url).href)) return best;
    break;
  }

  // 2. Public favicon services
  const services = [
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`,
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`,
  ];
  for (const url of services) {
    if (await consider(url)) return best;
  }
  return best;
}

const inflight = new Map();

/** Cached lookup. Returns {content_type, data} or null. */
export async function getLogo(db, domain, { discover = discoverLogo, now = Date.now() } = {}) {
  const row = db.prepare('SELECT content_type, data, fetched_at FROM logos WHERE domain = ?').get(domain);
  if (row) {
    const age = now - row.fetched_at;
    if (row.data && age < CACHE_OK_MS) return { content_type: row.content_type, data: Buffer.from(row.data) };
    if (!row.data && age < CACHE_MISS_MS) return null;
  }
  if (!inflight.has(domain)) {
    inflight.set(domain, (async () => {
      try {
        const found = await discover(domain);
        if (!found && row?.data) {
          // Refresh failed; keep the old logo and try again next cycle.
          db.prepare('UPDATE logos SET fetched_at = ? WHERE domain = ?').run(now, domain);
          return null;
        }
        db.prepare(`INSERT INTO logos (domain, content_type, data, source, fetched_at) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(domain) DO UPDATE SET content_type = excluded.content_type, data = excluded.data,
                    source = excluded.source, fetched_at = excluded.fetched_at`)
          .run(domain, found?.type ?? null, found?.data ?? null, found?.source ?? null, now);
        return found ? { content_type: found.type, data: found.data } : null;
      } finally {
        inflight.delete(domain);
      }
    })());
  }
  const result = await inflight.get(domain);
  // A stale-but-present logo beats nothing if the refresh failed.
  if (!result && row?.data) return { content_type: row.content_type, data: Buffer.from(row.data) };
  return result;
}
