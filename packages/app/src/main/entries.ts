import { open, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { familyOf } from "vault-core";
import { readAttachment, removeChunks, uploadChunks } from "./attachments.ts";
import type { Client, Entry } from "vault-client";
import type { EntryInput, EntrySummary, EntryView, FileView, Result } from "../shared/api.js";
import { detailOf, present, stored } from "./families.ts";
import type { Clipboard } from "./clipboard.ts";
import { codeOf } from "./link.ts";
import { isShortValue } from "./short-notice.ts";
import { codeUri, parseKey, totp } from "./totp.ts";
/** How long a deleted entry can be put back. The window's toast stays up for less than this. */
export const UNDO_MS = 15000;
/** The value of a field that is not secret; a secret field, or none, is nothing. */
const plain = (entry: Entry, id: string) => { const field = entry.fields.find(item => item.id === id); return field && !field.secret ? field.value : ""; };
/** A row of the list: titles, usernames, websites and the other fields that are not secret, and nothing the entry keeps hidden. */
export const summarize = (entry: Entry, version: number): EntrySummary => {
  const { summary, view } = present(entry, version);
  // The field a copy from the list gives: the password or key, the card's number or the public key; none for a note, an environment or a signing key.
  const main = view.kind === "key" ? view.main : view.kind === "card" ? "number" : view.kind === "ssh" ? "publicKey" : undefined;
  return main && view.fields.some(field => field.id === main && field.filled) ? { ...summary, copy: main } : summary;
};
/** An open entry as the window gets it: a secret field says whether it holds a value, and the value stays here; the note and the one-time code key are always hidden. */
export const viewOf = (entry: Entry, version: number): EntryView => present(entry, version).view;
/** What is saved: the window's entry laid over the one the service holds; see `stored`. */
export const merge = (old: Entry | undefined, input: EntryInput, updatedAt: string, files = old?.files ?? []): Entry => stored(input, old, updatedAt, files);
export { detailOf };
const newest = (a: EntrySummary, b: EntrySummary) => a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1);
export type EntriesOptions = { service(): Client | undefined; clipboard: Clipboard; openUrl(url: string): Promise<void>; now?(): number; undoMs?: number };
/**
 * The entries as the window sees them. The list and the open entry that go to the window have no secret value; a value is fetched from the service again
 * for the one call that reveals, copies or turns it into a one-time code, and is never kept here.
 */
export function createEntries(options: EntriesOptions) {
  const now = options.now ?? Date.now, undoMs = options.undoMs ?? UNDO_MS;
  const pending = new Map<string, { name: string; type: string; size: number; bytes: Buffer }>(); let generation = 0;
  const discard = () => { generation++; for (const file of pending.values()) file.bytes.fill(0); pending.clear(); };
  let views = new Map<string, EntryView>(), held: { entry: Entry; timer: NodeJS.Timeout } | undefined, vaultGeneration = 0;
  const requireCurrent = (opened: number) => { if (opened !== vaultGeneration) throw { code: "locked" }; };
  async function run<T extends object>(work: (service: Client) => Promise<T>): Promise<Result<T>> {
    const service = options.service(); if (!service) return { ok: false, code: "unavailable" };
    const opened = vaultGeneration;
    try {
      const result = await work(service);
      requireCurrent(opened); return { ok: true, ...result } as Result<T>;
    } catch (error) { return { ok: false, code: codeOf(error) }; }
  }
  const part = (entry: Entry, name: string) => name === "note" ? entry.note : name.startsWith("f:") ? entry.fields.find(field => field.id === name.slice(2))?.value : undefined;
  const iso = () => new Date(now()).toISOString();
  const forget = () => { if (held) clearTimeout(held.timer); held = undefined; };
  const found = (value: string | undefined) => { if (value === undefined || value === "") throw { code: "not_found" }; return value; };
  return {
    attach: (path: string) => run(async () => {
      if (pending.size >= 50) throw { code: "limited" };
      const ticket = generation, read = await readAttachment(path);
      if (ticket !== generation || pending.size >= 50) { read.bytes.fill(0); throw { code: ticket !== generation ? "locked" : "limited" }; }
      const file: FileView = { id: randomUUID(), name: read.name, type: read.type, size: read.size };
      pending.set(file.id, read); return { file };
    }),
    discard() { discard(); return { ok: true } as const; },
    list: () => run(async service => {
      const opened = vaultGeneration;
      const rows = await service.entries.list();
      requireCurrent(opened);
      views = new Map(rows.map(row => [row.entry.id, viewOf(row.entry, row.version)]));
      return { entries: rows.map(row => summarize(row.entry, row.version)).sort(newest) };
    }),
    open: (id: string) => run(async service => {
      const cached = views.get(id); if (cached) return { entry: cached };
      const opened = vaultGeneration, row = await service.entries.get(id), entry = viewOf(row.entry, row.version);
      requireCurrent(opened); views.set(id, entry); return { entry };
    }),
    reveal: (id: string, name: string) => run(async service => ({ value: found(part((await service.entries.get(id)).entry, name)) })),
    copy: (id: string, name: string) => run(async service => {
      const opened = vaultGeneration, row = await service.entries.get(id);
      requireCurrent(opened);
      await options.clipboard.copy(found(part(row.entry, name))); return {};
    }),
    copySelection: (value: string) => run(async () => { await options.clipboard.copy(found(value)); return {}; }),
    code: (id: string) => run(async service => {
      // The tick that redraws the code runs on its own, so it must not count as the person's activity.
      const entry = (await service.entries.get(id, { quiet: true })).entry; if (!entry.totp) throw { code: "not_found" };
      const key = parseKey(entry.totp); if (!key) throw { code: "invalid_code_key" };
      try { return totp(key, now()); } finally { key.fill(0); }
    }),
    codeUri: (id: string) => run(async service => {
      const opened = vaultGeneration, entry = (await service.entries.get(id)).entry; if (!entry.totp) throw { code: "not_found" };
      requireCurrent(opened);
      const uri = codeUri(entry.totp, entry.title, plain(entry, "username")); if (!uri) throw { code: "invalid_code_key" };
      return { uri };
    }),
    copyCode: (id: string) => run(async service => {
      const opened = vaultGeneration;
      const entry = (await service.entries.get(id)).entry; if (!entry.totp) throw { code: "not_found" };
      requireCurrent(opened);
      const key = parseKey(entry.totp); if (!key) throw { code: "invalid_code_key" };
      try { await options.clipboard.copy(totp(key, now()).code); } finally { key.fill(0); }
      return {};
    }),
    openSite: (id: string) => run(async service => {
      // Only the address is "invalid"; a failure to read the entry keeps its own code (gone, locked, too many calls).
      const address = plain((await service.entries.get(id)).entry, "website").trim();
      let url: URL; try { url = new URL(address); } catch { throw { code: "invalid" }; }
      if (url.protocol !== "https:" && url.protocol !== "http:" || url.username || url.password) throw { code: "invalid" };
      await options.openUrl(url.href); return {};
    }),
    favorite: (id: string, favorite: boolean) => run(async service => {
      const { entry, version: from } = await service.entries.get(id);
      if (entry.favorite === favorite) return { wrote: false, from, version: from };
      const { version } = await service.entries.save({ ...entry, favorite }, from);
      return { wrote: true, from, version };
    }),
    save: async (input: EntryInput, expected: number) => {
      const used = new Map((input.files ?? []).flatMap(id => { const file = pending.get(id); return file ? [[id, file] as const] : []; })), ticket = generation;
      try { return await run(async service => {
        const uploaded: string[] = [];
        try {
          if (input.files !== undefined && (input.files.length > 50 || new Set(input.files).size !== input.files.length)) throw { code: "invalid" };
          if (input.kind === "env") for (const view of views.values()) if (view.kind === "env" && view.title === input.title && view.id !== input.id) throw { code: "project_taken" };
          const row = expected === 0 ? undefined : await service.entries.get(input.id);
          if (row && row.version !== expected) throw { code: "conflict" };
          if (row && familyOf(row.entry.kind) !== input.kind) throw { code: "invalid" };
          if (input.kind === "ssh") {
            // The four fields of the key are never the window's: an edit keeps the stored ones, and a new entry takes them from the key. The person's own fields follow them.
            const KEY = ["privateKey", "publicKey", "fingerprint", "type"] as const;
            if (input.files || input.fields.some(field => KEY.some(id => id.toLowerCase() === field.id.toLowerCase())) || !!row === !!input.ssh) throw { code: "invalid" };
            const entry = merge(row?.entry, input, iso());
            let key: Entry["fields"];
            if (row) key = row.entry.fields.filter(field => (KEY as readonly string[]).includes(field.id));
            else {
              const made = await service.sshKey(input.ssh!);
              if (ticket !== generation) throw { code: "locked" };
              key = KEY.map(id => ({ id, name: "", secret: id === "privateKey", value: made[id] }));
            }
            entry.fields = [...key, ...entry.fields];
            return service.entries.save(entry, expected);
          }
          let files = row?.entry.files ?? [];
          if (input.files !== undefined) {
            const existing = new Map(files.map(file => [file.id, file])); files = [];
            if (input.files.some(id => !existing.has(id) && !used.has(id))) throw { code: "not_found" };
            for (const id of input.files) {
              const old = existing.get(id); if (old) { files.push(old); continue; }
              const file = used.get(id)!, chunks = await uploadChunks(service, file.bytes, uploaded, () => { if (ticket !== generation) throw { code: "locked" }; });
              files.push({ id, name: file.name, type: file.type, size: file.size, chunks });
            }
          }
          if (ticket !== generation) throw { code: "locked" };
          return await service.entries.save(merge(row?.entry, input, iso(), files), expected);
        } catch (error) { await removeChunks(service, uploaded); throw error; }
      }); } finally { for (const [id, file] of used) { file.bytes.fill(0); pending.delete(id); } }
    },
    download: (entryId: string, fileId: string, choose: (name: string) => Promise<string | undefined>) => run(async service => {
      const ticket = generation, entry = (await service.entries.get(entryId)).entry, file = entry.files.find(file => file.id === fileId);
      if (ticket !== generation) throw { code: "locked" };
      if (!file) throw { code: "not_found" };
      const target = await choose(file.name);
      if (ticket !== generation) throw { code: "locked" };
      if (!target) throw { code: "cancelled" };
      const temporary = `${target}.${randomUUID()}.tmp`; let size = 0;
      try {
        const handle = await open(temporary, "wx", 0o600);
        try {
          for (let i = 0; i < file.chunks.length; i += 64) {
            const { data } = await service.chunks.get(entryId, file.chunks.slice(i, i + 64));
            for (const value of data) {
              const bytes = Buffer.from(value, "base64");
              try { if (ticket !== generation) throw { code: "locked" }; size += bytes.length; if (size > file.size) throw { code: "invalid" }; await handle.writeFile(bytes); } finally { bytes.fill(0); }
            }
          }
          if (size !== file.size || ticket !== generation) throw { code: ticket !== generation ? "locked" : "invalid" };
        } finally { await handle.close(); }
        if (ticket !== generation) throw { code: "locked" };
        await rename(temporary, target); return {};
      } finally { await rm(temporary, { force: true }); }
    }),
    remove: (id: string, expected: number) => run(async service => {
      const opened = vaultGeneration;
      const row = await service.entries.get(id); if (row.version !== expected) throw { code: "conflict" };
      await service.entries.remove(id, expected);
      requireCurrent(opened);
      forget();
      // Putting an entry back needs everything it had: the files of a document are gone with it, and a signing key read here has no private half, so neither comes back.
      if (row.entry.files.length || row.entry.kind === "signing") return { undo: false };
      const timer = setTimeout(() => { if (held?.entry.id === id) held = undefined; }, undoMs); timer.unref(); held = { entry: row.entry, timer };
      return { undo: true };
    }),
    undo: (id: string) => run(async service => {
      const kept = held; if (!kept || kept.entry.id !== id) throw { code: "not_found" };
      await service.entries.save(kept.entry, 0); forget(); return {};
    }),
    /** The vault is locked or the window is closing: nothing deleted can come back, and nothing is kept. */
    forget() { vaultGeneration++; discard(); forget(); views.clear(); },
  };
}
export type Entries = ReturnType<typeof createEntries>;
