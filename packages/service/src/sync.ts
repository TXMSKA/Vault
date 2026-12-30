import fs from "node:fs";
import { FolderTransport } from "./folder-transport.ts";
import { link as hardlink, lstat } from "node:fs/promises";
import { join, resolve, isAbsolute, dirname } from "node:path";
import { hostname } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { decrypt, decryptJson, encryptJson, unlock, hashProof, sealed, shape, stateInput, chunkIds, id, syncDataset, syncOperation, syncApplied, syncNumber, syncPatterns, syncWinner, sealSync, openSync, VaultError, FileVaultStore, SYNC_PACKAGE_CAP, SYNC_BLOB_CAP, SYNC_FILE_LIMIT, SYNC_WRITER_LIMIT, SYNC_CALL_MS, SYNC_CHECKPOINT_OPS, SYNC_TOMBSTONE_MS, SYNC_COMPACT_MS, SYNC_LINEAGE } from "vault-core";
import type { SyncAddress, SyncKept, SyncOperation, SyncSettings, SyncEntry, SyncCheckpoint, SyncBatch, SyncBlob, VaultState, StoredEntry, Sealed, Entry, VaultLogger } from "vault-core";
import type { AccountView, LocalOperation, LocalView, SyncStatus, SyncConflict } from "../../client/src/types.ts";
import { privateDirectory } from "../../client/src/private.ts";
import { validateEntry } from "./vault.ts";
import { isSyncedValue } from "./settings.ts";
import type { Settings } from "./settings.ts";
import type { Vault } from "./vault.ts";
import { ServiceError, object, text } from "./errors.ts";
import { copyProblem, eraseRevision, QuantumAuth, QuantumTransport, quantumUrl } from "./quantum.ts";
import type { CopyBinding, CopyEraseOptions } from "./quantum.ts";
import { createDirectory, descriptor, directoryIdentity, folderIdentity, inspectFolder, listDirectory, localError, localPath, namespace, samePath, sharedMarker, validIdentity } from "./local-path.ts";
import type { FolderIdentity } from "./local-path.ts";
import { flushDirectory, Local, localState, verifyFolderPackage, writeLocalRecord } from "./local.ts";
import type { MoveDestination, OldFolder } from "./local.ts";
import { PairTransport, places } from "./pair-transport.ts";
import type { Place } from "./pair-transport.ts";
import { catchUp } from "./catch-up.ts";
import { OWED_LIMIT, relayable } from "./relay.ts";
import type { Owed } from "./relay.ts";
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const entryDigest = ({ sealed, chunks }: SyncEntry) => createHash("sha256").update(sealed.iv).update(sealed.data).update(JSON.stringify(chunks)).digest("hex");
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
export { FolderTransport } from "./folder-transport.ts";
export interface SyncTransport {
  list(name: string, allowMissingRoot?: boolean): Promise<string[]>;
  read(name: string, cap?: number): Promise<string>;
  write(name: string, bytes: string, dataset?: boolean): Promise<boolean>;
  remove(name: string, dataset?: boolean): Promise<void>;
}
// lineage: the revisions the record descends from, nearest first; a checkpoint carries it so a recovering computer can tell an ancestor from a concurrent edit.
type RecordRow = { operation: SyncOperation; localVersion: number; lineage: string[] };
// lineage: the revisions a kept loser descends from, so a checkpoint can tell a recovering computer which kept heads are only ancestors of others.
type Kept = { operation: SyncOperation; lineage?: string[]; entry: Sealed | null; blobs: SyncBlob[] };
// dismissed: the latest revisions this computer restored or dismissed, so recovery never brings one back as a conflict.
// seen: the revisions this computer applied, kept or made, newest last, so an operation relayed after its record moved on is not taken for a conflict. owed: operations new here that only one destination holds.
type Index = { records: RecordRow[]; applied: Record<string, number>; kept: Kept[]; dismissed?: string[]; seen?: string[]; owed?: Owed[] };
const DISMISSED_LIMIT = 1024, SEEN_LIMIT = 10000, WALK_LIMIT = 256;
type State = { format: 2; origin: "folder" | "quantum"; quantum: { api: string; site: string; account: string; accountId?: string } | null; remoteId?: string; copy?: CopyBinding; cursor?: number; due?: true; folder: string; local?: FolderIdentity; shared?: boolean; datasetId: string; deviceId: string; generationId: string; binding: string; sequence: number; operations: number; checkpoint: number; index: string; lastSynced: string | null; failure: { writer: string | null; cause: string } | null; computers: string[]; conflicts: number };
const remoteId = (state: State) => state.remoteId ?? state.datasetId;
type Candidate = { source: { deviceId: string; generationId: string }; time: number; records: SyncOperation[]; lineage: Record<string, string[]>; kept: SyncKept[]; applied: Record<string, number> };
type Head = { op: SyncOperation; lineage: string[]; blobs: SyncBlob[] };
type AcceptanceFlow = { id: string; manager: string; accountId: string; account: string; api: string; site: string; revision: number; ids: string[]; nextPollAt: number; deadline: number; inflight: Promise<void> | null; controller: AbortController | null; ended: AbortController; waiters: number; failures: number; result: "open" | "done" | "cancelled" | "expired" | "signin" };
type Publication = { path: string; bytes: string };
type Snapshot = { index: Index; rows: StoredEntry[]; envelope: { state: VaultState; version: number }; chunks: SyncBlob[]; state: State; publications: Publication[]; before: { rows: StoredEntry[]; envelope: { state: VaultState | null; version: number } } };
const emptyIndex = (): Index => ({ records: [], applied: {}, kept: [] });
function state(value: unknown): State {
  const legacy = (value as { format?: unknown })?.format === 1, keys = "binding,checkpoint,computers,conflicts,datasetId,deviceId,failure,folder,format,generationId,index,lastSynced,operations,sequence";
  const optional = ["copy", "cursor", "due", "local", "remoteId", "shared"].filter(key => value && typeof value === "object" && Object.hasOwn(value, key));
  const source = object(value, legacy ? keys : [keys, "origin", "quantum", ...optional].join(",").split(",").sort().join()), v = (legacy ? { ...source, format: 2, origin: "folder", quantum: null } : source) as unknown as State;
  if (v.format !== 2 || !["folder", "quantum"].includes(v.origin) || !/^[0-9a-f]{64}$/.test(v.binding) || v.lastSynced !== null && !Number.isFinite(Date.parse(text(v.lastSynced, 64)))) throw new VaultError("invalid");
  if (v.origin === "folder") { if (!isAbsolute(text(v.folder, 4096)) || v.quantum !== null) throw new VaultError("invalid"); }
  else { if (v.folder !== "" && !isAbsolute(text(v.folder, 4096))) throw new VaultError("invalid"); const q = object(v.quantum, v.quantum && Object.hasOwn(v.quantum, "accountId") ? "account,accountId,api,site" : "account,api,site"); quantumUrl(q.api); quantumUrl(q.site); if (!text(q.account, 320) || q.accountId !== undefined && !text(q.accountId, 255)) throw new VaultError("invalid"); }
  if (v.local !== undefined) { object(v.local, "dataset,descriptor,directory"); if (v.origin !== "folder" && !v.folder || !validIdentity(v.local.directory) || !validIdentity(v.local.dataset) || !/^[a-f0-9]{64}$/.test(v.local.descriptor)) throw new VaultError("invalid"); }
  if (v.shared !== undefined && (v.origin !== "folder" && !v.folder || typeof v.shared !== "boolean")) throw new VaultError("invalid");
  if (v.cursor !== undefined) syncNumber(v.cursor);
  if (v.remoteId !== undefined) { if (v.origin !== "quantum") throw new VaultError("invalid"); id(v.remoteId); }
  if (v.copy !== undefined) {
    object(v.copy, "copyId,eraseRevision,id");
    if (v.origin !== "quantum" || v.copy.id !== remoteId(v)) throw new VaultError("invalid");
    id(v.copy.copyId); eraseRevision(v.copy.eraseRevision);
  }
  if (v.due !== undefined && v.due !== true) throw new VaultError("invalid");
  [v.datasetId, v.deviceId, v.generationId, v.index].forEach(id); [v.sequence, v.operations, v.checkpoint].forEach(n => syncNumber(n));
  if (!Array.isArray(v.computers) || v.computers.length > SYNC_WRITER_LIMIT) throw new VaultError("invalid"); v.computers.forEach(id); syncNumber(v.conflicts);
  if (v.failure !== null) { object(v.failure, "cause,writer"); text(v.failure.cause, 80); if (v.failure.writer !== null) { const pair = v.failure.writer.split("/"); if (pair.length !== 2) throw new VaultError("invalid"); pair.forEach(id); } } return v;
}
const keptKeys = (value: unknown) => value && typeof value === "object" && Object.hasOwn(value, "lineage") ? "blobs,entry,lineage,operation" : "blobs,entry,operation";
function indexInput(value: unknown): Index {
  const v = object(value, ["applied", "kept", "records", ...["dismissed", "owed", "seen"].filter(name => value && typeof value === "object" && Object.hasOwn(value, name))].sort().join()) as unknown as Index; syncApplied(v.applied); if (v.dismissed !== undefined && (!Array.isArray(v.dismissed) || v.dismissed.length > DISMISSED_LIMIT)) throw new VaultError("invalid"); v.dismissed?.forEach(id);
  if (v.seen !== undefined && (!Array.isArray(v.seen) || v.seen.length > SEEN_LIMIT)) throw new VaultError("invalid"); v.seen?.forEach(id);
  if (v.owed !== undefined) { if (!Array.isArray(v.owed) || v.owed.length > 2 * OWED_LIMIT) throw new VaultError("invalid"); for (const item of v.owed) { object(item, "operation,path"); syncOperation(item.operation); text(item.path, 512); } }
  if (!Array.isArray(v.records) || v.records.length > 10000 || !Array.isArray(v.kept) || v.kept.length > 10000) throw new VaultError("limited");
  for (const row of v.records) { object(row, row && typeof row === "object" && Object.hasOwn(row, "lineage") ? "lineage,localVersion,operation" : "localVersion,operation"); syncOperation(row.operation); syncNumber(row.localVersion); row.lineage ??= row.operation.base ? [row.operation.base] : []; if (!Array.isArray(row.lineage) || row.lineage.length > SYNC_LINEAGE) throw new VaultError("invalid"); row.lineage.forEach(id); }
  if (new Set(v.records.map(row => row.operation.id.toLowerCase())).size !== v.records.length) throw new VaultError("invalid");
  for (const kept of v.kept) { object(kept, keptKeys(kept)); syncOperation(kept.operation); if (kept.lineage !== undefined && (!Array.isArray(kept.lineage) || kept.lineage.length > SYNC_LINEAGE)) throw new VaultError("invalid"); kept.lineage?.forEach(id); if (kept.entry !== null) sealed(kept.entry, 220000); if (!Array.isArray(kept.blobs) || kept.blobs.length > 2560) throw new VaultError("invalid"); for (const blob of kept.blobs) { shape(blob, "id,sealed"); id(blob.id); sealed(blob.sealed, 32784); } } return v;
}
function deriveSeen(index: Index): string[] {
  const result = new Set<string>(index.dismissed ?? []);
  for (const row of index.records) { result.add(row.operation.revision); row.lineage.forEach(revision => result.add(revision)); }
  for (const item of index.kept) { result.add(item.operation.revision); item.lineage?.forEach(revision => result.add(revision)); }
  return [...result];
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
  let observed: State | null = null;
  try { observed = state(localRead(join(root, "state.json"), 16384)); } catch (error) { if (!missing(error)) throw error; }
  const committed = observed?.index === next.index;
  if (!committed && observed && observed.index !== previous?.index) throw new ServiceError("sync_state", 503);
  if (!committed && fs.existsSync(backup)) { if (fs.existsSync(store)) fs.rmSync(store, { recursive: true }); fs.renameSync(backup, store); }
  if (!committed) { if (previous) atomic(join(root, "state.json"), previous); else fs.rmSync(join(root, "state.json"), { force: true }); }
  if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true }); fs.unlinkSync(journal);
}
export class Sync {
  readonly quantum: QuantumAuth;
  private local: Local;
  private moving: MoveDestination & { index: string; deviceId: string; mark: number; authorize: () => void; frontier?: string } | null = null;
  private joining: { ticket: number; key: CryptoKey } | null = null;
  private accountCache: { revision: number; boot: Awaited<ReturnType<QuantumAuth["bootstrap"]>> } | null = null;
  private localIssue: string | null = null;
  private home: string; private vault: Vault; private now: () => number; private disableHello: () => Promise<void>; private logger: VaultLogger;
  private config: State | null = null; private failure: State["failure"] = null; private joinFailures = { count: 0, until: 0 }; private root: string; private prepared = false;
  private storage: { at: number; value: SyncStatus["storage"] } | null = null; private access: Awaited<ReturnType<QuantumAuth["bootstrap"]>> | null = null;
  private language: () => string = () => "en"; private savedBlock: { accountId: string | null; api: string; site: string; revision: number; ids: string[] } | null = null; private flows = new Map<string, AcceptanceFlow>();
  // Per round: what a destination failed and which ones to leave out; both survive the restart a mid-round failure asks for.
  private pair: PairTransport | null = null; private roundOut = new Set<Place>(); private roundProblems = new Map<Place, unknown>(); private owedAt = new Map<string, number>();
  private numbered = false; private leveled = false; private settled = false; private again = false; private adding: "fresh" | "reconcile" | null = null;
  /** The person's choices, published and taken with every round; without it nothing of them syncs. */
  choices?: Pick<Settings, "records" | "adopt" | "forget">;
  /** While this computer leaves: a round takes its own record out and takes nothing in. */
  private retiring = false;
  /** What each destination last did, apart from the other. */
  readonly destinations: Record<Place, { problem: string | null; success: string | null }> = { folder: { problem: null, success: null }, cosmic: { problem: null, success: null } };
  private savedDestinations = "";
  private saveDestinations() { const text = JSON.stringify(this.destinations); if (text === this.savedDestinations) return; try { this.prepare(); atomic(join(this.root, "destinations.json"), this.destinations); this.savedDestinations = text; } catch { /* Health is only a report; the next round writes it again. */ } }
  private loadDestinations() {
    try {
      const saved = object(localRead(join(this.root, "destinations.json"), 4096), "cosmic,folder");
      for (const place of places) { const v = object(saved[place], "problem,success"); if (v.problem !== null) text(v.problem, 80); if (v.success !== null && !Number.isFinite(Date.parse(text(v.success, 64)))) throw new VaultError("invalid"); this.destinations[place] = { problem: v.problem as string | null, success: v.success as string | null }; }
      this.savedDestinations = JSON.stringify(this.destinations);
    } catch (error) { if (!missing(error) && !(error instanceof SyntaxError) && !(error instanceof VaultError)) throw error; }
  }
  /** A problem of Cosmic found outside a round; it belongs to Cosmic only when a folder is in use too. */
  private noteCosmic(cause: string | null) { if (this.config?.origin === "quantum" && this.config.folder) { this.destinations.cosmic.problem = cause; this.saveDestinations(); } }
  onResume: () => void = () => {};
  constructor(home: string, vault: Vault, now: () => number, disableHello: () => Promise<void>, logger: VaultLogger, language?: () => string) { this.home = home; this.vault = vault; this.now = now; this.disableHello = disableHello; this.logger = logger; this.language = language ?? (() => "en"); this.root = join(home, "sync"); this.local = new Local(this.root, now); this.quantum = new QuantumAuth(home, this.language); }
  async load() { await this.quantum.load(); try { this.config = state(localRead(join(this.root, "state.json"), 16384)); } catch (error) { if (!missing(error)) throw new ServiceError("sync_state", 503); } this.local.load(this.config?.index ?? null); this.loadDestinations(); try { const failure = object(localRead(join(this.root, "failure.json"), 4096), "cause,writer"); text(failure.cause, 80); if (failure.writer !== null) { const pair = text(failure.writer, 80).split("/"); if (pair.length !== 2) throw new VaultError("invalid"); pair.forEach(id); } this.failure = failure as State["failure"]; } catch (error) { if (!missing(error)) throw new ServiceError("sync_state", 503); } }
  private check(ticket: number) { if (this.joining?.ticket === ticket && this.vault.memory.current(ticket)) return this.joining.key; return this.vault.memory.get(ticket); }
  private prepare() { if (this.prepared) return; for (const name of ["", "index", "outbox", "kept"]) privateDirectory(join(this.root, name)); this.prepared = true; }
  // A package of this writer's directory above the state's sequence that no pending snapshot knows was published by a round or move that stopped before it committed. Another computer may have read it, so its sequence is never used again: the writer goes on in a new generation.
  private async ahead(c: State, pending: Snapshot[]): Promise<boolean> {
    const known = new Set(pending.flatMap(snapshot => snapshot.publications.map(item => item.path))), transport = this.transport(c);
    for (const [category, pattern] of [["batches", syncPatterns.batch], ["envelopes", syncPatterns.batch], ["checkpoints", syncPatterns.checkpoint]] as const)
      for (const name of await transport.list(`writers/${writer(c)}/${category}`)) { const m = pattern.exec(name); if (m && Number(m[1]) > c.sequence && !known.has(`writers/${writer(c)}/${category}/${name}`)) return true; }
    return false;
  }
  // What a move or setup that stopped left in the outbox, after a round settled everything pending. Packages of a generation that is not the current one are withdrawn where they can be reached, never the descriptor, and the snapshot goes.
  private async abandon(key: CryptoKey) {
    const outbox = join(this.root, "outbox"), current = this.config; if (!current || !fs.existsSync(outbox)) return;
    for (const name of fs.readdirSync(outbox).filter(name => syncPatterns.writer.test(name))) {
      const path = join(outbox, name);
      try {
        const header = state(localRead(join(path, "state.json"), 16384));
        if (header.index !== current.index && writer(header) !== writer(current)) {
          const targets: SyncTransport[] = [];
          if (header.folder) targets.push(new FolderTransport(join(header.folder, namespace, header.datasetId), writer(header), header.local ? { path: header.folder, directory: header.local.directory, dataset: header.local.dataset } : undefined));
          if (header.origin === "quantum") { try { targets.push(this.cosmicTransport(header)); } catch { /* Cosmic is out of reach; the packages stay. */ } }
          for (const item of (await this.readSnapshot(join(path, "snapshot"), header, key)).publications) if (item.path !== "dataset.vsync") for (const target of targets) { try { await target.remove(item.path); } catch { /* Best effort. */ } }
        }
      } catch { /* A snapshot that cannot be read has nothing to withdraw. */ }
      fs.rmSync(path, { recursive: true, force: true });
    }
  }
  private async pending(key: CryptoKey, origin?: State["origin"], adding = false) {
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
      if (origin && header.origin !== origin || this.config && (adding ? header.datasetId !== this.config.datasetId : header.origin !== this.config.origin || header.folder !== this.config.folder || header.datasetId !== this.config.datasetId)) continue;
      if (this.config?.index === header.index) { fs.rmSync(path, { recursive: true, force: true }); continue; }
      try {
        const snapshot = await this.readSnapshot(join(path, "snapshot"), header, key), c = this.config;
        // A move that stopped before its commit leaves packages for a sequence this writer already used; replaying them would publish a second package under it.
        if (c && !adding && (header.deviceId !== c.deviceId || header.generationId !== c.generationId || snapshot.publications.length && header.sequence <= c.sequence)) { fs.rmSync(path, { recursive: true, force: true }); continue; }
        result.push(snapshot);
      }
      catch (error) { if (!missing(error)) throw error; fs.rmSync(path, { recursive: true, force: true }); }
    }
    if (result.length > 1) throw new VaultError("invalid"); return result;
  }
  private transport(c: State): SyncTransport { return c.origin === "quantum" && c.folder ? this.dual(c) : c.origin === "folder" ? this.folderTransport(c) : this.cosmicTransport(c); }
  private folderTransport(c: State): FolderTransport { const move = this.moving?.deviceId === c.deviceId ? this.moving : null; return new FolderTransport(move?.root ?? join(c.folder, namespace, c.datasetId), writer(c), move ? { path: c.folder, directory: move.directory, dataset: move.dataset } : c.local ? { path: c.folder, directory: c.local.directory, dataset: c.local.dataset } : undefined); }
  private copyFence: { id: string; code: string } | null | undefined;
  private copyStop(c: State) {
    if (c.origin !== "quantum") return null;
    if (this.copyFence === undefined) {
      try {
        const record = object(localRead(join(this.root, "copy-stop.json"), 4096), "code,id");
        if (!copyProblem(record.code)) throw new VaultError("invalid");
        this.copyFence = { id: id(record.id), code: record.code };
      } catch (error) { this.copyFence = missing(error) ? null : { id: remoteId(c), code: "copy_mismatch" }; }
    }
    return this.copyFence?.id === remoteId(c) ? this.copyFence.code : null;
  }
  private clearCopyStop() { fs.rmSync(join(this.root, "copy-stop.json"), { force: true }); this.copyFence = null; }
  private checkCopyStop(c: State) {
    const stopped = this.copyStop(c);
    if (stopped) throw new ServiceError(stopped, stopped === "copy_mismatch" ? 412 : stopped === "dataset_erased" ? 410 : 409);
  }
  private cosmicTransport(c: State): QuantumTransport {
    const q = this.quantum.identity();
    if (q.api !== c.quantum!.api || q.site !== c.quantum!.site || (c.quantum!.accountId ? q.accountId !== c.quantum!.accountId : q.account !== c.quantum!.account) || q.deviceId !== c.deviceId) throw new ServiceError("sync_signin_required", 401);
    if (q.accountId && (c.quantum!.accountId !== q.accountId || c.quantum!.account !== q.account)) {
      c.quantum = { ...c.quantum!, accountId: q.accountId, account: q.account };
      if (this.config?.index === c.index) { this.config.quantum = c.quantum; atomic(join(this.root, "state.json"), this.config); }
    }
    const active = () => this.config?.origin === "quantum" && this.config.deviceId === c.deviceId && remoteId(this.config) === remoteId(c) && sameAccount(this.config.quantum!, c.quantum!) ? this.config : null;
    return new QuantumTransport(this.quantum, q.api, remoteId(c), writer(c), {
      read: () => active()?.copy ?? c.copy,
      existing: () => active() !== null,
      save: copy => {
        const running = active();
        if (running?.copy && (running.copy.copyId !== copy.copyId || BigInt(running.copy.eraseRevision) > BigInt(copy.eraseRevision))) throw new ServiceError("copy_mismatch", 412);
        if (running && !same(running.copy, copy)) { running.copy = copy; writeLocalRecord(join(this.root, "state.json"), running); }
        c.copy = copy;
      },
      stopped: () => this.copyStop(c),
      stop: code => {
        if (!active()) return;
        const fence = { id: remoteId(c), code };
        this.copyFence = fence;
        writeLocalRecord(join(this.root, "copy-stop.json"), fence);
        this.noteCosmic(code);
      },
    });
  }
  // The folder and Cosmic of a computer that uses both. One pair lives for a round, so what a destination failed stays failed until the round ends.
  private dual(c: State): PairTransport {
    const move = this.moving?.deviceId === c.deviceId ? this.moving : null, key = `${c.folder}|${remoteId(c)}|${writer(c)}|${move?.root ?? ""}`;
    if (this.pair?.key === key) return this.pair;
    const parts: Record<Place, SyncTransport | null> = { folder: this.folderTransport(c), cosmic: null };
    try { parts.cosmic = this.cosmicTransport(c); } catch (error) { this.roundProblems.set("cosmic", error); }
    return this.pair = new PairTransport(key, parts, this.roundOut, this.roundProblems, new Set<Place>(this.access?.managedSync === false ? ["cosmic"] : []), `writers/${writer(c)}/`, (path, bytes) => this.authentic(c, path, bytes));
  }
  private async authentic(c: State, path: string, bytes: string): Promise<boolean> {
    const m = /^writers\/[^/]+\/[^/]+\/(batches|checkpoints|envelopes|blobs)\/(.+)$/.exec(path); if (!m) return false;
    const blob = m[1] === "blobs", type = blob ? "blob" : m[1] === "checkpoints" ? "checkpoint" : m[1] === "envelopes" ? "envelope" : "batch", match = (blob ? syncPatterns.blob : m[1] === "checkpoints" ? syncPatterns.checkpoint : syncPatterns.batch).exec(m[2]); if (!match) return false;
    try {
      const key = this.check(this.vault.memory.ticket()); let sealedBytes = bytes;
      if (type === "envelope") { const { format, version, sealed } = JSON.parse(bytes); sealedBytes = JSON.stringify({ format, version, sealed }); }
      await openSync(key, this.address(c, type, blob ? 0 : Number(match[1]), match[blob ? 1 : 2]), sealedBytes); return true;
    } catch { return false; }
  }
  private address(c: State, type: SyncAddress["type"], sequence: number, packageId: string, source = c): SyncAddress { return { datasetId: c.datasetId, deviceId: source.deviceId, generationId: source.generationId, type, sequence, packageId }; }
  private async saveSnapshot(path: string, snapshot: Snapshot, key: CryptoKey, ticket: number) {
    privateDirectory(path); let part = 0;
    const write = async (section: string, items: unknown[]) => { const value = await encryptJson(key, { section, items }, `sync-local:${snapshot.state.datasetId}:${snapshot.state.index}:${part}`); this.check(ticket); atomic(join(path, `${part++}.json`), value); };
    await write("meta", [{ state: snapshot.state, envelope: snapshot.envelope, beforeEnvelope: snapshot.before.envelope, applied: snapshot.index.applied, ...snapshot.index.dismissed?.length ? { dismissed: snapshot.index.dismissed } : {}, ...snapshot.index.owed?.length ? { owed: snapshot.index.owed } : {}, ...snapshot.index.seen?.length ? { seen: snapshot.index.seen } : {} }]);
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
      if (section === "meta") { if (meta || items.length !== 1) throw new VaultError("invalid"); meta = true; const v = object(items[0], ["applied", "beforeEnvelope", "envelope", "state", ...["dismissed", "owed", "seen"].filter(name => items[0] && typeof items[0] === "object" && Object.hasOwn(items[0], name))].sort().join()); snapshot.state = state(v.state); if (snapshot.state.index !== c.index || snapshot.state.datasetId !== c.datasetId) throw new VaultError("invalid"); snapshot.index.applied = syncApplied(v.applied); if (v.dismissed !== undefined) snapshot.index.dismissed = v.dismissed as string[]; if (v.owed !== undefined) snapshot.index.owed = v.owed as Owed[]; if (v.seen !== undefined) snapshot.index.seen = v.seen as string[]; snapshot.envelope = v.envelope as Snapshot["envelope"]; snapshot.before.envelope = v.beforeEnvelope as Snapshot["before"]["envelope"]; }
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
        const batch = (await this.good(c, key, `writers/${sourceId}/batches/${name}`, this.address(c, "batch", sequence, match![2], source as State))).value as SyncBatch;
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
  private async localFrontier(c: State) {
    const transport = this.transport(c), digest = createHash("sha256");
    for (const source of await this.writers(c)) {
      if (source.deviceId === c.deviceId) continue;
      const prefix = `writers/${writer(source)}`;
      digest.update(JSON.stringify([prefix, await transport.list(`${prefix}/batches`), await transport.list(`${prefix}/checkpoints`)]));
    }
    return digest.digest("hex");
  }
  private async validate(op: SyncOperation, key: CryptoKey): Promise<Entry | null> {
    syncOperation(op);
    if (op.record === "settings" && op.value && !isSyncedValue(op.id, await this.openChoice(op, key))) throw new VaultError("invalid");
    if (op.record !== "entry" || op.value === null) return null; const value = op.value as SyncEntry, entry = validateEntry(await decryptJson(key, value.sealed, `entry:${op.id}`));
    if (entry.id !== op.id || [...value.chunks].map(id => id.toLowerCase()).sort().join() !== entry.files.flatMap(file => file.chunks).map(id => id.toLowerCase()).sort().join()) throw new VaultError("invalid"); return entry;
  }
  private openChoice(op: SyncOperation, key: CryptoKey): Promise<unknown> { return decryptJson(key, (op.value as SyncSettings).sealed, `settings:${op.id}`); }
  /** The records the sync now holds become this computer's choices. */
  private async adopt(index: Index, key: CryptoKey) {
    if (!this.choices || this.retiring) return;
    const rows = [];
    for (const { operation: op } of index.records) if (op.record === "settings") rows.push({ id: op.id, time: op.time, value: op.value ? await this.openChoice(op, key) : null });
    // A choice that cannot be written here is taken again with the next round.
    try { await this.choices.adopt(rows); } catch {}
  }
  private async blobs(c: State, source: { deviceId: string; generationId: string }, op: SyncOperation, key: CryptoKey): Promise<SyncBlob[]> {
    if (op.record !== "entry" || !op.value) return []; const result = [];
    for (const chunkId of (op.value as SyncEntry).chunks) { const blob = (await this.good(c, key, `writers/${writer(source)}/blobs/${chunkId}.vsync`, this.address(c, "blob", 0, chunkId, source as State), SYNC_BLOB_CAP)).value as SyncBlob;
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
          for (const name of names) { const m = syncPatterns.checkpoint.exec(name)!, value = (await this.good(c, key, `writers/${writer(source)}/checkpoints/${name}`, this.address(c, "checkpoint", Number(m[1]), m[2], source as State))).value as SyncCheckpoint;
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
    const known = withKept && candidate.kept.length ? new Set([...(await this.writers(c)).map(source => source.deviceId), ...Object.keys(candidate.applied).map(source => source.split("/")[0]), c.deviceId]) : new Set<string>();
    if (withKept) for (const item of candidate.kept) { if (!known.has(item.operation.deviceId)) throw new VaultError("invalid"); await this.validate(item.operation, key); heads.push({ op: item.operation, lineage: item.lineage, blobs: item.operation.value ? await this.findBlobs(c, item.operation, key, candidate.source) : [] }); }
    return { heads, index: { records: candidate.records.map(operation => ({ operation, localVersion: 0, lineage: candidate.lineage[operation.id] ?? (operation.base ? [operation.base] : []) })), applied: candidate.applied, kept: [] }, blobs };
  }
  private async checkpoint(c: State, key: CryptoKey, withKept = false): Promise<{ index: Index; blobs: SyncBlob[]; heads: Head[] }> {
    const found = await this.checkpoints(c, key); let error = found.error;
    for (const candidate of found.candidates) { try { return await this.usable(c, key, candidate, withKept); } catch (failure) { if (!unusable(failure)) throw failure; error ??= failure; } }
    throw error ?? new ServiceError("sync_checkpoint", 503);
  }
  // The first copy of a package that authenticates. With two destinations a damaged copy in one does not stop a round while the other is good.
  private async good(c: State, key: CryptoKey, path: string, address: SyncAddress, cap?: number): Promise<{ bytes: string; value: Awaited<ReturnType<typeof openSync>> }> {
    const transport = this.transport(c); if (!(transport instanceof PairTransport)) { const bytes = await transport.read(path, cap); return { bytes, value: await openSync(key, address, bytes) }; }
    let failure: unknown;
    for await (const bytes of transport.copies(path, cap, error => { failure ??= error; })) { try { return { bytes, value: await openSync(key, address, bytes) }; } catch (error) { if (!unusable(error)) throw error; failure ??= error; } }
    throw failure ?? Object.assign(new Error("missing"), { code: "ENOENT" });
  }
  // The newest complete checkpoint of a writer, as a sequence number; parts that are not all there do not count.
  private async newest(c: State, sourceId: string): Promise<number> {
    const groups = new Map<string, { sequence: number; parts: number; seen: Set<number> }>();
    for (const name of await this.transport(c).list(`writers/${sourceId}/checkpoints`)) { const m = syncPatterns.checkpoint.exec(name); if (!m) continue; const group = groups.get(`${m[1]}-${m[2]}`) ?? { sequence: Number(m[1]), parts: Number(m[4]), seen: new Set<number>() }; group.seen.add(Number(m[3])); groups.set(`${m[1]}-${m[2]}`, group); }
    return Math.max(0, ...[...groups.values()].filter(group => group.seen.size === group.parts).map(group => group.sequence));
  }
  // A blob this computer already holds is taken from its own store when it opens under this vault's key, instead of being downloaded again.
  private async localBlobs(key: CryptoKey, op: SyncOperation): Promise<SyncBlob[] | null> {
    const result: SyncBlob[] = [];
    for (const chunkId of (op.value as SyncEntry).chunks) { try { const sealed = await this.vault.store.getChunk(chunkId); (await decrypt(key, sealed, `chunk:${chunkId}`)).fill(0); result.push({ id: chunkId, sealed }); } catch { return null; } }
    return result;
  }
  private async findBlobs(c: State, op: SyncOperation, key: CryptoKey, preferred: { deviceId: string; generationId: string }): Promise<SyncBlob[]> {
    if (op.record === "entry" && op.value) { const local = await this.localBlobs(key, op); if (local) return local; }
    try { return await this.blobs(c, preferred, op, key); } catch (error) { if (!missing(error)) throw error; }
    for (const source of await this.writers(c)) { try { return await this.blobs(c, source, op, key); } catch (error) { if (!missing(error)) throw error; } } throw new VaultError("invalid");
  }
  private async available(c: State, key?: CryptoKey) {
    localPath(c.folder, this.home);
    const stamp = await limited(async live => {
      const result = await folderIdentity(c.folder, c.datasetId, c.local);
      const datasets = (await listDirectory(join(c.folder, namespace))).filter(name => syncPatterns.writer.test(name));
      live();
      if (datasets.length !== 1 || datasets[0] !== c.datasetId) throw new ServiceError("local_changed", 409);
      return result;
    });
    if (key && (!c.local || ["sync_folder_missing", "local_missing", "local_offline", "local_changed", "local_incomplete", "sync_permission_denied", "sync_access_denied"].includes(this.failure?.cause ?? ""))) {
      // An installed folder earns its first identity only after an authenticated checkpoint.
      await this.checkpoint(c, key);
      await folderIdentity(c.folder, c.datasetId, stamp);
      if (!c.local) {
        c.local = stamp;
        // An installed dataset can have former writers whose directories are already gone.
        c.shared = true;
        writeLocalRecord(join(this.root, "state.json"), c);
      }
    }
    return stamp;
  }
  async localStatus(): Promise<LocalView> {
    const c = this.config?.folder ? this.config : null;
    const view = { path: c?.folder ?? this.home, isDefault: !c, revision: this.local.revision };
    if (this.local.activity) return { ...view, state: this.local.activity, problem: null };
    let problem = this.local.cleanupFailed ? "local_cleanup" : null;
    if (c) {
      try {
        await this.available(c);
        const cause = c.origin === "quantum" ? this.destinations.folder.problem : this.failure?.cause;
        problem ??= this.localIssue ?? (cause && cause !== "sync_folder_missing" ? localError(new ServiceError(cause), "local_incomplete").code : null);
      } catch (error) { problem = localError(error).code; }
    }
    return { ...view, state: problem ? localState(problem) : "ready", problem };
  }
  private async localToken() { return `${this.vault.memory.ticket()}:${(await this.vault.store.envelope()).version}:${this.config?.folder ?? ""}:${this.config?.datasetId ?? ""}`; }
  async localInspect(path: string, purpose: "move" | "join", owner: string) {
    this.local.activity = "checking";
    try {
      const target = await this.checkLocalTarget(path, purpose);
      return this.local.select(target, owner, await this.localToken(), purpose, samePath(target.path, this.home) ? "home" : !target.datasetId ? "empty" : purpose === "move" ? "same" : "existing");
    } catch (error) { throw localError(error); }
    finally { this.local.activity = null; }
  }
  private async checkLocalTarget(path: string, purpose: "move" | "join") {
    const c = this.config, external = c?.folder || undefined;
    path = localPath(path, this.home, external);
    const target = await limited(async live => { const result = await inspectFolder(path, this.home, external); live(); return result; });
    if (purpose === "join") {
      if (c || (await this.vault.store.envelope()).state) throw new ServiceError("sync_existing", 409);
      if (!target.datasetId) throw new ServiceError("local_empty", 404);
    } else {
      const key = this.check(this.vault.memory.ticket());
      if (external && samePath(external, target.path)) await this.available(c!);
      else if (target.datasetId) {
        if (c?.origin === "quantum" && target.datasetId !== c.datasetId) throw new ServiceError("local_other_copy", 409);
        const proposed = { ...this.initial(target.path, target.datasetId), local: target.stamp! };
        try { await this.checkpoint(proposed, key, true); }
        catch (error) { if (error instanceof VaultError && error.code === "invalid") throw new ServiceError("local_different_vault", 409); throw error; }
      }
    }
    return target;
  }
  async localChange(selection: string, revision: number, owner: string, authorize: () => void) {
    this.local.requireRevision(revision);
    const selected = this.local.consume(selection, owner, await this.localToken(), "move");
    const target = await this.checkLocalTarget(selected.path, "move").catch(error => { throw localError(error); });
    if (target.directory !== selected.directory || target.datasetId !== selected.datasetId || !same(target.stamp, selected.stamp)) throw new ServiceError("local_changed", 409);
    return this.retryMove(target, authorize);
  }
  async localDefault(revision: number, authorize: () => void) {
    this.local.requireRevision(revision);
    return this.retryMove(await this.checkLocalTarget(this.home, "move").catch(error => { throw localError(error); }), authorize);
  }
  private async retryMove(target: Awaited<ReturnType<typeof inspectFolder>>, authorize: () => void) {
    for (let attempt = 0; ; attempt++) {
      try { return await this.moveLocal(target, authorize); }
      catch (error) {
        if (this.cause(error) !== "sync_changed" || attempt === 2) throw localError(error);
        const current = await this.checkLocalTarget(target.path, "move").catch(failure => { throw localError(failure); });
        if (current.directory !== target.directory || target.stamp && !same(current.stamp, target.stamp)) throw new ServiceError("local_changed", 409);
        target = current;
      }
    }
  }
  private operation(id: string, kind: "move" | "join"): LocalOperation {
    const pending = kind === "move" && this.local.cleanupFailed;
    return { id, kind, phase: pending ? "cleanup" : "committed", state: "done", completed: pending ? 1 : 2, total: 2, problem: pending ? "local_cleanup" : null, actions: pending ? ["retry"] : [] };
  }
  private detached(): State | null {
    try { return state(localRead(join(this.root, "detached.json"), 16384)); }
    catch (error) { if (missing(error)) return null; throw error; }
  }
  private async moveLocal(target: Awaited<ReturnType<typeof inspectFolder>>, authorize: () => void, removeOld = true) {
    let from = this.config && (this.config.origin === "folder" || this.config.folder) ? this.config : null;
    let cosmic = this.config?.origin === "quantum" ? this.config : null; const home = samePath(target.path, this.home);
    const ticket = this.vault.memory.ticket(), key = this.check(ticket);
    if (home && !from || from && samePath(target.path, from.folder)) return this.operation(randomUUID(), "move");
    this.local.activity = "moving"; this.pulsing++; this.roundOut.clear(); this.roundProblems.clear(); this.pair = null;
    try {
      this.prepare();
      let settled = false;
      if (from && removeOld) {
        try { await this.available(from); await this.pulse(); from = this.config!; cosmic = from.origin === "quantum" ? from : null; settled = true; }
        catch (error) {
          if (!["local_missing", "local_offline", "local_permission", "local_changed", "local_incomplete", "local_locked"].includes(localError(error).code)) throw error;
        }
      }
      else if (cosmic && !from && removeOld) {
        // An earlier move that stopped after publishing leaves batches this computer's state does not know yet; a round settles them before the state is rewritten.
        try { await this.pulse(); cosmic = this.config?.origin === "quantum" ? this.config : cosmic; settled = true; } catch { /* Cosmic can be out of reach; the move does not depend on it. */ }
      }
      // A move publishes no edit of its own: the round above settled what was pending, and whatever a move or setup that stopped left in the outbox is taken back.
      if (settled) await this.abandon(key);
      // A round that failed after committing still moved the state; the commit below names the state it really replaces.
      if (this.config && from) from = this.config; if (this.config?.origin === "quantum" && cosmic) cosmic = this.config;
      const history = from ?? cosmic ?? this.detached();
      const index = history ? await this.current(history, key) : emptyIndex();
      let stamp = from?.local;
      if (from && !stamp) { try { stamp = await this.available(from, key); } catch { /* An unverified folder is never cleaned. */ } }
      const oldDevice = from?.deviceId;
      const old = removeOld && from && stamp && from.binding === binding(this.home) ? { path: from.folder, datasetId: from.datasetId, deviceId: from.deviceId, stamp, ...cosmic ? { keep: true as const } : {}, shared: from.shared ?? (from.computers.some(device => device !== oldDevice) || Object.keys(index.applied).some(name => !name.startsWith(`${oldDevice}/`))) } : null;
      const next = home ? cosmic ? this.cosmicOnly(cosmic) : null : cosmic ? this.dualFolder(cosmic, target.path) : this.initial(target.path, target.datasetId ?? history?.datasetId ?? randomUUID());
      const operation = this.local.begin(from?.index ?? cosmic?.index ?? null, next?.index ?? null, old);
      let committed = false;
      try {
        if (!next || home) {
          this.local.phase("verifying");
          const mark = this.touched;
          const envelope = await this.vault.store.envelope();
          if (!envelope.state) throw new VaultError("invalid");
          for (const row of await this.vault.store.entries()) {
            await this.validate({ record: "entry", id: row.id, revision: randomUUID(), base: null, deviceId: from!.deviceId, time: this.now(), value: { sealed: row.sealed, chunks: row.chunks } }, key);
            for (const chunkId of row.chunks) (await decrypt(key, await this.vault.store.getChunk(chunkId), `chunk:${chunkId}`)).fill(0);
          }
          await this.quiet(); authorize(); this.check(ticket);
          if (mark !== this.touched) throw new ServiceError("sync_changed", 503);
          this.local.phase("switching");
          if (next) await this.rewrite(from!, key, ticket, () => {}, next);
          else {
            writeLocalRecord(join(this.root, "detached.json"), from);
            fs.rmSync(join(this.root, "quantum-switch.json"), { force: true });
            fs.unlinkSync(join(this.root, "state.json")); this.config = null; this.failure = null;
            flushDirectory(this.root);
          }
        } else {
          const destination = await this.local.prepareDestination(target, next.datasetId, operation);
          const { fresh } = destination;
          this.moving = { ...destination, index: next.index, deviceId: next.deviceId, mark: this.touched, authorize };
          if (!fresh) next.local = target.stamp!;
          next.shared = false;
          const env = await this.vault.store.envelope(); if (!env.state) throw new VaultError("invalid");
          if (history && history.datasetId !== next.datasetId) index.applied = {};
          // With Cosmic kept, the new folder gets the descriptor Cosmic already holds and a numbered checkpoint, and it has to confirm both.
          this.numbered = !!cosmic;
          this.settled = settled;
          try { await this.run(next, index, key, ticket, true, from ?? cosmic, undefined, !fresh ? undefined : cosmic ? await this.cosmicTransport(cosmic).read("dataset.vsync", 4096) : JSON.stringify({ format: "vault-sync", version: 1, datasetId: next.datasetId, createdAt: this.now(), envelope: env.state })); }
          finally { this.settled = false; }
        }
        committed = true;
      } catch (error) {
        committed = next ? this.config?.index === next.index : this.config === null;
        if (!committed) {
          if (next) fs.rmSync(join(this.root, "outbox", next.index), { recursive: true, force: true });
          this.local.rollback(); throw error;
        }
      }
      if (committed) {
        this.localIssue = null;
        if (home) {
          try { fs.rmSync(join(this.root, "failure.json"), { force: true }); fs.rmSync(join(this.root, "outbox"), { recursive: true, force: true }); this.prepared = false; } catch { /* Stale outboxes are filtered by destination. */ }
        }
        try { this.local.committed(); await this.cleanOld(key); } catch { /* The selected location has already committed. */ }
        if (home && next) { try { await this.pulse(); } catch { /* The checkpoint stays due for the next round. */ } }
      }
      return this.operation(operation, "move");
    } catch (error) { if (this.cause(error) === "sync_changed") throw error; throw localError(error); }
    finally { this.moving = null; this.local.activity = null; this.pulsing--; this.pair = null; this.numbered = false; this.leveled = false; this.settled = false; }
  }
  // The state of a computer that keeps Cosmic and uses this folder too: same dataset, device, generation and sequence.
  private cosmicOnly(c: State): State { const { local: _local, shared: _shared, ...rest } = c; return { ...rest, folder: "", due: true, index: randomUUID() }; }
  private dualFolder(c: State, folder: string): State { const { local: _local, shared: _shared, ...rest } = c; return { ...rest, folder: resolve(folder), index: randomUUID() }; }
  private async cleanOld(key: CryptoKey) {
    await this.local.cleanup(this.home, this.config?.folder || undefined, (generation, category, name, old) => verifyFolderPackage(generation, category, name, old, key));
  }
  async resumeLocalCleanup() {
    if (this.local.cleanupPending) await this.cleanOld(this.check(this.vault.memory.ticket()));
  }
  async localRetry(revision: number, authorize: () => void) {
    this.local.requireRevision(revision);
    const key = this.check(this.vault.memory.ticket());
    authorize();
    if (this.local.cleanupPending) { try { await this.cleanOld(key); } catch { return this.localStatus(); } }
    if (this.config?.folder) {
      this.local.activity = "checking";
      try { await this.pulse(); this.localIssue = null; }
      catch (error) { this.localIssue = localError(error).code; }
      finally { this.local.activity = null; }
    }
    return this.localStatus();
  }
  async localJoin(selection: string, owner: string, secret: string, recovery: boolean, authorize: () => void) {
    const selected = this.local.consume(selection, owner, await this.localToken(), "join");
    this.local.activity = "checking";
    try {
      const target = await this.checkLocalTarget(selected.path, "join");
      if (target.directory !== selected.directory || target.datasetId !== selected.datasetId || !same(target.stamp, selected.stamp)) throw new ServiceError("local_changed", 409);
      await this.join(target.path, secret, recovery, target.stamp!, authorize);
      this.local.revision++;
      return this.operation(randomUUID(), "join");
    } catch (error) { throw localError(error, "local_incomplete"); }
    finally { this.local.activity = null; }
  }
  async status(): Promise<SyncStatus> {
    const c = this.config; if (!c) { let signedIn = false; try { this.quantum.identity(); signedIn = true; } catch {} try { if (signedIn && (!this.storage || this.now() - this.storage.at >= 60000)) { this.storage = { at: this.now(), value: null }; this.access = await this.quantum.bootstrap(this.now()); this.storage.value = this.access.storage; } } catch (error) { this.failure = { writer: null, cause: this.cause(error) }; } return { configured: false, origin: null, account: null, storage: null, managedSync: signedIn ? this.access?.managedSync ?? null : null, missingPolicies: signedIn ? this.access?.missingPolicies ?? [] : [], folder: null, lastSynced: null, computers: [], pending: 0, conflicts: 0, failure: this.failure }; }
    const pending = await this.pendingCount(c), stopped = this.copyStop(c);
    if (c.origin === "quantum") { try { this.cosmicTransport(c); if (!this.storage || this.now() - this.storage.at >= 60000) { this.storage = { at: this.now(), value: null }; this.access = await this.quantum.bootstrap(this.now()); this.storage.value = this.access.storage; const cause = this.access.missingPolicies.some(policy => policy.id === "terms" || policy.id === "privacy") ? "sync_acceptance_required" : !this.access.managedSync ? "sync_plan_required" : null; if (cause) { this.failure = { writer: null, cause }; this.noteCosmic(cause); } else if (["sync_plan_required", "sync_acceptance_required", "sync_signin_required"].includes(this.failure?.cause ?? "")) { if (this.failure?.cause === "sync_acceptance_required") this.releaseAcceptance(); this.failure = null; if (["sync_plan_required", "sync_acceptance_required", "sync_signin_required"].includes(this.destinations.cosmic.problem ?? "")) this.noteCosmic(null); } this.cosmicTransport(c); } } catch (error) { this.failure = { writer: null, cause: this.cause(error) }; this.noteCosmic(this.failure.cause); } }
    const required = c.origin === "quantum" && this.access ? this.access.missingPolicies.some(policy => policy.id === "terms" || policy.id === "privacy") ? "sync_acceptance_required" : !this.access.managedSync ? "sync_plan_required" : null : null;
    const both = c.origin === "quantum" && !!c.folder, own = this.destinations, stamps = [own.folder.success, own.cosmic.success], problem = own.folder.problem ?? own.cosmic.problem;
    // With both destinations the date is the older of the two, and a problem of either shows.
    return { configured: true, origin: c.origin, account: c.quantum?.account ?? null, storage: c.origin === "quantum" ? this.storage?.value ?? null : null, managedSync: c.origin === "quantum" ? this.access?.managedSync ?? null : null, missingPolicies: c.origin === "quantum" ? this.access?.missingPolicies ?? [] : [], folder: c.folder || null, lastSynced: both ? stamps.some(stamp => !stamp) ? null : stamps.sort()[0] : c.lastSynced, computers: c.computers, pending, conflicts: c.conflicts, failure: stopped ? { writer: null, cause: stopped } : both && problem ? { writer: null, cause: problem } : this.failure ?? (required ? { writer: null, cause: required } : c.failure) };
  }
  private async pendingCount(c: State) {
    const marker = object(localRead(join(this.root, "index", c.index, "versions.json"), 1024 * 1024), "envelope,rows"); syncNumber(marker.envelope); if (!Array.isArray(marker.rows) || marker.rows.length > 4096) throw new VaultError("invalid");
    const versions = new Map<string, { version: number; digest?: string }>();
    for (const row of marker.rows) { object(row, row?.digest === undefined ? "id,version" : "digest,id,version"); const recordId = id(row.id); if (versions.has(recordId)) throw new VaultError("invalid"); versions.set(recordId, { version: syncNumber(row.version, false), digest: row.digest === undefined ? undefined : text(row.digest, 64) }); }
    const rows = await this.vault.store.entries(), env = await this.vault.store.envelope();
    const ids = new Set(rows.map(row => row.id));
    return rows.filter(row => { const old = versions.get(row.id); return old?.version !== row.version || old.digest !== undefined && old.digest !== entryDigest(row); }).length + [...versions.keys()].filter(recordId => !ids.has(recordId)).length + (marker.envelope !== env.version ? 1 : 0);
  }
  async accountStatus(): Promise<AccountView> {
    const c = this.config?.origin === "quantum" ? this.config : null;
    const view: AccountView = { signedIn: false, email: null, displayName: null, sync: !!c, managedSync: null, storage: null, storageStale: false, lastSynced: c?.folder ? this.destinations.cosmic.success : c?.lastSynced ?? null, computers: c?.computers.length ?? 0, pending: c ? await this.pendingCount(c) : 0, conflicts: c?.conflicts ?? 0, problem: c ? c.folder ? this.destinations.cosmic.problem : this.failure?.cause ?? c.failure?.cause ?? null : null };
    const revision = this.quantum.authRevision();
    if (this.accountCache?.revision !== revision) this.accountCache = null;
    try {
      const q = this.quantum.identity(); view.signedIn = true; view.email = q.account;
      if (c) this.cosmicTransport(c);
      const boot = await this.quantum.bootstrap(this.now());
      if (this.quantum.authRevision() !== revision) throw new ServiceError("sync_signin_required", 401);
      this.accountCache = { revision, boot };
      view.email = this.quantum.identity().account;
      const blocker = boot.missingPolicies.some(policy => policy.id === "terms" || policy.id === "privacy") ? "sync_acceptance_required" : !boot.managedSync ? "sync_plan_required" : null;
      view.problem = blocker ?? (view.problem && ["sync_acceptance_required", "sync_plan_required", "sync_signin_required"].includes(view.problem) ? null : view.problem);
    } catch (error) {
      if (this.quantum.authRevision() !== revision) { this.accountCache = null; view.signedIn = false; view.email = null; }
      view.storageStale = !!this.accountCache;
      view.problem = view.signedIn || c ? this.cause(error) : null;
    }
    view.displayName = view.signedIn ? this.quantum.displayName() : null;
    view.storage = this.accountCache?.boot.storage ?? null; view.managedSync = this.accountCache?.boot.managedSync ?? null;
    if (c) view.problem = this.copyStop(c) ?? view.problem;
    return view;
  }
  async accountDisconnect(removeCopies: boolean, signOut: boolean) {
    if (this.config?.origin === "quantum") await this.leave(removeCopies);
    else if (removeCopies) throw new ServiceError("sync_unconfigured");
    if (signOut) { await this.signOut(); this.accountCache = null; }
    return this.accountStatus();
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
  async quiesceForErase() { for (const flow of this.flows.values()) this.endFlow(flow, "cancelled"); await this.quantum.quiesce(); }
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
    if (["sync_plan_required", "sync_acceptance_required", "sync_signin_required"].includes(this.destinations.cosmic.problem ?? "")) this.noteCosmic(null);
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
    if (gate) { this.failure = { writer: null, cause: gate }; this.noteCosmic(gate); try { this.prepare(); atomic(join(this.root, "failure.json"), this.failure); } catch { /* the memory failure still blocks the next pulse */ } }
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
  async quantumAccount() {
    const q = this.quantum.identity(), c = this.config;
    const datasets = c?.origin === "quantum" ? await this.cosmicTransport(c).datasets() : await this.quantum.datasets();
    return { account: q.account, datasets: datasets.length };
  }
  async signOut() { if (this.config?.origin === "quantum") throw new ServiceError("sync_configured", 409); for (const flow of this.flows.values()) this.endFlow(flow, "signin"); this.storage = null; return this.quantum.signOut(); }
  private discardOtherAccounts() {
    const q = this.quantum.identity(), outbox = join(this.root, "outbox"), intent = join(this.root, "quantum-setup.json"), paths = [{ path: intent, file: intent, directory: false }];
    if (fs.existsSync(outbox)) for (const name of fs.readdirSync(outbox).filter(name => syncPatterns.writer.test(name))) paths.push({ path: join(outbox, name), file: join(outbox, name, "state.json"), directory: true });
    for (const path of paths) { let previous: State; try { previous = state(localRead(path.file, 16384)); } catch (error) { if (missing(error) || error instanceof SyntaxError || error instanceof VaultError && ["invalid", "limited"].includes(error.code)) continue; throw error; } if (previous.origin === "quantum" && !sameAccount(previous.quantum!, { api: q.api, site: q.site, account: q.account, accountId: q.accountId ?? undefined })) fs.rmSync(path.path, { recursive: path.directory, force: true }); }
  }
  async setup(folder: string | true) {
    if (folder === true && this.config?.origin === "folder") return this.setupDual();
    if (this.config) throw new ServiceError("conflict", 409); const ticket = this.vault.memory.ticket(), key = this.check(ticket), env = await this.vault.store.envelope(); if (!env.state) throw new VaultError("not_found");
    if (folder !== true) {
      folder = localPath(folder, this.home);
      if (samePath(folder, this.home)) return this.status();
      try { await directoryIdentity(folder); }
      catch (error) { if (!missing(error)) throw localError(error); const parent = dirname(folder); await createDirectory(folder, parent, await directoryIdentity(parent)); }
      const target = await this.checkLocalTarget(folder, "move").catch(error => { throw localError(error); });
      this.prepare(); await this.pending(key);
      await this.moveLocal(target, () => {});
      return this.status();
    }
    const history = this.detached();
    let c = this.initial(folder, history?.datasetId ?? randomUUID()); this.check(ticket); this.prepare();
    let resume = false;
    try { this.discardOtherAccounts(); const pending = await this.pending(key, "quantum"), snapshot = pending[0], intent = join(this.root, "quantum-setup.json");
      if (snapshot) { const header = snapshot.state; if (header.origin !== c.origin || header.folder !== c.folder || (header.quantum && c.quantum ? !sameAccount(header.quantum, c.quantum) : !same(header.quantum, c.quantum)) || header.deviceId !== c.deviceId && c.origin === "quantum" || header.binding !== binding(this.home)) throw new VaultError("conflict"); }
      if (c.origin === "quantum") {
        let previous: State | null = null; try { previous = state(localRead(intent, 16384)); } catch (error) { if (!missing(error)) throw error; }
        if (previous) { if (previous.origin !== "quantum" || !sameAccount(previous.quantum!, c.quantum!) || previous.deviceId !== c.deviceId || previous.binding !== c.binding || snapshot && snapshot.state.datasetId !== previous.datasetId) throw new VaultError("conflict"); c = previous; }
        else if (snapshot) c = snapshot.state;
        if (!previous && !snapshot && history?.origin === "quantum" && history.binding === c.binding && sameAccount(history.quantum!, c.quantum!)) {
          if (history.remoteId) c.remoteId = history.remoteId;
          if (history.copy) c.copy = history.copy;
        }
        let cloud = await this.quantum.copyStatus(remoteId(c), !!c.copy);
        if (c.copy && cloud && (c.copy.copyId !== cloud.copyId || BigInt(c.copy.eraseRevision) > BigInt(cloud.eraseRevision))) throw new ServiceError("copy_mismatch", 412);
        if (cloud && ["erasing", "erased"].includes(cloud.state) && !previous && !snapshot) {
          c.remoteId = randomUUID(); delete c.copy;
          cloud = await this.quantum.copyStatus(remoteId(c), true);
        }
        const datasets = await this.quantum.datasets(cloud?.eraseRevision);
        if (datasets.some(dataset => dataset !== remoteId(c))) throw new ServiceError("sync_dataset_exists", 409);
        if (datasets.length && !snapshot) {
          const detachedHere = history?.origin === "quantum" && history.binding === c.binding && history.datasetId === c.datasetId && sameAccount(history.quantum!, c.quantum!);
          if (!previous && !detachedHere) throw new ServiceError("sync_dataset_exists", 409);
          if (detachedHere) {
            if (!previous) {
              try { await this.checkpoint(c, key); }
              catch (error) {
                if (!unusable(error) && !(error instanceof ServiceError && error.code === "sync_checkpoint")) throw error;
                throw new ServiceError("sync_resume_unverified", 409);
              }
              resume = true;
            } else {
              // A saved intent can also be from an initial upload interrupted before the descriptor was published.
              try { await this.transport(c).read("dataset.vsync", 4096); resume = true; }
              catch (error) { if (!missing(error)) throw error; }
            }
          }
        }
        // The durable identity makes a lost dataset response safe to retry.
        this.check(ticket); if (!previous) atomic(intent, c);
        const copy = await this.quantum.createDataset(remoteId(c), cloud);
        if (copy) { c.copy = copy; if (snapshot) snapshot.state.copy = copy; atomic(intent, c); }
        this.check(ticket);
      }
      if (snapshot) await this.finish(snapshot, key, ticket, null);
      else {
        const index = history?.datasetId === c.datasetId ? await this.current(history, key) : emptyIndex();
        const descriptor = resume ? undefined : JSON.stringify({ format: "vault-sync", version: 1, datasetId: c.datasetId, createdAt: this.now(), envelope: env.state });
        await this.run(c, index, key, ticket, true, null, undefined, descriptor);
      }
      if (c.origin === "quantum") { fs.rmSync(intent, { force: true }); fs.rmSync(join(this.root, "quantum-switch.json"), { force: true }); }
    } catch (error) { this.noteAcceptance(error); this.failure = { writer: null, cause: this.cause(error) }; throw error; } return this.status();
  }
  // Turning Cosmic on with an external folder: the same vault under the folder's dataset id, with a new writer on the sign-in's device. The folder stays in use until the commit, so a stop at any step can be repeated; every try uses a new generation and none finishes an older one.
  private async setupDual() {
    const ticket = this.vault.memory.ticket(), key = this.check(ticket); if (!(await this.vault.store.envelope()).state) throw new VaultError("not_found");
    const q = this.quantum.identity(), intent = join(this.root, "quantum-setup.json"); this.prepare();
    try {
      this.discardOtherAccounts();
      for (let attempt = 0; ; attempt++) {
        this.roundOut.clear(); this.roundProblems.clear(); this.pair = null; this.settled = false;
        try { await this.dualOn(key, ticket, q, intent); break; }
        catch (error) { if (this.cause(error) !== "sync_changed" || attempt >= 2) throw error; }
      }
    } catch (error) { this.noteAcceptance(error); this.failure = { writer: null, cause: this.cause(error) }; throw error; }
    finally { this.adding = null; this.numbered = false; this.leveled = false; this.settled = false; this.pair = null; }
    return this.status();
  }
  private async dualOn(key: CryptoKey, ticket: number, q: ReturnType<QuantumAuth["identity"]>, intent: string) {
    let f = this.config!; await this.available(f, key);
    const fresh = (from: State): State => ({ ...from, origin: "quantum", quantum: { api: q.api, site: q.site, account: q.account, ...q.accountId ? { accountId: q.accountId } : {} }, deviceId: q.deviceId, generationId: randomUUID(), binding: binding(this.home), sequence: 0, operations: 0, checkpoint: 0, index: randomUUID(), lastSynced: null, failure: null });
    // What would refuse the setup is found before anything is changed, so a refusal leaves the disk and Cosmic as they were.
    const probe = fresh(f); let previous: State | null = null;
    try { previous = state(localRead(intent, 16384)); } catch (error) { if (!missing(error)) throw error; }
    let cloud = await this.quantum.copyStatus(previous?.origin === "quantum" ? remoteId(previous) : f.datasetId, !!previous?.copy);
    const datasets = await this.quantum.datasets(cloud?.eraseRevision);
    if (datasets.length > 1) throw new ServiceError("sync_dataset_exists", 409);
    if (datasets[0] && datasets[0] !== f.datasetId) {
      if (!cloud) throw new ServiceError("sync_dataset_exists", 409);
      probe.remoteId = datasets[0];
      cloud = await this.quantum.copyStatus(probe.remoteId, true);
      if (!cloud?.copyId || cloud.state !== "active") throw new ServiceError("sync_dataset_exists", 409);
      probe.copy = { id: cloud.id, copyId: cloud.copyId, eraseRevision: cloud.eraseRevision };
      try {
        const bytes = await this.cosmicTransport(probe).read("dataset.vsync", 4096);
        if (syncDataset(JSON.parse(bytes)).datasetId !== f.datasetId) throw new ServiceError("sync_dataset_exists", 409);
      } catch (error) {
        if (!missing(error) || !previous || remoteId(previous) !== probe.remoteId || previous.datasetId !== f.datasetId) throw error;
      }
    } else if (!datasets.length && cloud && ["erasing", "erased"].includes(cloud.state) && !previous) {
      probe.remoteId = randomUUID();
      cloud = await this.quantum.copyStatus(probe.remoteId, true);
    } else if (previous?.remoteId) probe.remoteId = previous.remoteId;
    const matches = (h: State) => h.origin === "quantum" && h.folder === f.folder && h.datasetId === f.datasetId && h.deviceId === probe.deviceId && h.binding === probe.binding && sameAccount(h.quantum!, probe.quantum!);
    // An intent left by a setup without a folder names a dataset this account does not hold, so nothing of it exists to protect.
    if (previous && !matches(previous) && !datasets.includes(remoteId(previous))) { fs.rmSync(intent, { force: true }); previous = null; }
    if (previous && !matches(previous)) throw new VaultError("conflict");
    let reconcile = false, described = false;
    if (datasets.length) {
      try { await this.checkpoint({ ...probe, folder: "" }, key); reconcile = true; }
      catch (error) { if (!(error instanceof ServiceError && error.code === "sync_checkpoint")) { if (unusable(error)) throw new ServiceError("sync_dataset_exists", 409); throw error; } }
      // A setup that stopped between its checkpoint and its descriptor leaves the account without one.
      try { await this.cosmicTransport({ ...probe, folder: "" }).read("dataset.vsync", 4096); described = true; } catch (error) { if (!missing(error)) throw error; }
    }
    // What is pending is published by a normal round of the folder before anything of the new writer exists; if that round fails the setup fails and nothing changes.
    await this.pulse(); f = this.config!; if (f.origin !== "folder") throw new ServiceError("conflict", 409);
    await this.abandon(key);
    const next = fresh(f);
    if (probe.remoteId) next.remoteId = probe.remoteId;
    this.check(ticket); atomic(intent, next);
    const copy = await this.quantum.createDataset(remoteId(next), cloud);
    if (copy) { next.copy = copy; atomic(intent, next); }
    this.check(ticket);
    this.numbered = true; this.adding = reconcile ? "reconcile" : "fresh"; this.settled = true;
    await this.run(next, await this.current(f, key), key, ticket, true, f, undefined, reconcile && described ? undefined : (await descriptor(join(f.folder, namespace, f.datasetId), f.datasetId)).bytes);
    fs.rmSync(intent, { force: true });
  }
  async join(folder: string | true, secret: string, recovery: boolean, stamp?: FolderIdentity, authorize: () => void = () => {}) {
    if (this.config || (await this.vault.store.envelope()).state) throw new ServiceError("sync_existing", 409);
    if (this.now() < this.joinFailures.until) throw new VaultError("limited");
    try { return await this.joinVault(folder, secret, recovery, stamp, authorize); }
    catch (error) { this.noteAcceptance(error); throw error; }
  }
  private rejectJoin(): never {
    const count = ++this.joinFailures.count;
    this.joinFailures.until = this.now() + Math.min(30000, 500 * 2 ** Math.min(count, 6));
    throw new VaultError("locked");
  }
  private async joinVault(folder: string | true, secret: string, recovery: boolean, stamp: FolderIdentity | undefined, authorize: () => void) {
    if (folder === true) this.discardOtherAccounts();
    const target = folder === true ? null : await inspectFolder(folder, this.home);
    const datasets = target ? target.datasetId ? [target.datasetId] : [] : await this.quantum.datasets(); if (datasets.length !== 1) throw new ServiceError("sync_dataset", 400);
    if (stamp && !same(stamp, target?.stamp)) throw new ServiceError("local_changed", 409);
    const c = this.initial(folder, datasets[0]); if (target?.stamp) c.local = target.stamp;
    const transport = this.transport(c), dataset = syncDataset(JSON.parse(await transport.read("dataset.vsync", 4096)));
    if (dataset.datasetId !== c.datasetId) {
      if (folder !== true || !c.copy) throw new VaultError("invalid");
      c.remoteId = c.datasetId; c.datasetId = dataset.datasetId;
    }
    const candidates: { envelope: VaultState; bytes?: string; address?: SyncAddress; time: number }[] = [];
    for (const source of await this.writers(c)) {
      const names = (await transport.list(`writers/${writer(source)}/envelopes`)).map(name => ({ name, match: syncPatterns.batch.exec(name) })).filter(item => item.match).sort((a, b) => Number(b.match![1]) - Number(a.match![1])); const candidate = names[0]; if (!candidate) continue;
      const v = object(JSON.parse(await transport.read(`writers/${writer(source)}/envelopes/${candidate.name}`, 4096)), "envelope,format,sealed,time,version"); if (v.format !== "vault-sync" || v.version !== 1) throw new VaultError("invalid"); candidates.push({ envelope: stateInput(v.envelope), time: syncNumber(v.time), bytes: JSON.stringify({ format: v.format, version: v.version, sealed: v.sealed }), address: this.address(c, "envelope", Number(candidate.match![1]), candidate.match![2], source as State) });
    }
    candidates.sort((a, b) => b.time - a.time || b.address!.deviceId.localeCompare(a.address!.deviceId)); candidates.splice(15);
    candidates.push({ envelope: dataset.envelope, time: dataset.createdAt }); const ticket = this.vault.memory.ticket(); let opened: Awaited<ReturnType<typeof unlock>> | undefined, chosen: VaultState | undefined;
    for (const candidate of candidates) { try { opened = await unlock(candidate.envelope, secret, recovery); const actual = Buffer.from(await hashProof(opened.proof), "base64"), expected = Buffer.from(recovery ? candidate.envelope.recoveryHash : candidate.envelope.masterHash, "base64"); if (!timingSafeEqual(actual, expected)) throw new VaultError("locked"); if (candidate.bytes) { const op = await openSync(opened.key, candidate.address!, candidate.bytes) as SyncOperation; if (!same(op.value, candidate.envelope) || op.time !== candidate.time) throw new VaultError("invalid"); } chosen = candidate.envelope; break; } catch { opened?.bytes.fill(0); opened = undefined; } }
    if (!opened || !chosen) this.rejectJoin();
    opened.bytes.fill(0);
    this.joining = { ticket, key: opened.key };
    try {
      const checkpoint = await this.checkpoint(c, opened.key, true);
      const checkJoin = async (envelope: VaultState) => {
        if (c.origin === "folder") await this.available(c);
        if (!same(envelope, chosen)) {
          const effective = await unlock(envelope, secret, recovery).catch(() => this.rejectJoin());
          try { if (await hashProof(effective.proof) !== (recovery ? envelope.recoveryHash : envelope.masterHash)) this.rejectJoin(); }
          finally { effective.bytes.fill(0); }
        }
      };
      this.check(ticket); this.prepare();
      await this.run(c, checkpoint.index, opened.key, ticket, true, null, { envelope: chosen, blobs: checkpoint.blobs, heads: checkpoint.heads, verify: checkJoin, authorize });
      const unlocked = this.vault.memory.open(opened.key, ticket);
      this.joining = null; this.joinFailures = { count: 0, until: 0 };
      if (unlocked) try { await this.pulse(); } catch { /* The committed join remains usable; the first checkpoint is pending. */ }
      return this.status(); }
    catch (error) { this.noteAcceptance(error); if (!this.config) this.vault.memory.lock(); this.failure = { writer: null, cause: this.cause(error) }; throw error; }
    finally { this.joining = null; }
  }
  async switchToQuantum() {
    if (!this.config) throw new ServiceError("sync_unconfigured");
    throw new ServiceError("sync_configured", 409);
  }
  private cause(error: unknown): string {
    const causes: Record<string, string> = { ENOENT: "sync_folder_missing", EPERM: "sync_permission_denied", EACCES: "sync_access_denied", EBUSY: "sync_busy" };
    let source = error;
    for (let depth = 0; depth < 8 && source && typeof source === "object"; depth++) {
      const code = (source as NodeJS.ErrnoException).code; if (code && causes[code]) return causes[code]; source = (source as Error).cause;
    }
    return error instanceof VaultError || error instanceof ServiceError ? error.code : error instanceof Error && error.message === "locked" ? "locked" : "sync_unavailable";
  }
  /** A folder is in use, so the round runs on its own timer whatever the Cosmic feed does. */
  // A round that commits while a move is under way would leave the move holding a state that is no longer current.
  moveActive() { return this.local.activity === "moving"; }
  folder() { return !!this.config?.folder; }
  exportDataset() { const c = this.config; return c?.folder ? join(c.folder, namespace, c.datasetId) : undefined; }
  eraseBinding() {
    const c = this.config;
    let account: ReturnType<QuantumAuth["identity"]> | null = null;
    try { account = this.quantum.identity(); } catch { /* No signed-in account. */ }
    return { dataset: c?.datasetId ?? null, index: c?.index ?? null, folder: c?.folder || null, stamp: c?.local ?? null, revision: this.local.revision,
      device: c?.deviceId ?? null, copy: c?.copy ?? null, remote: c?.remoteId ?? null, sync: c?.origin === "quantum", boundAccount: c?.quantum ?? null, account };
  }
  async eraseLocation() {
    const c = this.config;
    if (!c?.folder) return { path: this.home, isDefault: true, reachable: true, shared: false };
    let reachable = false, shared: boolean | null = c.shared ? true : null;
    try {
      await limited(async live => {
        localPath(c.folder, this.home);
        const stamp = await folderIdentity(c.folder, c.datasetId, c.local);
        const path = join(c.folder, namespace, c.datasetId);
        const transport = new FolderTransport(path, writer(c), { path: c.folder, directory: stamp.directory, dataset: stamp.dataset });
        const [names, writers] = await Promise.all([transport.list(""), transport.list("writers")]);
        live(); reachable = true; shared = !!c.shared || names.includes(sharedMarker) || writers.some(name => name !== c.deviceId && syncPatterns.writer.test(name));
      });
    } catch { /* The folder check will report the specific problem if full erase is requested. */ }
    return { path: c.folder, isDefault: false, reachable, shared };
  }
  async eraseFolderBinding(key?: CryptoKey): Promise<OldFolder | null> {
    const c = this.config;
    if (!c?.folder) return null;
    localPath(c.folder, this.home);
    const stamp = c.local ? await limited(() => folderIdentity(c.folder, c.datasetId, c.local)) : await this.available(c, key);
    if (!c.local) throw new ServiceError("local_verify", 503);
    return { path: c.folder, datasetId: c.datasetId, deviceId: c.deviceId, stamp, shared: !!c.shared };
  }
  async eraseDetach() {
    this.stop();
    try {
      const stamp = await directoryIdentity(this.root);
      for (const name of ["state.json", "commit.json", "quantum-setup.json", "quantum-switch.json", "detached.json", "copy-stop.json"]) {
        await directoryIdentity(this.root, stamp);
        fs.rmSync(join(this.root, name), { force: true });
      }
      flushDirectory(this.root);
    } catch (error) { if (!missing(error)) throw error; }
    this.config = null;
  }
  eraseCosmicCopy(options: CopyEraseOptions) {
    const c = this.config;
    if (c?.origin !== "quantum" || c.binding !== binding(this.home)) throw new ServiceError("sync_signin_required", 401);
    return this.cosmicTransport(c).eraseCopy(options);
  }
  watch() { const c = this.config; return c?.origin === "quantum" && !this.copyStop(c) ? { datasetId: remoteId(c), cursor: c.cursor ?? 0 } : null; }
  async changes(signal: AbortSignal) {
    const c = this.config, watch = this.watch();
    if (!c || !watch) throw new ServiceError("sync_unconfigured");
    const transport = this.cosmicTransport(c);
    try { return { ...await transport.changes(watch.cursor, signal), datasetId: watch.datasetId, reset: false }; }
    catch (error) {
      if (!(error instanceof ServiceError) || error.code !== "cursor_expired") throw error;
      const result = await transport.restartChanges(signal);
      return { ...result, datasetId: watch.datasetId, reset: true };
    }
  }
  acknowledge(datasetId: string, cursor: number, reset = false) { const c = this.config; syncNumber(cursor); if (c?.origin !== "quantum" || remoteId(c) !== datasetId || this.copyStop(c) || !reset && cursor < (c.cursor ?? 0)) return; this.check(this.vault.memory.ticket()); c.cursor = cursor; atomic(join(this.root, "state.json"), c); }
  feedFailure(error: unknown) { this.noteAcceptance(error); const cause = this.cause(error); this.failure = { writer: null, cause }; this.noteCosmic(cause); if (cause === "sync_acceptance_required") { const policies = (error as { policies?: NonNullable<SyncStatus["missingPolicies"]> }).policies; if (policies && this.access) this.access.missingPolicies = policies; this.storage = null; } }
  // A local write that lands while a pulse is staging its store restarts the pulse, which then carries it; a few restarts, then the caller retries.
  async pulse(): Promise<SyncStatus> {
    this.roundOut.clear(); this.roundProblems.clear();
    // A relay that is due is published by a second pass, not left for the next pulse.
    for (let attempt = 0, extra = 0; ; attempt++) {
      try { this.again = false; const status = await this.attempt(); if (this.again && extra++ < 2) { attempt--; continue; } return status; }
      catch (error) { if (this.cause(error) !== "sync_changed" || attempt >= 3) throw error; }
    }
  }
  private async checkFolder(c: State, key: CryptoKey) {
    try { await this.available(c, key); } catch (error) { this.roundOut.add("folder"); this.roundProblems.set("folder", error); }
    if (this.roundOut.has("folder") && this.roundOut.has("cosmic")) throw this.roundProblems.get("cosmic") ?? this.roundProblems.get("folder");
  }
  private record() {
    const pair = this.pair; if (!pair) return; const at = new Date(this.now()).toISOString();
    for (const place of places) { const error = this.roundProblems.get(place); if (error) this.destinations[place].problem = this.cause(error); else if (pair.readOnly.has(place)) this.destinations[place].problem = "sync_plan_required"; else if (pair.touched.has(place)) this.destinations[place] = { problem: null, success: at }; }
    this.saveDestinations();
  }
  private async attempt() {
    const original = this.config; if (!original) throw new ServiceError("sync_unconfigured", 400); const ticket = this.vault.memory.ticket(), key = this.check(ticket); this.pulsing++;
    try {
      this.checkCopyStop(original);
      this.prepare(); this.pair = null; const dual = original.origin === "quantum" && !!original.folder;
      if (original.origin === "quantum") { await this.status(); if (this.failure?.cause === "sync_acceptance_required") { const refusal = new ServiceError("sync_acceptance_required", 403); if (!dual) throw refusal; this.roundOut.add("cosmic"); this.roundProblems.set("cosmic", refusal); } } else await this.available(original, key);
      if (dual) await this.checkFolder(original, key);
      let c = original;
      if (this.local.cleanupPending) { try { await this.cleanOld(key); } catch { /* Cleanup is retried independently of the selected folder. */ } }
      if (c.binding !== binding(this.home)) { for (const name of fs.readdirSync(join(this.root, "outbox"))) if (syncPatterns.writer.test(name)) fs.rmSync(join(this.root, "outbox", name), { recursive: true }); c = { ...c, deviceId: randomUUID(), generationId: randomUUID(), binding: binding(this.home), sequence: 0, operations: 0, checkpoint: 0, ...dual ? { due: true as const } : {} }; if (c.origin === "quantum") { atomic(join(this.root, "state.json"), c); this.config = c; await this.quantum.clear(c.deviceId); const refusal = new ServiceError("sync_signin_required", 401); if (!c.folder) throw refusal; this.roundOut.add("cosmic"); this.roundProblems.set("cosmic", refusal); } }
      const pending = await this.pending(key);
      this.checkCopyStop(c);
      // Both destinations may differ in what they hold of the old directory and nobody levels it any more, so a new generation of a computer that uses both starts with a numbered checkpoint owed.
      if (await this.ahead(c, pending)) { for (const snapshot of pending) fs.rmSync(join(this.root, "outbox", snapshot.state.index), { recursive: true }); pending.length = 0; c = { ...c, deviceId: c.origin === "quantum" ? c.deviceId : randomUUID(), generationId: randomUUID(), binding: binding(this.home), sequence: 0, operations: 0, checkpoint: 0, ...dual ? { due: true as const } : {} }; }
      if (pending.length) { await this.finish(pending[0], key, ticket, c); c = this.config!; }
      if (dual && !this.numbered) { this.numbered = await catchUp(this.dual(c), { datasetId: c.datasetId, deviceId: c.deviceId, generationId: c.generationId, sequence: c.sequence }, key); this.leveled = true; }
      await this.run(c, await this.current(c, key), key, ticket, false, this.config); this.record(); this.failure = null; this.localIssue = null; this.releaseAcceptance(); return this.status();
    } catch (error) { this.record(); this.noteAcceptance(error); const cause = this.cause(error); if (original.origin === "quantum" && ["sync_plan_required", "sync_storage_full"].includes(cause)) { const c = this.config!; for (const snapshot of await this.pending(key)) fs.rmSync(join(this.root, "outbox", snapshot.state.index), { recursive: true, force: true }); await this.run(c, await this.current(c, key), key, ticket, false, c, undefined, undefined, true); } if (cause !== "locked" && cause !== "sync_changed") { this.failure = { writer: this.receiving, cause }; try { atomic(join(this.root, "failure.json"), this.failure); this.logger("sync_pulse", { outcome: "denied" }); } catch {} } throw cause.startsWith("sync_") ? new ServiceError(cause, 503) : error instanceof VaultError || error instanceof ServiceError ? error : new VaultError("locked"); }
    finally { this.receiving = null; this.pulsing--; this.pair = null; this.numbered = false; this.leveled = false; }
  }
  private receiving: string | null = null;
  /** Pulses in progress, and a wait for the reads running beside them to end; the server sets the latter. */
  pulsing = 0; quiet: () => Promise<void> = async () => {};
  /** Counts the local writes that ran beside a pulse; one landing after the pulse read the store makes it start over before it replaces the store. */
  touched = 0;
  private async run(c: State, index: Index, key: CryptoKey, ticket: number, force: boolean, previous: State | null, joining?: { envelope: VaultState; blobs: SyncBlob[]; heads?: Head[]; preserve?: boolean; verify?: (envelope: VaultState) => Promise<void>; authorize?: () => void }, dataset?: string, readOnly = false) {
    const move = this.moving?.deviceId === c.deviceId ? this.moving : null, began = c.sequence;
    if (move && !move.fresh) move.frontier = await this.localFrontier(c);
    const beforeRecords = new Map(readOnly ? index.records.map(row => [row.operation.id, row] as const) : []); index = structuredClone(index); const appliedBefore = { ...index.applied }, rows = await this.vault.store.entries(), currentEnv = await this.vault.store.envelope(), env = { state: currentEnv.state ?? joining?.envelope!, version: currentEnv.version || 1 }, chunks = new Map<string, SyncBlob>(), publications: Publication[] = [], operations: SyncOperation[] = [];
    const pair = c.origin === "quantum" && c.folder ? this.dual(c) : null, seen = new Set<string>(joining ? [] : index.seen ?? deriveSeen(index)), relays: SyncOperation[] = [], delivered = new Set<string>(); let owed: Owed[] = pair ? [...index.owed ?? []] : [], numbered = this.numbered; this.numbered = false;
    if (!readOnly && (c.due || owed.length > OWED_LIMIT)) numbered = true;
    const rowMap = new Map(rows.map(row => [row.id.toLowerCase(), row]));
    for (const blob of joining?.blobs ?? []) chunks.set(blob.id, blob);
    const record = (op: SyncOperation) => index.records.find(row => row.operation.id.toLowerCase() === op.id.toLowerCase());
    const parents = new Map(index.kept.flatMap(item => item.operation.base ? [[item.operation.revision, item.operation.base] as const] : []));
    const set = (op: SyncOperation, localVersion: number, lineage?: string[]) => { seen.add(op.revision); const old = record(op), chain = lineage ?? ancestry(op, old, parents); if (old) { old.operation = op; old.localVersion = localVersion; old.lineage = chain; } else index.records.push({ operation: op, localVersion, lineage: chain }); };
    const make = (record: SyncOperation["record"], recordId: string, value: SyncOperation["value"], old?: RecordRow): SyncOperation => ({ record, id: recordId, revision: randomUUID(), base: old?.operation.revision ?? null, deviceId: c.deviceId, time: this.now(), value });
    const keep = (op: SyncOperation, fallback: SyncOperation, lineage?: string[], source = chunks) => { seen.add(op.revision); if (op.record === "settings") return; if (index.kept.some(item => item.operation.revision === op.revision) || index.dismissed?.includes(op.revision)) return; if (op.base) parents.set(op.revision, op.base); const entry = op.record === "entry" ? (op.value ?? fallback.value) as SyncEntry | null : null; index.kept.push({ operation: op, lineage: lineage ?? ancestry(op, record(op), parents), entry: entry?.sealed ?? null, blobs: op.record === "entry" && op.value ? (op.value as SyncEntry).chunks.map(chunkId => { const blob = source.get(chunkId); if (!blob) throw new VaultError("invalid"); return blob; }) : [] }); };
    if (!joining || joining.preserve) {
      let priorBlobs: Map<string, SyncBlob> | undefined;
      for (const row of rows) {
        const old = index.records.find(item => item.operation.id === row.id), value = { sealed: row.sealed, chunks: row.chunks };
        const equalVersion = old?.localVersion === row.version, prior = old?.operation.value as SyncEntry | null | undefined;
        if (old && (equalVersion || joining?.preserve) && prior?.sealed.iv === row.sealed.iv && prior.sealed.data === row.sealed.data && same(prior.chunks, row.chunks)) { old.localVersion = row.version; continue; }
        const op = make("entry", row.id, value, old); await this.validate(op, key);
        if (old && (equalVersion || joining?.preserve)) {
          // Older undos reused a local version. Keep the indexed revision, including any files since removed.
          if (equalVersion && previous && prior?.chunks.length) priorBlobs ??= new Map((await this.readSnapshot(join(this.root, "index", previous.index), previous, key)).chunks.map(blob => [blob.id, blob]));
          keep(old.operation, op, old.lineage, equalVersion ? priorBlobs : chunks);
        }
        operations.push(op); set(op, row.version);
      }
      for (const old of [...index.records]) if (!joining?.preserve && old.operation.record === "entry" && old.localVersion > 0 && !rowMap.has(old.operation.id.toLowerCase())) { const op = make("entry", old.operation.id, null, old); operations.push(op); set(op, 0); }
      const oldEnv = index.records.find(item => item.operation.id === "envelope"); if (joining?.preserve && oldEnv && same(oldEnv.operation.value, env.state)) oldEnv.localVersion = env.version; else if (oldEnv?.localVersion !== env.version) { const op = make("envelope", "envelope", env.state, oldEnv); if (joining?.preserve && oldEnv) keep(oldEnv.operation, op, oldEnv.lineage); operations.push(op); set(op, env.version); }
    }
    // A move or a turning on of Cosmic publishes no edit of its own: the round before it settled what was pending, so one found here landed after it and the caller starts again.
    if (this.settled && operations.length) throw new ServiceError("sync_changed", 503);
    // The choices: what the person changed here, this computer's own record when the sync has none, and that record's removal when it leaves. A round that joins takes them first.
    if (!joining && !this.settled && this.choices) for (const item of await this.choices.records()) {
      const old = index.records.find(row => row.operation.id === item.id), held = old?.operation.value ? await this.openChoice(old.operation, key) as object : null;
      let value: object | null = item.value, time = item.changed;
      if (this.retiring) { if (!item.own || !held) continue; value = null; time = this.now(); }
      // A record that left the sync stays out: only its own computer brings it back.
      else if (!item.always && !held) continue;
      else if (time !== undefined) { if (held && (isDeepStrictEqual(held, value) || old!.operation.time >= time)) continue; }
      // Never changed by the person: it goes with the oldest time there is, so it never replaces a choice somebody made.
      else if (!old) time = 0;
      else if (!held) time = this.now();
      else if (item.own && (held as { name: string }).name !== (value as { name: string }).name) { value = { ...held, name: (value as { name: string }).name }; time = this.now(); }
      else continue;
      const op = { ...make("settings", item.id, value && { sealed: await encryptJson(key, value, `settings:${item.id}`) }, old), time: time! };
      operations.push(op); set(op, 0);
    }
    // A checkpoint record carries the revisions it descends from. A held record that is one of them is superseded silently, a record that is among the held record's own ancestors is ignored, and anything else is concurrent and keeps its loser, exactly as the batches would.
    // An index written before lineage existed knows only the immediate base, and a chain past the cap is cut. The missing steps are looked up in this computer's own published batches (compaction of other writers never removes them) and the kept losers; what they cannot prove stays a conflict, because dropping a revision as an ancestor on a guess could lose a genuine losing head, while a kept duplicate is only restorable noise.
    // Where a walk needs more than the lineage knows it reads published batches of any writer, one at a time and only while the walk needs them: first those this computer had not applied before this round, newest first, then the rest. A batch is read once in the round, and no more than WALK_LIMIT.
    const links = new Map<string, string | null>(), loaded = new Set<string>(); let queue: { path: string; source: { deviceId: string; generationId: string }; sequence: number; packageId: string }[] | undefined, walked = 0;
    const learn = (path: string, operations: SyncOperation[]) => { loaded.add(path); for (const op of operations) if (!links.has(op.revision)) links.set(op.revision, op.base); };
    const queued = async () => {
      if (queue) return queue;
      const mine = writer(c), groups: { source: { deviceId: string; generationId: string }; fresh: boolean; items: { path: string; sequence: number; packageId: string }[] }[] = [];
      const own = (await this.transport(c).list(`writers/${mine}/batches`)).flatMap(name => { const m = syncPatterns.batch.exec(name); return m ? [{ path: `writers/${mine}/batches/${name}`, sequence: Number(m[1]), packageId: m[2] }] : []; });
      groups.push({ source: c, fresh: false, items: own });
      for (const [sourceId, names] of listed) { const [deviceId, generationId] = sourceId.split("/"), applied = appliedBefore[sourceId] ?? 0, path = (name: string) => `writers/${sourceId}/batches/${name}`; groups.push({ source: { deviceId, generationId }, fresh: true, items: names.filter(item => item.sequence > applied).map(item => ({ path: path(item.name), sequence: item.sequence, packageId: item.packageId })) }); groups.push({ source: { deviceId, generationId }, fresh: false, items: names.filter(item => item.sequence <= applied).map(item => ({ path: path(item.name), sequence: item.sequence, packageId: item.packageId })) }); }
      return queue = groups.flatMap(group => { const top = group.items.reduce((most, item) => Math.max(most, item.sequence), 0); return group.items.map(item => ({ ...item, source: group.source, order: [group.fresh ? 0 : 1, top - item.sequence, writer(group.source)] as const })); }).sort((x, y) => x.order[0] - y.order[0] || x.order[1] - y.order[1] || x.order[2].localeCompare(y.order[2]));
    };
    const more = async (): Promise<boolean> => {
      const items = await queued();
      while (items.length) {
        const item = items.shift()!; if (loaded.has(item.path)) continue; if (walked >= WALK_LIMIT) { items.length = 0; return false; } walked++;
        try { learn(item.path, ((await this.good(c, key, item.path, this.address(c, "batch", item.sequence, item.packageId, item.source as State))).value as SyncBatch).operations); return true; }
        catch (error) { if (!unusable(error)) throw error; }
      }
      return false;
    };
    // The base of a revision: null when it has none, undefined when no batch that is still there carries it.
    const parentOf = async (revision: string): Promise<string | null | undefined> => { for (;;) { if (links.has(revision)) return links.get(revision); if (!await more()) return undefined; } };
    const reaches = async (lineage: string[], base: string | null, revision: string) => { if (lineage.includes(revision)) return true; const visited = new Set<string>(); for (let at: string | null | undefined = lineage.at(-1) ?? base; at && !visited.has(at); at = parents.get(at) ?? await parentOf(at)) { if (at === revision) return true; visited.add(at); } return false; };
    const proves = (old: RecordRow, revision: string) => reaches(old.lineage, old.operation.base, revision);
    // A record of a checkpoint whose lineage stops short of the held one: it follows the held record when its chain, walked on through the batches, reaches it. A revision that is one of the held record's own ancestors, one without a base, or no batch left to read leaves it concurrent.
    const follows = async (old: RecordRow, chain: string[], base: string | null) => { const stop = new Set(old.lineage), visited = new Set<string>(); for (let at: string | null | undefined = chain.at(-1) ?? base; at && !visited.has(at); at = parents.get(at) ?? await parentOf(at)) { if (at === old.operation.revision) return true; if (stop.has(at)) return false; visited.add(at); } return false; };
    const apply = async (op: SyncOperation, fromCheckpoint = false, lineage?: string[]) => {
      const old = record(op); if (old?.operation.revision === op.revision || seen.has(op.revision) || !fromCheckpoint && (old?.lineage.includes(op.revision) || index.kept.some(item => item.operation.id.toLowerCase() === op.id.toLowerCase() && item.lineage?.includes(op.revision)))) return false; const chain = lineage ?? ancestry(op, old, parents);
      if (old) {
        if (fromCheckpoint && old.lineage.includes(op.revision)) return false;
        if (!(fromCheckpoint ? op.base === old.operation.revision || chain.includes(old.operation.revision) : op.base === old.operation.revision)) { if (fromCheckpoint && await proves(old, op.revision)) return false; if (!(fromCheckpoint && await follows(old, chain, op.base))) { const winner = syncWinner(old.operation, op); keep(winner === op ? old.operation : op, winner, winner === op ? old.lineage : chain); if (winner !== op) return true; } }
      }
      if (op.record === "envelope") { if (!same(env.state, op.value)) { env.state = stateInput(op.value); env.version++; } set(op, env.version, chain); return true; }
      if (op.record === "settings") { await this.validate(op, key); set(op, 0, chain); return true; }
      const entry = await this.validate(op, key);
      if (entry?.kind === "env") {
        for (const other of [...index.records]) { if (other.operation.id === op.id || other.operation.record !== "entry" || !other.operation.value) continue; const theirs = await this.validate(other.operation, key); if (theirs?.kind !== "env" || theirs.title !== entry.title) continue;
          const winner = syncWinner(other.operation, op); keep(winner === op ? other.operation : op, winner, winner === op ? other.lineage : chain);
          if (winner !== op) { set(op, 0, chain); return true; } rowMap.delete(other.operation.id.toLowerCase()); other.localVersion = 0;
        }
      }
      const before = rowMap.get(op.id.toLowerCase()); if (op.value) { const value = op.value as SyncEntry; const next = same(before?.sealed, value.sealed) ? before!.version : (before?.version ?? rows.find(row => row.id === op.id)?.version ?? 0) + 1; rowMap.set(op.id.toLowerCase(), { id: op.id, version: next, sealed: value.sealed, chunks: value.chunks }); set(op, next, chain); }
      else { rowMap.delete(op.id.toLowerCase()); set(op, 0, chain); }
      return true;
    };
    if (joining) { for (const item of [...index.records]) { const op = item.operation; index.records = index.records.filter(row => row !== item); await apply(op, false, item.lineage); } }
    const outgoing = async (op: SyncOperation, held: SyncBlob[] = []) => { if (op.record !== "entry" || !op.value) return; for (const chunkId of (op.value as SyncEntry).chunks) { let blob = chunks.get(chunkId) ?? held.find(item => item.id === chunkId); if (!blob) { blob = { id: chunkId, sealed: await this.vault.store.getChunk(chunkId) }; chunks.set(chunkId, blob); } const path = `writers/${writer(c)}/blobs/${chunkId}.vsync`; if (!publications.some(item => item.path === path)) { let bytes; try { const found = await this.good(c, key, path, this.address(c, "blob", 0, chunkId), SYNC_BLOB_CAP); bytes = found.bytes; const opened = found.value as SyncBlob; if (!same(opened, blob)) throw new VaultError("conflict"); } catch (error) { if (!missing(error)) throw error; bytes = await sealSync(key, this.address(c, "blob", 0, chunkId), blob); } publications.push({ path, bytes }); } } };
    if (!readOnly) for (const op of operations) await outgoing(op);
    // Owed operations go out under this computer's own id, before any edit of the same record, so a reader meets them in the order they happened.
    if (pair && !readOnly && owed.length) {
      const plan = await relayable(pair, owed, new Set(operations.map(op => op.id.toLowerCase())), this.now(), this.owedAt); owed = plan.keep;
      for (const item of plan.send) {
        const op = { ...item.operation, deviceId: c.deviceId };
        try { await outgoing(op, index.kept.find(kept => kept.operation.revision === op.revision)?.blobs); relays.push(op); this.owedAt.delete(op.revision); }
        catch (error) { if (!(error instanceof VaultError && error.code === "not_found")) throw error; numbered = true; }
      }
    }
    const batches: SyncOperation[][] = []; let batch: SyncOperation[] = [], size = 0;
    if (!readOnly) for (const op of [...relays, ...operations]) { const length = Buffer.byteLength(JSON.stringify(op)); if (batch.length && (size + length > 5 * 1024 * 1024 || batch.some(item => item.id.toLowerCase() === op.id.toLowerCase()))) { batches.push(batch); batch = []; size = 0; } batch.push(op); size += length; } if (batch.length) batches.push(batch);
    for (const operations of batches) { c = { ...c, sequence: c.sequence + 1 }; const packageId = randomUUID(); publications.push({ path: `writers/${writer(c)}/batches/${c.sequence}-${packageId}.vsync`, bytes: await sealSync(key, this.address(c, "batch", c.sequence, packageId), { operations }) }); index.applied[writer(c)] = c.sequence;
      for (const op of operations.filter(op => op.record === "envelope")) { const packageId = randomUUID(), bytes = JSON.parse(await sealSync(key, this.address(c, "envelope", c.sequence, packageId), op)); publications.push({ path: `writers/${writer(c)}/envelopes/${c.sequence}-${packageId}.vsync`, bytes: JSON.stringify({ ...bytes, envelope: op.value, time: op.time }) }); }
    }
    // Validate every incoming package and blob before preparing any local or folder writes.
    const incoming: { op: SyncOperation; blobs: SyncBlob[]; restored?: true; lineage?: string[]; path?: string }[] = [];
    const sources = await this.writers(c, dataset !== undefined);
    if (!sources.some(source => writer(source) === writer(c)) && sources.length >= SYNC_WRITER_LIMIT) throw new VaultError("limited");
    const listed = new Map<string, { source: (typeof sources)[number]; sequence: number; name: string; packageId: string }[]>(), checkpointOnly = new Map<string, number>();
    for (const source of sources) {
      const sourceId = writer(source); if (sourceId === writer(c)) continue; this.receiving = sourceId;
      const names = (await this.transport(c).list(`writers/${sourceId}/batches`)).map(name => ({ name, match: syncPatterns.batch.exec(name) })).filter(item => item.match).map(item => ({ source, sequence: Number(item.match![1]), name: item.name, packageId: item.match![2] })).sort((a, b) => a.sequence - b.sequence);
      const future = names.filter(item => item.sequence > (index.applied[sourceId] ?? 0)); if (new Set(future.map(item => item.sequence)).size !== future.length) throw new VaultError("invalid"); listed.set(sourceId, names);
      // A numbered checkpoint holds what no batch of its writer does: one newer than the batches listed and than what was applied is a gap.
      const top = await this.newest(c, sourceId); if (top > Math.max(index.applied[sourceId] ?? 0, names.at(-1)?.sequence ?? 0)) checkpointOnly.set(sourceId, top);
    }
    // A computer that stayed offline past a compaction no longer finds the batches that follow what it applied. Checkpoints stand in for them, newest first, until no writer has a gap left; one that cannot be used is passed over.
    const gap = () => { for (const [sourceId, names] of listed) { let at = index.applied[sourceId] ?? 0; if ((checkpointOnly.get(sourceId) ?? 0) > at) return sourceId; for (const item of names) { if (item.sequence <= at) continue; if (item.sequence !== at + 1) return sourceId; at = item.sequence; } } return null; };
    const heads = new Map<string, Head>((joining?.heads ?? []).map(head => [head.op.revision, head])), restored = new Map<string, { op: SyncOperation; blobs: SyncBlob[]; lineage: string[] }[]>(); let found: Awaited<ReturnType<Sync["checkpoints"]>> | undefined, next = 0, taken = 0; const used = new Set<string>();
    const reconcile = !!move && !move.fresh;
    for (let sourceId = gap() ?? (reconcile ? "" : null); sourceId !== null; sourceId = gap() ?? (reconcile ? "" : null)) {
      this.receiving = sourceId; found ??= await this.checkpoints(c, key); let result: Awaited<ReturnType<Sync["usable"]>> | undefined;
      while (!result && next < found.candidates.length) { const candidate = found.candidates[next++]; if (reconcile && used.has(writer(candidate.source))) continue; try { result = await this.usable(c, key, candidate, true); used.add(writer(candidate.source)); } catch (failure) { if (!unusable(failure)) throw failure; found.error ??= failure; } }
      if (!result) { if (!sourceId && taken) break; throw taken ? new ServiceError("sync_gap", 503) : found.error ?? new ServiceError("sync_gap", 503); } taken++;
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
        const path = `writers/${sourceId}/batches/${name}`, value = (await this.good(c, key, path, this.address(c, "batch", seq, packageId, source as State))).value as SyncBatch; learn(path, value.operations);
        for (const op of value.operations) { if (incoming.length >= 10000) throw new VaultError("limited"); if (op.deviceId !== source.deviceId) throw new VaultError("invalid"); if (seen.has(op.revision)) { if (pair?.both(path)) delivered.add(op.revision); continue; } await this.validate(op, key); incoming.push({ op, blobs: await this.blobs(c, source, op, key), path }); } last = seq;
      } if (last > 0) index.applied[sourceId] = last;
    }
    this.receiving = null;
    const computers = [...new Set([...sources.map(source => source.deviceId), c.deviceId])], lastSynced = new Date(this.now()).toISOString();
    const expired = index.records.some(row => row.operation.value === null && this.now() - row.operation.time >= SYNC_TOMBSTONE_MS);
    if (!force && !joining && !dataset && !operations.length && !relays.length && !numbered && !incoming.length && same(index.applied, appliedBefore) && !expired && c.operations < SYNC_CHECKPOINT_OPS && previous?.deviceId === c.deviceId && previous.generationId === c.generationId && fs.existsSync(join(this.root, "index", c.index, "parts.json")) && fs.existsSync(join(this.root, "index", c.index, "versions.json"))) {
      // No snapshot, staging store, index or kept files on an idle pulse.
      c = { ...c, lastSynced, computers, failure: null }; this.check(ticket); atomic(join(this.root, "state.json"), c); this.config = c; this.failure = null;
      fs.rmSync(join(this.root, "failure.json"), { force: true }); await this.adopt(index, key); return;
    }
    for (const row of rows) for (const chunkId of row.chunks) if (!chunks.has(chunkId)) chunks.set(chunkId, { id: chunkId, sealed: await this.vault.store.getChunk(chunkId) });
    const fresh: { op: SyncOperation; path: string }[] = [];
    // An operation is applied after the one it is based on when both were read in this round; writers are read one after the other, so a later slice of a chain can come before the slice it follows.
    const ordered: typeof incoming = [], position = new Map<string, number[]>(), done = new Set<number>(), emitted = new Set<string>();
    incoming.forEach((item, at) => { if (!item.restored) position.set(item.op.revision, [...position.get(item.op.revision) ?? [], at]); });
    for (let at = 0; at < incoming.length; at++) {
      const stack = [at], queued = new Set(stack);
      while (stack.length) {
        const top = stack.at(-1)!, item = incoming[top];
        if (done.has(top)) { stack.pop(); continue; }
        const base = !item.restored && item.op.base && !emitted.has(item.op.base) ? (position.get(item.op.base) ?? []).find(other => !queued.has(other)) : undefined;
        if (base !== undefined) { queued.add(base); stack.push(base); continue; }
        done.add(top); stack.pop(); ordered.push(item); emitted.add(item.op.revision);
      }
    }
    for (const item of ordered) { for (const blob of item.blobs) { const existing = chunks.get(blob.id); if (existing && !same(existing, blob)) throw new VaultError("conflict"); chunks.set(blob.id, blob); }
      const taken = await apply(item.op, item.restored, item.lineage); if (item.path && pair?.both(item.path)) delivered.add(item.op.revision);
      if (taken && pair) { if (item.restored) numbered = true; else if (item.path) fresh.push({ op: item.op, path: item.path }); } }
    if (pair) {
      for (const item of fresh) if (!delivered.has(item.op.revision) && !owed.some(other => other.operation.revision === item.op.revision)) owed.push({ operation: item.op, path: item.path });
      if (owed.length > OWED_LIMIT) numbered = true; else if (fresh.length && owed.length) this.again = true;
    }
    // A kept losing head a recovered checkpoint carries is kept exactly once: not when this computer holds or kept it, not when it only precedes the held record or another kept head, and not when it was resolved here.
    const covered = new Set<string>(); for (const row of index.records) { covered.add(row.operation.revision); row.lineage.forEach(revision => covered.add(revision)); }
    for (const item of index.kept) { covered.add(item.operation.revision); (item.lineage ?? ancestry(item.operation, undefined, parents)).forEach(revision => covered.add(revision)); }
    for (const head of heads.values()) head.lineage.forEach(revision => covered.add(revision));
    for (const revision of seen) covered.add(revision);
    for (const head of heads.values()) { if (covered.has(head.op.revision) || index.dismissed?.includes(head.op.revision)) continue;
      // The bounded lineages can stop short of a long chain this computer published itself; its surviving batches still prove the ancestry.
      const sameId = (other: SyncOperation) => other.id.toLowerCase() === head.op.id.toLowerCase(); let ancestor = false;
      for (const row of index.records) if (!ancestor && sameId(row.operation) && await proves(row, head.op.revision)) ancestor = true;
      for (const item of index.kept) if (!ancestor && sameId(item.operation) && await reaches(item.lineage ?? ancestry(item.operation, undefined, parents), item.operation.base, head.op.revision)) ancestor = true;
      if (ancestor) continue; if (head.op.base) parents.set(head.op.revision, head.op.base); const fallback = record(head.op)?.operation.value as SyncEntry | null | undefined; index.kept.push({ operation: head.op, lineage: head.lineage, entry: head.op.record === "entry" ? ((head.op.value ?? fallback) as SyncEntry | null)?.sealed ?? null : null, blobs: head.blobs }); if (pair) numbered = true; }
    if (rowMap.size > 4096 || chunks.size > 6400) throw new VaultError("limited");
    // A suppressed same-project record stays indexed so it cannot be captured as a new deletion.
    const liveChunks = new Set([...rowMap.values()].flatMap(row => row.chunks)); if ([...rowMap.values()].flatMap(row => row.chunks).length !== liveChunks.size) throw new VaultError("conflict");
    index.records = index.records.filter(row => row.operation.value !== null || this.now() - row.operation.time < SYNC_TOMBSTONE_MS);
    if (readOnly) for (const op of operations) { const row = record(op); if (row?.operation.revision === op.revision) { const before = beforeRecords.get(op.id); if (before) { row.operation = before.operation; row.localVersion = before.localVersion; row.lineage = before.lineage; } else index.records = index.records.filter(item => item !== row); } }
    c = { ...c, index: move?.index ?? randomUUID(), operations: c.operations + (readOnly ? 0 : operations.length + relays.length) + incoming.length, lastSynced, failure: null, computers, conflicts: index.kept.length };
    if (c.origin === "folder" || c.folder) c.shared ||= (pair ? pair.listed("folder", "writers") ?? [] : computers).some(device => device !== c.deviceId && syncPatterns.writer.test(device));
    if (joining?.verify) c.operations = SYNC_CHECKPOINT_OPS;
    if (!joining?.verify && !readOnly && (force || numbered || c.operations >= SYNC_CHECKPOINT_OPS)) {
      // A numbered checkpoint is the newest thing a destination holds of this writer, so a reader behind it reads it instead of the batches below it: those are copied first from the other destination, as far as it has them.
      if (pair && !this.leveled && (numbered || !c.sequence && move)) { this.leveled = true; await catchUp(pair, { datasetId: c.datasetId, deviceId: c.deviceId, generationId: c.generationId, sequence: began }, key); }
      if (numbered || !c.sequence && move) { c.sequence += 1; index.applied[writer(c)] = c.sequence; }
      for (const row of index.records) if (row.localVersion > 0) await outgoing(row.operation);
      // The kept losing revisions travel with the checkpoint, their blobs published under this writer so compaction of the original writer cannot take them.
      for (const item of index.kept) await outgoing(item.operation, item.blobs);
      const rowsOut = index.records.filter(row => row.operation.record !== "entry" || row.localVersion > 0 || row.operation.value === null), groups: { records: SyncOperation[]; lineage: Record<string, string[]>; kept: SyncKept[] }[] = [{ records: [], lineage: {}, kept: [] }]; let size = 0;
      const room = (length: number) => { if (size + length > 5 * 1024 * 1024) { groups.push({ records: [], lineage: {}, kept: [] }); size = 0; } size += length; };
      for (const row of rowsOut) { room(Buffer.byteLength(JSON.stringify(row))); groups.at(-1)!.records.push(row.operation); if (row.lineage.length) groups.at(-1)!.lineage[row.operation.id] = row.lineage; }
      for (const item of index.kept) { const head = { operation: item.operation, lineage: item.lineage ?? ancestry(item.operation, undefined, parents) }; room(Buffer.byteLength(JSON.stringify(head))); groups.at(-1)!.kept.push(head); }
      const checkpointId = randomUUID(), time = this.now(); for (let part = 1; part <= groups.length; part++) publications.push({ path: `writers/${writer(c)}/checkpoints/${c.sequence}-${checkpointId}-${part}-${groups.length}.vsync`, bytes: await sealSync(key, this.address(c, "checkpoint", c.sequence, checkpointId), { records: groups[part - 1].records, applied: index.applied, lineage: groups[part - 1].lineage, ...groups[part - 1].kept.length ? { kept: groups[part - 1].kept } : {}, time, part, parts: groups.length }) }); c.checkpoint = c.sequence; c.operations = 0; if (numbered) { owed = []; delete c.due; }
    }
    // A numbered checkpoint this round could not publish stays owed in the state, and the list of operations it would have replaced is dropped.
    if (readOnly && numbered || owed.length > OWED_LIMIT) { c.due = true; owed = []; }
    index.seen = [...seen].slice(-SEEN_LIMIT); if (owed.length) index.owed = owed; else delete index.owed;
    if (dataset) publications.push({ path: "dataset.vsync", bytes: dataset });
    this.check(ticket); const snapshot: Snapshot = { index, rows: [...rowMap.values()], envelope: env, chunks: [...chunks.values()].filter(blob => liveChunks.has(blob.id)), state: c, publications, before: { rows, envelope: currentEnv } }; this.prepare(); const path = join(this.root, "outbox", c.index);
    try {
      await this.saveSnapshot(join(path, "snapshot"), snapshot, key, ticket); this.check(ticket);
      if (!joining?.verify) atomic(join(path, "state.json"), c);
      await this.finish(snapshot, key, ticket, previous, joining?.verify ? { verify: joining.verify, authorize: joining.authorize! } : undefined);
    }
    catch (error) { if (joining?.verify || this.cause(error) === "locked") try { fs.rmSync(path, { recursive: true, force: true }); } catch {} throw error; }
    await this.adopt(snapshot.index, key);
  }
  private async finish(snapshot: Snapshot, key: CryptoKey, ticket: number, previous: State | null, joining?: { verify: (envelope: VaultState) => Promise<void>; authorize: () => void }) {
    this.checkCopyStop(snapshot.state);
    if (fs.existsSync(join(this.root, "commit.json"))) recoverSync(this.home);
    const c = snapshot.state, path = join(this.root, "outbox", c.index), transport = this.transport(c), written: string[] = [], removed: Publication[] = []; this.check(ticket); const mark = this.touched;
    const move = this.moving?.deviceId === c.deviceId ? this.moving : null;
    const currentRows = await this.vault.store.entries(), currentEnv = await this.vault.store.envelope(), plannedRows = new Map(snapshot.rows.map(row => [row.id.toLowerCase(), row])), currentChunks = new Map(snapshot.chunks.map(blob => [blob.id, blob]));
    if (transport instanceof PairTransport) transport.beginCommit(move && c.folder ? "folder" : this.adding ? "cosmic" : null);
    if (move && (move.mark !== mark || !same(currentRows, snapshot.before.rows) || !same(currentEnv, snapshot.before.envelope))) throw new ServiceError("sync_changed", 503);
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
    for (const name of fs.readdirSync(join(this.home, "store"))) { const match = /^(?:chunk|deleted)-(.+)\.json$/.exec(name); if (match && syncPatterns.writer.test(match[1])) names.push(name); }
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
        if (expected > row.version) {
          const record = snapshot.index.records.find(item => item.operation.id === row.id);
          if (record?.localVersion === row.version) record.localVersion = expected;
          row.version = expected;
        }
      }
      if (move || joining) {
        const inventory = (rows: StoredEntry[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
        if (!same(inventory(await store.entries()), inventory(snapshot.rows)) || !same(await store.envelope(), snapshot.envelope)) throw new ServiceError("local_verify", 503);
        for (const blob of snapshot.chunks) if (!same(await store.getChunk(blob.id), blob.sealed)) throw new ServiceError("local_verify", 503);
      }
    }); this.check(ticket);
    } catch (error) { this.check(ticket); if (this.cause(error) !== "locked") { await this.quiet(); if (this.touched !== mark) throw new ServiceError("sync_changed", 503); } throw error; }
    const keptFiles: { name: string; value: Sealed }[] = [];
    for (const kept of snapshot.index.kept) { const name = `${kept.operation.revision}.json`; if (!fs.existsSync(join(this.root, "kept", name))) keptFiles.push({ name, value: await encryptJson(key, { ...kept, blobs: [] }, `sync-kept:${c.datasetId}:${kept.operation.revision}`) }); this.check(ticket); for (const blob of kept.blobs) { const name = `${kept.operation.revision}-${blob.id}.json`; if (!fs.existsSync(join(this.root, "kept", name))) keptFiles.push({ name, value: await encryptJson(key, blob, `sync-kept-blob:${c.datasetId}:${kept.operation.revision}:${blob.id}`) }); this.check(ticket); } }
    try {
      if ((c.origin === "folder" || c.folder) && c.local && c.shared && !joining && snapshot.publications.length) {
        const root = join(c.folder, namespace, c.datasetId);
        try { await folderIdentity(c.folder, c.datasetId, c.local); await createDirectory(join(root, sharedMarker), root, c.local.dataset); }
        catch (error) { if (c.origin === "folder" || move) throw error; this.roundOut.add("folder"); this.roundProblems.set("folder", error); }
      }
      for (const item of snapshot.publications) { this.check(ticket); this.checkCopyStop(c); if (await transport.write(item.path, item.bytes, item.path === "dataset.vsync" && (previous === null || !!move || !!this.adding))) written.push(item.path); this.check(ticket); }
      if (move) {
        c.local = await this.local.verifyDestination(move, c.folder, c.datasetId, writer(c), c.local, snapshot.publications, async () => {
          await this.quiet(); move.authorize(); this.check(ticket);
          if (this.touched !== mark) throw new ServiceError("sync_changed", 503);
        });
        if (!move.fresh && move.frontier !== await this.localFrontier(c)) throw new ServiceError("sync_changed", 503);
      }
      if (joining) await joining.verify(snapshot.envelope.state);
      const garbage = !move && snapshot.publications.some(item => item.path.startsWith(`writers/${writer(c)}/checkpoints/`)) ? await this.compact(c, snapshot.index, key, ticket) : [];
      for (const item of garbage) { this.check(ticket); await transport.remove(item.path); removed.push(item); this.check(ticket); }
      if (!same(currentEnv.state, snapshot.envelope.state)) { this.check(ticket); await this.disableHello(); }
      await this.saveSnapshot(join(this.root, "index", c.index), { ...snapshot, publications: [] }, key, ticket); this.check(ticket); atomic(join(this.root, "index", c.index, "versions.json"), { envelope: snapshot.index.records.find(row => row.operation.record === "envelope")?.localVersion ?? 0, rows: snapshot.index.records.filter(row => row.operation.record === "entry" && row.localVersion > 0).map(row => ({ id: row.operation.id, version: row.localVersion, digest: entryDigest(row.operation.value as SyncEntry) })) }); await this.quiet(); this.check(ticket); if (this.touched !== mark) throw new ServiceError("sync_changed", 503);
      // No async boundary exists between the final ticket check and the durable state pointer.
      this.checkCopyStop(c);
      if (move) { move.authorize(); this.check(ticket); this.local.phase("switching"); }
      if (joining) { joining.authorize(); this.check(ticket); }
      this.logger("sync_pulse", { outcome: "allowed" }); atomic(join(this.root, "commit.json"), { next: c, previous }); const backup = join(this.root, "previous"), store = join(this.home, "store");
      fs.renameSync(store, backup);
      try { fs.renameSync(stage, store); for (const item of keptFiles) atomic(join(this.root, "kept", item.name), item.value); atomic(join(this.root, "state.json"), c); }
      catch (error) { if (fs.existsSync(store)) fs.rmSync(store, { recursive: true }); fs.renameSync(backup, store); fs.rmSync(join(this.root, "commit.json"), { force: true }); throw error; }
      this.config = c; this.failure = null;
    } catch (error) {
      for (const item of removed.reverse()) await transport.write(item.path, item.bytes);
      if (!move) for (const name of written.reverse()) await transport.remove(name, name === "dataset.vsync" && (previous === null || !!this.adding));
      fs.rmSync(join(this.root, "index", c.index), { recursive: true, force: true }); throw error;
    }
    try {
      fs.rmSync(join(this.root, "previous"), { recursive: true }); fs.unlinkSync(join(this.root, "commit.json")); fs.rmSync(path, { recursive: true });
      fs.rmSync(join(this.root, "failure.json"), { force: true });
      const keptNames = new Set(snapshot.index.kept.flatMap(kept => [`${kept.operation.revision}.json`, ...kept.blobs.map(blob => `${kept.operation.revision}-${blob.id}.json`)]));
      for (const name of fs.readdirSync(join(this.root, "kept"))) if (!keptNames.has(name)) fs.unlinkSync(join(this.root, "kept", name));
      for (const name of fs.readdirSync(join(this.root, "index"))) if (syncPatterns.writer.test(name) && name !== c.index) fs.rmSync(join(this.root, "index", name), { recursive: true });
    } catch { /* The private pointer committed. Startup or the next commit clears its journal. */ }
  }
  private async compact(c: State, index: Index, key: CryptoKey, ticket: number): Promise<Publication[]> {
    if (!c.checkpoint) return []; const transport = this.transport(c), prefix = `writers/${writer(c)}`, cutoff = this.now() - SYNC_COMPACT_MS, garbage: Publication[] = [];
    const referenced = new Set(index.records.flatMap(row => row.operation.record === "entry" && row.operation.value ? (row.operation.value as SyncEntry).chunks : []).concat(index.kept.flatMap(kept => kept.blobs.map(blob => blob.id))));
    const reference = (ops: SyncOperation[]) => { for (const op of ops) if (op.record === "entry" && op.value) for (const chunkId of (op.value as SyncEntry).chunks) referenced.add(chunkId); };
    for (const name of await transport.list(`${prefix}/batches`)) { const m = syncPatterns.batch.exec(name); if (!m) continue; let found: Awaited<ReturnType<Sync["good"]>>; try { found = await this.good(c, key, `${prefix}/batches/${name}`, this.address(c, "batch", Number(m[1]), m[2])); } catch (error) { if (unusable(error)) continue; throw error; } const { bytes, value } = found, batch = value as SyncBatch; this.check(ticket); if (Number(m[1]) < c.checkpoint && batch.operations.every(op => op.time < cutoff)) garbage.push({ path: `${prefix}/batches/${name}`, bytes }); else reference(batch.operations); }
    for (const name of await transport.list(`${prefix}/checkpoints`)) { const m = syncPatterns.checkpoint.exec(name); if (!m) continue; let checkpoint: SyncCheckpoint; try { checkpoint = (await this.good(c, key, `${prefix}/checkpoints/${name}`, this.address(c, "checkpoint", Number(m[1]), m[2]))).value as SyncCheckpoint; } catch (error) { if (unusable(error)) continue; throw error; } this.check(ticket); reference([...checkpoint.records, ...(checkpoint.kept ?? []).map(item => item.operation)]); }
    for (const name of await transport.list(`${prefix}/blobs`)) { const m = syncPatterns.blob.exec(name); if (m && !referenced.has(m[1])) { garbage.push({ path: `${prefix}/blobs/${name}`, bytes: await transport.read(`${prefix}/blobs/${name}`, SYNC_BLOB_CAP) }); this.check(ticket); } } return garbage;
  }
  async conflicts(): Promise<SyncConflict[]> {
    const c = this.config; if (!c) throw new ServiceError("sync_unconfigured"); const ticket = this.vault.memory.ticket(), key = this.check(ticket), index = await this.current(c, key), result: SyncConflict[] = [];
    for (const kept of index.kept) { const entry = kept.entry ? validateEntry(await decryptJson(key, kept.entry, `entry:${kept.operation.id}`)) : null; result.push({ id: kept.operation.revision, kind: entry?.kind ?? null, title: entry?.title ?? "", deviceId: kept.operation.deviceId, time: new Date(kept.operation.time).toISOString(), deleted: kept.operation.value === null }); } this.check(ticket); return result;
  }
  // Commits a new state over the current index and store without publishing anything: the index is saved again under the next state's own name.
  private async rewrite(c: State, key: CryptoKey, ticket: number, edit: (snapshot: Snapshot, rows: StoredEntry[], envelope: { state: VaultState | null; version: number }, chunks: Map<string, SyncBlob>) => Promise<void> | void, next?: State) {
    const snapshot = await this.readSnapshot(join(this.root, "index", c.index), c, key);
    const rows = await this.vault.store.entries(), envelope = await this.vault.store.envelope(), chunks = new Map<string, SyncBlob>(); if (!envelope.state) throw new VaultError("not_found");
    for (const row of rows) for (const chunkId of row.chunks) if (!chunks.has(chunkId)) chunks.set(chunkId, { id: chunkId, sealed: await this.vault.store.getChunk(chunkId) });
    snapshot.before = { rows, envelope }; snapshot.rows = structuredClone(rows); snapshot.envelope = { state: envelope.state, version: envelope.version }; snapshot.state = next ?? { ...c, index: randomUUID() }; snapshot.publications = [];
    await edit(snapshot, rows, envelope, chunks);
    const claims = new Set(snapshot.rows.flatMap(row => row.chunks)); snapshot.chunks = [...chunks.values()].filter(blob => claims.has(blob.id)); this.check(ticket);
    const path = join(this.root, "outbox", snapshot.state.index);
    try { await this.saveSnapshot(join(path, "snapshot"), snapshot, key, ticket); this.check(ticket); atomic(join(path, "state.json"), snapshot.state); await this.finish(snapshot, key, ticket, c); }
    catch (error) { if (this.cause(error) === "locked") try { fs.rmSync(path, { recursive: true, force: true }); } catch {} throw error; }
  }
  async resolveConflict(conflictId: string, restore: boolean) {
    id(conflictId); const c = this.config; if (!c) throw new ServiceError("sync_unconfigured"); const ticket = this.vault.memory.ticket(), key = this.check(ticket);
    await this.rewrite(c, key, ticket, async (snapshot, rows, envelope, chunks) => {
      const kept = snapshot.index.kept.find(item => item.operation.revision === conflictId); if (!kept) throw new VaultError("not_found");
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
      snapshot.index.kept = snapshot.index.kept.filter(item => item !== kept); snapshot.index.dismissed = [...snapshot.index.dismissed ?? [], conflictId].slice(-DISMISSED_LIMIT); snapshot.state = { ...c, index: randomUUID(), conflicts: snapshot.index.kept.length };
    });
    return { ok: true as const };
  }
  // Cosmic off with a folder in use: the folder keeps the same writer and publishes a numbered checkpoint, and "remove copies" touches Cosmic only, first, so a failure changes nothing.
  private async cosmicOff(c: State, remove: boolean) {
    const ticket = this.vault.memory.ticket(), key = this.check(ticket); this.prepare();
    if (remove) { if (c.binding !== binding(this.home)) throw new VaultError("conflict"); await this.cosmicTransport(c).leave(); }
    const { quantum: _quantum, cursor: _cursor, copy: _copy, remoteId: _remote, ...rest } = c, next: State = { ...rest, origin: "folder", quantum: null, due: true, failure: null, index: randomUUID() };
    this.pulsing++;
    try {
      await this.rewrite(c, key, ticket, () => {}, next);
      this.clearCopyStop();
      for (const name of ["quantum-setup.json", "quantum-switch.json", "failure.json"]) fs.rmSync(join(this.root, name), { force: true });
      fs.rmSync(join(this.root, "outbox"), { recursive: true, force: true }); this.prepared = false; this.failure = null; this.destinations.cosmic = { problem: null, success: null }; this.saveDestinations();
    } finally { this.pulsing--; }
    try { await this.pulse(); } catch { /* The checkpoint stays due for the next round. */ }
    return { ok: true as const };
  }
  /** Before this computer leaves or is erased: its own record goes from the sync, as far as the sync answers. */
  async retire() {
    if (!this.config || !this.choices) return;
    this.retiring = true;
    try { await this.pulse(); } catch {} finally { this.retiring = false; }
  }
  async leave(remove: boolean) {
    if (!this.config) throw new ServiceError("sync_unconfigured");
    // Turning Cosmic off keeps this computer in the sync, through its folder.
    if (this.config.origin === "quantum" && this.config.folder) return this.depart(remove);
    await this.retire();
    // Still leaving: a move's own round must not put the record back.
    this.retiring = true;
    try { const result = await this.depart(remove); await this.choices?.forget(); return result; }
    finally { this.retiring = false; }
  }
  private async depart(remove: boolean) {
    const c = this.config!;
    if (c.origin === "folder") {
      await this.moveLocal(await this.checkLocalTarget(this.home, "move"), () => {}, remove);
      return { ok: true as const };
    }
    if (c.folder) return this.cosmicOff(c, remove);
    this.prepare();
    if (remove) { if (c.binding !== binding(this.home)) throw new VaultError("conflict"); const transport = this.transport(c); if (!(transport instanceof QuantumTransport)) throw new VaultError("invalid"); await transport.leave(); }
    writeLocalRecord(join(this.root, "detached.json"), c);
    for (const name of ["quantum-setup.json", "quantum-switch.json", "state.json", "failure.json"]) fs.rmSync(join(this.root, name), { force: true });
    fs.rmSync(join(this.root, "outbox"), { recursive: true, force: true });
    this.prepared = false; this.config = null; this.failure = null;
    this.clearCopyStop();
    return { ok: true as const };
  }
}
