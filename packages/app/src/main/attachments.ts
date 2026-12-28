import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { extname } from "node:path";
import { CHUNK_BYTES, MAX_FILE_BYTES, filename } from "vault-core";
import type { Client } from "vault-client";
export type ReadFile = { name: string; type: string; size: number; bytes: Buffer };
const TYPES: Record<string, string> = { pdf: "application/pdf", txt: "text/plain", zip: "application/zip", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", json: "application/json", keystore: "application/octet-stream", jks: "application/octet-stream", p12: "application/octet-stream", pfx: "application/octet-stream" };
/** A file the person chose, whole and in memory, with its name and type. The caller checks that what it was read for is still there, and wipes it otherwise. */
export async function readAttachment(path: string): Promise<ReadFile> {
  if (!(await lstat(path)).isFile()) throw { code: "invalid" };
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); let bytes: Buffer | undefined;
  try {
    const stat = await handle.stat(); if (!stat.isFile() || stat.size < 1 || stat.size > MAX_FILE_BYTES) throw { code: "too_large", empty: stat.isFile() && stat.size === 0 };
    bytes = Buffer.alloc(stat.size + 1); let size = 0;
    while (size < bytes.length) { const part = await handle.read(bytes, size, bytes.length - size, size); if (!part.bytesRead) break; size += part.bytesRead; }
    if (!size || size !== stat.size) throw { code: "too_large" };
    const name = filename(path), file = { name, type: TYPES[extname(name).slice(1).toLowerCase()] ?? "application/octet-stream", size, bytes: bytes.subarray(0, size) }; bytes = undefined; return file;
  } finally { bytes?.fill(0); await handle.close(); }
}
/** Sends the bytes in chunks. Every id goes to `uploaded` as it lands, so a failure later can take them all back. */
export async function uploadChunks(service: Client, bytes: Buffer, uploaded: string[], current: () => void): Promise<string[]> {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 64 * CHUNK_BYTES) {
    current();
    const data: string[] = [];
    for (let start = offset; start < Math.min(bytes.length, offset + 64 * CHUNK_BYTES); start += CHUNK_BYTES) data.push(bytes.subarray(start, Math.min(bytes.length, start + CHUNK_BYTES)).toString("base64"));
    const result = await service.chunks.put(data); uploaded.push(...result.ids); chunks.push(...result.ids);
  }
  return chunks;
}
/** Takes back the chunks of a save that failed. The service refuses those an entry holds, so a save that did land after all keeps its files. */
export async function removeChunks(service: Client, uploaded: string[]): Promise<void> {
  for (let i = 0; i < uploaded.length; i += 64) await service.chunks.remove(uploaded.slice(i, i + 64)).catch(() => undefined);
}
