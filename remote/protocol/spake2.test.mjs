import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createHash } from 'node:crypto';
import * as S from './spake2.js';

const sha = (b) => createHash('sha256').update(b).digest();

test('the curve constants are P-256: G is on the curve and n*G is infinity', () => {
  assert.equal(S.onCurve(S.G), true);
  // mul reduces its scalar mod n, so n itself would prove nothing: (n-1)*G is -G, and adding G gives infinity.
  assert.deepEqual(S.mul(S.N - 1n, S.G), { x: S.G.x, y: S.P - S.G.y });
  assert.equal(S.add(S.mul(S.N - 1n, S.G), S.G), null);
  assert.equal(S.onCurve(S.mul(123456789n, S.G)), true);
  assert.deepEqual(S.add(S.mul(5n, S.G), S.mul(7n, S.G)), S.mul(12n, S.G));
});

test('scalar multiplication agrees with node:crypto P-256', () => {
  for (const hex of ['01', '02', '0123456789abcdef', 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632550', 'd3b07384d113edec49eaa6238ad5ff00c86a5bc0e0b4cfa4c0b8c3e5c9b1e7f2']) {
    const k = BigInt('0x' + hex), ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(Buffer.from(hex.padStart(64, '0'), 'hex'));
    const pub = ecdh.getPublicKey(), p = S.mul(k, S.G);
    assert.equal(p.x, BigInt('0x' + pub.subarray(1, 33).toString('hex')), hex);
    assert.equal(p.y, BigInt('0x' + pub.subarray(33, 65).toString('hex')), hex);
  }
});

test('M and N are recomputed by try-and-increment with node:crypto', async () => {
  const find = (seed) => {
    for (let counter = 0; counter < 1000; counter++) {
      const c = Buffer.alloc(4); c.writeUInt32BE(counter);
      const x = BigInt('0x' + sha(Buffer.concat([Buffer.from(seed), c])).toString('hex'));
      if (x >= S.P) continue;
      const rhs = (((x * x * x - 3n * x + 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn) % S.P) + S.P) % S.P;
      let y = 1n, b = rhs, e = (S.P + 1n) / 4n;
      for (; e > 0n; e >>= 1n) { if (e & 1n) y = (y * b) % S.P; b = (b * b) % S.P; }
      if ((y * y) % S.P !== rhs) continue;
      if (y & 1n) y = S.P - y;
      return { x, y, counter };
    }
    throw new Error('none');
  };
  const m = find('vault-remote-v1 SPAKE2 M'), n = find('vault-remote-v1 SPAKE2 N');
  const c = await S.constants();
  assert.deepEqual({ x: c.M.x, y: c.M.y }, { x: m.x, y: m.y });
  assert.deepEqual({ x: c.N.x, y: c.N.y }, { x: n.x, y: n.y });
  assert.equal(c.M.y % 2n, 0n);
  assert.equal(c.N.y % 2n, 0n);
  assert.notDeepEqual(c.M, c.N);
  assert.equal(S.onCurve(c.M) && S.onCurve(c.N), true);
});

test('both sides agree on the secret and on each other\'s confirmation', async () => {
  const a = await S.start('vault', 'ABCD1234'), b = await S.start('phone', 'ABCD1234');
  const fa = await S.finish(a, b.share), fb = await S.finish(b, a.share);
  assert.equal(Buffer.from(fa.secret).toString('hex'), Buffer.from(fb.secret).toString('hex'));
  assert.equal(fa.secret.length, 32);
  assert.equal(fa.check(fb.confirm), true);
  assert.equal(fb.check(fa.confirm), true);
  assert.equal(fa.check(fa.confirm), false);
});

test('a wrong password fails confirmation on both sides and the secrets differ', async () => {
  const a = await S.start('vault', 'ABCD1234'), b = await S.start('phone', 'ABCD1235');
  const fa = await S.finish(a, b.share), fb = await S.finish(b, a.share);
  assert.equal(fa.check(fb.confirm), false);
  assert.equal(fb.check(fa.confirm), false);
  assert.notEqual(Buffer.from(fa.secret).toString('hex'), Buffer.from(fb.secret).toString('hex'));
});

test('a fresh run gives a fresh secret', async () => {
  const run = async () => { const a = await S.start('vault', 'ZZZZ9999'), b = await S.start('phone', 'ZZZZ9999'); return Buffer.from((await S.finish(a, b.share)).secret).toString('hex'); };
  assert.notEqual(await run(), await run());
});

test('an invalid peer share is rejected', async () => {
  const a = await S.start('vault', 'ABCD1234');
  const good = (await S.start('phone', 'ABCD1234')).share;
  const bad = (mutate) => { const c = Uint8Array.from(good); mutate(c); return c; };
  const cases = {
    'wrong length': good.subarray(0, 64),
    'compressed prefix': bad((c) => { c[0] = 2; }),
    'off the curve': bad((c) => { c[64] ^= 1; }),
    'zeros (infinity-like)': new Uint8Array(65).fill(0, 0, 65).map((_, i) => (i === 0 ? 4 : 0)),
    'x out of range': bad((c) => { c.fill(255, 1, 33); }),
    'not bytes': 'abc',
  };
  for (const [name, share] of Object.entries(cases)) await assert.rejects(S.finish(a, share), /spake2/, name);
  assert.throws(() => S.decodePoint(new Uint8Array(65)), /point/);
  assert.throws(() => S.encodePoint(null), /infinity/);
});

test('a share that cancels to infinity is rejected', async () => {
  // Y = w*N makes Y - w*N the point at infinity, so Z would be infinity.
  const a = await S.start('vault', 'ABCD1234');
  const { N: n } = await S.constants();
  const w = await S.passwordScalar('ABCD1234');
  await assert.rejects(S.finish(a, S.encodePoint(S.mul(w, n))), /infinity/);
});

test('an unknown role is refused', async () => {
  await assert.rejects(S.start('relay', 'ABCD1234'), /role/);
});
