// The repository is public: no tracked or untracked file may hold a person's home folder or an address of a private network.
// Test fixtures keep the made-up names and addresses listed here. A failure names the file and the line, never what was found.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const PEOPLE = new Set(["a", "alex", "Ana", "dev", "Jos", "Synthetic"]);
const ADDRESSES = new Set(["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.9.9.9", "192.168.1.2", "192.168.1.4", "192.168.1.10"]);
const HOME = /(?:\\+|\/)(?:Users(?:\\+|\/)|home\/)([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/giu;
const PRIVATE = /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d]|\.\d)/g;
const found = line => [...line.matchAll(HOME)].some(match => !PEOPLE.has(match[1].replace(/\.+$/, ""))) || [...line.matchAll(PRIVATE)].some(match => !ADDRESSES.has(match[0]));

// The check is checked first. The samples are built from fragments, so this file passes itself.
const sample = [["C:", "Users", "someone"].join("\\"), ["", "home", "someone", "x"].join("/"), ["192", "168", "77", "7"].join("."), ["172", "20", "0", "7"].join(".")];
for (const value of sample) assert.equal(found(`at ${value}.`), true, "a home folder or a private address was not seen");
for (const value of ["C:\\Users\\alex\\code", "/home/alex", "192.0.2.10", "10.0.0.1", "Windows 10.0.26300"]) assert.equal(found(value), false, "a fixture was refused");

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 }).split("\0").filter(Boolean);
const problems = [];
let read = 0;
for (const file of files) {
  const path = join(root, file);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
  const data = readFileSync(path);
  if (/\.(png|jpe?g|webp|ico|woff2?)$/i.test(file)) continue;
  read++;
  data.toString("utf8").split("\n").forEach((line, index) => { if (found(line)) problems.push(`${file}:${index + 1}`); });
}
if (!read) problems.push("no file was read");
if (problems.length) { console.error(`Private data check failed: a home folder or a private address in\n${problems.join("\n")}`); process.exitCode = 1; }
else console.log(`Private data: ${read} files checked, no home folder or private address.`);
