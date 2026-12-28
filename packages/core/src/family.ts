import type { Entry, Field, Kind } from "./model.js";
/** What the window shows: one family of the stored kinds. */
export type Family = "key" | "card" | "note" | "env" | "ssh" | "signing";
/** The field that holds the apps of a login; an API key keeps its own `apps`. */
export const APPS_FIELD = "$apps";
// The same pattern as `appIdPattern` in vault-client, which this package cannot import.
const APP_ID = /^[a-z][a-z0-9-]{1,39}$/;
const FAMILIES: Record<Kind, Family> = { login: "key", key: "key", apikey: "key", card: "card", note: "note", doc: "note", custom: "note", env: "env", ssh: "ssh", signing: "signing" };
export const familyOf = (kind: Kind): Family => FAMILIES[kind];
/** The id of the field that holds the main secret: a login's password, the value of a key or an API key. */
export const secretId = (kind: Kind): "password" | "key" | "privateKey" => kind === "login" ? "password" : kind === "ssh" || kind === "signing" ? "privateKey" : "key";
const find = (entry: Entry, id: string) => entry.fields.find(field => field.id === id);
const list = (value: string) => value.split(",").map(app => app.trim()).filter(Boolean);
const sound = (apps: string[]) => apps.every(app => APP_ID.test(app)) && new Set(apps).size === apps.length;
/** The apps an entry is shared with: a login's `$apps`, an API key's `apps`, nothing for anything else. A malformed or secret field shares with nobody. */
export function keyApps(entry: Entry): string[] {
  const field = entry.kind === "login" ? find(entry, APPS_FIELD) : entry.kind === "apikey" ? find(entry, "apps") : undefined;
  if (!field || field.secret) return [];
  const apps = list(field.value); return sound(apps) ? apps : [];
}
export const keyValue = (entry: Entry): string => find(entry, secretId(entry.kind))?.value ?? "";
const blank = (value: string | undefined) => (value ?? "").trim() === "";
/** Takes `id` for the main secret or the apps: another field with that id, in any letter case, gets a new id, named by its old one when it has no name; an empty unnamed one is dropped. */
function claim(fields: Field[], id: string, except?: Field) {
  const other = fields.find(field => field !== except && field.id.toLowerCase() === id.toLowerCase()); if (!other) return;
  if (blank(other.value) && !other.name) fields.splice(fields.indexOf(other), 1);
  else { if (!other.name) other.name = other.id; other.id = crypto.randomUUID(); }
}
/** The stored form of a Key-family entry: a login when it has a username or website, else an API key when it has apps, else the kind it has. Pure. */
export function settleKey(entry: Entry): Entry {
  const next = structuredClone(entry); if (familyOf(next.kind) !== "key") return next;
  // Where the apps sit now: a login's `$apps`, an API key's `apps` (a key may have either). A secret field is never the apps.
  const { fields } = next, held = (next.kind === "login" ? [APPS_FIELD] : [APPS_FIELD, "apps"]).flatMap(id => fields.filter(field => field.id === id && !field.secret));
  const apps = [...new Set(list(held.find(field => !blank(field.value))?.value ?? ""))];
  const kind: Kind = !blank(find(next, "username")?.value) || !blank(find(next, "website")?.value) ? "login" : apps.length ? "apikey" : next.kind;
  const from = secretId(next.kind), to = secretId(kind), secret = find(next, from);
  if (secret && from !== to) { claim(fields, to, secret); secret.id = to; secret.secret = true; }
  next.kind = kind;
  if (kind === "apikey" && !find(next, "key")) fields.push({ id: "key", name: "", value: "", secret: true });
  if (kind !== "login") for (const field of fields.filter(field => (field.id === "username" || field.id === "website") && blank(field.value))) fields.splice(fields.indexOf(field), 1);
  // A login keeps its apps in `$apps` while it names one, an API key in `apps`; a key has neither.
  const home = kind === "login" ? APPS_FIELD : "apps", wanted = kind === "apikey" || kind === "login" && apps.length > 0, kept = wanted ? held.find(field => field.id === home) : undefined;
  for (const field of held) if (field !== kept) fields.splice(fields.indexOf(field), 1);
  if (wanted) {
    const field = kept ?? (claim(fields, home), fields[fields.push({ id: home, name: "", value: "", secret: false }) - 1]);
    field.value = apps.join(",");
  }
  return next;
}
/** Sets the apps, then settles. Entries outside the Key family are returned as they are. Pure. */
export function withKeyApps(entry: Entry, apps: string[]): Entry {
  const next = structuredClone(entry); if (familyOf(next.kind) !== "key") return next;
  const id = next.kind === "login" ? APPS_FIELD : "apps", value = [...new Set(apps)].join(",");
  next.fields = next.fields.filter(field => field.secret || field.id !== APPS_FIELD || id === APPS_FIELD);
  const field = next.fields.find(item => item.id === id && !item.secret);
  if (field) field.value = value; else { claim(next.fields, id); next.fields.push({ id, name: "", value, secret: false }); }
  return settleKey(next);
}
