import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { encodeBytes, encodeQr, QR_MAX_BYTES } from "../src/renderer/qr.ts";

// The encoder is our own. A `qrcode` package is only the yardstick, taken from the package.json that VAULT_QRCODE_FROM names: it is loaded here, in the test, and no product code imports it.
const counts = { checks: 0 };
const check = Object.fromEntries(["equal", "deepEqual", "ok", "throws"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
let QRCode;
try { QRCode = createRequire(process.env.VAULT_QRCODE_FROM)("qrcode"); } catch { console.log("QR differential skipped: the qrcode package is not on this disk."); }

// A fixed seed, so the strings are the same on every run.
let seed = 20261222; const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/?#[]@!$&'()*+,;=% ";
function sample(index) {
  if (index < 150) return alphabet[next() % alphabet.length].repeat(1).padEnd(index + 1, alphabet[next() % alphabet.length]);
  const length = 1 + next() % 150; let text = "";
  while (new TextEncoder().encode(text).length < length) text += index % 3 === 0 ? String.fromCodePoint(0x80 + next() % 0x700) : alphabet[next() % alphabet.length];
  return text;
}
const rowsOf = matrix => matrix.modules.map(row => row.map(value => value ? 1 : 0));
const strings = ["1", "A", "12345", "HELLO", "https://vault.txmska.com/#p=AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", "x".repeat(213), "y".repeat(160), "z".repeat(179), "w".repeat(180)];
for (let index = 0; index < 220; index++) strings.push(sample(index));
// Lowercase only, so the default encoder keeps one byte segment: lengths 1 to 150 bytes.
for (let index = 0; index < 100; index++) { const length = 1 + (index * 37) % 150; let text = ""; while (text.length < length) text += "abcdefghijklmnopqrstuvwxyz"[next() % 26]; strings.push(text); }
let compared = 0, versions = new Set();
if (QRCode) for (const text of strings) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > QR_MAX_BYTES) continue;
  const ours = encodeQr(text), theirs = QRCode.create([{ data: text, mode: "byte" }], { errorCorrectionLevel: "M" });
  check.equal(ours.version, theirs.version); check.equal(ours.mask, theirs.maskPattern); check.equal(ours.size, theirs.modules.size);
  check.deepEqual(rowsOf(ours), Array.from({ length: theirs.modules.size }, (_, r) => Array.from({ length: theirs.modules.size }, (_, c) => theirs.modules.get(r, c) ? 1 : 0)));
  compared++; versions.add(ours.version);
}
// The yardstick as the plan names it, its default encoder: where it chooses one byte segment, the whole symbol must be the same as ours.
let defaults = 0;
if (QRCode) for (const text of strings) {
  if (new TextEncoder().encode(text).length > QR_MAX_BYTES) continue;
  const theirs = QRCode.create(text, { errorCorrectionLevel: "M" });
  if (theirs.segments.length !== 1 || theirs.segments[0].mode.id !== "Byte") continue;
  const ours = encodeQr(text);
  check.equal(ours.version, theirs.version); check.equal(ours.mask, theirs.maskPattern);
  check.deepEqual(rowsOf(ours), Array.from({ length: theirs.modules.size }, (_, r) => Array.from({ length: theirs.modules.size }, (_, c) => theirs.modules.get(r, c) ? 1 : 0)));
  defaults++;
}
if (QRCode) { check.ok(defaults >= 200, `default encoder compared ${defaults}`); console.log(`QR default encoder: ${defaults} strings compared.`); }
if (QRCode) { check.ok(compared >= 200, `compared ${compared}`); check.equal(versions.size, 10); console.log(`QR differential: ${compared} strings compared with qrcode, versions ${[...versions].sort((a, b) => a - b).join(",")}.`); }
// Without the yardstick: the shape of a symbol is still known.
check.equal(encodeQr("1").size, 21); check.equal(encodeQr("x".repeat(14)).version, 1); check.equal(encodeQr("x".repeat(15)).version, 2); check.equal(encodeQr("x".repeat(213)).version, 10);
check.throws(() => encodeBytes(new Uint8Array(QR_MAX_BYTES + 1)), /qr_too_long/);
// Level M and the mask, read back from the format information as ISO/IEC 18004 places it, computed here without the yardstick.
for (const text of ["abc", "x".repeat(100), "https://vault.txmska.com/#p=AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"]) {
  const symbol = encodeQr(text), size = symbol.size, data = (0b00 << 3) | symbol.mask; let rem = data << 10;
  for (let bit = 14; bit >= 10; bit--) if (rem & (1 << bit)) rem ^= 0x537 << (bit - 10);
  const format = ((data << 10) | rem) ^ 0x5412, at = (r, c) => symbol.modules[r][c] ? 1 : 0;
  for (let i = 0; i < 15; i++) {
    const want = (format >> i) & 1;
    check.equal(at(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8), want, `${text.slice(0, 8)} vertical ${i}`);
    check.equal(at(8, i < 8 ? size - i - 1 : i < 9 ? 15 - i : 14 - i), want, `${text.slice(0, 8)} horizontal ${i}`);
  }
  check.equal(at(size - 8, 8), 1);
}
export { counts };
