import { copy, windows } from "./copy.ts";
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
  ]],
  [["Entries (changing them asks for the master password or Windows Hello)", "Entradas (cambiarlas pide la contraseña maestra o Windows Hello)"], [
    ["vault list [text] [--kind key|card|note|env|ssh]", "list entries without secret values", "listar entradas sin valores secretos"],
    ["vault get <entry-id> [field-id] [--reveal]", "read a field (a secret one with --reveal, after proof)", "consultar un campo (uno secreto con --reveal, después de la prueba)"],
    ["vault add <key|card|note|env> <title> [--field name=value] [--secret name] [--generate name] [--note text] [--apps a,b] [--totp] [--favorite]", "add an entry; secret values are typed hidden", "agregar una entrada; los valores secretos se escriben ocultos"],
    ["vault edit <entry> [--title t] [--field name=value] [--secret name] [--generate name] [--note text] [--apps a,b] [--totp] [--favorite|--no-favorite]", "change an entry and keep the rest", "cambiar una entrada y conservar el resto"],
    ["vault rm <entry>", "delete an entry for good", "borrar una entrada para siempre"],
    ["vault generate [--length 8-64] [--no-symbols] [--no-numbers] [--no-uppercase]", "make a random password (20 characters with symbols, numbers and capitals by default)", "generar una contraseña al azar (20 caracteres con símbolos, números y mayúsculas, de forma predeterminada)"],
    ["vault file get <entry> <name> <destination>", "save an attachment to a new file", "guardar un adjunto en un archivo nuevo"],
    ["vault (alone, in a terminal)", "browse the entries and show or copy a value", "ver las entradas y mostrar o copiar un valor"],
  ]],
  [["Requests and apps", "Pedidos y apps"], [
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
  [["Phones", "Teléfonos"], [
    ["vault phones", "list the phones that approve requests", "listar los teléfonos que aprueban pedidos"],
    ["vault phones pair", "pair a phone: shows a QR and a code (needs the master password or Windows Hello)", "vincular un teléfono: muestra un QR y un código (pide la contraseña maestra o Windows Hello)"],
    ["vault phones unlock <id> [off]", "let a paired phone unlock Vault (needs the master password), or stop it with off", "permitir que un teléfono vinculado desbloquee Vault (pide la contraseña maestra) o quitarlo con off"],
    ["vault phones remove <id>", "remove a phone so it can no longer approve", "quitar un teléfono para que ya no pueda aprobar"],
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
    ["vault sync join --quantum [--recovery]", "join this computer to a synced vault", "unir este dispositivo"],
    ["vault sync switch --quantum", "move a folder sync to Quantum", "pasar una sincronización por carpeta a Quantum"],
    ["vault sync now", "sync now", "sincronizar ahora"],
    ["vault sync conflicts", "list conflicts", "ver los conflictos"],
    ["vault sync restore <id>", "restore a saved version", "restaurar una versión guardada"],
    ["vault sync dismiss <id>", "dismiss a saved version", "descartar una versión guardada"],
    ["vault sync leave", "stop syncing", "dejar de sincronizar"],
  ]],
  [["Settings and installation", "Ajustes e instalación"], [
    ["vault settings", "show the settings", "ver los ajustes"],
    ["vault settings set <key> <value>", "change a setting: idle (minutes), last-app (true|false), language (system|en|es), hello (on|off, off needs proof); a longer idle or last-app false needs proof too", "cambiar un ajuste: idle (minutos), last-app (true|false), language (system|en|es), hello (on|off; apagarlo pide la prueba); un idle más largo o last-app false también la piden"],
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
  "vault signing create <name> [--agent <id>]": ["ask for a new signing key (approved on a paired phone)", "crear una clave de firma (se aprueba en un teléfono vinculado)"],
  "vault sign <name> --label <text> [--agent <id>] < <file>": ["sign data with a signing key (approved on a paired phone)", "firmar datos con una clave de firma (se aprueba en un teléfono vinculado)"],
  "vault ask <apikey|env|login|card|doc|note|key|custom> <name> [--field <label>]... [--file <label>]... [--note <text>] [--json] [--agent <id>]": ["ask for values the person types in the Vault app (there is no app for Linux yet)", "pedir datos que la persona escribe en la app de Vault (todavía no hay app para Linux)"],
  "vault settings set <key> <value>": ["change a setting: idle (minutes), last-app (true|false), language (system|en|es); a longer idle or last-app false needs proof", "cambiar un ajuste: idle (minutos), last-app (true|false), language (system|en|es); un idle más largo o last-app false piden la prueba"],
  "vault ssh status": NO_SSH_AGENT, "vault ssh hosts <key>": NO_SSH_AGENT, "vault ssh use <key> <server>": NO_SSH_AGENT, "vault ssh add <key> <server> <address> [user]": NO_SSH_AGENT, "vault ssh drop <key> <server>": NO_SSH_AGENT,
};
const here = (en: string, es: string) => windows ? copy(en, es) : copy(en.replace(" or Windows Hello", ""), es.replace(" o Windows Hello", ""));
/** The help for every command except the folder ones, which `localHelp` writes. */
export const mainHelp = () => GROUPS.map(([heading, lines]) => `${here(...heading)}\n${lines.map(([command, en, es]) => `  ${command}: ${here(...!windows && ELSEWHERE[command] || [en, es] as const)}`).join("\n")}`).join("\n\n");
