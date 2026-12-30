import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { base32, base32Encode, codeUri, parseKey, totp, URI_MAX } from "../dist/main/totp.js";
import { encodeQr } from "../src/renderer/qr.ts";
import { readQr } from "../../../remote/web/qr-read.js";
import { en, es } from "../src/renderer/i18n.ts";

export const counts = { checks: 0 };
const check = new Proxy(assert, { get: (target, name) => (...args) => { counts.checks++; return target[name](...args); } });

/** The code as a camera would see it: dark modules on white, four white modules around. */
function picture(matrix, scale = 4) {
  const side = (matrix.size + 8) * scale, data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    if (!matrix.modules[Math.floor(y / scale) - 4]?.[Math.floor(x / scale) - 4]) continue;
    data.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
  }
  return [data, side, side];
}

try {
  // The encoder is the inverse of the decoder, at every length of key.
  for (let length = 1; length <= 64; length++) {
    const bytes = Buffer.from(Array.from({ length }, (_, i) => (i * 37 + length) % 256));
    check.ok(base32(base32Encode(bytes))?.equals(bytes), `length ${length}`);
  }
  // What another code app reads from the QR gives the same codes as Vault.
  const now = Date.parse("2026-12-01T10:00:00Z");
  for (const [stored, title, user] of [["JBSWY3DPEHPK3PXP", "Synthetic Mail", "alex@example.com"], ["otpauth://totp/Old:someone?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Old", "Renamed", "x"], ["JBSW Y3DP EHPK 3PXP", "Título con acentos", ""]]) {
    const uri = codeUri(stored, title, user);
    check.ok(uri.startsWith("otpauth://totp/") && uri.length <= URI_MAX, uri);
    const read = readQr(...picture(encodeQr(uri)), () => 0);
    check.equal(read, uri);
    const key = parseKey(read), own = parseKey(stored);
    check.equal(totp(key, now).code, totp(own, now).code);
  }
  // Too long for a QR: the names are cut, and the address still holds the key.
  const long = codeUri("JBSWY3DPEHPK3PXP", "Title ".repeat(80), "user".repeat(80));
  check.ok(long.length <= URI_MAX); check.equal(readQr(...picture(encodeQr(long)), () => 0), long);
  const malformed = codeUri("otpauth://totp/50%?secret=JBSWY3DPEHPK3PXP", "Mail", "");
  check.ok(malformed.includes("50%25")); check.equal(parseKey(malformed).toString("hex"), parseKey("JBSWY3DPEHPK3PXP").toString("hex"));
  check.ok(codeUri("JBSWY3DPEHPK3PXP", "\ud800", "a".repeat(32000)).length <= URI_MAX);
  check.equal(codeUri("not a key!", "a", "b"), undefined);
  check.throws(() => codeUri("A".repeat(400), "a", "b"), error => error.code === "too_long");

  // A phone's last use, in words.
  const prior = globalThis.window; globalThis.window ??= { vault: {} };
  const { lastUsed } = await import("../src/renderer/phones.ts");
  if (prior === undefined) delete globalThis.window;
  const at = new Date(2026, 11, 20, 15, 0).getTime(), ago = minutes => new Date(at - minutes * 60000).toISOString();
  for (const [language, t] of [["en", en], ["es", es]]) {
    check.equal(lastUsed("no date", language, at), "");
    const moment = lastUsed(ago(0), language, at), yesterday = lastUsed(ago(24 * 60), language, at), older = lastUsed(ago(8 * 24 * 60), language, at);
    check.ok(moment && yesterday && older && new Set([moment, yesterday, older]).size === 3, `${language} ${t.lock}`);
  }
  check.equal(lastUsed(ago(24 * 60), "es", at), "Último uso: ayer");
  check.equal(lastUsed(ago(0), "es", at), "Último uso: hace un momento");
} catch (error) {
  console.error("Vault app house tests failed.");
  console.error(String(error?.stack ?? error).split("\n").slice(0, 8).join("\n"));
  throw new Error("house check failed");
}
