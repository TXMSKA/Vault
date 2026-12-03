import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readCapped } from "vault-client";

export type WindowSize = { width: number; height: number; maximized: boolean };
export const MIN_WIDTH = 360;
export const MIN_HEIGHT = 336;
export const DEFAULT_SIZE: WindowSize = { width: 920, height: 640, maximized: false };
const side = (value: unknown, min: number) => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= 20000;
export const isWindowSize = (value: unknown): value is WindowSize => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const size = value as Record<string, unknown>;
  return Object.keys(size).length === 3 && side(size.width, MIN_WIDTH) && side(size.height, MIN_HEIGHT) && typeof size.maximized === "boolean";
};
/** A saved size fitted to the screen the window opens on: never larger than its work area, never under the window's minimum. */
export const fitSize = (size: WindowSize, area: { width: number; height: number }) => ({
  width: Math.max(MIN_WIDTH, Math.min(size.width, area.width)), height: Math.max(MIN_HEIGHT, Math.min(size.height, area.height)),
});
/** Keeps the size the person gave the full window, and whether it was maximised, so the next start opens the same. */
export async function loadWindowSize(folder: string) {
  const file = join(folder, "window-size.json"), temporary = `${file}.${process.pid}.tmp`;
  let size: WindowSize = DEFAULT_SIZE, pending = Promise.resolve();
  try {
    const saved: unknown = JSON.parse(await readCapped(file, 256));
    if (isWindowSize(saved)) size = saved;
  } catch { /* A new or unreadable preference uses the default. */ }
  return {
    get: () => size,
    save(next: WindowSize) {
      if (!isWindowSize(next)) return pending;
      size = next;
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
