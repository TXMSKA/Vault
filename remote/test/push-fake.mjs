// A local push service on 127.0.0.1 and a phone's side of a subscription: it keeps what is posted, checks the VAPID signature and decrypts the body
// (RFC 8291) with its own code, so the sender is not checked against itself.
import { createServer } from 'node:http';
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';

const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const expand = (prk, label, extra, length) => hmac(prk, Buffer.concat([Buffer.from(label + '\0'), ...extra, Buffer.from([1])])).subarray(0, length);

export function subscriber() {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url'),
    decrypt(body) {
      const salt = body.subarray(0, 16), size = body.readUInt32BE(16), idlen = body[20], sender = body.subarray(21, 21 + idlen), record = body.subarray(21 + idlen);
      if (record.length > size) throw new Error('record size');
      const ikm = expand(hmac(auth, ecdh.computeSecret(sender)), 'WebPush: info', [ecdh.getPublicKey(), sender], 32);
      const prk = hmac(salt, ikm);
      const open = createDecipheriv('aes-128-gcm', expand(prk, 'Content-Encoding: aes128gcm', [], 16), expand(prk, 'Content-Encoding: nonce', [], 12));
      open.setAuthTag(record.subarray(record.length - 16));
      const plain = Buffer.concat([open.update(record.subarray(0, record.length - 16)), open.final()]);
      let end = plain.length - 1;
      while (end >= 0 && plain[end] === 0) end--;
      if (plain[end] !== 2) throw new Error('delimiter');
      return plain.subarray(0, end);
    },
  };
}

/** Checks `vapid t=…, k=…`: the signature verifies with k. Returns the claims and k. */
export function readVapid(header) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header || '');
  if (!m) throw new Error('vapid');
  const [, head, claims, signature, k] = m, point = Buffer.from(k, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' });
  if (!verify('sha256', Buffer.from(head + '.' + claims), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))) throw new Error('vapid signature');
  return { header: JSON.parse(Buffer.from(head, 'base64url')), claims: JSON.parse(Buffer.from(claims, 'base64url')), k };
}

/** `status` answers the next posts (201 by default); `hold`, when set, never answers. */
export async function startPush() {
  const got = [], control = { status: 201, hold: false, headers: {} };
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    got.push({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(parts) });
    if (!control.hold) { res.writeHead(control.status, control.headers); res.end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, got, control, close() { server.closeAllConnections(); return new Promise((done) => server.close(done)); } };
}
