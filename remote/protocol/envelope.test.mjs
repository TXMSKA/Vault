import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { b64u, unb64u } from './b64u.js';
import { accessHashOf, deriveKeys, seal, unseal } from './envelope.js';
import { CODE_ALPHABET, formatCode, generateCode, isCode, normalizeCode, slotIdentity, splitCode } from './code.js';

const PAIR = b64u(randomBytes(16));
const ctx = async (S = randomBytes(32), pairId = PAIR) => ({ pairId, ...await deriveKeys(S) });

test('b64u round trips and refuses what is not base64url', () => {
  const bytes = randomBytes(33);
  assert.deepEqual(Buffer.from(unb64u(b64u(bytes))), bytes);
  assert.equal(b64u(new Uint8Array(0)), '');
  for (const bad of ['a+b', 'a=', 'ab c', 'a', 5]) assert.throws(() => unb64u(bad), /b64u/);
});

test('the envelope round trips, in both directions', async () => {
  const c = await ctx();
  for (const to of ['vault', 'phone']) {
    const env = await seal(c, to, { type: 'ping', n: 1 });
    assert.deepEqual(Object.keys(env).sort(), ['ct', 'iv', 'v']);
    assert.equal(env.v, 1);
    assert.deepEqual(await unseal(c, to, env), { type: 'ping', n: 1 });
  }
});

test('the envelope never carries the plaintext', async () => {
  const c = await ctx();
  const env = await seal(c, 'phone', { type: 'request', req: 'SECRET-MARKER' });
  assert.equal(JSON.stringify(env).includes('SECRET-MARKER'), false);
  assert.equal(Buffer.from(unb64u(env.ct)).toString('latin1').includes('SECRET-MARKER'), false);
});

test('a tampered, relabelled or foreign envelope is refused', async () => {
  const c = await ctx();
  const env = await seal(c, 'vault', { type: 'deny', id: 'x' });
  const flip = (s) => { const b = Buffer.from(unb64u(s)); b[0] ^= 1; return b64u(b); };
  await assert.rejects(unseal(c, 'vault', { ...env, ct: flip(env.ct) }));
  await assert.rejects(unseal(c, 'vault', { ...env, iv: flip(env.iv) }));
  await assert.rejects(unseal(c, 'phone', env), undefined, 'the other direction is another AAD');
  await assert.rejects(unseal({ ...c, pairId: b64u(randomBytes(16)) }, 'vault', env), undefined, 'another pair is another AAD');
  await assert.rejects(unseal(await ctx(), 'vault', env), undefined, 'another secret');
  for (const bad of [null, {}, { v: 2, iv: env.iv, ct: env.ct }, { v: 1, iv: 'AA', ct: env.ct }, { v: 1, iv: env.iv, ct: 'AA' }, { v: 1, iv: 5, ct: 6 }]) await assert.rejects(unseal(c, 'vault', bad));
});

test('keys are fixed by the secret and the relay hash matches the token', async () => {
  const S = randomBytes(32);
  const a = await deriveKeys(S), b = await deriveKeys(S);
  assert.equal(a.accessToken, b.accessToken);
  assert.equal(unb64u(a.accessToken).length, 32);
  assert.notEqual((await deriveKeys(randomBytes(32))).accessToken, a.accessToken);
  assert.match(await accessHashOf(a.accessToken), /^[A-Za-z0-9_-]{43}$/);
});

test('the code: 12 Crockford characters, 4-4-4, tolerant of what a person types', () => {
  const code = generateCode();
  assert.equal(code.length, 12);
  assert.equal(isCode(code), true);
  assert.equal([...code].every((ch) => CODE_ALPHABET.includes(ch)), true);
  assert.match(formatCode(code), /^.{4}-.{4}-.{4}$/);
  assert.equal(normalizeCode('abcd-ef0o-1ilz'), 'ABCDEF001' + '11Z');
  assert.equal(isCode('ABCDEFGHJKMN'), true);
  assert.equal(isCode('ABCDEFGHJKMU'), false);
  assert.equal(isCode('ABC'), false);
  assert.deepEqual(splitCode('ABCD1234WXYZ'), { slot: 'ABCD', password: '1234WXYZ' });
  assert.notEqual(generateCode(), generateCode());
});

test('a slot identity depends on the public slot id only', async () => {
  const a = await slotIdentity('ABCD'), b = await slotIdentity('ABCD'), c = await slotIdentity('ABCE');
  assert.deepEqual(a, b);
  assert.notEqual(a.pairId, c.pairId);
  assert.match(a.pairId, /^[A-Za-z0-9_-]{22}$/);
  assert.match(a.accessHash, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await accessHashOf(a.accessToken), a.accessHash);
});
