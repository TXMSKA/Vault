import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createECDH, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { b64u, unb64u } from './b64u.js';
import { deriveKeys, seal, sealUnlock, unseal, unsealUnlock } from './envelope.js';
import { ephemeral, importUnlockKey, openBox, prfSalt, sealBox, unlockChallenge, unlockKeyBytes, unlockShare, unwrapKey, wrapKey } from './unlock.js';

const PAIR = 'AAECAwQFBgcICQoLDA0ODw';
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const kdf = (ikm, salt, info) => Buffer.from(hkdfSync('sha256', ikm, salt, info, 32));
const gcm = (key, iv, plain, aad) => {
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
};

test('vectors: the PRF input, the share, U and the challenge', async () => {
  assert.equal(hex(await prfSalt(PAIR)), '5d666507867a5bbee85bc1945896dbc0b4346259e0b3df3ffc5c11ce812db113');
  assert.equal(hex(await unlockShare(Buffer.alloc(32, 2), PAIR)), '3558398a146babfb9748973e8f4280c8a832f91887ec83b44696f6b2d20a1917');
  assert.equal(hex(await unlockKeyBytes(Buffer.alloc(32, 1))), '753648fb08d88704b6af4cf17b48b3d5f0cc386214516ddceab98df109d38ff1');
  assert.equal(hex(await unlockChallenge('{"id":"x"}')), '1a242080e35ea7318732d304c71baedc12ebac30dd2c962ac2022aeb1bb788b7');
});

test('vectors: the wrap', async () => {
  const share = await unlockShare(Buffer.alloc(32, 2), PAIR), salt = Buffer.alloc(16, 3);
  const vector = { salt: b64u(salt), iv: b64u(Buffer.alloc(12, 4)), ct: '9vm2q9N9VLzOmjAK_QTtyHtzZ3JgaEJWJnbLdcNRiXlh6AnJgOjexeEEutWH_FCQ' };
  assert.equal(hex(await unwrapKey(share, PAIR, 'cred', vector)), '05'.repeat(32));
  const bytes = randomBytes(32), made = await wrapKey(share, PAIR, 'cred', bytes);
  const kek = kdf(share, unb64u(made.salt), 'unlock-wrap|' + PAIR);
  assert.equal(made.ct, b64u(gcm(kek, unb64u(made.iv), bytes, `vault-remote-v1-unlock-wrap|${PAIR}|cred`)));
  for (const [s, pair, cred, wrap] of [[randomBytes(32), PAIR, 'cred', made], [share, 'other', 'cred', made], [share, PAIR, 'other', made], [share, PAIR, 'cred', { ...made, salt: b64u(randomBytes(16)) }]]) await assert.rejects(unwrapKey(s, pair, cred, wrap));
});

test('vectors: the answer box, ECDH P-256 bound to the request text', async () => {
  const vault = createECDH('prime256v1'), phone = createECDH('prime256v1');
  vault.setPrivateKey(Buffer.alloc(32, 7)); phone.setPrivateKey(Buffer.alloc(32, 9));
  const point = vault.getPublicKey();
  const privateKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: b64u(Buffer.alloc(32, 7)), x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33)) }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const text = '{"id":"x"}', share = Buffer.alloc(32, 6), iv = Buffer.alloc(12, 4);
  const key = kdf(phone.computeSecret(point), createHash('sha256').update(text).digest(), 'unlock-box');
  const box = { epk: b64u(phone.getPublicKey()), iv: b64u(iv), ct: b64u(gcm(key, iv, share)) };
  assert.equal(hex(await openBox(privateKey, text, box)), '06'.repeat(32));
  await assert.rejects(openBox(privateKey, '{"id":"y"}', box), undefined, 'another request text');
});

test('the answer box round trips and only the other half of the request opens it', async () => {
  const vault = await ephemeral(), share = randomBytes(32), box = await sealBox(vault.publicKey, 'text', share);
  assert.deepEqual(Object.keys(box).sort(), ['ct', 'epk', 'iv']);
  assert.equal(hex(await openBox(vault.privateKey, 'text', box)), hex(share));
  await assert.rejects(openBox((await ephemeral()).privateKey, 'text', box));
  await assert.rejects(crypto.subtle.exportKey('pkcs8', vault.privateKey));
});

test('an unlock envelope is neither an approval envelope nor the other way round', async () => {
  const S = randomBytes(32), { encKey } = await deriveKeys(S), unlockKey = await importUnlockKey(await unlockKeyBytes(S));
  const ctx = { pairId: PAIR, encKey, unlockKey };
  const env = await sealUnlock(ctx, 'phone', { type: 'request' });
  assert.deepEqual(await unsealUnlock(ctx, 'phone', env), { type: 'request' });
  await assert.rejects(unseal(ctx, 'phone', env));
  await assert.rejects(unsealUnlock(ctx, 'vault', env));
  await assert.rejects(unsealUnlock(ctx, 'phone', await seal(ctx, 'phone', { type: 'request' })));
  await assert.rejects(unsealUnlock({ ...ctx, unlockKey: encKey }, 'phone', env), undefined, 'the other key');
  await assert.rejects(unseal({ ...ctx, encKey: unlockKey }, 'phone', await seal(ctx, 'phone', {})));
});
