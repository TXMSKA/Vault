// The phone's Cosmic sign-in: authorization code with PKCE (S256) as client vault-browser of the app vault. Signing in gives no power over a computer:
// approvals are proven by the passkey. Tokens stay in the app's storage, are sent only to the Quantum API, and are never put in a URL or a log.
import { b64u, sha256, utf8 } from './protocol/b64u.js';

const APP_ID = 'vault';
const CLIENT_ID = 'vault-browser';
export const PENDING_MS = 10 * 60 * 1000;
export const CHECK_MS = 24 * 60 * 60 * 1000;
const EARLY_MS = 30000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export class AuthError extends Error {
  constructor(code) { super(code); this.code = code; }
}
/** Quantum said no (the person must sign in again), as against not being reachable. */
const REFUSED = new Set([400, 401, 403]);
const random = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));

/**
 * `store` is { get(key), set(object), del(keys) }; `lock(run)` runs `run` alone across every tab; `origin` is the app's own.
 * The keys used are 'session', 'oauth' (the sign-in on its way) and 'computerId', which outlives every sign-out.
 */
export function createAuth({ store, lock, origin, api, site, deviceName, fetch: request = (...a) => fetch(...a), now = Date.now }) {
  const redirectUri = origin + '/auth/callback';

  async function call(path, { method = 'GET', token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await request(api + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(15000) });
    } catch { throw new AuthError('offline'); }
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    return { status: res.status, ok: res.ok, data: data && typeof data === 'object' ? data : {} };
  }
  const failure = (reply) => {
    const code = reply.data.error && reply.data.error.code;
    if (reply.status === 409 && code === 'device_limit') return new AuthError('device_limit');
    return new AuthError(REFUSED.has(reply.status) ? 'refused' : 'offline');
  };
  function tokens(data) {
    const { accessToken, refreshToken, expiresIn, account_id: accountId } = data;
    if (!TOKEN_RE.test(accessToken) || !TOKEN_RE.test(refreshToken) || !Number.isSafeInteger(expiresIn) || expiresIn < 1 || typeof accountId !== 'string' || !accountId) throw new AuthError('refused');
    return { accessToken, refreshToken, accountId, accessUntil: now() + Math.min(expiresIn, 900) * 1000 };
  }
  async function computerId() {
    let id = await store.get('computerId');
    if (typeof id !== 'string' || !id) { id = random(16); await store.set({ computerId: id }); }
    return id;
  }

  /** The account page to open. `link` is a pairing link waiting on this phone (derived keys only), kept for the way back. */
  async function start(link = null) {
    const verifier = random(32), state = random(32);
    await store.set({ oauth: { verifier, state, until: now() + PENDING_MS, link } });
    const url = new URL(site + '/authorize/');
    const params = { appId: APP_ID, clientId: CLIENT_ID, redirectUri, codeChallenge: b64u(await sha256(utf8(verifier))), codeChallengeMethod: 'S256', computerId: await computerId(), deviceName: deviceName(), state };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.href;
  }
  /** The pairing link that waited for the sign-in, if any. */
  const waiting = async () => (await store.get('oauth'))?.link ?? null;

  /** The way back: `params` of /auth/callback. The verifier works once. Resolves to the account email. */
  async function finish(params) {
    const pending = await store.get('oauth');
    const code = params.get('code');
    // An address that does not answer this sign-in leaves it waiting for its own answer.
    if (!pending || params.get('state') !== pending.state) throw new AuthError('expired');
    await store.del(['oauth']);
    if (pending.until < now()) throw new AuthError('expired');
    if (!code || !TOKEN_RE.test(code)) throw new AuthError('refused');
    const reply = await call('/v1/oauth/token', { method: 'POST', body: { grantType: 'authorization_code', code, codeVerifier: pending.verifier, redirectUri, appId: APP_ID, clientId: CLIENT_ID } });
    if (!reply.ok) throw failure(reply);
    const got = tokens(reply.data);
    const me = await call('/v1/me', { token: got.accessToken });
    if (!me.ok) throw failure(me);
    if (me.data.accountId !== got.accountId || typeof me.data.email !== 'string' || !me.data.email) throw new AuthError('refused');
    await lock(() => store.set({ session: { ...got, email: me.data.email.slice(0, 320), checkedAt: now() } }));
    return me.data.email;
  }

  const session = async () => (await store.get('session')) || null;
  /** A usable access token. One refresh at a time across tabs: a reused refresh token revokes the chain. `spent` is a token Quantum just refused. */
  async function access(spent = '') {
    const current = await session();
    if (!current) throw new AuthError('refused');
    if (current.accessToken !== spent && current.accessUntil - now() > EARLY_MS) return current.accessToken;
    return lock(async () => {
      const held = await session();
      if (!held) throw new AuthError('refused');
      if (held.accessToken !== spent && held.accessUntil - now() > EARLY_MS) return held.accessToken;
      const reply = await call('/v1/oauth/token', { method: 'POST', body: { grantType: 'refresh_token', refreshToken: held.refreshToken, appId: APP_ID, clientId: CLIENT_ID } });
      if (!reply.ok) throw failure(reply);
      const got = tokens(reply.data);
      if (got.accountId !== held.accountId) throw new AuthError('refused');
      await store.set({ session: { ...held, ...got } });
      return got.accessToken;
    });
  }

  /** At most once a day: 'ok', 'offline' (keep working) or 'refused' (the session is gone; pairings are not touched). */
  async function check() {
    const current = await session();
    if (!current) return 'refused';
    if (now() - current.checkedAt < CHECK_MS && now() >= current.checkedAt) return 'ok';
    try {
      let token = await access(), me = await call('/v1/me', { token });
      if (me.status === 401) { token = await access(token); me = await call('/v1/me', { token }); }
      if (!me.ok) throw failure(me);
      if (me.data.accountId !== current.accountId) throw new AuthError('refused');
      await lock(async () => { const held = await session(); if (held) await store.set({ session: { ...held, checkedAt: now(), email: typeof me.data.email === 'string' && me.data.email ? me.data.email.slice(0, 320) : held.email } }); });
      return 'ok';
    } catch (e) {
      if (!(e instanceof AuthError) || e.code !== 'refused') return 'offline';
      await lock(() => store.del(['session']));
      return 'refused';
    }
  }

  /** Revokes at Quantum, then clears the tokens. Offline still signs this phone out. */
  async function signOut() {
    try {
      const token = await access();
      await call('/v1/oauth/revoke', { method: 'POST', token });
    } catch { /* the tokens go either way */ }
    await lock(() => store.del(['session', 'oauth']));
  }

  return { start, finish, waiting, session, access, check, signOut };
}
