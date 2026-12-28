// Node mirror of remote/relay/relay.php. Zero dependencies. Binds 127.0.0.1 only.
import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isIPv4, isIPv6 } from 'node:net';

const MAX_RAW = 20000;
const MAX_BODY = 16384;
const MAILBOX_MAX = 50;
const RECV_MAX = 20;
const MSG_TTL = 10 * 60 * 1000;
const PAIR_IDLE = 30 * 24 * 3600 * 1000;
const UNUSED_TTL = 3600 * 1000; // a slot never used after it was opened
const RATE_MAX = 20;
const RATE_WINDOW = 3600 * 1000;
const MAX_PAIRS = 1000;
const MAX_DEPTH = 16;

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
const TO_SET = ['vault', 'phone'];

const ERRORS = {
  invalid: 'Invalid request.',
  unauthorized: 'Unauthorized.',
  too_large: 'Request too large.',
  mailbox_full: 'Mailbox full.',
  rate_limited: 'Rate limited.',
  exists: 'Already exists.',
  not_found: 'Not found.',
  method_not_allowed: 'Method not allowed.',
  server_error: 'Server error.',
};

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (buf) => createHash('sha256').update(buf).digest();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function depthOf(v) {
  if (v === null || typeof v !== 'object') return 0;
  let max = 0;
  for (const k of Object.keys(v)) max = Math.max(max, depthOf(v[k]));
  return 1 + max;
}

// What the rate limit counts: an IPv4 address, the first 64 bits of an IPv6 one; an IPv4-mapped address counts as its IPv4.
export function networkOf(address) {
  if (isIPv4(address)) return address;
  if (!isIPv6(address) || address.includes('%')) return 'unknown'; // one shared bucket
  const [head, tail] = new URL(`http://[${address}]/`).hostname.slice(1, -1).split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = (tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]).map((g) => parseInt(g, 16));
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.');
  return groups.slice(0, 4).map((g) => g.toString(16)).join(':');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const cl = req.headers['content-length'];
    if (cl !== undefined && Number(cl) > MAX_RAW) {
      req.resume();
      reject(new ApiError(413, 'too_large'));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > MAX_RAW) {
        done = true;
        chunks.length = 0;
        reject(new ApiError(413, 'too_large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', () => {
      if (!done) {
        done = true;
        reject(new ApiError(400, 'invalid'));
      }
    });
  });
}

function parseObject(buf) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new ApiError(400, 'invalid');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid');
  }
  if (!isObject(data) || depthOf(data) > MAX_DEPTH) throw new ApiError(400, 'invalid');
  return data;
}

function lastParam(url, name) {
  const all = url.searchParams.getAll(name);
  return all.length ? all[all.length - 1] : null;
}

// Same policy as web/.htaccess, so local runs and tests exercise the strict CSP (no inline script or style).
const cspFor = (api) => "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' " + api + "; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

// `quantum` ({ api, site }) stands for the Cosmic account in tests: the app's config.js and the CSP name it instead of the real one.
// `clientAddress(req)` is for tests only: it says which address a request comes from.
export async function startRelay({ port = 0, webDir, now = Date.now, limits = {}, quantum, clientAddress = (req) => req.socket.remoteAddress } = {}) {
  const CSP = cspFor(quantum ? quantum.api : 'https://quantum.txmska.com');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = await realpath(webDir ?? path.join(here, '..', 'web'));
  const maxPairs = limits.maxPairs ?? MAX_PAIRS;
  const rateMax = limits.rateMax ?? RATE_MAX; // tests that open many slots from one address raise it; the PHP relay keeps 20 an hour

  const pairs = new Map(); // pairId -> { accessHash, opened, used, last, boxes: { vault: [], phone: [] } }
  const rates = new Map(); // hashed network -> [ms]
  const salt = randomBytes(32);
  let seq = 0;

  function sweepPair(pair, t) {
    for (const to of TO_SET) {
      pair.boxes[to] = pair.boxes[to].filter((m) => t - m.at <= MSG_TTL);
    }
  }

  const unusedExpired = (pair, t) => !pair.used && t - pair.opened > UNUSED_TTL;

  function sweepAll(t) {
    for (const [id, pair] of pairs) {
      if (t - pair.last > PAIR_IDLE || unusedExpired(pair, t)) pairs.delete(id);
      else sweepPair(pair, t);
    }
    for (const [k, list] of rates) {
      if (!list.some((x) => t - x < RATE_WINDOW)) rates.delete(k);
    }
  }

  function tokenOk(accessHash, token) {
    if (typeof token !== 'string' || !HASH_RE.test(token)) return false;
    const calc = Buffer.from(b64u(sha256(Buffer.from(token, 'base64url'))));
    const known = Buffer.from(accessHash);
    return calc.length === known.length && timingSafeEqual(calc, known);
  }

  function authed(pairId, req) {
    const pair = pairs.get(pairId);
    if (!pair || !tokenOk(pair.accessHash, req.headers['x-relay-token'])) {
      throw new ApiError(401, 'unauthorized');
    }
    if (unusedExpired(pair, now())) {
      pairs.delete(pairId);
      throw new ApiError(401, 'unauthorized');
    }
    pair.used = true;
    return pair;
  }

  async function api(req, res, url) {
    const op = lastParam(url, 'op');
    const methods = { open: 'POST', send: 'POST', close: 'POST', recv: 'GET' };
    if (op === null || !Object.hasOwn(methods, op)) throw new ApiError(404, 'not_found');
    if (req.method !== methods[op]) throw new ApiError(405, 'method_not_allowed');
    const t = now();

    if (op === 'open') {
      const data = parseObject(await readBody(req));
      const { pairId, accessHash } = data;
      if (typeof pairId !== 'string' || !ID_RE.test(pairId)) throw new ApiError(400, 'invalid');
      if (typeof accessHash !== 'string' || !HASH_RE.test(accessHash)) throw new ApiError(400, 'invalid');
      sweepAll(t);
      const key = b64u(sha256(Buffer.concat([salt, Buffer.from(networkOf(clientAddress(req) ?? ''))])));
      const list = (rates.get(key) ?? []).filter((x) => t - x < RATE_WINDOW);
      if (list.length >= rateMax) throw new ApiError(429, 'rate_limited');
      list.push(t);
      rates.set(key, list);
      if (pairs.size >= maxPairs) throw new ApiError(429, 'rate_limited');
      if (pairs.has(pairId)) throw new ApiError(409, 'exists');
      pairs.set(pairId, { accessHash, opened: t, used: false, last: t, boxes: { vault: [], phone: [] } });
      return [201, { ok: true }];
    }

    if (op === 'send') {
      const data = parseObject(await readBody(req));
      const { pairId, to, body } = data;
      if (typeof pairId !== 'string' || !ID_RE.test(pairId)) throw new ApiError(400, 'invalid');
      if (typeof to !== 'string' || !TO_SET.includes(to)) throw new ApiError(400, 'invalid');
      if (!isObject(body)) throw new ApiError(400, 'invalid');
      const pair = authed(pairId, req);
      sweepPair(pair, t);
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BODY) throw new ApiError(413, 'too_large');
      if (pair.boxes[to].length >= MAILBOX_MAX) throw new ApiError(429, 'mailbox_full');
      const id = String(t).padStart(13, '0') + String(seq++).padStart(6, '0') + '-' + randomBytes(4).toString('hex');
      pair.boxes[to].push({ id, at: t, body });
      pair.last = t;
      return [200, { ok: true, id }];
    }

    if (op === 'recv') {
      const pairId = lastParam(url, 'pairId');
      const to = lastParam(url, 'to');
      if (pairId === null || !ID_RE.test(pairId)) throw new ApiError(400, 'invalid');
      if (to === null || !TO_SET.includes(to)) throw new ApiError(400, 'invalid');
      const pair = authed(pairId, req);
      sweepPair(pair, t);
      pair.boxes[to].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const taken = pair.boxes[to].splice(0, RECV_MAX);
      pair.last = t;
      return [200, { messages: taken.map((m) => ({ id: m.id, at: m.at, body: m.body })) }];
    }

    // close
    const data = parseObject(await readBody(req));
    const { pairId } = data;
    if (typeof pairId !== 'string' || !ID_RE.test(pairId)) throw new ApiError(400, 'invalid');
    authed(pairId, req);
    pairs.delete(pairId);
    return [200, { ok: true }];
  }

  function sendJson(res, status, data) {
    const text = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': Buffer.byteLength(text),
    });
    res.end(text);
  }

  function sendError(res, status, code) {
    sendJson(res, status, { error: { code, message: ERRORS[code] } });
  }

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method_not_allowed');
    let p;
    try {
      p = decodeURIComponent(url.pathname);
    } catch {
      return sendError(res, 404, 'not_found');
    }
    if (p.includes('\0') || p.includes('\\')) return sendError(res, 404, 'not_found');
    const segs = p.split('/').filter((s) => s !== '');
    if (
      segs.some((s) => s.startsWith('.') || s.includes(':') || s.toLowerCase().endsWith('.php')) ||
      (segs[0] && segs[0].toLowerCase() === 'api')
    ) {
      return sendError(res, 404, 'not_found');
    }
    if (p === '/auth/callback') segs.splice(0, segs.length, 'index.html'); // as .htaccess rewrites it
    let file = path.join(root, ...segs);
    try {
      let real = await realpath(file);
      if (real !== root && !real.startsWith(root + path.sep)) return sendError(res, 404, 'not_found');
      if ((await stat(real)).isDirectory()) {
        real = await realpath(path.join(real, 'index.html'));
        if (!real.startsWith(root + path.sep)) return sendError(res, 404, 'not_found');
      }
      file = real;
      const data = quantum && p === '/config.js' ? Buffer.from(`export const QUANTUM_API = ${JSON.stringify(quantum.api)};\nexport const ACCOUNT_SITE = ${JSON.stringify(quantum.site)};\n`) : await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': CSP,
        'Referrer-Policy': 'no-referrer',
        'Content-Length': data.length,
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      sendError(res, 404, 'not_found');
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/relay.php') {
        try {
          const [status, data] = await api(req, res, url);
          sendJson(res, status, data);
        } catch (e) {
          if (e instanceof ApiError) sendError(res, e.status, e.code);
          else sendError(res, 500, 'server_error');
        }
        return;
      }
      await serveStatic(req, res, url);
    } catch {
      if (!res.headersSent) sendError(res, 500, 'server_error');
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actual = server.address().port;
  return {
    url: `http://localhost:${actual}`,
    port: actual,
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8790;
  const r = await startRelay({ port });
  console.log(`relay mock listening on ${r.url} (127.0.0.1 only)`);
}
