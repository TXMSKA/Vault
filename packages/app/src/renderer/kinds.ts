import type { EntryView, Family, FieldView, Kind } from "../shared/api.js";
import type { Dictionary } from "./i18n.ts";
import type { IconName } from "./icons.ts";
/** The families of the window, in the order of the add menu and the filter. */
export const FAMILIES: readonly Family[] = ["key", "card", "note", "env", "ssh", "signing"];
export const KIND_GLYPH: Record<Family, IconName> = { key: "key", card: "creditCard", note: "stickyNote", env: "squareTerminal", ssh: "server", signing: "signature" };
/** The tint of each family's tile, as the add menu draws it. */
export const KIND_TINT: Record<Family, string> = { key: "blue", card: "green", note: "amber", env: "orange", ssh: "blue", signing: "violet" };
/** The order of the add menu. A signing key is only made when a program asks for one and the person allows it. */
export const ADD_ORDER: readonly Family[] = FAMILIES.filter(family => family !== "signing");
/** The family of a stored kind, for the rows of an import, which keep the service's kinds. */
const STORED: Record<Kind, Family> = { login: "key", key: "key", apikey: "key", card: "card", note: "note", doc: "note", custom: "note", env: "env", ssh: "ssh", signing: "signing" };
export const familyOf = (kind: Kind): Family => STORED[kind];
/** The fields a Key and a card are known by, in the order they show; the label of each comes from its id. Any other field of the entry follows them. */
export const knownFields = (family: Family, main?: string): readonly string[] => family === "key" ? ["username", ...main ? [main] : ["password", "key"], "website"] : family === "card" ? ["holder", "bank", "number", "expiry", "securityCode", "pin"] : family === "ssh" ? ["privateKey", "publicKey", "fingerprint", "type"] : family === "signing" ? ["privateKey", "publicKey", "fingerprint", "history"] : [];
/** Whether a field is the website of a Key: the field the open-website button belongs to. */
export const isSite = (family: Family, field: { id: string }) => family === "key" && field.id === "website";
/** Whether an open entry has a website to open. */
export const hasSite = (entry: EntryView) => entry.fields.some(field => isSite(entry.kind, field) && field.filled);
/** Whether a field of this id starts out hidden when it is added. */
export const HIDDEN_BY_DEFAULT = new Set(["password", "number", "securityCode", "pin", "key", "privateKey"]);
/** The name a field shows under: the words of its id for the fields a family is known by, the name the person gave it for any other. */
export function fieldTitle(t: Dictionary, entry: { kind: Family; main?: string }, field: { id: string; name: string }): string {
  if (knownFields(entry.kind, entry.main).includes(field.id)) return t.fieldLabel(field.id);
  return field.name.trim() || field.id;
}
/** The fields of an open entry in the order they show: the known ones first, then the rest as they were saved. */
export function ordered(entry: EntryView): FieldView[] {
  const known = knownFields(entry.kind, entry.main);
  return [...known.flatMap(id => entry.fields.filter(field => field.id === id)), ...entry.fields.filter(field => !known.includes(field.id))];
}
/** What a row of a form can stand for, and what an added row is: the names of the chips. */
export type ChipId = "username" | "website" | "totp" | "apps" | "file" | "note" | "other" | "bank" | "pin" | "value";
export const CHIPS: Record<Family, readonly ChipId[]> = {
  key: ["username", "website", "totp", "apps", "file", "note", "other"], card: ["bank", "pin", "file", "note", "other"], note: ["file", "other"], env: ["value", "file"], ssh: ["totp", "note", "other"], signing: ["note"],
};
/** A chip that stays whatever the card holds: there is room for another file, another own field, another value. */
export const ALWAYS: ReadonlySet<ChipId> = new Set(["file", "other", "value"]);
export const MAX_FILES = 50, MAX_FIELDS = 100;
/** The chips under the card: what the family can have and the entry does not show yet, in the order of the family. */
export const chipsFor = (family: Family, shown: ReadonlySet<ChipId>): ChipId[] => CHIPS[family].filter(id => ALWAYS.has(id) || !shown.has(id));
/** What the card holds, one row each: the main secret, a known field, a pair (expiry and security code), the text of a note, a code key, the apps, a note, a file or an own field. */
export type Slot = { row: "main" | "known" | "pair" | "text" | "totp" | "apps" | "note" | "file" | "own"; id?: string };
/**
 * The rows a form starts with. A new entry has the rows of its family; an entry being edited has the fixed rows and every other field that holds a value (or
 * an own field that has a name), the known ones first and then the rest in stored order, then its files. An empty username or website is a chip, not a row.
 */
export function plan(family: Family, entry?: EntryView): Slot[] {
  const fields = entry?.fields ?? [], has = (id: string) => fields.some(field => field.id === id && field.filled);
  const files = (entry?.files ?? []).map((file): Slot => ({ row: "file", id: file.id }));
  if (family === "env") return fields.length || entry ? [...fields.map((field): Slot => ({ row: "own", id: field.id })), ...files] : [{ row: "own" }];
  const known = knownFields(family, entry?.main), main = entry?.main ?? "key";
  const own = fields.filter(field => !known.includes(field.id) && (field.filled || field.name.trim() !== "")).map((field): Slot => ({ row: "own", id: field.id }));
  if (family === "signing") return entry?.note.filled ? [{ row: "note" }] : [];
  if (family === "ssh") return [...entry?.totp ? [{ row: "totp" } as Slot] : [], ...own, ...entry?.note.filled ? [{ row: "note" } as Slot] : []];
  if (family === "card") return [{ row: "known", id: "holder" }, { row: "known", id: "number" }, { row: "pair" }, ...["bank", "pin"].filter(has).map((id): Slot => ({ row: "known", id })), ...own, ...files, ...entry?.note.filled ? [{ row: "note" } as Slot] : []];
  if (family === "note") return [{ row: "text" }, ...files, ...own];
  return [
    ...!entry || has("username") ? [{ row: "known", id: "username" } as Slot] : [], { row: "main", id: main }, ...!entry || has("website") ? [{ row: "known", id: "website" } as Slot] : [],
    ...entry?.totp ? [{ row: "totp" } as Slot] : [], ...entry?.apps.length ? [{ row: "apps" } as Slot] : [], ...own, ...files, ...entry?.note.filled ? [{ row: "note" } as Slot] : [],
  ];
}
