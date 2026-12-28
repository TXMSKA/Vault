import type { Client, ExportProof } from "vault-client";
import type { ExportInput, Result } from "../shared/api.js";
import { codeOf } from "./link.ts";
export type ExportOptions = {
  service(): Client | undefined;
  /** Whether the vault is open now. */
  unlocked(): boolean;
  /** The handle of this app's window, as a decimal string, so that Windows Hello appears over it. */
  handle(): string;
  /** The system save dialog; nothing when the person closes it. The path never leaves the main process. */
  choose(): Promise<string | undefined>;
};
/**
 * The encrypted copy: the save dialog, the path and the window handle stay here, and the window only sends the new password and, for a locked vault, what opens it for this
 * export alone. One export runs at a time; it is stopped by the window leaving the page, by locking an open vault and by closing, and it holds no password afterwards.
 */
export function createExport(options: ExportOptions) {
  type Run = { stop: AbortController; open: boolean; why?: "aborted" | "locked" };
  let running: Run | undefined;
  const end = (why: "aborted" | "locked") => { if (running && !running.why) { running.why = why; running.stop.abort(); } };
  return {
    async run(input: ExportInput): Promise<Result> {
      if (running) return { ok: false, code: "busy" };
      const current: Run = { stop: new AbortController(), open: options.unlocked() }; running = current;
      try {
        const service = options.service(); if (!service) return { ok: false, code: "unavailable" };
        // Every copy needs the person, open or locked: the service opens a key of its own for this export, and a locked vault stays locked.
        if (!input.proof) return { ok: false, code: "locked" };
        const proof: ExportProof = "hello" in input.proof ? { hwnd: options.handle() } : { masterPassword: input.proof.masterPassword };
        const path = await options.choose();
        if (current.why) return { ok: false, code: current.why };
        if (!path) return { ok: false, code: "cancelled" };
        try { await service.exportToFile(input.password, path, { proof, signal: current.stop.signal }); }
        catch (error) { return { ok: false, code: current.why ?? codeOf(error) }; }
        return { ok: true };
      } finally { running = undefined; }
    },
    /** The person left the page, or the window closes. */
    cancel: (): Result => { end("aborted"); return { ok: true }; },
    /** The vault locked: an export that began on an open vault stops, one for a locked vault is not affected. */
    locked() { if (running?.open) end("locked"); },
    running: () => running !== undefined,
  };
}
export type Exporter = ReturnType<typeof createExport>;
