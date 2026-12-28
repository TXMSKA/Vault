import { open, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { filename } from "vault-core";
import { VaultClientError } from "../../client/src/index.ts";
import type { Client } from "../../client/src/types.ts";
import { copy } from "./copy.ts";
import { proven } from "./proof.ts";
import { findEntry } from "./refs.ts";
import { visible } from "./run.ts";
import type { CliIO } from "./main.ts";
/** Up to this many chunks go in one request; the service reads them as one request, so one proof covers them. */
const BATCH = 256;
/** `vault file get <entry> <name> <destination>`: an attachment saved to a new file after the person's proof. A destination that exists is never overwritten; a folder takes the attachment's own name. */
export async function getFile(api: Client, io: CliIO, args: string[]): Promise<number> {
  if (args.length !== 3) throw new VaultClientError("invalid");
  const [reference, name, destination] = args, row = await findEntry(api, reference);
  const matches = row.entry.files.filter(file => file.id === name || file.name === name);
  if (!matches.length) throw new VaultClientError("not_found"); if (matches.length > 1) throw new VaultClientError("ambiguous");
  const file = matches[0]; let path = resolve(destination);
  if ((await stat(path).catch(() => undefined))?.isDirectory()) path = join(path, filename(file.name));
  const typed: { password?: string } = {}; let saved = false, written = 0;
  const handle = await open(path, "wx", 0o600).catch(error => { throw new VaultClientError((error as NodeJS.ErrnoException).code === "EEXIST" ? "file_exists" : "invalid"); });
  try {
    for (let at = 0; at < file.chunks.length; at += BATCH) {
      const { data } = await proven(io, proof => api.chunks.get(row.entry.id, file.chunks.slice(at, at + BATCH), proof), typed);
      for (const part of data) { const bytes = Buffer.from(part, "base64"); written += bytes.length; await handle.write(bytes); }
    }
    if (written !== file.size) throw new VaultClientError("failure");
    await handle.sync(); saved = true;
  } finally { await handle.close(); if (!saved) await rm(path, { force: true }); }
  io.write(copy(`Attachment "${visible(file.name)}" was saved to ${visible(path)} (${file.size} bytes).`, `Se guardó el adjunto "${visible(file.name)}" en ${visible(path)} (${file.size} bytes).`));
  return 0;
}
