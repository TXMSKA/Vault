// Makes the website of phone approval: build/site from nothing (remote/web at its root, the relay in api/) and
// build/release-site/vault-site-<version>.zip with that folder's contents at the zip's root.
// Usage: node scripts/package-site.mjs
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { zip } from "./zip.mjs";

const root = fileURLToPath(new URL("../", import.meta.url)), web = join(root, "remote", "web"), relay = join(root, "remote", "relay");
const site = join(root, "build", "site"), release = join(root, "build", "release-site");
const fail = message => { console.error(message); process.exit(1); };
const files = folder => readdirSync(folder, { withFileTypes: true }).flatMap(item => item.isDirectory() ? files(join(folder, item.name)) : [join(folder, item.name)]).sort();
const left = name => /\.md$|\.test\.[cm]?js$|(^|\/)(test|tests)\/|(^|\/)mock\.[cm]?js$/i.test(name);

for (const folder of [site, release]) rmSync(folder, { recursive: true, force: true });
const place = (from, name) => { const to = join(site, name); mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); };
for (const file of files(web)) { const name = relative(web, file).split(sep).join("/"); if (!left(name)) place(file, name); }
for (const name of ["relay.php", ".htaccess"]) place(join(relay, name), join("api", name));

// Names are compared as written: the server tells upper case from lower case, and Windows does not.
const names = new Set(files(site).map(file => relative(site, file).split(sep).join("/"))), problems = [], has = path => names.has(path);
const shell = /const SHELL = \[([\s\S]*?)\];/.exec(readFileSync(join(site, "sw.js"), "utf8"));
if (!shell) fail("sw.js has no SHELL list.");
const known = new Set([".htaccess", "sw.js", "api/.htaccess", "api/relay.php"]);
for (const [, entry] of shell[1].matchAll(/'([^']*)'/g)) { const path = entry.split("?")[0].slice(1) || "index.html"; known.add(path); if (!has(path)) problems.push(`sw.js lists ${entry}, which is not there`); }
for (const name of names) if (!known.has(name)) problems.push(`${name} is in the site and sw.js does not list it`);
const IMPORTS = /(?:^|[;\n}])\s*(?:import\s*(?:[\w$*{}\s,]*?\bfrom\s*)?|export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*)["']([^"'\n]+)["']|\bimport\(\s*["']([^"'\n]+)["']\s*\)/g;
for (const file of files(site).filter(path => /\.[cm]?js$/.test(path))) {
  const name = relative(site, file).split(sep).join("/");
  for (const match of readFileSync(file, "utf8").matchAll(IMPORTS)) {
    const from = match[1] ?? match[2], url = new URL(from, `http://site/${name}`);
    if (!/^[./]/.test(from) || url.host !== "site" || !has(url.pathname.slice(1))) problems.push(`${name} imports ${from}, which is not there`);
  }
}
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
if (/^export const VERSION = '([^']+)';/m.exec(readFileSync(join(site, "version.js"), "utf8"))?.[1] !== version) problems.push(`version.js is not ${version}`);
if (problems.length) fail(problems.join("\n"));

const list = files(site), total = list.reduce((sum, file) => sum + statSync(file).size, 0), packed = zip(list, site), target = join(release, `vault-site-${version}.zip`);
mkdirSync(release, { recursive: true });
writeFileSync(target, packed);
console.log(`Site in ${site}: ${list.length} files, ${total} bytes.\n${target}: ${packed.length} bytes.`);
