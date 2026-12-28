// Keys from the pairing secret S and the end-to-end encrypted envelope every relay message travels in.
import { AAD_PREFIX, SALT, UNLOCK_AAD_PREFIX } from './labels.js';
import { b64u, fromUtf8, hkdf, sha256, unb64u, utf8 } from './b64u.js';

/** Derives what one pairing slot needs from its secret: the relay access token (b64u) and the AES-256-GCM key. */
export async function deriveKeys(S) {
  const salt = utf8(SALT);
  const token = await hkdf(S, salt, utf8('relay-access'), 32);
  const enc = await hkdf(S, salt, utf8('enc'), 32);
  const encKey = await crypto.subtle.importKey('raw', enc, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  return { accessToken: b64u(token), encKey };
}
/** The hash the relay stores in place of the token: b64u(SHA-256(token bytes)). */
export async function accessHashOf(accessToken) { return b64u(await sha256(unb64u(accessToken))); }

const aad = (prefix, pairId, to) => utf8(prefix + pairId + '|' + to);

async function sealWith(prefix, pairId, key, to, msg) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(prefix, pairId, to) }, key, utf8(JSON.stringify(msg)));
  return { v: 1, iv: b64u(iv), ct: b64u(ct) };
}
async function unsealWith(prefix, pairId, key, to, env) {
  if (!env || typeof env !== 'object' || env.v !== 1 || typeof env.iv !== 'string' || typeof env.ct !== 'string') throw new Error('envelope');
  const iv = unb64u(env.iv);
  const ct = unb64u(env.ct);
  if (iv.length !== 12 || ct.length < 16) throw new Error('envelope');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(prefix, pairId, to) }, key, ct);
  return JSON.parse(fromUtf8(pt));
}

/** ctx = { pairId, encKey }; `to` is the recipient, "vault" or "phone". */
export const seal = (ctx, to, msg) => sealWith(AAD_PREFIX, ctx.pairId, ctx.encKey, to, msg);
export const unseal = (ctx, to, env) => unsealWith(AAD_PREFIX, ctx.pairId, ctx.encKey, to, env);
/** The same envelope under the unlock key, which is all that is used while Vault is locked: ctx = { pairId, unlockKey }. */
export const sealUnlock = (ctx, to, msg) => sealWith(UNLOCK_AAD_PREFIX, ctx.pairId, ctx.unlockKey, to, msg);
export const unsealUnlock = (ctx, to, env) => unsealWith(UNLOCK_AAD_PREFIX, ctx.pairId, ctx.unlockKey, to, env);
