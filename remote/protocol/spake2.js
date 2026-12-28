// SPAKE2 over P-256 (RFC 9382 shape), written with BigInt and WebCrypto hashing only.
//
// Group: NIST P-256 (cofactor 1), affine coordinates, modular inverse by extended Euclid. Scalar multiplication is a Montgomery ladder over a fixed 256 bits,
// so the sequence of group operations does not depend on the scalar (BigInt arithmetic itself is not constant time; this is a pairing code of one attempt).
//
// M and N are "nothing up my sleeve" points found by try-and-increment: for counter = 0, 1, 2, ...,
//   x = SHA-256(seed || uint32_be(counter)) read as a big-endian integer, taken when x < p and x^3 - 3x + b has a square root y in the field;
//   the root with an even y is chosen. The seeds are the UTF-8 strings "vault-remote-v1 SPAKE2 M" and "vault-remote-v1 SPAKE2 N".
// The test recomputes both points with node:crypto and compares.
//
// Messages: A (the Vault) sends X = x*G + w*M; B (the phone) sends Y = y*G + w*N. Both reach Z = x*y*G.
//   A: Z = x * (Y - w*N)        B: Z = y * (X - w*M)
// w = SHA-256("vault-remote-v1 pw|" + password) mod n.
// Transcript TT = len(idA)||idA || len(idB)||idB || len(X)||X || len(Y)||Y || len(Z)||Z || len(w)||w, every length 8 bytes little endian, points uncompressed (65 bytes).
// Ke||Ka = SHA-256(TT) (16 bytes each). KcA||KcB = HKDF(Ka, "vault-remote-v1 confirmation") (16 bytes each).
// A confirms with HMAC(KcA, Y), B with HMAC(KcB, X). The pairing secret is S = HKDF(Ke, "vault-remote-v1 code secret").
import { CODE_SECRET_INFO, CONFIRM_INFO, IDENTITY_PHONE, IDENTITY_VAULT, PASSWORD_PREFIX, SALT, SPAKE2_M_SEED, SPAKE2_N_SEED } from './labels.js';
import { concat, equalBytes, hkdf, hmac, randomBytes, sha256, utf8 } from './b64u.js';

export const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
export const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
export const G = { x: 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n, y: 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n };

const mod = (a, m = P) => { const r = a % m; return r >= 0n ? r : r + m; };
function inv(a, m = P) {
  let [r0, r1] = [mod(a, m), m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new Error('spake2: not invertible');
  return mod(s0, m);
}
const pow = (base, e, m = P) => {
  let r = 1n; let b = mod(base, m);
  for (; e > 0n; e >>= 1n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; }
  return r;
};

// A point is {x, y} or null (the point at infinity).
export const onCurve = (pt) => pt !== null && pt.x >= 0n && pt.x < P && pt.y >= 0n && pt.y < P && mod(pt.y * pt.y) === mod(pt.x * pt.x * pt.x - 3n * pt.x + B);
const neg = (pt) => (pt === null ? null : { x: pt.x, y: pt.y === 0n ? 0n : P - pt.y });
function dbl(pt) {
  if (pt === null || pt.y === 0n) return null;
  const l = mod((3n * pt.x * pt.x - 3n) * inv(2n * pt.y));
  const x = mod(l * l - 2n * pt.x);
  return { x, y: mod(l * (pt.x - x) - pt.y) };
}
export function add(p1, p2) {
  if (p1 === null) return p2;
  if (p2 === null) return p1;
  if (p1.x === p2.x) return p1.y === p2.y ? dbl(p1) : null;
  const l = mod((p2.y - p1.y) * inv(p2.x - p1.x));
  const x = mod(l * l - p1.x - p2.x);
  return { x, y: mod(l * (p1.x - x) - p1.y) };
}
export const sub = (p1, p2) => add(p1, neg(p2));
/** k * pt by a Montgomery ladder over 256 bits; k is reduced mod n. */
export function mul(k, pt) {
  k = mod(k, N);
  let r0 = null; let r1 = pt;
  for (let i = 255; i >= 0; i--) {
    if ((k >> BigInt(i)) & 1n) { r0 = add(r0, r1); r1 = dbl(r1); } else { r1 = add(r0, r1); r0 = dbl(r0); }
  }
  return r0;
}

const toBytes = (v, len = 32) => {
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
};
const toInt = (b) => { let v = 0n; for (const x of b) v = (v << 8n) | BigInt(x); return v; };

/** Uncompressed SEC1: 0x04 || x || y. */
export const encodePoint = (pt) => { if (pt === null) throw new Error('spake2: infinity'); return concat(Uint8Array.of(4), toBytes(pt.x), toBytes(pt.y)); };
/** Accepts only a well-formed uncompressed point on the curve; the point at infinity cannot be written this way. */
export function decodePoint(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 65 || bytes[0] !== 4) throw new Error('spake2: point');
  const pt = { x: toInt(bytes.subarray(1, 33)), y: toInt(bytes.subarray(33)) };
  if (!onCurve(pt)) throw new Error('spake2: point');
  return pt;
}

/** The point for a seed: try-and-increment as described in the header. */
export async function derivePoint(seed) {
  const s = utf8(seed);
  for (let counter = 0; counter < 1000; counter++) {
    const x = toInt(await sha256(concat(s, Uint8Array.of(counter >>> 24, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255))));
    if (x >= P) continue;
    const rhs = mod(x * x * x - 3n * x + B);
    let y = pow(rhs, (P + 1n) / 4n);
    if (mod(y * y) !== rhs) continue;
    if (y & 1n) y = P - y;
    return { x, y };
  }
  throw new Error('spake2: no point');
}
let cache = null;
export async function constants() {
  if (!cache) cache = { M: await derivePoint(SPAKE2_M_SEED), N: await derivePoint(SPAKE2_N_SEED) };
  return cache;
}

export async function passwordScalar(password) {
  return mod(toInt(await sha256(utf8(PASSWORD_PREFIX + password))), N);
}
function randomScalar() {
  // 320 random bits reduced into [1, n-1]: the bias is below 2^-64.
  return (toInt(randomBytes(40)) % (N - 1n)) + 1n;
}
const lp = (b) => { const len = new Uint8Array(8); new DataView(len.buffer).setBigUint64(0, BigInt(b.length), true); return concat(len, b); };

/** role is "vault" (side A) or "phone" (side B). `scalar` is for tests only. */
export async function start(role, password, scalar) {
  if (role !== IDENTITY_VAULT && role !== IDENTITY_PHONE) throw new Error('spake2: role');
  const { M, N: Npt } = await constants();
  const w = await passwordScalar(password);
  const x = scalar ?? randomScalar();
  const own = role === IDENTITY_VAULT ? M : Npt;
  const share = add(mul(x, G), mul(w, own));
  return { role, w, x, share: encodePoint(share) };
}

/**
 * Finishes with the peer's share. Throws when the share is not a valid point or the shared point is infinity.
 * Returns { secret, confirm, check }: S (32 bytes), my confirmation MAC, and check(mac) for the peer's, in constant time.
 */
export async function finish(session, peerShare) {
  const { M, N: Npt } = await constants();
  const peer = decodePoint(peerShare);
  const peerBase = session.role === IDENTITY_VAULT ? Npt : M;
  const z = mul(session.x, sub(peer, mul(session.w, peerBase)));
  if (z === null) throw new Error('spake2: infinity');
  const X = session.role === IDENTITY_VAULT ? session.share : peerShare;
  const Y = session.role === IDENTITY_VAULT ? peerShare : session.share;
  const tt = concat(lp(utf8(IDENTITY_VAULT)), lp(utf8(IDENTITY_PHONE)), lp(X), lp(Y), lp(encodePoint(z)), lp(toBytes(session.w)));
  const h = await sha256(tt);
  const ke = h.subarray(0, 16); const ka = h.subarray(16);
  const kc = await hkdf(ka, utf8(SALT), utf8(CONFIRM_INFO), 32);
  const kcA = kc.subarray(0, 16); const kcB = kc.subarray(16);
  const mine = session.role === IDENTITY_VAULT ? await hmac(kcA, Y) : await hmac(kcB, X);
  const theirs = session.role === IDENTITY_VAULT ? await hmac(kcB, X) : await hmac(kcA, Y);
  const secret = await hkdf(ke, utf8(SALT), utf8(CODE_SECRET_INFO), 32);
  return { secret, confirm: mine, check: (mac) => equalBytes(mac, theirs) };
}
