import fs from "node:fs";
import { constants } from "node:fs";
import { link as hardlink, lstat, mkdir, open, opendir, realpath, rename, rm, unlink } from "node:fs/promises";
import { join, resolve, relative, isAbsolute, dirname } from "node:path";
import { hostname } from "node:os";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { decrypt, decryptJson, encryptJson, unlock, hashProof, sealed, shape, stateInput, chunkIds, id, syncDataset, syncOperation, syncApplied, syncNumber, syncPatterns, syncWinner, sealSync, openSync, VaultError, FileVaultStore, SYNC_PACKAGE_CAP, SYNC_BLOB_CAP, SYNC_FILE_LIMIT, SYNC_WRITER_LIMIT, SYNC_CALL_MS, SYNC_CHECKPOINT_OPS, SYNC_TOMBSTONE_MS, SYNC_COMPACT_MS, SYNC_LINEAGE } from "vault-core";
import type { SyncAddress, SyncKept, SyncOperation, SyncEntry, SyncCheckpoint, SyncBatch, SyncBlob, VaultState, StoredEntry, Sealed, Entry, VaultLogger } from "vault-core";
import type { SyncStatus, SyncConflict } from "../../client/src/types.ts";
import { privateDirectory } from "../../client/src/private.ts";
import { validateEntry } from "./vault.ts";
import type { Vault } from "./vault.ts";
import { ServiceError, object, text } from "./errors.ts";
import { QuantumAuth, QuantumTransport, quantumUrl } from "./quantum.ts";
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameAccount = (a: NonNullable<State["quantum"]>, b: NonNullable<State["quantum"]>) => a.api === b.api && a.site === b.site && (a.accountId ? a.accountId === b.accountId : a.account === b.account);
const unusable = (error: unknown) => missing(error) || error instanceof VaultError && ["invalid", "limited"].includes(error.code);
const writer = (a: { deviceId: string; generationId: string }) => `${a.deviceId}/${a.generationId}`;
const binding = (home: string) => createHash("sha256").update(hostname()).update("\0").update(process.platform === "win32" ? resolve(home).toLowerCase() : resolve(home)).update("\0").update(String(fs.statSync(home).birthtimeMs)).digest("hex");
export async function limited<T>(run: (live: () => void) => Promise<T>): Promise<T> {
  let expired = false, timer: ReturnType<typeof setTimeout> | undefined;
  const live = () => { if (expired) throw new ServiceError("sync_timeout", 503); };
  try { return await Promise.race([run(live), new Promise<never>((_done, fail) => { timer = setTimeout(() => { expired = true; fail(new ServiceError("sync_timeout", 503)); }, SYNC_CALL_MS); timer.unref(); })]); }
  finally { if (timer) clearTimeout(timer); }
}
export interface SyncTransport {
  list(name: string, allowMissingRoot?: boolean): Promise<string[]>;
  read(name: string, cap?: number): Promise<string>;
  write(name: string, bytes: string, dataset?: boolean): Promise<boolean>;
  remove(name: string, dataset?: boolean): Promise<void>;
  leave(): Promise<void>;
}
export class FolderTransport implements SyncTransport {
  root: string; own: string;
  constructor(root: string, own: string) { this.root = resolve(root); this.own = own; }
  private path(name: string) { const result = resolve(this.root, name), inside = relative(this.root, result); if (!inside || inside.startsWith("..") || isAbsolute(inside) || name.split(/[\\/]/).some(part => !part || part === "." || part === "..")) throw new VaultError("invalid"); return result; }
  private async safe(path: string, live: () => void) {
    let current = path;
    for (;;) { const stat = await lstat(current); live(); if (stat.isSymbolicLink() || current !== path && !stat.isDirectory()) throw new VaultError("invalid"); if (current === this.root) break; const parent = dirname(current); if (parent === current) throw new VaultError("invalid"); current = parent; }
    const actual = await realpath(this.root); if (process.platform === "win32" ? actual.toLowerCase() !== this.root.toLowerCase() : actual !== this.root) throw new VaultError("invalid"); live();
  }
  private async directory(path: string, live: () => void): Promise<void> {
    const parent = dirname(path); let stat;
    try { stat = await lstat(path); live(); } catch (error) { if (!missing(error) || parent === path) throw error; await this.directory(parent, live); live(); await mkdir(path, { mode: 0o700 }); live(); stat = await lstat(path); }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new VaultError("invalid"); const actual = await realpath(path); live(); if (process.platform === "win32" ? actual.toLowerCase() !== path.toLowerCase() : actual !== path) throw new VaultError("invalid");
  }
  async list(name: string, allowMissingRoot = false): Promise<string[]> {
    return limited(async live => {
      const path = name ? this.path(name) : this.root; let directory;
      try { await this.safe(path, live); directory = await opendir(path); live(); }
      catch (error) { if (missing(error)) { if (!allowMissingRoot) await this.safe(this.root, live); return []; } throw error; }
      const names: string[] = [];
      try { for (;;) { const item = await directory.read(); live(); if (!item) break; if (names.length >= SYNC_FILE_LIMIT) throw new VaultError("limited"); names.push(item.name); } return names.sort(); }
      finally { await directory.close(); }
    });
  }
  async read(name: string, cap = SYNC_PACKAGE_CAP): Promise<string> {
    return limited(async live => {
      const path = this.path(name); await this.safe(path, live); const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try { live(); const stat = await file.stat(); live(); if (!stat.isFile() || stat.size > cap) throw new VaultError("limited"); const bytes = Buffer.alloc(stat.size + 1); let count = 0;
        try { while (count < bytes.length) { const part = await file.read(bytes, count, bytes.length - count, count); live(); if (!part.bytesRead) break; count += part.bytesRead; } if (count !== stat.size) throw new VaultError("invalid"); return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count)); } finally { bytes.fill(0); }
      } finally { await file.close(); }
    });
  }
  async write(name: string, bytes: string, dataset = false): Promise<boolean> {
    if (Buffer.byteLength(bytes) > (name.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP) || !(dataset && name === "dataset.vsync") && !name.startsWith(`writers/${this.own}/`)) throw new VaultError("invalid");
    return limited(async live => {
      const path = this.path(name), parent = dirname(path); await this.directory(parent, live); await this.safe(parent, live);
      try { const previous = await this.read(name, name.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP); live(); if (previous !== bytes) throw new VaultError("conflict"); return false; } catch (error) { if (!missing(error)) throw error; }
      const temporary = join(parent, `.partial-${randomUUID()}`); let published = false;
      try { const file = await open(temporary, "wx", 0o600); try { live(); await file.writeFile(bytes); live(); await file.sync(); live(); } finally { await file.close(); } live(); await rename(temporary, path); published = true; live(); return true; }
      catch (error) { if (published) await unlink(path); throw error; } finally { await rm(temporary, { force: true }); }
    });
  }
  async remove(name: string, dataset = false) { if (!(dataset && name === "dataset.vsync") && !name.startsWith(`writers/${this.own}/`)) throw new VaultError("invalid"); return limited(async live => { const path = this.path(name); await this.safe(path, live); live(); await unlink(path); live(); }); }
  async leave() { return limited(async live => { const path = this.path(`writers/${this.own.split("/")[0]}`); try { await this.safe(path, live); live(); await rm(path, { recursive: true }); live(); } catch (error) { if (!missing(error)) throw error; } }); }
}
// lineage: the revisions the record descends from, nearest first; a checkpoint carries it so a recovering computer can tell an ancestor from a concurrent edit.
type RecordRow = { operation: SyncOperation; localVersion: number; lineage: string[] };
// lineage: the revisions a kept loser descends from, so a checkpoint can tell a recovering computer which kept heads are only ancestors of others.
type Kept = { operation: SyncOperation; lineage?: string[]; entry: Sealed | null; blobs: SyncBlob[] };
// dismissed: the latest revisions this computer restored or dismissed, so recovery never brings one back as a conflict.
type Index = { records: RecordRow[]; applied: Record<string, number>; kept: Kept[]; dismissed?: string[] };
const DISMISSED_LIMIT = 1024;
type State = { format: 2; origin: "folder" | "quantum"; quantum: { api: string; site: string; account: string; accountId?: string } | null; cursor?: number; folder: string; datasetId: string; deviceId: string; generationId: string; binding: string; sequence: number; operations: number; checkpoint: number; index: string; lastSynced: string | null; failure: { writer: string | null; cause: string } | null; computers: string[]; conflicts: number };
type Candidate = { source: { deviceId: string; generationId: string }; time: number; records: SyncOperation[]; lineage: Record<string, string[]>; kept: SyncKept[]; applied: Record<string, number> };
type Head = { op: SyncOperation; lineage: string[]; blobs: SyncBlob[] };
type AcceptanceFlow = { id: string; manager: string; accountId: string; account: string; api: string; site: string; revision: number; ids: string[]; nextPollAt: number; deadline: number; inflight: Promise<void> | null; controller: AbortController | null; ended: AbortController; waiters: number; failures: number; result: "open" | "done" | "cancelled" | "expired" | "signin" };
type Publication = { path: string; bytes: string };
type Snapshot = { index: Index; rows: StoredEntry[]; envelope: { state: VaultState; version: number }; chunks: SyncBlob[]; state: State; publications: Publication[]; before: { rows: StoredEntry[]; envelope: { state: VaultState | null; version: number } } };
const emptyIndex = (): Index => ({ records: [], applied: {}, kept: [] });
function state(value: unknown): State {
  const legacy = (value as { format?: unknown })?.format === 1, keys = "binding,checkpoint,computers,conflicts,datasetId,deviceId,failure,folder,format,generationId,index,lastSynced,operations,sequence";
  const source = object(value, legacy ? keys : `${keys},origin,quantum${Object.hasOwn(value as object, "cursor") ? ",cursor" : ""}`.split(",").sort().join()), v = (legacy ? { ...source, format: 2, origin: "folder", quantum: null } : source) as unknown as State;
  if (v.format !== 2 || !["folder", "quantum"].includes(v.origin) || !/^[0-9a-f]{64}$/.test(v.binding) || v.lastSynced !== null && !Number.isFinite(Date.parse(text(v.lastSynced, 64)))) throw new VaultError("invalid");
  if (v.origin === "folder") { if (!isAbsolute(text(v.folder, 4096)) || v.quantum !== null) throw new VaultError("invalid"); }
  else { if (v.folder !== "") throw new VaultError("invalid"); const q = object(v.quantum, v.quantum && Object.hasOwn(v.quantum, "accountId") ? "account,accountId,api,site" : "account,api,site"); quantumUrl(q.api); quantumUrl(q.site); if (!text(q.account, 320) || q.accountId !== undefined && !text(q.accountId, 255)) throw new VaultError("invalid"); }
  if (v.cursor !== undefined) syncNumber(v.cursor);
  [v.datasetId, v.deviceId, v.generationId, v.index].forEach(id); [v.sequence, v.operations, v.checkpoint].forEach(n => syncNumber(n));
  if (!Array.isArray(v.computers) || v.computers.length > SYNC_WRITER_LIMIT) throw new VaultError("invalid"); v.computers.forEach(id); syncNumber(v.conflicts);
  if (v.failure !== null) { object(v.failure, "cause,writer"); text(v.failure.cause, 80); if (v.failure.writer !== null) { const pair = v.failure.writer.split("/"); if (pair.length !== 2) throw new VaultError("invalid"); pair.forEach(id); } } return v;
}
const keptKeys = (value: unknown) => value && typeof value === "object" && Object.hasOwn(value, "lineage") ? "blobs,entry,lineage,operation" : "blobs,entry,operation";
function indexInput(value: unknown): Index {
  const v = object(value, value && typeof value === "object" && Object.hasOwn(value, "dismissed") ? "applied,dismissed,kept,records" : "applied,kept,records") as unknown as Index; syncApplied(v.applied); if (v.dismissed !== undefined && (!Array.isArray(v.dismissed) || v.dismissed.length > DISMISSED_LIMIT)) throw new VaultError("invalid"); v.dismissed?.forEach(id);
  if (!Array.isArray(v.records) || v.records.length > 10000 || !Array.isArray(v.kept) || v.kept.length > 10000) throw new VaultError("limited");
  for (const row of v.records) { object(row, row && typeof row === "object" && Object.hasOwn(row, "lineage") ? "lineage,localVersion,operation" : "localVersion,operation"); syncOperation(row.operation); syncNumber(row.localVersion); row.lineage ??= row.operation.base ? [row.operation.base] : []; if (!Array.isArray(row.lineage) || row.lineage.length > SYNC_LINEAGE) throw new VaultError("invalid"); row.lineage.forEach(id); }
  if (new Set(v.records.map(row => row.operation.id.toLowerCase())).size !== v.records.length) throw new VaultError("invalid");
  for (const kept of v.kept) { object(kept, keptKeys(kept)); syncOperation(kept.operation); if (kept.lineage !== undefined && (!Array.isArray(kept.lineage) || kept.lineage.length > SYNC_LINEAGE)) throw new VaultError("invalid"); kept.lineage?.forEach(id); if (kept.entry !== null) sealed(kept.entry, 220000); if (!Array.isArray(kept.blobs) || kept.blobs.length > 2560) throw new VaultError("invalid"); for (const blob of kept.blobs) { shape(blob, "id,sealed"); id(blob.id); sealed(blob.sealed, 32784); } } return v;
}
// The revisions an operation descends from, nearest first: its base, then whatever chain the held record and the kept losers know above it.
function ancestry(op: SyncOperation, old: RecordRow | undefined, parents?: Map<string, string>): string[] {
  if (!op.base) return [];
  const held = new Map<string, string>(), chain = old ? [old.operation.revision, ...old.lineage] : []; for (let at = 0; at + 1 < chain.length; at++) held.set(chain[at], chain[at + 1]);
  const result = [op.base]; for (let at = held.get(op.base) ?? parents?.get(op.base); at && result.length < SYNC_LINEAGE && !result.includes(at); at = held.get(at) ?? parents?.get(at)) result.push(at); return result;
}
function atomic(path: string, value: unknown) { const temporary = `${path}.${randomUUID()}.tmp`, fd = fs.openSync(temporary, "wx", 0o600); try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } try { fs.renameSync(temporary, path); } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } }
function localRead(path: string, cap = SYNC_PACKAGE_CAP) { const stat = fs.lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > cap) throw new VaultError("invalid"); return JSON.parse(fs.readFileSync(path, "utf8")); }
// Recovery runs before routes can see the store. A crash before the state pointer commits rolls the store back.
export function recoverSync(home: string) {
  const root = join(home, "sync"), journal = join(root, "commit.json"); if (!fs.existsSync(root)) return; privateDirectory(root); if (!fs.existsSync(journal)) { const intent = join(root, "quantum-switch.json"); if (!fs.existsSync(join(root, "state.json")) && fs.existsSync(intent)) { const previous = state(localRead(intent, 16384)); if (previous.origin !== "folder") throw new VaultError("invalid"); atomic(join(root, "state.json"), previous); } return; }
  const v = object(localRead(journal, 16384), "next,previous"), next = state(v.next), previous = v.previous === null ? null : state(v.previous), backup = join(root, "previous"), store = join(home, "store");
  for (const path of [backup, store]) if (fs.existsSync(path)) { const actual = fs.realpathSync.native(path); if (fs.lstatSync(path).isSymbolicLink() || (process.platform === "win32" ? actual.toLowerCase() !== path.toLowerCase() : actual !== path)) throw new VaultError("invalid"); }
  let committed = false; try { committed = state(localRead(join(root, "state.json"), 16384)).index === next.index; } catch {}
  if (!committed && fs.existsSync(backup)) { if (fs.existsSync(store)) fs.rmSync(store, { recursive: true }); fs.renameSync(backup, store); }
  if (!committed) { if (previous) atomic(join(root, "state.json"), previous); else fs.rmSync(join(root, "state.json"), { force: true }); }
  if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true }); fs.unlinkSync(journal);
}
export class Sync {
  readonly quantum: QuantumAuth;
  private home: string; private vault: Vault; private now: () => number; private disableHello: () => Promise<void>; private logger: VaultLogger;
  private config: State | null = null; private failure: State["failure"] = null; private joinFailures = { count: 0, until: 0 }; private root: string; private prepared = false;
  private storage: { at: number; value: SyncStatus["storage"] } | null = null; private access: Awaited<ReturnType<QuantumAuth["bootstrap"]>> | null = null; private switching: State | null = null;
  private language: () => string = () => "en"; private savedBlock: { accountId: string | null; api: string; site: string; revision: number; ids: string[] } | null = null; private flows = new Map<string, AcceptanceFlow>();
  onResume: () => void = () => {};
  constructor(home: string, vault: Vault, now: () => number, disableHello: () => Promise<void>, logger: VaultLogger, language?: () => string) { this.home = home; this.vault = vault; this.now = now; this.disableHello = disableHello; this.logger = logger; this.language = language ?? (() => "en"); this.root = join(home, "sync"); this.quantum = new QuantumAuth(home, this.language); }
  async load() { await this.quantum.load(); try { this.config = state(localRead(join(this.root, "state.json"), 16384)); } catch (error) { if (!missing(error)) throw new ServiceError("sync_state", 503); } try { const failure = object(localRead(join(this.root, "failure.json"), 4096), "cause,writer"); text(failure.cause, 80); if (failure.writer !== null) { const pair = text(failure.writer, 80).split("/"); if (pair.length !== 2) throw new VaultError("invalid"); pair.forEach(id); } this.failure = failure as State["failure"]; } catch (error) { if (!missing(error)) throw new ServiceError("sync_state", 503); } }
  private check(ticket: number) { return this.vault.memory.get(ticket); }
  private prepare() { if (this.prepared) return; for (const name of ["", "index", "outbox", "kept"]) privateDirectory(join(this.root, name)); this.prepared = true; }
  private async pending(key: CryptoKey) {
    const result: Snapshot[] = [];
    for (const name of fs.readdirSync(join(this.root, "outbox")).filter(name => syncPatterns.writer.test(name))) {
      const path = join(this.root, "outbox", name); let header: State;
      // The manifest and header are the completion markers for a local write. Never replay a partial write.
      try {
        header = state(localRead(join(path, "state.json"), 16384)); if (header.index !== name) throw new VaultError("invalid");
        const manifest = object(localRead(join(path, "snapshot", "parts.json"), 1024), "parts"); if (syncNumber(manifest.parts, false) > 4096) throw new VaultError("limited");
      } catch (error) {
        if (!missing(error) && !(error instanceof SyntaxError) && !(error instanceof VaultError && ["invalid", "limited"].includes(error.code))) throw error;
        fs.rmSync(path, { recursive: true, force: true }); continue;
      }
      if (this.config && header.origin !== this.config.origin) continue;
      if (this.config?.index === header.index) { fs.rmSync(path, { recursive: true, force: true }); continue; }
      try { result.push(await this.readSnapshot(join(path, "snapshot"), header, key)); }
      catch (error) { if (!missing(error)) throw error; fs.rmSync(path, { recursive: true, force: true }); }
    }
    if (result.length > 1) throw new VaultError("invalid"); return result;
  }
  private transport(c: State): SyncTransport { if (c.origin === "folder") return new FolderTransport(join(c.folder, "Vault Sync", c.datasetId), writer(c)); const q = this.quantum.identity(); if (q.api !== c.quantum!.api || q.site !== c.quantum!.site || (c.quantum!.accountId ? q.accountId !== c.quantum!.accountId : q.account !== c.quantum!.account) || q.deviceId !== c.deviceId) throw new ServiceError("sync_signin_required", 401); if (q.accountId && (c.quantum!.accountId !== q.accountId || c.quantum!.account !== q.account)) { c.quantum = { ...c.quantum!, accountId: q.accountId, account: q.account }; if (this.config?.index === c.index) { this.config.quantum = c.quantum; atomic(join(this.root, "state.json"), this.config); } } return new QuantumTransport(this.quantum, q.api, c.datasetId, writer(c)); }
  private address(c: State, type: SyncAddress["type"], sequence: number, packageId: string, source = c): SyncAddress { return { datasetId: c.datasetId, deviceId: source.deviceId, generationId: source.generationId, type, sequence, packageId }; }
  private async saveSnapshot(path: string, snapshot: Snapshot, key: CryptoKey, ticket: number) {
    privateDirectory(path); let part = 0;
    const write = async (section: string, items: unknown[]) => { const value = await encryptJson(key, { section, items }, `sync-local:${snapshot.state.datasetId}:${snapshot.state.index}:${part}`); this.check(ticket); atomic(join(path, `${part++}.json`), value); };
    await write("meta", [{ state: snapshot.state, envelope: snapshot.envelope, beforeEnvelope: snapshot.before.envelope, applied: snapshot.index.applied, ...snapshot.index.dismissed?.length ? { dismissed: snapshot.index.dismissed } : {} }]);
    const groups: { section: string; items: unknown[] }[] = [
      { section: "records", items: snapshot.index.records }, { section: "rows", items: snapshot.rows }, { section: "beforeRows", items: snapshot.before.rows }, { section: "chunks", items: snapshot.chunks },
      { section: "kept", items: snapshot.index.kept.map(item => ({ ...item, blobs: [] })) }, { section: "keptBlobs", items: snapshot.index.kept.flatMap(item => item.blobs.map(blob => ({ revision: item.operation.revision, blob }))) },
    ];
    for (const group of groups) { let size = 0, items: unknown[] = []; for (const item of group.items) { const length = Buffer.byteLength(JSON.stringify(item)); if (size + length > 3 * 1024 * 1024 && items.length) { await write(group.section, items); items = []; size = 0; } if (length > 3 * 1024 * 1024) throw new VaultError("limited"); items.push(item); size += length; } if (items.length) await write(group.section, items); }
    for (let publication = 0; publication < snapshot.publications.length; publication++) { const item = snapshot.publications[publication], parts = Math.max(1, Math.ceil(item.bytes.length / (3 * 1024 * 1024))); for (let piece = 0; piece < parts; piece++) await write("publications", [{ publication, path: item.path, part: piece, parts, bytes: item.bytes.slice(piece * 3 * 1024 * 1024, (piece + 1) * 3 * 1024 * 1024) }]); }
    this.check(ticket); atomic(join(path, "parts.json"), { parts: part });
  }
  private async readSnapshot(path: string, c: State, key: CryptoKey): Promise<Snapshot> {
    const manifest = object(localRead(join(path, "parts.json"), 1024), "parts"), parts = syncNumber(manifest.parts, false); if (parts > 4096) throw new VaultError("limited");
    const snapshot: Snapshot = { index: emptyIndex(), rows: [], chunks: [], envelope: null!, state: null!, publications: [], before: { rows: [], envelope: null! } }, publicationParts = new Map<number, { path: string; parts: number; pieces: string[] }>(); let meta = false;
    for (let part = 0; part < parts; part++) {
      const payload = object(await decryptJson(key, sealed(localRead(join(path, `${part}.json`)), SYNC_PACKAGE_CAP), `sync-local:${c.datasetId}:${c.index}:${part}`), "items,section"), section = text(payload.section, 32), items = payload.items;
      if (!Array.isArray(items) || items.length > 10000) throw new VaultError("invalid");
      if (section === "meta") { if (meta || items.length !== 1) throw new VaultError("invalid"); meta = true; const v = object(items[0], items[0] && typeof items[0] === "object" && Object.hasOwn(items[0], "dismissed") ? "applied,beforeEnvelope,dismissed,envelope,state" : "applied,beforeEnvelope,envelope,state"); snapshot.state = state(v.state); if (snapshot.state.index !== c.index || snapshot.state.datasetId !== c.datasetId) throw new VaultError("invalid"); snapshot.index.applied = syncApplied(v.applied); if (v.dismissed !== undefined) snapshot.index.dismissed = v.dismissed as string[]; snapshot.envelope = v.envelope as Snapshot["envelope"]; snapshot.before.envelope = v.beforeEnvelope as Snapshot["before"]["envelope"]; }
      else if (section === "records") snapshot.index.records.push(...items);
      else if (section === "kept") snapshot.index.kept.push(...items);
      else if (section === "rows") snapshot.rows.push(...items);
      else if (section === "beforeRows") snapshot.before.rows.push(...items);
      else if (section === "chunks") snapshot.chunks.push(...items);
      else if (section === "keptBlobs") for (const item of items) { const v = object(item, "blob,revision"), kept = snapshot.index.kept.find(item => item.operation.revision === id(v.revision)); if (!kept) throw new VaultError("invalid"); kept.blobs.push(v.blob as SyncBlob); }
      else if (section === "publications") for (const item of items) { const v = object(item, "bytes,part,parts,path,publication"), publication = syncNumber(v.publication), piece = syncNumber(v.part), count = syncNumber(v.parts, false), name = text(v.path, 512), bytes = text(v.bytes, 3 * 1024 * 1024); if (publication >= SYNC_FILE_LIMIT || count > 3 || piece >= count) throw new VaultError("invalid"); const previous = publicationParts.get(publication) ?? { path: name, parts: count, pieces: [] }; if (previous.path !== name || previous.parts !== count || previous.pieces.length !== piece) throw new VaultError("invalid"); previous.pieces.push(bytes); publicationParts.set(publication, previous); }
      else throw new VaultError("invalid");
      if (snapshot.index.records.length > 10000 || snapshot.rows.length > 4096 || snapshot.before.rows.length > 4096 || snapshot.chunks.length > 6400 || snapshot.index.kept.length > 10000) throw new VaultError("limited");
    }
    if (!meta) throw new VaultError("invalid"); indexInput(snapshot.index); object(snapshot.envelope, "state,version"); stateInput(snapshot.envelope.state); syncNumber(snapshot.envelope.version, false); object(snapshot.before.envelope, "state,version"); if (snapshot.before.envelope.state) stateInput(snapshot.before.envelope.state); syncNumber(snapshot.before.envelope.version);
    for (const row of [...snapshot.rows, ...snapshot.before.rows]) { object(row, "chunks,id,sealed,version"); id(row.id); syncNumber(row.version, false); sealed(row.sealed, 220000); chunkIds(row.chunks); }
    for (const blob of snapshot.chunks) { object(blob, "id,sealed"); id(blob.id); sealed(blob.sealed, 32784); }
    for (let publication = 0; publication < publicationParts.size; publication++) { const item = publicationParts.get(publication); if (!item || item.pieces.length !== item.parts) throw new VaultError("invalid"); const bytes = item.pieces.join(""); if (Buffer.byteLength(bytes) > SYNC_PACKAGE_CAP) throw new VaultError("limited"); snapshot.publications.push({ path: item.path, bytes }); } return snapshot;
  }
  private async current(c: State, key: CryptoKey): Promise<Index> { try { return (await this.readSnapshot(join(this.root, "index", c.index), c, key)).index; } catch (error) { if (!missing(error)) throw error; return this.rebuild(c, key); } }
  private async rebuild(c: State, key: CryptoKey, remote = false): Promise<Index> {
    const index = (await this.checkpoint(c, key)).index;
    for (const source of await this.writers(c)) {
      const sourceId = writer(source), names = (await this.transport(c).list(`writers/${sourceId}/batches`)).map(name => ({ name, match: syncPatterns.batch.exec(name) })).filter(item => item.match).sort((a, b) => Number(a.match![1]) - Number(b.match![1])); let last = index.applied[sourceId] ?? 0;
      for (const { name, match } of names) { const sequence = Number(match![1]); if (sequence <= last) continue; if (sequence !== last + 1) throw new ServiceError("sync_gap", 503);
        const batch = await openSync(key, this.address(c, "batch", sequence, match![2], source as State), await this.transport(c).read(`writers/${sourceId}/batches/${name}`)) as SyncBatch;
        for (const op of batch.operations) { if (op.deviceId !== source.deviceId) throw new VaultError("invalid"); await this.validate(op, key); const old = index.records.find(row => row.operation.id.toLowerCase() === op.id.toLowerCase()); if (!old) index.records.push({ operation: op, localVersion: 0, lineage: ancestry(op, undefined) }); else if (op.base === old.operation.revision || syncWinner(old.operation, op) === op) { old.lineage = ancestry(op, old); old.operation = op; } } last = sequence;
      } if (last) index.applied[sourceId] = last;
    }
    if (remote) return indexInput(index);
    const rows = await this.vault.store.entries(), envelope = await this.vault.store.envelope();
    for (const row of index.records) { const op = row.operation, local = rows.find(item => item.id === op.id); row.localVersion = op.record === "envelope" ? same(op.value, envelope.state) ? envelope.version : 0 : op.value && local && same((op.value as SyncEntry).sealed, local.sealed) && same((op.value as SyncEntry).chunks, local.chunks) ? local.version : 0; }
    for (const name of fs.readdirSync(join(this.root, "kept"))) { const match = syncPatterns.blob.exec(name.replace(/\.json$/, ".vsync")); if (!match) continue; const revision = match[1], raw = await decryptJson(key, sealed(localRead(join(this.root, "kept", name))), `sync-kept:${c.datasetId}:${revision}`), value = object(raw, keptKeys(raw)) as unknown as Kept; syncOperation(value.operation); if (value.operation.revision !== revision || !Array.isArray(value.blobs) || value.blobs.length) throw new VaultError("invalid");
      if (value.operation.record === "entry" && value.operation.value) for (const chunkId of (value.operation.value as SyncEntry).chunks) { const blob = object(await decryptJson(key, sealed(localRead(join(this.root, "kept", `${revision}-${chunkId}.json`), SYNC_BLOB_CAP), SYNC_BLOB_CAP), `sync-kept-blob:${c.datasetId}:${revision}:${chunkId}`), "id,sealed") as unknown as SyncBlob; if (blob.id !== chunkId) throw new VaultError("invalid"); sealed(blob.sealed, 32784); value.blobs.push(blob); } index.kept.push(value);
    }
    return indexInput(index);
  }
  private async writers(c: State, allowMissingRoot = false): Promise<{ deviceId: string; generationId: string }[]> {
    const transport = this.transport(c), devices = (await transport.list("writers", allowMissingRoot)).filter(name => syncPatterns.writer.test(name)); if (devices.length > SYNC_WRITER_LIMIT) throw new VaultError("limited"); const result = [];
    for (const deviceId of devices) for (const generationId of (await transport.list(`writers/${deviceId}`)).filter(name => syncPatterns.writer.test(name))) { if (result.length >= SYNC_WRITER_LIMIT) throw new VaultError("limited"); result.push({ deviceId, generationId }); } return result;
  }
  private async validate(op: SyncOperation, key: CryptoKey): Promise<Entry | null> {
    syncOperation(op); if (op.record !== "entry" || op.value === null) return null; const value = op.value as SyncEntry, entry = validateEntry(await decryptJson(key, value.sealed, `entry:${op.id}`));
    if (entry.id !== op.id || [...value.chunks].map(id => id.toLowerCase()).sort().join() !== entry.files.flatMap(file => file.chunks).map(id => id.toLowerCase()).sort().join()) throw new VaultError("invalid"); return entry;
  }
  private async blobs(c: State, source: { deviceId: string; generationId: string }, op: SyncOperation, key: CryptoKey): Promise<SyncBlob[]> {
    if (op.record !== "entry" || !op.value) return []; const result = [];
    for (const chunkId of (op.value as SyncEntry).chunks) { const blob = await openSync(key, this.address(c, "blob", 0, chunkId, source as State), await this.transport(c).read(`writers/${writer(source)}/blobs/${chunkId}.vsync`, SYNC_BLOB_CAP)) as SyncBlob;
      if (blob.id !== chunkId) throw new VaultError("invalid"); const bytes = await decrypt(key, blob.sealed, `chunk:${chunkId}`); try { if (bytes.length > 32768) throw new VaultError("invalid"); } finally { bytes.fill(0); } result.push(blob); } return result;
  }
  // Every checkpoint that can be read, newest first. One that is tampered, foreign or oversized is skipped here and its error kept, so an older one can still serve.
  private async checkpoints(c: State, key: CryptoKey): Promise<{ candidates: Candidate[]; error: unknown }> {
    const candidates: Candidate[] = []; let error: unknown;
    for (const source of await this.writers(c)) {
      const groups = new Map<string, string[]>(); for (const name of await this.transport(c).list(`writers/${writer(source)}/checkpoints`)) { const m = syncPatterns.checkpoint.exec(name); if (!m) continue; const group = `${m[1]}-${m[2]}`; groups.set(group, [...groups.get(group) ?? [], name]); }
      for (const names of groups.values()) { const first = syncPatterns.checkpoint.exec(names[0])!, parts = Number(first[4]); if (names.length !== parts || new Set(names.map(name => syncPatterns.checkpoint.exec(name)![3])).size !== parts) continue;
        try {
          const records: SyncOperation[] = [], lineage: Record<string, string[]> = {}, kept: SyncKept[] = []; let time = 0, applied: Record<string, number> | undefined;
          for (const name of names) { const m = syncPatterns.checkpoint.exec(name)!, value = await openSync(key, this.address(c, "checkpoint", Number(m[1]), m[2], source as State), await this.transport(c).read(`writers/${writer(source)}/checkpoints/${name}`)) as SyncCheckpoint;
            if (value.parts !== parts || value.part !== Number(m[3]) || applied && (!same(value.applied, applied) || value.time !== time)) throw new VaultError("invalid"); applied = value.applied; time = value.time; records.push(...value.records); kept.push(...value.kept ?? []); Object.assign(lineage, value.lineage); }
          if (records.length > 10000 || kept.length > 10000 || new Set(records.map(op => op.id.toLowerCase())).size !== records.length || new Set(kept.map(item => item.operation.revision)).size !== kept.length) throw new VaultError("limited"); candidates.push({ source, time, records, lineage, kept, applied: applied! });
        } catch (failure) { if (!unusable(failure)) throw failure; error ??= failure; }
      }
    }
    candidates.sort((a, b) => b.time - a.time || writer(b.source).localeCompare(writer(a.source))); return { candidates, error };
  }
  private async usable(c: State, key: CryptoKey, candidate: Candidate, withKept = false): Promise<{ index: Index; blobs: SyncBlob[]; heads: Head[] }> {
    const blobs: SyncBlob[] = [], heads: Head[] = []; for (const op of candidate.records) { await this.validate(op, key); if (op.value) blobs.push(...await this.findBlobs(c, op, key, candidate.source)); }
    // A carried operation must come from a writer of this dataset (or this computer); one attributed to an unknown device makes the checkpoint unusable.
    const known = withKept && candidate.kept.length ? new Set([...(await this.writers(c)).map(source => source.deviceId), c.deviceId]) : new Set<string>();
    if (withKept) for (const item of candidate.kept) { if (!known.has(item.operation.deviceId)) throw new VaultError("invalid"); await this.validate(item.operation, key); heads.push({ op: item.operation, lineage: item.lineage, blobs: item.operation.value ? await this.findBlobs(c, item.operation, key, candidate.source) : [] }); }
    return { heads, index: { records: candidate.records.map(operation => ({ operation, localVersion: 0, lineage: candidate.lineage[operation.id] ?? (operation.base ? [operation.base] : []) })), applied: candidate.applied, kept: [] }, blobs };
  }
  private async checkpoint(c: State, key: CryptoKey): Promise<{ index: Index; blobs: SyncBlob[]; heads: Head[] }> {
    const found = await this.checkpoints(c, key); let error = found.error;
    for (const candidate of found.candidates) { try { return await this.usable(c, key, candidate); } catch (failure) { if (!unusable(failure)) throw failure; error ??= failure; } }
    throw error ?? new ServiceError("sync_checkpoint", 503);
  }
  private async findBlobs(c: State, op: SyncOperation, key: CryptoKey, preferred: { deviceId: string; generationId: string }): Promise<SyncBlob[]> {
    try { return await this.blobs(c, preferred, op, key); } catch (error) { if (!missing(error)) throw error; }
    for (const source of await this.writers(c)) { try { return await this.blobs(c, source, op, key); } catch (error) { if (!missing(error)) throw error; } } throw new VaultError("invalid");
  }
  async status(): Promise<SyncStatus> {
    const c = this.config; if (!c) { let signedIn = false; try { this.quantum.identity(); signedIn = true; } catch {} try { if (signedIn && (!this.storage || this.now() - this.storage.at >= 60000)) { this.storage = { at: this.now(), value: null }; this.access = await this.quantum.bootstrap(this.now()); this.storage.value = this.access.storage; } } catch (error) { this.failure = { writer: null, cause: this.cause(error) }; } return { configured: false, origin: null, account: null, storage: null, managedSync: signedIn ? this.access?.managedSync ?? null : null, missingPolicies: signedIn ? this.access?.missingPolicies ?? [] : [], folder: null, lastSynced: null, computers: [], pending: 0, conflicts: 0, failure: this.failure }; }
    const marker = object(localRead(join(this.root, "index", c.index, "versions.json"), 1024 * 1024), "envelope,rows"); syncNumber(marker.envelope); if (!Array.isArray(marker.rows) || marker.rows.length > 4096) throw new VaultError("invalid");
    const versions = new Map<string, number>(); for (const row of marker.rows) { object(row, "id,version"); const recordId = id(row.id); if (versions.has(recordId)) throw new VaultError("invalid"); versions.set(recordId, syncNumber(row.version, false)); }
    const rows = await this.vault.store.entries(), env = await this.vault.store.envelope(), pending = rows.filter(row => versions.get(row.id) !== row.version).length + [...versions.keys()].filter(recordId => !rows.some(row => row.id === recordId)).length + (marker.envelope !== env.version ? 1 : 0);
    if (c.origin === "quantum") { try { this.transport(c); if (!this.storage || this.now() - this.storage.at >= 60000) { this.storage = { at: this.now(), value: null }; this.access = await this.quantum.bootstrap(this.now()); this.storage.value = this.access.storage; const cause = this.access.missingPolicies.some(policy => policy.id === "terms" || policy.id === "privacy") ? "sync_acceptance_required" : !this.access.managedSync ? "sync_plan_required" : null; if (cause) this.failure = { writer: null, cause }; else if (["sync_plan_required", "sync_acceptance_required", "sync_signin_required"].includes(this.failure?.cause ?? "")) { if (this.failure?.cause === "sync_acceptance_required") this.releaseAcceptance(); this.failure = null; } this.transport(c); } } catch (error) { this.failure = { writer: null, cause: this.cause(error) }; } }
    const required = c.origin === "quantum" && this.access ? this.access.missingPolicies.some(policy => policy.id === "terms" || policy.id === "privacy") ? "sync_acceptance_required" : !this.access.managedSync ? "sync_plan_required" : null : null;
    return { configured: true, origin: c.origin, account: c.quantum?.account ?? null, storage: c.origin === "quantum" ? this.storage?.value ?? null : null, managedSync: c.origin === "quantum" ? this.access?.managedSync ?? null : null, missingPolicies: c.origin === "quantum" ? this.access?.missingPolicies ?? [] : [], folder: c.origin === "folder" ? c.folder : null, lastSynced: c.lastSynced, computers: c.computers, pending, conflicts: c.conflicts, failure: this.failure ?? (required ? { writer: null, cause: required } : c.failure) };
  }
  private initial(folder: string | true, datasetId: string): State { const q = folder === true ? this.quantum.identity() : null; return { format: 2, origin: q ? "quantum" : "folder", quantum: q ? { api: q.api, site: q.site, account: q.account, ...q.accountId ? { accountId: q.accountId } : {} } : null, folder: folder === true ? "" : resolve(folder), datasetId, deviceId: q?.deviceId ?? randomUUID(), generationId: randomUUID(), binding: binding(this.home), sequence: 0, operations: 0, checkpoint: 0, index: randomUUID(), lastSynced: null, failure: null, computers: [], conflicts: 0 }; }
  async signIn(api: string, site: string) {
    const c = this.config;
    if (c?.origin === "quantum" && c.binding !== binding(this.home)) { const next = { ...c, deviceId: randomUUID(), generationId: randomUUID(), binding: binding(this.home), sequence: 0, operations: 0, checkpoint: 0 }; this.prepare(); for (const name of fs.readdirSync(join(this.root, "outbox"))) if (syncPatterns.writer.test(name)) fs.rmSync(join(this.root, "outbox", name), { recursive: true }); atomic(join(this.root, "state.json"), next); this.config = next; await this.quantum.clear(next.deviceId); }
    if (this.config?.origin === "quantum" && (quantumUrl(api) !== this.config.quantum!.api || quantumUrl(site) !== this.config.quantum!.site)) throw new ServiceError("sync_configured", 409);
    let deviceId = this.config?.origin === "quantum" ? this.config.deviceId : undefined;
    if (!deviceId) { const paths = [join(this.root, "quantum-setup.json")]; if (fs.existsSync(join(this.root, "outbox"))) for (const name of fs.readdirSync(join(this.root, "outbox")).filter(name => syncPatterns.writer.test(name))) paths.push(join(this.root, "outbox", name, "state.json")); for (const path of paths) { let pending: State; try { pending = state(localRead(path, 16384)); } catch (error) { if (missing(error)) continue; throw error; } if (pending.origin === "quantum" && pending.binding === binding(this.home) && pending.quantum!.api === quantumUrl(api) && pending.quantum!.site === quantumUrl(site)) { deviceId = pending.deviceId; break; } } }
    this.storage = null; return this.quantum.start(api, site, deviceId);
  }
  // Acceptance opens the signed-in account's site root. A saved site can carry a path; the page is that origin. It keeps that account's credentials and never starts a sign-in.
  async acceptance(manager: string): Promise<{ url: string; id: string }> {
    let identity: ReturnType<QuantumAuth["identity"]>;
    try { identity = this.quantum.identity(); } catch (error) { throw error instanceof ServiceError ? error : new ServiceError("sync_signin_required", 401); }
    if (!identity.accountId) identity = await this.quantum.profile();
    if (!identity.accountId) throw new ServiceError("sync_signin_required", 401);
    const configured = this.config?.origin === "quantum" ? this.config.quantum : null;
    if (configured && (configured.api !== identity.api || configured.site !== identity.site || (configured.accountId ? configured.accountId !== identity.accountId : configured.account !== identity.account))) throw new ServiceError("sync_signin_required", 401);
    const saved = this.savedBlock; let ids: string[] | null = saved && saved.ids.length && saved.api === identity.api && saved.site === identity.site && saved.revision === this.quantum.authRevision() && (saved.accountId === null || saved.accountId === identity.accountId) ? [...new Set(saved.ids)] : null;
    if (!ids) {
      await this.quantum.dropBootstrap(); this.storage = null; const boot = await this.quantum.bootstrap(this.now()); identity = this.quantum.identity();
      if (!identity.accountId || (configured && (configured.api !== identity.api || configured.site !== identity.site || (configured.accountId ? configured.accountId !== identity.accountId : configured.account !== identity.account)))) throw new ServiceError("sync_signin_required", 401);
      this.access = boot; this.storage = { at: this.now(), value: boot.storage }; ids = [...new Set(boot.missingPolicies.filter(policy => policy.id === "terms" || policy.id === "privacy").map(policy => policy.id))];
    }
    if (!ids.length) throw new ServiceError("invalid");
    const flow: AcceptanceFlow = { id: randomUUID(), manager, accountId: identity.accountId, account: identity.account, api: identity.api, site: identity.site, revision: this.quantum.authRevision(), ids, nextPollAt: 0, deadline: this.now() + 300000, inflight: null, controller: null, ended: new AbortController(), waiters: 0, failures: 0, result: "open" };
    for (const old of this.flows.values()) if (old.manager === manager && old.result === "open") this.endFlow(old, "cancelled");
    this.flows.set(flow.id, flow); const stale = [...this.flows.values()].filter(item => item.result !== "open"); while (this.flows.size > 16 && stale.length) this.flows.delete(stale.shift()!.id);
    const root = new URL(identity.site).origin; return { url: `${root}${/^es(?:-|$)/i.test(this.language()) ? "/es/" : "/"}`, id: flow.id };
  }
  async pollQuantum(requestId: string, manager: string, signal?: AbortSignal): Promise<{ pending: true } | { account: string }> {
    id(requestId); const flow = this.flows.get(requestId);
    if (!flow) return this.quantum.poll(requestId);
    if (flow.manager !== manager) throw new ServiceError("not_found", 404);
    return this.pollFlow(flow, signal);
  }
  async cancelAcceptance(requestId: string, manager: string): Promise<{ ok: true }> { id(requestId); const flow = this.flows.get(requestId); if (!flow || flow.manager !== manager) throw new ServiceError("not_found", 404); if (flow.result === "open") this.endFlow(flow, "cancelled"); return { ok: true }; }
  stop(): void { for (const flow of this.flows.values()) this.endFlow(flow, "cancelled"); this.quantum.stop(); }
  private endFlow(flow: AcceptanceFlow, result: AcceptanceFlow["result"]) { if (flow.result !== "open") return; flow.result = result; flow.controller?.abort(); flow.ended.abort(); }
  private guardFlow(flow: AcceptanceFlow) {
    if (flow.result !== "open") return; if (this.now() >= flow.deadline) { this.endFlow(flow, "expired"); return; }
    let current: ReturnType<QuantumAuth["identity"]>; try { current = this.quantum.identity(); } catch { this.endFlow(flow, "signin"); return; }
    if (current.api !== flow.api || current.site !== flow.site || current.accountId !== flow.accountId || this.quantum.authRevision() !== flow.revision) this.endFlow(flow, "signin");
  }
  private flowResult(flow: AcceptanceFlow): { account: string } | null {
    if (flow.result === "done") {
      if (flow.revision !== this.quantum.authRevision()) throw new ServiceError("sync_signin_required", 401);
      return { account: flow.account };
    }
    if (flow.result === "cancelled") throw new ServiceError("cancelled");
    if (flow.result === "expired") throw new ServiceError("expired");
    if (flow.result === "signin") throw new ServiceError("sync_signin_required", 401);
    return null;
  }
  private pause(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false); if (ms <= 0) return Promise.resolve(true);
    return new Promise(resolve => { const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(true); }, ms); timer.unref(); const stop = () => { clearTimeout(timer); resolve(false); }; signal?.addEventListener("abort", stop, { once: true }); });
  }
  private async pollFlow(flow: AcceptanceFlow, signal?: AbortSignal): Promise<{ pending: true } | { account: string }> {
    const budget = Date.now() + 20000; this.guardFlow(flow); const ready = this.flowResult(flow); if (ready) return ready; if (signal?.aborted) return { pending: true };
    const due = flow.nextPollAt - this.now();
    if (due > 0) { const slice = Math.min(due, budget - Date.now()); if (slice <= 0) return { pending: true }; const watch = signal ? AbortSignal.any([signal, flow.ended.signal]) : flow.ended.signal; if (!await this.pause(slice, watch)) { this.guardFlow(flow); const stopped = this.flowResult(flow); if (stopped) return stopped; return { pending: true }; } this.guardFlow(flow); const held = this.flowResult(flow); if (held) return held; if (this.now() < flow.nextPollAt || Date.now() >= budget) return { pending: true }; }
    const left = budget - Date.now(); if (left <= 0) return { pending: true }; this.guardFlow(flow); const stopped = this.flowResult(flow); if (stopped) return stopped;
    const deadline = flow.deadline - this.now(); if (deadline <= 0) { this.endFlow(flow, "expired"); return this.flowResult(flow) ?? { pending: true }; }
    // The local budget and the flow deadline both cover the requirements read. Either one aborts that read instead of waiting it out.
    const bound = new AbortController(), hitDeadline = deadline <= left, timer = setTimeout(() => { if (hitDeadline) this.endFlow(flow, "expired"); bound.abort(); }, hitDeadline ? deadline : left); timer.unref();
    try { await this.pullAcceptance(flow, signal, bound.signal); } finally { clearTimeout(timer); }
    if (signal?.aborted && flow.result === "open") return { pending: true }; this.guardFlow(flow); return this.flowResult(flow) ?? { pending: true };
  }
  private async pullAcceptance(flow: AcceptanceFlow, signal?: AbortSignal, bound?: AbortSignal) {
    if (flow.result !== "open") return;
    if (!flow.inflight) { const controller = new AbortController(), release = this.quantum.track(controller); flow.controller = controller; flow.inflight = this.readRequirements(flow, controller.signal).finally(() => { release(); if (flow.controller === controller) flow.controller = null; flow.inflight = null; }); }
    flow.waiters++;
    let dropped = false, wake = () => {}; const stopped = new Promise<void>(resolve => { wake = () => resolve(); });
    const leave = () => { if (dropped) return; dropped = true; if (flow.waiters === 1) flow.controller?.abort(); wake(); };
    const onStop = () => wake(); flow.controller?.signal.addEventListener("abort", onStop);
    signal?.addEventListener("abort", leave); bound?.addEventListener("abort", leave); if (signal?.aborted || bound?.aborted) leave();
    try { if (!dropped && flow.result === "open") await Promise.race([flow.inflight, stopped]); }
    finally { flow.waiters--; signal?.removeEventListener("abort", leave); bound?.removeEventListener("abort", leave); flow.controller?.signal.removeEventListener("abort", onStop); if (dropped && flow.waiters === 0) flow.controller?.abort(); }
  }
  private later(flow: AcceptanceFlow, delay: number) { const at = this.now() + delay; flow.nextPollAt = at > flow.deadline ? flow.deadline : at; }
  private async readRequirements(flow: AcceptanceFlow, signal: AbortSignal) {
    try {
      this.guardFlow(flow); if (flow.result !== "open" || signal.aborted) { if (signal.aborted && flow.result === "open") this.later(flow, 2000); return; }
      const reply = await this.quantum.requirements(signal); if (signal.aborted || flow.result !== "open") { if (signal.aborted && flow.result === "open") this.later(flow, 2000); return; } this.guardFlow(flow); if (flow.result !== "open") return;
      const defer = Math.max(2000, reply.retryAfter);
      if (flow.ids.some(item => reply.ids.includes(item))) { flow.failures = 0; this.later(flow, defer); return; }
      await this.finishAcceptance(flow, defer, signal);
    } catch (error) {
      if (flow.result !== "open") return; if (signal.aborted) { this.later(flow, 2000); return; }
      const code = error instanceof ServiceError || error instanceof VaultError ? error.code : "";
      if (code === "sync_signin_required") { this.endFlow(flow, "signin"); return; }
      this.guardFlow(flow); if (flow.result !== "open") return; flow.failures++;
      const header = Math.max(0, Number((error as { retryAfter?: number }).retryAfter) || 0), backoff = Math.min(60000, 2000 * 2 ** Math.min(flow.failures, 4));
      this.later(flow, Math.max(2000, header, backoff));
    }
  }
  private clearAcceptanceFailure() {
    const cause = this.failure?.cause; if (cause && ["sync_plan_required", "sync_acceptance_required", "sync_signin_required"].includes(cause)) this.failure = null; if (cause !== "sync_acceptance_required") return;
    const file = join(this.root, "failure.json"); try { const saved = object(localRead(file, 4096), "cause,writer"); if (saved.cause === "sync_acceptance_required") fs.rmSync(file, { force: true }); } catch (error) { if (!missing(error) && !(error instanceof SyntaxError) && !(error instanceof VaultError)) throw error; }
  }
  private async finishAcceptance(flow: AcceptanceFlow, defer: number, signal: AbortSignal) {
    this.guardFlow(flow); if (flow.result !== "open" || signal.aborted) return; this.storage = null; this.access = null;
    let boot: Awaited<ReturnType<QuantumAuth["bootstrap"]>>;
    try { await this.quantum.dropBootstrap(); if (flow.result !== "open" || signal.aborted) return; boot = await this.quantum.bootstrap(this.now(), signal); }
    catch (error) { if (flow.result !== "open" || signal.aborted) return; if (this.cause(error) === "sync_signin_required") { this.endFlow(flow, "signin"); return; } throw error; }
    this.guardFlow(flow); if (flow.result !== "open" || signal.aborted) return;
    this.access = boot; this.storage = { at: this.now(), value: boot.storage };
    if (flow.ids.some(item => boot.missingPolicies.some(policy => policy.id === item))) { this.later(flow, defer); return; }
    const gate = boot.missingPolicies.some(policy => policy.id === "terms" || policy.id === "privacy") ? "sync_acceptance_required" : !boot.managedSync ? "sync_plan_required" : null;
    if (gate) { this.failure = { writer: null, cause: gate }; try { this.prepare(); atomic(join(this.root, "failure.json"), this.failure); } catch { /* the memory failure still blocks the next pulse */ } }
    else this.clearAcceptanceFailure();
    if (flow.result !== "open" || signal.aborted) return;
    this.releaseAcceptance(); flow.result = "done";
    if (this.config?.origin !== "quantum") return;
    try { this.vault.memory.get(this.vault.memory.ticket()); this.onResume(); } catch { /* locked sync waits until the vault is open */ }
  }
  private releaseAcceptance() { this.savedBlock = null; this.quantum.clearBlocked(); }
  private noteAcceptance(error: unknown) {
    if (this.cause(error) !== "sync_acceptance_required") return; const block = this.quantum.blocked(); if (!block?.ids.length || block.revision !== this.quantum.authRevision()) return;
    let current: ReturnType<QuantumAuth["identity"]>; try { current = this.quantum.identity(); } catch { return; }
    if (block.api !== current.api || block.site !== current.site || block.accountId && current.accountId && block.accountId !== current.accountId) return;
    this.savedBlock = { accountId: block.accountId ?? current.accountId, api: block.api, site: block.site, revision: block.revision, ids: [...new Set(block.ids)] };
  }
  /** The signed-in account and how many vaults it already holds, so a window can say before setup whether this vault would go in or another one is there. */
  async quantumAccount() { const q = this.quantum.identity(); return { account: q.account, datasets: (await this.quantum.datasets()).length }; }
  async signOut() { if (this.config?.origin === "quantum") throw new ServiceError("sync_configured", 409); for (const flow of this.flows.values()) this.endFlow(flow, "signin"); this.storage = null; return this.quantum.signOut(); }
  private discardOtherAccounts() {
    const q = this.quantum.identity(), outbox = join(this.root, "outbox"), intent = join(this.root, "quantum-setup.json"), paths = [{ path: intent, file: intent, directory: false }];
    if (fs.existsSync(outbox)) for (const name of fs.readdirSync(outbox).filter(name => syncPatterns.writer.test(name))) paths.push({ path: join(outbox, name), file: join(outbox, name, "state.json"), directory: true });
    for (const path of paths) { let previous: State; try { previous = state(localRead(path.file, 16384)); } catch (error) { if (missing(error) || error instanceof SyntaxError || error instanceof VaultError && ["invalid", "limited"].includes(error.code)) continue; throw error; } if (previous.origin === "quantum" && !sameAccount(previous.quantum!, { api: q.api, site: q.site, account: q.account, accountId: q.accountId ?? undefined })) fs.rmSync(path.path, { recursive: path.directory, force: true }); }
  }
  async setup(folder: string | true) {
    if (this.config) throw new ServiceError("conflict", 409); const ticket = this.vault.memory.ticket(), key = this.check(ticket), env = await this.vault.store.envelope(); if (!env.state) throw new VaultError("not_found");
    let c = this.initial(folder, randomUUID()); this.check(ticket); this.prepare();
    try { if (folder === true) this.discardOtherAccounts(); const pending = await this.pending(key), snapshot = pending[0], intent = join(this.root, "quantum-setup.json");
      if (snapshot) { const header = snapshot.state; if (header.origin !== c.origin || header.folder !== c.folder || (header.quantum && c.quantum ? !sameAccount(header.quantum, c.quantum) : !same(header.quantum, c.quantum)) || header.deviceId !== c.deviceId && c.origin === "quantum" || header.binding !== binding(this.home)) throw new VaultError("conflict"); }
      if (c.origin === "quantum") {
        let previous: State | null = null; try { previous = state(localRead(intent, 16384)); } catch (error) { if (!missing(error)) throw error; }
        if (previous) { if (previous.origin !== "quantum" || !sameAccount(previous.quantum!, c.quantum!) || previous.deviceId !== c.deviceId || previous.binding !== c.binding || snapshot && snapshot.state.datasetId !== previous.datasetId) throw new VaultError("conflict"); c = previous; }
        else if (snapshot) c = snapshot.state;
        const datasets = await this.quantum.datasets(); if (datasets.some(dataset => dataset !== c.datasetId) || datasets.length && !previous && !snapshot) throw new ServiceError("sync_dataset_exists", 409);
        // The durable identity makes a lost dataset response safe to retry.
        this.check(ticket); if (!previous) atomic(intent, c); await this.quantum.createDataset(c.datasetId); this.check(ticket);
      }
      if (snapshot) await this.finish(snapshot, key, ticket, null);
      else await this.run(c, emptyIndex(), key, ticket, true, null, undefined, JSON.stringify({ format: "vault-sync", version: 1, datasetId: c.datasetId, createdAt: this.now(), envelope: env.state }));
      if (c.origin === "quantum") { fs.rmSync(intent, { force: true }); fs.rmSync(join(this.root, "quantum-switch.json"), { force: true }); }
    } catch (error) { this.noteAcceptance(error); this.failure = { writer: null, cause: this.cause(error) }; throw error; } return this.status();
  }
  async join(folder: string | true, secret: string, recovery: boolean, switching = false) {
    if (this.config || (await this.vault.store.envelope()).state && !switching) throw new ServiceError("sync_existing", 409);
    if (this.now() < this.joinFailures.until) throw new VaultError("limited");
    try { return await this.joinVault(folder, secret, recovery, switching); }
    catch (error) { this.noteAcceptance(error); throw error; }
  }
  private async joinVault(folder: string | true, secret: string, recovery: boolean, switching: boolean) {
    if (folder === true) this.discardOtherAccounts();
    const datasets = folder === true ? await this.quantum.datasets() : (await new FolderTransport(resolve(folder, "Vault Sync"), "").list("")).filter(name => syncPatterns.writer.test(name)); if (datasets.length !== 1) throw new ServiceError("sync_dataset", 400);
    const c = this.initial(folder, datasets[0]), transport = this.transport(c), dataset = syncDataset(JSON.parse(await transport.read("dataset.vsync", 4096))); if (dataset.datasetId !== c.datasetId) throw new VaultError("invalid");
    const candidates: { envelope: VaultState; bytes?: string; address?: SyncAddress; time: number }[] = [];
    for (const source of await this.writers(c)) {
      const names = (await transport.list(`writers/${writer(source)}/envelopes`)).map(name => ({ name, match: syncPatterns.batch.exec(name) })).filter(item => item.match).sort((a, b) => Number(b.match![1]) - Number(a.match![1])); const candidate = names[0]; if (!candidate) continue;
      const v = object(JSON.parse(await transport.read(`writers/${writer(source)}/envelopes/${candidate.name}`, 4096)), "envelope,format,sealed,time,version"); if (v.format !== "vault-sync" || v.version !== 1) throw new VaultError("invalid"); candidates.push({ envelope: stateInput(v.envelope), time: syncNumber(v.time), bytes: JSON.stringify({ format: v.format, version: v.version, sealed: v.sealed }), address: this.address(c, "envelope", Number(candidate.match![1]), candidate.match![2], source as State) });
    }
    candidates.sort((a, b) => b.time - a.time || b.address!.deviceId.localeCompare(a.address!.deviceId)); candidates.splice(15);
    candidates.push({ envelope: dataset.envelope, time: dataset.createdAt }); const ticket = this.vault.memory.ticket(); let opened: Awaited<ReturnType<typeof unlock>> | undefined, chosen: VaultState | undefined;
    for (const candidate of candidates) { try { if (switching) opened = { key: this.check(ticket), bytes: new Uint8Array(0), proof: "" }; else { opened = await unlock(candidate.envelope, secret, recovery); const actual = Buffer.from(await hashProof(opened.proof), "base64"), expected = Buffer.from(recovery ? candidate.envelope.recoveryHash : candidate.envelope.masterHash, "base64"); if (!timingSafeEqual(actual, expected)) throw new VaultError("locked"); } if (candidate.bytes) { const op = await openSync(opened.key, candidate.address!, candidate.bytes) as SyncOperation; if (!same(op.value, candidate.envelope) || op.time !== candidate.time) throw new VaultError("invalid"); } chosen = candidate.envelope; break; } catch { opened?.bytes.fill(0); opened = undefined; } }
    if (!opened || !chosen) { const count = ++this.joinFailures.count; this.joinFailures.until = this.now() + Math.min(30000, 500 * 2 ** Math.min(count, 6)); throw new VaultError("locked"); }
    opened.bytes.fill(0); this.joinFailures = { count: 0, until: 0 }; if (!this.vault.memory.open(opened.key, ticket)) throw new VaultError("locked");
    try { if (folder === true) { this.prepare(); const snapshot = (await this.pending(opened.key))[0]; if (snapshot) { const previous = snapshot.state; if (previous.origin !== c.origin || previous.datasetId !== c.datasetId || !sameAccount(previous.quantum!, c.quantum!) || previous.deviceId !== c.deviceId || previous.binding !== c.binding) throw new VaultError("conflict"); await this.finish(snapshot, opened.key, ticket, null); return this.status(); } }
      let checkpoint: { index: Index; blobs: SyncBlob[] }; if (switching) { const index = await this.rebuild(c, opened.key, true), blobs: SyncBlob[] = []; for (const row of index.records) if (row.operation.record === "entry" && row.operation.value) blobs.push(...await this.findBlobs(c, row.operation, opened.key, c)); checkpoint = { index, blobs }; } else checkpoint = await this.checkpoint(c, opened.key);
      this.check(ticket); this.prepare(); await this.run(c, checkpoint.index, opened.key, ticket, true, null, { envelope: chosen, blobs: checkpoint.blobs, preserve: switching }); return this.status(); }
    catch (error) { this.noteAcceptance(error); if (!switching) this.vault.memory.lock(); this.failure = { writer: null, cause: this.cause(error) }; throw error; }
  }
  async switchToQuantum() {
    const intent = join(this.root, "quantum-switch.json"); let c = this.config; if (!c) { try { c = state(localRead(intent, 16384)); } catch (error) { if (!missing(error)) throw error; throw new ServiceError("sync_unconfigured"); } } if (c.origin !== "folder") throw new ServiceError("sync_configured", 409); const ticket = this.vault.memory.ticket(); this.check(ticket); this.discardOtherAccounts(); const datasets = await this.quantum.datasets(); if (datasets.length > 1) throw new ServiceError("sync_dataset", 400); this.check(ticket);
    this.prepare(); if (!this.config) { this.config = c; atomic(join(this.root, "state.json"), c); } await this.pulse(); c = this.config!; atomic(intent, c); this.switching = c; this.config = null; this.storage = null;
    try { const result = datasets.length && !fs.existsSync(join(this.root, "quantum-setup.json")) ? await this.join(true, "", false, true) : await this.setup(true); fs.rmSync(intent, { force: true }); return result; }
    catch (error) { if ((this.config as State | null)?.origin !== "quantum") { this.config = c; atomic(join(this.root, "state.json"), c); } throw error; }
    finally { this.switching = null; }
  }
  private cause(error: unknown): string {
    const causes: Record<string, string> = { ENOENT: "sync_folder_missing", EPERM: "sync_permission_denied", EACCES: "sync_access_denied", EBUSY: "sync_busy" };
    let source = error;
    for (let depth = 0; depth < 8 && source && typeof source === "object"; depth++) {
      const code = (source as NodeJS.ErrnoException).code; if (code && causes[code]) return causes[code]; source = (source as Error).cause;
    }
    return error instanceof VaultError || error instanceof ServiceError ? error.code : error instanceof Error && error.message === "locked" ? "locked" : "sync_unavailable";
  }
  watch() { const c = this.config; return c?.origin === "quantum" ? { api: c.quantum!.api, datasetId: c.datasetId, cursor: c.cursor ?? 0 } : null; }
  async changes(signal: AbortSignal) { const c = this.watch(); if (!c) throw new ServiceError("sync_unconfigured"); this.transport(this.config!); return { ...await this.quantum.changes(c.api, c.datasetId, c.cursor, signal), datasetId: c.datasetId }; }
  acknowledge(datasetId: string, cursor: number) { const c = this.config; syncNumber(cursor); if (c?.origin !== "quantum" || c.datasetId !== datasetId || cursor < (c.cursor ?? 0)) return; this.check(this.vault.memory.ticket()); c.cursor = cursor; atomic(join(this.root, "state.json"), c); }
  feedFailure(error: unknown) { this.noteAcceptance(error); const cause = this.cause(error); this.failure = { writer: null, cause }; if (cause === "sync_acceptance_required") { const policies = (error as { policies?: NonNullable<SyncStatus["missingPolicies"]> }).policies; if (policies && this.access) this.access.missingPolicies = policies; this.storage = null; } }
  // A local write that lands while a pulse is staging its store restarts the pulse, which then carries it; a few restarts, then the caller retries.
  async pulse(): Promise<SyncStatus> { for (let attempt = 0; ; attempt++) try { return await this.attempt(); } catch (error) { if (this.cause(error) !== "sync_changed" || attempt >= 3) throw error; } }
  private async attempt() {
    const original = this.config; if (!original) throw new ServiceError("sync_unconfigured", 400); const ticket = this.vault.memory.ticket(), key = this.check(ticket); this.pulsing++;
    try {
      this.prepare(); if (original.origin === "quantum") { await this.status(); if (this.failure?.cause === "sync_acceptance_required") throw new ServiceError("sync_acceptance_required", 403); } let c = original;
      if (c.binding !== binding(this.home)) { for (const name of fs.readdirSync(join(this.root, "outbox"))) if (syncPatterns.writer.test(name)) fs.rmSync(join(this.root, "outbox", name), { recursive: true }); c = { ...c, deviceId: randomUUID(), generationId: randomUUID(), binding: binding(this.home), sequence: 0, operations: 0, checkpoint: 0 }; if (c.origin === "quantum") { atomic(join(this.root, "state.json"), c); this.config = c; await this.quantum.clear(c.deviceId); throw new ServiceError("sync_signin_required", 401); } }
      const pending = await this.pending(key);
      const published = (await this.transport(c).list(`writers/${writer(c)}/batches`)).map(name => ({ name, match: syncPatterns.batch.exec(name) })).filter(item => item.match && Number(item.match[1]) > c.sequence);
      if (published.length) { const known = new Set(pending.flatMap(snapshot => snapshot.publications.map(item => item.path)));
        if (published.some(item => !known.has(`writers/${writer(c)}/batches/${item.name}`))) { for (const snapshot of pending) fs.rmSync(join(this.root, "outbox", snapshot.state.index), { recursive: true }); pending.length = 0; c = { ...c, deviceId: c.origin === "quantum" ? c.deviceId : randomUUID(), generationId: randomUUID(), binding: binding(this.home), sequence: 0, operations: 0, checkpoint: 0 }; }
      }
      if (pending.length) { await this.finish(pending[0], key, ticket, c); c = this.config!; }
      await this.run(c, await this.current(c, key), key, ticket, false, this.config); this.failure = null; this.releaseAcceptance(); return this.status();
    } catch (error) { this.noteAcceptance(error); const cause = this.cause(error); if (original.origin === "quantum" && ["sync_plan_required", "sync_storage_full"].includes(cause)) { const c = this.config!; for (const snapshot of await this.pending(key)) fs.rmSync(join(this.root, "outbox", snapshot.state.index), { recursive: true, force: true }); await this.run(c, await this.current(c, key), key, ticket, false, c, undefined, undefined, true); } if (cause !== "locked" && cause !== "sync_changed") { this.failure = { writer: this.receiving, cause }; try { atomic(join(this.root, "failure.json"), this.failure); this.logger("sync_pulse", { outcome: "denied" }); } catch {} } throw cause.startsWith("sync_") ? new ServiceError(cause, 503) : error instanceof VaultError || error instanceof ServiceError ? error : new VaultError("locked"); }
    finally { this.receiving = null; this.pulsing--; }
  }
  private receiving: string | null = null;
  /** Pulses in progress, and a wait for the reads running beside them to end; the server sets the latter. */
  pulsing = 0; quiet: () => Promise<void> = async () => {};
  /** Counts the local writes that ran beside a pulse; one landing after the pulse read the store makes it start over before it replaces the store. */
  touched = 0;
  private async run(c: State, index: Index, key: CryptoKey, ticket: number, force: boolean, previous: State | null, joining?: { envelope: VaultState; blobs: SyncBlob[]; preserve?: boolean }, dataset?: string, readOnly = false) {
    const beforeRecords = new Map(readOnly ? index.records.map(row => [row.operation.id, row] as const) : []); index = structuredClone(index); const appliedBefore = { ...index.applied }, rows = await this.vault.store.entries(), currentEnv = await this.vault.store.envelope(), env = { state: currentEnv.state ?? joining?.envelope!, version: currentEnv.version || 1 }, chunks = new Map<string, SyncBlob>(), publications: Publication[] = [], operations: SyncOperation[] = [];
    const rowMap = new Map(rows.map(row => [row.id.toLowerCase(), row]));
    for (const blob of joining?.blobs ?? []) chunks.set(blob.id, blob);
    const record = (op: SyncOperation) => index.records.find(row => row.operation.id.toLowerCase() === op.id.toLowerCase());
    const parents = new Map(index.kept.flatMap(item => item.operation.base ? [[item.operation.revision, item.operation.base] as const] : []));
    const set = (op: SyncOperation, localVersion: number, lineage?: string[]) => { const old = record(op), chain = lineage ?? ancestry(op, old, parents); if (old) { old.operation = op; old.localVersion = localVersion; old.lineage = chain; } else index.records.push({ operation: op, localVersion, lineage: chain }); };
    const make = (record: SyncOperation["record"], recordId: string, value: SyncOperation["value"], old?: RecordRow): SyncOperation => ({ record, id: recordId, revision: randomUUID(), base: old?.operation.revision ?? null, deviceId: c.deviceId, time: this.now(), value });
    const keep = (op: SyncOperation, fallback: SyncOperation, lineage?: string[]) => { if (index.kept.some(item => item.operation.revision === op.revision) || index.dismissed?.includes(op.revision)) return; if (op.base) parents.set(op.revision, op.base); const entry = op.record === "entry" ? (op.value ?? fallback.value) as SyncEntry | null : null; index.kept.push({ operation: op, lineage: lineage ?? ancestry(op, record(op), parents), entry: entry?.sealed ?? null, blobs: op.record === "entry" && op.value ? (op.value as SyncEntry).chunks.map(chunkId => { const blob = chunks.get(chunkId); if (!blob) throw new VaultError("invalid"); return blob; }) : [] }); };
    if (!joining || joining.preserve) {
      for (const row of rows) { const old = index.records.find(item => item.operation.id === row.id); if (old?.localVersion === row.version) continue; if (joining?.preserve && old?.operation.value && same(old.operation.value, { sealed: row.sealed, chunks: row.chunks })) { old.localVersion = row.version; continue; } const op = make("entry", row.id, { sealed: row.sealed, chunks: row.chunks }, old); await this.validate(op, key); if (joining?.preserve && old) keep(old.operation, op, old.lineage); operations.push(op); set(op, row.version); }
      for (const old of [...index.records]) if (!joining?.preserve && old.operation.record === "entry" && old.localVersion > 0 && !rowMap.has(old.operation.id.toLowerCase())) { const op = make("entry", old.operation.id, null, old); operations.push(op); set(op, 0); }
      const oldEnv = index.records.find(item => item.operation.id === "envelope"); if (joining?.preserve && oldEnv && same(oldEnv.operation.value, env.state)) oldEnv.localVersion = env.version; else if (oldEnv?.localVersion !== env.version) { const op = make("envelope", "envelope", env.state, oldEnv); if (joining?.preserve && oldEnv) keep(oldEnv.operation, op, oldEnv.lineage); operations.push(op); set(op, env.version); }
    }
    // A checkpoint record carries the revisions it descends from. A held record that is one of them is superseded silently, a record that is among the held record's own ancestors is ignored, and anything else is concurrent and keeps its loser, exactly as the batches would.
    // An index written before lineage existed knows only the immediate base, and a chain past the cap is cut. The missing steps are looked up in this computer's own published batches (compaction of other writers never removes them) and the kept losers; what they cannot prove stays a conflict, because dropping a revision as an ancestor on a guess could lose a genuine losing head, while a kept duplicate is only restorable noise.
    let own: Map<string, string> | undefined;
    const history = async () => { if (own) return own; own = new Map(); const prefix = `writers/${writer(c)}/batches`; for (const name of await this.transport(c).list(prefix)) { const m = syncPatterns.batch.exec(name); if (!m) continue; const batch = await openSync(key, this.address(c, "batch", Number(m[1]), m[2]), await this.transport(c).read(`${prefix}/${name}`)) as SyncBatch; for (const op of batch.operations) if (op.base) own.set(op.revision, op.base); } return own; };
    const reaches = async (lineage: string[], base: string | null, revision: string) => { if (lineage.includes(revision)) return true; const known = await history(), seen = new Set<string>(); for (let at: string | undefined = lineage.at(-1) ?? base ?? undefined; at && !seen.has(at); at = known.get(at) ?? parents.get(at)) { if (at === revision) return true; seen.add(at); } return false; };
    const proves = (old: RecordRow, revision: string) => reaches(old.lineage, old.operation.base, revision);
    const apply = async (op: SyncOperation, fromCheckpoint = false, lineage?: string[]) => {
      const old = record(op); if (old?.operation.revision === op.revision) return; const chain = lineage ?? ancestry(op, old, parents);
      if (old) {
        if (fromCheckpoint && old.lineage.includes(op.revision)) return;
        if (!(fromCheckpoint ? op.base === old.operation.revision || chain.includes(old.operation.revision) : op.base === old.operation.revision)) { if (fromCheckpoint && await proves(old, op.revision)) return; const winner = syncWinner(old.operation, op); keep(winner === op ? old.operation : op, winner, winner === op ? old.lineage : chain); if (winner !== op) return; }
      }
      if (op.record === "envelope") { if (!same(env.state, op.value)) { env.state = stateInput(op.value); env.version++; } set(op, env.version, chain); return; }
      const entry = await this.validate(op, key);
      if (entry?.kind === "env") {
        for (const other of [...index.records]) { if (other.operation.id === op.id || other.operation.record !== "entry" || !other.operation.value) continue; const theirs = await this.validate(other.operation, key); if (theirs?.kind !== "env" || theirs.title !== entry.title) continue;
          const winner = syncWinner(other.operation, op); keep(winner === op ? other.operation : op, winner, winner === op ? other.lineage : chain);
          if (winner !== op) { set(op, 0, chain); return; } rowMap.delete(other.operation.id.toLowerCase()); other.localVersion = 0;
        }
      }
      const before = rowMap.get(op.id.toLowerCase()); if (op.value) { const value = op.value as SyncEntry; const next = same(before?.sealed, value.sealed) ? before!.version : (before?.version ?? 0) + 1; rowMap.set(op.id.toLowerCase(), { id: op.id, version: next, sealed: value.sealed, chunks: value.chunks }); set(op, next, chain); }
      else { rowMap.delete(op.id.toLowerCase()); set(op, 0, chain); }
    };
    if (joining) { for (const item of [...index.records]) { const op = item.operation; index.records = index.records.filter(row => row !== item); await apply(op, false, item.lineage); } }
    const outgoing = async (op: SyncOperation, held: SyncBlob[] = []) => { if (op.record !== "entry" || !op.value) return; for (const chunkId of (op.value as SyncEntry).chunks) { let blob = chunks.get(chunkId) ?? held.find(item => item.id === chunkId); if (!blob) { blob = { id: chunkId, sealed: await this.vault.store.getChunk(chunkId) }; chunks.set(chunkId, blob); } const path = `writers/${writer(c)}/blobs/${chunkId}.vsync`; if (!publications.some(item => item.path === path)) { let bytes; try { bytes = await this.transport(c).read(path, SYNC_BLOB_CAP); const opened = await openSync(key, this.address(c, "blob", 0, chunkId), bytes) as SyncBlob; if (!same(opened, blob)) throw new VaultError("conflict"); } catch (error) { if (!missing(error)) throw error; bytes = await sealSync(key, this.address(c, "blob", 0, chunkId), blob); } publications.push({ path, bytes }); } } };
    if (!readOnly) for (const op of operations) await outgoing(op);
    const batches: SyncOperation[][] = []; let batch: SyncOperation[] = [], size = 0;
    if (!readOnly) for (const op of operations) { const length = Buffer.byteLength(JSON.stringify(op)); if (size + length > 5 * 1024 * 1024 && batch.length) { batches.push(batch); batch = []; size = 0; } batch.push(op); size += length; } if (batch.length) batches.push(batch);
    for (const operations of batches) { c = { ...c, sequence: c.sequence + 1 }; const packageId = randomUUID(); publications.push({ path: `writers/${writer(c)}/batches/${c.sequence}-${packageId}.vsync`, bytes: await sealSync(key, this.address(c, "batch", c.sequence, packageId), { operations }) }); index.applied[writer(c)] = c.sequence;
      for (const op of operations.filter(op => op.record === "envelope")) { const packageId = randomUUID(), bytes = JSON.parse(await sealSync(key, this.address(c, "envelope", c.sequence, packageId), op)); publications.push({ path: `writers/${writer(c)}/envelopes/${c.sequence}-${packageId}.vsync`, bytes: JSON.stringify({ ...bytes, envelope: op.value, time: op.time }) }); }
    }
    // Validate every incoming package and blob before preparing any local or folder writes.
    const incoming: { op: SyncOperation; blobs: SyncBlob[]; restored?: true; lineage?: string[] }[] = [];
    const sources = await this.writers(c, dataset !== undefined);
    if (!sources.some(source => writer(source) === writer(c)) && sources.length >= SYNC_WRITER_LIMIT) throw new VaultError("limited");
    const listed = new Map<string, { source: (typeof sources)[number]; sequence: number; name: string; packageId: string }[]>();
    for (const source of sources) {
      const sourceId = writer(source); if (sourceId === writer(c)) continue; this.receiving = sourceId;
      const names = (await this.transport(c).list(`writers/${sourceId}/batches`)).map(name => ({ name, match: syncPatterns.batch.exec(name) })).filter(item => item.match).map(item => ({ source, sequence: Number(item.match![1]), name: item.name, packageId: item.match![2] })).sort((a, b) => a.sequence - b.sequence);
      const future = names.filter(item => item.sequence > (index.applied[sourceId] ?? 0)); if (new Set(future.map(item => item.sequence)).size !== future.length) throw new VaultError("invalid"); listed.set(sourceId, names);
    }
    // A computer that stayed offline past a compaction no longer finds the batches that follow what it applied. Checkpoints stand in for them, newest first, until no writer has a gap left; one that cannot be used is passed over.
    const gap = () => { for (const [sourceId, names] of listed) { let at = index.applied[sourceId] ?? 0; for (const item of names) { if (item.sequence <= at) continue; if (item.sequence !== at + 1) return sourceId; at = item.sequence; } } return null; };
    const heads = new Map<string, Head>(), restored = new Map<string, { op: SyncOperation; blobs: SyncBlob[]; lineage: string[] }[]>(); let found: Awaited<ReturnType<Sync["checkpoints"]>> | undefined, next = 0, taken = 0; const used = new Set<string>();
    for (let sourceId = gap(); sourceId; sourceId = gap()) {
      this.receiving = sourceId; found ??= await this.checkpoints(c, key); let result: Awaited<ReturnType<Sync["usable"]>> | undefined;
      while (!result && next < found.candidates.length) { const candidate = found.candidates[next++]; try { result = await this.usable(c, key, candidate, true); used.add(writer(candidate.source)); } catch (failure) { if (!unusable(failure)) throw failure; found.error ??= failure; } }
      if (!result) throw taken ? new ServiceError("sync_gap", 503) : found.error ?? new ServiceError("sync_gap", 503); taken++;
      const blobs = new Map(result.blobs.map(blob => [blob.id, blob] as const));
      // Every concurrent head reaches apply, as the uncompacted feed would deliver it; only a record that another one descends from is dropped.
      for (const { operation: op, lineage } of result.index.records) {
        const held = restored.get(op.id.toLowerCase()) ?? [], item = { op, blobs: op.record === "entry" && op.value ? (op.value as SyncEntry).chunks.map(chunkId => blobs.get(chunkId)!) : [], lineage };
        if (!held.some(other => other.op.revision === op.revision || other.lineage.includes(op.revision))) restored.set(op.id.toLowerCase(), [...held.filter(other => !lineage.includes(other.op.revision)), item]);
      }
      for (const head of result.heads) heads.set(head.op.revision, head);
      if (heads.size > 10000 || [...restored.values()].reduce((total, list) => total + list.length, 0) > 10000) throw new VaultError("limited");
      for (const [other, sequence] of Object.entries(result.index.applied)) if (other !== writer(c)) index.applied[other] = Math.max(index.applied[other] ?? 0, sequence);
    }
    // One checkpoint can close every gap while another writer's newest one carries a different losing head: when checkpoints served at all, the kept heads of the newest usable checkpoint of each writer not yet read are read too.
    if (taken && found) for (const candidate of found.candidates.slice(next)) { const sourceId = writer(candidate.source); if (sourceId === writer(c) || used.has(sourceId)) continue; try { const result = await this.usable(c, key, candidate, true); used.add(sourceId); for (const head of result.heads) heads.set(head.op.revision, head); } catch (failure) { if (!unusable(failure)) throw failure; } }
    if (heads.size > 10000) throw new VaultError("limited");
    for (const list of restored.values()) for (const item of list) incoming.push({ ...item, restored: true });
    for (const source of sources) {
      const sourceId = writer(source); if (sourceId === writer(c)) continue; this.receiving = sourceId; let last = index.applied[sourceId] ?? 0;
      for (const { name, sequence: seq, packageId } of listed.get(sourceId)!) { if (seq <= last) continue; if (seq !== last + 1) throw new ServiceError("sync_gap", 503);
        const value = await openSync(key, this.address(c, "batch", seq, packageId, source as State), await this.transport(c).read(`writers/${sourceId}/batches/${name}`)) as SyncBatch;
        for (const op of value.operations) { if (incoming.length >= 10000) throw new VaultError("limited"); if (op.deviceId !== source.deviceId) throw new VaultError("invalid"); await this.validate(op, key); incoming.push({ op, blobs: await this.blobs(c, source, op, key) }); } last = seq;
      } if (last > 0) index.applied[sourceId] = last;
    }
    this.receiving = null;
    const computers = [...new Set([...sources.map(source => source.deviceId), c.deviceId])], lastSynced = new Date(this.now()).toISOString();
    const expired = index.records.some(row => row.operation.value === null && this.now() - row.operation.time >= SYNC_TOMBSTONE_MS);
    if (!force && !joining && !dataset && !operations.length && !incoming.length && same(index.applied, appliedBefore) && !expired && c.operations < SYNC_CHECKPOINT_OPS && previous?.deviceId === c.deviceId && previous.generationId === c.generationId && fs.existsSync(join(this.root, "index", c.index, "parts.json")) && fs.existsSync(join(this.root, "index", c.index, "versions.json"))) {
      // No snapshot, staging store, index or kept files on an idle pulse.
      c = { ...c, lastSynced, computers, failure: null }; this.check(ticket); atomic(join(this.root, "state.json"), c); this.config = c; this.failure = null;
      fs.rmSync(join(this.root, "failure.json"), { force: true }); return;
    }
    for (const row of rows) for (const chunkId of row.chunks) if (!chunks.has(chunkId)) chunks.set(chunkId, { id: chunkId, sealed: await this.vault.store.getChunk(chunkId) });
    for (const item of incoming) { for (const blob of item.blobs) { const existing = chunks.get(blob.id); if (existing && !same(existing, blob)) throw new VaultError("conflict"); chunks.set(blob.id, blob); } await apply(item.op, item.restored, item.lineage); }
    // A kept losing head a recovered checkpoint carries is kept exactly once: not when this computer holds or kept it, not when it only precedes the held record or another kept head, and not when it was resolved here.
    const covered = new Set<string>(); for (const row of index.records) { covered.add(row.operation.revision); row.lineage.forEach(revision => covered.add(revision)); }
    for (const item of index.kept) { covered.add(item.operation.revision); (item.lineage ?? ancestry(item.operation, undefined, parents)).forEach(revision => covered.add(revision)); }
    for (const head of heads.values()) head.lineage.forEach(revision => covered.add(revision));
    for (const head of heads.values()) { if (covered.has(head.op.revision) || index.dismissed?.includes(head.op.revision)) continue;
      // The bounded lineages can stop short of a long chain this computer published itself; its surviving batches still prove the ancestry.
      const sameId = (other: SyncOperation) => other.id.toLowerCase() === head.op.id.toLowerCase(); let ancestor = false;
      for (const row of index.records) if (!ancestor && sameId(row.operation) && await proves(row, head.op.revision)) ancestor = true;
      for (const item of index.kept) if (!ancestor && sameId(item.operation) && await reaches(item.lineage ?? ancestry(item.operation, undefined, parents), item.operation.base, head.op.revision)) ancestor = true;
      if (ancestor) continue; if (head.op.base) parents.set(head.op.revision, head.op.base); const fallback = record(head.op)?.operation.value as SyncEntry | null | undefined; index.kept.push({ operation: head.op, lineage: head.lineage, entry: head.op.record === "entry" ? ((head.op.value ?? fallback) as SyncEntry | null)?.sealed ?? null : null, blobs: head.blobs }); }
    if (rowMap.size > 4096 || chunks.size > 6400) throw new VaultError("limited");
    // A suppressed same-project record stays indexed so it cannot be captured as a new deletion.
    const liveChunks = new Set([...rowMap.values()].flatMap(row => row.chunks)); if ([...rowMap.values()].flatMap(row => row.chunks).length !== liveChunks.size) throw new VaultError("conflict");
    index.records = index.records.filter(row => row.operation.value !== null || this.now() - row.operation.time < SYNC_TOMBSTONE_MS);
    if (readOnly) for (const op of operations) { const row = record(op); if (row?.operation.revision === op.revision) { const before = beforeRecords.get(op.id); if (before) { row.operation = before.operation; row.localVersion = before.localVersion; row.lineage = before.lineage; } else index.records = index.records.filter(item => item !== row); } }
    c = { ...c, index: randomUUID(), operations: c.operations + (readOnly ? 0 : operations.length) + incoming.length, lastSynced, failure: null, computers, conflicts: index.kept.length };
    if (!readOnly && (force || c.operations >= SYNC_CHECKPOINT_OPS)) {
      for (const row of index.records) if (row.localVersion > 0) await outgoing(row.operation);
      // The kept losing revisions travel with the checkpoint, their blobs published under this writer so compaction of the original writer cannot take them.
      for (const item of index.kept) await outgoing(item.operation, item.blobs);
      const rowsOut = index.records.filter(row => row.operation.record === "envelope" || row.localVersion > 0 || row.operation.value === null), groups: { records: SyncOperation[]; lineage: Record<string, string[]>; kept: SyncKept[] }[] = [{ records: [], lineage: {}, kept: [] }]; let size = 0;
      const room = (length: number) => { if (size + length > 5 * 1024 * 1024) { groups.push({ records: [], lineage: {}, kept: [] }); size = 0; } size += length; };
      for (const row of rowsOut) { room(Buffer.byteLength(JSON.stringify(row))); groups.at(-1)!.records.push(row.operation); if (row.lineage.length) groups.at(-1)!.lineage[row.operation.id] = row.lineage; }
      for (const item of index.kept) { const head = { operation: item.operation, lineage: item.lineage ?? ancestry(item.operation, undefined, parents) }; room(Buffer.byteLength(JSON.stringify(head))); groups.at(-1)!.kept.push(head); }
      const checkpointId = randomUUID(), time = this.now(); for (let part = 1; part <= groups.length; part++) publications.push({ path: `writers/${writer(c)}/checkpoints/${c.sequence}-${checkpointId}-${part}-${groups.length}.vsync`, bytes: await sealSync(key, this.address(c, "checkpoint", c.sequence, checkpointId), { records: groups[part - 1].records, applied: index.applied, lineage: groups[part - 1].lineage, ...groups[part - 1].kept.length ? { kept: groups[part - 1].kept } : {}, time, part, parts: groups.length }) }); c.checkpoint = c.sequence; c.operations = 0;
    }
    if (dataset) publications.push({ path: "dataset.vsync", bytes: dataset });
    this.check(ticket); const snapshot: Snapshot = { index, rows: [...rowMap.values()], envelope: env, chunks: [...chunks.values()].filter(blob => liveChunks.has(blob.id)), state: c, publications, before: { rows, envelope: currentEnv } }; this.prepare(); const path = join(this.root, "outbox", c.index);
    try { await this.saveSnapshot(join(path, "snapshot"), snapshot, key, ticket); this.check(ticket); atomic(join(path, "state.json"), c); await this.finish(snapshot, key, ticket, previous); }
    catch (error) { if (this.cause(error) === "locked") try { fs.rmSync(path, { recursive: true, force: true }); } catch {} throw error; }
  }
  private async finish(snapshot: Snapshot, key: CryptoKey, ticket: number, previous: State | null) {
    const c = snapshot.state, path = join(this.root, "outbox", c.index), transport = this.transport(c), written: string[] = [], removed: Publication[] = []; this.check(ticket); const mark = this.touched;
    const currentRows = await this.vault.store.entries(), currentEnv = await this.vault.store.envelope(), plannedRows = new Map(snapshot.rows.map(row => [row.id.toLowerCase(), row])), currentChunks = new Map(snapshot.chunks.map(blob => [blob.id, blob]));
    // A later local write survives replay of an already sealed batch after a failed publication.
    for (const row of currentRows) if (!same(row, snapshot.before.rows.find(before => before.id === row.id))) { plannedRows.set(row.id.toLowerCase(), row); for (const chunkId of row.chunks) currentChunks.set(chunkId, { id: chunkId, sealed: await this.vault.store.getChunk(chunkId) }); const record = snapshot.index.records.find(item => item.operation.id === row.id); if (record) record.localVersion = 0; }
    for (const row of snapshot.before.rows) if (!currentRows.some(current => current.id === row.id)) plannedRows.delete(row.id.toLowerCase());
    if (!same(currentEnv, snapshot.before.envelope) && currentEnv.state) { snapshot.envelope = { state: currentEnv.state, version: currentEnv.version }; const record = snapshot.index.records.find(item => item.operation.id === "envelope"); if (record) record.localVersion = 0; }
    snapshot.rows = [...plannedRows.values()]; const claims = new Set(snapshot.rows.flatMap(row => row.chunks)); snapshot.chunks = [...currentChunks.values()].filter(blob => claims.has(blob.id));
    // A local write landing while the store is staged makes the staging fail in several ways (a file replaced or gone, a version ahead); any failure while the store changed under it is a restart, never a failure of its own.
    const stage = join(path, "store"); privateDirectory(stage);
    try {
    for (const name of fs.readdirSync(stage)) fs.unlinkSync(join(stage, name));
    // Store writes replace files by atomic rename, so editing the stage never changes its live hard links.
    // Linked in a bounded parallel pass, never synchronously: thousands of blocking links would hold the event loop and starve every local request.
    const names: string[] = []; if (currentEnv.state) names.push("envelope.json"); for (const row of currentRows) names.push(`entry-${row.id.toLowerCase()}.json`);
    for (const name of fs.readdirSync(join(this.home, "store"))) { const match = /^chunk-(.+)\.json$/.exec(name); if (match && syncPatterns.writer.test(match[1])) names.push(name); }
    // Every worker settles before the stage can be cleaned; a lock that cuts the pass stays the error, whatever else failed beside it.
    let broken = false; const linked = await Promise.allSettled(Array.from({ length: Math.min(16, names.length) }, async () => { try { for (let name = names.pop(); name && !broken; name = names.pop()) { this.check(ticket); const source = join(this.home, "store", name), stat = await lstat(source); if (!stat.isFile() || stat.isSymbolicLink()) throw new VaultError("invalid"); await hardlink(source, join(stage, name)); } } catch (error) { broken = true; throw error; } }));
    const cut = linked.filter((item): item is PromiseRejectedResult => item.status === "rejected"); if (cut.length) throw cut.find(item => this.cause(item.reason) === "locked")?.reason ?? cut[0].reason;
    await new FileVaultStore(stage).staged(async store => {
      let envelopeVersion = currentEnv.version; if (!currentEnv.state) envelopeVersion = (await store.create(snapshot.envelope.state)).version;
      while (envelopeVersion < snapshot.envelope.version) { this.check(ticket); envelopeVersion = (await store.replace(snapshot.envelope.state, envelopeVersion)).version; }
      if (envelopeVersion !== snapshot.envelope.version || !same((await store.envelope()).state, snapshot.envelope.state)) throw new VaultError("conflict");
      const ensure = async (blob: SyncBlob) => { try { if (!same(await store.getChunk(blob.id), blob.sealed)) throw new VaultError("conflict"); } catch (error) { if (!(error instanceof VaultError && error.code === "not_found")) throw error; this.check(ticket); await store.putChunk(blob.id, blob.sealed); } };
      for (const blob of snapshot.chunks) { this.check(ticket); await ensure(blob); }
      for (const row of currentRows) if (!snapshot.rows.some(next => next.id === row.id)) { this.check(ticket); await store.remove(row.id, row.version); }
      for (const row of snapshot.rows) {
        let expected = currentRows.find(before => before.id === row.id)?.version ?? 0; if (row.version < expected || row.version - expected > 10000) throw new VaultError("invalid");
        while (expected < row.version) { this.check(ticket); for (const chunkId of row.chunks) { const blob = snapshot.chunks.find(blob => blob.id === chunkId); if (!blob) throw new VaultError("invalid"); await ensure(blob); } expected = (await store.save(row.id, row.sealed, expected, row.chunks)).version; }
      }
    }); this.check(ticket);
    } catch (error) { this.check(ticket); if (this.cause(error) !== "locked") { await this.quiet(); if (this.touched !== mark) throw new ServiceError("sync_changed", 503); } throw error; }
    const keptFiles: { name: string; value: Sealed }[] = [];
    for (const kept of snapshot.index.kept) { const name = `${kept.operation.revision}.json`; if (!fs.existsSync(join(this.root, "kept", name))) keptFiles.push({ name, value: await encryptJson(key, { ...kept, blobs: [] }, `sync-kept:${c.datasetId}:${kept.operation.revision}`) }); this.check(ticket); for (const blob of kept.blobs) { const name = `${kept.operation.revision}-${blob.id}.json`; if (!fs.existsSync(join(this.root, "kept", name))) keptFiles.push({ name, value: await encryptJson(key, blob, `sync-kept-blob:${c.datasetId}:${kept.operation.revision}:${blob.id}`) }); this.check(ticket); } }
    try {
      for (const item of snapshot.publications) { this.check(ticket); if (await transport.write(item.path, item.bytes, item.path === "dataset.vsync" && previous === null)) written.push(item.path); this.check(ticket); }
      const garbage = snapshot.publications.some(item => item.path.startsWith(`writers/${writer(c)}/checkpoints/`)) ? await this.compact(c, snapshot.index, key, ticket) : [];
      for (const item of garbage) { this.check(ticket); await transport.remove(item.path); removed.push(item); this.check(ticket); }
      if (!same(currentEnv.state, snapshot.envelope.state)) { this.check(ticket); await this.disableHello(); }
      await this.saveSnapshot(join(this.root, "index", c.index), { ...snapshot, publications: [] }, key, ticket); this.check(ticket); atomic(join(this.root, "index", c.index, "versions.json"), { envelope: snapshot.index.records.find(row => row.operation.record === "envelope")?.localVersion ?? 0, rows: snapshot.index.records.filter(row => row.operation.record === "entry" && row.localVersion > 0).map(row => ({ id: row.operation.id, version: row.localVersion })) }); await this.quiet(); this.check(ticket); if (this.touched !== mark) throw new ServiceError("sync_changed", 503);
      // No async boundary exists between the final ticket check and the durable state pointer.
      this.logger("sync_pulse", { outcome: "allowed" }); atomic(join(this.root, "commit.json"), { next: c, previous: previous ?? this.switching }); const backup = join(this.root, "previous"), store = join(this.home, "store");
      fs.renameSync(store, backup);
      try { fs.renameSync(stage, store); for (const item of keptFiles) atomic(join(this.root, "kept", item.name), item.value); atomic(join(this.root, "state.json"), c); }
      catch (error) { if (fs.existsSync(store)) fs.rmSync(store, { recursive: true }); fs.renameSync(backup, store); fs.rmSync(join(this.root, "commit.json"), { force: true }); throw error; }
      this.config = c; this.failure = null;
    } catch (error) {
      for (const item of removed.reverse()) await transport.write(item.path, item.bytes);
      for (const name of written.reverse()) await transport.remove(name, name === "dataset.vsync" && previous === null);
      fs.rmSync(join(this.root, "index", c.index), { recursive: true, force: true }); throw error;
    }
    fs.rmSync(join(this.root, "previous"), { recursive: true }); fs.unlinkSync(join(this.root, "commit.json")); fs.rmSync(path, { recursive: true });
    fs.rmSync(join(this.root, "failure.json"), { force: true });
    const keptNames = new Set(snapshot.index.kept.flatMap(kept => [`${kept.operation.revision}.json`, ...kept.blobs.map(blob => `${kept.operation.revision}-${blob.id}.json`)]));
    for (const name of fs.readdirSync(join(this.root, "kept"))) if (!keptNames.has(name)) fs.unlinkSync(join(this.root, "kept", name));
    for (const name of fs.readdirSync(join(this.root, "index"))) if (syncPatterns.writer.test(name) && name !== c.index) fs.rmSync(join(this.root, "index", name), { recursive: true });
  }
  private async compact(c: State, index: Index, key: CryptoKey, ticket: number): Promise<Publication[]> {
    if (!c.checkpoint) return []; const transport = this.transport(c), prefix = `writers/${writer(c)}`, cutoff = this.now() - SYNC_COMPACT_MS, garbage: Publication[] = [];
    const referenced = new Set(index.records.flatMap(row => row.operation.record === "entry" && row.operation.value ? (row.operation.value as SyncEntry).chunks : []).concat(index.kept.flatMap(kept => kept.blobs.map(blob => blob.id))));
    const reference = (ops: SyncOperation[]) => { for (const op of ops) if (op.record === "entry" && op.value) for (const chunkId of (op.value as SyncEntry).chunks) referenced.add(chunkId); };
    for (const name of await transport.list(`${prefix}/batches`)) { const m = syncPatterns.batch.exec(name); if (!m) continue; const bytes = await transport.read(`${prefix}/batches/${name}`), batch = await openSync(key, this.address(c, "batch", Number(m[1]), m[2]), bytes) as SyncBatch; this.check(ticket); if (Number(m[1]) < c.checkpoint && batch.operations.every(op => op.time < cutoff)) garbage.push({ path: `${prefix}/batches/${name}`, bytes }); else reference(batch.operations); }
    for (const name of await transport.list(`${prefix}/checkpoints`)) { const m = syncPatterns.checkpoint.exec(name); if (!m) continue; const checkpoint = await openSync(key, this.address(c, "checkpoint", Number(m[1]), m[2]), await transport.read(`${prefix}/checkpoints/${name}`)) as SyncCheckpoint; this.check(ticket); reference([...checkpoint.records, ...(checkpoint.kept ?? []).map(item => item.operation)]); }
    for (const name of await transport.list(`${prefix}/blobs`)) { const m = syncPatterns.blob.exec(name); if (m && !referenced.has(m[1])) { garbage.push({ path: `${prefix}/blobs/${name}`, bytes: await transport.read(`${prefix}/blobs/${name}`, SYNC_BLOB_CAP) }); this.check(ticket); } } return garbage;
  }
  async conflicts(): Promise<SyncConflict[]> {
    const c = this.config; if (!c) throw new ServiceError("sync_unconfigured"); const ticket = this.vault.memory.ticket(), key = this.check(ticket), index = await this.current(c, key), result: SyncConflict[] = [];
    for (const kept of index.kept) { const entry = kept.entry ? validateEntry(await decryptJson(key, kept.entry, `entry:${kept.operation.id}`)) : null; result.push({ id: kept.operation.revision, kind: entry?.kind ?? null, title: entry?.title ?? "", deviceId: kept.operation.deviceId, time: new Date(kept.operation.time).toISOString(), deleted: kept.operation.value === null }); } this.check(ticket); return result;
  }
  async resolveConflict(conflictId: string, restore: boolean) {
    id(conflictId); const c = this.config; if (!c) throw new ServiceError("sync_unconfigured"); const ticket = this.vault.memory.ticket(), key = this.check(ticket), snapshot = await this.readSnapshot(join(this.root, "index", c.index), c, key), kept = snapshot.index.kept.find(item => item.operation.revision === conflictId); if (!kept) throw new VaultError("not_found");
    const rows = await this.vault.store.entries(), envelope = await this.vault.store.envelope(), chunks = new Map<string, SyncBlob>(); if (!envelope.state) throw new VaultError("not_found");
    for (const row of rows) for (const chunkId of row.chunks) if (!chunks.has(chunkId)) chunks.set(chunkId, { id: chunkId, sealed: await this.vault.store.getChunk(chunkId) });
    snapshot.before = { rows, envelope }; snapshot.rows = structuredClone(rows); snapshot.envelope = { state: envelope.state, version: envelope.version };
    if (restore) {
      const op = kept.operation, before = rows.find(row => row.id === op.id);
      if (op.record === "envelope") snapshot.envelope = { state: stateInput(op.value), version: envelope.version + 1 };
      else if (op.value === null) snapshot.rows = snapshot.rows.filter(row => row.id !== op.id);
      else {
        const entry = await this.validate(op, key); for (const blob of kept.blobs) { const old = chunks.get(blob.id); if (old && !same(old, blob)) throw new VaultError("conflict"); chunks.set(blob.id, blob); }
        if (entry?.kind === "env") for (const row of rows) { const other = validateEntry(await decryptJson(key, row.sealed, `entry:${row.id}`)); if (other.id !== entry.id && other.kind === "env" && other.title === entry.title) snapshot.rows = snapshot.rows.filter(item => item.id !== row.id); }
        const value = op.value as SyncEntry; snapshot.rows = snapshot.rows.filter(row => row.id !== op.id); snapshot.rows.push({ id: op.id, version: (before?.version ?? 0) + 1, sealed: value.sealed, chunks: value.chunks });
      }
    }
    snapshot.index.kept = snapshot.index.kept.filter(item => item !== kept); snapshot.index.dismissed = [...snapshot.index.dismissed ?? [], conflictId].slice(-DISMISSED_LIMIT); snapshot.state = { ...c, index: randomUUID(), conflicts: snapshot.index.kept.length }; snapshot.publications = [];
    const claims = new Set(snapshot.rows.flatMap(row => row.chunks)); snapshot.chunks = [...chunks.values()].filter(blob => claims.has(blob.id)); this.check(ticket);
    const path = join(this.root, "outbox", snapshot.state.index);
    try { await this.saveSnapshot(join(path, "snapshot"), snapshot, key, ticket); this.check(ticket); atomic(join(path, "state.json"), snapshot.state); await this.finish(snapshot, key, ticket, c); }
    catch (error) { if (this.cause(error) === "locked") try { fs.rmSync(path, { recursive: true, force: true }); } catch {} throw error; } return { ok: true as const };
  }
  async leave(remove: boolean) { const c = this.config; if (!c) throw new ServiceError("sync_unconfigured"); this.prepare(); if (remove) { if (c.binding !== binding(this.home)) throw new VaultError("conflict"); await this.transport(c).leave(); } if (c.origin === "quantum") for (const name of ["quantum-setup.json", "quantum-switch.json"]) fs.rmSync(join(this.root, name), { force: true }); fs.rmSync(join(this.root, "state.json"), { force: true }); fs.rmSync(join(this.root, "outbox"), { recursive: true, force: true }); fs.rmSync(join(this.root, "failure.json"), { force: true }); this.prepared = false; this.config = null; this.failure = null; return { ok: true as const }; }
}
