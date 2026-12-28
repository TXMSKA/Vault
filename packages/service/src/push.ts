// Web Push to a paired phone, sent by this computer with node:crypto only: the message is encrypted to the phone's subscription (RFC 8291,
// aes128gcm, RFC 8188) and signed with the key pair the phone made for it (VAPID, RFC 8292). No relay and no third party holds anything readable.
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from "node:crypto";
import type { JsonWebKey } from "node:crypto";

export type PushTarget = { endpoint: string; p256dh: string; auth: string; key: JsonWebKey };
/** The push services of the browsers; Windows hands each subscription its own name under notify.windows.com. */
const HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);
const HOST_SUFFIX = ".notify.windows.com";
const RECORD = 4096, TIMEOUT_MS = 10000, VAPID_LIFE_S = 12 * 3600;

const b64u = (value: Buffer) => value.toString("base64url");
const bytes = (value: unknown, length: number) => { if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null; const out = Buffer.from(value, "base64url"); return out.length === length ? out : null; };

/** The endpoint as a URL when it is one to send to: https on a known push service, or an origin named by the `allowed` option (tests). */
export function pushEndpoint(value: unknown, allowed: readonly string[] = []): URL | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL; try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.hash) return null;
  if (allowed.includes(url.origin)) return url;
  return url.protocol === "https:" && !url.port && (HOSTS.has(url.hostname) || url.hostname.endsWith(HOST_SUFFIX) && url.hostname.length > HOST_SUFFIX.length) ? url : null;
}

/** A subscription as a phone sends it, checked whole: null when any part could not be used. */
export function pushTarget(message: Record<string, unknown>, allowed: readonly string[] = []): PushTarget | null {
  const { endpoint, p256dh, auth } = message, key = message.key as JsonWebKey | undefined, point = bytes(p256dh, 65);
  if (!pushEndpoint(endpoint, allowed) || !point || point[0] !== 4 || !bytes(auth, 16)) return null;
  if (!key || typeof key !== "object" || key.kty !== "EC" || key.crv !== "P-256" || !bytes(key.x, 32) || !bytes(key.y, 32) || !bytes(key.d, 32)) return null;
  const jwk = { kty: "EC", crv: "P-256", x: key.x, y: key.y, d: key.d };
  try { createPrivateKey({ key: jwk, format: "jwk" }); const probe = createECDH("prime256v1"); probe.generateKeys(); probe.computeSecret(point); } catch { return null; }
  return { endpoint: endpoint as string, p256dh: p256dh as string, auth: auth as string, key: jwk };
}

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
const info = (label: string, ...rest: Buffer[]) => Buffer.concat([Buffer.from(label), Buffer.from([0]), ...rest]);
const one = Buffer.from([1]);

/** One aes128gcm record holding `plaintext`, for the subscription's public key and auth secret. `fixed` sets the salt and sender key (test vectors). */
export function encryptPush(plaintext: Buffer, p256dh: Buffer, auth: Buffer, fixed?: { salt: Buffer; privateKey: Buffer }): Buffer {
  const sender = createECDH("prime256v1");
  if (fixed) sender.setPrivateKey(fixed.privateKey); else sender.generateKeys();
  const publicKey = sender.getPublicKey(), salt = fixed?.salt ?? randomBytes(16);
  // RFC 8291 section 3.4: the input keying material comes from the ECDH secret and the auth secret, bound to both public keys.
  const ikm = hmac(hmac(auth, sender.computeSecret(p256dh)), Buffer.concat([info("WebPush: info", p256dh, publicKey), one]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([info("Content-Encoding: aes128gcm"), one])).subarray(0, 16), nonce = hmac(prk, Buffer.concat([info("Content-Encoding: nonce"), one])).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // The delimiter 2 marks the last record (RFC 8188 section 2).
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(RECORD);
  return Buffer.concat([salt, size, Buffer.from([publicKey.length]), publicKey, body]);
}

/** The `Authorization` of RFC 8292: a short-lived ES256 token for the push service's origin, and the public key it verifies with. */
export function vapidHeader(audience: string, subject: string, key: JsonWebKey, now: number): string {
  const part = (value: object) => b64u(Buffer.from(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: Math.floor(now / 1000) + VAPID_LIFE_S, sub: subject })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: createPrivateKey({ key, format: "jwk" }), dsaEncoding: "ieee-p1363" });
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(String(key.x), "base64url"), Buffer.from(String(key.y), "base64url")]);
  return `vapid t=${unsigned}.${b64u(signature)}, k=${b64u(publicKey)}`;
}

/** Sends one push and resolves to the service's status. Redirects are not followed, the answer's body is not read, and the call is bounded in time. */
export async function sendPush(target: PushTarget, payload: object, options: { subject: string; ttl: number; topic: string; now: number; allowed?: readonly string[]; signal?: AbortSignal; fetch?: typeof fetch }): Promise<number> {
  const url = pushEndpoint(target.endpoint, options.allowed);
  if (!url) throw new Error("endpoint");
  const body = encryptPush(Buffer.from(JSON.stringify(payload)), Buffer.from(target.p256dh, "base64url"), Buffer.from(target.auth, "base64url"));
  const headers = { Authorization: vapidHeader(url.origin, options.subject, target.key, options.now), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(Math.max(0, Math.floor(options.ttl))), Urgency: "high", Topic: options.topic };
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
  const response = await (options.fetch ?? fetch)(url.href, { method: "POST", headers, body: new Uint8Array(body), redirect: "manual", signal });
  await response.body?.cancel().catch(() => undefined);
  return response.status;
}
