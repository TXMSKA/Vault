import { randomUUID } from "node:crypto";
import { familyOf, keyApps, newEntry, secretId, withKeyApps } from "vault-core";
import { VaultClientError } from "../../client/src/index.ts";
import type { Client, Entry, EntryRow } from "../../client/src/types.ts";
import { copy, yes } from "./copy.ts";
import { GENERATOR_FLAGS, generate, generatorOptions } from "./generate.ts";
import { parseFlags } from "./opts.ts";
import { proven } from "./proof.ts";
import { findEntry } from "./refs.ts";
import { visible } from "./run.ts";
import type { CliIO } from "./main.ts";
// What the app's forms keep, by family: a Key (username, password or key, website), a card, a note and an environment. An SSH key is made with `vault ssh`.
const FAMILIES = ["key", "card", "note", "env"] as const;
type Family = typeof FAMILIES[number];
const KNOWN: Record<"key" | "card", string[]> = { key: ["username", "password", "website"], card: ["holder", "bank", "number", "expiry", "securityCode", "pin"] };
const SECRET_IDS = new Set(["password", "number", "securityCode", "pin", "key", "license", "privateKey"]);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FLAGS = { values: ["--note", "--apps", "--title", ...GENERATOR_FLAGS.values], lists: ["--field", "--secret", "--generate"], switches: ["--totp", "--favorite", "--no-favorite", ...GENERATOR_FLAGS.switches] } as const;
const WORDS: Record<string, [string, string]> = {
  username: ["Username", "Usuario"], password: ["Password", "Contraseña"], key: ["Key", "Clave"], website: ["Website", "Sitio web"], holder: ["Cardholder", "Titular"], bank: ["Bank", "Banco"], number: ["Card number", "Número de la tarjeta"],
  expiry: ["Expiry", "Vencimiento"], securityCode: ["Security code", "Código de seguridad"], pin: ["PIN", "PIN"],
};
const label = (id: string) => WORDS[id] ? copy(...WORDS[id]) : id;
/** The family of a stored entry as the app names it, in the words of the person's language. */
const FAMILY_WORDS: Record<string, [string, string]> = { key: ["key", "clave"], card: ["card", "tarjeta"], note: ["note", "nota"], env: ["environment", "entorno"], ssh: ["SSH key", "clave SSH"], signing: ["signing key", "clave de firma"] };
export const familyWord = (entry: Entry) => copy(...FAMILY_WORDS[familyOf(entry.kind)]);
const text = (value: string, max = 2000) => { if (value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new VaultClientError("invalid"); return value; };
/** Sets one field of an entry by the name the person used: a known id of the family, an environment variable, or an own field (named, with an id of its own). */
function setField(entry: Entry, family: Family, name: string, value: string, hidden: boolean) {
  let id = name;
  if (family === "key" && (name === "password" || name === "key")) id = secretId(entry.kind);
  else if (family === "env") { if (!ENV_NAME.test(name)) throw new VaultClientError("invalid"); }
  else if (family !== "key" && family !== "card" || !KNOWN[family].includes(name)) {
    const own = entry.fields.find(field => field.name === name && !KNOWN.key.includes(field.id) && !KNOWN.card.includes(field.id) && field.id !== "key" && field.id !== "apps" && field.id !== "$apps");
    if (own) { own.value = value; own.secret = own.secret || hidden; return; }
    id = randomUUID(); entry.fields.push({ id, name: text(name, 100), value, secret: hidden }); return;
  }
  const current = entry.fields.find(field => field.id === id);
  if (current) { current.value = value; return; }
  entry.fields.push({ id, name: "", value, secret: family === "env" || SECRET_IDS.has(id) });
}
/** The values the flags and the hidden prompts give, applied in the order the person wrote them: plain fields, hidden ones, generated ones. */
async function apply(entry: Entry, family: Family, parsed: ReturnType<typeof parseFlags>, io: CliIO) {
  for (const pair of parsed.list["--field"] ?? []) {
    const at = pair.indexOf("="); if (at < 1) throw new VaultClientError("invalid");
    // A secret is never typed on the command line: it would stay in the shell history and in the process list.
    const name = pair.slice(0, at); if (family === "env" || SECRET_IDS.has(name) || family === "key" && name === "password") throw new VaultClientError("secret_on_line");
    setField(entry, family, name, text(pair.slice(at + 1)), false);
  }
  for (const name of parsed.list["--secret"] ?? []) {
    if (!io.isTTY()) throw new VaultClientError("terminal_required");
    const value = await io.ask(copy(`${label(name)}: `, `${label(name)}: `)); setField(entry, family, name, text(value, 32000), true);
  }
  for (const name of parsed.list["--generate"] ?? []) {
    if (family === "env" || family === "note") throw new VaultClientError("invalid");
    setField(entry, family, name, generate(generatorOptions(parsed)), true);
  }
  if (parsed.value["--note"] !== undefined) entry.note = text(parsed.value["--note"], 100000);
  if (parsed.on.has("--totp")) { if (!io.isTTY()) throw new VaultClientError("terminal_required"); entry.totp = text(await io.ask(copy("One-time code key: ", "Clave del código de un solo uso: ")), 1000).trim(); }
  if (parsed.on.has("--favorite") && parsed.on.has("--no-favorite")) throw new VaultClientError("invalid");
  if (parsed.on.has("--favorite")) entry.favorite = true; if (parsed.on.has("--no-favorite")) entry.favorite = false;
}
const settled = (entry: Entry, family: Family, apps: string | undefined): Entry => family !== "key" ? entry : withKeyApps(entry, apps === undefined ? keyApps(entry) : apps.split(",").map(app => app.trim()).filter(Boolean));
const FAMILY_FLAGS: Record<Family, string[]> = { key: ["--field", "--secret", "--generate", "--note", "--apps", "--totp", "--favorite", ...GENERATOR_FLAGS.values, ...GENERATOR_FLAGS.switches], card: ["--field", "--secret", "--generate", "--note", "--favorite", ...GENERATOR_FLAGS.values, ...GENERATOR_FLAGS.switches], note: ["--field", "--secret", "--note", "--favorite"], env: ["--secret", "--field", "--favorite"] };
/** `vault add <key|card|note|env> <title> [flags]`: a new entry, with its secret values asked here, hidden, and the person's proof asked before it is saved. */
export async function addEntry(api: Client, io: CliIO, args: string[]): Promise<number> {
  const parsed = parseFlags(args, FLAGS), [kind, title] = parsed.positional;
  if (!FAMILIES.includes(kind as Family) || parsed.positional.length !== 2 || parsed.value["--title"] !== undefined) throw new VaultClientError("invalid");
  const family = kind as Family;
  for (const flag of [...Object.keys(parsed.value), ...Object.keys(parsed.list), ...parsed.on]) if (!FAMILY_FLAGS[family].includes(flag)) throw new VaultClientError("invalid");
  if (!title.trim() || title.length > 200) throw new VaultClientError("invalid");
  const entry = newEntry(family === "key" ? "key" : family); entry.title = title.trim(); entry.fields = family === "key" ? [{ id: "key", name: "", value: "", secret: true }] : [];
  await apply(entry, family, parsed, io);
  if (family === "env" && !entry.fields.length) throw new VaultClientError("invalid");
  const done = settled(entry, family, parsed.value["--apps"]);
  await proven(io, proof => api.entries.save(done, 0, proof));
  io.write(copy(`Entry added (${familyWord(done)}): "${visible(done.title)}". Id: ${done.id}`, `Entrada agregada (${familyWord(done)}): "${visible(done.title)}". Id: ${done.id}`));
  return 0;
}
/** `vault edit <entry> [flags]`: changes what the flags name and keeps the rest, secret values included. */
export async function editEntry(api: Client, io: CliIO, args: string[]): Promise<number> {
  const parsed = parseFlags(args, FLAGS); if (parsed.positional.length !== 1) throw new VaultClientError("invalid");
  const row = await findEntry(api, parsed.positional[0]), family = familyOf(row.entry.kind);
  if (family === "signing") throw new VaultClientError("signing_entry");
  if (family === "ssh") { if (Object.keys(parsed.list).length || parsed.on.has("--totp") || parsed.value["--apps"] !== undefined) throw new VaultClientError("invalid"); }
  const entry = structuredClone(row.entry);
  if (parsed.value["--title"] !== undefined) { if (!parsed.value["--title"].trim() || parsed.value["--title"].length > 200) throw new VaultClientError("invalid"); entry.title = parsed.value["--title"].trim(); }
  if (parsed.value["--apps"] !== undefined && family !== "key") throw new VaultClientError("invalid");
  if (!Object.keys(parsed.value).length && !Object.keys(parsed.list).length && !parsed.on.size) throw new VaultClientError("invalid");
  await apply(entry, family === "ssh" ? "note" : family, parsed, io);
  const done = settled(entry, family === "ssh" ? "note" : family, parsed.value["--apps"]);
  await proven(io, proof => api.entries.save(done, row.version, proof));
  io.write(copy(`Entry updated (${familyWord(done)}): "${visible(done.title)}".`, `Entrada actualizada (${familyWord(done)}): "${visible(done.title)}".`));
  return 0;
}
/** `vault rm <entry>`: after a typed yes and the person's proof. An entry removed here cannot be put back from the console. */
export async function removeEntry(api: Client, io: CliIO, args: string[]): Promise<number> {
  if (args.length !== 1 || args[0].startsWith("--")) throw new VaultClientError("invalid");
  if (!io.isTTY()) throw new VaultClientError("terminal_required");
  const row = await findEntry(api, args[0]);
  if (!yes(await io.ask(copy(`Delete "${visible(row.entry.title)}" for good? It cannot be put back from here. (y/n): `, `¿Borrar "${visible(row.entry.title)}" para siempre? Esta acción no se puede deshacer. (s/n): `)))) throw new VaultClientError("cancelled");
  await proven(io, proof => api.entries.remove(row.entry.id, row.version, proof));
  io.write(copy(`"${visible(row.entry.title)}" was deleted.`, `Se borró "${visible(row.entry.title)}".`));
  return 0;
}
const detail = (row: EntryRow) => row.entry.fields.find(field => field.id === "username" && !field.secret)?.value || row.entry.fields.find(field => field.id === "website" && !field.secret)?.value || "";
/** `vault list [search] [--kind key|card|note|env|ssh]`: the id, the kind, the title and the username or website of each entry; no secret value is ever listed. */
export async function listEntries(api: Client, io: CliIO, args: string[]): Promise<number> {
  const parsed = parseFlags(args, { values: ["--kind"] }); if (parsed.positional.length > 1) throw new VaultClientError("invalid");
  const kind = parsed.value["--kind"]; if (kind !== undefined && !["key", "card", "note", "env", "ssh", "signing"].includes(kind)) throw new VaultClientError("invalid");
  const query = parsed.positional[0]?.toLowerCase();
  const rows = (await api.entries.list()).filter(row => (kind === undefined || familyOf(row.entry.kind) === kind) && (query === undefined || row.entry.title.toLowerCase().includes(query) || detail(row).toLowerCase().includes(query)));
  if (!rows.length) io.write(copy("No entries match.", "No hay entradas que coincidan."));
  for (const row of rows) io.write(`${row.entry.id} | ${familyWord(row.entry)} | ${row.entry.favorite ? "* " : ""}${visible(row.entry.title)}${detail(row) ? ` | ${visible(detail(row))}` : ""}`);
  return 0;
}
