import { VaultClientError } from "../../client/src/index.ts";
import { linuxClipboard, windowsClipboard, CLIPBOARD_MS } from "./browse.ts";
import { copy, windows } from "./copy.ts";
import type { CliIO } from "./main.ts";
/** Waits out the time the value stays, less when the person stops it: Ctrl C, the terminal closing, or what ends the command. */
function held(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(done => {
    const stops = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const end = () => { clearTimeout(timer); for (const name of stops) process.off(name, end); signal?.removeEventListener("abort", end); done(); };
    const timer = setTimeout(end, ms);
    for (const name of stops) process.on(name, end);
    signal?.addEventListener("abort", end);
    if (signal?.aborted) end();
  });
}
/** Puts the value in the clipboard and stays until it is taken out again; the clipboard is cleared only while it still holds that value. */
export async function copyValue(io: CliIO, value: string, name: string): Promise<void> {
  const board = io.clipboard?.() ?? (windows ? windowsClipboard() : linuxClipboard());
  try {
    try { await board.copy(value); }
    catch (error) {
      if (!(error instanceof VaultClientError) && !io.clipboard) throw error;
      io.error(copy(`Vault cannot reach the clipboard here. To see the value: vault get "${name}" --reveal.`, `Vault no puede usar el portapapeles en este dispositivo. Para ver el valor: vault get "${name}" --reveal.`));
      throw new VaultClientError("clipboard");
    }
    io.write(copy("Copied. It is cleared in 30 s, or before with Ctrl C.", "Copiada. Se borra en 30 s, o antes con Ctrl C."));
    await held(io.clipboardMs ?? CLIPBOARD_MS, io.signal);
  } finally { await board.close(); }
}
