import { randomUUID } from "node:crypto";
import { APPS_FIELD, familyOf, keyApps, secretId, withKeyApps } from "vault-core";
import type { Attachment, Entry, Field, Kind } from "vault-client";
import type { EntryInput, EntrySummary, EntryView, Family } from "../shared/api.js";
import { isShortValue } from "./short-notice.ts";
const SEARCH_CAP = 600;
/** How an app that may read a Key is named in the window; an app this window does not know is named by its id. */
const APP_NAMES: Record<string, string> = { lyra: "Lyra", hivem1nd: "ONEM1ND" };
export const appName = (app: string) => Object.hasOwn(APP_NAMES, app) ? APP_NAMES[app] : app;
/** The field that holds the apps of a stored kind. The window never sees it: it gets `apps` instead. */
const appsField = (kind: Kind) => kind === "login" ? APPS_FIELD : kind === "apikey" ? "apps" : undefined;
/** The value of a field that is not secret; a secret field, or none, is nothing. */
const plain = (entry: Entry, id: string) => { const field = entry.fields.find(item => item.id === id); return field && !field.secret ? field.value : ""; };
const host = (site: string) => { try { const url = new URL(site); return /^https?:$/.test(url.protocol) ? url.hostname : site.trim(); } catch { return site.trim(); } };
/** The second line of a row, from what is not secret: a Key's username, website host or apps, a card's bank or holder, a note's file type or file count, an environment's value count. */
export function detailOf(entry: Entry): string {
  const family = familyOf(entry.kind);
  if (family === "key") return plain(entry, "username").trim() || host(plain(entry, "website")) || keyApps(entry).map(appName).join(", ");
  if (family === "card") return plain(entry, "bank").trim() || plain(entry, "holder").trim();
  if (family === "env") return entry.fields.length ? String(entry.fields.length) : "";
  if (entry.files.length > 1) return String(entry.files.length);
  const name = entry.files[0]?.name ?? "", dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase().slice(0, 8) : "";
}
/**
 * A stored entry as the window gets it, and its row of the list. Fields keep their stored ids, so a reveal or a copy asks for them by id; the field that
 * holds the apps is left out and the apps come as a list. A secret field says whether it holds a value and never carries it; the note and the code key are always hidden.
 */
export function present(entry: Entry, version: number): { view: EntryView; summary: EntrySummary } {
  const family = familyOf(entry.kind), own = entry.fields.filter(field => field.id !== appsField(entry.kind));
  const text = [entry.title, ...own.filter(field => !field.secret).map(field => field.value)].join("\n").toLowerCase().slice(0, SEARCH_CAP);
  const head = { id: entry.id, kind: family, title: entry.title, favorite: entry.favorite, version, updatedAt: entry.updatedAt, icon: entry.icon ?? null };
  return {
    view: {
      ...head, fields: own.map(field => ({ id: field.id, name: field.name, secret: field.secret, filled: field.value.length > 0, short: family === "env" && isShortValue(field.value), value: field.secret ? null : field.value })),
      main: secretId(entry.kind), apps: keyApps(entry), note: { filled: entry.note.length > 0 }, totp: entry.totp.length > 0, files: entry.files.map(file => ({ id: file.id, name: file.name, type: file.type, size: file.size })),
      passkeys: (entry.passkeys ?? []).map(passkey => ({ id: passkey.credentialId, site: passkey.rpId, user: passkey.userName || passkey.displayName, created: passkey.created })),
    },
    summary: { ...head, detail: detailOf(entry), count: family === "env" ? own.length : family === "note" ? entry.files.length : 0, search: text, passkey: (entry.passkeys?.length ?? 0) > 0 },
  };
}
/** A field the window sent under an id the apps may not use: it is an ordinary field of the person's, so it moves to an id of its own and keeps its name. */
const apart = (field: Field): Field => ({ ...field, id: randomUUID(), name: field.name || field.id });
/**
 * What is saved: the window's entry laid over the one the service holds. Every field the window sends is kept and one it left out is removed; a field sent
 * without a value keeps the old value under its id, also when the main secret of a Key moves between `password` and `key`. The note and the one-time code key
 * the window left out keep their values, the recovery codes always stay, and files come from the main process. A Key is settled into the kind it needs
 * (a login with a username or website, an API key with apps, else the kind it had); a note is a document once it has files.
 */
export function stored(input: EntryInput, old: Entry | undefined, updatedAt: string, files: Attachment[] = old?.files ?? []): Entry {
  const before = new Map((old?.fields ?? []).map(field => [field.id, field]));
  const start: Kind = input.kind === "key" ? old && familyOf(old.kind) === "key" ? old.kind : "key" : input.kind === "note" ? old && familyOf(old.kind) === "note" ? old.kind : "note" : input.kind;
  let fields: Field[] = input.fields.map(field => ({ id: field.id, name: field.name, secret: field.secret, value: field.value ?? before.get(field.id)?.value ?? "" }));
  // Only `apps` of the input says who a Key is shared with: a field that looks like the apps of a Key is not it.
  if (input.kind === "key") fields = fields.map(field => field.id === APPS_FIELD || field.id === "apps" && start !== "login" ? apart(field) : field);
  const icon = input.icon ?? old?.icon;
  // A login keeps the passkeys the window kept; left out, the service keeps them all. Their keys stay in the service.
  const passkeys = input.passkeys === undefined ? undefined : (old?.passkeys ?? []).filter(passkey => input.passkeys!.includes(passkey.credentialId));
  const entry: Entry = {
    id: input.id, kind: start === "note" && files.length ? "doc" : start, title: input.title, favorite: input.favorite, fields, note: input.note ?? old?.note ?? "", totp: input.totp ?? old?.totp ?? "",
    recovery: old ? old.recovery.map(item => ({ ...item })) : [], files: files.map(file => ({ ...file, chunks: [...file.chunks] })), updatedAt, ...icon === undefined ? {} : { icon },
    ...passkeys === undefined ? {} : { passkeys },
  };
  return input.kind === "key" ? withKeyApps(entry, input.apps ?? (old ? keyApps(old) : [])) : entry;
}
