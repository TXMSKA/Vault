import { newEntry, APPS_FIELD, MAX_FILE_BYTES } from "vault-core";
import type { Entry, Kind } from "vault-core";
import { sshFields } from "./ssh-fields.ts";
import { ServiceError } from "./errors.ts";
import type { ImportUnmapped } from "../../client/src/types.ts";
/** An attachment still in the file: its name, type and size, and where in the archive its bytes are (or the bytes themselves, when the file is not an archive). */
export type Attached = { name: string; type: string; size: number; zip: string; bytes?: Buffer };
/** What a file held: the entries it maps to, the attachments each one carries (by entry id), and everything that did not come across, by name. */
export type Parsed = { entries: Entry[]; blobs: Map<string, Attached[]>; unmapped: ImportUnmapped[] };
export const MAX_IMPORT = 10000;
export const parsed = (): Parsed => ({ entries: [], blobs: new Map(), unmapped: [] });
const TYPES: Record<string, string> = { pdf: "application/pdf", txt: "text/plain", zip: "application/zip", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", json: "application/json" };
export const typeOf = (name: string) => TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
export function host(url: string): string { try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? parsed.hostname : ""; } catch { return ""; } }
/** An empty entry of a kind, ready to be filled. */
export function draft(kind: Kind, title: string): Entry { const entry = newEntry(kind); entry.title = title; return entry; }
/** Sets one of the fields a kind is made with. */
export function set(entry: Entry, id: string, value: string) { entry.fields.find(field => field.id === id)!.value = value; }
/** Adds a field of the file's own; a name already taken gets a number. Nothing is added for an empty value. */
export function put(entry: Entry, base: string, name: string, value: string, secret = false) {
  if (value === "") return;
  let id = base.slice(0, 90) || "field", n = 1; const taken = new Set(entry.fields.map(field => field.id.toLowerCase()));
  while (taken.has(id.toLowerCase())) id = `${base.slice(0, 90)}-${++n}`;
  entry.fields.push({ id, name: name.slice(0, 100), value, secret });
}
/** A login's websites: the first is the website, the rest are fields beside it. */
export function sites(entry: Entry, urls: string[]) {
  const list = [...new Set(urls.map(url => url.trim()).filter(Boolean))];
  set(entry, "website", list[0] ?? ""); list.slice(1).forEach((url, index) => put(entry, `website-${index + 2}`, `Website ${index + 2}`, url));
}
/** Whether a field of the file, by its name, probably holds something that should stay hidden. */
export const secretName = (name: string) => /pass|secret|token|key|code|otp|cvv|recovery|backup|private|2fa|security/i.test(name) || /\bpin\b/i.test(name);
export const truthy = (value: unknown) => typeof value === "string" ? ["1", "true", "yes", "y"].includes(value.trim().toLowerCase()) : value === true || value === 1;
function sound(entry: Entry): boolean {
  const text = (value: string, max: number) => value.length <= max && !value.includes("\0");
  if (!text(entry.title, 500) || !text(entry.note, 32000) || !text(entry.totp, 8192) || entry.fields.length > 100) return false;
  if (!entry.fields.every(field => text(field.value, 32000) && text(field.name, 100) && field.id.length <= 100)) return false;
  return Buffer.byteLength(JSON.stringify(entry)) <= 220000 - 16;
}
/** An imported entry never says who it is shared with: a field of a file named like the apps of a login is dropped, whatever the case. */
export function unshared(entry: Entry): Entry { entry.fields = entry.fields.filter(field => field.id.toLowerCase() !== APPS_FIELD); return entry; }
/** Adds an entry, or lists it as not imported when it does not fit what Vault stores. A title is made when the file gave none. */
export function accept(out: Parsed, entry: Entry, blobs: Attached[] = [], name?: string): Entry | undefined {
  unshared(entry);
  if (!entry.title.trim()) entry.title = host(entry.fields.find(field => field.id === "website")?.value ?? "") || entry.fields.find(field => field.id === "username")?.value || "Untitled";
  if (entry.kind === "ssh") {
    try { entry.fields = sshFields(entry); }
    catch { out.unmapped.push({ name: entry.title.slice(0, 120), reason: "kind" }); return undefined; }
  }
  if (!sound(entry)) { out.unmapped.push({ name: (name ?? entry.title).slice(0, 120), reason: "limits" }); return undefined; }
  if (out.entries.length >= MAX_IMPORT) throw new ServiceError("too_large", 413);
  const kept: Attached[] = [];
  for (const blob of blobs) {
    if (blob.size > MAX_FILE_BYTES) out.unmapped.push({ name: `${entry.title}: ${blob.name}`.slice(0, 200), reason: "attachment_large" });
    else if (kept.length >= 50) out.unmapped.push({ name: `${entry.title}: ${blob.name}`.slice(0, 200), reason: "limits" });
    else kept.push(blob);
  }
  out.entries.push(entry); if (kept.length) out.blobs.set(entry.id, kept);
  return entry;
}
export const missing = (out: Parsed, entry: string, file: string) => out.unmapped.push({ name: `${entry}: ${file}`.slice(0, 200), reason: "attachment_missing" });
