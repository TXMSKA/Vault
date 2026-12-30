import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readCapped } from "vault-client";
export type UnlockMethod = "password" | "hello";
/**
 * How the person last unlocked, on this device only: kept in the app's own folder (inside the vault home), never synced and never in the service's.
 * Nothing secret. A missing or unreadable file means the password.
 */
export function createUnlockMemory(folder: string) {
  const file = join(folder, "unlock.json");
  let last: UnlockMethod = "password", writing: Promise<void> = Promise.resolve();
  return {
    async load() {
      try { const value: unknown = JSON.parse(await readCapped(file, 1024)); last = !!value && typeof value === "object" && (value as { last?: unknown }).last === "hello" ? "hello" : "password"; }
      catch { last = "password"; }
    },
    last: () => last,
    set(method: UnlockMethod) {
      if (method === last) return; last = method;
      writing = writing.then(async () => {
        const temporary = `${file}.${process.pid}.tmp`;
        try { await mkdir(folder, { recursive: true }); await writeFile(temporary, JSON.stringify({ last: method }), { mode: 0o600 }); await rename(temporary, file); }
        catch { await rm(temporary, { force: true }).catch(() => undefined); }
      });
    },
    flush: () => writing,
  };
}
