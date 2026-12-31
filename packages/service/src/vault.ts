import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { link, lstat, mkdtemp, open, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join } from "node:path";
import { FileVaultStore, VaultMemory, createVaultUnlock, createEnvelope, encryptJson, decryptJson, encrypt, decrypt, unlock, newEntry, KINDS, id, version, chunkIds, stateInput, sealed as sealedInput, VaultError, isIcon } from "vault-core";
import { APPS_FIELD, keyApps, keyValue, withKeyApps, settleKey, familyOf, totp, MAX_PASSKEYS, MAX_ENTRY_CHUNKS } from "vault-core";
import type { Attachment, Entry, Passkey, Sealed, VaultLogger } from "vault-core";
import { assertion, attestation, makePasskey, matching, publicPasskey, rpIdOf } from "./passkey.ts";
import type { AppView, Backup, EntryAskKind, EntryRow, EnvImportCount, ImportCount, LoginSummary } from "../../client/src/types.ts";
import { ServiceError, object, text } from "./errors.ts";
import { duplicateKey, MAX_ENTRIES } from "./imports.ts";
import { sshFields } from "./ssh-fields.ts";
import { ImportFlow } from "./import-flow.ts";
import type { Parsed } from "./import-model.ts";
import { MAX_VARIABLES } from "./dotenv.ts";
import { appIdPattern } from "../../client/src/paths.ts";
import { isBrowser, manages, keyReader } from "./secrets.ts";
import type { Prompts } from "./prompts.ts";
import { PickJournal } from "./pick.ts";
import { signingEntry, signingFields, signingName, signWith, withoutPrivate } from "./signing.ts";
import { directoryIdentity, localError, localPath, missingPath, within } from "./local-path.ts";
/** `saving` adds what only a save is held to: a stored entry with an odd `$apps` still opens, and shares with nobody. */
export function validateEntry(value: unknown, saving = false): Entry {
  const has = (key: string) => !!value && typeof value === "object" && Object.hasOwn(value, key);
  const v = object(value, ["favorite", "fields", "files", ...has("icon") ? ["icon"] : [], "id", "kind", "note", ...has("passkeys") ? ["passkeys"] : [], "recovery", "title", "totp", "updatedAt"].join(",")); id(v.id);
  if (has("passkeys")) passkeyList(v.passkeys, v.kind, saving);
  if (Object.hasOwn(v, "icon") && !isIcon(v.icon)) throw new ServiceError("invalid");
  if (!KINDS.includes(v.kind as Entry["kind"]) || typeof v.favorite !== "boolean" || !Array.isArray(v.fields) || v.fields.length > 100 || !Array.isArray(v.files) || v.files.length > 50 || !Array.isArray(v.recovery) || v.recovery.length > 100) throw new ServiceError("invalid");
  text(v.title, 500); text(v.note, 32000); text(v.totp, 8192); if (!Number.isFinite(Date.parse(text(v.updatedAt, 64)))) throw new ServiceError("invalid");
  const names = new Set<string>();
  for (const field of v.fields) {
    const f = object(field, "id,name,secret,value"); const fieldId = text(f.id, 100); text(f.name, 100); text(f.value, 32000);
    if (!fieldId || typeof f.secret !== "boolean" || names.has(fieldId.toLowerCase())) throw new ServiceError("invalid"); names.add(fieldId.toLowerCase());
    if (v.kind === "env" && (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(fieldId) || f.secret !== true)) throw new ServiceError("invalid");
  }
  if (v.kind === "ssh") v.fields = sshFields(value as Entry);
  if (v.kind === "signing") v.fields = signingFields(value as Entry);
  if (v.kind === "apikey") {
    const entry = value as Entry;
    if (["key", "apps"].some(name => !entry.fields.some(field => field.id === name && field.secret === (name === "key")))) throw new ServiceError("invalid");
    appList(entry.fields.find(field => field.id === "apps")!.value);
  }
  const shared = saving ? (value as Entry).fields.find(field => field.id === APPS_FIELD) : undefined;
  if (shared) { if (v.kind !== "login" || shared.secret) throw new ServiceError("invalid"); appList(shared.value); }
  for (const recovery of v.recovery) { const r = object(recovery, "used,value"); text(r.value, 8192); if (typeof r.used !== "boolean") throw new ServiceError("invalid"); }
  for (const file of v.files) {
    const f = object(file, "chunks,id,name,size,type"); id(f.id); text(f.name, 180); text(f.type, 120); chunkIds(f.chunks);
    if (!Number.isSafeInteger(f.size) || Number(f.size) < 0 || Number(f.size) > 20 * 1024 * 1024) throw new ServiceError("invalid");
  }
  if (Buffer.byteLength(JSON.stringify(v)) > 220000 - 16) throw new ServiceError("too_large", 413);
  return value as Entry;
}
/** The apps of a field: valid, unique app ids. */
function appList(value: string) { const apps = value.split(",").map(app => app.trim()).filter(Boolean); if (apps.some(app => !appIdPattern.test(app)) || new Set(apps).size !== apps.length) throw new ServiceError("invalid"); }
export function origin(value: string): string {
  let url; try { url = new URL(value); } catch { throw new ServiceError("invalid"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new ServiceError("invalid"); return url.origin;
}
/** The files of one entry add up to 80 MB; a save past that is refused with its own code. */
const fits = (files: Attachment[]) => { if (files.reduce((total, file) => total + file.chunks.length, 0) > MAX_ENTRY_CHUNKS) throw new ServiceError("files_size", 409); };
/**
 * A new entry from a request. An API key's first value is its key, and its other values and every value of a note are secret fields named by
 * their label; a variable of an environment goes under its name. On a login, a card or a key, a label that names a field of the kind fills that
 * field, and the entry is kept as the form would keep it. A field of the person's own never takes the id that shares an entry with apps.
 */
function askEntry(ask: { kind: EntryAskKind; name: string; note: string; fields: string[] }, values: string[]): Entry {
  const entry = newEntry(ask.kind); entry.title = ask.name; entry.note = ask.note;
  const own = (label: string, value: string) => ({ id: crypto.randomUUID(), name: label, value, secret: true });
  if (ask.kind === "env") entry.fields = ask.fields.map((label, index) => ({ id: label, name: label, value: values[index], secret: true }));
  else if (ask.kind === "apikey") entry.fields = [{ id: "key", name: "", value: values[0] ?? "", secret: true }, { id: "apps", name: "", value: "", secret: false }, ...ask.fields.slice(1).map((label, index) => own(label, values[index + 1]))];
  else if (ask.kind === "login" || ask.kind === "card" || ask.kind === "key") {
    const known = entry.fields, named = ask.fields.map(label => known.find(field => field.id.toLowerCase() === label.toLowerCase()));
    // A key asked without a field called "key" gives its first other value to it, as an API key does.
    if (ask.kind === "key" && !named.some(field => field?.id === "key") && named.includes(undefined)) named[named.indexOf(undefined)] = known.find(field => field.id === "key");
    const rest: Entry["fields"] = [];
    named.forEach((field, index) => { if (field) field.value = values[index]; else rest.push(own(ask.fields[index], values[index])); });
    // As the form does, an empty field stays only when it is the main secret.
    entry.fields = [...known.filter(field => field.value !== "" || field.id === (ask.kind === "login" ? "password" : "key")), ...rest];
    return settleKey(entry);
  } else entry.fields = ask.fields.map((label, index) => own(label, values[index]));
  return entry;
}
const fieldValue = (entry: Entry, name: string) => entry.fields.find(field => field.id === name)?.value ?? "";
function pickDetail(entry: Entry) {
  const plain = (id: string) => entry.fields.find(field => field.id === id && !field.secret)?.value.trim();
  const user = plain("username"), site = plain("website");
  if (user) return { detail: user.slice(0, 500) };
  if (site) try {
    const url = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`);
    if (url.hostname) return { detail: url.hostname };
  } catch { /* A malformed website cannot supply a host. */ }
  return { kind: entry.kind };
}
export function selectCosmicLogin(entries: Entry[], email: string, siteOrigin: string): { status: "none" } | { status: "conflict" } | { status: "available"; password: string } {
  const passwords: string[] = [];
  for (const entry of entries) {
    if (entry.kind !== "login" || fieldValue(entry, "username") !== email) continue;
    const password = fieldValue(entry, "password"); if (!password) continue;
    try { if (origin(fieldValue(entry, "website")) !== siteOrigin) continue; } catch { continue; }
    passwords.push(password);
  }
  if (passwords.length > 1) return { status: "conflict" };
  return passwords.length === 1 ? { status: "available", password: passwords[0] } : { status: "none" };
}
/** A login's passkeys: a short list of well-formed credentials, each id once. A stored one carries its private key; one an app sends back may not. */
function passkeyList(value: unknown, kind: unknown, saving: boolean) {
  if (!Array.isArray(value) || value.length > MAX_PASSKEYS || (kind !== "login" && value.length > 0)) throw new ServiceError("invalid");
  const seen = new Set<string>();
  for (const item of value) {
    const withKey = !!item && typeof item === "object" && Object.hasOwn(item, "privateKey");
    if (saving && !withKey) throw new ServiceError("invalid");
    const p = object(item, `created,credentialId,displayName,${withKey ? "privateKey," : ""}rpId,rpName,signCount,userId,userName`);
    const credential = text(p.credentialId, 400); if (!/^[A-Za-z0-9_-]{16,400}$/.test(credential) || seen.has(credential)) throw new ServiceError("invalid"); seen.add(credential);
    rpIdOf(p.rpId); text(p.rpName, 200); text(p.userName, 200); text(p.displayName, 200);
    if (!/^[A-Za-z0-9_-]{1,88}$/.test(text(p.userId, 88)) || !Number.isSafeInteger(p.signCount) || Number(p.signCount) < 0 || !Number.isFinite(Date.parse(text(p.created, 64)))) throw new ServiceError("invalid");
    if (withKey && !/^[A-Za-z0-9+/]{100,400}={0,2}$/.test(text(p.privateKey, 400))) throw new ServiceError("invalid");
  }
}
// What an app sends back never makes or changes a passkey: it can only leave one out. Without the list at all the stored passkeys stay, as an app that does not know passkeys would otherwise drop them.
function keepPasskeys(input: Entry, stored: Entry | undefined): Entry {
  if (!input || typeof input !== "object") return input;
  const kept = stored?.passkeys ?? [];
  if (!Object.hasOwn(input, "passkeys")) return kept.length ? { ...input, passkeys: kept } : input;
  if (!Array.isArray(input.passkeys)) return input;
  const wanted = new Set(input.passkeys.map(item => item && typeof item === "object" ? (item as Passkey).credentialId : undefined));
  const { passkeys: _, ...rest } = input, left = kept.filter(passkey => wanted.has(passkey.credentialId));
  return left.length ? { ...rest, passkeys: left } : rest as Entry;
}
/** An entry as it leaves the service: no app ever reads a passkey's private key. */
const outward = (entry: Entry): Entry => entry.passkeys ? { ...entry, passkeys: entry.passkeys.map(passkey => publicPasskey(passkey) as Passkey) } : entry;
export type PasskeyCreate = { rpId: string; rpName: string; userId: string; userName: string; displayName: string };
export type PasskeyTarget = { entry: string; title: string; username: string; replaces: boolean };
export type PasskeyAccount = { entry: string; title: string; credentialId: string; userName: string; displayName: string };
/** The host a login's website names, lower case, without "www."; empty when it names none. */
function siteOf(entry: Entry): string {
  const raw = (fieldValue(entry, "website") ?? "").trim(); if (!raw) return "";
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}
/** An app that does not manage the vault never sees who an entry is shared with. */
// The console reads ordinary fields freely, but a secret value only leaves through the reveal route, after the person proves who they are.
const SECRET_IDS = new Set(["password", "number", "securityCode", "pin", "key", "license", "privateKey"]);
export const secretField = (entry: Entry, field: Entry["fields"][number]) => field.secret || entry.kind === "env" || SECRET_IDS.has(field.id);
// The text of a secure note is its secret: the console reads it through the reveal route, as "@note".
const secretNote = (entry: Entry) => familyOf(entry.kind) === "note";
export const withheld = (app: AppView, entry: Entry): Entry => app.id !== "vault-cli" ? entry : { ...entry, fields: entry.fields.map(field => secretField(entry, field) ? { ...field, value: "" } : field), ...secretNote(entry) ? { note: "" } : {}, totp: "", recovery: [] };
// A save from the console that carries a withheld (empty) secret keeps the stored one, so reading and saving an entry never blanks it.
function keepWithheld(input: Entry, stored: Entry): Entry {
  if (!input || typeof input !== "object" || !Array.isArray(input.fields)) return input;
  const fields = input.fields.map(field => { const old = field && typeof field === "object" ? stored.fields.find(item => item.id === field.id) : undefined; return old && secretField(stored, old) && field.value === "" ? { ...field, value: old.value } : field; });
  return { ...input, fields, note: secretNote(stored) && input.note === "" ? stored.note : input.note, totp: input.totp === "" ? stored.totp : input.totp, recovery: Array.isArray(input.recovery) && input.recovery.length === 0 ? stored.recovery : input.recovery };
}
const CREATED_MS = 5 * 60 * 1000;
/** A browser changes a saved login's username, password, website and title and nothing else: every other part stays as it is stored, whatever it sends. */
function browserChange(input: Entry, stored: Entry, updatedAt: string): Entry {
  const sent = Array.isArray(input?.fields) ? input.fields : [], ids = ["username", "password", "website"];
  const fields = stored.fields.map(field => { const next = ids.includes(field.id) ? sent.find(item => item?.id === field.id) : undefined; return next ? { ...field, value: next.value } : field; });
  // A login stored without one of the three takes it.
  for (const name of ids) { const next = sent.find(item => item?.id === name); if (next && !fields.some(field => field.id === name)) fields.push({ id: name, name: "", value: next.value, secret: name === "password" }); }
  return { ...stored, title: input?.title, fields, updatedAt };
}
const unshared = (app: AppView, row: EntryRow): EntryRow => manages(app) || !row.entry.fields.some(field => field.id === APPS_FIELD) ? row : { ...row, entry: { ...row.entry, fields: row.entry.fields.filter(field => field.id !== APPS_FIELD) } };
const batchIds = (value: unknown) => { if (!Array.isArray(value) || value.length < 1 || value.length > 64) throw new ServiceError("invalid"); return value.map(value => id(value).toLowerCase()); };
const backupPath = (value: string) => { const path = text(value, 4096); if (!isAbsolute(path)) throw new ServiceError("invalid"); return path; };
const sameFile = (a: BigIntStats, b: BigIntStats) => b.isFile() && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs;
const sameBackup = (a: BigIntStats, b: BigIntStats) => sameFile(a, b) && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size;
const sameExportFile = (a: BigIntStats, b: BigIntStats) => sameBackup(a, b) || !a.ino && !b.ino && b.isFile() && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size;
const noHardLinks = new Set(["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EPERM", "EINVAL"]);
// The cap includes a maximum-sized sealed entry; chunk lines are much smaller.
async function* backupLines(file: FileHandle) {
  const buffer = Buffer.alloc(32768), decoder = new TextDecoder("utf-8", { fatal: true }); let pending = Buffer.alloc(0), position = 0;
  for (;;) {
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position); if (!bytesRead) break; position += bytesRead;
    let start = 0;
    while (start < bytesRead) {
      const end = buffer.indexOf(10, start), stop = end < 0 || end >= bytesRead ? bytesRead : end + 1, part = buffer.subarray(start, stop);
      if (pending.length + part.length > 310000) throw new ServiceError("invalid");
      pending = Buffer.concat([pending, part]); start = stop;
      if (part.at(-1) === 10) {
        const bytes = pending; pending = Buffer.alloc(0);
        if (bytes.length === 1 || bytes.includes(13)) throw new ServiceError("invalid");
        let value: unknown; try { value = JSON.parse(decoder.decode(bytes.subarray(0, -1))); } catch { throw new ServiceError("invalid"); }
        yield { value, bytes };
      }
    }
  }
  if (pending.length) throw new ServiceError("invalid");
}
type BackupScan = { key: CryptoKey; digest: string; entries: number; chunks: number };
type RestoreEntry = { id: string; chunks: string[]; sealed(): Promise<Sealed> };
/** A full restore preserves every distinct id. Only a merge into an existing vault uses import matching. */
function restoreFilter(existing: EntryRow[]) {
  const known = new Set(existing.map(row => duplicateKey(row.entry))), ids = new Set(existing.map(row => row.entry.id.toLowerCase()));
  return (entry: Entry) => {
    const id = entry.id.toLowerCase();
    if (ids.has(id)) { if (!existing.length) throw new ServiceError("invalid"); return false; }
    if (existing.length) {
      const identity = duplicateKey(entry);
      if (known.has(identity)) return false;
      known.add(identity);
    }
    ids.add(id); return true;
  };
}
async function scanBackup(file: FileHandle, password: string, entry: (value: Entry, index: number) => Promise<void>, chunk: (id: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>, previous?: BackupScan): Promise<BackupScan> {
  const hash = createHash("sha256"), claims = new Set<string>(), seen = new Set<string>(); let header: { entries: number; chunks: number } | undefined, key: CryptoKey | undefined, entries = 0, chunks = 0, digest: string | undefined;
  for await (const line of backupLines(file)) {
    if (digest !== undefined) throw new ServiceError("invalid");
    if (!header) {
      const value = object(line.value, "counts,envelope,format,version"), counts = object(value.counts, "chunks,entries");
      if (value.format !== "vault-backup" || value.version !== 2 || !Number.isSafeInteger(counts.entries) || Number(counts.entries) < 0 || Number(counts.entries) > MAX_ENTRIES || !Number.isSafeInteger(counts.chunks) || Number(counts.chunks) < 0 || Number(counts.chunks) > 6400) throw new ServiceError("invalid");
      const state = stateInput(value.envelope); header = { entries: counts.entries as number, chunks: counts.chunks as number };
      if (previous) key = previous.key;
      else { const opened = await unlock(state, password); opened.bytes.fill(0); key = opened.key; }
    } else if (entries < header.entries) {
      const value = object(line.value, "entry"), opened = validateEntry(await decryptJson(key!, sealedInput(value.entry, 220000), `backup-entry:${entries}`));
      for (const claim of chunkIds(opened.files.flatMap(file => file.chunks))) { const normalized = claim.toLowerCase(); if (claims.has(normalized) || claims.size >= header.chunks) throw new ServiceError("invalid"); claims.add(normalized); }
      await entry(opened, entries++);
    } else if (chunks < header.chunks) {
      const value = object(line.value, "chunk,id"), chunkId = id(value.id), normalized = chunkId.toLowerCase();
      if (!claims.has(normalized) || seen.has(normalized)) throw new ServiceError("invalid"); seen.add(normalized);
      const bytes = await decrypt(key!, sealedInput(value.chunk, 32784), `backup-chunk:${chunks++}:${chunkId}`);
      try { await chunk(normalized, bytes); } finally { bytes.fill(0); }
    } else {
      const value = object(line.value, "end"), end = object(await decryptJson(key!, sealedInput(value.end, 256), "backup-end"), "chunks,digest,entries");
      digest = hash.digest("hex");
      if (claims.size !== chunks || end.entries !== entries || end.chunks !== chunks || end.digest !== digest || previous && previous.digest !== digest) throw new ServiceError("invalid");
      continue;
    }
    hash.update(line.bytes);
  }
  if (!header || !key || digest === undefined) throw new ServiceError("invalid"); return { key, digest, entries, chunks };
}
export class Vault {
  store: FileVaultStore; memory: VaultMemory; auth: ReturnType<typeof createVaultUnlock>; now: () => number; lastRead = new Map<string, Map<string, string>>(); importer = new ImportFlow(this);
  /** The chunks this process handed out that no save took yet. */
  private unbound = new Set<string>();
  /** Permissions a pick approval has granted and not yet committed (pick.ts). */
  picks = new PickJournal();
  cosmicOrigin: string;
  /** Test runs only, set in code by startService: the console reads secret values as the app does. Nothing a request carries can set it. */
  consoleReadsSecrets = false;
  /** The console (vault-cli) never reads a secret value without proof. */
  private console(app: AppView) { return app.id === "vault-cli" && !this.consoleReadsSecrets; }
  private shown(app: AppView, entry: Entry) { return outward(this.console(app) ? withheld(app, entry) : entry); }
  /** The logins each browser made a moment ago, the only ones it may remove again (an undo). Forgotten on a lock. */
  private created = new Map<string, Map<string, number>>();
  private fresh(app: AppView, entryId: string) { return (this.created.get(app.id)?.get(entryId.toLowerCase()) ?? -Infinity) > this.now() - CREATED_MS; }
  /** A row as the caller may see it. The console learns that an entry has a 2FA key, never the key: the code comes through reveal. */
  private view(app: AppView, row: EntryRow, entry: Entry): EntryRow { return { ...row, entry: this.shown(app, entry), ...this.console(app) && entry.totp ? { hasCode: true as const } : {} }; }
  /** Ticket captured for an in-flight Cosmic password read. A later unlock does not revive it. */
  cosmicTicket: number | null = null;
  constructor(home: string, now: () => number, idle: number, logger: VaultLogger, cosmicOrigin: string) {
    this.store = new FileVaultStore(home); this.memory = new VaultMemory(now, idle); this.auth = createVaultUnlock(this.store, { memory: this.memory, clock: now, logger }); this.now = now; this.cosmicOrigin = cosmicOrigin;
    this.memory.onLock = () => { this.importer.forget(); this.created.clear(); };
  }
  key(touch = true) { const ticket = this.memory.ticket(); const key = this.memory.get(ticket); if (touch) this.memory.touch(); return { key, ticket }; }
  check(ticket: number) { this.memory.get(ticket); }
  allowed(app: AppView, kind: Entry["kind"]) { if (!app.kinds.includes(kind) || (kind === "apikey" || kind === "ssh" || kind === "signing") && !manages(app)) throw new ServiceError("not_found", 404); }
  private async keyRows(app: AppView) {
    if (!keyReader(app)) throw new ServiceError("forbidden", 403);
    return (await this.rows(false)).filter(({ entry }) => keyApps(entry).includes(app.id) && keyValue(entry).length > 0);
  }
  /** Lists the keys the person allowed for the app, by name, without their values. */
  async keyList(app: AppView) { return (await this.keyRows(app)).map(({ entry }) => ({ id: entry.id, label: entry.title })); }
  /** Reads the entry the person chose in the app, on every request. */
  async keyRead(app: AppView, entryId: string, prompts: Prompts) {
    const row = (await this.keyRows(app)).find(({ entry }) => entry.id.toLowerCase() === entryId.toLowerCase());
    if (!row) throw new ServiceError("not_found", 404);
    const { entry } = row;
    if (!app.permissions.includes(`key:${entry.id.toLowerCase()}`)) { const prompt = prompts.key(app, { entry: entry.id, label: entry.title }); throw new ServiceError("key_approval_required", 403, { prompt: prompt.id }); }
    let usage = this.lastRead.get(entry.id); if (!usage) { usage = new Map(); this.lastRead.set(entry.id, usage); } usage.set(app.id, new Date(this.now()).toISOString());
    return { key: keyValue(entry) };
  }
  async keyApproval(app: AppView, entry: string, label: string) {
    const row = (await this.keyRows(app)).find(row => row.entry.id.toLowerCase() === entry.toLowerCase());
    if (!row) throw new ServiceError("not_found", 404);
    if (row.entry.title !== label) throw new ServiceError("not_pending", 409);
  }
  async keyRevoke(app: AppView, target: string, entryId: string) {
    const row = await this.get(app, entryId); if (row.entry.kind !== "apikey" && row.entry.kind !== "login") throw new ServiceError("not_found", 404);
    const entry = withKeyApps(row.entry, keyApps(row.entry).filter(app => app !== target)); entry.updatedAt = new Date(this.now()).toISOString();
    await this.save(app, entry, row.version); return { ok: true };
  }
  /** What a pick offers: an API key or a key with a value, and a login only when it already has apps. */
  private pickable({ entry }: EntryRow) { return (entry.kind === "apikey" || entry.kind === "key" || entry.kind === "login" && keyApps(entry).length > 0) && keyValue(entry).length > 0; }
  /** The keys that can be picked, by label, and whether the asking app already has each one. */
  async pickOptions(appId: string) {
    const rows = (await this.rows()).filter(row => this.pickable(row)), titles = new Map<string, number>();
    for (const { entry } of rows) titles.set(entry.title, (titles.get(entry.title) ?? 0) + 1);
    return rows.map(({ entry }) => ({ id: entry.id, label: entry.title, allowed: keyApps(entry).includes(appId), ...titles.get(entry.title)! > 1 ? pickDetail(entry) : {} }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
  }
  /** The chosen key as the person saw it (`label` is its title: another title is a conflict), and whether the app still has to be added to its apps. */
  async pickPlan(appId: string, entryId: string, label: string) {
    const row = await this.pickRow(entryId);
    if (row.entry.title !== label) throw new ServiceError("not_pending", 409);
    return { row, entry: row.entry.id, label: row.entry.title, added: !keyApps(row.entry).includes(appId) };
  }
  /** Adds the app to the key's apps, saved with the version the plan read. This save is the commit point of a pick. */
  async pickAdd(manager: AppView, appId: string, plan: Awaited<ReturnType<Vault["pickPlan"]>>) {
    await this.save(manager, this.withApps(plan.row.entry, [...keyApps(plan.row.entry), appId]), plan.row.version);
  }
  /** Whether the app is in the apps of that key; throws while the vault is locked. */
  async listed(appId: string, entryId: string) {
    return (await this.rows(false)).some(({ entry }) => entry.id.toLowerCase() === entryId.toLowerCase() && keyApps(entry).includes(appId));
  }
  private async pickRow(entryId: string) {
    const row = (await this.rows()).find(row => row.entry.id.toLowerCase() === entryId.toLowerCase() && this.pickable(row));
    if (!row) throw new ServiceError("not_found", 404); return row;
  }
  private withApps(source: Entry, apps: string[]) {
    const entry = withKeyApps(source, apps); entry.updatedAt = new Date(this.now()).toISOString(); return entry;
  }
  async keyUsage() {
    const entries = new Set((await this.rows(false)).filter(({ entry }) => ["login", "key", "apikey"].includes(entry.kind)).map(row => row.entry.id));
    for (const entry of this.lastRead.keys()) if (!entries.has(entry)) this.lastRead.delete(entry);
    return [...this.lastRead].flatMap(([entry, apps]) => [...apps].map(([app, lastRead]) => ({ entry, app, lastRead })));
  }
  private async opened(key: CryptoKey, row: { id: string; version: number; sealed: Parameters<typeof decryptJson>[1]; chunks: string[] }): Promise<EntryRow> {
    const entry = validateEntry(await decryptJson(key, row.sealed, `entry:${row.id}`)); if (entry.id !== row.id) throw new ServiceError("invalid");
    if (chunkIds(entry.files.flatMap(file => file.chunks)).map(id => id.toLowerCase()).sort().join() !== [...row.chunks].sort().join()) throw new ServiceError("invalid");
    return { entry, version: row.version };
  }
  async rows(touch = true): Promise<EntryRow[]> {
    const { key, ticket } = this.key(touch), rows = await this.store.entries();
    const opened: EntryRow[] = [];
    for (const row of rows) opened.push(await this.opened(key, row));
    this.check(ticket); return opened;
  }
  // One entry by its id: only its own record is decrypted, so a single read never waits on every other entry (each file read and decryption queues on Node's few worker threads, which a sync round also uses).
  async row(entryId: string, touch = true): Promise<EntryRow | undefined> {
    const { key, ticket } = this.key(touch), stored = await this.store.entry(entryId);
    const found = stored ? await this.opened(key, stored) : undefined;
    this.check(ticket); return found;
  }
  async list(app: AppView, site?: string) {
    if (app.id === "horizon" && site === undefined) throw new ServiceError("forbidden", 403);
    const requested = site === undefined ? undefined : origin(site);
    if (requested !== undefined) this.allowed(app, "login");
    return (await this.rows(false)).filter(row => app.kinds.includes(row.entry.kind) && (!["apikey", "ssh", "signing"].includes(row.entry.kind) || manages(app)) && (requested === undefined || row.entry.kind === "login" && row.entry.fields.some(field => {
      if (field.id !== "website") return false; try { return origin(field.value) === requested; } catch { return false; }
    }))).map(row => unshared(app, row)).map(row => this.view(app, row, withoutPrivate(row.entry)));
  }
  async summaries(app: AppView): Promise<LoginSummary[]> {
    this.allowed(app, "login");
    // The extension lists the logins on every page the person opens; that is not the person using Vault.
    return (await this.rows(!isBrowser(app))).filter(row => row.entry.kind === "login").map(({ entry, version }) => ({ id: entry.id, version, title: entry.title, username: fieldValue(entry, "username"), website: fieldValue(entry, "website"), ...entry.icon?.startsWith("glyph:") ? { icon: entry.icon } : entry.icon ? { picture: true as const } : {}, hasCode: !!entry.totp }));
  }
  async login(app: AppView, entryId: unknown) {
    const entry = id(entryId); this.allowed(app, "login");
    const row = await this.row(entry);
    if (!row || row.entry.kind !== "login") throw new ServiceError("not_found", 404);
    const view = unshared(app, row), seen = this.view(app, view, view.entry);
    // The extension fills and saves: it never gets recovery codes. A passkey's private half is already left out for everyone.
    return isBrowser(app) ? { ...seen, entry: { ...seen.entry, recovery: [] } } : seen;
  }
  private async cosmicMode(): Promise<"missing" | "locked" | "open"> {
    if (!(await this.store.envelope()).state) return "missing";
    try { this.memory.get(this.memory.ticket()); return "open"; } catch (error) { if (error instanceof Error && error.message === "locked") return "locked"; throw error; }
  }
  async cosmicPasswordStatus(email: string) {
    const mode = await this.cosmicMode(); if (mode === "missing") return { state: "none" as const }; if (mode === "locked") return { state: "locked" as const };
    let entries: Entry[];
    try { entries = (await this.rows(false)).map(row => row.entry); } catch (error) { if (error instanceof Error && error.message === "locked") return { state: "locked" as const }; throw error; }
    const selected = selectCosmicLogin(entries, email, this.cosmicOrigin);
    if (selected.status === "conflict") throw new ServiceError("conflict", 409);
    return { state: selected.status === "available" ? "available" as const : "none" as const };
  }
  async cosmicPasswordRead(email: string) {
    const mode = await this.cosmicMode();
    if (mode === "missing") throw new ServiceError("not_found", 404);
    if (mode === "locked") throw new ServiceError("locked", 423);
    const ticket = this.memory.ticket(); this.cosmicTicket = ticket;
    const entries = (await this.rows(false)).map(row => row.entry);
    this.memory.get(ticket);
    const selected = selectCosmicLogin(entries, email, this.cosmicOrigin);
    this.memory.get(ticket);
    if (selected.status === "none") throw new ServiceError("not_found", 404);
    if (selected.status === "conflict") throw new ServiceError("conflict", 409);
    return { password: selected.password };
  }
  /** The apps a key or a login is shared with: as stored now (`stored`), or as the given input names them. Anything else shares with none. */
  async sharedWith(app: AppView, input: unknown, stored = true): Promise<string[]> {
    const entryId = id((input as Entry)?.id);
    if (!stored) return keyApps(input as Entry);
    const row = (await this.rows()).find(row => row.entry.id.toLowerCase() === entryId.toLowerCase());
    if (!row) return []; this.allowed(app, row.entry.kind); return keyApps(row.entry);
  }
  /** Only an app that manages the vault changes who an entry is shared with: a save by any other keeps the stored `$apps` of a login whatever the caller sent, and never adds one. */
  private sharing(app: AppView, entry: Entry, stored?: Entry): Entry {
    if (manages(app)) return entry;
    const kept = stored?.kind === "login" ? stored.fields.find(field => field.id === APPS_FIELD) : undefined;
    // A shared login cannot be turned into another kind by an app that may not see who it is shared with.
    if (kept && entry.kind !== "login" && keyApps(stored!).length) throw new ServiceError("not_found", 404);
    const fields = entry.fields.filter(field => field.id !== APPS_FIELD);
    if (kept && entry.kind === "login") { const at = entry.fields.findIndex(field => field.id === APPS_FIELD); fields.splice(at < 0 ? fields.length : at, 0, structuredClone(kept)); }
    return { ...entry, fields };
  }
  async save(app: AppView, input: unknown, expected: unknown, stored?: () => void) {
    // Check the stored kind before replacement validation so hidden IDs stay indistinguishable.
    const entryId = id((input as Entry)?.id);
    const { key, ticket } = this.key(), existing = (await this.rows()).find(row => row.entry.id.toLowerCase() === entryId.toLowerCase());
    if (existing) this.allowed(app, existing.entry.kind);
    // An app that does not know icons leaves the stored one as it is; an empty icon takes it away, so that an entry without one has no such key.
    if ((input as Entry)?.kind === "signing" || existing?.entry.kind === "signing") {
      if (!existing || existing.entry.kind !== "signing" || (input as Entry)?.kind !== "signing") throw new ServiceError("invalid");
      input = { ...(input as Entry), fields: existing.entry.fields, files: [], totp: "", recovery: [] };
    }
    if (this.console(app) && existing) input = keepWithheld(input as Entry, existing.entry);
    if (isBrowser(app) && existing) input = browserChange(input as Entry, existing.entry, new Date(this.now()).toISOString());
    input = keepPasskeys(input as Entry, existing?.entry);
    const { icon = existing?.entry.icon, ...rest } = input as Entry, entry = validateEntry(this.sharing(app, validateEntry(icon === undefined || icon === "" ? rest : { ...rest, icon }), existing?.entry), true); version(expected, true); this.allowed(app, entry.kind);
    if (existing && (existing.entry.kind === "ssh" || entry.kind === "ssh") && (entry.kind !== existing.entry.kind || fieldValue(entry, "privateKey") !== fieldValue(existing.entry, "privateKey"))) throw new ServiceError("invalid");
    if (!existing && expected !== 0) throw new ServiceError("not_found", 404);
    if (entry.kind === "env" && (await this.rows()).some(row => row.entry.kind === "env" && row.entry.title === entry.title && row.entry.id !== entry.id)) throw new ServiceError("conflict", 409);
    const sealed = await encryptJson(key, entry, `entry:${entry.id}`); this.check(ticket);
    const result = await this.store.save(entry.id, sealed, expected as number, entry.files.flatMap(file => file.chunks)); this.taken(entry.files); stored?.();
    // A lock during the write has already forgotten every browser's undo rights.
    this.check(ticket);
    if (isBrowser(app) && !existing) {
      const recent = this.created.get(app.id) ?? new Map<string, number>(), now = this.now();
      for (const [id, at] of recent) if (at <= now - CREATED_MS) recent.delete(id);
      this.created.set(app.id, recent.set(entry.id.toLowerCase(), now));
    }
    return result;
  }
  async remove(app: AppView, entryId: unknown, expected: unknown) {
    const entry = id(entryId);
    if (isBrowser(app) && !this.fresh(app, entry)) throw new ServiceError("forbidden", 403);
    const { ticket } = this.key();
    const row = (await this.rows()).find(row => row.entry.id.toLowerCase() === entry.toLowerCase()); if (!row) throw new ServiceError("not_found", 404);
    this.allowed(app, row.entry.kind); version(expected); this.check(ticket); await this.store.remove(entry, expected as number);
    for (const recent of this.created.values()) recent.delete(entry.toLowerCase());
    this.check(ticket); this.lastRead.delete(row.entry.id); return { ok: true };
  }
  /** The signing entry with this name, matched exactly. */
  async signingKey(name: string) {
    const found = (await this.rows()).filter(row => row.entry.kind === "signing" && row.entry.title === name);
    if (found.length !== 1) throw new ServiceError("not_found", 404);
    return found[0];
  }
  async signingPublic(name: unknown) {
    const { entry } = await this.signingKey(signingName(name));
    const value = (id: string) => entry.fields.find(field => field.id === id)!.value;
    return { id: entry.id, name: entry.title, publicKey: value("publicKey"), fingerprint: value("fingerprint") };
  }
  /** A new signing key, after the person allowed it. Names are unique among signing keys. */
  /** The logins a new passkey for the site may go to: those whose website is the site or under it, each with whether it already has a passkey for this account. */
  async passkeyTargets(rpId: string, userId: string): Promise<PasskeyTarget[]> {
    const rows = await this.rows();
    return rows.filter(row => row.entry.kind === "login" && (siteOf(row.entry) === rpId || siteOf(row.entry).endsWith(`.${rpId}`) || (row.entry.passkeys ?? []).some(passkey => passkey.rpId === rpId)))
      .map(row => ({ entry: row.entry.id, title: row.entry.title, username: fieldValue(row.entry, "username") ?? "", replaces: (row.entry.passkeys ?? []).some(passkey => passkey.rpId === rpId && passkey.userId === userId) }))
      .sort((a, b) => Number(b.replaces) - Number(a.replaces) || a.title.localeCompare(b.title));
  }
  /** The passkeys that answer a sign-in on the site, without their keys. */
  async passkeyAccounts(rpId: string, allow: readonly string[]): Promise<PasskeyAccount[]> {
    return matching((await this.rows()).map(row => row.entry), rpId, allow).map(({ entry, passkey }) => ({ entry: entry.id, title: entry.title, credentialId: passkey.credentialId, userName: passkey.userName, displayName: passkey.displayName }));
  }
  /** Every passkey without its key: what Windows shows in its own list of sign-ins. */
  async passkeyCache(): Promise<Omit<Passkey, "privateKey">[]> {
    return (await this.rows()).flatMap(row => (row.entry.passkeys ?? []).map(publicPasskey));
  }
  /**
   * Makes a passkey and keeps it in the chosen login, or in a new login for the site. One account has one passkey per site: a passkey for the same user handle,
   * in any login, is replaced. Returns the CTAP2 answer for the site.
   */
  async passkeyCreate(request: PasskeyCreate, target: string): Promise<{ attestation: string; credentialId: string; entry: string }> {
    const { key, ticket } = this.key(), rows = await this.rows(), now = new Date(this.now());
    const passkey = makePasskey({ rpId: request.rpId, rpName: request.rpName, userId: Buffer.from(request.userId, "base64url"), userName: request.userName, displayName: request.displayName }, now);
    const chosen = target === "new" ? undefined : rows.find(row => row.entry.id.toLowerCase() === id(target).toLowerCase() && row.entry.kind === "login");
    if (target !== "new" && !chosen) throw new ServiceError("not_found", 404);
    if (!chosen && rows.length >= MAX_ENTRIES) throw new ServiceError("limited", 429);
    const same = (item: Passkey) => item.rpId === request.rpId && item.userId === request.userId;
    let entry: Entry, expected: number;
    if (chosen) {
      const kept = (chosen.entry.passkeys ?? []).filter(item => !same(item));
      if (kept.length >= MAX_PASSKEYS) throw new ServiceError("limited", 429);
      entry = { ...chosen.entry, passkeys: [...kept, passkey], updatedAt: now.toISOString() }; expected = chosen.version;
    } else {
      entry = newEntry("login"); entry.title = request.rpName.trim() || request.rpId; entry.updatedAt = now.toISOString();
      for (const field of entry.fields) { if (field.id === "username") field.value = request.userName; if (field.id === "website") field.value = `https://${request.rpId}`; }
      entry.passkeys = [passkey]; expected = 0;
    }
    const sealed = await encryptJson(key, validateEntry(entry, true), `entry:${entry.id}`); this.check(ticket);
    await this.store.save(entry.id, sealed, expected, entry.files.flatMap(file => file.chunks)); this.check(ticket);
    // Only now that the new passkey is kept does the old one of the account leave every other login, so a failure never leaves the account without one.
    // A login that cannot be rewritten keeps its old passkey: the new one is stored, so the site still gets its answer.
    for (const row of rows) if (row !== chosen && (row.entry.passkeys ?? []).some(same)) {
      try {
        const rest = row.entry.passkeys!.filter(item => !same(item)), { passkeys: _, ...plain } = row.entry, old = rest.length ? { ...row.entry, passkeys: rest } : plain as Entry;
        const value = await encryptJson(key, validateEntry(old, true), `entry:${old.id}`); this.check(ticket); await this.store.save(old.id, value, row.version, old.files.flatMap(file => file.chunks));
      } catch { /* The old passkey stays where it was. */ }
    }
    return { attestation: attestation(passkey).toString("base64"), credentialId: passkey.credentialId, entry: entry.id };
  }
  /** Signs a sign-in with the chosen passkey. Vault passkeys are synced, so the counter stays at zero and nothing is written. */
  async passkeyAssert(rpId: string, credentialId: string, clientDataHash: Buffer): Promise<{ assertion: string; credentialId: string }> {
    this.key();
    const found = matching((await this.rows()).map(row => row.entry), rpId, [credentialId])[0];
    if (!found) throw new ServiceError("not_found", 404);
    return { assertion: assertion(found.passkey, clientDataHash).toString("base64"), credentialId };
  }
  async signingCreate(name: string) {
    const { key, ticket } = this.key(), rows = await this.rows();
    if (rows.some(row => row.entry.kind === "signing" && row.entry.title === name)) throw new ServiceError("exists", 409);
    if (rows.length >= MAX_ENTRIES) throw new ServiceError("limited", 429);
    const entry = signingEntry(crypto.randomUUID(), name, new Date(this.now()).toISOString());
    const sealed = await encryptJson(key, validateEntry(entry, true), `entry:${entry.id}`); this.check(ticket);
    await this.store.save(entry.id, sealed, 0, []); this.check(ticket);
    return this.signingPublic(name);
  }
  /** Whether an entry of this kind and exact title is stored; it never touches the idle time. */
  async askExists(kind: EntryAskKind, name: string) { this.key(false); return (await this.rows(false)).some(row => row.entry.kind === kind && row.entry.title === name); }
  /**
   * The values the person typed and the files they chose, kept after they chose to. An environment is a project, so one of that name is
   * updated by the normal versioned save: typed values replace or add variables and files are added, empty ones and the rest stay.
   * Every other kind is always a new entry.
   */
  async askSave(app: AppView, ask: { kind: EntryAskKind; name: string; note: string; fields: string[] }, values: string[], files: Attachment[] = [], stored: (entry: string) => void = () => {}) {
    const { key, ticket } = this.key(), rows = await this.rows();
    if (values.some(value => value.length > 32000)) throw new ServiceError("too_large", 413);
    if (ask.kind === "env") {
      const same = rows.filter(row => row.entry.kind === "env" && row.entry.title === ask.name);
      if (same.length > 1) throw new ServiceError("conflict", 409);
      if (same.length) {
        const entry = structuredClone(same[0].entry);
        ask.fields.forEach((label, index) => {
          if (!values[index]) return;
          const field = entry.fields.find(item => item.id.toLowerCase() === label.toLowerCase());
          if (field) field.value = values[index]; else entry.fields.push({ id: label, name: label, value: values[index], secret: true });
        });
        if (entry.files.length + files.length > 50) throw new ServiceError("files_full", 409);
        fits([...entry.files, ...files]);
        entry.files.push(...files); entry.updatedAt = new Date().toISOString(); await this.save(app, entry, same[0].version, () => stored(entry.id));
        return entry.id;
      }
    }
    if (rows.length >= MAX_ENTRIES) throw new ServiceError("limited", 429);
    fits(files);
    const entry = askEntry(ask, values); entry.files = files;
    const sealed = await encryptJson(key, validateEntry(entry, true), `entry:${entry.id}`); this.check(ticket);
    await this.store.save(entry.id, sealed, 0, files.flatMap(file => file.chunks)); this.taken(files); stored(entry.id); this.check(ticket);
    return entry.id;
  }
  /** Removes the uploaded chunks of an answer that was not kept. The store refuses any chunk an entry holds, and this needs no key, so it works when the vault locked. */
  async dropChunks(files: unknown) {
    const ids = (Array.isArray(files) ? files : []).flatMap(file => Array.isArray(file?.chunks) ? file.chunks as unknown[] : []).filter((value): value is string => typeof value === "string");
    if (ids.length) await this.store.staged(async store => { for (const chunk of ids) await store.removeChunk(chunk).catch(() => undefined); });
  }
  /** An entry took these chunks: they are no longer this process's to take back. */
  private taken(files: Attachment[]) { for (const file of files) for (const chunk of file.chunks) this.unbound.delete(chunk.toLowerCase()); }
  /** Removes the uploaded chunks no save took, once the vault locks. Only ids this process handed out, so what came by sync or a restore is never touched, and the store refuses a chunk an entry holds. A hard crash leaves them. */
  async dropUnbound() {
    if (!this.unbound.size) return;
    await this.store.staged(async store => {
      for (const chunk of this.unbound) {
        try { await store.removeChunk(chunk); } catch (error) { if (!(error instanceof VaultError && error.code === "conflict")) continue; }
        this.unbound.delete(chunk);
      }
    });
  }
  /** Signs the bytes with the named key and records the signature in its history; only the signature leaves. */
  async signingSign(name: string, data: Buffer, label: string, caller: string) {
    const { key, ticket } = this.key(), row = await this.signingKey(name);
    const { signature, entry } = signWith(row.entry, data, label, caller, new Date(this.now()).toISOString());
    const sealed = await encryptJson(key, validateEntry(entry, true), `entry:${entry.id}`); this.check(ticket);
    await this.store.save(entry.id, sealed, row.version, []); this.check(ticket);
    return signature;
  }
  /** `quiet` reads without counting as the person's activity (the open entry's code timer). */
  async get(app: AppView, entryId: unknown, quiet = false) {
    const entry = id(entryId);
    // Horizon must use origin-filtered logins even when it already knows an ID.
    if (app.id === "horizon") throw new ServiceError("not_found", 404);
    const row = await this.row(entry, !quiet);
    if (!row) throw new ServiceError("not_found", 404);
    this.allowed(app, row.entry.kind); const view = unshared(app, row); return this.view(app, view, withoutPrivate(view.entry));
  }
  /** One field's value, for the console after the person's proof. A signing key's private half never leaves. */
  async reveal(app: AppView, entryId: unknown, fieldId: unknown) {
    const entry = id(entryId), name = text(fieldId, 200); if (app.id === "horizon") throw new ServiceError("not_found", 404);
    const row = await this.row(entry); if (!row) throw new ServiceError("not_found", 404);
    this.allowed(app, row.entry.kind);
    // "@code" is the current 2FA code, worked out here so the key itself never leaves.
    if (name === "@code") { if (!row.entry.totp) throw new ServiceError("not_found", 404); try { return { value: await totp(row.entry.totp, this.now()) }; } catch { throw new ServiceError("not_found", 404); } }
    if (name === "@note") { if (!row.entry.note) throw new ServiceError("not_found", 404); return { value: row.entry.note }; }
    const field = row.entry.fields.find(field => field.id === name);
    if (!field || row.entry.kind === "signing" && field.id === "privateKey" || field.id === APPS_FIELD) throw new ServiceError("not_found", 404);
    return { value: field.value };
  }
  async putChunks(app: AppView, data: unknown) {
    this.allowed(app, "doc");
    if (!Array.isArray(data) || data.length < 1 || data.length > 64) throw new ServiceError("invalid");
    for (const value of data) {
      if (typeof value !== "string" || value.length > 43692) throw new ServiceError("invalid");
      const bytes = Buffer.from(value, "base64");
      try { if (!bytes.length || bytes.length > 32768 || bytes.toString("base64") !== value) throw new ServiceError("invalid"); } finally { bytes.fill(0); }
    }
    const { key, ticket } = this.key(), ids: string[] = [];
    try {
      // Sealed first, then written under one store lock: a lock and a folder listing per chunk made a 20 MiB file take minutes.
      const sealed: { id: string; value: Awaited<ReturnType<typeof encrypt>> }[] = [];
      for (const value of data) {
        const bytes = Buffer.from(value, "base64"), next = crypto.randomUUID();
        try { sealed.push({ id: next, value: await encrypt(key, bytes, `chunk:${next}`) }); } finally { bytes.fill(0); }
      }
      this.check(ticket);
      await this.store.staged(async store => { for (const chunk of sealed) { await store.putChunk(chunk.id, chunk.value); ids.push(chunk.id); } });
      this.check(ticket); for (const chunk of ids) this.unbound.add(chunk); return { ids };
    } catch (error) { for (const chunk of ids) await this.store.removeChunk(chunk).catch(() => undefined); throw error; }
  }
  async getChunks(app: AppView, entryId: unknown, ids: unknown) {
    if (this.console(app)) throw new ServiceError("forbidden", 403);
    const row = await this.get(app, entryId), requested = batchIds(ids), claims = new Set(row.entry.files.flatMap(file => file.chunks).map(chunk => chunk.toLowerCase()));
    if (requested.some(chunk => !claims.has(chunk))) throw new ServiceError("not_found", 404);
    const { key, ticket } = this.key(), data: string[] = [];
    for (const chunk of requested) {
      const bytes = await decrypt(key, await this.store.getChunk(chunk), `chunk:${chunk}`);
      try { this.check(ticket); data.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")); } finally { bytes.fill(0); }
    }
    this.check(ticket); return { data };
  }
  async removeChunks(app: AppView, ids: unknown) {
    this.allowed(app, "doc"); const requested = batchIds(ids), { ticket } = this.key();
    // Under one lock and one reading of the entries: a reading per chunk took seconds in a large vault.
    await this.store.staged(async store => { for (const chunk of requested) { this.check(ticket); try { await store.removeChunk(chunk); } catch (error) { if (!(error instanceof VaultError && error.code === "not_found")) throw error; } } });
    this.check(ticket); return { ok: true };
  }
  async create(password: string) {
    const ticket = this.memory.ticket(), next = await createEnvelope(password); if (!this.memory.current(ticket)) throw new VaultError("locked");
    await this.store.create(next.state); if (!this.memory.open(next.key, ticket)) throw new VaultError("locked"); return { recovery: next.recovery };
  }
  import(app: AppView, parsed: Parsed): Promise<ImportCount> { return this.importer.text(app, parsed); }
  async environment(app: AppView, project: string) {
    this.allowed(app, "env"); const rows = (await this.rows(false)).filter(row => row.entry.kind === "env" && row.entry.title === project);
    if (rows.length !== 1) throw new ServiceError(rows.length ? "conflict" : "not_found", rows.length ? 409 : 404);
    return Object.fromEntries(rows[0].entry.fields.map(field => [field.id, field.value]));
  }
  /** Adds a .env file's variables to the project's entry, or creates it: new names are added, known ones replaced, the rest kept. */
  async importEnv(app: AppView, project: string, variables: [string, string][], skipped: number): Promise<EnvImportCount> {
    this.allowed(app, "env"); if (!project.trim()) throw new ServiceError("invalid");
    const rows = await this.rows(), matching = rows.filter(row => row.entry.kind === "env" && row.entry.title === project);
    if (matching.length > 1) throw new ServiceError("conflict", 409);
    if (!matching.length && rows.length >= MAX_ENTRIES) throw new ServiceError("limited", 429);
    const entry = matching.length ? structuredClone(matching[0].entry) : { ...newEntry("env"), title: project, fields: [] };
    const before = entry.fields.map(field => field.id.toLowerCase()), imported = new Set(variables.map(([name]) => name.toLowerCase())); let added = 0, replaced = 0;
    for (const [name, value] of variables) {
      const field = entry.fields.find(item => item.id.toLowerCase() === name.toLowerCase());
      if (!field) { entry.fields.push({ id: name, name, value, secret: true }); added++; }
      else if (field.value !== value) { field.value = value; replaced++; }
    }
    if (entry.fields.length > MAX_VARIABLES) throw new ServiceError("limited", 429);
    entry.updatedAt = new Date().toISOString(); await this.save(app, entry, matching[0]?.version ?? 0);
    return { added, replaced, unchanged: variables.length - added - replaced, kept: before.filter(name => !imported.has(name)).length, skipped };
  }
  /** Publishes a fully verified encrypted backup without retaining attachment bytes. */
  async exportToFile(password: string, path: string, options: { dataset?: string; memory?: VaultMemory; authorize?: () => void } = {}): Promise<{ entries: number; chunks: number; bytes: number }> {
    const home = dirname(this.store.folder), memory = options.memory ?? this.memory;
    path = localPath(backupPath(path), home);
    if (within(home, path) || options.dataset && within(options.dataset, path)) throw new ServiceError("local_inside_home");
    const ticket = memory.ticket(), key = memory.get(ticket), parent = dirname(path);
    const check = () => { options.authorize?.(); memory.get(ticket); memory.touch(); };
    const temporary = join(parent, `.vault-export-${randomUUID()}.tmp`);
    let file: FileHandle | undefined, ownedTemp: BigIntStats | undefined, reserved: BigIntStats | undefined, directory: string | undefined;
    let writingTemp = false, renamed = false;
    const guard = () => directoryIdentity(parent, directory, true);
    try {
      check(); directory = await guard();
      try { await lstat(path); throw new ServiceError("backup_exists", 409); }
      catch (error) { if (!missingPath(error)) throw error; }
      await guard(); check();
      const writer = file = await open(temporary, "wx", 0o600);
      writingTemp = true;
      const initial = ownedTemp = await writer.stat({ bigint: true });
      if (!initial.isFile()) throw new ServiceError("backup_verify", 503);
      const rows = await this.store.entries(), claims = rows.flatMap(row => row.chunks), backup = await createEnvelope(password), hash = createHash("sha256"); let bytes = 0;
      if (claims.length > 6400 || new Set(claims.map(id => id.toLowerCase())).size !== claims.length) throw new ServiceError("invalid");
      const counts = { entries: rows.length, chunks: claims.length };
      const line = async (value: unknown, trailer = false) => { check(); const data = Buffer.from(`${JSON.stringify(value)}\n`); await writer.writeFile(data); bytes += data.length; if (!trailer) hash.update(data); };
      await line({ format: "vault-backup", version: 2, envelope: backup.state, counts });
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index], entry = validateEntry(await decryptJson(key, row.sealed, `entry:${row.id}`));
        if (entry.id !== row.id || chunkIds(entry.files.flatMap(file => file.chunks)).map(id => id.toLowerCase()).sort().join() !== [...row.chunks].sort().join()) throw new ServiceError("invalid");
        await line({ entry: await encryptJson(backup.key, entry, `backup-entry:${index}`) });
      }
      for (let index = 0; index < claims.length; index++) {
        const chunkId = claims[index], data = await decrypt(key, await this.store.getChunk(chunkId), `chunk:${chunkId}`);
        try { await line({ id: chunkId, chunk: await encrypt(backup.key, data, `backup-chunk:${index}:${chunkId}`) }); } finally { data.fill(0); }
      }
      const digest = hash.digest("hex");
      await line({ end: await encryptJson(backup.key, { ...counts, digest }, "backup-end") }, true);
      check(); await writer.sync();
      ownedTemp = await writer.stat({ bigint: true });
      await writer.close(); file = undefined;
      writingTemp = false;
      await guard(); check();
      const reader = file = await open(temporary, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const verifiedFile = await reader.stat({ bigint: true });
      if (!(sameFile(initial, verifiedFile) || !initial.ino && sameExportFile(ownedTemp, verifiedFile)) || verifiedFile.size !== BigInt(bytes)) throw new ServiceError("backup_verify", 503);
      const verified = await scanBackup(reader, password, async () => check(), async () => check());
      if (verified.digest !== digest || verified.entries !== counts.entries || verified.chunks !== counts.chunks) throw new ServiceError("backup_verify", 503);
      await reader.close(); file = undefined;
      await guard();
      if (!sameExportFile(verifiedFile, await lstat(temporary, { bigint: true }))) throw new ServiceError("backup_verify", 503);
      check();
      try { await link(temporary, path); }
      catch (error) {
        if (!noHardLinks.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await guard(); check();
        const reservation = file = await open(path, "wx", 0o600);
        reserved = await reservation.stat({ bigint: true });
        await reservation.close(); file = undefined;
        await guard();
        if (!sameExportFile(verifiedFile, await lstat(temporary, { bigint: true })) || reserved.size !== 0n || !sameExportFile(reserved, await lstat(path, { bigint: true }))) throw new ServiceError("backup_verify", 503);
        check(); await rename(temporary, path);
        renamed = true;
        reserved = undefined;
      }
      await guard();
      const published = await lstat(path, { bigint: true });
      if (!published.isFile() || published.size !== verifiedFile.size) throw new ServiceError("backup_verify", 503);
      const stable = sameFile(verifiedFile, published) && published.mtimeNs === verifiedFile.mtimeNs;
      if (!stable) {
        if (!renamed && verifiedFile.ino && published.ino) throw new ServiceError("backup_verify", 503);
        const final = file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        if (!sameExportFile(published, await final.stat({ bigint: true }))) throw new ServiceError("backup_verify", 503);
        const confirmed = await scanBackup(final, password, async () => check(), async () => check());
        await guard();
        if (confirmed.digest !== digest || !sameExportFile(published, await lstat(path, { bigint: true }))) throw new ServiceError("backup_verify", 503);
      }
      if (process.platform !== "win32") {
        const folder = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try { await folder.sync(); } finally { await folder.close(); }
      }
      return { ...counts, bytes };
    } catch (error) {
      if (error instanceof ServiceError && error.code !== "invalid" || error instanceof Error && error.message === "locked") throw error;
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ServiceError("backup_exists", 409);
      throw localError(error, "backup_verify");
    } finally {
      if (writingTemp && file && ownedTemp && !ownedTemp.ino) ownedTemp = await file.stat({ bigint: true }).catch(() => ownedTemp);
      await file?.close().catch(() => undefined);
      for (const [name, stat] of [[temporary, ownedTemp], [path, reserved]] as const) if (stat && directory) {
        try { await guard(); const observed = await lstat(name, { bigint: true }); if (name === path ? observed.size === 0n && sameExportFile(stat, observed) : sameFile(stat, observed) || sameExportFile(stat, observed)) await unlink(name); }
        catch { /* A replaced name is outside this export's ownership. */ }
      }
    }
  }
  /** Validates both passes before publishing the re-encrypted data. */
  async restoreFromFile(app: AppView, path: string, password: string): Promise<ImportCount> {
    backupPath(path); const { key, ticket } = this.key(), file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); let staging: string | undefined;
    try {
      if (!(await file.stat()).isFile()) throw new ServiceError("invalid");
      const existing = await this.rows(), include = restoreFilter(existing), additions = new Map<number, RestoreEntry>(), chunks = new Map<string, string>(); let duplicates = 0;
      const checked = await scanBackup(file, password, async (entry, index) => {
        this.check(ticket); this.allowed(app, entry.kind);
        if (!include(entry)) { duplicates++; return; }
        const claims = entry.files.flatMap(file => file.chunks).map(chunk => { const next = crypto.randomUUID(); chunks.set(chunk.toLowerCase(), next); return next; });
        additions.set(index, { id: entry.id, chunks: claims, sealed: async () => sealedInput(JSON.parse(await readFile(join(staging!, `entry-${index}.json`), "utf8")), 220000) });
      }, async () => { this.check(ticket); });
      if (existing.length + additions.size > MAX_ENTRIES) throw new ServiceError("limited", 429);
      if (!additions.size) return { imported: 0, duplicates, skipped: 0 };
      staging = await mkdtemp(join(this.store.folder, ".restore-"));
      // Only ciphertext reaches staging, and a changed source cannot publish a partial restore.
      await scanBackup(file, password, async (entry, index) => {
        this.check(ticket); if (!additions.has(index)) return;
        for (const file of entry.files) file.chunks = file.chunks.map(chunk => chunks.get(chunk.toLowerCase())!);
        const sealed = await encryptJson(key, entry, `entry:${entry.id}`); this.check(ticket);
        await writeFile(join(staging!, `entry-${index}.json`), JSON.stringify(sealed), { mode: 0o600, flag: "wx" });
      }, async (chunk, bytes) => {
        this.check(ticket); const next = chunks.get(chunk); if (!next) return;
        const sealed = await encrypt(key, bytes, `chunk:${next}`); this.check(ticket);
        await writeFile(join(staging!, `chunk-${next}.json`), JSON.stringify(sealed), { mode: 0o600, flag: "wx" });
      }, checked);
      await this.installRestore(ticket, existing, checked.entries, additions.values(), chunks.values(), async next => sealedInput(JSON.parse(await readFile(join(staging!, `chunk-${next}.json`), "utf8")), 32784));
      return { imported: additions.size, duplicates, skipped: 0 };
    } finally { await file.close(); if (staging) await rm(staging, { recursive: true, force: true }); }
  }
  async export(password: string): Promise<Backup> {
    const { key, ticket } = this.key(), entries = (await this.rows()).map(row => row.entry), chunks: { id: string; data: string }[] = [];
    for (const entry of entries) for (const chunk of entry.files.flatMap(file => file.chunks)) {
      const bytes = await decrypt(key, await this.store.getChunk(chunk), `chunk:${chunk}`);
      try { chunks.push({ id: chunk, data: Buffer.from(bytes).toString("base64") }); } finally { bytes.fill(0); }
    }
    const payload = { entries, chunks }; if (Buffer.byteLength(JSON.stringify(payload)) > 6 * 1024 * 1024) throw new ServiceError("too_large", 413);
    const backup = await createEnvelope(password), sealed = await encryptJson(backup.key, payload, "backup"); this.check(ticket);
    return { format: "vault-backup", version: 1, envelope: backup.state, sealed };
  }
  async restore(app: AppView, value: unknown, password: string): Promise<ImportCount> {
    const { key, ticket } = this.key();
    const backup = object(value, "envelope,format,sealed,version"); if (backup.format !== "vault-backup" || backup.version !== 1) throw new ServiceError("invalid");
    const { stateInput, sealed: sealedInput } = await import("vault-core");
    const opened = await unlock(stateInput(backup.envelope), password); opened.bytes.fill(0);
    const payload = object(await decryptJson(opened.key, sealedInput(backup.sealed, 6 * 1024 * 1024 + 16), "backup"), "chunks,entries");
    if (!Array.isArray(payload.entries) || payload.entries.length > MAX_ENTRIES || !Array.isArray(payload.chunks) || payload.chunks.length > 6400) throw new ServiceError("invalid");
    const entries = payload.entries.map(entry => validateEntry(entry)), claims = chunkIds(entries.flatMap(entry => entry.files.flatMap(file => file.chunks)));
    const chunks = payload.chunks.map(value => { const chunk = object(value, "data,id"), chunkId = id(chunk.id), data = text(chunk.data, 45000); const bytes = Buffer.from(data, "base64"); if (bytes.length > 32768 || bytes.toString("base64") !== data) throw new ServiceError("invalid"); return { id: chunkId, bytes }; });
    if (new Set(chunks.map(chunk => chunk.id.toLowerCase())).size !== chunks.length || claims.map(id => id.toLowerCase()).sort().join() !== chunks.map(chunk => chunk.id.toLowerCase()).sort().join()) throw new ServiceError("invalid");
    try {
      const existing = await this.rows(), include = restoreFilter(existing);
      const additions = entries.filter(entry => { this.allowed(app, entry.kind); return include(entry); }), duplicates = entries.length - additions.length;
      if (existing.length + additions.length > MAX_ENTRIES) throw new ServiceError("limited", 429);
      this.check(ticket);
      if (!additions.length) return { imported: 0, duplicates, skipped: 0 };
      const source = new Map(chunks.map(chunk => [chunk.id.toLowerCase(), chunk.bytes])), installed = new Map<string, Buffer<ArrayBuffer>>();
      const writes = additions.map(entry => {
        const changed = structuredClone(entry);
        for (const file of changed.files) file.chunks = file.chunks.map(chunk => { const next = crypto.randomUUID(); installed.set(next, source.get(chunk.toLowerCase())!); return next; });
        return { id: changed.id, chunks: changed.files.flatMap(file => file.chunks), sealed: () => encryptJson(key, changed, `entry:${changed.id}`) };
      });
      await this.installRestore(ticket, existing, entries.length, writes, installed.keys(), next => encrypt(key, installed.get(next)!, `chunk:${next}`));
      return { imported: additions.length, duplicates, skipped: 0 };
    } finally { for (const chunk of chunks) chunk.bytes.fill(0); }
  }
  private async installRestore(ticket: number, before: EntryRow[], count: number, entries: Iterable<RestoreEntry>, chunks: Iterable<string>, readChunk: (id: string) => Promise<Sealed>) {
    const versions = new Map(before.map(row => [row.entry.id, row.version]));
    try {
      await this.store.staged(async store => {
        const current = await store.entries(); this.check(ticket);
        if (current.length !== versions.size || current.some(row => versions.get(row.id) !== row.version)) throw new ServiceError("conflict", 409);
        const put: string[] = [], saved: { id: string; version: number }[] = [];
        try {
          for (const id of chunks) { const sealed = await readChunk(id); this.check(ticket); await store.putChunk(id, sealed); put.push(id); }
          for (const entry of entries) {
            const sealed = await entry.sealed(); this.check(ticket);
            const { version } = await store.save(entry.id, sealed, 0, entry.chunks); saved.push({ id: entry.id, version });
          }
          if (!before.length && (await store.entries()).length !== count) throw new ServiceError("invalid");
          this.check(ticket);
        } catch (error) {
          // Hold the same store lock until rollback, so no other operation can observe or edit a partial restore.
          let rollback: unknown;
          for (const row of saved.reverse()) await store.remove(row.id, row.version).catch(failure => { rollback ??= failure; });
          for (const id of put) await store.removeChunk(id).catch(failure => { rollback ??= failure; });
          throw rollback ?? error;
        }
      });
    } catch (error) { const cause = (error as { cause?: unknown }).cause; throw cause instanceof ServiceError ? cause : error; }
  }
}
