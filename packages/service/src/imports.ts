import { MAX_ENTRIES } from "vault-core";
import type { Entry } from "vault-core";
import type { ImportFormat, ImportMapping, ImportSource } from "../../client/src/types.ts";
import { FILE_CAP } from "../../client/src/files.ts";
import { ServiceError } from "./errors.ts";
import { bitwardenJson } from "./bitwarden.ts";
import { csv, csvLogins, detect } from "./csv-import.ts";
import type { Parsed } from "./import-model.ts";
import { keepassXml } from "./keepass.ts";
import { DATA_CAP, onePassword } from "./onepassword.ts";
import type { Zip } from "./zip.ts";
export { csv };
export const formats: ImportFormat[] = ["1password", "bitwarden", "chrome", "edge", "firefox", "apple", "keepass", "csv"];
/** What reading a file gave: the entries, or (for a generic CSV whose columns were not recognised) the columns the person has to map. */
export type Outcome = { source: ImportFormat; detected: boolean } & ({ parsed: Parsed } | { need: { columns: string[]; mapping: ImportMapping } });
const wrong = () => new ServiceError("wrong_format");
/** A text file: Bitwarden JSON, KeePass XML or a CSV. With `auto` the file says what it is; with a source named, a file of another kind is refused as the wrong format. */
export function parseText(source: ImportSource, input: string, mapping?: ImportMapping | null): Outcome {
  if (!(source === "auto" || formats.includes(source)) || typeof input !== "string" || Buffer.byteLength(input) > FILE_CAP || input.includes("\0")) throw new ServiceError("invalid");
  const head = input.replace(/^﻿/, "").trimStart(); if (!head) throw new ServiceError("invalid");
  const detected = source === "auto", shape = head.startsWith("{") ? "json" : head.startsWith("<") ? "xml" : "csv";
  if (shape === "json") {
    if (source !== "auto" && source !== "bitwarden") throw wrong();
    let data; try { data = JSON.parse(input); } catch { throw new ServiceError("invalid"); }
    return { source: "bitwarden", detected, parsed: bitwardenJson(data) };
  }
  if (shape === "xml") {
    if (source !== "auto" && source !== "keepass") throw wrong();
    return { source: "keepass", detected, parsed: keepassXml(input) };
  }
  let chosen: ImportFormat;
  if (source === "auto") {
    const first = csv(head.split(/\r?\n/, 1)[0])[0] ?? [];
    chosen = detect(first) ?? "csv";
  } else chosen = source;
  const result = csvLogins(chosen, input, mapping);
  return "need" in result ? { source: chosen, detected, need: result.need } : { source: chosen, detected, parsed: result.parsed };
}
/** An unpacked archive: a 1Password .1pux, or a Bitwarden .zip holding its JSON and attachments. */
export async function parseZip(source: ImportSource, zip: Zip): Promise<Outcome> {
  if (!(source === "auto" || source === "1password" || source === "bitwarden")) throw wrong();
  const detected = source === "auto";
  if (zip.entries.some(entry => entry.name === "export.data")) {
    if (source === "bitwarden") throw wrong();
    return { source: "1password", detected, parsed: await onePassword(zip) };
  }
  if (source === "1password") throw wrong();
  const json = zip.entries.filter(entry => !entry.name.includes("/") && entry.name.toLowerCase().endsWith(".json")), file = json.find(entry => entry.name.toLowerCase() === "data.json") ?? (json.length === 1 ? json[0] : undefined);
  if (!file) throw wrong();
  let data; try { data = JSON.parse((await zip.read(file, DATA_CAP)).toString("utf8")); } catch (error) { if (error instanceof ServiceError) throw error; throw new ServiceError("invalid"); }
  return { source: "bitwarden", detected, parsed: bitwardenJson(data, zip) };
}
/** The text formats only, for the older route that carries the file as text. Notes and the other kinds now come across with the logins; `skipped` counts what could not. */
export function parseImport(format: ImportFormat, input: string): { entries: Entry[]; skipped: number } {
  const outcome = parseText(format, input);
  if ("need" in outcome) throw new ServiceError("invalid");
  return { entries: outcome.parsed.entries, skipped: outcome.parsed.unmapped.length };
}
export function duplicateKey(entry: Entry): string {
  const website = entry.fields.find(field => field.id === "website")?.value ?? "";
  const username = entry.fields.find(field => field.id === "username")?.value ?? "";
  return entry.kind === "login" ? JSON.stringify([website, username]) : entry.kind === "env" ? JSON.stringify(["env", entry.title]) : entry.id.toLowerCase();
}
export { MAX_ENTRIES };
