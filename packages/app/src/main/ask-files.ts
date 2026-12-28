import { randomUUID } from "node:crypto";
import { CHUNK_BYTES, MAX_ENTRY_CHUNKS } from "vault-core";
import type { Attachment, Client } from "vault-client";
import type { FileView } from "../shared/api.js";
import { readAttachment, removeChunks, uploadChunks } from "./attachments.ts";
import type { ReadFile } from "./attachments.ts";
/**
 * The files chosen on the request card, apart from those of the entry form: discarding one set never drops the other. They belong to one request,
 * by the place of each in its labels, and are wiped when it is answered or leaves the screen, when it expires and when the vault locks.
 * The window only ever gets an id, a name and a size.
 */
export function createAskFiles() {
  let prompt: string | undefined, generation = 0, timer: NodeJS.Timeout | undefined;
  const chosen = new Map<number, ReadFile & { id: string }>(), sending = new Set<string>();
  // While a request's files go up their bytes are being read: none of them is replaced or removed.
  const idle = (id: string) => { if (sending.has(id)) throw { code: "busy" }; };
  const wipe = () => { generation++; if (timer) clearTimeout(timer); timer = undefined; prompt = undefined; for (const file of chosen.values()) file.bytes.fill(0); chosen.clear(); };
  const drop = (index: number) => { chosen.get(index)?.bytes.fill(0); chosen.delete(index); };
  return {
    wipe,
    /** The request on screen now, or none: files of any other are wiped. */
    follow(shown: string | undefined) { if (prompt !== undefined && prompt !== shown) wipe(); },
    /** False when refused, because the files of this request are being sent. */
    remove(id: string, index: number) { if (sending.has(id)) return false; if (prompt === id) drop(index); return true; },
    /** Reads the file chosen for one label. `asked` says whether the request is still on screen once the file is read. */
    async choose(id: string, index: number, path: string, expiresAt: number, asked: () => boolean): Promise<FileView> {
      idle(id); if (prompt !== id) wipe();
      // The request owns the read from its start, so a lock, another request or its end also reaches a file still being read.
      if (prompt === undefined) { prompt = id; timer = setTimeout(wipe, Math.max(0, Math.min(expiresAt - Date.now(), 2 ** 31 - 1))); timer.unref(); }
      const ticket = generation;
      let file: ReadFile;
      try { file = await readAttachment(path); }
      // A failure of the disk has a code of its own; the person only needs to know that the file cannot be read.
      // The request card also tells an empty file apart.
      catch (error) { const { code, empty } = error as { code?: unknown; empty?: boolean }; throw { code: empty ? "empty" : code === "too_large" ? "too_large" : "unreadable" }; }
      // Another choice of this request may have been read meanwhile, so only a wipe or a request that left the screen ends it.
      if (ticket !== generation || !asked()) { file.bytes.fill(0); throw { code: "locked" }; }
      try {
        idle(id);
        const chunks = [...chosen].reduce((total, [at, other]) => at === index ? total : total + Math.ceil(other.size / CHUNK_BYTES), Math.ceil(file.size / CHUNK_BYTES));
        if (chunks > MAX_ENTRY_CHUNKS) throw { code: "files_size" };
      } catch (error) { file.bytes.fill(0); throw error; }
      drop(index); const kept = { ...file, id: randomUUID() }; chosen.set(index, kept);
      return { id: kept.id, name: kept.name, type: kept.type, size: kept.size };
    },
    /**
     * Uploads the files of a request, in the order of its labels, and answers with them. A failed upload or a refused answer takes its chunks back.
     * With no reply to the answer they stay: the entry may be saved, and a lock clears what nobody took.
     */
    async send(service: Client, id: string, count: number, answer: (files: Attachment[]) => Promise<unknown>): Promise<void> {
      const ticket = generation, current = () => { if (ticket !== generation) throw { code: "locked" }; };
      const files = Array.from({ length: count }, (_, index) => prompt === id ? chosen.get(index) : undefined);
      // The card saves only with every file chosen, so a missing one was wiped.
      if (files.some(file => !file)) throw { code: "locked" };
      const uploaded: string[] = [];
      let answered = false;
      idle(id); sending.add(id);
      try {
        const attachments: Attachment[] = [];
        for (const file of files) attachments.push({ id: file!.id, name: file!.name, type: file!.type, size: file!.size, chunks: await uploadChunks(service, file!.bytes, uploaded, current) });
        current(); answered = true; await answer(attachments); wipe();
      } catch (error) {
        // "unavailable" is what the client says when no reply came.
        const { code } = error as { code?: unknown };
        if (!answered || typeof code === "string" && code !== "unavailable") await removeChunks(service, uploaded);
        throw error;
      }
      finally { sending.delete(id); }
    },
  };
}
export type AskFiles = ReturnType<typeof createAskFiles>;
