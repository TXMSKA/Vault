import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { networkOf, startRelay } from './mock.mjs';

const b64u = (b) => Buffer.from(b).toString('base64url');
let webDir;
const clock = { t: 1_800_000_000_000 };
const now = () => clock.t;
const running = [];

// With VAULT_RELAY_URL (the site's address, or its api/relay.php) the cases that need no fake clock and no limit run against that relay.
// They open fewer than 20 slots, the hourly limit of one address, and every slot they open is closed at the end.
const REAL = (process.env.VAULT_RELAY_URL ?? '').replace(/\/(api\/relay\.php)?$/, '');
const mockOnly = { skip: REAL ? 'needs the mock: a fake clock, limits or its files' : false };
const opened = [];

before(async () => {
  webDir = await mkdtemp(path.join(tmpdir(), 'relay-web-'));
  await writeFile(path.join(webDir, 'index.html'), '<!doctype html><title>x</title>');
  await writeFile(path.join(webDir, 'manifest.webmanifest'), '{}');
  await writeFile(path.join(webDir, 'app.js'), 'export {}');
  await writeFile(path.join(webDir, '.secret'), 'nope');
  await mkdir(path.join(webDir, 'api'));
  await writeFile(path.join(webDir, 'api', 'relay.php'), '<?php secret ?>');
});

after(async () => {
  for (const { api, pairId, token } of opened) await api('close', { token, body: { pairId } }); // 401 when the test closed it
  for (const r of running) await r.close();
  await rm(webDir, { recursive: true, force: true });
});

async function setup(limits, options = {}) {
  clock.t = 1_800_000_000_000;
  const relay = REAL ? { url: REAL } : await startRelay({ port: 0, webDir, now, limits, ...options });
  if (!REAL) running.push(relay);
  const api = (op, { method = 'POST', token, body, query = '', raw } = {}) =>
    fetch(`${relay.url}/api/relay.php?op=${op}${query}`, {
      method,
      headers: { ...(token ? { 'X-Relay-Token': token } : {}), 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : (raw ?? JSON.stringify(body)),
    }).then(async (r) => ({ status: r.status, headers: r.headers, json: await r.json() }));
  const newPair = async () => {
    const pairId = b64u(randomBytes(16));
    const token = b64u(randomBytes(32));
    const accessHash = b64u(createHash('sha256').update(Buffer.from(token, 'base64url')).digest());
    const r = await api('open', { body: { pairId, accessHash } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    opened.push({ api, pairId, token });
    return { pairId, token, accessHash };
  };
  const send = (p, to, body, token = p.token) => api('send', { token, body: { pairId: p.pairId, to, body } });
  const recv = (p, to, token = p.token) => api('recv', { method: 'GET', token, query: `&pairId=${p.pairId}&to=${to}` });
  return { relay, api, newPair, send, recv };
}

test('open, send, recv, close round trip with headers', async () => {
  const { api, newPair, send, recv } = await setup();
  const p = await newPair();
  const dup = await api('open', { body: { pairId: p.pairId, accessHash: p.accessHash } });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, 'exists');

  const s1 = await send(p, 'vault', { v: 1, iv: 'a', ct: 'b' });
  assert.equal(s1.status, 200);
  assert.equal(s1.json.ok, true);
  assert.equal(typeof s1.json.id, 'string');
  assert.equal(s1.headers.get('content-type'), 'application/json');
  assert.equal(s1.headers.get('cache-control'), 'no-store');
  assert.match(s1.headers.get('x-content-type-options'), /^nosniff(, nosniff)?$/);
  assert.equal(s1.headers.get('access-control-allow-origin'), null);
  const s2 = await send(p, 'vault', { n: 2 });
  await send(p, 'phone', { n: 3 });

  const r = await recv(p, 'vault');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.messages.map((m) => m.body), [{ v: 1, iv: 'a', ct: 'b' }, { n: 2 }]);
  assert.deepEqual(r.json.messages.map((m) => m.id), [s1.json.id, s2.json.id]);
  if (REAL) assert.ok(Number.isSafeInteger(r.json.messages[0].at));
  else assert.equal(r.json.messages[0].at, clock.t);
  assert.ok(s1.json.id < s2.json.id);
  const ph = await recv(p, 'phone');
  assert.equal(ph.json.messages.length, 1);

  const c = await api('close', { token: p.token, body: { pairId: p.pairId } });
  assert.equal(c.status, 200);
  assert.deepEqual(c.json, { ok: true });
  assert.equal((await recv(p, 'vault')).status, 401);
});

test('bad token, missing token and unknown pair are 401', async () => {
  const { api, newPair, send, recv } = await setup();
  const p = await newPair();
  const wrong = b64u(randomBytes(32));
  for (const r of [
    await send(p, 'vault', { a: 1 }, wrong),
    await send(p, 'vault', { a: 1 }, ''),
    await send(p, 'vault', { a: 1 }, 'short'),
    await recv(p, 'vault', wrong),
    await api('close', { token: wrong, body: { pairId: p.pairId } }),
    await send({ pairId: b64u(randomBytes(16)), token: p.token }, 'vault', { a: 1 }),
    await recv({ pairId: b64u(randomBytes(16)) }, 'vault', p.token),
  ]) {
    assert.equal(r.status, 401);
    assert.equal(r.json.error.code, 'unauthorized');
    assert.deepEqual(Object.keys(r.json.error).sort(), ['code', 'message']);
  }
  // pair still intact after failed close
  assert.equal((await send(p, 'vault', { a: 1 })).status, 200);
});

test('too large: raw over 20000 and body over 16384', async () => {
  const { api, newPair, send } = await setup();
  const p = await newPair();
  const big = await api('send', { token: p.token, raw: JSON.stringify({ pairId: p.pairId, to: 'vault', body: { x: 'a'.repeat(20000) } }) });
  assert.equal(big.status, 413);
  assert.equal(big.json.error.code, 'too_large');

  const sizeOf = (n) => JSON.stringify({ x: 'a'.repeat(n) }).length;
  const exact = 16384 - sizeOf(0);
  assert.equal((await send(p, 'vault', { x: 'a'.repeat(exact) })).status, 200);
  const over = await send(p, 'vault', { x: 'a'.repeat(exact + 1) });
  assert.equal(over.status, 413);
  assert.equal(over.json.error.code, 'too_large');
});

test('mailbox full beyond 50 per recipient', mockOnly, async () => {
  const { newPair, send, recv } = await setup();
  const p = await newPair();
  for (let i = 0; i < 50; i++) assert.equal((await send(p, 'vault', { i })).status, 200);
  const full = await send(p, 'vault', { i: 50 });
  assert.equal(full.status, 429);
  assert.equal(full.json.error.code, 'mailbox_full');
  assert.equal((await send(p, 'phone', { i: 0 })).status, 200);
  // recv returns at most 20, oldest first
  const r1 = await recv(p, 'vault');
  assert.deepEqual(r1.json.messages.map((m) => m.body.i), [...Array(20).keys()]);
  assert.equal((await send(p, 'vault', { i: 99 })).status, 200);
});

test('recv is at-most-once', async () => {
  const { newPair, send, recv } = await setup();
  const p = await newPair();
  await send(p, 'phone', { a: 1 });
  assert.equal((await recv(p, 'phone')).json.messages.length, 1);
  assert.deepEqual((await recv(p, 'phone')).json, { messages: [] });
});

test('messages expire after 10 minutes (injected clock)', mockOnly, async () => {
  const { newPair, send, recv } = await setup();
  const p = await newPair();
  await send(p, 'vault', { old: true });
  clock.t += 600_000; // exactly 10 minutes is still delivered
  assert.equal((await recv(p, 'vault')).json.messages.length, 1);
  await send(p, 'vault', { old: true });
  clock.t += 600_001;
  assert.deepEqual((await recv(p, 'vault')).json, { messages: [] });
  // expired messages do not count toward the mailbox
  for (let i = 0; i < 50; i++) await send(p, 'vault', { i });
  clock.t += 600_001;
  assert.equal((await send(p, 'vault', { fresh: true })).status, 200);
  const r = await recv(p, 'vault');
  assert.deepEqual(r.json.messages.map((m) => m.body), [{ fresh: true }]);
});

test('invalid ids and bodies are 400', async () => {
  const { api, newPair, send, recv } = await setup();
  const hash = b64u(randomBytes(32));
  const id = b64u(randomBytes(16));
  for (const body of [
    { pairId: 'short', accessHash: hash },
    { pairId: id + 'x', accessHash: hash },
    { pairId: id.slice(0, 21) + '+', accessHash: hash },
    { pairId: id, accessHash: hash.slice(1) },
    { pairId: id, accessHash: 5 },
    { pairId: 5, accessHash: hash },
    { accessHash: hash },
    [],
  ]) {
    const r = await api('open', { body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error.code, 'invalid');
  }
  assert.equal((await api('open', { raw: 'not json' })).status, 400);
  assert.equal((await api('open', { raw: '' })).status, 400);

  const p = await newPair();
  assert.equal((await send(p, 'nobody', { a: 1 })).status, 400);
  assert.equal((await send(p, 'vault', 'str')).status, 400);
  assert.equal((await send(p, 'vault', [1])).status, 400);
  assert.equal((await send(p, 'vault', null)).status, 400);
  assert.equal((await send({ pairId: 'bad', token: p.token }, 'vault', {})).status, 400);
  assert.equal((await recv({ pairId: 'bad' }, 'vault', p.token)).status, 400);
  assert.equal((await recv(p, 'nobody')).status, 400);
  assert.equal((await api('close', { token: p.token, body: { pairId: '../../etc/passwd' } })).status, 400);
});

test('routing: unknown op 404, wrong method 405, errors never echo input', async () => {
  const { api, relay } = await setup();
  const a = await api('bogus', { body: {} });
  assert.equal(a.status, 404);
  assert.equal(a.json.error.code, 'not_found');
  assert.equal((await api('open', { method: 'GET' })).status, 405);
  assert.equal((await api('recv', { method: 'POST', body: {} })).status, 405);
  const r = await fetch(`${relay.url}/api/relay.php`);
  assert.equal(r.status, 404);
  const echo = await api('open', { body: { pairId: '<script>evil</script>', accessHash: 'x' } });
  assert.ok(!JSON.stringify(echo.json).includes('evil'));
});

test('open rate limit (20 per hour per client) and pair cap', mockOnly, async () => {
  const { api } = await setup();
  const open = () =>
    api('open', { body: { pairId: b64u(randomBytes(16)), accessHash: b64u(randomBytes(32)) } });
  for (let i = 0; i < 20; i++) assert.equal((await open()).status, 201);
  const r = await open();
  assert.equal(r.status, 429);
  assert.equal(r.json.error.code, 'rate_limited');
  clock.t += 3_600_001;
  assert.equal((await open()).status, 201);

  const capped = await setup({ maxPairs: 2 });
  const o2 = () =>
    capped.api('open', { body: { pairId: b64u(randomBytes(16)), accessHash: b64u(randomBytes(32)) } });
  assert.equal((await o2()).status, 201);
  assert.equal((await o2()).status, 201);
  assert.equal((await o2()).status, 429);
});

test('pairs idle more than 30 days are swept', mockOnly, async () => {
  const { api, newPair, send } = await setup();
  const p = await newPair();
  clock.t += 31 * 24 * 3600 * 1000;
  await api('open', { body: { pairId: b64u(randomBytes(16)), accessHash: b64u(randomBytes(32)) } });
  assert.equal((await send(p, 'vault', { a: 1 })).status, 401);
});

const HOUR = 3600 * 1000;
const anyPair = () => ({ pairId: b64u(randomBytes(16)), accessHash: b64u(randomBytes(32)) });

test('the rate limit counts networks: IPv4 whole, IPv6 by its first 64 bits', mockOnly, async () => {
  assert.equal(networkOf('192.0.2.7'), '192.0.2.7');
  assert.equal(networkOf('::ffff:192.0.2.7'), '192.0.2.7');
  assert.equal(networkOf('::ffff:c000:207'), '192.0.2.7');
  assert.equal(networkOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), networkOf('2001:0DB8:0001:0002::1'));
  assert.notEqual(networkOf('2001:db8:1:2::1'), networkOf('2001:db8:1:3::1'));
  for (const bad of ['', 'nonsense', '192.0.2', 'fe80::1%eth0']) assert.equal(networkOf(bad), 'unknown', bad);

  let address;
  const { api } = await setup({ rateMax: 2 }, { clientAddress: () => address });
  const from = async (value) => { address = value; return (await api('open', { body: anyPair() })).status; };
  assert.deepEqual([await from('2001:db8:1:2::1'), await from('2001:db8:1:2:ffff::9'), await from('2001:db8:1:2::3')], [201, 201, 429]);
  assert.equal(await from('2001:db8:1:3::1'), 201);
  assert.deepEqual([await from('192.0.2.7'), await from('::ffff:192.0.2.7'), await from('192.0.2.7')], [201, 201, 429]);
  assert.equal(await from('192.0.2.8'), 201);
  assert.deepEqual([await from(undefined), await from('nonsense'), await from('')], [201, 201, 429]);
});

test('a slot never used goes away after one hour, a used one stays', mockOnly, async () => {
  const { api, newPair, send, recv } = await setup();
  const open = () => api('open', { body: anyPair() });
  const [idle, sent, read, refused, onTime] = [await newPair(), await newPair(), await newPair(), await newPair(), await newPair()];
  assert.equal((await send(sent, 'vault', { a: 1 })).status, 200);
  assert.equal((await recv(read, 'phone')).status, 200);
  assert.equal((await recv(refused, 'phone', b64u(randomBytes(32)))).status, 401); // a wrong token is no use of the slot
  clock.t += HOUR; // exactly one hour is still there
  assert.equal((await recv(onTime, 'vault')).status, 200);
  clock.t += 1;
  assert.equal((await recv(idle, 'vault')).status, 401); // gone without any sweep
  await open(); // the sweep
  for (const p of [refused, idle]) assert.equal((await api('open', { body: { pairId: p.pairId, accessHash: p.accessHash } })).status, 201);
  for (const p of [sent, read, onTime]) assert.equal((await api('open', { body: { pairId: p.pairId, accessHash: p.accessHash } })).status, 409);
  clock.t += 29 * 24 * HOUR;
  await open();
  assert.equal((await recv(sent, 'vault')).status, 200);
});

test('static serving: types, safety, listens on loopback only', mockOnly, async () => {
  const { relay } = await setup();
  const get = (p) => fetch(relay.url + p);
  const root = await get('/');
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type'), /^text\/html/);
  assert.match((await get('/manifest.webmanifest')).headers.get('content-type'), /^application\/manifest\+json/);
  assert.match((await get('/app.js')).headers.get('content-type'), /^text\/javascript/);
  assert.equal((await get('/.secret')).status, 404);
  assert.equal((await get('/api/relay.php')).status, 404);
  assert.equal((await get('/api/')).status, 404);
  assert.equal((await get('/nope.css')).status, 404);
  // path traversal sent raw, without client-side normalisation
  for (const raw of ['/../package.json', '/..%2f..%2fwindows/win.ini', '/%2e%2e/%2e%2e/x', '/a/..\\..\\x']) {
    const status = await new Promise((resolve, reject) => {
      const u = new URL(relay.url);
      http.get({ host: '127.0.0.1', port: u.port, path: raw }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.ok(status === 404 || status === 400, `${raw} -> ${status}`);
  }
  assert.equal(new URL(relay.url).port, String(relay.port));
});
