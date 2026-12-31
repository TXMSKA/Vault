// The built package: the permissions, the policy of its pages, no address but the documented ones, no code from a string, and a ZIP that holds what it names.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import { BROWSER_IDS } from "../../cli/src/browser-ids.ts";
import { build, manifestVersion } from "../scripts/build.mjs";

let checks = 0;
const check = Object.fromEntries(["equal", "deepEqual", "ok", "match"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const scratch = mkdtempSync(join(tmpdir(), "extension-package-"));
const walk = folder => readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)]);
/** The names and bytes of a ZIP, read from its central directory. */
function unzip(data) {
  const end = data.length - 22, count = data.readUInt16LE(end + 10), found = new Map();
  for (let at = data.readUInt32LE(end + 16), i = 0; i < count; i++) {
    const method = data.readUInt16LE(at + 10), size = data.readUInt32LE(at + 20), length = data.readUInt16LE(at + 28), local = data.readUInt32LE(at + 42);
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28), body = data.subarray(start, start + size);
    found.set(data.subarray(at + 46, at + 46 + length).toString("utf8"), method ? inflateRawSync(body) : body);
    at += 46 + length + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return found;
}

try {
  check.equal(manifestVersion("1.0.0-beta.8"), "1.0.0.8"); check.equal(manifestVersion("1.2.0"), "1.2.0.1000");
  const made = build(join(scratch, "extension"), join(scratch, "compiled"));
  const names = walk(made.out).filter(file => file !== made.archive).map(file => relative(made.out, file).split(sep).join("/")).sort();
  const text = name => readFileSync(join(made.out, name), "utf8"), manifest = JSON.parse(text("manifest.json"));

  check.deepEqual([manifest.manifest_version, manifest.minimum_chrome_version, manifest.permissions, manifest.optional_permissions], [3, "120", ["nativeMessaging", "storage"], ["privacy"]]);
  for (const key of ["host_permissions", "optional_host_permissions", "externally_connectable", "update_url"]) check.equal(key in manifest, false);
  check.deepEqual(manifest.content_scripts, [{ matches: ["https://*/*", "http://*/*"], js: ["content.js"], all_frames: true, run_at: "document_idle" }]);
  check.deepEqual(manifest.web_accessible_resources, [{ resources: ["list.html", "notice.html"], matches: ["https://*/*", "http://*/*"], use_dynamic_url: true }]);
  check.equal(manifest.content_security_policy.extension_pages, "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:");
  // The id the public key gives is the one the host answers.
  const id = [...createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32)].map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join("");
  check.ok(BROWSER_IDS.includes(id));

  const named = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_ui.page, ...manifest.content_scripts[0].js,
    ...manifest.web_accessible_resources[0].resources, ...Object.values(manifest.icons), "_locales/en/messages.json", "_locales/es/messages.json"];
  for (const name of named) check.ok(names.includes(name), name);
  for (const locale of ["en", "es"]) for (const key of ["name", "description"]) check.ok(JSON.parse(text(`_locales/${locale}/messages.json`))[key].message.length <= 132);

  // The icons are credited in a comment.
  const documented = [/^http:\/\/www\.w3\.org\//, /^https:\/\/lucide\.dev/, /^https:\/\/github\.com\/TXMSKA\/Vault\/releases\/latest$/];
  for (const name of names.filter(name => /\.(js|html|css|json)$/.test(name))) {
    const code = text(name);
    for (const [address] of code.matchAll(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'`)<>]*/gi)) check.ok(documented.some(allowed => allowed.test(address)), `${name}: ${address}`);
    if (name.endsWith(".js")) for (const pattern of [/\beval\s*\(/, /\bnew Function\b/, /\bimport\s*\(/, /\binnerHTML\b/, /\bconsole\./]) check.equal(pattern.test(code), false, `${name}: ${pattern}`);
    if (name.endsWith(".html")) check.equal(/<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i.test(code), false, name);
  }
  check.equal(/__[A-Z_]+__/.test(text("content.js")), false);
  check.equal(/^\s*(import|export)\b/m.test(text("content.js")), false);
  // Every import of a module is a file of the package.
  for (const name of names.filter(name => name.endsWith(".js"))) for (const [, from] of text(name).matchAll(/^\s*import\b[^;"']*?["'](\.[^"']+)["']/gm)) check.ok(names.includes(new URL(from, `file:///${name}`).pathname.slice(1)), `${name}: ${from}`);

  check.match(text("ext.css"), /prefers-reduced-motion: reduce\) \{ \.sheet \.cd \{ animation-name: vault-fade/);
  const zipped = unzip(readFileSync(made.archive));
  check.deepEqual([...zipped.keys()].sort(), names);
  for (const [name, body] of zipped) check.ok(body.equals(readFileSync(join(made.out, name))), name);
  check.ok(statSync(made.archive).size < 2 * 1024 * 1024);
  console.log(`Extension package: ${checks} checks passed (${names.length} files).`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
