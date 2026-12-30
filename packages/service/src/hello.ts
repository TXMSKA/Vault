import { join } from "node:path";
import { rm, stat } from "node:fs/promises";
import { createHelloAdapter, VaultError } from "vault-core";
import type { VaultMemory, WrappedKey } from "vault-core";
import { atomicJson, readCapped } from "../../client/src/files.ts";
import { runHelper } from "../../client/src/helper.ts";
import type { HelperOptions, HelperRequest, HelperVerb } from "../../client/src/helper.ts";
import type { Vault } from "./vault.ts";
// DPAPI through the native helper: current-user scope, bytes as base64 on stdin and stdout.
export async function dpapi(bytes: Uint8Array, decrypt = false, options?: HelperOptions): Promise<Uint8Array<ArrayBuffer>> {
  if (process.platform !== "win32") throw new VaultError("unavailable");
  const input = Buffer.from(bytes);
  try {
    const answer = await runHelper(decrypt ? "dpapi-unprotect" : "dpapi-protect", { data: input.toString("base64") }, options), output = Buffer.from(answer.data, "base64");
    try { return Uint8Array.from(output); } finally { output.fill(0); }
  } catch { throw new VaultError("unavailable"); }
  finally { input.fill(0); }
}
/** Runs a wait for the person outside the service's queue. */
export type Aside = <T>(wait: () => Promise<T>) => Promise<T>;
/** How long what the helper said about Windows Hello is trusted before it is asked again. */
export const HELLO_CHECK_MS = 60000;
export function helloAdapter(home: string, vault: Vault) {
  const filename = join(home, "secrets", "hello.json");
  // Windows shows one question at a time, and an answer given to a Hello that was turned off meanwhile counts for nothing.
  let asking: Promise<unknown> = Promise.resolve(), turnedOff = 0;
  const forMemory = (memory: VaultMemory, signal?: AbortSignal, aside: Aside = wait => wait()) => {
    const options = { home, signal };
    const run = async <V extends HelperVerb>(verb: V, body: HelperRequest<V>) => {
      // Even the availability check can wait on Windows. Check again after rejoining the queue.
      const at = turnedOff, ticket = memory.ticket();
      const answer = await aside(() => {
        if (verb !== "hello-verify") return runHelper(verb, body, options);
        const mine = asking.catch(() => undefined).then(() => runHelper(verb, body, options)); asking = mine;
        return mine;
      });
      if (at !== turnedOff || verb === "hello-available" && !memory.current(ticket)) throw new VaultError("locked");
      return answer;
    };
    return createHelloAdapter(vault.store, { protect: bytes => dpapi(bytes, false, options), unprotect: bytes => dpapi(bytes, true, options) }, {
      async read() { try { return JSON.parse(await readCapped(filename, 24000)) as WrappedKey; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw new VaultError("unavailable"); } },
      write: value => atomicJson(filename, value), remove: () => rm(filename, { force: true }),
    }, memory, run);
  };
  const adapter = forMemory(vault.memory);
  let known = false, checked = 0, checking = false;
  return {
    ...adapter,
    /** What a route uses: its question goes away with whoever asked, and waits aside, out of the queue. The proof of an export opens a memory of its own and never the shared one. */
    forRequest: (signal?: AbortSignal, aside?: Aside) => {
      const own = forMemory(vault.memory, signal, aside);
      return { ...own, disable: () => { turnedOff++; return own.disable(); }, unlockForExport: (memory: VaultMemory, hwnd: bigint) => forMemory(memory, signal, aside).unlock(hwnd) };
    },
    disable: () => { turnedOff++; return adapter.disable(); },
    unlockForExport: (memory: VaultMemory, hwnd: bigint, signal?: AbortSignal) => forMemory(memory, signal).unlock(hwnd),
    /**
     * Keeps Hello working across a change of the master password: the wrapped vault key is the same, only the envelope version it is tied to moves on. A wrapped key tied to some
     * other version was already stale and is left as it is. If this write never happens (a crash right after the envelope was replaced) the master password still unlocks and Hello is turned on again.
     */
    async carry(from: number, to: number) {
      let value: WrappedKey | null;
      try { value = JSON.parse(await readCapped(filename, 24000)) as WrappedKey; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw new VaultError("unavailable"); }
      if (!value || value.version !== from || typeof value.blob !== "string") return false;
      await atomicJson(filename, { version: to, blob: value.blob }); return true;
    },
    /** Whether Hello is set up for this vault: its wrapped key exists. */
    async enabled() { try { return (await stat(filename)).isFile(); } catch { return false; } },
    /**
     * Whether Hello can be used here, as the helper last said, and never later than the answer being asked for: the helper's first run can wait on
     * the antivirus for half a minute, and the status is asked every few seconds. The first answer is "no"; the helper is asked again once a minute.
     */
    availableNow() {
      if (process.platform !== "win32") return false;
      if (!checking && Date.now() - checked >= HELLO_CHECK_MS) {
        checking = true;
        void adapter.available().then(value => { known = value; }, () => { known = false; }).finally(() => { checked = Date.now(); checking = false; });
      }
      return known;
    },
  };
}
