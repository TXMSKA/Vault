import { existsSync } from "node:fs";
import { join } from "node:path";
import { addAbortSignal } from "node:stream";
import type { Readable } from "node:stream";
import { copyValue } from "./clipboard.ts";
import { markHost } from "./host-marks.ts";
import type { CliIO } from "./main.ts";

/**
 * `vault browser-clip`: holds one value the extension asked to copy, for as long as `vault copy` does. The browser ends its host soon after the port closes, so the
 * wait is this process's own. The value comes on standard input; `ack` says once whether the copy was made. It leaves early when its mark is taken away.
 */
export async function browserClip(home: string, input: Readable, ack: (copied: boolean) => void, test: Pick<CliIO, "clipboard" | "clipboardMs"> = {}): Promise<number> {
  const stop = new AbortController(); let mark: ReturnType<typeof markHost> | undefined, watch: NodeJS.Timeout | undefined, answered = false;
  const answer = (copied: boolean) => { if (!answered) { answered = true; ack(copied); } };
  try {
    // An uninstall can begin while the host is still writing the value.
    if (!existsSync(join(home, "install.json"))) throw new Error("none");
    mark = markHost(home); watch = setInterval(() => { if (mark!.gone()) stop.abort(); }, 250);
    const parts: Buffer[] = []; let size = 0;
    for await (const part of addAbortSignal(stop.signal, input)) { const bytes = Buffer.from(part); size += bytes.length; if (size > 256 * 1024) throw new Error("too_large"); parts.push(bytes); }
    if (!size || mark.gone()) throw new Error("invalid");
    const io = { ...test, signal: stop.signal, write: () => answer(true), error: () => {} } as unknown as CliIO;
    await copyValue(io, Buffer.concat(parts).toString("utf8"), "");
    return 0;
  } catch { answer(false); return 1; }
  finally { clearInterval(watch); mark?.remove(); }
}
