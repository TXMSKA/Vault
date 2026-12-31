import { copy, windows } from "./copy.ts";
import { localHelp } from "./local.ts";
type Line = [command: string, en: string, es: string];
/** Every command with one line of what it does, in both languages, grouped as the app groups its screens. */
const GROUPS: [heading: [string, string], lines: Line[]][] = [
  [["Vault", "Vault"], [
    ["vault status", "show whether Vault is created, locked or unlocked", "consultar el estado"],
    ["vault create --kit <file.txt>", "create the vault and save the recovery kit", "crear la bóveda y guardar el kit"],
    ["vault unlock [--terminal]", "unlock the vault", "desbloquear"],
    ["vault recover --kit <file.txt>", "set a new master password with the recovery key and save a new kit", "recuperar y guardar un kit nuevo"],
    ["vault lock", "lock the vault", "bloquear"],
    ["vault erase", "erase the vault and its data for good (master password or Windows Hello, and a typed word)", "borrar la bóveda y sus datos para siempre (contraseña maestra o Windows Hello, y una palabra escrita)"],
    ["vault update", "show the installed version and whether a newer one is published (nothing is installed)", "ver la versión instalada y si hay una más nueva publicada (no instala nada)"],
    ["vault version", "show the installed version (also --version or -v)", "ver la versión instalada (también --version o -v)"],
    ["vault help [group|command|--all]", "show this help, one group, one command or everything", "ver la ayuda, un grupo, un comando o todo"],
  ]],
  [["Entries (changing them asks for the master password or Windows Hello)", "Entradas (cambiarlas pide la contraseña maestra o Windows Hello)"], [
    ["vault list [text] [--kind key|card|note|env|ssh]", "list entries without secret values", "listar entradas sin valores secretos"],
    ["vault get <entry> [field-id] [--reveal]", "read a field of an entry named by its title or id (a secret one with --reveal, after proof)", "consultar un campo de una entrada, por su nombre o id (uno secreto con --reveal, después de la prueba)"],
    ["vault copy <entry> [field-id]", "copy a value to the clipboard for 30 seconds, after proof", "copiar un valor al portapapeles por 30 s, después de la prueba"],
    ["vault add <key|card|note|env> <title> [--field name=value] [--secret name] [--generate name] [--note text] [--apps a,b] [--totp] [--favorite]", "add an entry; secret values are typed hidden", "agregar una entrada; los valores secretos se escriben ocultos"],
    ["vault edit <entry> [--title t] [--field name=value] [--secret name] [--generate name] [--note text] [--apps a,b] [--totp] [--favorite|--no-favorite]", "change an entry and keep the rest", "cambiar una entrada y conservar el resto"],
    ["vault rm <entry>", "delete an entry for good", "borrar una entrada para siempre"],
    ["vault generate [--length 8-64] [--no-symbols] [--no-numbers] [--no-uppercase]", "make a random password (20 characters with symbols, numbers and capitals by default)", "generar una contraseña al azar (20 caracteres con símbolos, números y mayúsculas, de forma predeterminada)"],
    ["vault file get <entry> <name> <destination>", "save an attachment to a new file", "guardar un adjunto en un archivo nuevo"],
    ["vault (alone, in a terminal)", "browse the entries and show or copy a value", "ver las entradas y mostrar o copiar un valor"],
  ]],
  [["Requests and apps", "Pedidos y apps"], [
    ["vault approvals", "list advance approvals on this device", "listar las aprobaciones por adelantado de este dispositivo"],
    ["vault approve [--terminal]", "see waiting requests (runs, keys, import permission) and approve or reject them; answer a to approve the rest with one master password", "ver los pedidos que esperan (ejecuciones, claves, permiso de importar) y aprobarlos o rechazarlos; responder t para aprobar el resto con una sola contraseña maestra"],
    ["vault approve --terminal --all", "approve every waiting request with one master password", "aprobar todos los pedidos que esperan con una sola contraseña maestra"],
    ["vault reject <request>", "reject a request or stop it", "rechazar un pedido o detenerlo"],
    ["vault run --project <name> [--agent <id>] -- <command> [args...]", "ask to run a command with the project's variables", "pedir que se ejecute con las variables del proyecto"],
    ["vault run --project <name> [--agent <id>] --batch <file.json>", "ask to run several commands together", "pedir varios comandos juntos"],
    ["vault run --attach <request> [--agent <id>]", "follow a request again", "volver a seguir un pedido"],
    ["vault apps [allow|revoke <id>]", "list apps, allow one (needs the master password or Windows Hello) or revoke one", "listar, permitir (pide la contraseña maestra o Windows Hello) o revocar apps"],
    ["vault keys", "list API key names and the apps allowed to read them", "listar los nombres y las apps autorizadas"],
    ["vault keys revoke <entry> <app>", "stop an app from reading a key", "quitar a una app el permiso de leer una clave"],
    ["vault signing create <name> [--agent <id>]", "ask for a new signing key (approved in the Vault app)", "crear una clave de firma (se aprueba en la app de Vault)"],
    ["vault signing public <name> [--json] [--agent <id>]", "show a signing key's public key and fingerprint", "consultar la clave pública y su huella"],
    ["vault sign <name> --label <text> [--agent <id>] < <file>", "sign data with a signing key (approved in the Vault app)", "firmar datos con una clave de firma (se aprueba en la app de Vault)"],
    ["vault ask <apikey|env|login|card|doc|note|key|custom> <name> [--field <label>]... [--file <label>]... [--note <text>] [--json] [--agent <id>]", "ask for values the person types and files they choose in Vault's window", "pedir datos que la persona escribe y archivos que elige en la ventana de Vault"],
  ]],
  [["Phones", "Celulares"], [
    ["vault phones", "list the phones that approve requests", "listar los celulares que aprueban pedidos"],
    ["vault phones pair", "pair a phone: shows a QR and a code (needs the master password or Windows Hello)", "vincular un celular: muestra un QR y un código (pide la contraseña maestra o Windows Hello)"],
    ["vault phones unlock <id> [off]", "let a paired phone unlock Vault (needs the master password), or stop it with off", "permitir que un celular vinculado desbloquee Vault (pide la contraseña maestra) o quitarlo con off"],
    ["vault phones rename <id> <name>", "give a paired phone or tablet another name", "cambiar el nombre de un celular o tablet vinculado"],
    ["vault phones remove <id>", "remove a phone so it can no longer approve", "quitar un celular para que ya no pueda aprobar"],
  ]],
  [["SSH keys", "Claves SSH"], [
    ["vault ssh status", "show which program is the SSH agent", "ver qué programa hace de agente SSH"],
    ["vault ssh keys", "list SSH keys", "listar las claves SSH"],
    ["vault ssh generate <name>", "make a new SSH key", "crear una clave SSH nueva"],
    ["vault ssh import <name> <private-key-file> [--passphrase]", "keep an existing private key", "guardar una clave privada que ya existe"],
    ["vault ssh hosts <key>", "list the servers of the SSH config and which use this key", "listar los servidores de la configuración SSH y cuáles usan esta clave"],
    ["vault ssh use <key> <server>", "use this key on a server of the SSH config", "usar esta clave en un servidor de la configuración SSH"],
    ["vault ssh add <key> <server> <address> [user]", "add a new server to the SSH config with this key", "agregar un servidor nuevo a la configuración SSH con esta clave"],
    ["vault ssh drop <key> <server>", "stop using this key on a server", "dejar de usar esta clave en un servidor"],
  ]],
  [["Import and backup", "Importar y copias"], [
    ["vault import <file> [--from 1password|bitwarden|chrome|edge|firefox|apple|keepass|csv] [--prefer file|vault]", "import entries; on a conflict keep Vault's version unless --prefer file", "importar (sin --from se detecta el formato; en un conflicto se conserva la versión de Vault salvo con --prefer file)"],
    ["vault import <file.env> --from dotenv --project <name>", "save a project's variables", "guardar las variables de un proyecto"],
    ["vault export <file>", "save an encrypted copy", "guardar una copia cifrada"],
    ["vault restore <file>", "restore an encrypted copy", "restaurar una copia cifrada"],
  ]],
  [["Sync and folder", "Sincronización y carpeta"], [
    ["vault sync status", "show sync", "consultar la sincronización"],
    ["vault sync signin [--api <url>] [--site <url>]", "sign in to Quantum", "iniciar sesión en Quantum"],
    ["vault sync signout", "sign out of Quantum", "cerrar la sesión en Quantum"],
    ["vault sync setup --quantum", "set up sync", "configurar la sincronización"],
    ["vault sync join --quantum [--recovery]", "join this device to a synced vault", "unir este dispositivo"],
    ["vault sync switch --quantum", "move a folder sync to Quantum", "pasar una sincronización por carpeta a Quantum"],
    ["vault sync now", "sync now", "sincronizar ahora"],
    ["vault sync conflicts", "list conflicts", "ver los conflictos"],
    ["vault sync restore <id>", "restore a saved version", "restaurar una versión guardada"],
    ["vault sync dismiss <id>", "dismiss a saved version", "descartar una versión guardada"],
    ["vault sync leave", "stop syncing", "dejar de sincronizar"],
  ]],
  [["Settings and installation", "Ajustes e instalación"], [
    ["vault settings", "show the settings", "ver los ajustes"],
    ["vault settings set <key> <value>", "change a setting: idle, last-app (true|false), language (system|en|es), hello (on|off, off needs proof), approve, requests, allow; idle, approve, requests and allow take 1 to 1440 minutes, or like 15m and 3h; approve also every and never; anything that lasts longer or locks less needs proof", "cambiar un ajuste: idle, last-app (true|false), language (system|en|es), hello (on|off; apagarlo pide la prueba), approve, requests, allow; idle, approve, requests y allow toman de 1 a 1440 minutos, o como 15m y 3h; approve también every y never; lo que dure más o bloquee menos pide la prueba"],
    ["vault settings set approve <device> <minutes>", "the confirmation time of another device of the sync, or of linked phones and tablets (phones)", "el tiempo de confirmación de otro dispositivo de la sincronización, o de los celulares y tablets vinculados (phones)"],
    ["vault settings approve-all off", "stop approving every request in advance", "dejar de aprobar cada pedido por adelantado"],
    ["vault password change", "change the master password (asks for the current one, then the new one twice)", "cambiar la contraseña maestra (pide la actual y la nueva dos veces)"],
    ["vault install [--app <path>]", "install Vault from this copy", "instalar Vault desde esta copia"],
    ["vault uninstall [--remove-data]", "uninstall Vault and keep the data, or delete it too", "desinstalar Vault y conservar los datos, o borrarlos también"],
    ["vault dev-install", "save the development installation", "guardar la instalación de desarrollo"],
    ["vault serve", "run the service", "ejecutar el servicio"],
  ]],
];
// Where there is no Windows Hello, no Vault app and no SSH agent, these lines say what the command does there. The others only lose the name of Windows Hello.
const NO_SSH_AGENT: [string, string] = ["not on Linux yet: Vault is not an SSH agent there", "todavía no en Linux: ahí Vault no es un agente SSH"];
const ELSEWHERE: Record<string, [string, string]> = {
  "vault signing create <name> [--agent <id>]": ["ask for a new signing key (approved on a paired phone)", "crear una clave de firma (se aprueba en un celular vinculado)"],
  "vault sign <name> --label <text> [--agent <id>] < <file>": ["sign data with a signing key (approved on a paired phone)", "firmar datos con una clave de firma (se aprueba en un celular vinculado)"],
  "vault ask <apikey|env|login|card|doc|note|key|custom> <name> [--field <label>]... [--file <label>]... [--note <text>] [--json] [--agent <id>]": ["ask for values the person types in the Vault app (there is no app for Linux yet)", "pedir datos que la persona escribe en la app de Vault (todavía no hay app para Linux)"],
  "vault settings set <key> <value>": ["change a setting: idle, last-app (true|false), language (system|en|es), approve, requests, allow; idle, approve, requests and allow take 1 to 1440 minutes, or like 15m and 3h; approve also every and never; a longer time or last-app false needs proof", "cambiar un ajuste: idle, last-app (true|false), language (system|en|es), approve, requests, allow; idle, approve, requests y allow toman de 1 a 1440 minutos, o como 15m y 3h; approve también every y never; un tiempo más largo o last-app false piden la prueba"],
  "vault ssh status": NO_SSH_AGENT, "vault ssh hosts <key>": NO_SSH_AGENT, "vault ssh use <key> <server>": NO_SSH_AGENT, "vault ssh add <key> <server> <address> [user]": NO_SSH_AGENT, "vault ssh drop <key> <server>": NO_SSH_AGENT,
};
const here = (en: string, es: string) => windows ? copy(en, es) : copy(en.replace(" or Windows Hello", ""), es.replace(" o Windows Hello", ""));
/** The help for every command except the folder ones, which `localHelp` writes. */
export const mainHelp = () => GROUPS.map(([heading, lines]) => `${here(...heading)}\n${lines.map(([command, en, es]) => `  ${command}: ${here(...!windows && ELSEWHERE[command] || [en, es] as const)}`).join("\n")}`).join("\n\n");

// ---- The short help: what is used every day, then each group and command on its own. ----

/** The groups a person can open, in the order of GROUPS; the folder commands come from `localHelp`. */
const GROUP_IDS = ["vault", "entries", "requests", "phones", "ssh", "backup", "sync", "settings", "local"] as const;
const EVERYDAY: [command: string, en: string, es: string][] = [
  ["vault list [text]", "find entries", "buscar entradas"],
  ["vault get <entry> --reveal", "read a value", "ver un valor"],
  ["vault copy <entry>", "copy it for 30 seconds", "copiarlo por 30 s"],
  ["vault add <kind> <title>", "add an entry", "agregar una entrada"],
  ["vault edit <entry>", "change an entry", "cambiar una entrada"],
  ["vault generate", "make a password", "crear una contraseña"],
  ["vault run --project <name> -- <cmd>", "run with variables", "ejecutar con variables"],
  ["vault approve", "answer requests", "responder pedidos"],
  ["vault unlock", "unlock", "desbloquear"],
  ["vault lock", "lock", "bloquear"],
  ["vault status", "locked or not", "bloqueado o no"],
  ["vault update", "look for a new version", "buscar una versión nueva"],
];
type Option = [option: string, en: string, es: string];
const FIELDS: Option[] = [
  ["--field name=value", "a value that is not secret (username, website, holder)", "un valor que no es secreto (usuario, sitio web, titular)"],
  ["--secret name", "a secret value, typed hidden (password, number, pin)", "un valor secreto, que se escribe oculto (contraseña, número, pin)"],
  ["--generate name", "put a random password in that field", "poner en ese campo una contraseña al azar"],
  ["--note text", "the note of the entry", "la nota de la entrada"],
  ["--apps a,b", "the apps that may read the key", "las apps que pueden leer la clave"],
  ["--totp", "type the key of the one-time code", "escribir la clave del código de un solo uso"],
  ["--favorite", "mark it as a favourite", "marcarla como favorita"],
];
const AGENT: Option = ["--agent id", "name the agent that asks", "nombrar al agente que pide"];
/** What each command is given beyond its form, and one example of it. */
const DETAIL: Record<string, { options?: Option[]; example: string }> = {
  status: { example: "vault status" }, create: { options: [["--kit file.txt", "where the recovery kit is saved", "dónde se guarda el kit de recuperación"]], example: "vault create --kit kit.txt" },
  unlock: { options: [["--terminal", "ask for the password here, not in the app", "pedir la contraseña en la terminal y no en la app"]], example: "vault unlock" }, recover: { options: [["--kit file.txt", "where the new kit is saved", "dónde se guarda el kit nuevo"]], example: "vault recover --kit kit.txt" },
  lock: { example: "vault lock" }, erase: { example: "vault erase" }, update: { example: "vault update" }, version: { example: "vault version" }, help: { options: [["--all", "every command at once", "todos los comandos juntos"]], example: "vault help ssh" },
  list: { options: [["--kind kind", "only key, card, note, env, ssh or signing", "solo key, card, note, env, ssh o signing"]], example: "vault list mail --kind key" },
  get: { options: [["--reveal", "show a secret value, after your proof", "mostrar un valor secreto, después de la prueba"]], example: "vault get \"Mail\" --reveal" },
  copy: { example: "vault copy \"Mail\"" },
  add: { options: FIELDS, example: "vault add key \"Mail\" --field username=ana --secret password" },
  edit: { options: [["--title text", "a new title", "un nombre nuevo"], ...FIELDS, ["--no-favorite", "take the favourite mark off", "quitar la marca de favorita"]], example: "vault edit \"Mail\" --generate password" },
  rm: { example: "vault rm \"Mail\"" },
  generate: { options: [["--length 8-64", "how many characters (20 by default)", "cuántos caracteres (20 si no se indica)"], ["--no-symbols", "without symbols", "sin símbolos"], ["--no-numbers", "without numbers", "sin números"], ["--no-uppercase", "without capitals", "sin mayúsculas"]], example: "vault generate --length 32" },
  "file get": { example: "vault file get \"Passport\" scan.pdf copy.pdf" },
  approvals: { example: "vault approvals" },
  approve: { options: [["--terminal", "answer here, not in the app's window", "responder en la terminal y no en la ventana de la app"], ["--all", "approve every request with one password", "aprobar todos los pedidos con una sola contraseña"]], example: "vault approve" },
  reject: { example: "vault reject 3f2a" }, run: { options: [["--project name", "whose variables the command gets", "de quién son las variables que recibe"], ["--batch file.json", "several commands together", "varios comandos juntos"], ["--attach request", "follow a request again", "volver a seguir un pedido"], AGENT], example: "vault run --project shop -- npm test" },
  apps: { example: "vault apps" }, keys: { example: "vault keys" }, "keys revoke": { example: "vault keys revoke \"Stripe\" claude-code" },
  "signing create": { options: [AGENT], example: "vault signing create release" }, "signing public": { options: [["--json", "answer as JSON", "responder en JSON"], AGENT], example: "vault signing public release" },
  sign: { options: [["--label text", "what the person reads before approving", "lo que la persona lee antes de aprobar"], AGENT], example: "vault sign release --label \"v1\" < file.bin" },
  ask: { options: [["--field label", "one more value to ask", "un valor más para pedir"], ["--file label", "a file to ask", "un archivo para pedir"], ["--note text", "what the person reads", "lo que la persona lee"], ["--json", "answer as JSON", "responder en JSON"], AGENT], example: "vault ask apikey stripe" },
  phones: { example: "vault phones" }, "phones pair": { example: "vault phones pair" }, "phones unlock": { options: [["off", "stop letting it unlock", "dejar de permitir que desbloquee"]], example: "vault phones unlock 3f2a" }, "phones remove": { example: "vault phones remove 3f2a" }, "phones rename": { example: "vault phones rename 3f2a \"Ana's iPad\"" },
  "ssh status": { example: "vault ssh status" }, "ssh keys": { example: "vault ssh keys" }, "ssh generate": { example: "vault ssh generate work" }, "ssh import": { options: [["--passphrase", "the key is sealed with a phrase", "la clave está protegida con una frase"]], example: "vault ssh import work id_ed25519" },
  "ssh hosts": { example: "vault ssh hosts work" }, "ssh use": { example: "vault ssh use work web1" }, "ssh add": { example: "vault ssh add work web1 web1.example.com deploy" }, "ssh drop": { example: "vault ssh drop work web1" },
  import: { options: [["--from source", "1password, bitwarden, chrome, edge, firefox, apple, keepass, csv or dotenv", "1password, bitwarden, chrome, edge, firefox, apple, keepass, csv o dotenv"], ["--prefer file|vault", "which version wins on a conflict", "qué versión queda ante un conflicto"], ["--project name", "with dotenv, the project of the variables", "con dotenv, el proyecto de las variables"]], example: "vault import passwords.csv" },
  export: { example: "vault export backup.vault" }, restore: { example: "vault restore backup.vault" },
  "sync status": { example: "vault sync status" }, "sync signin": { options: [["--api url", "another Quantum server", "otro servidor de Quantum"], ["--site url", "another account site", "otro sitio de la cuenta"]], example: "vault sync signin" }, "sync signout": { example: "vault sync signout" },
  "sync setup": { example: "vault sync setup --quantum" }, "sync join": { options: [["--recovery", "join with the recovery key", "unirse con la clave de recuperación"]], example: "vault sync join --quantum" }, "sync switch": { example: "vault sync switch --quantum" }, "sync now": { example: "vault sync now" },
  "sync conflicts": { example: "vault sync conflicts" }, "sync restore": { example: "vault sync restore 3f2a" }, "sync dismiss": { example: "vault sync dismiss 3f2a" }, "sync leave": { example: "vault sync leave" },
  settings: { example: "vault settings" }, "settings set": { example: "vault settings set idle 30" }, "settings approve-all off": { example: "vault settings approve-all off" }, "password change": { example: "vault password change" },
  install: { options: [["--app path", "the Vault app to install with it", "la app de Vault que se instala con esto"]], example: "vault install" }, uninstall: { options: [["--remove-data", "delete the vault and its data too", "borrar también la bóveda y sus datos"]], example: "vault uninstall" }, "dev-install": { example: "vault dev-install" }, serve: { example: "vault serve" },
  "local status": { example: "vault local status" }, "local change": { example: "vault local change D:\\Vault" }, "local default": { example: "vault local default" }, "local retry": { example: "vault local retry" }, "local join": { options: [["--recovery", "join with the recovery key", "unirse con la clave de recuperación"]], example: "vault local join D:\\Vault" },
};

/** The words that name a command in a line's form: those before its first argument or flag. */
const nameOf = (form: string) => { const words = form.split(" ").slice(1), end = words.findIndex(word => /^[<[(-]/.test(word)); return (end < 0 ? words : words.slice(0, end)).join(" "); };
const localLines = (): [string, string][] => localHelp().split("\n").slice(1).map(line => { const at = line.indexOf(": "); return [line.slice(2, at), line.slice(at + 2)]; });
const groupLines = (index: number): [string, string][] => index === GROUPS.length ? localLines() : GROUPS[index][1].map(([command, en, es]) => [command, here(...!windows && ELSEWHERE[command] || [en, es] as const)]);
const allLines = () => GROUP_IDS.flatMap((_, index) => groupLines(index));
const headingOf = (index: number) => index === GROUPS.length ? copy("Folder", "Carpeta") : here(...GROUPS[index][0]).replace(/ \(.*\)$/, "");

/** `text` in lines of at most `width` characters, broken between words. */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return [...out, line];
}
/** Two aligned columns; what is said wraps under itself, and under the command when the terminal is too narrow for two columns. */
function columns(rows: [string, string][], width: number): string {
  const left = Math.min(Math.max(...rows.map(([command]) => command.length)) + 2, Math.floor(width * 0.5));
  return rows.map(([command, said]) => {
    const text = wrap(said, Math.max(12, width - left - 2)), indent = " ".repeat(left + 2);
    if (command.length + 2 > left) return [`  ${command}`, ...text.map(line => indent + line)].join("\n");
    return text.map((line, i) => (i ? indent : `  ${command.padEnd(left)}`) + line).join("\n");
  }).join("\n");
}
export function shortHelp(width: number): string {
  const groups = GROUP_IDS.map((id, index): [string, string] => [`vault help ${id}`, headingOf(index)]);
  return `${copy("Every day", "Lo de todos los días")}\n${columns(EVERYDAY.filter(() => true).map(([command, en, es]) => [command, copy(en, es)]), width)}\n\n${copy("The rest, by group", "Lo demás, por grupo")}\n${columns(groups, width)}\n\n${wrap(copy("One command: vault <command> --help. Everything: vault help --all.", "Un comando: vault <comando> --help. Todo junto: vault help --all."), width).join("\n")}`;
}
export function groupHelp(topic: string, width: number): string | undefined {
  const index = (GROUP_IDS as readonly string[]).indexOf(topic);
  return index < 0 ? undefined : `${headingOf(index)}\n${columns(groupLines(index), width)}`;
}
/** The form, what it does, its options and an example; nothing for words that name no command. */
export function commandHelp(name: string, width: number): string | undefined {
  const lines = allLines().filter(([form]) => nameOf(form) === name);
  const found = lines.length ? lines : allLines().filter(([form]) => nameOf(form).startsWith(`${name} `));
  if (!name || !found.length) return undefined;
  const detail = DETAIL[name], parts = [found.map(([form, said]) => `${wrap(form, width - 2).join("\n  ")}\n${wrap(said, width - 2).map(line => `  ${line}`).join("\n")}`).join("\n")];
  if (detail?.options) parts.push(`${copy("Options", "Opciones")}\n${columns(detail.options.map(([option, en, es]) => [option, here(en, es)]), width)}`);
  const example = detail?.example ?? DETAIL[nameOf(found[0][0])]?.example;
  if (example) parts.push(`${copy("Example", "Ejemplo")}\n  ${example}`);
  return parts.join("\n\n");
}
/** The first form of a command, for an error that shows how it is written. */
export const formOf = (name: string) => allLines().find(([form]) => nameOf(form) === name)?.[0];
