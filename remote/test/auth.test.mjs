// The phone's Cosmic sign-in against the fake account: PKCE and state, one use and ten minutes, one refresh at a time, the daily check and sign-out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth, CHECK_MS, PENDING_MS } from '../web/auth.js';
import { startQuantum } from './quantum-fake.mjs';

const ORIGIN = 'https://vault.txmska.com';
const memory = () => {
  const data = new Map();
  return { data, async get(k) { return data.has(k) ? structuredClone(data.get(k)) : undefined; }, async set(o) { for (const [k, v] of Object.entries(o)) data.set(k, structuredClone(v)); }, async del(keys) { for (const k of keys) data.delete(k); } };
};
const chain = () => { let last = Promise.resolve(); return (run) => { const next = last.then(run, run); last = next.catch(() => {}); return next; }; };

async function setup(clock = { time: Date.now() }) {
  const quantum = await startQuantum({ origin: ORIGIN });
  const store = memory(), lock = chain();
  // The browser adds Origin itself; here the fetch does.
  const make = () => createAuth({ store, lock, origin: ORIGIN, api: quantum.api, site: quantum.site, deviceName: () => 'Android phone', now: () => clock.time, fetch: (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: ORIGIN } }) });
  return { quantum, store, make, auth: make(), clock };
}
const follow = async (url) => { const res = await fetch(url, { redirect: 'manual' }); assert.equal(res.status, 302); return new URL(res.headers.get('location')); };
async function signIn(s) { const back = await follow(await s.auth.start()); return s.auth.finish(back.searchParams); }

test('sign in: the account page gets the agreed parameters, the code is exchanged once and nothing secret is in a URL', async () => {
  const s = await setup();
  try {
    const url = new URL(await s.auth.start({ pairId: 'p', accessToken: 't', encKey: 'k' }));
    assert.deepEqual([...url.searchParams.keys()].sort(), ['appId', 'clientId', 'codeChallenge', 'codeChallengeMethod', 'computerId', 'deviceName', 'redirectUri', 'state']);
    assert.equal(url.pathname, '/authorize/');
    assert.equal(url.searchParams.get('redirectUri'), ORIGIN + '/auth/callback');
    assert.equal((await s.auth.waiting()).pairId, 'p');
    const back = await follow(url.href);
    assert.equal(await s.auth.finish(back.searchParams), s.quantum.email);
    const session = await s.auth.session();
    assert.equal(session.email, s.quantum.email);
    assert.equal(s.store.data.has('oauth'), false);
    await assert.rejects(s.auth.finish(back.searchParams), { code: 'expired' }, 'the verifier works once');
  } finally { await s.quantum.close(); }
});

test('a state that is not ours, or an answer after ten minutes, signs nothing in', async () => {
  const s = await setup();
  try {
    let back = await follow(await s.auth.start());
    const right = back.searchParams.get('state');
    back.searchParams.set('state', 'other');
    await assert.rejects(s.auth.finish(back.searchParams), { code: 'expired' });
    // The sign-in on its way still takes its own answer.
    assert.equal(s.store.data.get('oauth').state, right);
    back = await follow(await s.auth.start());
    s.clock.time += PENDING_MS + 1;
    await assert.rejects(s.auth.finish(back.searchParams), { code: 'expired' });
    assert.equal(await s.auth.session(), null);
    assert.deepEqual(s.quantum.seen.token, []);
  } finally { await s.quantum.close(); }
});

test('the computerId stays through sign-outs, and a full account says so', async () => {
  const s = await setup();
  try {
    await signIn(s);
    await s.auth.signOut();
    assert.equal(await s.auth.session(), null);
    assert.equal(s.quantum.seen.revoke, 1);
    await signIn(s);
    const [a, b] = s.quantum.seen.authorize.map((p) => p.computerId);
    assert.equal(a, b);
    s.quantum.control.deviceLimit = true;
    await s.auth.signOut();
    await assert.rejects(signIn(s), { code: 'device_limit' });
  } finally { await s.quantum.close(); }
});

test('two tabs refresh once: a reused refresh token would revoke the chain', async () => {
  const s = await setup();
  try {
    await signIn(s);
    s.clock.time += 15 * 60000;
    const other = s.make();
    const [a, b] = await Promise.all([s.auth.access(), other.access()]);
    assert.equal(a, b);
    assert.equal(s.quantum.seen.token.filter((g) => g === 'refresh_token').length, 1);
  } finally { await s.quantum.close(); }
});

test('the account is checked at most once a day; offline keeps working, refused signs out', async () => {
  const s = await setup();
  try {
    await signIn(s);
    const asked = () => s.quantum.seen.me;
    const first = asked();
    assert.equal(await s.auth.check(), 'ok');
    assert.equal(asked(), first, 'not again the same day');
    s.clock.time += CHECK_MS + 1;
    assert.equal(await s.auth.check(), 'ok');
    assert.equal(asked(), first + 1);
    s.clock.time += CHECK_MS + 1;
    s.quantum.control.down = true;
    assert.equal(await s.auth.check(), 'offline');
    assert.ok(await s.auth.session());
    s.quantum.control.down = false;
    s.quantum.control.refuse = true;
    await s.store.set({ pairs: ['kept'] });
    assert.equal(await s.auth.check(), 'refused');
    assert.equal(await s.auth.session(), null);
    assert.deepEqual(await s.store.get('pairs'), ['kept']);
  } finally { await s.quantum.close(); }
});

test('sign out without a connection still clears the tokens', async () => {
  const s = await setup();
  try {
    await signIn(s);
    s.quantum.control.down = true;
    await s.auth.signOut();
    assert.equal(await s.auth.session(), null);
  } finally { await s.quantum.close(); }
});
