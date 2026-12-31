import { copy } from "./copy.ts";
/** What each command takes after its words. `run`, `signing`, `sign` and `ask` are not here: programs read what they answer. */
type Spec = { min?: number; max?: number; values?: string[]; lists?: string[]; switches?: string[]; choices?: Record<string, string[]>; first?: string[] };
const NONE: Spec = {}, ONE: Spec = { min: 1, max: 1 }, TWO: Spec = { min: 2, max: 2 };
const GENERATOR = { values: ["--length"], switches: ["--no-symbols", "--no-numbers", "--no-uppercase"] };
const ENTRY: Spec = { values: ["--note", "--apps", ...GENERATOR.values], lists: ["--field", "--secret", "--generate"], switches: ["--totp", "--favorite", "--no-favorite", ...GENERATOR.switches] };
const SOURCES = ["auto", "1password", "bitwarden", "chrome", "edge", "firefox", "apple", "keepass", "csv", "dotenv"];
const SPECS: Record<string, Spec> = {
  status: NONE, create: { values: ["--kit"] }, unlock: NONE, recover: { values: ["--kit"] }, lock: NONE, erase: NONE, update: NONE, version: NONE, help: { max: 2, switches: ["--all"] },
  list: { max: 1, values: ["--kind"], choices: { "--kind": ["key", "card", "note", "env", "ssh", "signing"] } }, get: { min: 1, max: 2, switches: ["--reveal"] }, copy: { min: 1, max: 2 },
  add: { ...ENTRY, ...TWO, first: ["key", "card", "note", "env"] }, edit: { ...ENTRY, ...ONE, values: [...ENTRY.values!, "--title"] }, rm: ONE, generate: GENERATOR, "file get": { min: 3, max: 3 },
  approvals: NONE, approve: { switches: ["--all"] }, reject: ONE, apps: NONE, "apps allow": ONE, "apps revoke": ONE, keys: NONE, "keys revoke": TWO,
  phones: NONE, "phones pair": NONE, "phones unlock": { min: 1, max: 2 }, "phones remove": ONE, "phones rename": { min: 2, max: 2 },
  "ssh status": NONE, "ssh keys": NONE, "ssh generate": ONE, "ssh import": { ...TWO, switches: ["--passphrase"] }, "ssh hosts": ONE, "ssh use": TWO, "ssh add": { min: 3, max: 4 }, "ssh drop": TWO,
  import: { ...ONE, values: ["--from", "--prefer", "--project"], choices: { "--from": SOURCES, "--prefer": ["file", "vault"] } }, export: ONE, restore: ONE,
  "sync status": NONE, "sync signin": { values: ["--api", "--site"] }, "sync signout": NONE, "sync setup": { max: 1, switches: ["--quantum"] }, "sync join": { max: 1, switches: ["--quantum", "--recovery"] }, "sync switch": { switches: ["--quantum"] },
  "sync now": NONE, "sync conflicts": NONE, "sync restore": ONE, "sync dismiss": ONE, "sync leave": NONE,
  settings: NONE, "settings set": { min: 2, max: 3 }, "password change": NONE, install: { values: ["--app"] }, uninstall: { switches: ["--remove-data"] }, "dev-install": NONE, serve: NONE,
  "local status": NONE, "local change": ONE, "local default": NONE, "local retry": NONE, "local join": { ...ONE, switches: ["--recovery"] },
};
const OTHERS = ["run", "signing", "sign", "ask"];
const COMMANDS = [...new Set([...Object.keys(SPECS).map(name => name.split(" ")[0]), ...OTHERS])];
// Only a word that reads as the name of a command or an option is said back: anything else could be a secret typed in the wrong place.
const said = (word: string) => { const clean = word.replace(/[\u0000-\u001f\u007f-\u009f]/g, ""); return /^(?:--)?[A-Za-z]/.test(clean) ? clean.slice(0, 40) : ""; };
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const nearest = (word: string, among: string[]) => among.reduce((best, name) => distance(word, name) < distance(word, best) ? name : best);
export function unknownCommand(word: string, among: string[] = COMMANDS, prefix = ""): string {
  const name = said(word);
  if (!name) return copy("That command does not exist. The help is in vault help.", "Ese comando no existe. La ayuda está en vault help.");
  const close = prefix + nearest(name.toLowerCase(), among);
  return copy(`There is no command ${prefix}${name}. The closest is ${close}. The help is in vault help.`, `No existe el comando ${prefix}${name}. El más parecido es ${close}. La ayuda está en vault help.`);
}
/** What is wrong with the words typed, and the right form; nothing when they read well and the refusal came from a value. */
export function diagnose(args: string[], formOf: (name: string) => string | undefined): string | undefined {
  const [first, second] = args;
  if (!first || OTHERS.includes(first)) return undefined;
  if (first.startsWith("-")) return copy(`Unknown option ${said(first.split("=")[0]) || "-"}. The help is in vault help.`, `La opción ${said(first.split("=")[0]) || "-"} no existe. La ayuda está en vault help.`);
  if (!COMMANDS.includes(first)) return unknownCommand(first);
  const subs = Object.keys(SPECS).filter(name => name.startsWith(`${first} `)).map(name => name.slice(first.length + 1));
  const two = second !== undefined && subs.includes(second), name = two ? `${first} ${second}` : first, spec = SPECS[name];
  const form = (text: string) => `${text}\n${copy("Form", "Forma")}: ${formOf(name) ?? `vault ${name}`}`;
  if (!spec || !two && subs.length && second !== undefined && !second.startsWith("-") && !(spec.max! > 0)) {
    if (second === undefined || second.startsWith("-")) return form(copy(`${first} needs one of: ${subs.join(", ")}.`, `${first} necesita una de estas palabras: ${subs.join(", ")}.`));
    return unknownCommand(second, subs, `${first} `);
  }
  let given = 0;
  const rest = args.slice(two ? 2 : 1);
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (!word.startsWith("--")) { if (given === 0 && spec.first && !spec.first.includes(word)) return form(copy(`The first value must be one of: ${spec.first.join(", ")}.`, `El primer valor tiene que ser uno de estos: ${spec.first.join(", ")}.`)); given++; continue; }
    const at = word.indexOf("="), flag = at < 0 ? word : word.slice(0, at), shown = said(flag) || "--";
    if (spec.switches?.includes(flag)) { if (at >= 0) return form(copy(`${shown} takes no value.`, `${shown} no lleva un valor.`)); continue; }
    if (!spec.values?.includes(flag) && !spec.lists?.includes(flag)) return form(copy(`Unknown option ${shown}.`, `La opción ${shown} no existe.`));
    const value = at < 0 ? rest[++i] : word.slice(at + 1);
    if (value === undefined) return form(copy(`${shown} needs a value.`, `A ${shown} le falta su valor.`));
    const allowed = spec.choices?.[flag];
    if (allowed && !allowed.includes(value)) return form(copy(`${shown} does not take that value. It takes: ${allowed.join(", ")}.`, `${shown} no admite ese valor. Admite: ${allowed.join(", ")}.`));
  }
  if (given < (spec.min ?? 0)) return form(copy("A value is missing.", "Falta un valor."));
  if (given > (spec.max ?? 0)) return form(copy("There is one value too many.", "Sobra un valor."));
  return undefined;
}
