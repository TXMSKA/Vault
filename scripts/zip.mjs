// A plain ZIP, written with Node's own zlib: it needs no archiver and keeps forward slashes in its entry names.
import { readFileSync, statSync } from "node:fs";
import { relative, sep } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

// ZIP, version 2.0: names in UTF-8, each file deflated or stored when deflating does not help, no ZIP64 (what Vault packs is far below 4 GiB).
// `base` is the folder the entry names are relative to.
export function zip(list, base) {
  const parts = [], central = []; let offset = 0;
  for (const file of list) {
    const name = Buffer.from(relative(base, file).split(sep).join("/")), data = readFileSync(file), packed = deflateRawSync(data, { level: 9 }), deflated = packed.length < data.length, body = deflated ? packed : data;
    const when = statSync(file).mtime, time = when.getHours() << 11 | when.getMinutes() << 5 | when.getSeconds() >> 1, date = Math.max(0, when.getFullYear() - 1980) << 9 | (when.getMonth() + 1) << 5 | when.getDate();
    const shared = Buffer.alloc(26); // version needed, flags, method, time, date, crc, sizes, name length, extra length
    shared.writeUInt16LE(20, 0); shared.writeUInt16LE(0x0800, 2); shared.writeUInt16LE(deflated ? 8 : 0, 4); shared.writeUInt16LE(time, 6); shared.writeUInt16LE(date, 8);
    shared.writeUInt32LE(crc32(data), 10); shared.writeUInt32LE(body.length, 14); shared.writeUInt32LE(data.length, 18); shared.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), shared, name]);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); shared.copy(entry, 6, 0, 26);
    entry.writeUInt32LE(offset, 42); central.push(Buffer.concat([entry, name]));
    parts.push(local, body); offset += local.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  if (offset + directory.length > 0xfffffffe || list.length > 0xfffe) throw new Error("The layout is too large for a plain ZIP.");
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length, 8); end.writeUInt16LE(list.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
