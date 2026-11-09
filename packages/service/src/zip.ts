import { crc32, inflateRaw } from "node:zlib";
import { promisify } from "node:util";
import type { FileHandle } from "node:fs/promises";
import { ServiceError } from "./errors.ts";
const inflate = promisify(inflateRaw);
export type ZipEntry = { name: string; size: number; packed: number; method: 0 | 8; crc: number; offset: number };
export type Zip = { entries: ZipEntry[]; read(entry: ZipEntry, max?: number): Promise<Buffer> };
/** Caps that hold a hostile archive to a size Vault can read: file and entry counts, one entry's size, and what the whole archive would unpack to. */
export const ZIP_LIMITS = { file: 320 * 1024 * 1024, entries: 20000, directory: 8 * 1024 * 1024, name: 512, unpacked: 640 * 1024 * 1024 };
const invalid = () => new ServiceError("invalid");
/** A name that stays inside the archive: relative, forward slashes, no `..`, no drive, no control characters. */
export function safeName(name: string): boolean {
  if (!name || name.length > ZIP_LIMITS.name || /[\u0000-\u001f\u007f\\]/.test(name) || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return !name.split("/").some((part, index, all) => part === ".." || part === "." || part === "" && index < all.length - 1);
}
async function exact(file: FileHandle, length: number, position: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length); let count = 0;
  while (count < length) { const part = await file.read(bytes, count, length - count, position + count); if (!part.bytesRead) throw invalid(); count += part.bytesRead; }
  return bytes;
}
/**
 * Reads an archive's directory and nothing else; an entry is unpacked only when asked for, and never beyond the size its directory entry declares.
 * Only stored and deflated entries without encryption or Zip64 are accepted: anything else is refused.
 */
export async function openZip(file: FileHandle, size: number): Promise<Zip> {
  try { return await open(file, size); } catch (error) { throw error instanceof ServiceError ? error : invalid(); }
}
async function open(file: FileHandle, size: number): Promise<Zip> {
  if (size > ZIP_LIMITS.file) throw new ServiceError("too_large", 413);
  if (size < 22) throw invalid();
  const tailSize = Math.min(size, 22 + 65535), tail = await exact(file, tailSize, size - tailSize);
  let end = -1; for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { end = i; break; }
  if (end < 0) throw invalid();
  const disk = tail.readUInt16LE(end + 4), start = tail.readUInt16LE(end + 6), here = tail.readUInt16LE(end + 8), total = tail.readUInt16LE(end + 10), length = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
  if (disk || start || here !== total || total === 0xffff || length === 0xffffffff || offset === 0xffffffff) throw invalid();
  if (total > ZIP_LIMITS.entries || length > ZIP_LIMITS.directory) throw new ServiceError("too_large", 413);
  if (offset + length > size - tailSize + end) throw invalid();
  const directory = await exact(file, length, offset), entries: ZipEntry[] = [], seen = new Set<string>(); let at = 0, unpacked = 0;
  for (let i = 0; i < total; i++) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) throw invalid();
    const flags = directory.readUInt16LE(at + 8), method = directory.readUInt16LE(at + 10), crc = directory.readUInt32LE(at + 16), packed = directory.readUInt32LE(at + 20), plain = directory.readUInt32LE(at + 24);
    const nameLength = directory.readUInt16LE(at + 28), extra = directory.readUInt16LE(at + 30), comment = directory.readUInt16LE(at + 32), local = directory.readUInt32LE(at + 42);
    if (at + 46 + nameLength + extra + comment > directory.length) throw invalid();
    const raw = directory.subarray(at + 46, at + 46 + nameLength); let name: string;
    try { name = new TextDecoder("utf-8", { fatal: true }).decode(raw); } catch { throw invalid(); }
    at += 46 + nameLength + extra + comment;
    if (name.endsWith("/")) { if (!safeName(name.slice(0, -1) || "x")) throw invalid(); continue; }
    if (!safeName(name) || seen.has(name.toLowerCase())) throw invalid(); seen.add(name.toLowerCase());
    if (flags & 1 || flags & 0x40 || method !== 0 && method !== 8 || packed === 0xffffffff || plain === 0xffffffff || local === 0xffffffff) throw invalid();
    if (method === 0 && packed !== plain) throw invalid();
    unpacked += plain; if (unpacked > ZIP_LIMITS.unpacked) throw new ServiceError("too_large", 413);
    if (local + 30 + packed > size) throw invalid();
    entries.push({ name, size: plain, packed, method, crc, offset: local });
  }
  async function unpack(entry: ZipEntry, max: number): Promise<Buffer> {
    if (entry.size > max) throw new ServiceError("too_large", 413);
    const header = await exact(file, 30, entry.offset);
    if (header.readUInt32LE(0) !== 0x04034b50) throw invalid();
    const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    if (start + entry.packed > size) throw invalid();
    const packed = await exact(file, entry.packed, start);
    let bytes: Buffer;
    if (entry.method === 0) bytes = packed;
    else { try { bytes = await inflate(packed, { maxOutputLength: Math.max(entry.size, 1) }) as Buffer; } catch { throw invalid(); } }
    if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw invalid();
    return bytes;
  }
  return { entries, read: async (entry, max = entry.size) => { try { return await unpack(entry, max); } catch (error) { throw error instanceof ServiceError ? error : invalid(); } } };
}
