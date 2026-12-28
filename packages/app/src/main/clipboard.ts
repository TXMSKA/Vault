import { randomBytes } from "node:crypto";

/** A copied value leaves the clipboard after 30 seconds. */
export const CLIPBOARD_MS = 30000;
/** The system clipboard, as far as the app uses it. */
export type ClipboardPort =
  | { readText(): Promise<string>; writeText(text: string): Promise<void>; clear(): void }
  | { writePrivate(text: string): Promise<() => Promise<void>> };
export type Timers = { set(run: () => void, ms: number): unknown; clear(timer: unknown): void };
const systemTimers: Timers = { set: (run, ms) => { const timer = setTimeout(run, ms); timer.unref(); return timer; }, clear: timer => clearTimeout(timer as NodeJS.Timeout) };

/** Electron commits the text and native privacy formats in one transaction. The exclusion payload also identifies this write. */
export function windowsClipboard(write: (formats: Record<string, string | Blob>) => Promise<void>, clearOwned: (marker: string) => Promise<void>): ClipboardPort {
  const native = (name: string) => `electron application/osclipboard;format="${name}"`;
  return {
    async writePrivate(text) {
      const marker = randomBytes(16).toString("hex"), denied = new Blob([new Uint8Array(4)]);
      await write({
        "text/plain": text,
        [native("ExcludeClipboardContentFromMonitorProcessing")]: new Blob([marker]),
        [native("CanIncludeInClipboardHistory")]: denied,
        [native("CanUploadToCloudClipboard")]: denied,
      });
      return () => clearOwned(marker);
    },
  };
}
/**
 * Puts a value on the clipboard and takes it off again when the time is up, but only if the clipboard still holds that value: whatever the
 * person copied meanwhile is theirs. A newer copy takes over the timer. Quitting clears at once, under the same rule.
 */
export function createClipboard(port: ClipboardPort, options: { ms?: number; timers?: Timers } = {}) {
  const timers = options.timers ?? systemTimers, ms = options.ms ?? CLIPBOARD_MS;
  type Copy = { clear(): Promise<void>; timer?: unknown };
  let held: Copy | undefined, closing = false, queue = Promise.resolve();
  function enqueue(run: () => Promise<void>) {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }
  function arm(copy: Copy, delay: number) {
    copy.timer = timers.set(() => { void enqueue(() => finish(copy, true)); }, delay);
  }
  async function finish(copy: Copy | undefined, retry: boolean) {
    if (!copy || copy !== held) return;
    if (copy.timer !== undefined) timers.clear(copy.timer);
    copy.timer = undefined;
    try {
      await copy.clear();
      held = undefined;
    } catch {
      if (retry && !closing) arm(copy, 1000);
    }
  }
  async function put(value: string): Promise<() => Promise<void>> {
    if ("writePrivate" in port) return port.writePrivate(value);
    await port.writeText(value);
    return async () => { if (await port.readText().catch(() => undefined) === value) port.clear(); };
  }
  return {
    /** Resolves once the value is on the clipboard and its time has started. */
    copy(value: string): Promise<void> {
      if (closing) return Promise.reject(new Error("clipboard unavailable"));
      return enqueue(async () => {
        const clear = await put(value);
        if (held?.timer !== undefined) timers.clear(held.timer);
        held = { clear };
        arm(held, ms);
      });
    },
    /** Clears now if the clipboard still holds the last copy; resolves once it is done. */
    flush: (retry = false) => enqueue(() => finish(held, retry)),
    /** Stops accepting new copies and clears the final one after any accepted writes finish. */
    close() { closing = true; return enqueue(() => finish(held, false)); },
    pending: () => held !== undefined,
  };
}
export type Clipboard = ReturnType<typeof createClipboard>;
