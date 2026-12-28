import { constants } from "node:fs";
import { link as hardlink, lstat, mkdir, open, opendir, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { SYNC_BLOB_CAP, SYNC_FILE_LIMIT, SYNC_PACKAGE_CAP, VaultError } from "vault-core";
import { ServiceError } from "./errors.ts";
import { directoryIdentity, missingPath as missing } from "./local-path.ts";
import { limited } from "./sync.ts";
import type { SyncTransport } from "./sync.ts";

export class FolderTransport implements SyncTransport {
  root: string; own: string;
  private fence?: { path: string; directory: string; dataset?: string };
  constructor(root: string, own: string, fence?: { path: string; directory: string; dataset?: string }) { this.root = resolve(root); this.own = own; this.fence = fence; }
  private async guard(live: () => void) {
    if (this.fence) {
      await directoryIdentity(this.fence.path, this.fence.directory);
      if (this.fence.dataset) await directoryIdentity(this.root, this.fence.dataset);
    }
    live();
  }
  private path(name: string) { const result = resolve(this.root, name), inside = relative(this.root, result); if (!inside || inside.startsWith("..") || isAbsolute(inside) || name.split(/[\\/]/).some(part => !part || part === "." || part === "..")) throw new VaultError("invalid"); return result; }
  private async safe(path: string, live: () => void) {
    await this.guard(live); let current = path;
    for (;;) { const stat = await lstat(current); live(); if (stat.isSymbolicLink() || current !== path && !stat.isDirectory()) throw new VaultError("invalid"); if (current === this.root) break; const parent = dirname(current); if (parent === current) throw new VaultError("invalid"); current = parent; }
    const actual = await realpath(this.root); if (process.platform === "win32" ? actual.toLowerCase() !== this.root.toLowerCase() : actual !== this.root) throw new VaultError("invalid"); live();
  }
  private async directory(path: string, live: () => void): Promise<void> {
    const parent = dirname(path); let stat;
    try { stat = await lstat(path); live(); } catch (error) { if (!missing(error) || parent === path || path === this.fence?.path || path === this.root) throw error; await this.directory(parent, live); await this.guard(live); try { await mkdir(path, { mode: 0o700 }); } catch (failure) { if ((failure as NodeJS.ErrnoException).code !== "EEXIST") throw failure; } live(); stat = await lstat(path); }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new VaultError("invalid"); const actual = await realpath(path); live(); if (process.platform === "win32" ? actual.toLowerCase() !== path.toLowerCase() : actual !== path) throw new VaultError("invalid");
  }
  async list(name: string, allowMissingRoot = false): Promise<string[]> {
    return limited(async live => {
      const path = name ? this.path(name) : this.root; let directory;
      try { await this.safe(path, live); directory = await opendir(path); live(); }
      catch (error) { if (missing(error)) { await this.guard(live); if (!allowMissingRoot) await this.safe(this.root, live); return []; } throw error; }
      const names: string[] = [];
      try { for (;;) { const item = await directory.read(); live(); if (!item) break; if (names.length >= SYNC_FILE_LIMIT) throw new VaultError("limited"); names.push(item.name); } await this.guard(live); return names.sort(); }
      finally { await directory.close(); }
    });
  }
  async read(name: string, cap = SYNC_PACKAGE_CAP): Promise<string> {
    return limited(async live => {
      const path = this.path(name); await this.safe(path, live); const initial = await lstat(path, { bigint: true }); const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try { live(); const info = await file.stat({ bigint: true }); if (initial.isSymbolicLink() || info.ino !== initial.ino || info.dev !== initial.dev) throw new ServiceError("local_changed", 409); const stat = await file.stat(); live(); if (!stat.isFile() || stat.size > cap) throw new VaultError("limited"); const bytes = Buffer.alloc(stat.size + 1); let count = 0;
        try { while (count < bytes.length) { const part = await file.read(bytes, count, bytes.length - count, count); live(); if (!part.bytesRead) break; count += part.bytesRead; } const after = await lstat(path, { bigint: true }); await this.guard(live); if (count !== stat.size || after.ino !== info.ino || after.dev !== info.dev || after.mtimeNs !== info.mtimeNs) throw new VaultError("invalid"); return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count)); } finally { bytes.fill(0); }
      } finally { await file.close(); }
    });
  }
  async write(name: string, bytes: string, dataset = false): Promise<boolean> {
    if (Buffer.byteLength(bytes) > (name.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP) || !(dataset && name === "dataset.vsync") && !name.startsWith(`writers/${this.own}/`)) throw new VaultError("invalid");
    return limited(async live => {
      const path = this.path(name), parent = dirname(path); await this.guard(live); await this.directory(parent, live); await this.safe(parent, live); const expected = await directoryIdentity(parent);
      try { const previous = await this.read(name, name.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP); live(); if (previous !== bytes) throw new VaultError("conflict"); return false; } catch (error) { if (!missing(error)) throw error; }
      const temporary = join(parent, `.partial-${randomUUID()}`); const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(bytes); await file.sync(); await this.guard(live); await directoryIdentity(parent, expected); live();
        try { await hardlink(temporary, path); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          if (await this.read(name, name.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP) !== bytes) throw new VaultError("conflict");
          return false;
        }
        await this.guard(live); await directoryIdentity(parent, expected); return true;
      } finally { await file.close(); await this.guard(() => {}); await directoryIdentity(parent, expected); await unlink(temporary); }
    });
  }
  async remove(name: string, dataset = false) { if (!(dataset && name === "dataset.vsync") && !name.startsWith(`writers/${this.own}/`)) throw new VaultError("invalid"); return limited(async live => { const path = this.path(name); await this.safe(path, live); live(); await unlink(path); live(); }); }
}
