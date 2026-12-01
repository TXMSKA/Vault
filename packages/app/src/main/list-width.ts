import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readCapped } from "vault-client";

export const isListWidth = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 240;

/** Keep only the width on disk. The window's browser partition stays in memory. */
export async function loadListWidth(folder: string) {
  const file = join(folder, "list-width.json"), temporary = `${file}.${process.pid}.tmp`;
  let width = 300, pending = Promise.resolve();
  try {
    const saved: unknown = JSON.parse(await readCapped(file, 64));
    if (isListWidth(saved)) width = saved;
  } catch { /* A new or unreadable preference uses the default. */ }
  return {
    get: () => width,
    save(next: number) {
      width = next;
      const write = pending.then(async () => {
        await mkdir(folder, { recursive: true });
        try {
          await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
          await rename(temporary, file);
        } finally { await rm(temporary, { force: true }); }
      });
      pending = write.catch(() => {});
      return write;
    },
    flush: () => pending,
  };
}
