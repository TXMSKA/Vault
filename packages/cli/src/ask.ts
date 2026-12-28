import { VaultClientError } from "../../client/src/index.ts";
import type { Client, EntryAskKind } from "../../client/src/types.ts";
import { copy } from "./copy.ts";
import type { CliIO } from "./main.ts";
import { SIGNING_CODES } from "./signing.ts";

/** The words the unlock prompt shows when `vault ask` finds Vault locked. */
export const ASK_UNLOCK_REASON = ["Enter a key", "Ingresar una clave"] as const;
/** How many times `vault ask` asks the person to unlock Vault before it gives up. */
export const ASK_UNLOCKS = 3;
export type AskCommand = { kind: EntryAskKind; name: string; fields: string[]; files?: string[]; note?: string; agent?: string; json?: boolean };
const KINDS: readonly EntryAskKind[] = ["apikey", "env", "login", "card", "doc", "note", "key", "custom"];

/** Reads `vault ask <kind> <name> [--field <label>]... [--file <label>]... [--note <text>] [--json] [--agent <id>]`; undefined when the words are not it. The service checks the text itself. */
export function askCommand(args: string[], appId: RegExp): AskCommand | undefined {
  const [command, word, name, ...flags] = args;
  if (command !== "ask") return undefined;
  const kind = KINDS.find(value => value === word);
  if (!kind || name === undefined || name.startsWith("--")) throw new VaultClientError("invalid");
  const result: AskCommand = { kind, name, fields: [] };
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index], value = flags[index + 1];
    if (flag === "--json" && !result.json) { result.json = true; index--; continue; }
    if (value === undefined) throw new VaultClientError("invalid");
    if (flag === "--field") result.fields.push(value);
    else if (flag === "--file") (result.files ??= []).push(value);
    else if (flag === "--note" && result.note === undefined) result.note = value;
    else if (flag === "--agent" && result.agent === undefined && appId.test(value)) result.agent = value;
    else throw new VaultClientError("invalid");
  }
  if (!result.fields.length && !result.files) throw new VaultClientError("invalid");
  return result;
}

/** A value as one .env line reads it back: plain when it is safe, else double-quoted with backslash, quote and line breaks escaped. */
export function dotenvValue(value: string): string {
  return /[\s"'#\\]/.test(value) ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"` : value;
}

/** The word printed on standard error for a failure, one of the fixed words callers read. */
export function askFailure(error: unknown): string {
  const code = error instanceof VaultClientError ? error.code : "failure";
  return (SIGNING_CODES as readonly string[]).includes(code) ? code : code === "cancelled" ? "denied" : code === "unlock_expired" ? "expired" : ["not_installed", "invalid_install", "closed"].includes(code) ? "unavailable" : "failed";
}

/** Asks, waits for the person to type in Vault's window and prints what came back. When Vault is locked, `unlock` asks the person once and the request is sent again. */
export async function runAsk(api: Client, io: CliIO, command: AskCommand, unlock: () => Promise<void>, noWindow = false): Promise<number> {
  const input = { kind: command.kind, name: command.name, fields: command.fields, ...command.files ? { files: command.files } : {}, ...command.note === undefined ? {} : { note: command.note } };
  const typed = command.kind === "apikey" || command.kind === "env";
  let ticket;
  // Each time the request finds Vault locked the person unlocks it and the request is sent again, until it is accepted; three unlocks at most, so a vault that keeps locking ends with "locked".
  for (let unlocks = 0; ticket === undefined; unlocks++) {
    try { ticket = await api.ask.request(input); }
    catch (error) { if (!(error instanceof VaultClientError) || error.code !== "locked" || unlocks >= ASK_UNLOCKS) throw error; await unlock(); }
  }
  io.err(noWindow ? copy("No window here can show this request: it is answered in the Vault app, which has no Linux version yet. Ctrl+C stops waiting; the person can add the value with vault add.\n", "Aquí no hay una ventana que muestre este pedido: se responde en la app de Vault, que todavía no tiene versión para Linux. Ctrl+C deja de esperar; la persona puede agregar el valor con vault add.\n") : typed && !command.files ? copy("Type the value in Vault's window.\n", "Escribir el valor en la ventana de Vault.\n") : copy("Fill in the request in Vault's window.\n", "Completar el pedido en la ventana de Vault.\n"));
  for (;;) {
    const outcome = await api.ask.wait(ticket.id);
    if (outcome.state === "pending") continue;
    if (outcome.state === "expired") throw new VaultClientError("expired");
    if (outcome.state !== "done") throw new VaultClientError("denied");
    // The other kinds return no value: only that it was saved, and the labels asked.
    if (!typed) {
      io.out(command.json ? `${JSON.stringify({ saved: outcome.saved === true, entry: outcome.entry ?? null, fields: outcome.fields ?? [], files: outcome.files ?? [] })}\n` : "saved\n");
      return 0;
    }
    const values = outcome.values, files = outcome.files;
    if (!values) {
      // Stored, and Vault locked before the value was read: the asker must not take it for a failure and ask again.
      if (!outcome.saved) throw new VaultClientError("failed");
      io.err(copy("It was saved, but Vault locked before the value could be given.\n", "Se guardó, pero Vault se bloqueó antes de entregar el valor.\n")); throw new VaultClientError("locked");
    }
    if (files) io.err(files.length === 1 ? copy("The file was saved.\n", "Se guardó el archivo.\n") : copy("The files were saved.\n", "Se guardaron los archivos.\n"));
    if (command.json) io.out(`${JSON.stringify({ saved: outcome.saved === true, entry: outcome.entry ?? null, values: Object.fromEntries(values.map(item => [item.label, item.value])), ...files ? { files } : {} })}\n`);
    else if (command.kind === "apikey" && values.length === 1) io.out(`${values[0].value}\n`);
    else io.out(values.map(item => `${item.label}=${dotenvValue(item.value)}\n`).join(""));
    return 0;
  }
}
