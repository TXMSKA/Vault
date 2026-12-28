import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import type { Entry, Field } from "vault-core";
import { ServiceError } from "./errors.ts";

/** The most bytes one signature covers: a payload or a hash, never a whole release file. */
export const SIGN_MAX_BYTES = 64 * 1024;
/** Signature history: [label, caller, ISO time], newest first, cut to what fits one field. */
export type SignRecord = [string, string, string];
const HISTORY_CHARS = 32000;

function publicParts(privateKey: string) {
  let key;
  try { key = createPrivateKey({ key: privateKey, format: "pem" }); } catch { throw new ServiceError("invalid"); }
  if (key.asymmetricKeyType !== "ed25519") throw new ServiceError("invalid");
  const spki = createPublicKey(key).export({ type: "spki", format: "der" });
  return { publicKey: createPublicKey(key).export({ type: "spki", format: "pem" }).toString().trim(), fingerprint: "SHA256:" + createHash("sha256").update(spki).digest("base64").replace(/=+$/, "") };
}

/** A new Ed25519 pair: the private half as PKCS#8 PEM, which only the service ever holds. */
export function newSigningKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim();
  return { privateKey: pem, ...publicParts(pem) };
}

export function history(entry: Entry): SignRecord[] {
  const value = entry.fields.find(field => field.id === "history")?.value ?? "";
  if (!value) return [];
  try {
    const rows = JSON.parse(value);
    return Array.isArray(rows) ? rows.filter((row): row is SignRecord => Array.isArray(row) && row.length === 3 && row.every(item => typeof item === "string")) : [];
  } catch { return []; }
}

function historyText(rows: SignRecord[]) {
  const kept = [...rows];
  let text = JSON.stringify(kept);
  while (text.length > HISTORY_CHARS && kept.length) { kept.pop(); text = JSON.stringify(kept); }
  return text;
}

/** Rebuilds a signing entry's fields from its private key, so the public key and fingerprint can never disagree with it. */
export function signingFields(entry: Entry): Field[] {
  const secret = entry.fields.find(field => field.id === "privateKey");
  if (!secret?.secret || !secret.value || secret.value.length > 4000) throw new ServiceError("invalid");
  const parts = publicParts(secret.value);
  return [
    { id: "privateKey", name: "", value: secret.value, secret: true },
    { id: "publicKey", name: "", value: parts.publicKey, secret: false },
    { id: "fingerprint", name: "", value: parts.fingerprint, secret: false },
    { id: "history", name: "", value: historyText(history(entry)), secret: false },
  ];
}

export function signingEntry(id: string, name: string, now: string): Entry {
  const key = newSigningKey();
  return {
    id, kind: "signing", title: name, favorite: false, note: "", totp: "", recovery: [], files: [], updatedAt: now,
    fields: [
      { id: "privateKey", name: "", value: key.privateKey, secret: true },
      { id: "publicKey", name: "", value: key.publicKey, secret: false },
      { id: "fingerprint", name: "", value: key.fingerprint, secret: false },
      { id: "history", name: "", value: "[]", secret: false },
    ],
  };
}

/** Signs `data` with the entry's key and returns the entry with the signature recorded first in its history. */
export function signWith(entry: Entry, data: Buffer, label: string, caller: string, now: string) {
  const privateKey = entry.fields.find(field => field.id === "privateKey")!.value;
  const signature = sign(null, data, createPrivateKey({ key: privateKey, format: "pem" })).toString("base64");
  const rows = [[label, caller, now] as SignRecord, ...history(entry)];
  const fields = entry.fields.map(field => field.id === "history" ? { ...field, value: historyText(rows) } : field);
  return { signature, entry: { ...entry, fields, updatedAt: now } };
}

/** What any app sees of a signing entry: everything but the private key. */
export function withoutPrivate(entry: Entry): Entry {
  return entry.kind !== "signing" ? entry : { ...entry, fields: entry.fields.map(field => field.id === "privateKey" ? { ...field, value: "" } : field) };
}

export function signingName(value: unknown) {
  if (typeof value !== "string") throw new ServiceError("invalid");
  const name = value.trim();
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new ServiceError("invalid");
  return name;
}
