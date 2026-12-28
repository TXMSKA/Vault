import "../../../test/guard.mjs";
import { spawnSync } from "node:child_process";
import { createCipheriv, createHash, createPrivateKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sshKey } from "../src/ssh-key.ts";

const home = mkdtempSync(join(tmpdir(), "service-ssh-key-")), passphrase = randomUUID(), title = "Synthetic server";
const exe = process.platform === "win32" ? "C:\\Windows\\System32\\OpenSSH\\ssh-keygen.exe" : "/usr/bin/ssh-keygen", available = existsSync(exe);
if (!available) console.log("Skipped on this system: the comparison of keys with ssh-keygen, which is not installed.");
let stage = "generate", checks = 0;
function check(ok) { checks++; if (!ok) throw new Error("check"); }
function refused(input, code, password) {
  let actual; try { sshKey(input, password); } catch (error) { actual = error.code; }
  check(actual === code);
}
function keygen(...args) {
  const env = { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: home, TEMP: home, TMP: home };
  const run = spawnSync(exe, args, { cwd: home, env, encoding: "utf8", windowsHide: true, timeout: 30000 });
  check(run.status === 0); return run.stdout.trim();
}
function compare(key, original, type) {
  check(key.type === type && !key.privateKey.includes("ENCRYPTED"));
  const privateKey = createPrivateKey(key.privateKey), data = Buffer.from(randomUUID()), hash = type === "Ed25519" ? null : "sha256";
  check(verify(hash, data, original, sign(hash, data, privateKey)));
  const [algorithm, b64, ...name] = key.publicKey.split(" ");
  check(algorithm === (hash ? "ssh-rsa" : "ssh-ed25519") && name.join(" ") === title);
  check(key.fingerprint === "SHA256:" + createHash("sha256").update(Buffer.from(b64, "base64")).digest("base64").slice(0, -1));
  if (available) {
    const path = join(home, "check.pub"); writeFileSync(path, key.publicKey + "\n");
    const result = keygen("-l", "-f", path);
    check(result.split(" ")[1] === key.fingerprint);
  }
}

// OpenBSD bcrypt_pbkdf test vector (password, salt, four rounds), so OpenSSH import runs even without ssh-keygen.
const uint = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const field = value => { const b = Buffer.from(value); return Buffer.concat([uint(b.length), b]); };
function openssh(privateKey, encrypted, corrupt = false) {
  const jwk = privateKey.export({ format: "jwk" }), x = Buffer.from(jwk.x, "base64url"), seed = Buffer.from(jwk.d, "base64url");
  const blob = Buffer.concat([field("ssh-ed25519"), field(x)]);
  if (corrupt) seed[0] ^= 1;
  const body = Buffer.concat([uint(99), uint(99), blob, field(Buffer.concat([seed, x])), field("")]);
  const plain = Buffer.concat([body, Buffer.from(Array.from({ length: (16 - body.length % 16) % 16 }, (_, i) => i + 1))]);
  const bytes = Buffer.from("5bbf0cc293587f1c3635555c27796598d47e579071bf427e9d8fbe842aba34d9", "hex");
  const cipher = createCipheriv("aes-128-ctr", bytes.subarray(0, 16), bytes.subarray(16));
  const binary = Buffer.concat([Buffer.from("openssh-key-v1\0"), field(encrypted ? "aes128-ctr" : "none"), field(encrypted ? "bcrypt" : "none"),
    field(encrypted ? Buffer.concat([field("salt"), uint(4)]) : ""), uint(1), field(blob), field(encrypted ? Buffer.concat([cipher.update(plain), cipher.final()]) : plain)]);
  const label = "OPENSSH PRIVATE KEY";
  return `-----BEGIN ${label}-----\n${binary.toString("base64")}\n-----END ${label}-----`;
}
try {
  const generated = sshKey(undefined, undefined, title), ed = createPrivateKey(generated.privateKey);
  check(ed.asymmetricKeyType === "ed25519" && sshKey().publicKey !== generated.publicKey);
  compare(generated, ed, "Ed25519");
  stage = "OpenSSH";
  compare(sshKey(openssh(ed, false), undefined, title), ed, "Ed25519");
  refused(openssh(ed, false, true), "ssh_invalid");
  const protectedKey = openssh(ed, true);
  refused(protectedKey, "ssh_passphrase"); refused(protectedKey, "ssh_wrong", passphrase);
  compare(sshKey(protectedKey, "password", title), ed, "Ed25519");
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  for (const [key, type, expected] of [[ed, "pkcs8", "Ed25519"], [rsa, "pkcs1", "RSA 2048"], [rsa, "pkcs8", "RSA 2048"]]) {
    stage = type + " " + expected;
    const pem = key.export({ format: "pem", type }), encrypted = key.export({ format: "pem", type, cipher: "aes-256-cbc", passphrase });
    compare(sshKey(pem.replaceAll("\n", "\r\n"), undefined, title), key, expected);
    refused(encrypted, "ssh_passphrase"); refused(encrypted, "ssh_wrong", randomUUID());
    const decrypted = sshKey(encrypted, passphrase, title); compare(decrypted, key, expected);
    check(sshKey(decrypted.privateKey).fingerprint === decrypted.fingerprint);
  }
  stage = "refusals";
  refused("", "ssh_invalid"); refused(generated.publicKey, "ssh_invalid"); refused(generated.privateKey.repeat(2), "ssh_invalid");
  refused("PuTTY-User-Key-File-3: ssh-rsa", "ssh_unsupported");
  for (const [kind, options] of [["dsa", { modulusLength: 1024, divisorLength: 160 }], ["ec", { namedCurve: "prime256v1" }], ["rsa", { modulusLength: 1024 }]]) {
    const key = generateKeyPairSync(kind, options).privateKey;
    for (const type of kind === "rsa" ? ["pkcs1", "pkcs8"] : kind === "ec" ? ["sec1", "pkcs8"] : ["pkcs8"])
      refused(key.export({ format: "pem", type }), kind === "rsa" ? "ssh_short" : "ssh_unsupported");
  }
  if (available) for (const kind of ["ed25519", "rsa", "ecdsa"]) for (const password of ["", passphrase]) {
    stage = "ssh-keygen " + kind;
    const path = join(home, randomUUID());
    keygen("-q", "-t", kind, ...kind === "rsa" ? ["-b", "3072"] : [], "-a", "4", "-N", password, "-f", path, "-C", title);
    const pem = readFileSync(path, "utf8");
    if (kind === "ecdsa") { refused(pem, "ssh_unsupported", password); continue; }
    if (password) { refused(pem, "ssh_passphrase"); refused(pem, "ssh_wrong", randomUUID()); }
    const key = sshKey(pem, password, title);
    check(key.publicKey === readFileSync(path + ".pub", "utf8").trim());
    check(key.fingerprint === keygen("-l", "-f", path + ".pub").split(" ")[1]);
    check(key.type === (kind === "rsa" ? "RSA 3072" : "Ed25519"));
  }
  if (available) for (const cipher of ["aes256-cbc", "aes256-gcm@openssh.com", "chacha20-poly1305@openssh.com"]) {
    stage = "ssh-keygen " + cipher;
    const path = join(home, randomUUID());
    keygen("-q", "-t", "ed25519", "-a", "4", "-Z", cipher, "-N", passphrase, "-f", path, "-C", title);
    const pem = readFileSync(path, "utf8");
    check(sshKey(pem, passphrase, title).publicKey === readFileSync(path + ".pub", "utf8").trim());
    refused(pem, "ssh_wrong", randomUUID());
  }
  console.log(`SSH keys: ${checks} checks passed, ssh-keygen ${available ? "verified" : "skipped (unavailable)"}.`);
} catch { throw new Error(`SSH keys failed at ${stage}, check ${checks}.`); }
finally { rmSync(home, { recursive: true, force: true }); }
