// A gzipped tar, written with Node's own zlib: the Linux counterpart of scripts/zip.mjs. It needs no archiver and the same files give the same bytes.
import { lstatSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { gzipSync } from "node:zlib";

// POSIX ustar headers with fixed time and owner 0, names sorted, folders before what they hold. A name that does not fit the 100 bytes of the
// header, or is not plain ASCII, goes in a PAX record, which GNU tar, bsdtar and BusyBox tar read.
const BLOCK = 512, TIME = 315532800; // 1980-01-01, the same for every entry
const plain = name => name.length <= 100 && /^[\x20-\x7e]*$/.test(name);
const pad = data => data.length % BLOCK ? Buffer.concat([data, Buffer.alloc(BLOCK - data.length % BLOCK)]) : data;
function header(name, size, mode, type) {
  const block = Buffer.alloc(BLOCK), octal = (value, at, length) => block.write(`${value.toString(8).padStart(length - 1, "0")}\0`, at, "ascii");
  block.write(name, 0, 100, "ascii");
  octal(mode, 100, 8); octal(0, 108, 8); octal(0, 116, 8); octal(size, 124, 12); octal(TIME, 136, 12);
  block.fill(" ", 148, 156); block.write(type, 156, "ascii"); block.write("ustar\x0000", 257, "ascii"); octal(0, 329, 8); octal(0, 337, 8);
  block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
}
// A PAX record is "<length> path=<name>\n", where the length counts its own digits.
function record(name) {
  const rest = Buffer.byteLength(` path=${name}\n`);
  let length = rest + String(rest).length;
  length = rest + String(length).length;
  return Buffer.from(`${length} path=${name}\n`);
}
function entry(name, data, mode, type) {
  if (plain(name)) return [header(name, data.length, mode, type), pad(data)];
  const short = name.replace(/[^\x20-\x7e]/g, "_").slice(-99), extra = record(name);
  return [header(`PaxHeader/${short}`.slice(0, 100), extra.length, 0o644, "x"), pad(extra), header(short, data.length, mode, type), pad(data)];
}
/** `list` is the files to pack and `base` the folder their names are relative to. The names in `executable` and every folder get 0755, other files 0644. */
export function tar(list, base, executable = ["node"]) {
  const files = new Map(list.map(file => [relative(base, file).split(sep).join("/"), file])), folders = new Set();
  for (const name of files.keys()) { const parts = name.split("/"); for (let i = 1; i < parts.length; i++) folders.add(`${parts.slice(0, i).join("/")}/`); }
  const parts = [];
  for (const name of [...folders, ...files.keys()].sort()) {
    if (folders.has(name)) { parts.push(...entry(name, Buffer.alloc(0), 0o755, "5")); continue; }
    if (!lstatSync(files.get(name)).isFile()) throw new Error(`${name} is not a plain file.`);
    parts.push(...entry(name, readFileSync(files.get(name)), executable.includes(name) ? 0o755 : 0o644, "0"));
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(BLOCK * 2)]), { level: 9 });
}
