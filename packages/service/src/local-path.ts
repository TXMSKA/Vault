import fs from "node:fs";
import { constants } from "node:fs";
import { access, link, lstat, mkdir, open, opendir, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { SYNC_FILE_LIMIT, SYNC_FORMAT, SYNC_VERSION, syncDataset, syncPatterns, VaultError } from "vault-core";
import { ServiceError } from "./errors.ts";

export const namespace = "Vault Sync";
// An empty directory is durable evidence of another publisher, even after its writer is removed.
export const sharedMarker = ".shared";
const windows = process.platform === "win32";
const system = windows ? [process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramData, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Cosmic")] : ["/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/proc", "/run", "/sbin", "/sys", "/usr", "/var/lib", "/var/run"];
const errno = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
export const missingPath = (error: unknown) => errno(error) === "ENOENT";
export const samePath = (a: string, b: string) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
export const within = (root: string, path: string) => { const part = relative(root, path); return part !== ".." && !part.startsWith(windows ? "..\\" : "../") && !isAbsolute(part); };
const unsafe = () => new ServiceError("local_unsafe");
const changed = () => new ServiceError("local_changed", 409);
const identity = (stat: fs.BigIntStats) => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
export const validIdentity = (value: unknown): value is string => typeof value === "string" && /^\d{1,24}:\d{1,24}:-?\d{1,25}$/.test(value);
export type FolderIdentity = { directory: string; dataset: string; descriptor: string };

export function localError(error: unknown, fallback = "local_verify"): ServiceError {
  const codes: Record<string, [string, number]> = {
    ENOENT: ["local_missing", 404], sync_folder_missing: ["local_missing", 404],
    EACCES: ["local_permission", 403], EPERM: ["local_permission", 403], EROFS: ["local_permission", 403],
    sync_access_denied: ["local_permission", 403], sync_permission_denied: ["local_permission", 403],
    EBUSY: ["local_locked", 423], sync_busy: ["local_locked", 423], ENOSPC: ["local_full", 507], EDQUOT: ["local_full", 507],
    ENAMETOOLONG: ["local_too_long", 400], ELOOP: ["local_unsafe", 400], ENOTDIR: ["local_changed", 409],
    EEXIST: ["local_changed", 409], ENOTSUP: ["local_unsupported", 503], ENOSYS: ["local_unsupported", 503], EXDEV: ["local_unsupported", 503],
    ENODEV: ["local_offline", 503], ENXIO: ["local_offline", 503], ESTALE: ["local_offline", 503],
    ENETUNREACH: ["local_offline", 503], EHOSTUNREACH: ["local_offline", 503], ETIMEDOUT: ["local_offline", 503],
    sync_timeout: ["local_offline", 503], sync_gap: ["local_incomplete", 503], sync_checkpoint: ["local_incomplete", 503],
    locked: ["locked", 423], limited: ["limited", 429], sync_changed: ["local_changed", 409],
  };
  if (error instanceof ServiceError && (error.code.startsWith("local_") || ["sync_existing", "not_present", "forbidden"].includes(error.code))) return error;
  const mapped = codes[errno(error) ?? (error instanceof Error ? error.message : "")];
  return mapped ? new ServiceError(...mapped) : new ServiceError(fallback, 503);
}

export function localPath(input: string, home: string, current?: string): string {
  if (!input || /[\x00-\x1f\x7f]/.test(input)) throw new ServiceError("local_invalid");
  if (input.length > 4096) throw new ServiceError("local_too_long");
  if (!isAbsolute(input) || windows && !/^(?:[a-z]:[\\/]|\\\\)/i.test(input)) throw new ServiceError("local_relative");
  if (windows && /^(?:\\\\[?.][\\/]|\\\\[^\\/]+[\\/]?$)/.test(input)) throw unsafe();
  const root = parse(input).root, parts = input.slice(root.length).split(windows ? /[\\/]/ : /\//).filter(Boolean);
  if (parts.some(part => part === "." || part === ".." || windows && (/[<>:"|?*]|[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))) throw unsafe();
  const path = resolve(input);
  if (samePath(path, home)) return home;
  if (samePath(path, resolve(root))) throw unsafe();
  if (within(home, path) || within(path, home)) throw new ServiceError("local_inside_home");
  if (system.some(base => base && within(resolve(base), path))) throw new ServiceError("local_system");
  if (current && !samePath(path, current) && (within(current, path) || within(path, current))) throw unsafe();
  // Include the writer, generation and longest checkpoint or temporary file name.
  if (parts.some(part => windows ? part.length > 255 : Buffer.byteLength(part) > 255) || (windows ? path.length + 220 >= 32767 : Buffer.byteLength(path) + 220 >= 4096)) throw new ServiceError("local_too_long");
  return path;
}

export async function directoryIdentity(path: string, expected?: string, allowUnstable = false): Promise<string> {
  for (let part = path; ; part = dirname(part)) {
    const info = await lstat(part);
    if (!info.isDirectory() || info.isSymbolicLink()) throw expected ? changed() : unsafe();
    if (dirname(part) === part) break;
  }
  if (!samePath(await realpath(path), path)) throw expected ? changed() : unsafe();
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw expected ? changed() : unsafe();
  if (!stat.ino && !allowUnstable) throw new ServiceError("local_unsupported", 503);
  const actual = identity(stat);
  if (expected && actual !== expected) throw changed();
  return actual;
}

export async function listDirectory(path: string): Promise<string[]> {
  const names: string[] = [];
  const dir = await opendir(path);
  for await (const item of dir) {
    if (names.length >= SYNC_FILE_LIMIT) throw new VaultError("limited");
    names.push(item.name);
  }
  return names.sort();
}

export async function descriptor(path: string, datasetId: string): Promise<{ bytes: string; digest: string }> {
  const file = join(path, "dataset.vsync"), initial = await lstat(file, { bigint: true });
  if (!initial.isFile() || initial.isSymbolicLink()) throw unsafe();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (identity(stat) !== identity(initial)) throw changed();
    if (stat.size > 4096n) throw new ServiceError("local_incomplete", 503);
    const buffer = Buffer.alloc(4097), { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (BigInt(bytesRead) !== stat.size || identity(await lstat(file, { bigint: true })) !== identity(stat)) throw changed();
    const bytes = buffer.toString("utf8", 0, bytesRead);
    try {
      const value = JSON.parse(bytes);
      if (value?.format === SYNC_FORMAT && Number.isSafeInteger(value.version) && value.version > SYNC_VERSION) throw new ServiceError("local_unsupported_format");
      if (syncDataset(value).datasetId !== datasetId) throw changed();
    }
    catch (error) { if (error instanceof ServiceError) throw error; throw new ServiceError("local_incomplete", 503); }
    return { bytes, digest: createHash("sha256").update(bytes).digest("hex") };
  } finally { await handle.close(); }
}

export async function folderIdentity(path: string, datasetId: string, expected?: FolderIdentity): Promise<FolderIdentity> {
  const directory = await directoryIdentity(path, expected?.directory), root = join(path, namespace, datasetId);
  const inFolder = async <T>(read: () => Promise<T>) => {
    try { return await read(); }
    catch (error) {
      if (!missingPath(error)) throw error;
      await directoryIdentity(path, directory);
      throw new ServiceError("local_incomplete", 503);
    }
  };
  const dataset = await inFolder(() => directoryIdentity(root, expected?.dataset));
  const value = await inFolder(() => descriptor(root, datasetId));
  if (expected && value.digest !== expected.descriptor) throw changed();
  await directoryIdentity(root, dataset);
  await directoryIdentity(path, directory);
  return { directory, dataset, descriptor: value.digest };
}

export async function inspectFolder(path: string, home: string, current?: string) {
  path = localPath(path, home, current);
  const directory = await directoryIdentity(path);
  if (samePath(path, home)) return { path, directory, datasetId: null, stamp: null };
  for (const name of ["store", "sync", "run", "secrets"]) {
    const marker = name === "store" ? "envelope.json" : name === "sync" ? "state.json" : name === "run" ? "service.json" : "bootstrap.key";
    try {
      const part = await lstat(join(path, name));
      if (part.isSymbolicLink()) throw unsafe();
      if (part.isDirectory()) { await lstat(join(path, name, marker)); throw unsafe(); }
    } catch (error) { if (!missingPath(error)) throw error; }
  }
  try { await lstat(join(path, "envelope.json")); throw unsafe(); } catch (error) { if (!missingPath(error)) throw error; }
  await access(path, constants.W_OK);
  const area = join(path, namespace);
  try { await directoryIdentity(area); } catch (error) { if (missingPath(error)) return { path, directory, datasetId: null, stamp: null }; throw error; }
  const datasets = (await listDirectory(area)).filter(name => syncPatterns.writer.test(name));
  if (datasets.length > 1) throw new ServiceError("local_multiple", 409);
  const datasetId = datasets[0] ?? null;
  return { path, directory, datasetId, stamp: datasetId ? await folderIdentity(path, datasetId) : null };
}

export async function createDirectory(path: string, parent: string, expected: string) {
  await directoryIdentity(parent, expected);
  try { await mkdir(path, { mode: 0o700 }); } catch (error) { if (errno(error) !== "EEXIST") throw error; }
  await directoryIdentity(parent, expected);
  return directoryIdentity(path);
}

export async function probe(path: string, expected: string) {
  await directoryIdentity(path, expected);
  const source = join(path, `.probe-${randomUUID()}`), target = join(path, `.probe-${randomUUID()}`), bytes = randomUUID();
  const file = await open(source, "wx", 0o600); let linked = false;
  try {
    await file.writeFile(bytes); await file.sync();
    await directoryIdentity(path, expected);
    await link(source, target); linked = true;
    const check = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const buffer = Buffer.alloc(bytes.length + 1);
      const stat = await check.stat({ bigint: true });
      const { bytesRead } = await check.read(buffer, 0, buffer.length, 0);
      if (identity(stat) !== identity(await file.stat({ bigint: true })) || bytesRead !== bytes.length || buffer.toString("utf8", 0, bytesRead) !== bytes) throw changed();
    }
    finally { await check.close(); }
  } finally {
    await file.close();
    await directoryIdentity(path, expected);
    if (linked) await unlink(target);
    await unlink(source);
  }
}

export async function removeEmpty(path: string): Promise<boolean> {
  try { await rmdir(path); return true; }
  catch (error) { if (missingPath(error)) return true; if (["ENOTEMPTY", "EEXIST"].includes(errno(error) ?? "")) return false; throw error; }
}
