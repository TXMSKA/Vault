import { ServiceError } from "./errors.ts";
import { accept, draft, host, parsed, put, secretName, set, sites, truthy } from "./import-model.ts";
import type { Parsed } from "./import-model.ts";
import type { ImportFormat, ImportMapping } from "../../client/src/types.ts";
/** The separator a CSV uses, read from its header line: a comma unless semicolons or tabs outside quotes outnumber the commas. */
export function delimiterOf(input: string): string {
  const head = input.replace(/^﻿/, "").split(/\r?\n/, 1)[0], count: Record<string, number> = { ",": 0, ";": 0, "\t": 0 }; let quoted = false;
  for (const char of head) { if (char === '"') quoted = !quoted; else if (!quoted && char in count) count[char]++; }
  return count[";"] > count[","] && count[";"] >= count["\t"] ? ";" : count["\t"] > count[","] ? "\t" : ",";
}
// Quoting is strict so a malformed export cannot shift a password into another field. KeePass 2 writes a quote inside a value as \" and a backslash as two; `escaped` reads that.
export function csv(input: string, escaped = false, separator = delimiterOf(input)): string[][] {
  input = input.replace(/^﻿/, "");
  const rows: string[][] = []; let row: string[] = [], field = "", state: "start" | "plain" | "quoted" | "end" = "start";
  const cell = () => { row.push(field); field = ""; state = "start"; if (row.length > 100) throw new ServiceError("invalid"); };
  const line = () => { cell(); if (row.some(value => value !== "")) rows.push(row); row = []; if (rows.length > 10001) throw new ServiceError("too_large", 413); };
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (state === "quoted") { if (escaped && char === "\\" && (input[i + 1] === '"' || input[i + 1] === "\\")) { field += input[i + 1]; i++; } else if (char === '"') { if (input[i + 1] === '"') { field += '"'; i++; } else state = "end"; } else field += char; }
    else if (char === separator) cell();
    else if (char === "\r" || char === "\n") { if (char === "\r" && input[i + 1] === "\n") i++; line(); }
    else if (state === "end") throw new ServiceError("invalid");
    else if (char === '"') { if (state !== "start") throw new ServiceError("invalid"); state = "quoted"; }
    else { field += char; state = "plain"; }
    if (field.length > 32000) throw new ServiceError("too_large", 413);
  }
  if (state === "quoted") throw new ServiceError("invalid");
  if (field || row.length || state === "end") line();
  return rows;
}
export const normalize = (name: string) => name.trim().toLowerCase().replace(/[ _-]/g, "");
const NAMES = {
  title: ["name", "title", "account", "item"], website: ["url", "website", "web site", "login_uri", "site", "address", "login url"], username: ["username", "user name", "login name", "login_username", "user", "login", "email"],
  password: ["password", "login_password", "pass"], notes: ["note", "notes", "comments", "comment", "extra"], totp: ["totp", "otpauth", "otp", "login_totp", "one-time password", "one time password", "2fa"],
};
/** The columns a header calls by a name this importer knows; -1 for a part with no column. */
export function guess(header: string[]): ImportMapping {
  const names = header.map(normalize), taken = new Set<number>();
  const pick = (list: string[]) => { const at = names.findIndex((name, index) => !taken.has(index) && list.map(normalize).includes(name)); if (at >= 0) taken.add(at); return at; };
  const mapping: ImportMapping = { password: pick(NAMES.password), username: -1, website: pick(NAMES.website), title: -1, notes: -1, totp: -1 };
  mapping.username = pick(NAMES.username.filter(name => name !== "email")); if (mapping.username < 0) mapping.username = pick(["email"]);
  mapping.title = pick(NAMES.title); mapping.notes = pick(NAMES.notes); mapping.totp = pick(NAMES.totp);
  return mapping;
}
/** Which product a CSV header belongs to, by the columns only that product writes; null when it is none of them. */
export function detect(header: string[]): ImportFormat | null {
  const names = new Set(header.map(normalize)), has = (...list: string[]) => list.every(name => names.has(name));
  if (has("loginuri", "loginusername", "loginpassword")) return "bitwarden";
  if (has("url", "username", "password") && (names.has("httprealm") || names.has("formactionorigin"))) return "firefox";
  if (has("account", "loginname", "password", "website")) return "keepass";
  if (has("group", "title", "username", "password", "url")) return "keepass";
  if (names.has("otpauth") && has("title", "username", "password") && (names.has("favorite") || names.has("favoritestatus") || names.has("archived") || names.has("archivedstatus") || names.has("tags") || names.has("type"))) return "1password";
  if (names.has("otpauth") && has("title", "url", "username", "password")) return "apple";
  if (has("name", "url", "username", "password")) return "chrome";
  if (has("title", "username", "password") && (names.has("website") || names.has("url"))) return "1password";
  return null;
}
const columns = (names: string[], list: string[]) => names.findIndex(name => list.map(normalize).includes(name));
function fieldsText(entry: ReturnType<typeof draft>, text: string) {
  text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).forEach((line, index) => {
    const at = line.indexOf(": "); const name = at > 0 ? line.slice(0, at) : `Field ${index + 1}`;
    put(entry, name, name, at > 0 ? line.slice(at + 2) : line);
  });
}
export type CsvResult = { parsed: Parsed } | { need: { columns: string[]; mapping: ImportMapping } };
/** Reads the rows of a CSV as the source says (or as the person mapped the columns of a generic one). A file whose columns are not the source's is refused as the wrong format; ragged rows as invalid. */
export function csvLogins(source: ImportFormat, input: string, given?: ImportMapping | null): CsvResult {
  const first = csv(input.split(/\r?\n/, 1)[0])[0] ?? [];
  const rows = csv(input, source === "keepass" && first.map(normalize).includes("loginname")); if (!rows.length) throw new ServiceError("invalid");
  const header = rows.shift()!, names = header.map(normalize);
  if (new Set(names).size !== names.length || names.some(name => !name)) throw new ServiceError("invalid");
  let map: ImportMapping;
  if (source === "csv") {
    map = given ?? guess(header);
    if (!given && (map.password < 0 || map.website < 0 && map.username < 0)) return { need: { columns: header, mapping: map } };
    const used = Object.values(map).filter(index => index >= 0);
    if (Object.values(map).some(index => !Number.isInteger(index) || index < -1 || index >= header.length) || new Set(used).size !== used.length || map.password < 0 || map.website < 0 && map.username < 0) throw new ServiceError("invalid");
  } else {
    if (source === "bitwarden" && !names.includes("type")) throw new ServiceError("wrong_format");
    map = guess(header);
    if (map.password < 0 || map.website < 0 || map.username < 0) throw new ServiceError("wrong_format");
  }
  const extra = { folder: columns(names, ["folder", "group"]), tags: columns(names, ["tags"]), favorite: columns(names, ["favorite", "favorite status", "favourite"]), type: columns(names, ["type"]), fields: columns(names, ["fields"]) };
  if (source !== "bitwarden") extra.fields = -1;
  if (source !== "bitwarden" && source !== "1password") extra.type = -1;
  const used = new Set([...Object.values(map), ...Object.values(extra)].filter(index => index >= 0));
  /** A column the source has and Vault has no slot for stays on the entry as a field of its own; one that looks secret is hidden. */
  const rest = (entry: ReturnType<typeof draft>, row: string[]) => header.forEach((name, index) => { if (!used.has(index)) put(entry, normalize(name).replace(/[^a-z0-9]+/g, "-") || `column-${index + 1}`, name.trim() || `Column ${index + 1}`, row[index], secretName(name)); });
  const out = parsed();
  for (const row of rows) {
    if (row.length !== header.length) throw new ServiceError("invalid");
    const at = (index: number) => index < 0 ? "" : row[index], title = at(map.title);
    if (extra.type >= 0 && (source === "bitwarden" || source === "1password")) {
      const kind = at(extra.type).toLowerCase();
      if (source === "bitwarden" && kind === "note") {
        const note = draft("note", title); note.note = at(map.notes); note.favorite = truthy(at(extra.favorite)); if (at(extra.folder)) put(note, "folder", "Folder", at(extra.folder)); fieldsText(note, at(extra.fields)); rest(note, row); accept(out, note, [], title); continue;
      }
      if (!["login", "password", "1", ""].includes(kind)) { out.unmapped.push({ name: title || host(at(map.website)) || "Untitled", reason: "kind" }); continue; }
    }
    const entry = draft("login", title); entry.note = at(map.notes); entry.totp = at(map.totp); entry.favorite = truthy(at(extra.favorite));
    sites(entry, at(map.website).split(/\r?\n/)); set(entry, "username", at(map.username)); set(entry, "password", at(map.password));
    if (at(extra.folder)) put(entry, "folder", "Folder", at(extra.folder));
    if (at(extra.tags)) put(entry, "tags", "Tags", at(extra.tags));
    fieldsText(entry, at(extra.fields)); rest(entry, row);
    accept(out, entry, [], title || host(at(map.website)));
  }
  return { parsed: out };
}
