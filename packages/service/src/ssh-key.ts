import { createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, timingSafeEqual, type CipherGCMTypes, type KeyObject } from "node:crypto";
import { ServiceError } from "./errors.ts";

function requireKey(ok: unknown, code = "ssh_invalid"): asserts ok { if (!ok) throw new ServiceError(code); }
function word(n: number) { const result = Buffer.alloc(4); result.writeUInt32BE(n); return result; }
function pack(...parts: Buffer[]) { return Buffer.concat(parts.flatMap(bytes => [word(bytes.length), bytes])); }
function reader(bytes: Buffer) {
  let offset = 0;
  const uint = () => { const value = bytes.readUInt32BE(offset); offset += 4; return value; };
  const field = () => { const n = uint(), start = offset; offset += n; requireKey(offset <= bytes.length); return bytes.subarray(start, offset); };
  return { uint, field, rest: () => bytes.subarray(offset), done: () => requireKey(offset === bytes.length) };
}

/** Blowfish starts with 18 + 1024 words of pi. Machin's formula avoids a table of 1042 literals. */
function initialState() {
  const scale = 1n << (1042n * 32n + 64n);
  function atan(n: bigint) {
    let result = 0n, term = scale / n;
    for (let i = 1n; term; i += 2n) { result += term / i; term /= -n * n; }
    return result;
  }
  const digits = ((16n * atan(5n) - 4n * atan(239n) - 3n * scale) >> 64n).toString(16);
  return Uint32Array.from(digits.match(/.{8}/g)!, hex => parseInt(hex, 16));
}
let pi: Uint32Array | undefined;
/** OpenSSH bcrypt_pbkdf uses a different expand order, text and byte order from password bcrypt. */
function bcrypt(pass: Buffer, salt: Buffer) {
  const state = (pi ??= initialState()).slice();
  const f = (x: number) => ((state[18 + (x >>> 24)] + state[274 + (x >>> 16 & 255)]) ^ state[530 + (x >>> 8 & 255)]) + state[786 + (x & 255)];
  let left = 0, right = 0;
  function encrypt(a: number, b: number) {
    a ^= state[0];
    for (let i = 1; i <= 16; i += 2) { b ^= f(a) ^ state[i]; a ^= f(b) ^ state[i + 1]; }
    left = b ^ state[17]; right = a;
  }
  function expand(key: Buffer, salted = false) {
    for (let i = 0; i < 18; i++) state[i] ^= key.readUInt32BE((i % 16) * 4);
    left = right = 0;
    for (let i = 0; i < state.length; i += 2) {
      if (salted) { left ^= salt.readUInt32BE((i % 16) * 4); right ^= salt.readUInt32BE((i % 16) * 4 + 4); }
      encrypt(left, right); state[i] = left; state[i + 1] = right;
    }
  }
  expand(pass, true);
  for (let i = 0; i < 64; i++) { expand(salt); expand(pass); }
  const text = Buffer.from("OxychromaticBlowfishSwatDynamite");
  for (let i = 0; i < text.length; i += 8) {
    left = text.readUInt32BE(i); right = text.readUInt32BE(i + 4);
    for (let round = 0; round < 64; round++) encrypt(left, right);
    text.writeUInt32LE(left >>> 0, i); text.writeUInt32LE(right >>> 0, i + 4);
  }
  state.fill(0); return text;
}
function derive(password: string, salt: Buffer, rounds: number, size: number) {
  const result = Buffer.alloc(size), stride = Math.ceil(size / 32), pass = createHash("sha512").update(password).digest();
  for (let block = 0; block < stride; block++) {
    let previous: Buffer = Buffer.concat([salt, word(block + 1)]);
    for (let round = 0; round < rounds; round++) {
      const hash = createHash("sha512").update(previous).digest(); previous.fill(0);
      previous = bcrypt(pass, hash);
      for (let i = block; i < size; i += stride) result[i] ^= previous[Math.floor(i / stride)];
    }
    previous.fill(0);
  }
  pass.fill(0); return result;
}
/** OpenSSH authenticates just the ciphertext. Node's IETF ChaCha20-Poly1305 also authenticates lengths. */
function chacha(bytes: Buffer, encrypted: Buffer, tag: Buffer) {
  const stream = createDecipheriv("chacha20", bytes.subarray(0, 32), Buffer.alloc(16)), block = stream.update(Buffer.alloc(64));
  const little = (part: Buffer) => BigInt("0x" + Buffer.from(part).reverse().toString("hex"));
  const r = little(block.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn, s = little(block.subarray(16, 32));
  block.fill(0); let sum = 0n;
  for (let i = 0; i < encrypted.length; i += 16) {
    const part = encrypted.subarray(i, i + 16), high = 1n << BigInt(part.length * 8);
    sum = (sum + little(part) + high) * r % ((1n << 130n) - 5n);
  }
  const expected = Buffer.from(BigInt.asUintN(128, sum + s).toString(16).padStart(32, "0"), "hex").reverse();
  requireKey(timingSafeEqual(tag, expected), "ssh_wrong");
  return Buffer.concat([stream.update(encrypted), stream.final()]);
}
function decrypt(cipher: string, options: Buffer, encrypted: Buffer, tag: Buffer, password?: string) {
  const match = /^aes(128|192|256)-(ctr|cbc|gcm@openssh\.com)$/.exec(cipher);
  const poly = cipher === "chacha20-poly1305@openssh.com";
  requireKey(match || cipher === "3des-cbc" || poly, "ssh_unsupported");
  const bits = match ? Number(match[1]) : 192, gcm = match?.[2].startsWith("gcm"), ivLength = gcm ? 12 : match ? 16 : 8;
  requireKey(tag.length === (gcm || poly ? 16 : 0));
  const data = reader(options), salt = data.field(), rounds = data.uint(); data.done();
  requireKey(salt.length && rounds && rounds <= 1024);
  requireKey(password, "ssh_passphrase");
  const bytes = derive(password, salt, rounds, poly ? 64 : bits / 8 + ivLength);
  try {
    if (poly) return chacha(bytes, encrypted, tag);
    const key = bytes.subarray(0, bits / 8), iv = bytes.subarray(bits / 8);
    const decipher = gcm ? createDecipheriv(`aes-${bits}-gcm` as CipherGCMTypes, key, iv).setAuthTag(tag) :
      createDecipheriv(match ? `aes-${bits}-${match[2]}` : "des-ede3-cbc", key, iv).setAutoPadding(false);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch { throw new ServiceError("ssh_wrong"); }
  finally { bytes.fill(0); }
}

const number = (bytes: Buffer) => BigInt("0x" + bytes.toString("hex"));
const encode = (n: bigint) => { const hex = n.toString(16); return Buffer.from(hex.length % 2 ? "0" + hex : hex, "hex").toString("base64url"); };
function openSsh(bytes: Buffer, password?: string) {
  const magic = Buffer.from("openssh-key-v1\0");
  requireKey(bytes.subarray(0, magic.length).equals(magic));
  const file = reader(bytes.subarray(magic.length)), cipher = file.field().toString(), kdf = file.field().toString(), options = file.field();
  requireKey(file.uint() === 1);
  const blob = file.field(), algorithm = reader(blob).field().toString(), body = file.field();
  requireKey(algorithm === "ssh-ed25519" || algorithm === "ssh-rsa", "ssh_unsupported");
  const clear = cipher === "none";
  requireKey(clear ? kdf === "none" && !options.length && !file.rest().length : kdf === "bcrypt");
  const plain = clear ? body : decrypt(cipher, options, body, file.rest(), password);
  try {
    const data = reader(plain);
    requireKey(data.uint() === data.uint(), clear ? "ssh_invalid" : "ssh_wrong");
    requireKey(data.field().toString() === algorithm);
    let key: KeyObject;
    if (algorithm === "ssh-ed25519") {
      const x = data.field(), seed = data.field();
      requireKey(x.length === 32 && seed.length === 64 && seed.subarray(32).equals(x));
      key = createPrivateKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: x.toString("base64url"), d: seed.subarray(0, 32).toString("base64url") } });
    } else {
      const [n, e, d, qi, p, q] = Array.from({ length: 6 }, () => number(data.field()));
      requireKey(p > 1n && q > 1n && p * q === n && qi * q % p === 1n);
      key = createPrivateKey({ format: "jwk", key: { kty: "RSA", n: encode(n), e: encode(e), d: encode(d), qi: encode(qi),
        p: encode(p), q: encode(q), dp: encode(d % (p - 1n)), dq: encode(d % (q - 1n)) } });
    }
    data.field();
    requireKey(data.rest().every((value, index) => value === index + 1));
    requireKey(publicBlob(key).equals(blob)); return key;
  } finally { plain.fill(0); }
}
function parse(input: string, passphrase?: string) {
  requireKey(typeof input === "string" && input.length <= 32000);
  const pem = input.trim().replace(/\r\n?/g, "\n");
  requireKey(!/^(?:PuTTY-User-Key-File-|-----BEGIN (?:EC|DSA) )/.test(pem), "ssh_unsupported");
  const match = /^-----BEGIN ((?:RSA |OPENSSH |ENCRYPTED )?PRIVATE KEY)-----\n([\s\S]+)\n-----END \1-----$/.exec(pem);
  requireKey(match);
  requireKey(!match[2].includes("-----"));
  if (match[1].startsWith("OPENSSH")) {
    const encoded = match[2].replace(/\s/g, ""), bytes = Buffer.from(encoded, "base64");
    try { requireKey(bytes.toString("base64") === encoded); return openSsh(bytes, passphrase); }
    finally { bytes.fill(0); }
  }
  const encrypted = match[1].startsWith("ENCRYPTED") || /Proc-Type: 4,ENCRYPTED/.test(pem);
  requireKey(!encrypted || passphrase, "ssh_passphrase");
  try { return createPrivateKey({ key: pem, format: "pem", passphrase }); }
  catch { throw new ServiceError(encrypted ? "ssh_wrong" : "ssh_invalid"); }
}
function publicBlob(key: KeyObject) {
  const jwk = createPublicKey(key).export({ format: "jwk" });
  if (key.asymmetricKeyType === "ed25519") return pack(Buffer.from("ssh-ed25519"), Buffer.from(jwk.x!, "base64url"));
  const mpint = (s: string) => { const b = Buffer.from(s, "base64url"); return b[0] & 128 ? Buffer.concat([Buffer.of(0), b]) : b; };
  return pack(Buffer.from("ssh-rsa"), mpint(jwk.e!), mpint(jwk.n!));
}

export function sshKey(privateKey?: string, passphrase?: string, name = "") {
  try {
    const key = privateKey === undefined ? generateKeyPairSync("ed25519").privateKey : parse(privateKey, passphrase);
    const rsa = key.asymmetricKeyType === "rsa", bits = key.asymmetricKeyDetails?.modulusLength;
    requireKey(rsa || key.asymmetricKeyType === "ed25519", "ssh_unsupported");
    requireKey(!rsa || bits && bits >= 2048, "ssh_short");
    const blob = publicBlob(key), comment = name.replace(/[\x00-\x1f\x7f]/g, " ").trim();
    return { privateKey: key.export({ format: "pem", type: "pkcs8" }).toString(),
      publicKey: [rsa ? "ssh-rsa" : "ssh-ed25519", blob.toString("base64"), comment].filter(Boolean).join(" "),
      fingerprint: "SHA256:" + createHash("sha256").update(blob).digest("base64").replace(/=+$/, ""), type: rsa ? `RSA ${bits}` : "Ed25519" };
  } catch (error) { throw error instanceof ServiceError ? error : new ServiceError("ssh_invalid"); }
}
