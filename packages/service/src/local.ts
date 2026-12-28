import fs from "node:fs";
import { lstat, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomInt, randomUUID } from "node:crypto";
import { id, SYNC_BLOB_CAP, SYNC_PACKAGE_CAP, SYNC_FILE_LIMIT, SYNC_WRITER_LIMIT, SYNC_FORMAT, SYNC_VERSION, sealed, shape, openSync, syncPatterns } from "vault-core";
import type { LocalInspection, LocalView } from "../../client/src/types.ts";
import { ServiceError } from "./errors.ts";
import { createDirectory, descriptor, directoryIdentity, folderIdentity, listDirectory, localError, localPath, missingPath, namespace, probe, removeEmpty, samePath, sharedMarker, validIdentity } from "./local-path.ts";
import type { FolderIdentity } from "./local-path.ts";
import { FolderTransport } from "./folder-transport.ts";

type Target = Awaited<ReturnType<typeof import("./local-path.ts").inspectFolder>>;
type Selection = Target & { owner: string; expires: number; token: string; revision: number; purpose: "move" | "join" };
export type OldFolder = { path: string; datasetId: string; deviceId: string; stamp: FolderIdentity; shared: boolean; keep?: true };
type Move = { id: string; before: string | null; after: string | null; phase: "prepared" | "copying" | "verifying" | "switching" | "cleanup"; old: OldFolder | null };
export type MoveDestination = { root: string; final: string; directory: string; dataset: string; fresh: boolean };

export function writeLocalRecord(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, path);
    flushDirectory(dirname(path));
  } finally { fs.rmSync(temporary, { force: true }); }
}

export function flushDirectory(path: string) {
  if (process.platform === "win32") return;
  const fd = fs.openSync(path, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export class Local {
  revision = randomInt(1, 2 ** 46);
  activity: "moving" | "checking" | null = null;
  private selections = new Map<string, Selection>();
  private journal: Move | null = null;
  private deferred = new Map<string, Move>();
  private file: string;
  private now: () => number;
  constructor(root: string, now: () => number) { this.file = join(root, "local-move.json"); this.now = now; }

  load(index: string | null) {
    try {
      for (const name of fs.readdirSync(dirname(this.file))) {
        if (!name.startsWith("local-cleanup-") || !name.endsWith(".json") || !syncPatterns.writer.test(name.slice(14, -5))) continue;
        const path = join(dirname(this.file), name), record = this.read(path);
        if (record.phase !== "cleanup" || record.id !== name.slice(14, -5)) throw new ServiceError("local_verify", 503);
        this.deferred.set(path, record);
      }
      const journal = this.read(this.file);
      this.journal = journal;
      if (journal.phase === "cleanup" || index === journal.after && journal.phase === "switching") this.phase("cleanup");
      else if (index === journal.before) {
        if (journal.after) fs.rmSync(join(this.file, "..", "outbox", journal.after), { recursive: true, force: true });
        this.clear();
      }
      else throw new ServiceError("local_verify", 503);
    } catch (error) { if (!missingPath(error)) throw localError(error); }
  }
  private read(path: string): Move {
    const stat = fs.lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) throw new ServiceError("local_verify", 503);
    const journal = JSON.parse(fs.readFileSync(path, "utf8")) as Move;
    id(journal.id); if (journal.before !== null) id(journal.before); if (journal.after !== null) id(journal.after);
    if (!["prepared", "copying", "verifying", "switching", "cleanup"].includes(journal.phase) || journal.before === journal.after) throw new ServiceError("local_verify", 503);
    if (journal.old) {
      id(journal.old.datasetId); id(journal.old.deviceId);
      const { stamp } = journal.old;
      if (!validIdentity(stamp.directory) || !validIdentity(stamp.dataset) || !/^[a-f0-9]{64}$/.test(stamp.descriptor) || typeof journal.old.shared !== "boolean") throw new ServiceError("local_verify", 503);
    }
    return journal;
  }

  select(target: Target, owner: string, token: string, purpose: Selection["purpose"], kind: LocalInspection["kind"]): LocalInspection {
    for (const [handle, value] of this.selections) if (this.now() >= value.expires || value.owner === owner) this.selections.delete(handle);
    const selection = randomUUID();
    this.selections.set(selection, { ...target, owner, token, purpose, revision: this.revision, expires: this.now() + 300000 });
    return { path: target.path, kind, selection };
  }

  consume(handle: string, owner: string, token: string, purpose: Selection["purpose"]) {
    const selection = this.selections.get(handle);
    if (selection?.owner === owner) this.selections.delete(handle);
    if (!selection || selection.owner !== owner || selection.token !== token || selection.purpose !== purpose || selection.revision !== this.revision || this.now() >= selection.expires) throw new ServiceError("local_changed", 409);
    return selection;
  }

  requireRevision(revision: number) { if (this.revision !== revision) throw new ServiceError("local_changed", 409); }
  get cleanupPending() { return this.journal?.phase === "cleanup" || this.deferred.size > 0; }
  /** Old folders that are there and still could not be cleaned. One that is gone needs nothing from the person: its record waits until it returns. */
  private stuck = new Set<string>();
  get cleanupFailed() { return this.stuck.size > 0; }
  begin(before: string | null, after: string | null, old: OldFolder | null) {
    if (this.journal?.phase === "cleanup") {
      const path = join(dirname(this.file), `local-cleanup-${this.journal.id}.json`);
      writeLocalRecord(path, this.journal); this.deferred.set(path, this.journal); this.clear();
    }
    if (this.journal) throw new ServiceError("local_verify", 503);
    const journal: Move = { id: randomUUID(), before, after, old, phase: "prepared" };
    writeLocalRecord(this.file, journal); this.journal = journal;
    return journal.id;
  }
  phase(phase: Move["phase"]) {
    if (!this.journal) throw new ServiceError("local_verify", 503);
    const journal = { ...this.journal, phase };
    writeLocalRecord(this.file, journal); this.journal = journal;
  }
  async prepareDestination(target: Target, datasetId: string, operation: string): Promise<MoveDestination> {
    const area = join(target.path, namespace), final = join(area, datasetId);
    this.phase("copying");
    const areaIdentity = await createDirectory(area, target.path, target.directory);
    const fresh = !target.datasetId, root = fresh ? join(area, `.move-${operation}`) : final;
    const dataset = fresh ? await createDirectory(root, area, areaIdentity) : target.stamp!.dataset;
    await probe(root, dataset);
    return { root, final, directory: target.directory, dataset, fresh };
  }
  async verifyDestination(move: MoveDestination, folder: string, datasetId: string, own: string, before: FolderIdentity | undefined, publications: { path: string; bytes: string }[], guard: () => Promise<void>) {
    this.phase("verifying");
    const verify = async () => {
      const transport = new FolderTransport(move.root, own, { path: folder, directory: move.directory, dataset: move.dataset });
      for (const item of publications) if (await transport.read(item.path, item.path.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP) !== item.bytes) throw new ServiceError("local_verify", 503);
    };
    const datasets = async () => (await listDirectory(dirname(move.final))).filter(name => syncPatterns.writer.test(name));
    await verify();
    if (move.fresh) {
      await guard();
      await directoryIdentity(move.root, move.dataset); await directoryIdentity(folder, move.directory);
      if ((await datasets()).length) throw new ServiceError("local_changed", 409);
      await rename(move.root, move.final); move.root = move.final;
      await verify();
    }
    const visible = await datasets();
    if (visible.length !== 1 || visible[0] !== datasetId) throw new ServiceError("local_changed", 409);
    const stamp = await folderIdentity(folder, datasetId, before);
    if (stamp.directory !== move.directory || stamp.dataset !== move.dataset) throw new ServiceError("local_changed", 409);
    return stamp;
  }
  private clear() { fs.rmSync(this.file, { force: true }); this.journal = null; }
  rollback() { if (this.journal?.phase !== "cleanup") this.clear(); }
  committed() {
    this.revision++; this.selections.clear();
    if (!this.journal) return;
    this.journal = { ...this.journal, phase: "cleanup" };
    writeLocalRecord(this.file, this.journal);
  }
  async cleanup(home: string, active: string | undefined, verify: (generation: string, category: string, name: string, old: OldFolder) => Promise<void>) {
    const records = new Map(this.deferred);
    if (this.journal?.phase === "cleanup") records.set(this.file, this.journal);
    this.stuck.clear();
    for (const [path, record] of records) {
      if (record.old && active && samePath(record.old.path, active)) continue;
      try {
        if (record.old) { if (samePath(localPath(record.old.path, home), home)) throw new ServiceError("local_cleanup", 503); await cleanFolder(record.old, verify); }
        if (path === this.file) this.clear();
        else { fs.rmSync(path, { force: true }); this.deferred.delete(path); }
      } catch {
        // Leave unresolved cleanup in the journal and continue with the other detached folders.
        if (record.old && await directoryIdentity(record.old.path, record.old.stamp.directory).then(() => true, () => false)) this.stuck.add(path);
      }
    }
  }
}

const packages = { batches: syncPatterns.batch, checkpoints: syncPatterns.checkpoint, envelopes: syncPatterns.batch, blobs: syncPatterns.blob };
const eraseObjectLimit = SYNC_WRITER_LIMIT * SYNC_FILE_LIMIT;
const changed = () => new ServiceError("local_changed", 409);
async function folderFile(path: string) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw changed();
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.mtimeNs}:${stat.size}`;
}
async function unlinkFolderFile(path: string, stamp: string) {
  try { if (await folderFile(path) !== stamp) throw changed(); await unlink(path); }
  catch (error) { if (!missingPath(error)) throw error; }
}

export async function verifyFolderPackage(generationId: string, category: string, name: string, old: OldFolder, key?: CryptoKey) {
  const source = { deviceId: old.deviceId, generationId }, blob = category === "blobs";
  const match = packages[category as keyof typeof packages]?.exec(name);
  if (!match) throw changed();
  const type = blob ? "blob" : category === "envelopes" ? "envelope" : category === "checkpoints" ? "checkpoint" : "batch";
  const own = `${source.deviceId}/${source.generationId}`, cap = blob ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP;
  const transport = new FolderTransport(join(old.path, namespace, old.datasetId), own, { path: old.path, directory: old.stamp.directory, dataset: old.stamp.dataset });
  const input = JSON.parse(await transport.read(`writers/${own}/${category}/${name}`, cap));
  const value = type === "envelope" ? { format: input.format, version: input.version, sealed: input.sealed } : input;
  shape(value, "format,sealed,version");
  if (value.format !== SYNC_FORMAT || value.version !== SYNC_VERSION) throw changed();
  sealed(value.sealed, cap);
  if (key) await openSync(key, { ...source, datasetId: old.datasetId, type, sequence: blob ? 0 : Number(match[1]), packageId: match[blob ? 1 : 2] }, JSON.stringify(value));
}

type Item = [name: string, stamp: string];
export type FolderErase = { folder: OldFolder; area: string; directories: Item[]; files: Item[] };
const descriptorName = "dataset.vsync";
function eraseKind(name: string): "file" | "directory" | null {
  if (name === descriptorName) return "file";
  if (name === "" || name === sharedMarker) return "directory";
  const [root, device, generation, category, file, ...extra] = name.split("/");
  if (root !== "writers" || extra.length || device !== undefined && !syncPatterns.writer.test(device) || generation !== undefined && !syncPatterns.writer.test(generation)) return null;
  if (!category) return "directory";
  const pattern = Object.hasOwn(packages, category) ? packages[category as keyof typeof packages] : undefined;
  return !pattern ? null : file === undefined ? "directory" : pattern.test(file) ? "file" : null;
}

export function validateFolderErase(value: FolderErase, home: string) {
  const { folder, files, directories } = value;
  if (localPath(folder.path, home) !== folder.path || samePath(folder.path, home) || !syncPatterns.writer.test(folder.datasetId) || !syncPatterns.writer.test(folder.deviceId) ||
      !validIdentity(folder.stamp.directory) || !validIdentity(folder.stamp.dataset) || !/^[a-f0-9]{64}$/.test(folder.stamp.descriptor) ||
      !validIdentity(value.area) ||
      !Array.isArray(files) || !Array.isArray(directories) || files.length + directories.length > eraseObjectLimit ||
      !directories.some(([name, stamp]) => name === "" && stamp === folder.stamp.dataset) || files.at(-1)?.[0] !== descriptorName) throw changed();
  const parents = new Map<string, string>(), names = new Set<string>();
  for (const row of directories) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" || eraseKind(row[0]) !== "directory" || !validIdentity(row[1]) || names.has(row[0])) throw changed();
    parents.set(row[0], row[1]); names.add(row[0]);
  }
  for (const row of files) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" || eraseKind(row[0]) !== "file" || typeof row[1] !== "string" ||
        !/^\d+:\d+:-?\d+:-?\d+:\d+$/.test(row[1]) || names.has(row[0])) throw changed();
    names.add(row[0]);
  }
  for (const name of names) if (name && !parents.has(name.slice(0, Math.max(0, name.lastIndexOf("/"))))) throw changed();
  return value;
}

export async function inventoryFolder(folder: OldFolder, key?: CryptoKey): Promise<FolderErase> {
  const root = join(folder.path, namespace, folder.datasetId), files: Item[] = [], directories: Item[] = [];
  const record = { folder, area: await directoryIdentity(dirname(root)), files, directories };
  await folderIdentity(folder.path, folder.datasetId, folder.stamp);
  const walk = async (relative: string) => {
    const path = join(root, relative), stamp = await directoryIdentity(path);
    directories.push([relative, stamp]);
    for (const name of await listDirectory(path)) {
      if (files.length + directories.length + 1 >= eraseObjectLimit) throw new ServiceError("local_verify", 503);
      const child = relative ? `${relative}/${name}` : name;
      if (child === descriptorName) continue;
      const kind = eraseKind(child);
      if (!kind) throw changed();
      if (kind === "directory") await walk(child);
      else {
        const file = join(root, child), mark = await folderFile(file);
        const [, deviceId, generation, category, basename] = child.split("/");
        await verifyFolderPackage(generation, category, basename, { ...folder, deviceId }, key);
        if (await folderFile(file) !== mark) throw changed();
        files.push([child, mark]);
      }
    }
    await directoryIdentity(path, stamp);
  };
  await walk("");
  const path = join(root, descriptorName), stamp = await folderFile(path);
  await folderIdentity(folder.path, folder.datasetId, folder.stamp);
  if (await folderFile(path) !== stamp) throw changed();
  files.push([descriptorName, stamp]);
  await checkFolderInventory(record);
  return record;
}

export async function checkFolderInventory({ folder, area, directories, files }: FolderErase) {
  const root = join(folder.path, namespace, folder.datasetId), children = new Map<string, Set<string>>();
  for (const [name] of [...directories, ...files]) if (name) {
    const split = name.lastIndexOf("/") + 1, parent = name.slice(0, Math.max(0, split - 1));
    if (!children.has(parent)) children.set(parent, new Set());
    children.get(parent)!.add(name.slice(split));
  }
  await folderIdentity(folder.path, folder.datasetId, folder.stamp);
  await directoryIdentity(dirname(root), area);
  for (const [name, stamp] of directories) {
    const path = join(root, name), expected = children.get(name);
    await directoryIdentity(path, stamp);
    const actual = await listDirectory(path);
    if (actual.length !== (expected?.size ?? 0) || actual.some(child => !expected?.has(child))) throw changed();
  }
  for (const [name, stamp] of files) if (await folderFile(join(root, name)) !== stamp) throw changed();
}

export async function eraseFolder({ folder, area, directories, files }: FolderErase, descriptorReady: boolean, beforeDescriptor: () => void): Promise<boolean> {
  const root = join(folder.path, namespace, folder.datasetId), stamps = new Map(directories);
  const guard = async (name: string) => {
    await directoryIdentity(folder.path, folder.stamp.directory);
    await directoryIdentity(dirname(root), area);
    const parts = name ? name.split("/") : [];
    for (let depth = 0; depth <= parts.length; depth++) {
      const rel = parts.slice(0, depth).join("/");
      try { await directoryIdentity(join(root, rel), stamps.get(rel)); }
      catch (error) { if (missingPath(error)) return false; throw error; }
    }
    return true;
  };
  const [name, stamp] = files.at(-1)!;
  if (!descriptorReady) {
    const checkDescriptor = async () => {
      if (!await guard("") || await folderFile(join(root, name)) !== stamp) throw changed();
    };
    await checkDescriptor();
    // A resumed deletion can have missing objects. A surviving path must still refer to the inventoried object.
    for (const [directory] of directories) await guard(directory);
    for (const [file, mark] of files.slice(0, -1)) {
      if (!await guard(file.slice(0, file.lastIndexOf("/")))) continue;
      try { if (await folderFile(join(root, file)) !== mark) throw changed(); }
      catch (error) { if (!missingPath(error)) throw error; }
    }
    for (const [file, mark] of files.slice(0, -1)) {
      await checkDescriptor();
      if (await guard(file.slice(0, file.lastIndexOf("/")))) await unlinkFolderFile(join(root, file), mark);
    }
    for (const [directory] of [...directories].sort(([a], [b]) => b.length - a.length)) {
      if (directory && directory !== sharedMarker && await guard(directory)) await removeEmpty(join(root, directory));
    }
    if (stamps.has(sharedMarker) && await guard(sharedMarker)) await removeEmpty(join(root, sharedMarker));
    await checkDescriptor();
    beforeDescriptor();
  }
  if (!await guard("")) return false;
  await unlinkFolderFile(join(root, name), stamp);
  return await guard("") && !await removeEmpty(root);
}

async function cleanFolder(old: OldFolder, verify: Parameters<Local["cleanup"]>[2]) {
  const root = join(old.path, namespace, old.datasetId), writers = join(root, "writers"), device = join(writers, old.deviceId);
  await directoryIdentity(old.path, old.stamp.directory);
  try { await directoryIdentity(root, old.stamp.dataset); } catch (error) { if (missingPath(error)) return; throw error; }
  let described = true;
  try { await folderIdentity(old.path, old.datasetId, old.stamp); }
  catch (error) { if (!missingPath(error)) throw error; described = false; }
  const read = async (path: string) => {
    try { await directoryIdentity(path); return await listDirectory(path); }
    catch (error) { if (missingPath(error)) return []; throw error; }
  };
  const guarded = async (path: string) => {
    await folderIdentity(old.path, old.datasetId, old.stamp);
    await directoryIdentity(path);
  };
  if (!described) {
    // Descriptor removal is the last destructive step. An interrupted empty-directory removal can finish here.
    if (!(await read(root)).length) await removeEmpty(root);
    return;
  }
  let peer = old.shared || (await read(root)).includes(sharedMarker) || (await read(writers)).some(name => name !== old.deviceId && syncPatterns.writer.test(name));
  // Another computer writes here, or did when this one last looked: the packages it may still need stay when this computer goes on with Cosmic; a computer of the folder alone cleans as before.
  if (peer && old.keep) return;
  for (const generation of (await read(device)).filter(name => syncPatterns.writer.test(name))) {
    const parent = join(device, generation);
    for (const [category, pattern] of Object.entries(packages)) {
      const directory = join(parent, category);
      for (const name of (await read(directory)).filter(name => pattern.test(name))) {
        const path = join(directory, name);
        await guarded(directory);
        const stamp = await folderFile(path);
        await verify(generation, category, name, old);
        await guarded(directory);
        await unlinkFolderFile(path, stamp);
      }
      await guarded(parent); await removeEmpty(directory);
    }
    await guarded(device); await removeEmpty(parent);
  }
  if ((await read(writers)).length) { await guarded(writers); await removeEmpty(device); }
  peer ||= (await read(writers)).some(name => name !== old.deviceId && syncPatterns.writer.test(name));
  if (peer || (await read(writers)).length || !(await read(root)).every(name => name === "dataset.vsync" || name === "writers")) return;
  await guarded(root);
  if (!await removeEmpty(writers)) return;
  if (!(await read(root)).every(name => name === "dataset.vsync")) return;
  if ((await descriptor(root, old.datasetId)).digest !== old.stamp.descriptor) throw new ServiceError("local_changed", 409);
  await unlink(join(root, "dataset.vsync"));
  await removeEmpty(root);
}

export function localState(problem: string): LocalView["state"] {
  switch (problem) {
    case "local_missing": return "missing";
    case "local_offline": return "offline";
    case "local_locked": case "local_permission": return "permission";
    case "local_unsafe": case "local_changed": case "local_different_vault": return "changed";
    case "local_incomplete": case "local_verify": return "incomplete";
    default: return "error";
  }
}
