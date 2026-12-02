import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readCapped } from "vault-client";
import type { EntryInput } from "../shared/api.js";
export const isShortValue = (value: string) => value.length > 0 && Array.from(value).length < 8;
export const hasShortEnvironmentValue = (entry: EntryInput) => entry.kind === "env" && entry.fields.some(field => field.value !== undefined && isShortValue(field.value));
/**
 * Whether the dialog about values under 8 characters still shows, kept in the app's own folder (inside the vault home) beside the other settings of this device.
 * A missing or unreadable file means it shows; "Don't show again" counts for this run even when the file cannot be written.
 */
export function createShortNotice(folder: string) {
  const file = join(folder, "short-notice.json");
  let hidden = false, write: Promise<void> | undefined;
  const persist = async () => {
    const temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(folder, { recursive: true });
    try { await writeFile(temporary, JSON.stringify({ hidden: true }), { flag: "wx", mode: 0o600 }); await rename(temporary, file); }
    finally { await rm(temporary, { force: true }); }
  };
  return {
    async load() {
      try { const value: unknown = JSON.parse(await readCapped(file, 1024)); hidden = !!value && typeof value === "object" && (value as { hidden?: unknown }).hidden === true; }
      catch { hidden = false; }
    },
    shows: () => !hidden,
    hide(): Promise<void> {
      if (!hidden) { hidden = true; write = persist().catch(() => {}); }
      return write ?? Promise.resolve();
    },
    flush: () => write,
  };
}
export type ShortNotice = ReturnType<typeof createShortNotice>;
