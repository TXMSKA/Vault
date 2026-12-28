import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { Entry, Passkey } from "vault-core";
import { ServiceError } from "./errors.ts";

/** Vault's authenticator id: the AAGUID a site reads in a new passkey's attestation. Fixed for every Vault, so it names the maker, never the person. */
export const AAGUID = Buffer.from("5ba0e8d4c2a34f0e9b7a1c6e3d2f8a41", "hex");
/** ES256, the only algorithm Vault makes: ECDSA on P-256 with SHA-256. */
export const ES256 = -7;
const FLAG_UP = 0x01, FLAG_UV = 0x04, FLAG_BE = 0x08, FLAG_BS = 0x10, FLAG_AT = 0x40;

// The few CBOR shapes CTAP2 needs (RFC 8949): unsigned and negative integers, byte and text strings, arrays, maps and booleans.
export type Cbor = number | bigint | string | boolean | null | Uint8Array | Cbor[] | Map<Cbor, Cbor>;
function head(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 0x100) return Buffer.from([(major << 5) | 24, value]);
  if (value < 0x10000) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(value, 1); return b; }
  if (value < 0x100000000) { const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(value, 1); return b; }
  throw new ServiceError("invalid");
}
/** Encodes with the canonical CTAP2 map order: shorter keys first, then bytewise. */
export function encode(value: Cbor): Buffer {
  if (typeof value === "number") { if (!Number.isSafeInteger(value)) throw new ServiceError("invalid"); return value >= 0 ? head(0, value) : head(1, -1 - value); }
  if (typeof value === "string") { const bytes = Buffer.from(value, "utf8"); return Buffer.concat([head(3, bytes.length), bytes]); }
  if (typeof value === "boolean") return Buffer.from([value ? 0xf5 : 0xf4]);
  if (value === null) return Buffer.from([0xf6]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encode)]);
  if (value instanceof Map) {
    const pairs = [...value].map(([k, v]) => [encode(k), encode(v)] as const).sort(([a], [b]) => a.length - b.length || Buffer.compare(a, b));
    return Buffer.concat([head(5, pairs.length), ...pairs.flat()]);
  }
  throw new ServiceError("invalid");
}
/** Decodes one item and refuses trailing bytes, indefinite lengths, tags and floats: a request is small and plain. */
export function decode(input: Uint8Array): Cbor {
  const bytes = Buffer.from(input); let at = 0, depth = 0;
  const need = (n: number) => { if (at + n > bytes.length) throw new ServiceError("invalid"); };
  const length = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) { need(1); return bytes[at++]; }
    if (info === 25) { need(2); const v = bytes.readUInt16BE(at); at += 2; return v; }
    if (info === 26) { need(4); const v = bytes.readUInt32BE(at); at += 4; return v; }
    throw new ServiceError("invalid");
  };
  const item = (): Cbor => {
    if (++depth > 16) throw new ServiceError("invalid");
    need(1); const first = bytes[at++], major = first >> 5, info = first & 31;
    let out: Cbor;
    if (major === 0) out = length(info);
    else if (major === 1) out = -1 - length(info);
    else if (major === 2 || major === 3) { const n = length(info); need(n); const slice = bytes.subarray(at, at + n); at += n; out = major === 2 ? new Uint8Array(slice) : slice.toString("utf8"); }
    else if (major === 4) { const n = length(info); if (n > 256) throw new ServiceError("invalid"); out = Array.from({ length: n }, item); }
    else if (major === 5) { const n = length(info); if (n > 64) throw new ServiceError("invalid"); const map = new Map<Cbor, Cbor>(); for (let i = 0; i < n; i++) { const k = item(); map.set(k, item()); } out = map; }
    else if (first === 0xf4 || first === 0xf5) out = first === 0xf5;
    else if (first === 0xf6) out = null;
    else throw new ServiceError("invalid");
    depth--; return out;
  };
  const value = item(); if (at !== bytes.length) throw new ServiceError("invalid");
  return value;
}

/** The passkey's private key; a passkey without one (as an app sees it) cannot sign. */
function keyOf(passkey: Passkey) { if (!passkey.privateKey) throw new ServiceError("invalid"); return createPrivateKey({ key: Buffer.from(passkey.privateKey, "base64"), format: "der", type: "pkcs8" }); }
const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const fromB64u = (text: string) => Buffer.from(text, "base64url");
const rpHash = (rpId: string) => createHash("sha256").update(rpId, "utf8").digest();

/** A site's id: a host name, lower case, as WebAuthn gives it. */
export function rpIdOf(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 253) throw new ServiceError("invalid");
  const host = value.toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)) throw new ServiceError("invalid");
  return host;
}

/** A new passkey: a fresh P-256 key, a random id, and what the site said about the account. */
export function makePasskey(input: { rpId: string; rpName: string; userId: Uint8Array; userName: string; displayName: string }, now: Date): Passkey {
  if (input.userId.length < 1 || input.userId.length > 64) throw new ServiceError("invalid");
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    credentialId: b64u(randomBytes(32)), rpId: input.rpId, rpName: input.rpName.slice(0, 200), userId: b64u(input.userId),
    userName: input.userName.slice(0, 200), displayName: input.displayName.slice(0, 200),
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), signCount: 0, created: now.toISOString(),
  };
}

/** The passkey's public key as COSE_Key: EC2, ES256, P-256, x and y. */
export function coseKey(passkey: Passkey): Buffer {
  const jwk = createPublicKey(keyOf(passkey)).export({ format: "jwk" });
  return encode(new Map<Cbor, Cbor>([[1, 2], [3, ES256], [-1, 1], [-2, fromB64u(jwk.x!)], [-3, fromB64u(jwk.y!)]]));
}

/** Authenticator data: the site's hash, the flags, the counter and, for a new passkey, its id and public key. A Vault passkey is synced, so BE and BS are set. */
export function authData(passkey: Passkey, attested: boolean): Buffer {
  const flags = FLAG_UP | FLAG_UV | FLAG_BE | FLAG_BS | (attested ? FLAG_AT : 0), counter = Buffer.alloc(4); counter.writeUInt32BE(passkey.signCount >>> 0);
  const parts: Buffer[] = [rpHash(passkey.rpId), Buffer.from([flags]), counter];
  if (attested) { const id = fromB64u(passkey.credentialId), size = Buffer.alloc(2); size.writeUInt16BE(id.length); parts.push(AAGUID, size, id, coseKey(passkey) as Buffer); }
  return Buffer.concat(parts);
}

/** The CTAP2 authenticatorMakeCredential answer, with "none" attestation: Vault vouches for nothing beyond the key. */
export function attestation(passkey: Passkey): Buffer {
  return encode(new Map<Cbor, Cbor>([[1, "none"], [2, authData(passkey, true)], [3, new Map()]]));
}

/** The CTAP2 authenticatorGetAssertion answer: the credential, the authenticator data, the ES256 signature over it and the client data hash, and the account. */
export function assertion(passkey: Passkey, clientDataHash: Uint8Array): Buffer {
  if (clientDataHash.length !== 32) throw new ServiceError("invalid");
  const data = authData(passkey, false);
  const signature = sign("sha256", Buffer.concat([data, Buffer.from(clientDataHash)]) as Buffer<ArrayBuffer>, keyOf(passkey));
  const user = new Map<Cbor, Cbor>([["id", fromB64u(passkey.userId)], ...passkey.userName ? [["name", passkey.userName] as [Cbor, Cbor]] : [], ...passkey.displayName ? [["displayName", passkey.displayName] as [Cbor, Cbor]] : []]);
  return encode(new Map<Cbor, Cbor>([[1, new Map<Cbor, Cbor>([["type", "public-key"], ["id", fromB64u(passkey.credentialId)]])], [2, data], [3, signature], [4, user]]));
}

/** The passkeys of an entry that answer for a site, in the order the request allows them. An empty allow list means any of the site's passkeys. */
export function matching(entries: readonly Entry[], rpId: string, allow: readonly string[] = []): { entry: Entry; passkey: Passkey }[] {
  const out: { entry: Entry; passkey: Passkey }[] = [];
  for (const entry of entries) for (const passkey of entry.passkeys ?? []) if (passkey.rpId === rpId && (allow.length === 0 || allow.includes(passkey.credentialId))) out.push({ entry, passkey });
  return out;
}

/** A passkey with its private key taken out: what leaves the service. */
/**
 * What Windows hands a passkey provider: a CTAP2 request as CBOR, without the command byte (webauthn.dll decodes it so on this machine).
 * authenticatorMakeCredential: 1 clientDataHash, 2 rp, 3 user, 4 algorithms, 5 excludeList. authenticatorGetAssertion: 1 rpId, 2 clientDataHash, 3 allowList.
 * The result has the shape of the bridge's own request; anything else is refused.
 */
export function ctapRequest(kind: "create" | "get", value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length > 16384) throw new ServiceError("invalid");
  let map: Cbor; try { map = decode(Buffer.from(value, "base64")); } catch { throw new ServiceError("invalid"); }
  if (!(map instanceof Map)) throw new ServiceError("invalid");
  const text = (item: Cbor | undefined, max: number) => { if (item === undefined) return ""; if (typeof item !== "string" || item.length > max) throw new ServiceError("invalid"); return item; };
  const bytes = (item: Cbor | undefined, max: number) => { if (!(item instanceof Uint8Array) || !item.length || item.length > max) throw new ServiceError("invalid"); return item; };
  const ids = (item: Cbor | undefined) => { if (item === undefined) return []; if (!Array.isArray(item) || item.length > 64) throw new ServiceError("invalid"); return item.map(one => { if (!(one instanceof Map)) throw new ServiceError("invalid"); return b64u(bytes(one.get("id"), 256)); }); };
  if (kind === "get") {
    const hash = bytes(map.get(2), 32); if (hash.length !== 32) throw new ServiceError("invalid");
    return { rpId: text(map.get(1), 253), clientDataHash: Buffer.from(hash).toString("base64"), allow: ids(map.get(3)) };
  }
  const rp = map.get(2), user = map.get(3), algorithms = map.get(4);
  if (!(rp instanceof Map) || !(user instanceof Map) || !Array.isArray(algorithms)) throw new ServiceError("invalid");
  // Vault makes ES256 keys only; a site that does not take them gets "unsupported", and Windows offers another provider.
  if (!algorithms.some(item => item instanceof Map && item.get("alg") === ES256 && item.get("type") === "public-key")) throw new ServiceError("unsupported");
  return { rpId: text(rp.get("id"), 253), rpName: text(rp.get("name"), 200), userId: b64u(bytes(user.get("id"), 64)), userName: text(user.get("name"), 200), displayName: text(user.get("displayName"), 200), exclude: ids(map.get(5)) };
}
export const publicPasskey = ({ privateKey: _, ...rest }: Passkey): Omit<Passkey, "privateKey"> => rest;
