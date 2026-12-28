// Unlocking a locked Vault from a paired phone: what each side derives, wraps and seals. Shared by the Vault service and the phone app.
import { SALT, UNLOCK_BOX_INFO, UNLOCK_CHALLENGE_PREFIX, UNLOCK_ENC_INFO, UNLOCK_PRF_PREFIX, UNLOCK_SHARE_INFO, UNLOCK_WRAP_AAD_PREFIX, UNLOCK_WRAP_INFO } from './labels.js';
import { b64u, hkdf, randomBytes, sha256, unb64u, utf8 } from './b64u.js';

const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const aesKey = (bytes) => crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
/** HKDF to an AES-256-GCM key that cannot be read back; the derived bytes are zeroed here. */
async function derivedKey(ikm, salt, info) {
  const bytes = await hkdf(ikm, salt, info, 32);
  try { return await aesKey(bytes); } finally { bytes.fill(0); }
}
async function encrypt(key, plain, additionalData) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, ...additionalData && { additionalData } }, key, plain);
  return { iv: b64u(iv), ct: b64u(ct) };
}
async function decrypt(key, sealed, additionalData) {
  const iv = unb64u(sealed.iv), ct = unb64u(sealed.ct);
  if (iv.length !== 12 || ct.length < 16) throw new Error('unlock');
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, ...additionalData && { additionalData } }, key, ct));
}

/** The `prf.eval.first` input of this pairing's passkey. */
export const prfSalt = (pairId) => sha256(utf8(UNLOCK_PRF_PREFIX + pairId));
/** The phone's 32-byte share, from the PRF output. It is derived again at each use and never stored on the phone. */
export const unlockShare = (prf, pairId) => hkdf(prf, utf8(SALT), utf8(UNLOCK_SHARE_INFO + pairId), 32);
/** The bytes of U, the unlock envelope key, from the pairing secret S. */
export const unlockKeyBytes = (S) => hkdf(S, utf8(SALT), utf8(UNLOCK_ENC_INFO), 32);
export const importUnlockKey = aesKey;

const wrapAad = (pairId, credentialId) => utf8(UNLOCK_WRAP_AAD_PREFIX + pairId + '|' + credentialId);
const kek = (share, salt, pairId) => derivedKey(share, salt, utf8(UNLOCK_WRAP_INFO + pairId));
/** W: the vault key bytes under a key only the phone's share gives. */
export async function wrapKey(share, pairId, credentialId, bytes) {
  const salt = randomBytes(16);
  return { salt: b64u(salt), ...await encrypt(await kek(share, salt, pairId), bytes, wrapAad(pairId, credentialId)) };
}
export async function unwrapKey(share, pairId, credentialId, wrap) {
  return decrypt(await kek(share, unb64u(wrap.salt), pairId), wrap, wrapAad(pairId, credentialId));
}

/** One side's ephemeral pair; the private half cannot be read back. */
export async function ephemeral() {
  const pair = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']);
  return { privateKey: pair.privateKey, publicKey: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}
/** The key of one answer: ECDH between the two ephemeral pairs, bound to the exact request text. */
async function boxKey(privateKey, peer, requestText) {
  const publicKey = await crypto.subtle.importKey('raw', unb64u(peer), CURVE, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256));
  try { return await derivedKey(shared, await sha256(utf8(requestText)), utf8(UNLOCK_BOX_INFO)); }
  finally { shared.fill(0); }
}
/** The phone's side: the share, for the Vault whose ephemeral public key is `epk`, as { epk, iv, ct }. */
export async function sealBox(epk, requestText, share) {
  const mine = await ephemeral();
  return { epk: mine.publicKey, ...await encrypt(await boxKey(mine.privateKey, epk, requestText), share) };
}
/** The Vault's side: the share in an answer to the request whose private half is `privateKey`. */
export async function openBox(privateKey, requestText, box) { return decrypt(await boxKey(privateKey, box.epk, requestText), box); }
/** The challenge the unlock assertion signs. */
export const unlockChallenge = (requestText) => sha256(utf8(UNLOCK_CHALLENGE_PREFIX + requestText));
