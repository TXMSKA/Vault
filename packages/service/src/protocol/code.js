// The 12-character pairing code: 4 characters of public slot id, 8 characters of PAKE password (40 bits).
// The slot id reaches the relay; the password never leaves either device.
import { SALT, SLOT_PREFIX } from './labels.js';
import { b64u, hkdf, randomBytes, sha256, utf8 } from './b64u.js';

export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_TTL_MS = 5 * 60 * 1000;
const CODE_RE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{12}$/;

export const normalizeCode = (s) => String(s ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
export const isCode = (s) => CODE_RE.test(s);
export const formatCode = (c) => c.replace(/(.{4})(?=.)/g, '$1-');
export function generateCode() {
  let out = '';
  for (const x of randomBytes(12)) out += CODE_ALPHABET[x & 31];
  return out;
}
export const splitCode = (code) => ({ slot: code.slice(0, 4), password: code.slice(4) });

/** What the relay sees of a code slot: pairId, and the access token and hash derived from the public slot id. */
export async function slotIdentity(slot) {
  const pairId = b64u((await sha256(utf8(SLOT_PREFIX + slot))).subarray(0, 16));
  const token = await hkdf(await sha256(utf8(slot)), utf8(SALT), utf8('relay-access'), 32);
  const accessToken = b64u(token);
  return { pairId, accessToken, accessHash: b64u(await sha256(token)) };
}
