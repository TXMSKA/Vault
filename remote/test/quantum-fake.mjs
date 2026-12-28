// A synthetic Cosmic account for the phone app: the account page (/authorize/) and the Quantum API it signs in with, on 127.0.0.1, in the shape of the
// agreed contract. Made-up account and tokens only.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

export async function startQuantum({ origin, email = 'person@example.test' } = {}) {
  const codes = new Map(), access = new Map(), refresh = new Map(), seen = { authorize: [], token: [], me: 0, revoke: 0, forbidden: 0 };
  const control = { deviceLimit: false, down: false, refuse: false, accountId: 'acc-' + randomBytes(6).toString('hex') };
  let phone = origin;
  const opaque = () => randomBytes(32).toString('base64url');
  const issue = (chain) => {
    const accessToken = opaque(), refreshToken = opaque();
    access.set(accessToken, { chain, until: Date.now() + 900000 }); refresh.set(refreshToken, { chain, used: false });
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: 900, deviceId: chain.computerId, account_id: control.accountId };
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), parts = [];
    for await (const part of req) parts.push(part);
    const raw = Buffer.concat(parts).toString();
    const send = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': phone, Vary: 'Origin', ...headers }); res.end(data === undefined ? undefined : JSON.stringify(data)); };
    const fail = (status, code) => send(status, { error: { code, message: 'Synthetic failure' } });
    if (control.down) return fail(503, 'unavailable');
    if (url.pathname === '/authorize/') {
      const p = Object.fromEntries(url.searchParams);
      const good = p.appId === 'vault' && p.clientId === 'vault-browser' && !('client_id' in p) && p.redirectUri === phone + '/auth/callback' && p.codeChallengeMethod === 'S256'
        && /^[\w-]{43}$/.test(p.codeChallenge) && !!p.computerId && !!p.deviceName && /^[A-Za-z0-9._~-]{1,512}$/.test(p.state);
      if (!good) return fail(400, 'invalid_request');
      seen.authorize.push(p);
      const code = opaque(); codes.set(code, { ...p, until: Date.now() + 60000 });
      res.writeHead(302, { Location: `${p.redirectUri}?code=${code}&state=${encodeURIComponent(p.state)}` });
      return res.end();
    }
    if (req.method === 'OPTIONS') return send(204, undefined, { 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST' });
    const bearer = String(req.headers.authorization || '').replace(/^Bearer /, ''), held = access.get(bearer);
    if (url.pathname === '/v1/oauth/token' && req.method === 'POST') {
      if (req.headers.origin !== phone) { seen.forbidden++; return fail(403, 'origin_forbidden'); }
      const input = JSON.parse(raw); seen.token.push(input.grantType);
      if (input.appId !== 'vault' || input.clientId !== 'vault-browser') return fail(400, 'invalid_request');
      if (input.grantType === 'authorization_code') {
        const issued = codes.get(input.code); codes.delete(input.code);
        if (!issued || issued.until < Date.now() || issued.redirectUri !== input.redirectUri || createHash('sha256').update(input.codeVerifier).digest('base64url') !== issued.codeChallenge) return fail(400, 'invalid_grant');
        if (control.deviceLimit) return fail(409, 'device_limit');
        return send(200, issue({ computerId: issued.computerId, revoked: false }));
      }
      const previous = refresh.get(input.refreshToken);
      if (!previous) return fail(400, 'invalid_grant');
      if (previous.used) previous.chain.revoked = true;
      if (previous.used || previous.chain.revoked || control.refuse) return fail(400, 'invalid_grant');
      previous.used = true;
      return send(200, issue(previous.chain));
    }
    if (!held || held.until < Date.now() || held.chain.revoked || control.refuse) return fail(401, 'unauthorized');
    if (url.pathname === '/v1/me' && req.method === 'GET') { seen.me++; return send(200, { accountId: control.accountId, email }); }
    if (url.pathname === '/v1/oauth/revoke' && req.method === 'POST') { if (raw) return fail(400, 'invalid_request'); held.chain.revoked = true; seen.revoke++; return send(200, { success: true }); }
    return fail(404, 'not_found');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    api: base, site: base, email, seen, control,
    serves(value) { phone = value; },
    /** Every access token stops being good, as after fifteen minutes. */
    expire() { for (const token of access.values()) token.until = 0; },
    close() { server.closeAllConnections(); return new Promise((done) => server.close(done)); },
  };
}
