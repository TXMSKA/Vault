import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { APPS_FIELD, CHUNK_BYTES, MAX_FILE_BYTES, MAX_ENTRIES, decrypt, decryptJson, encrypt, encryptJson, filename } from "vault-core";
import type { Entry, Kind, Sealed } from "vault-core";
import type { AppView, EntryRow, ImportChoice, ImportConflictDetail, ImportCount, ImportFormat, ImportLine, ImportMapping, ImportPreview, ImportResolution, ImportResult, ImportSide, ImportSource, ImportUnmapped } from "../../client/src/types.ts";
import { FILE_CAP } from "../../client/src/files.ts";
import { ServiceError, text } from "./errors.ts";
import { unshared } from "./import-model.ts";
import type { Attached, Parsed } from "./import-model.ts";
import { formats, parseText, parseZip } from "./imports.ts";
import type { Outcome } from "./imports.ts";
import { openZip, ZIP_LIMITS } from "./zip.ts";
import type { Zip } from "./zip.ts";
import type { Vault } from "./vault.ts";
import { validateEntry } from "./vault.ts";
const MAX_CHUNKS = 6400, SESSION_MS = 20 * 60 * 1000, SESSIONS = 4, SHOWN = 300;
/** `peer` is set for a conflict between two entries of the file itself: `existing` is then the earlier one, which is not in Vault yet. */
type Plan = { fresh: number[]; same: number; conflicts: { index: number; existing: EntryRow; peer?: number }[] };
type Session = { id: string; at: number; path: string; digest: string; parsed: Parsed; plan: Plan };
const norm = (value: string) => value.trim().toLowerCase();
const field = (entry: Entry, id: string) => entry.fields.find(item => item.id === id)?.value ?? "";
/** What makes two entries the same thing: a login by its website and username, any other kind by its name. Environments and API keys are never imported. */
function identity(entry: Entry): string | undefined {
  if (entry.kind === "login") return JSON.stringify(["login", norm(field(entry, "website")), norm(field(entry, "username"))]);
  return entry.kind === "env" || entry.kind === "apikey" ? undefined : JSON.stringify([entry.kind, norm(entry.title)]);
}
/** Everything an entry holds except its id and dates, for telling an entry already in Vault from one that differs; a favourite and a hidden field count too. */
function canon(entry: Entry, files: { name: string; size: number }[]): string {
  const sorted = <T>(list: T[]) => list.map(item => JSON.stringify(item)).sort();
  return JSON.stringify([entry.kind, entry.title, entry.note, entry.totp, entry.favorite, sorted(entry.fields.filter(item => item.id !== APPS_FIELD).map(item => [item.id, item.name, item.value, item.secret])), sorted(files.map(item => [item.name, item.size]))]);
}
const filesOf = (entry: Entry) => entry.files.map(file => ({ name: file.name, size: file.size }));
const blobsOf = (parsed: Parsed, entry: Entry) => (parsed.blobs.get(entry.id) ?? []).map(blob => ({ name: filename(blob.name), size: blob.size }));
/** An attachment by name and size, with a way to tell what it holds: the hash of its bytes, taken only when two attachments look alike. */
type Side = { name: string; size: number; hash(): Promise<string> };
/** How the bytes of an attachment are reached: one in the file being imported, and one already stored in Vault. */
type Reader = { incoming(blob: Attached): Promise<string>; stored(file: Entry["files"][number]): Promise<string> };
const incomingSides = (parsed: Parsed, entry: Entry, reader: Reader): Side[] => (parsed.blobs.get(entry.id) ?? []).map(blob => ({ name: filename(blob.name), size: blob.size, hash: () => reader.incoming(blob) }));
const storedSides = (entry: Entry, reader: Reader): Side[] => entry.files.map(file => ({ name: file.name, size: file.size, hash: () => reader.stored(file) }));
/** Two lists of attachments with the same names and sizes are the same only when each name and size also holds the same contents. */
async function sameBytes(a: Side[], b: Side[]): Promise<boolean> {
  if (a.length !== b.length) return false;
  const group = async (list: Side[]) => {
    const out = new Map<string, string[]>();
    for (const side of list) { const key = JSON.stringify([side.name, side.size]); out.set(key, [...out.get(key) ?? [], await side.hash()]); }
    return [...out].map(([key, hashes]) => [key, hashes.sort()] as const).sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0);
  };
  return isDeepStrictEqual(await group(a), await group(b));
}
/** Sorts the file's entries into new ones, ones already in Vault, and conflicts with an entry that has the same identity but differs. */
async function plan(rows: EntryRow[], parsed: Parsed, reader: Reader): Promise<Plan> {
  const index = new Map<string, EntryRow[]>(), seen = new Map<string, number[]>(), first = new Map<string, number>(), result: Plan = { fresh: [], same: 0, conflicts: [] };
  for (const row of rows) { const key = identity(row.entry); if (key) index.set(key, [...index.get(key) ?? [], row]); }
  for (let at = 0; at < parsed.entries.length; at++) {
    const entry = parsed.entries[at], key = identity(entry), mine = canon(entry, blobsOf(parsed, entry)), matches = key ? index.get(key) : undefined, files = incomingSides(parsed, entry, reader);
    let same = false;
    for (const row of matches ?? []) if (canon(row.entry, filesOf(row.entry)) === mine && await sameBytes(storedSides(row.entry, reader), files)) { same = true; break; }
    if (!same) for (const earlier of seen.get(mine) ?? []) if (await sameBytes(incomingSides(parsed, parsed.entries[earlier], reader), files)) { same = true; break; }
    if (same) { result.same++; continue; }
    seen.set(mine, [...seen.get(mine) ?? [], at]);
    if (matches) result.conflicts.push({ index: at, existing: matches[0] });
    else if (key && first.has(key)) { result.conflicts.push({ index: at, existing: { entry: parsed.entries[first.get(key)!], version: 0 }, peer: first.get(key) }); first.set(key, at); }
    else { result.fresh.push(at); if (key) first.set(key, at); }
  }
  return result;
}
const shown = (value: string) => value.length > SHOWN ? `${value.slice(0, SHOWN)}…` : value;
/** The two sides of a conflict, line for line. A secret value is left out unless asked for; whether it is empty and whether it differs is told either way. */
function sides(existing: Entry, incoming: Entry, files: { existing: string[]; incoming: string[] }, reveal: boolean): ImportConflictDetail {
  const lines = new Map<string, { name: string; secret: boolean; a: string; b: string }>();
  const add = (id: string, name: string, secret: boolean, a: string, b: string) => { const line = lines.get(id); if (line) { line.a ||= a; line.b ||= b; line.secret ||= secret; } else lines.set(id, { name, secret, a, b }); };
  for (const item of existing.fields.filter(item => item.id !== APPS_FIELD)) add(item.id, item.name, item.secret, item.value, "");
  for (const item of incoming.fields) { const line = lines.get(item.id); if (line) { line.b = item.value; line.secret ||= item.secret; if (!line.name) line.name = item.name; } else lines.set(item.id, { name: item.name, secret: item.secret, a: "", b: item.value }); }
  lines.set("note", { name: "", secret: true, a: existing.note, b: incoming.note }); lines.set("totp", { name: "", secret: true, a: existing.totp, b: incoming.totp });
  const side = (entry: Entry, pick: "a" | "b", names: string[]): ImportSide => ({
    title: entry.title, files: names,
    lines: [...lines].filter(([, line]) => line.a || line.b).map(([id, line]): ImportLine => ({ id, name: line.name, secret: line.secret, empty: line[pick] === "", differs: line.a !== line.b, value: line.secret && !reveal ? null : shown(line[pick]) })),
  });
  return { existing: side(existing, "a", files.existing), incoming: side(incoming, "b", files.incoming) };
}
/** Reads a file for import: only read, never copied or sent anywhere. It must be a regular file, not a link. */
async function readFile(path: string): Promise<{ digest: string; text?: string; zip?: Zip; handle?: FileHandle }> {
  if (!isAbsolute(path)) throw new ServiceError("invalid");
  let handle: FileHandle;
  try {
    if (!(await lstat(path)).isFile()) throw new ServiceError("invalid");
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) { throw new ServiceError((error as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : "invalid", (error as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 400); }
  try {
    const stat = await handle.stat(); if (!stat.isFile() || stat.size === 0) throw new ServiceError("invalid");
    if (stat.size > ZIP_LIMITS.file) throw new ServiceError("too_large", 413);
    const head = Buffer.alloc(Math.min(4, stat.size)); let read = 0;
    try {
      while (read < head.length) {
        const { bytesRead } = await handle.read(head, read, head.length - read, read);
        if (!bytesRead) throw new ServiceError("invalid");
        read += bytesRead;
      }
      const zipped = head.length === 4 && head.readUInt32LE(0) === 0x04034b50;
      if (!zipped && stat.size > FILE_CAP) throw new ServiceError("too_large", 413);
      const hash = createHash("sha256"), buffer = Buffer.alloc(zipped ? Math.min(stat.size, 1024 * 1024) : stat.size);
      try {
        let position = 0;
        while (position < stat.size) {
          const { bytesRead } = await handle.read(buffer, zipped ? 0 : position, Math.min(buffer.length, stat.size - position), position);
          if (!bytesRead) throw new ServiceError("invalid");
          const offset = zipped ? 0 : position;
          hash.update(buffer.subarray(offset, offset + bytesRead)); position += bytesRead;
        }
        const current = await handle.stat();
        if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs || current.ctimeMs !== stat.ctimeMs) throw new ServiceError("invalid");
        const digest = hash.digest("hex");
        if (zipped) return { digest, zip: await openZip(handle, stat.size), handle };
        try { const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); await handle.close(); return { digest, text }; }
        catch { throw new ServiceError("invalid"); }
      } finally { buffer.fill(0); }
    } finally { head.fill(0); }
  } catch (error) { await handle.close().catch(() => undefined); throw error; }
}
/**
 * The import of a file in two steps the person can see: a preview that reads the file, sorts what it holds against what Vault has and lists every conflict, then a commit
 * that writes what the person chose. What the preview read stays in memory, for a few minutes and only while Vault is open, and goes when the import ends.
 */
export class ImportFlow {
  vault: Vault; sessions = new Map<string, Session>();
  /** What Vault holds at most, in entries and in attachment chunks; the store enforces the same numbers, and a test lowers these to reach them quickly. */
  limits = { entries: MAX_ENTRIES, chunks: MAX_CHUNKS };
  constructor(vault: Vault) { this.vault = vault; }
  /** Hashes of attachments, each taken at most once per import session; the bytes themselves are wiped as soon as they are hashed. */
  private reader(zip: Zip | undefined, key: CryptoKey, chunk: (id: string) => Promise<Sealed>, ticket: number): Reader {
    const seen = new WeakMap<Attached, string>(), stored = new Map<string, string>();
    return {
      incoming: async blob => {
        const known = seen.get(blob); if (known) return known;
        let bytes: Buffer;
        if (blob.bytes) bytes = Buffer.from(blob.bytes);
        else { if (!zip) throw new ServiceError("invalid"); const source = zip.entries.find(item => item.name === blob.zip); if (!source) throw new ServiceError("invalid"); bytes = await zip.read(source, MAX_FILE_BYTES); }
        try { if (bytes.length !== blob.size) throw new ServiceError("invalid"); const hash = createHash("sha256").update(bytes).digest("hex"); seen.set(blob, hash); return hash; } finally { bytes.fill(0); }
      },
      stored: async file => {
        const known = stored.get(file.id); if (known) return known;
        const hash = createHash("sha256");
        for (const id of file.chunks) { this.vault.check(ticket); const bytes = await decrypt(key, await chunk(id), `chunk:${id}`); try { hash.update(bytes); } finally { bytes.fill(0); } }
        const done = hash.digest("hex"); stored.set(file.id, done); return done;
      },
    };
  }
  private drop(id: string) { const session = this.sessions.get(id); if (session) for (const list of session.parsed.blobs.values()) for (const blob of list) blob.bytes?.fill(0); this.sessions.delete(id); }
  forget() { for (const id of this.sessions.keys()) this.drop(id); }
  private sweep() { const now = this.vault.now(); for (const [id, session] of this.sessions) if (now - session.at > SESSION_MS) this.drop(id); }
  private session(id: unknown) {
    this.sweep(); this.vault.key(); const session = this.sessions.get(text(id, 64));
    if (!session) throw new ServiceError("not_found", 404);
    session.at = this.vault.now(); return session;
  }
  async preview(app: AppView, path: string, source: ImportSource, mapping: ImportMapping | null): Promise<ImportPreview> {
    if (!(source === "auto" || formats.includes(source as ImportFormat))) throw new ServiceError("invalid");
    this.sweep(); const { key, ticket } = this.vault.key(), file = await readFile(path);
    // The archive stays open until the file's attachments have been compared with the ones Vault holds.
    let outcome: Outcome, rows: EntryRow[] = [], sorted: Plan | undefined;
    try {
      outcome = file.zip ? await parseZip(source, file.zip) : parseText(source, file.text!, mapping);
      this.vault.check(ticket);
      if (!("need" in outcome)) { rows = await this.vault.rows(); sorted = await plan(rows, outcome.parsed, this.reader(file.zip, key, id => this.vault.store.getChunk(id), ticket)); }
    } finally { await file.handle?.close().catch(() => undefined); }
    this.vault.check(ticket);
    const name = basename(path);
    if ("need" in outcome) return { session: "", source: outcome.source, detected: outcome.detected, file: name, columns: outcome.need.columns, mapping: outcome.need.mapping, kinds: {}, fresh: 0, same: 0, files: 0, conflicts: [], unmapped: [], unmappedTotal: 0 };
    if (!sorted) throw new ServiceError("invalid");
    const parsed = outcome.parsed;
    for (const entry of parsed.entries) this.vault.allowed(app, entry.kind);
    if (rows.length + sorted.fresh.length > this.limits.entries) throw new ServiceError("vault_full", 413, { entries: String(parsed.entries.length), held: String(rows.length), limit: String(this.limits.entries) });
    this.vault.check(ticket);
    const session: Session = { id: crypto.randomUUID(), at: this.vault.now(), path, digest: file.digest, parsed, plan: sorted };
    this.sessions.set(session.id, session); while (this.sessions.size > SESSIONS) this.drop(this.sessions.keys().next().value!);
    const kinds: Partial<Record<Kind, number>> = {}; let files = 0;
    for (const at of sorted.fresh) { const entry = parsed.entries[at]; kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1; files += parsed.blobs.get(entry.id)?.length ?? 0; }
    return {
      session: session.id, source: outcome.source, detected: outcome.detected, file: name, columns: null, mapping: null, kinds, fresh: sorted.fresh.length, same: sorted.same, files,
      conflicts: sorted.conflicts.map(({ index, peer }) => ({ index, kind: parsed.entries[index].kind, title: parsed.entries[index].title, ...peer === undefined ? {} : { inFile: true } })),
      unmapped: parsed.unmapped, unmappedTotal: parsed.unmapped.length,
    };
  }
  detail(sessionId: unknown, index: unknown, reveal: unknown): ImportConflictDetail {
    const session = this.session(sessionId), conflict = session.plan.conflicts.find(item => item.index === index); if (!conflict || typeof reveal !== "boolean") throw new ServiceError("not_found", 404);
    const incoming = session.parsed.entries[conflict.index], names = (session.parsed.blobs.get(incoming.id) ?? []).map(blob => blob.name);
    return sides(conflict.existing.entry, incoming, { existing: conflict.peer === undefined ? conflict.existing.entry.files.map(file => file.name) : (session.parsed.blobs.get(conflict.existing.entry.id) ?? []).map(blob => blob.name), incoming: names }, reveal);
  }
  /**
   * The older route, which carries a text file in the request: new entries are written, and any entry that has a match in Vault is kept as it is and counted as a duplicate.
   * An app that holds only some kinds (a browser extension holds logins) gets those; the rest are counted as skipped.
   */
  async text(app: AppView, all: Parsed): Promise<ImportCount> {
    const { key, ticket } = this.vault.key(), rows = await this.vault.rows(), parsed: Parsed = { ...all, entries: all.entries.filter(entry => app.kinds.includes(entry.kind) && entry.kind !== "apikey") }, refused = all.entries.length - parsed.entries.length;
    if (all.entries.length && !parsed.entries.length) this.vault.allowed(app, all.entries[0].kind);
    const sorted = await plan(rows, parsed, this.reader(undefined, key, id => this.vault.store.getChunk(id), ticket));
    for (const entry of parsed.entries) validateEntry(entry);
    if (rows.length + sorted.fresh.length > this.limits.entries) throw new ServiceError("limited", 429);
    const now = new Date(this.vault.now()).toISOString();
    await this.vault.store.staged(async store => { for (const at of sorted.fresh) { const entry = { ...unshared(structuredClone(parsed.entries[at])), updatedAt: now }; this.vault.check(ticket); await store.save(entry.id, await encryptJson(key, entry, `entry:${entry.id}`), 0, []); } });
    this.vault.check(ticket); return { imported: sorted.fresh.length, duplicates: sorted.same + sorted.conflicts.length, skipped: parsed.unmapped.length + refused };
  }
  cancel(sessionId: unknown) { this.drop(text(sessionId, 64)); return { ok: true as const }; }
  /** Writes the import under one lock: attachments first, then the entries, and the attachments are taken back if anything fails on the way. */
  async commit(app: AppView, sessionId: unknown, resolution: ImportResolution): Promise<ImportResult> {
    const session = this.session(sessionId), { key, ticket } = this.vault.key(), parsed = session.parsed;
    const choice = (value: unknown): ImportChoice => { if (value !== "both" && value !== "keep" && value !== "replace") throw new ServiceError("invalid"); return value; };
    const rest = choice(resolution.rest), items = new Map(Object.entries(resolution.items).map(([at, value]) => [Number(at), choice(value)]));
    if (Object.keys(resolution.items).length > 10000) throw new ServiceError("invalid");
    // The file must be the one the preview read.
    const file = await readFile(session.path); let zip = file.zip;
    try {
      if (file.digest !== session.digest) throw new ServiceError("conflict", 409);
      const result: ImportResult = { imported: 0, duplicates: 0, skipped: parsed.unmapped.length, replaced: 0, kept: 0, files: 0, unmapped: [] };
      // The store wraps what a locked operation throws; the service errors inside it are handed back as they were.
      try { await this.vault.store.staged(async store => {
        const rows: EntryRow[] = []; for (const row of await store.entries()) rows.push({ entry: await decryptJson(key, row.sealed, `entry:${row.id}`) as Entry, version: row.version });
        this.vault.check(ticket);
        if (this.sessions.get(session.id) !== session) throw new ServiceError("not_found", 404);
        const sorted = await plan(rows, parsed, this.reader(zip, key, id => store.getChunk(id), ticket));
        // A changed match needs another preview before applying choices to it.
        if (!isDeepStrictEqual(sorted, session.plan)) throw new ServiceError("conflict", 409);
        result.duplicates = sorted.same;
        const adds = [...sorted.fresh], swaps: { existing: EntryRow; at: number }[] = [], taken = new Set<string>(), standing = new Map<number, number>();
        for (const conflict of sorted.conflicts) {
          const how = items.get(conflict.index) ?? rest, peer = conflict.peer === undefined ? undefined : standing.get(conflict.peer) ?? conflict.peer;
          if (how === "keep") { result.kept++; if (peer !== undefined) standing.set(conflict.index, peer); continue; }
          if (peer !== undefined) { if (how === "replace") { const at = adds.indexOf(peer); if (at >= 0) adds.splice(at, 1); } adds.push(conflict.index); continue; }
          if (how === "replace" && !taken.has(conflict.existing.entry.id)) { taken.add(conflict.existing.entry.id); swaps.push({ existing: conflict.existing, at: conflict.index }); } else adds.push(conflict.index);
        }
        if (rows.length + adds.length > this.limits.entries) throw new ServiceError("vault_full", 413, { entries: String(parsed.entries.length), held: String(rows.length), limit: String(this.limits.entries) });
        for (const at of [...adds, ...swaps.map(swap => swap.at)]) this.vault.allowed(app, parsed.entries[at].kind);
        let chunks = rows.reduce((sum, row) => sum + row.entry.files.reduce((count, item) => count + item.chunks.length, 0), 0); const put: string[] = [];
        const attach = async (entry: Entry): Promise<Entry["files"]> => {
          const out: Entry["files"] = [];
          for (const blob of parsed.blobs.get(entry.id) ?? []) {
            const need = Math.ceil(blob.size / CHUNK_BYTES);
            if (chunks + need > this.limits.chunks) { result.unmapped.push({ name: `${entry.title}: ${blob.name}`.slice(0, 200), reason: "attachment_room" }); continue; }
            let bytes: Buffer;
            if (blob.bytes) bytes = Buffer.from(blob.bytes);
            else { if (!zip) throw new ServiceError("invalid"); const source = zip.entries.find(item => item.name === blob.zip); if (!source) throw new ServiceError("invalid"); bytes = await zip.read(source, MAX_FILE_BYTES); }
            if (bytes.length !== blob.size) throw new ServiceError("invalid");
            const ids: string[] = [];
            try {
              for (let start = 0; start < bytes.length; start += CHUNK_BYTES) {
                this.vault.check(ticket); const id = crypto.randomUUID(), slice = bytes.subarray(start, start + CHUNK_BYTES);
                await store.putChunk(id, await encrypt(key, new Uint8Array(slice), `chunk:${id}`)); put.push(id); ids.push(id);
              }
            } finally { bytes.fill(0); }
            chunks += ids.length; out.push({ id: crypto.randomUUID(), name: filename(blob.name), type: blob.type, size: blob.size, chunks: ids }); result.files++;
          }
          return out;
        };
        const now = new Date(this.vault.now()).toISOString(), writes: { entry: Entry; version: number }[] = [];
        try {
          for (const at of adds) { const entry = unshared(structuredClone(parsed.entries[at])); entry.files = await attach(entry); entry.updatedAt = now; writes.push({ entry, version: 0 }); }
          for (const { existing, at } of swaps) {
            const entry = unshared(structuredClone(parsed.entries[at])), added = await attach(entry), sharing = existing.entry.kind === "login" && entry.kind === "login" ? existing.entry.fields.filter(item => item.id === APPS_FIELD) : [];
            if (existing.entry.files.length + added.length > 50) { result.unmapped.push(...added.map((item): ImportUnmapped => ({ name: `${entry.title}: ${item.name}`.slice(0, 200), reason: "limits" }))); added.length = 0; }
            writes.push({ entry: { ...entry, fields: [...entry.fields, ...sharing], id: existing.entry.id, recovery: existing.entry.recovery, ...existing.entry.icon ? { icon: existing.entry.icon } : {}, files: [...existing.entry.files, ...added], updatedAt: now }, version: existing.version });
          }
          for (const write of writes) validateEntry(write.entry);
          for (const write of writes) {
            this.vault.check(ticket);
            await store.save(write.entry.id, await encryptJson(key, write.entry, `entry:${write.entry.id}`), write.version, write.entry.files.flatMap(item => item.chunks));
            if (write.version) result.replaced++; else result.imported++;
          }
        } catch (error) {
          const saved = new Set(writes.slice(0, result.replaced + result.imported).flatMap(write => write.entry.files.flatMap(item => item.chunks)));
          for (const id of put) if (!saved.has(id)) await store.removeChunk(id).catch(() => undefined);
          throw error;
        }
      }); } catch (error) { const cause = (error as { cause?: unknown }).cause; throw cause instanceof ServiceError ? cause : error; }
      this.vault.check(ticket); this.drop(session.id); return result;
    } finally { await file.handle?.close().catch(() => undefined); zip = undefined; }
  }
}
