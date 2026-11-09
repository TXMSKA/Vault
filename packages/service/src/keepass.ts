import { gunzipSync } from "node:zlib";
import { MAX_FILE_BYTES } from "vault-core";
import { ServiceError } from "./errors.ts";
import { accept, draft, parsed, put, set, sites, typeOf } from "./import-model.ts";
import type { Attached, Parsed } from "./import-model.ts";
import { xml } from "./xml.ts";
import type { XmlNode } from "./xml.ts";
const invalid = () => new ServiceError("invalid");
const blank = (text: string) => /[^ \t\n]/.test(text);
const STANDARD = new Set(["Title", "UserName", "Password", "URL", "Notes"]);
const OTP = ["otp", "TimeOtp-Secret", "TimeOtp-Secret-Hex", "TimeOtp-Secret-Base32", "TimeOtp-Secret-Base64", "TimeOtp-Length", "TimeOtp-Period", "TimeOtp-Algorithm"];
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", POOL = 64 * 1024 * 1024;
function base32(bytes: Buffer): string {
  let out = "", value = 0, bits = 0;
  for (const byte of bytes) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; } value &= (1 << bits) - 1; }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}
/** Whether a stored one-time code asks only for what Vault runs: a bare secret, or an address with SHA-1, 6 digits and 30 seconds. */
function plain(stored: string): boolean {
  if (!/^otpauth:/i.test(stored)) return /^[A-Za-z2-7 =-]+$/.test(stored);
  try { const url = new URL(stored), query = url.searchParams, algorithm = query.get("algorithm"), digits = query.get("digits"), period = query.get("period"); return url.hostname.toLowerCase() === "totp" && (algorithm === null || algorithm.toUpperCase() === "SHA1") && (digits === null || digits === "6") && (period === null || period === "30"); } catch { return false; }
}
/** The base32 secret of KeePass's own time-based settings, whichever way it was written; undefined when there is none or it cannot be read. */
function secretOf(text: (key: string) => string): string | undefined {
  if (text("TimeOtp-Secret-Base32")) return text("TimeOtp-Secret-Base32");
  const hex = text("TimeOtp-Secret-Hex"), b64 = text("TimeOtp-Secret-Base64"), raw = text("TimeOtp-Secret");
  if (hex) return /^(?:[0-9a-fA-F]{2})+$/.test(hex) ? base32(Buffer.from(hex, "hex")) : undefined;
  if (b64) return base32(Buffer.from(b64, "base64"));
  return raw ? base32(Buffer.from(raw, "utf8")) : undefined;
}
/** KeePass 2 XML (File > Export > KeePass XML). Strict about its shape so a malformed file cannot shift a password into another field; history and the recycle bin are not current logins. */
export function keepassXml(input: string): Parsed {
  const root = xml(input, ["Binary"]), out = parsed();
  const single = (node: XmlNode, name: string, required = true) => {
    const children = node.children.filter(child => child.name === name);
    if (children.length > 1 || required && !children.length) throw invalid(); return children[0];
  };
  const leaf = (node: XmlNode | undefined) => { if (!node) return ""; if (node.children.length) throw invalid(); return node.text; };
  const bin = root.children.find(child => child.name === "Meta")?.children.find(child => child.name === "RecycleBinUUID")?.text ?? "";
  const pool = new Map(root.children.find(child => child.name === "Meta")?.children.find(child => child.name === "Binaries")?.children.filter(child => child.name === "Binary").map(child => [child.attributes.ID, child] as const) ?? []);
  const decoded = new Map<string, Buffer | "large" | "limits" | undefined>(); let room = POOL;
  /** The bytes of an attachment of the file, read once: undefined when the file does not have it, "large" over the attachment limit, "limits" when the file's attachments together are too much to hold. */
  function binary(ref: string | undefined): Buffer | "large" | "limits" | undefined {
    if (ref === undefined || !pool.has(ref)) return undefined;
    if (decoded.has(ref)) return decoded.get(ref);
    const node = pool.get(ref)!; let bytes: Buffer | "large" | "limits" | undefined;
    try { const raw = Buffer.from(node.text.trim(), "base64"); bytes = node.attributes.Compressed === "True" ? gunzipSync(raw, { maxOutputLength: MAX_FILE_BYTES + 1 }) : raw; } catch (error) { bytes = (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "large" : undefined; }
    if (Buffer.isBuffer(bytes)) { if (bytes.length > MAX_FILE_BYTES) bytes = "large"; else if (bytes.length > room) bytes = "limits"; else room -= bytes.length; }
    decoded.set(ref, bytes); return bytes;
  }
  function group(node: XmlNode, path: string[], binned: boolean) {
    if (blank(node.text)) throw invalid();
    const id = node.children.find(child => child.name === "UUID")?.text ?? "", trash = binned || Boolean(bin) && !/^A+=*$/.test(bin) && id === bin;
    for (const child of node.children) {
      if (child.name === "Group") group(child, [...path, leaf(child.children.find(c => c.name === "Name"))], trash);
      if (child.name !== "Entry") continue;
      if (blank(child.text)) throw invalid();
      const values = new Map<string, { text: string; hidden: boolean }>();
      for (const field of child.children.filter(node => node.name === "String")) {
        if (blank(field.text) || field.children.length !== 2) throw invalid();
        const key = leaf(single(field, "Key")), value = single(field, "Value")!;
        if (!key || values.has(key) || value.attributes.Protected !== undefined && value.attributes.Protected !== "False") throw invalid();
        values.set(key, { text: leaf(value), hidden: value.attributes.ProtectInMemory === "True" });
      }
      for (const key of ["UserName", "Password", "URL"]) if (!values.has(key)) throw invalid();
      const text = (key: string) => values.get(key)?.text ?? "", title = text("Title");
      if (trash) { out.unmapped.push({ name: title, reason: "state" }); continue; }
      const entry = draft("login", title); entry.note = text("Notes"); sites(entry, [text("URL")]); set(entry, "username", text("UserName")); set(entry, "password", text("Password"));
      // A one-time code Vault can run goes in the entry's code; any other setting stays as the file's own fields, so the secret is not turned into a code that would differ.
      let keep = false;
      if (text("otp")) { if (plain(text("otp"))) entry.totp = text("otp"); else keep = true; }
      else { const secret = secretOf(text), algorithm = text("TimeOtp-Algorithm"), length = text("TimeOtp-Length"), period = text("TimeOtp-Period"); if (secret && (!algorithm || algorithm === "HMAC-SHA-1") && (!length || length === "6") && (!period || period === "30")) entry.totp = secret; else if (OTP.slice(1).some(key => text(key))) keep = true; }
      if (keep) out.unmapped.push({ name: title, reason: "otp" });
      for (const [key, value] of values) if (!STANDARD.has(key) && (keep || !OTP.includes(key))) put(entry, key, key, value.text, value.hidden || OTP.slice(0, 5).includes(key));
      if (path.length) put(entry, "folder", "Folder", path.join("/"));
      put(entry, "tags", "Tags", leaf(child.children.find(c => c.name === "Tags")).split(/[;,]/).map(tag => tag.trim()).filter(Boolean).join(", "));
      if (child.children.some(c => c.name === "History" && c.children.length)) out.unmapped.push({ name: title, reason: "history" });
      const attached: Attached[] = [];
      for (const file of child.children.filter(c => c.name === "Binary")) {
        const name = leaf(file.children.find(c => c.name === "Key")) || "file", bytes = binary(file.children.find(c => c.name === "Value")?.attributes.Ref), label = `${title}: ${name}`.slice(0, 200);
        if (Buffer.isBuffer(bytes)) attached.push({ name, type: typeOf(name), size: bytes.length, zip: "", bytes }); else out.unmapped.push({ name: label, reason: bytes === "large" ? "attachment_large" : bytes === "limits" ? "limits" : "attachment_missing" });
      }
      accept(out, entry, attached, title);
    }
  }
  if (root.name !== "KeePassFile" || blank(root.text)) throw invalid();
  const container = single(root, "Root")!;
  if (blank(container.text)) throw invalid();
  group(single(container, "Group")!, [], false);
  return out;
}
