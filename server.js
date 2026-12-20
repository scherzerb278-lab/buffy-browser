import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';
import { fileURLToPath, domainToUnicode } from 'node:url';
import { handleYoutube } from './lib/youtube.js';
import { handleTiktok } from './lib/tiktok.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;
const PREFIX = '/p/';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

// Headers that break embedding or would confuse the proxied page.
const BLOCKED_HEADERS = new Set([
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'permissions-policy',
  'report-to',
  'reporting-endpoints',
  'strict-transport-security',
  'alt-svc',
  'link',
  'set-cookie',
  'set-cookie2',
  'clear-site-data',
  'x-powered-by',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'server',
]);

// Hosts blocked when the shield is on. Deliberately conservative: ad networks,
// ad exchanges and the most common trackers.
const TRACKER_HOSTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'google-analytics.com',
  'googletagmanager.com',
  'googleadservices.com',
  'googletagservices.com',
  '2mdn.net',
  'amazon-adsystem.com',
  'adsrvr.org',
  'adnxs.com',
  'adsafeprotected.com',
  'casalemedia.com',
  'criteo.com',
  'criteo.net',
  'moatads.com',
  'openx.net',
  'pubmatic.com',
  'quantserve.com',
  'rubiconproject.com',
  'scorecardresearch.com',
  'taboola.com',
  'outbrain.com',
  'smartadserver.com',
  'zedo.com',
  'clickagy.com',
  'exelator.com',
  'bluekai.com',
  'krxd.net',
  'hotjar.com',
  'clarity.ms',
  'fullstory.com',
  'mixpanel.com',
  'segment.io',
  'amplitude.com',
  'heapanalytics.com',
  'bat.bing.com',
  'facebook.net',
  'connect.facebook.net',
  'analytics.twitter.com',
  'ads.linkedin.com',
  'px.ads.linkedin.com',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Ports a browser must never let a page reach. These services speak other
 * protocols (mail, SSH, databases, RDP) and are a classic way to bounce
 * requests into a private network.
 */
const UNSAFE_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 70, 79, 87, 95, 101, 102, 103, 104, 109,
  110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161, 162, 179, 389, 427, 465, 512, 513, 514, 515,
  526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1080, 1433, 1521, 1720, 1723,
  1755, 1900, 2000, 2049, 2121, 2375, 2376, 3306, 3389, 4000, 4444, 5000, 5060, 5061, 5432, 5900, 6000, 6379,
  6667, 7001, 8000, 8080, 8888, 9000, 9040, 9050, 9090, 9200, 11211, 27017,
]);

const PRIVATE_HOSTS = new Set(['localhost', 'metadata.google.internal', 'instance-data']);
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet'];
const safetyCache = new Map();

const SHELL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' https: blob: data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "worker-src 'self' blob:",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-dns-prefetch-control': 'off',
};

const stats = { blocked: 0, startedAt: Date.now(), rejected: 0 };
const faviconCache = new Map();

// A single-user local app, so the shield is one server-side flag. This avoids
// depending on cookies, which sandboxed preview frames refuse to set.
let blockerEnabled = true;

/* ------------------------------------------------------------------ utils */

function getCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function isTracker(hostname) {
  const host = hostname.toLowerCase();
  return TRACKER_HOSTS.some((blocked) => host === blocked || host.endsWith('.' + blocked));
}

/* ------------------------------------------------------- request safety */

function isPrivateIp(address) {
  if (net.isIPv4(address)) {
    const [a, b, c] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
    if (a === 169 && b === 254) return true; // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast and reserved
    return false;
  }

  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (/^fe[89ab]/.test(lower)) return true; // link-local
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // unique local
    if (lower.startsWith('::ffff:')) {
      const tail = lower.slice(7);
      if (net.isIPv4(tail)) return isPrivateIp(tail);
      const words = tail.split(':');
      if (words.length === 2) {
        const hi = parseInt(words[0], 16);
        const lo = parseInt(words[1], 16);
        return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
      }
    }
    return false;
  }

  return true; // not an address we understand: refuse it
}

function isPrivateHostname(host) {
  if (PRIVATE_HOSTS.has(host)) return true;
  return PRIVATE_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
}

/**
 * Decide whether a URL may be fetched. Blocks local/private/metadata targets,
 * reserved ports, embedded credentials and hostnames that resolve to a private
 * address (a DNS-rebinding attempt). The lookup result is cached briefly so a
 * busy page does not pay for a DNS query per image.
 */
async function inspectTarget(target) {
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return { ok: false, reason: 'Only http and https addresses can be loaded.' };
  }
  if (target.username || target.password) {
    return { ok: false, reason: 'Addresses with a username or password embedded are blocked.' };
  }

  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return { ok: false, reason: 'That address has no host name.' };
  if (isPrivateHostname(host)) {
    return { ok: false, reason: 'Local and internal addresses are blocked — this browser cannot be used to reach your machine or your network.' };
  }

  const port = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80;
  if (UNSAFE_PORTS.has(port)) {
    return { ok: false, reason: `Port ${port} is reserved for other services, so it is blocked.` };
  }

  if (net.isIP(host)) {
    return isPrivateIp(host)
      ? { ok: false, reason: 'That address is on a private or reserved network.' }
      : { ok: true, address: host };
  }

  const cached = safetyCache.get(host);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.result;

  let result;
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    const bad = records.find((record) => isPrivateIp(record.address));
    result = bad
      ? { ok: false, reason: `That name resolves to a private address (${bad.address}), which is blocked.` }
      : { ok: true, addresses: records.map((record) => record.address) };
  } catch {
    // An unresolvable name will fail at fetch time with a clear error page.
    result = { ok: true, unresolved: true };
  }

  if (safetyCache.size > 2000) safetyCache.clear();
  safetyCache.set(host, { at: Date.now(), result });
  return result;
}

async function guardTarget(res, target) {
  const verdict = await inspectTarget(target);
  if (verdict.ok) return true;
  stats.rejected += 1;
  sendError(res, 403, 'Blocked for your safety', target.href, verdict.reason);
  return false;
}

/** Simple per-address rate limit so the proxy cannot be used as a flood tool. */
const rateHits = new Map();
function tooManyRequests(req) {
  if (!req.url.startsWith(PREFIX) && !req.url.startsWith('/api/')) return false;
  const key = req.socket.remoteAddress || 'local';
  const now = Date.now();
  const entry = rateHits.get(key);
  if (!entry || now - entry.start > 10_000) {
    if (rateHits.size > 500) {
      for (const [address, info] of rateHits) if (now - info.start > 10_000) rateHits.delete(address);
    }
    rateHits.set(key, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > 600;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Turn any URL reference into a proxied path that keeps its query string intact. */
function proxify(value, base) {
  if (typeof value !== 'string') return value;
  const raw = value.trim();
  if (!raw) return value;
  if (raw.startsWith('#') || /^(javascript|data|mailto|tel|blob|about|sms|geo):/i.test(raw)) return value;
  if (raw.startsWith(PREFIX)) return value;
  try {
    const url = new URL(raw, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return value;
    return PREFIX + url.href;
  } catch {
    return value;
  }
}

function proxyRedirect(res, status, location) {
  res.writeHead(status === 303 ? 303 : 302, { location, 'cache-control': 'no-store' });
  res.end();
}

/* -------------------------------------------------------------- rewriting */

function rewriteCss(css, base) {
  return css
    .replace(/url\(\s*("([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi, (match, _q, dq, sq, bare) => {
      const raw = dq !== undefined ? dq : sq !== undefined ? sq : bare;
      if (!raw) return match;
      return `url("${proxify(raw, base)}")`;
    })
    .replace(/@import\s+("([^"]*)"|'([^']*)')/gi, (match, _q, dq, sq) => {
      const raw = dq !== undefined ? dq : sq;
      if (!raw) return match;
      return `@import "${proxify(raw, base)}"`;
    });
}

function rewriteSrcset(value, base) {
  return value
    .split(',')
    .map((candidate) => {
      const trimmed = candidate.trim();
      if (!trimmed) return trimmed;
      const [url, ...descriptor] = trimmed.split(/\s+/);
      return [proxify(url, base), ...descriptor].join(' ');
    })
    .join(', ');
}

const SHIM_TAG = '<script src="/browser-shim.js"></script>';

function rewriteHtml(html, pageUrl) {
  let out = html;

  out = out.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');
  out = out.replace(/<base\b[^>]*>/gi, '');
  out = out.replace(/\sintegrity\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+)/gi, '');

  out = out.replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, (tag) =>
    tag.replace(/url\s*=\s*([^"'>\s;]+)/gi, (match, url) => `url=${proxify(url, pageUrl)}`)
  );

  // Values may be double quoted, single quoted, or bare (unquoted attributes are
  // valid and common in minified pages), so handle all three.
  const attributes = ['href', 'src', 'action', 'formaction', 'poster', 'data-src', 'data-href'];
  for (const attribute of attributes) {
    const pattern = new RegExp(
      String.raw`(\s${attribute}\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))`,
      'gi'
    );
    out = out.replace(pattern, (match, prefix, doubleQuoted, singleQuoted, unquoted) => {
      const value = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
      return `${prefix}"${proxify(value, pageUrl)}"`;
    });
  }

  out = out.replace(/\s(srcset|data-srcset)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, name, _q, dq, sq, bare) => {
    const value = dq ?? sq ?? bare ?? '';
    return ` ${name}="${rewriteSrcset(value, pageUrl)}"`;
  });

  out = out.replace(/\sstyle\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, _q, dq, sq, bare) => {
    const value = dq ?? sq ?? bare ?? '';
    return ` style="${rewriteCss(value, pageUrl)}"`;
  });

  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (match, attrs, css) => {
    return `<style${attrs}>${rewriteCss(css, pageUrl)}</style>`;
  });

  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (tag) => tag + SHIM_TAG);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (tag) => tag + SHIM_TAG);
  } else {
    out = SHIM_TAG + out;
  }

  return out;
}

function decodeBody(buffer, contentType) {
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType || '')?.[1];
  if (!charset || /^utf-?8$/i.test(charset)) return buffer.toString('utf8');
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

function passthroughHeaders(upstream, extraBlocked = []) {
  const headers = {};
  for (const [key, value] of upstream.headers) {
    if (BLOCKED_HEADERS.has(key) || extraBlocked.includes(key)) continue;
    headers[key] = value;
  }
  // Applied to every proxied response: no referrer leakage and no MIME
  // sniffing of a resource that claims to be something else.
  headers['referrer-policy'] = 'no-referrer';
  headers['x-content-type-options'] = 'nosniff';
  return headers;
}

/* ------------------------------------------------------------------ pages */

function errorPage(status, title, detail, targetUrl) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  :root { color-scheme: dark light; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#0d1117; color:#e6edf3;
         font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; padding:32px; }
  .card { max-width:560px; width:100%; background:#161b22; border:1px solid #30363d; border-radius:14px; padding:28px; }
  h1 { font-size:18px; margin:0 0 8px; }
  .code { color:#f0883e; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:13px; }
  p { color:#9da7b3; margin:0 0 14px; }
  .url { word-break:break-all; background:#0d1117; border:1px solid #30363d; border-radius:8px; padding:10px 12px;
         font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; color:#c9d1d9; }
  .row { display:flex; gap:10px; margin-top:18px; flex-wrap:wrap; }
  a.button { text-decoration:none; color:#fff; background:#238636; border-radius:8px; padding:9px 14px; font-weight:600; font-size:13px; }
  a.ghost { background:transparent; border:1px solid #30363d; color:#c9d1d9; }
</style></head>
<body><div class="card">
  <h1><span class="code">${esc(status)}</span> ${esc(title)}</h1>
  <p>${esc(detail)}</p>
  ${targetUrl ? `<div class="url">${esc(targetUrl)}</div>` : ''}
  <div class="row">
    <a class="button" href="${targetUrl ? esc(PREFIX + targetUrl) : '/'}">Try again</a>
    ${targetUrl ? `<a class="button ghost" href="${esc(targetUrl)}" target="_blank" rel="noreferrer">Open directly</a>` : ''}
  </div>
</div></body></html>`;
}

function sendError(res, status, title, targetUrl, detail = '') {
  const body = Buffer.from(errorPage(status, title, detail || 'The request could not be completed.', targetUrl));
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  res.end(body);
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  res.end(body);
}

/* -------------------------------------------------------------- reader mode */

const ARTICLE_TAGS = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE',
  'FIGURE', 'FIGCAPTION', 'IMG', 'A', 'BR', 'HR', 'STRONG', 'EM', 'B', 'I', 'TABLE', 'THEAD',
  'TBODY', 'TR', 'TD', 'TH', 'DIV', 'SPAN', 'SECTION',
]);

function attr(source, name) {
  const match = new RegExp(String.raw`\b${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`, 'i').exec(source);
  if (!match) return '';
  return (match[1] ?? match[2] ?? match[3] ?? '').trim();
}

function extractArticle(html, pageUrl) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() || new URL(pageUrl).hostname;
  const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]?.replace(/<[^>]+>/g, '').trim();

  let body = html;
  const article = /<article\b[^>]*>[\s\S]*?<\/article>/i.exec(html)?.[0];
  if (article && article.replace(/<[^>]+>/g, '').trim().length > 700) body = article;
  else {
    const main = /<main\b[^>]*>[\s\S]*?<\/main>/i.exec(html)?.[0];
    if (main && main.replace(/<[^>]+>/g, '').trim().length > 700) body = main;
    else body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] || html;
  }

  body = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|iframe|svg|form|nav|aside|footer|header|button|select|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|input|link|meta|source)\b[^>]*>/gi, '');

  const cleaned = body.replace(/<(\/?)([a-zA-Z0-9]+)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/g, (match, closing, rawName, attributes) => {
    const tag = rawName.toUpperCase();
    if (!ARTICLE_TAGS.has(tag)) return '';
    const name = tag.toLowerCase();
    if (closing) return `</${name}>`;
    if (tag === 'IMG') {
      const src = attr(attributes, 'src') || attr(attributes, 'data-src') || attr(attributes, 'data-lazy-src');
      if (!src) return '';
      return `<img src="${esc(proxify(src, pageUrl))}" alt="${esc(attr(attributes, 'alt'))}" loading="lazy">`;
    }
    if (tag === 'A') {
      const href = attr(attributes, 'href');
      if (!href) return '<span>';
      return `<a href="${esc(proxify(href, pageUrl))}" rel="noreferrer">`;
    }
    return `<${name}>`;
  });

  const text = cleaned.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const words = text ? text.split(/\s+/).length : 0;

  if (words < 40) return { ok: false, words };

  const accent = '#3b82f6';
  return {
    ok: true,
    words,
    minutes: Math.max(1, Math.round(words / 220)),
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: dark light; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:19px/1.72 Georgia,"Iowan Old Style",serif; }
  @media (prefers-color-scheme: light) { body { --bg:#fbfaf7; --fg:#1b1d22; --muted:#6b7280; --line:#e3e0d8; } }
  @media (prefers-color-scheme: dark) { body { --bg:#12151b; --fg:#e6e9ef; --muted:#98a2b3; --line:#262c37; } }
  .wrap { max-width: 42rem; margin: 0 auto; padding: 56px 24px 96px; }
  .kicker { font: 500 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; letter-spacing:.14em;
            text-transform:uppercase; color:${accent}; margin-bottom:18px; }
  h1 { font-size: clamp(30px, 4.5vw, 42px); line-height:1.16; margin:0 0 14px; letter-spacing:-.02em; }
  .meta { font: 13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; color:var(--muted);
          border-bottom:1px solid var(--line); padding-bottom:20px; margin-bottom:28px; }
  img { max-width:100%; height:auto; border-radius:10px; display:block; margin:26px auto; }
  figure { margin:26px 0; }
  figcaption { font: 13px/1.5 -apple-system,sans-serif; color:var(--muted); text-align:center; }
  a { color:${accent}; }
  h2,h3,h4 { font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; line-height:1.3; margin:34px 0 12px; }
  blockquote { margin:26px 0; padding:2px 0 2px 20px; border-left:3px solid ${accent}; color:var(--muted); font-style:italic; }
  pre { background:var(--line); padding:16px; border-radius:10px; overflow:auto; font-size:14px; }
  code { font-family: ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.86em; }
  table { width:100%; border-collapse:collapse; font: 14px/1.5 -apple-system,sans-serif; }
  td,th { border-bottom:1px solid var(--line); padding:8px; text-align:left; }
  hr { border:0; border-top:1px solid var(--line); margin:34px 0; }
</style></head>
<body><div class="wrap">
  <div class="kicker">Reader mode · ${new URL(pageUrl).hostname.replace(/^www\./, '')}</div>
  <h1>${esc((heading || title).replace(/\s+/g, ' '))}</h1>
  <div class="meta">${words.toLocaleString()} words · about ${Math.max(1, Math.round(words / 220))} min read</div>
  ${cleaned}
</div></body></html>`,
  };
}

/* --------------------------------------------------------------- endpoints */

async function handleProxy(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.writeHead(405, { allow: 'GET, POST' });
    return res.end();
  }

  const rawTarget = req.url.slice(PREFIX.length);
  let target;
  try {
    target = new URL(rawTarget);
  } catch {
    try {
      target = new URL(decodeURIComponent(rawTarget));
    } catch {
      return sendError(res, 400, 'That address is not valid', rawTarget, 'Type a full address such as example.com or https://example.com/path.');
    }
  }

  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return sendError(res, 400, 'Unsupported protocol', target.href, 'Only http and https addresses can be loaded.');
  }

  if (await handleYoutube(req, res, target)) return;
  if (await handleTiktok(req, res, target)) return;

  if (!(await guardTarget(res, target))) return;

  if (blockerEnabled && isTracker(target.hostname)) {
    stats.blocked += 1;
    res.writeHead(204, { 'cache-control': 'no-store', 'x-blocked-by': 'browser-shield' });
    return res.end();
  }

  const headers = {
    'user-agent': USER_AGENT,
    accept: req.headers.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'accept-language': req.headers['accept-language'] || 'en-US,en;q=0.9',
  };
  if (req.headers.range) headers.range = req.headers.range;
  // Send a sensible referer/origin for sites that check them.
  const referer = req.headers.referer || '';
  const refererTarget = /\/p\/(https?:\/\/.+)$/.exec(referer)?.[1];
  if (refererTarget) headers.referer = refererTarget;
  if (req.method === 'POST') headers.origin = target.origin;

  let body;
  if (req.method === 'POST') {
    body = await readRequestBody(req).catch(() => null);
    if (body && req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  }

  let upstream;
  try {
    upstream = await fetch(target.href, {
      method: req.method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    return sendError(res, 502, 'Could not reach this site', target.href, error.message || 'The connection failed.');
  }

  const location = upstream.headers.get('location');
  if (upstream.status >= 300 && upstream.status < 400 && location) {
    return proxyRedirect(res, upstream.status, proxify(location, target.href));
  }

  if (upstream.status === 204 || upstream.status === 304) {
    res.writeHead(upstream.status, passthroughHeaders(upstream));
    return res.end();
  }

  const contentType = upstream.headers.get('content-type') || '';
  const isHtml = /text\/html|application\/xhtml\+xml/i.test(contentType);
  const isCss = /text\/css/i.test(contentType);

  if (isHtml || isCss) {
    const buffer = Buffer.from(await upstream.arrayBuffer());
    const text = decodeBody(buffer, contentType);
    const rewritten = isHtml ? rewriteHtml(text, target.href) : rewriteCss(text, target.href);
    const output = Buffer.from(rewritten, 'utf8');
    const responseHeaders = passthroughHeaders(upstream, ['content-length', 'content-encoding']);
    responseHeaders['content-type'] = isHtml ? 'text/html; charset=utf-8' : 'text/css; charset=utf-8';
    responseHeaders['content-length'] = String(output.length);
    responseHeaders['cache-control'] = 'no-store';
    res.writeHead(upstream.status, responseHeaders);
    return res.end(req.method === 'HEAD' ? undefined : output);
  }

  // fetch already decompressed the body, so the upstream content-encoding and
  // content-length no longer describe these bytes. Sending them would corrupt
  // every gzip'd image, stylesheet and script, so drop both and stream.
  const responseHeaders = passthroughHeaders(upstream, ['content-encoding', 'content-length']);
  res.writeHead(upstream.status, responseHeaders);
  if (!upstream.body || req.method === 'HEAD') return res.end();
  Readable.fromWeb(upstream.body).pipe(res);
}

async function handleReader(req, res) {
  const url = new URL(req.url, 'http://localhost').searchParams.get('url');
  if (!url) return sendError(res, 400, 'No address supplied', null, 'Reader mode needs a page address.');

  let target;
  try {
    target = new URL(url);
  } catch {
    return sendError(res, 400, 'That address is not valid', url);
  }

  if (!(await guardTarget(res, target))) return;

  let html;
  try {
    const upstream = await fetch(target.href, {
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    html = decodeBody(Buffer.from(await upstream.arrayBuffer()), upstream.headers.get('content-type') || 'text/html');
  } catch (error) {
    return sendError(res, 502, 'Could not reach this site', target.href, error.message || '');
  }

  const article = extractArticle(html, target.href);
  if (!article.ok) {
    return sendError(res, 422, 'No article found here', target.href, 'Reader mode could not find a readable article on this page. Open the normal view and try another page.');
  }

  const output = Buffer.from(article.html, 'utf8');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': output.length, 'cache-control': 'no-store' });
  res.end(output);
}

async function handleFavicon(req, res) {
  const raw = new URL(req.url, 'http://localhost').searchParams.get('url');
  let host;
  let origin;
  try {
    const target = new URL(raw);
    const verdict = await inspectTarget(target);
    if (!verdict.ok) {
      res.writeHead(404, { 'cache-control': 'no-store' });
      return res.end();
    }
    host = target.hostname;
    origin = target.origin;
  } catch {
    res.writeHead(400);
    return res.end();
  }

  const cached = faviconCache.get(host);
  if (cached && Date.now() - cached.at < 2 * 60 * 60 * 1000) {
    res.writeHead(200, { 'content-type': cached.type, 'content-length': cached.body.length, 'cache-control': 'public, max-age=7200' });
    return res.end(cached.body);
  }

  const candidates = [`${origin}/favicon.ico`, `https://${host}/favicon.ico`, `https://www.${host}/favicon.ico`];
  for (const candidate of candidates) {
    try {
      const upstream = await fetch(candidate, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(6000) });
      if (!upstream.ok) continue;
      const type = upstream.headers.get('content-type') || 'image/x-icon';
      if (!/image|icon/i.test(type)) continue;
      const body = Buffer.from(await upstream.arrayBuffer());
      if (!body.length || body.length > 512 * 1024) continue;
      if (faviconCache.size > 400) faviconCache.clear();
      faviconCache.set(host, { body, type, at: Date.now() });
      res.writeHead(200, { 'content-type': type, 'content-length': body.length, 'cache-control': 'public, max-age=7200' });
      return res.end(body);
    } catch {
      /* try the next candidate */
    }
  }

  res.writeHead(404, { 'cache-control': 'no-store' });
  res.end();
}

function stripTags(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function handleFeed(req, res) {
  const url = new URL(req.url, 'http://localhost').searchParams.get('url');
  if (!url) return sendJson(res, 400, { error: 'Missing feed url' });

  let target;
  try {
    target = new URL(url);
  } catch {
    return sendJson(res, 400, { error: 'Invalid feed url' });
  }
  const verdict = await inspectTarget(target);
  if (!verdict.ok) return sendJson(res, 403, { error: verdict.reason });

  let upstream;
  try {
    upstream = await fetch(target.href, { headers: { 'user-agent': USER_AGENT, accept: 'application/rss+xml,application/atom+xml,application/xml,text/xml,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    return sendJson(res, 502, { error: error.message || 'Could not reach the feed' });
  }

  if (!upstream.ok) return sendJson(res, 502, { error: `Feed returned ${upstream.status}` });
  const xml = await upstream.text();

  const feedTitle =
    stripTags(/<channel[^>]*>[\s\S]*?<title[^>]*>([\s\S]*?)<\/title>/i.exec(xml)?.[1]) ||
    stripTags(/<feed[^>]*>[\s\S]*?<title[^>]*>([\s\S]*?)<\/title>/i.exec(xml)?.[1]) ||
    new URL(url).hostname;

  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
  const items = blocks.slice(0, 40).map((block) => {
    const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1]);
    let link = stripTags(/<link[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1]);
    if (!link) link = /<link[^>]+href\s*=\s*["']([^"']+)["']/i.exec(block)?.[1] || '';
    const date = stripTags(/<(pubDate|updated|published)[^>]*>([\s\S]*?)<\/\1>/i.exec(block)?.[2]);
    const summary = stripTags(/<(description|summary|content)[^>]*>([\s\S]*?)<\/\1>/i.exec(block)?.[2]).slice(0, 220);
    return { title, link, date, summary };
  }).filter((item) => item.title && item.link);

  return sendJson(res, 200, { title: feedTitle, url, items });
}

let releaseCache = { at: 0, items: [], sources: [] };

const RELEASE_LAUNCHERS = [
  { id: 'steam', label: 'Steam' },
  { id: 'epic', label: 'Epic Games' },
  { id: 'gog', label: 'GOG' },
];

function parseSteamDate(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { label: 'TBA', iso: null };
  if (/^(coming soon|to be announced|tba|tbd|announced)$/i.test(clean)) return { label: 'TBA', iso: null };

  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const us = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(clean);
  const eu = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(clean);

  let month, day, year;
  if (us) {
    month = months[us[1].slice(0, 3).toLowerCase()];
    day = Number(us[2]);
    year = Number(us[3]);
  } else if (eu) {
    month = months[eu[2].slice(0, 3).toLowerCase()];
    day = Number(eu[1]);
    year = Number(eu[3]);
  }
  if (month && day >= 1 && day <= 31) {
    return { label: clean, iso: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` };
  }
  return { label: clean, iso: null };
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function releaseKey(title, iso) {
  return `${String(title).toLowerCase().replace(/\s+/g, ' ').trim()}|${iso || 'tba'}`;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

async function loadSteamReleases() {
  const items = [];
  const seen = new Set();

  for (let page = 0; page < 5; page += 1) {
    const endpoint = `https://store.steampowered.com/search/results/?query&start=${page * 100}&count=100&sort_by=ReleaseDate&filter=comingsoon&infinite=1&json=1`;
    let payload;
    try {
      const upstream = await fetch(endpoint, {
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      payload = await upstream.json();
    } catch {
      continue;
    }
    const html = payload?.results_html || '';
    if (!html) continue;

    for (const chunk of html.split('data-ds-appid="').slice(1)) {
      const end = chunk.indexOf('</a>');
      const body = end === -1 ? chunk : chunk.slice(0, end);
      const appid = chunk.slice(0, chunk.indexOf('"'));
      const title = decodeEntities(/<span class="title">([^<]+)<\/span>/.exec(body)?.[1] || '').trim();
      const dateText = /class="search_released[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(body)?.[1] || '';
      const image = /<img src="([^"]+)"/.exec(body)?.[1] || '';
      if (!/^\d+$/.test(appid) || !title || seen.has(appid)) continue;
      seen.add(appid);
      const date = parseSteamDate(dateText);
      if (date.iso && date.iso < todayIso()) continue;
      items.push({
        title,
        date: date.label,
        iso: date.iso,
        image: image.split('?')[0],
        url: `https://store.steampowered.com/app/${appid}/`,
        source: 'steam',
      });
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  return items;
}

async function loadEpicReleases() {
  const items = [];

  // egdata mirrors the public Epic catalogue, including an upcoming feed.
  for (let page = 1; page <= 2; page += 1) {
    let payload;
    try {
      const upstream = await fetch(`https://api.egdata.app/offers/upcoming?limit=60&page=${page}`, {
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      payload = await upstream.json();
    } catch {
      break;
    }
    const elements = payload?.elements || [];
    for (const offer of elements) {
      const title = String(offer.title || '').trim();
      if (!title) continue;
      const iso = /^\d{4}-\d{2}-\d{2}/.test(offer.releaseDate || '') ? offer.releaseDate.slice(0, 10) : null;
      if (iso && iso < todayIso()) continue;
      const images = offer.keyImages || [];
      const image =
        images.find((entry) => /OfferImageWide/i.test(entry.type))?.url ||
        images.find((entry) => /Thumbnail/i.test(entry.type))?.url ||
        images.find((entry) => /OfferImageTall/i.test(entry.type))?.url ||
        '';
      const slug = offer.urlSlug || offer.productSlug || offer.id;
      items.push({
        title,
        date: iso || 'TBA',
        iso,
        image: String(image).split('?')[0],
        // Epic's storefront answers server-side requests with a Cloudflare
        // challenge, so link to the public Epic catalogue mirror instead of a
        // page that would fail inside the proxy.
        url: `https://egdata.app/offers/${offer.id}`,
        storeUrl: `https://store.epicgames.com/en-US/p/${slug}`,
        source: 'epic',
      });
    }
    if (elements.length < 60) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  return items;
}

async function loadGogReleases() {
  const items = [];

  for (let page = 1; page <= 6; page += 1) {
    let payload;
    try {
      const upstream = await fetch(
        `https://catalog.gog.com/v1/catalog?productType=in:game&releaseStatuses=in:upcoming&order=:releaseDate:asc&limit=60&page=${page}&countryCode=US&locale=en-US`,
        { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }
      );
      payload = await upstream.json();
    } catch {
      break;
    }

    const products = payload?.products || [];
    for (const product of products) {
      const title = String(product.title || '').trim();
      if (!title) continue;
      const raw = String(product.releaseDate || '');
      const iso = /^\d{4}\.\d{2}\.\d{2}$/.test(raw) ? raw.replace(/\./g, '-') : null;
      // The GOG "upcoming" flag also includes undated and delisted catalogue
      // entries, so only real future dates make it into a day-by-day calendar.
      if (!iso || iso < todayIso()) continue;
      items.push({
        title,
        date: iso || raw || 'TBA',
        iso,
        image: product.coverHorizontal || product.coverVertical || '',
        url: product.storeLink || `https://www.gog.com/en/game/${product.slug}`,
        source: 'gog',
      });
    }

    if (!payload?.pages || page >= payload.pages) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  return items;
}

async function handleReleases(req, res) {
  if (releaseCache.items.length && Date.now() - releaseCache.at < 15 * 60 * 1000) {
    return sendJson(res, 200, {
      updated: releaseCache.at,
      cached: true,
      items: releaseCache.items,
      sources: releaseCache.sources,
      total: releaseCache.items.length,
    });
  }

  const loaders = [
    ['steam', loadSteamReleases],
    ['epic', loadEpicReleases],
    ['gog', loadGogReleases],
  ];
  const settled = await Promise.allSettled(loaders.map(([, loader]) => loader()));

  const merged = new Map();
  const sources = [];

  settled.forEach((result, index) => {
    const id = loaders[index][0];
    const label = RELEASE_LAUNCHERS.find((entry) => entry.id === id)?.label || id;

    if (result.status !== 'fulfilled') {
      sources.push({ id, label, ok: false, count: 0, error: String(result.reason?.message || result.reason || 'Failed') });
      return;
    }

    const list = result.value;
    sources.push({ id, label, ok: true, count: list.length, error: null });

    for (const item of list) {
      const key = releaseKey(item.title, item.iso);
      const existing = merged.get(key);
      if (existing) {
        if (!existing.sources.includes(id)) existing.sources.push(id);
        if (!existing.image && item.image) existing.image = item.image;
        continue;
      }
      merged.set(key, { ...item, id: key, sources: [id] });
    }
  });

  if (!merged.size) {
    if (releaseCache.items.length) {
      return sendJson(res, 200, {
        updated: releaseCache.at,
        cached: true,
        stale: true,
        items: releaseCache.items,
        sources: releaseCache.sources,
        total: releaseCache.items.length,
      });
    }
    return sendJson(res, 502, { error: 'Could not reach any launcher calendar' });
  }

  const items = [...merged.values()].sort((a, b) => {
    const left = a.iso || '9999-99-99';
    const right = b.iso || '9999-99-99';
    return left === right ? a.title.localeCompare(b.title) : left.localeCompare(right);
  });

  releaseCache = { at: Date.now(), items, sources };
  return sendJson(res, 200, { updated: releaseCache.at, cached: false, items, sources, total: items.length });
}

async function handleDownload(req, res) {
  const url = new URL(req.url, 'http://localhost').searchParams.get('url');
  if (!url) return sendJson(res, 400, { error: 'Missing url' });

  let target;
  try {
    target = new URL(url);
  } catch {
    return sendJson(res, 400, { error: 'Invalid url' });
  }

  const verdict = await inspectTarget(target);
  if (!verdict.ok) return sendJson(res, 403, { error: verdict.reason });

  let upstream;
  try {
    upstream = await fetch(target.href, { headers: { 'user-agent': USER_AGENT }, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    return sendJson(res, 502, { error: error.message || 'Download failed' });
  }

  if (!upstream.ok) return sendJson(res, 502, { error: `Server returned ${upstream.status}` });

  const name = decodeURIComponent(path.basename(target.pathname)) || target.hostname.replace(/\./g, '-') + '.html';
  const type = upstream.headers.get('content-type') || 'application/octet-stream';
  res.writeHead(200, {
    'content-type': type,
    'content-disposition': `attachment; filename="${name.replace(/["\\]/g, '')}"`,
    'cache-control': 'no-store',
  });
  if (!upstream.body) return res.end();
  Readable.fromWeb(upstream.body).pipe(res);
}

/* ------------------------------------------------------------- site audit */

function inspectTls(host) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let socket;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      try {
        socket?.destroy();
      } catch {
        /* already closed */
      }
      resolve({ host, ms: Date.now() - started, ...payload });
    };

    try {
      socket = tls.connect({ host, servername: host, port: 443, rejectUnauthorized: false });
    } catch (error) {
      return finish({ ok: false, error: error.message });
    }

    socket.setTimeout(8000);
    socket.once('timeout', () => finish({ ok: false, error: 'The TLS handshake timed out.' }));
    socket.once('error', (error) => finish({ ok: false, error: error.code || error.message }));
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate() || {};
      const cipher = socket.getCipher() || {};
      const validTo = cert.valid_to || null;
      finish({
        ok: true,
        authorized: Boolean(socket.authorized),
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
        protocol: socket.getProtocol(),
        cipher: cipher.name || null,
        issuer: cert.issuer?.O || cert.issuer?.CN || null,
        subject: cert.subject?.CN || null,
        altNames: cert.subjectaltname || null,
        validFrom: cert.valid_from || null,
        validTo,
        daysLeft: validTo ? Math.round((new Date(validTo).getTime() - Date.now()) / 86_400_000) : null,
      });
    });
  });
}

function detectMixedScript(host) {
  if (!host) return false;
  const latin = /\p{Script=Latin}/u.test(host);
  if (!latin) return false;
  return /\p{Script=Cyrillic}/u.test(host) || /\p{Script=Greek}/u.test(host);
}

async function handleTls(req, res) {
  const raw = new URL(req.url, 'http://localhost').searchParams.get('host') || '';
  const host = raw.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].trim().toLowerCase();
  if (!host || !/^[a-z0-9.-]+$/.test(host) || host.includes('..')) {
    return sendJson(res, 400, { error: 'Invalid host name' });
  }
  const verdict = await inspectTarget(new URL(`https://${host}/`));
  if (!verdict.ok) return sendJson(res, 403, { error: verdict.reason });
  return sendJson(res, 200, await inspectTls(host));
}

async function handleSiteSecurity(req, res) {
  const raw = new URL(req.url, 'http://localhost').searchParams.get('url');
  let target;
  try {
    target = new URL(raw);
  } catch {
    return sendJson(res, 400, { error: 'Invalid url' });
  }

  const verdict = await inspectTarget(target);
  if (!verdict.ok) return sendJson(res, 403, { error: verdict.reason });

  const started = Date.now();
  let response = null;
  let error = null;

  const fetchHeaders = async (method) => {
    const upstream = await fetch(target.href, {
      method,
      redirect: 'follow',
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      signal: AbortSignal.timeout(method === 'HEAD' ? 10_000 : 14_000),
    });
    return upstream;
  };

  try {
    response = await fetchHeaders('HEAD');
    if (response.status === 405 || response.status === 501) throw new Error('HEAD is not supported');
  } catch {
    try {
      response = await fetchHeaders('GET');
    } catch (errorCaught) {
      error = errorCaught.message || 'Could not reach this site';
    }
  }
  try {
    await response?.body?.cancel();
  } catch {
    /* body already consumed */
  }

  const finalUrl = response?.url || target.href;
  let finalTarget;
  try {
    finalTarget = new URL(finalUrl);
  } catch {
    finalTarget = target;
  }

  const header = (name) => {
    const value = response?.headers.get(name);
    return value ? String(value).slice(0, 400) : null;
  };
  const unicodeHost = domainToUnicode(finalTarget.hostname);

  return sendJson(res, 200, {
    url: target.href,
    finalUrl,
    status: response?.status ?? null,
    https: finalTarget.protocol === 'https:',
    redirected: finalUrl !== target.href,
    ms: Date.now() - started,
    error,
    host: finalTarget.hostname,
    unicodeHost,
    isPunycode: /(^|\.)xn--/i.test(finalTarget.hostname),
    mixedScript: detectMixedScript(unicodeHost),
    ipLiteral: net.isIP(finalTarget.hostname.replace(/^\[|\]$/g, '')) !== 0,
    headers: {
      hsts: header('strict-transport-security'),
      csp: header('content-security-policy'),
      xfo: header('x-frame-options'),
      xcto: header('x-content-type-options'),
      referrer: header('referrer-policy'),
      permissions: header('permissions-policy'),
      server: header('server'),
    },
    tls: finalTarget.protocol === 'https:' ? await inspectTls(finalTarget.hostname) : null,
  });
}

function readRequestBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------ buffy search */

// Buffy Search is the shell's own engine: one query fans out to a handful of
// open sources, results are merged here and nothing about the visitor is kept.
const SEARCH_CACHE_MS = 5 * 60 * 1000;
const searchCache = new Map();

function cleanText(value) {
  return stripTags(
    String(value || '')
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  ).slice(0, 260);
}

const SEARCH_AGENT = 'BuffySearch/1.0 (meta search; +https://freebuff.com)';

async function searchFetch(url, accept = 'text/html', json = false, agent = USER_AGENT) {
  const response = await fetch(url, {
    headers: { 'user-agent': agent, 'accept-language': 'en-US,en;q=0.9', accept },
    redirect: 'follow',
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return json ? response.json() : response.text();
}

// Marginalia throttles bursts with a one-second wait page, so calls are queued
// and its retry token is honoured instead of dropping the source.
let marginaliaGate = Promise.resolve();
let marginaliaAt = 0;

function withMarginaliaGate(task) {
  const run = async () => {
    const pause = Math.max(0, 1100 - (Date.now() - marginaliaAt));
    if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
    marginaliaAt = Date.now();
    return task();
  };
  marginaliaGate = marginaliaGate.then(run, run);
  return marginaliaGate;
}

async function searchWeb(query) {
  return withMarginaliaGate(async () => {
    const start = `https://old-search.marginalia.nu/search?query=${encodeURIComponent(query)}`;
    let html = await searchFetch(start);
    for (let attempt = 0; attempt < 2 && /Wait For A Moment/i.test(html); attempt += 1) {
      const retry = decodeEntities(/href="([^"]*sst=[^"]*)"/i.exec(html)?.[1] || '').replace(/&amp;/g, '&');
      await new Promise((resolve) => setTimeout(resolve, 1400 + attempt * 600));
      if (!retry) break;
      html = await searchFetch(new URL(retry, 'https://old-search.marginalia.nu').href);
    }
    const results = [];
    for (const block of html.split(/<section[^>]*class="card search-result"/i).slice(1)) {
      const heading = /class="title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (!heading) continue;
      const description = /<p class="description">([\s\S]*?)<\/p>/i.exec(block);
      results.push({
        title: cleanText(heading[2]),
        url: decodeEntities(heading[1]),
        snippet: description ? cleanText(description[1]) : '',
        source: 'web',
      });
    }
    return results;
  });
}

async function searchWikipedia(query) {
  const data = await searchFetch(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json&formatversion=2`,
    'application/json',
    true,
    SEARCH_AGENT
  );
  return (data?.query?.search || []).map((hit) => ({
    title: cleanText(hit.title),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(hit.title).replace(/ /g, '_'))}`,
    snippet: cleanText(hit.snippet),
    source: 'wikipedia',
  }));
}

async function searchNews(query) {
  const data = await searchFetch(
    `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=5`,
    'application/json',
    true
  );
  return (data?.hits || [])
    .filter((hit) => hit.title)
    .map((hit) => ({
      title: cleanText(hit.title),
      url: hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`,
      snippet: `${hit.points || 0} points · ${hit.num_comments || 0} comments · by ${hit.author || 'unknown'}`,
      source: 'news',
    }));
}

async function searchStack(query) {
  const data = await searchFetch(
    `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(query)}&site=stackoverflow&pagesize=3&filter=withbody`,
    'application/json',
    true
  );
  return (data?.items || []).map((item) => ({
    title: cleanText(item.title),
    url: item.link,
    snippet: cleanText(item.body),
    source: 'stack',
  }));
}

async function searchGithub(query) {
  const data = await searchFetch(
    `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=3`,
    'application/vnd.github+json',
    true
  );
  return (data?.items || []).map((repo) => ({
    title: repo.full_name,
    url: repo.html_url,
    snippet: cleanText(`${repo.description || 'No description'}${repo.language ? ` · ${repo.language}` : ''} · ${repo.stargazers_count ?? 0} stars`),
    source: 'github',
  }));
}

async function searchBooks(query) {
  const data = await searchFetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=3`, 'application/json', true);
  return (data?.docs || [])
    .filter((doc) => doc.key)
    .map((doc) => ({
      title: cleanText(doc.title),
      url: `https://openlibrary.org${doc.key}`,
      snippet: cleanText([doc.author_name?.[0], doc.first_publish_year].filter(Boolean).join(' · ')),
      source: 'books',
    }));
}

async function handleSearch(req, res) {
  const query = (new URL(req.url, 'http://localhost').searchParams.get('q') || '').trim().slice(0, 200);
  if (!query) return sendJson(res, 400, { error: 'Type something to search for.' });

  const cacheKey = query.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_MS) {
    return sendJson(res, 200, { ...cached.payload, cached: true });
  }

  const started = Date.now();
  const [web, wikipedia, news, github, stack, books] = await Promise.all([
    searchWeb(query).catch(() => []),
    searchWikipedia(query).catch(() => []),
    searchNews(query).catch(() => []),
    searchGithub(query).catch(() => []),
    searchStack(query).catch(() => []),
    searchBooks(query).catch(() => []),
  ]);

  // Round-robin the shelves so one source cannot bury the others.
  const shelves = [
    web.slice(0, 8),
    wikipedia.slice(0, 3),
    news.slice(0, 3),
    github.slice(0, 3),
    stack.slice(0, 2),
    books.slice(0, 2),
  ];
  const results = [];
  const seen = new Set();
  const add = (item) => {
    if (!item || !/^https?:\/\//i.test(item.url || '')) return;
    const key = item.url.split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };
  for (const shelf of shelves) for (const item of shelf) add(item);
  for (const item of [...web, ...wikipedia, ...news, ...github, ...stack, ...books]) {
    if (results.length >= 24) break;
    add(item);
  }

  const sources = {};
  for (const item of results) sources[item.source] = (sources[item.source] || 0) + 1;

  const payload = { query, results, sources, total: results.length, tookMs: Date.now() - started };
  if (searchCache.size > 80) searchCache.clear();
  searchCache.set(cacheKey, { at: Date.now(), payload });
  return sendJson(res, 200, payload);
}

async function serveStatic(req, res) {
  const pathname = decodeURIComponent(req.url.split('?')[0].split('#')[0]);
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'content-length': data.length,
      // The shell is edited in place while it is open; never serve a stale copy.
      'cache-control': 'no-store',
      ...SECURITY_HEADERS,
      'content-security-policy': SHELL_CSP,
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (tooManyRequests(req)) {
      res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '10', 'cache-control': 'no-store' });
      return res.end('Too many requests — give it a moment and try again.');
    }
    if (req.url.startsWith(PREFIX)) return await handleProxy(req, res);
    if (req.url.startsWith('/reader')) return await handleReader(req, res);
    if (req.url.startsWith('/api/favicon')) return await handleFavicon(req, res);
    if (req.url.startsWith('/api/blocker')) {
      if (req.method === 'POST') {
        const body = await readRequestBody(req, 8192).catch(() => null);
        try {
          blockerEnabled = Boolean(JSON.parse(body?.toString('utf8') || '{}').enabled);
        } catch {
          blockerEnabled = true;
        }
      }
      return sendJson(res, 200, { enabled: blockerEnabled, blocked: stats.blocked, trackers: TRACKER_HOSTS.length });
    }
    if (req.url.startsWith('/api/search')) return await handleSearch(req, res);
    if (req.url.startsWith('/api/feed')) return await handleFeed(req, res);
    if (req.url.startsWith('/api/releases')) return await handleReleases(req, res);
    if (req.url.startsWith('/api/download')) return await handleDownload(req, res);
    if (req.url.startsWith('/api/tls')) return await handleTls(req, res);
    if (req.url.startsWith('/api/site-security')) return await handleSiteSecurity(req, res);
    if (req.url.startsWith('/api/stats')) {
      return sendJson(res, 200, {
        blocked: stats.blocked,
        startedAt: stats.startedAt,
        trackers: TRACKER_HOSTS.length,
        rejected: stats.rejected,
        csp: true,
      });
    }
    if (req.url.startsWith('/favicon.ico')) {
      res.writeHead(204);
      return res.end();
    }
    return await serveStatic(req, res);
  } catch (error) {
    console.error('Request failed:', error);
    if (!res.headersSent) sendError(res, 500, 'Something went wrong', null, error.message || '');
    else res.end();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Browser running at http://localhost:${PORT}`);
});
