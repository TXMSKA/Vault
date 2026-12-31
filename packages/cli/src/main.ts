#!/usr/bin/env node
import { open, rm } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, findService, installedApp, resolveHome, readCapped, readFirstLine, recoveryKit, VaultClientError } from "../../client/src/index.ts";
import type { Client, ExportProof, ImportSource, Backup, BackupHeader } from "../../client/src/types.ts";
import { atomicJson } from "../../client/src/files.ts";
import { prepareHome } from "../../client/src/private.ts";
import { serve } from "../../service/src/main.ts";
import { familyOf, keyApps } from "vault-core";
import { appIdPattern } from "../../client/src/paths.ts";
import { hiddenPrompt } from "./prompt.ts";
import { agentName } from "../../client/src/agents.ts";
import { approve, run, runOptions, visible } from "./run.ts";
import { copy, spanish, useLanguage, windows, yes } from "./copy.ts";
import { mainHelp } from "./help.ts";
import { extraMessages } from "./messages.ts";
import { proven } from "./proof.ts";
import { listPhones, pairPhone, removePhone, renamePhone, unlockPhone } from "./phones.ts";
import { addEntry, editEntry, listEntries, removeEntry } from "./entries.ts";
import { generateCommand } from "./generate.ts";
import { runSsh, sshWithoutAgent } from "./ssh.ts";
import { getFile } from "./attachments.ts";
import { runUpdate } from "./update.ts";
import { runErase } from "./erase.ts";
import { findEntry } from "./refs.ts";
import { parseFlags } from "./opts.ts";
import { runImport } from "./import.ts";
import { installLauncher } from "./launcher.ts";
import { appFile, browserAccess, install, layout, uninstall } from "./install.ts";
import { runBrowserHost } from "./browser-host.ts";
import { browserClip } from "./browser-clip.ts";
import { unlocked } from "./unlock.ts";
import { choicesOf, chosenLanguage, minutesTyped, neverWarning, settingLines, weakens, withSetting } from "./settings.ts";
import { changePassword } from "./password.ts";
import { quantumUrls, openQuantum } from "./quantum.ts";
import { localConsent, localHelp, localMessages, runLocal } from "./local.ts";
import { secretField } from "../../service/src/vault.ts";
import { foregroundWindow } from "./window.ts";
import { PUBLIC_UNLOCK_REASON, readInput, runSigning, signingCommand, SIGNING_CODES, SIGNING_EXITS } from "./signing.ts";
import { browse } from "./browse.ts";
import { passkeyBridge } from "./passkey-bridge.ts";
import { ASK_UNLOCK_REASON, askCommand, askFailure, runAsk } from "./ask.ts";
import { readPastedLine, waitForSignIn } from "./signin.ts";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname } from "node:path";
import { commandHelp, formOf, groupHelp, shortHelp } from "./help.ts";
import { diagnose, unknownCommand } from "./diagnose.ts";
import { copyValue } from "./clipboard.ts";
import { installedVersion, versionLabel } from "./update.ts";
import { secretId } from "vault-core";
/** One secret value, after the person's proof: Windows Hello over this window, or the master password typed here when Hello is not available. */
async function revealValue(api: Client, io: CliIO, entry: string, field: string) {
  try { return await api.entries.reveal(entry, field, { hwnd: await foregroundWindow() }); }
  catch (error) {
    if (!(error instanceof VaultClientError) || !["not_found", "unavailable"].includes(error.code)) throw error;
    return api.entries.reveal(entry, field, { masterPassword: await io.ask(copy("Master password: ", "Contraseña maestra: ")) });
  }
}
const usage = () => `${mainHelp()}\n\n${localHelp()}\n\n${!windows ? copy("Agents can only propose runs and ask for values; everything that grants power or reads or changes the vault asks the person for the master password in their own terminal.", "Los agentes solo pueden proponer ejecuciones y pedir valores; todo lo que da poder o lee o cambia la bóveda le pide a la persona la contraseña maestra en su propia terminal.") : copy("Use --terminal to ask for passwords and approvals here when the Vault app is installed. Agents can only propose runs and ask for values; everything that grants power or reads or changes the vault asks the person for the master password or Windows Hello in their own terminal.", "Usar --terminal para pedir las contraseñas y las aprobaciones en esta terminal cuando la app de Vault está instalada. Los agentes solo pueden proponer ejecuciones y pedir valores; todo lo que da poder o lee o cambia la bóveda le pide a la persona la contraseña maestra o Windows Hello en su propia terminal.")}`;
const messages: Record<string, [string, string]> = {
  ...localMessages,
  ...extraMessages,
  sync_existing: ["This device already has a vault. Export and restore it instead.", "Este dispositivo ya tiene una bóveda. En su lugar, exportarla y restaurarla."],
  sync_unconfigured: ["Set up sync first.", "Primero hay que configurar la sincronización."],
  sync_configured: ["Leave sync before signing out: vault sync leave.", "Para cerrar la sesión, primero dejar la sincronización: vault sync leave."],
  sync_signin_required: ["Sign in to Quantum again: vault sync signin.", "Volver a iniciar sesión en Quantum: vault sync signin."],
  sync_acceptance_required: ["Accept the current account policies to resume publishing. Local changes are kept. The next sync command opens the acceptance page.", "Para reanudar la publicación, aceptar las políticas vigentes de la cuenta. Se conservan los cambios locales. El próximo comando de sincronización abre la página de aceptación."],
  sync_plan_required: ["This Cosmic account does not include Vault sync.", "Esta cuenta Cosmic no incluye la sincronización de Vault."],
  sync_storage_full: ["The Cosmic account's storage is full.", "El almacenamiento de la cuenta Cosmic está lleno."],
  quantum_url_required: ["Set --api and --site, or VAULT_QUANTUM_API and VAULT_QUANTUM_SITE, to sign in to Quantum.", "Para iniciar sesión en Quantum, indicar --api y --site, o VAULT_QUANTUM_API y VAULT_QUANTUM_SITE."],
  sync_dataset_exists: ["This Cosmic account already has a Vault dataset. Use vault sync join --quantum.", "Esta cuenta Cosmic ya tiene una bóveda. Para unir este dispositivo: vault sync join --quantum."],
  sync_resume_unverified: ["The previous vault copy in Cosmic could not be verified.", "No se pudo verificar la copia anterior de la bóveda en Cosmic."],
  sync_dataset: ["Exactly one synced vault must be available to join.", "Para unir este dispositivo, debe haber exactamente una bóveda sincronizada."],
  sync_signin_failed: ["Quantum sign-in failed. Try again: vault sync signin.", "No se pudo iniciar sesión en Quantum. Se puede volver a intentar: vault sync signin."],
  sync_signin_timeout: ["Quantum sign-in timed out. Try again: vault sync signin.", "Se agotó el tiempo para iniciar sesión en Quantum. Se puede volver a intentar: vault sync signin."],
  sync_busy: ["Sync is busy. Try again in a moment.", "La sincronización está ocupada. Se puede volver a intentar en un momento."],
  sync_unavailable: ["Sync is unavailable. Try again later.", "La sincronización no está disponible. Se puede volver a intentar más tarde."],
  dataset_erased: ["Cosmic reported a copy erase. Sync is paused and local changes are kept.", "Cosmic informó el borrado de una copia. La sincronización está en pausa y se conservan los cambios locales."],
  copy_mismatch: ["The cloud copy differs from the saved copy. Local changes are kept. Review the Cosmic account before resuming sync.", "La copia en Cosmic difiere de la copia registrada. Se conservan los cambios locales. Revisar la cuenta de Cosmic antes de reanudar la sincronización."],
  app_upgrade_required: ["Cosmic requires an update. Sync is paused and local changes are kept.", "Cosmic requiere una actualización. La sincronización está en pausa y se conservan los cambios locales."],
  dataset_erase_in_progress: ["Cosmic is finishing a copy erase. Retry after it finishes.", "Cosmic está completando el borrado de una copia. Volver a intentar cuando termine."],
  erase_in_progress: windows ? ["Vault is being erased. Follow its progress in the app.", "El borrado de Vault está en curso. Se puede consultar el progreso en la app."] : ["Vault is being erased. Run vault erase to follow it or answer what it asks.", "El borrado de Vault está en curso. Para seguirlo o responder lo que pregunta, ejecutar vault erase."],
  locked: ["Vault is locked. Run vault unlock.", "Vault está bloqueado. Para desbloquearlo: vault unlock."],
  unlock_expired: ["Nobody unlocked Vault in time. Try again.", "Nadie desbloqueó Vault a tiempo. Se puede volver a intentar."],
  not_installed: ["Run vault dev-install first.", "Primero hay que ejecutar vault dev-install."],
  pending: ["This app is awaiting approval.", "Esta app espera autorización."],
  denied: ["The request was denied. Nothing ran.", "Se denegó el pedido. No se ejecutó nada."],
  revoked: ["This app's access was revoked.", "Se revocó el acceso de esta app."],
  forbidden: ["This app does not have permission.", "Esta app no tiene permiso."],
  terminal_required: ["A terminal is required for input and value access.", "Se necesita una terminal para ingresar datos y acceder a valores."],
  cancelled: ["Cancelled. Nothing was changed.", "Cancelado. No se cambió nada."],
  not_found: ["Entry or field not found.", "No se encontró la entrada o el campo."],
  invalid: ["That command or one of its values is not valid. Run vault help.", "Ese comando o alguno de sus valores no es válido. La ayuda está en vault help."],
  unsafe_location: ["The data location cannot be made private.", "No se pudo proteger la carpeta de datos."],
  path_failed: ["The vault command could not be added to PATH.", "No se pudo agregar el comando vault al PATH."],
  path_remove_failed: ["The vault command could not be removed from PATH.", "No se pudo quitar el comando vault del PATH."],
  not_packaged: ["Run vault install from an installed copy of Vault.", "vault install se ejecuta desde una copia instalada de Vault."],
  limited: ["The limit was reached. Try again later.", "Se alcanzó el límite. Se puede volver a intentar más tarde."],
  rate_limited: ["Too many requests. Try again later.", "Demasiadas solicitudes. Se puede volver a intentar más tarde."],
  conflict: ["The data changed or already exists.", "Los datos cambiaron o ya existen."],
  backup_exists: ["A file already exists at the backup destination.", "Ya existe un archivo en el destino de la copia."],
  backup_verify: ["Vault could not verify the encrypted backup.", "Vault no pudo verificar la copia cifrada."],
  not_verified: ["Vault could not confirm it is you. Nothing ran.", "Vault no pudo confirmar la identidad. No se ejecutó nada."],
  hello_unavailable: windows ? ["Windows Hello is not available for Vault here. Type the master password instead.", "Windows Hello no está disponible para Vault en este dispositivo. Se puede usar la contraseña maestra."] : ["On this device Vault takes the master password only. Nothing was changed.", "En este dispositivo Vault solo admite la contraseña maestra. No se cambió nada."],
  expired: ["The request expired. Nothing ran.", "El pedido venció. No se ejecutó nada."],
  not_pending: ["That request was already answered.", "Ese pedido ya tuvo respuesta."],
  computer_not_found: ["No device with that name. vault settings lists them.", "No hay un dispositivo con ese nombre. vault settings los muestra."],
  run_not_found: ["Vault has no request with that id. It ended more than 10 minutes ago, or the service restarted.", "Vault no tiene un pedido con ese id. Terminó hace más de 10 minutos o el servicio se reinició."],
  window_open: ["Vault is still open. Close it and run this again. Nothing was deleted.", "Vault sigue abierto. Cerrarlo y volver a ejecutar este comando. No se borró nada."],
  busy: ["Vault is busy. Try again in a moment.", "Vault está ocupado. Se puede volver a intentar en un momento."],
  wrong_format: ["This file is not in the format chosen. Check --from, or leave it out to detect the format.", "Este archivo no tiene el formato elegido. Revisar --from u omitirlo para detectar el formato."],
  encrypted_export: ["This export is encrypted. Export it again from the other app without encryption.", "Esta exportación está cifrada. Volver a exportarla desde la otra app, sin cifrado."],
  vault_full: ["This import would take Vault past its limit of 4096 entries.", "Esta importación superaría el límite de 4096 entradas de Vault."],
  mapping_required: windows ? ["Vault does not recognise the columns of this CSV. Rename them (title, url, username, password, notes) or import the file in the Vault app to match them.", "Vault no reconoce las columnas de este CSV. Renombrarlas (title, url, username, password, notes) o importar el archivo desde la app de Vault para asignarlas."] : ["Vault does not recognise the columns of this CSV. Rename them (title, url, username, password, notes).", "Vault no reconoce las columnas de este CSV. Renombrarlas (title, url, username, password, notes)."],
  too_large: ["The data is too large.", "Los datos son demasiado grandes."],
};
const fullText = (fields: Record<string, string>) => { const held = Number(fields.held) > 0; return copy(`This file has ${fields.entries} entries${held ? ` and Vault already holds ${fields.held}` : ""}, and Vault keeps at most ${fields.limit}. Nothing was imported.`, `Este archivo tiene ${fields.entries} entradas${held ? ` y Vault ya guarda ${fields.held}` : ""}, y Vault guarda como máximo ${fields.limit}. No se importó nada.`); };
/** `write` and `error` print a line; `out` and `err` pass a command's output through as it came. */
export type CliIO = { input?(): Promise<Buffer>; /** A line the person pastes while a command waits; nothing once `signal` ends the wait or the input closes. */ line?(signal: AbortSignal): Promise<string | undefined>; /** Ends a command that waits for the person (a pairing), as Ctrl+C does. */ signal?: AbortSignal; /** The width of the terminal; 80 when nothing says it. */ columns?: number; /** Opens or fronts the Vault app; replaced by tests. */ openApp?(app: string): Promise<boolean>; /** The clipboard of `vault copy` and how long a value stays in it; replaced by tests. */ clipboard?(): { copy(value: string): Promise<void>; close(): Promise<void> }; clipboardMs?: number; isTTY(): boolean; ask(label: string): Promise<string>; write(text: string): void; error(text: string): void; out(text: string): void; err(text: string): void };
const terminal: CliIO = { isTTY: () => !!process.stdin.isTTY, ask: hiddenPrompt, line: readPastedLine, write: text => process.stdout.write(`${text}\n`), error: text => process.stderr.write(`${text}\n`), out: text => process.stdout.write(text), err: text => process.stderr.write(text) };
/** Starting the app while it is open brings its window to the front; while it is closed, opens it. It is given no power: the person answers there. */
async function openApp(app: string): Promise<boolean> {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  try { const child = spawn(app, [], { cwd: dirname(app), env, shell: false, detached: true, windowsHide: false, stdio: "ignore" }); await once(child, "spawn"); child.unref(); return true; }
  catch { return false; }
}
// Options whose next word is their value, so that a value of "-h" is not taken for a question about the command.
const VALUED = new Set(["--label", "--note", "--title", "--field", "--secret", "--generate", "--apps", "--agent", "--project", "--batch", "--from", "--prefer", "--kit", "--app", "--kind", "--length", "--api", "--site", "--attach", "--file"]);
/** The help, which never connects, starts the service or asks anything; nothing when the words do not ask for it. After "--" they belong to the command. */
function helpFor(args: string[], io: CliIO): number | undefined {
  const cut = args.indexOf("--"), head = cut < 0 ? args : args.slice(0, cut);
  const flag = head.some((word, i) => (word === "--help" || word === "-h") && !VALUED.has(head[i - 1]));
  if (!flag && head[0] !== "help") return undefined;
  const words = head.filter(word => !word.startsWith("-")); if (words[0] === "help" && !(words.length === 1 && flag)) words.shift();
  const width = io.columns ?? process.stdout.columns ?? 80;
  if (head.includes("--all") && !words.length) { io.write(usage()); return 0; }
  if (!words.length) { io.write(shortHelp(width)); return 0; }
  const found = (words.length === 1 || words[1] === undefined ? groupHelp(words[0], width) : undefined) ?? commandHelp(words.slice(0, 2).join(" "), width) ?? commandHelp(words[0], width);
  if (found === undefined) { io.error(unknownCommand(words[0])); return 2; }
  io.write(found); return 0;
}
async function confirmValues(io: CliIO) {
  if (!io.isTTY()) throw new VaultClientError("terminal_required");
  const answer = await io.ask(copy("Allow this command to read a value? (y/n): ", "¿Permitir que este comando lea un valor? (s/n): "));
  if (!yes(answer)) throw new VaultClientError("cancelled");
}
async function confirmedPassword(io: CliIO, backup = false) {
  const prompt = backup ? copy("New backup password (15 to 128 characters): ", "Contraseña nueva para la copia (15 a 128 caracteres): ") : copy("New master password (15 to 128 characters): ", "Contraseña maestra nueva (15 a 128 caracteres): ");
  const password = await io.ask(prompt);
  if (password.length < 15 || password.length > 128 || password !== await io.ask(copy("Confirm password: ", "Repetir la contraseña: "))) throw new VaultClientError("invalid"); return password;
}
async function kit(filename: string, operation: () => Promise<{ recovery: string }>) {
  if (!filename.toLowerCase().endsWith(".txt")) throw new VaultClientError("invalid");
  const file = await open(resolve(filename), "wx", 0o600); let saved = false;
  try {
    const result = await operation();
    await file.writeFile(recoveryKit(result.recovery)); await file.sync(); saved = true;
  } finally { await file.close(); if (!saved) await rm(resolve(filename), { force: true }); }
}
/** `vault settings set hello on|off`: on takes the master password (typed here); off takes the person's proof, as the service asks. */
async function setHello(api: Client, io: CliIO, value: string) {
  if (value !== "on" && value !== "off") throw new VaultClientError("invalid");
  // Windows Hello is neither offered nor named elsewhere.
  if (!windows) { if (value === "on") throw new VaultClientError("hello_unavailable"); io.write(copy("Only the master password unlocks Vault on this device.", "En este dispositivo, Vault solo se desbloquea con la contraseña maestra.")); return; }
  const hello = (await api.status()).hello;
  if (value === "on") {
    if (!hello?.available) throw new VaultClientError("hello_unavailable");
    if (hello.enabled) { io.write(copy("Windows Hello already unlocks Vault.", "Windows Hello ya desbloquea Vault.")); return; }
    await api.hello.enable(await io.ask(copy("Master password: ", "Contraseña maestra: ")));
    io.write(copy("Windows Hello now unlocks Vault.", "Ahora Windows Hello desbloquea Vault."));
  } else {
    if (!hello?.enabled) { io.write(copy("Windows Hello does not unlock Vault now.", "Windows Hello no desbloquea Vault ahora.")); return; }
    await proven(io, proof => api.hello.disable(proof));
    io.write(copy("Windows Hello no longer unlocks Vault. The master password is needed to unlock it.", "Windows Hello ya no desbloquea Vault. Para desbloquearlo hace falta la contraseña maestra."));
  }
}
/**
 * `vault settings set approve [<device>|phones] <minutes>`, `set requests <minutes>` and `set allow <minutes>`. The service says when a change lasts longer than before and asks
 * the person's proof for it; "never" is warned about and takes the master password itself.
 */
async function setTiming(api: Client, io: CliIO, key: "approve" | "requests" | "allow", words: string[]) {
  const view = await api.settings.get(), [target, value] = words.length === 2 ? words : [undefined, words[0]], phones = target === "phones";
  const minutes = minutesTyped(value, phones);
  // Refused before anything travels: NaN would arrive as null, which is never.
  if (Number.isNaN(minutes)) throw new VaultClientError("invalid");
  let before: unknown, send: (proof?: ExportProof) => Promise<unknown>;
  if (key === "requests" || key === "allow") {
    const stored = key === "requests" ? "requestMinutes" : "allowMinutes";
    if (target !== undefined) throw new VaultClientError("invalid");
    before = view[stored]; send = proof => api.settings.set({ ...choicesOf(view), [stored]: minutes as never }, proof);
  } else if (phones) {
    before = view.phoneMinutes; send = proof => api.settings.set({ ...choicesOf(view), phoneMinutes: minutes }, proof);
  } else {
    const wanted = target?.toLowerCase();
    const found = view.computers.filter(row => wanted === undefined ? row.own : row.id === wanted || row.name.toLowerCase() === wanted);
    if (found.length !== 1) throw new VaultClientError(found.length ? "ambiguous" : "computer_not_found");
    const computer = found[0]; before = computer.approveMinutes;
    send = proof => api.settings.setComputer(computer.id, minutes as never, proof);
  }
  const inheritsNever = minutes === "computer" && before !== "computer" && view.computers.some(row => row.approveMinutes === null);
  if ((minutes === null || inheritsNever) && before !== null) {
    if (!io.isTTY()) throw new VaultClientError("terminal_required");
    io.write(neverWarning());
    const masterPassword = await io.ask(copy("Master password: ", "Contraseña maestra: "));
    try { await send({ masterPassword }); }
    catch (error) { if (error instanceof VaultClientError && error.code === "locked") throw new VaultClientError("not_verified"); throw error; }
  } else {
    try { await send(); }
    catch (error) { if (!(error instanceof VaultClientError && error.code === "proof_required")) throw error; await proven(io, send); }
  }
  io.write(copy(`The setting ${visible(words.length === 2 ? `${key} ${target}` : key)} is now ${visible(value)}.`, `El ajuste ${visible(words.length === 2 ? `${key} ${target}` : key)} ahora es ${visible(value)}.`));
}
/** The id of the entry named by its id or title; with several of that title, they are listed so that the id can be used. */
async function entryNamed(api: Client, io: CliIO, ref: string): Promise<string> {
  try { return (await findEntry(api, ref)).entry.id; }
  catch (error) {
    if (error instanceof VaultClientError && error.code === "ambiguous")
      for (const { entry } of (await api.entries.list()).filter(row => row.entry.title.toLowerCase() === ref.toLowerCase())) io.error(`${entry.id} | ${visible(entry.title)}`);
    throw error;
  }
}
export async function main(args = process.argv.slice(2), io: CliIO = terminal): Promise<number> {
  const home = resolveHome(); let api: Client | undefined;
  // The browser extension's side, reached before anything is read, printed or asked; neither command is in the help.
  if (args[0] === "browser-host") return runBrowserHost(args.slice(1));
  if (args.length === 1 && args[0] === "browser-clip") return browserClip(home, process.stdin, copied => { process.stdout.on("error", () => {}); process.stdout.write(copied ? "1" : "0"); });
  // The language of Vault's settings, when the person chose one, rules every word this command prints; else the system's does.
  useLanguage(chosenLanguage(home));
  try {
    if (args.length === 1 && ["--version", "-v", "version"].includes(args[0])) { io.write(`Vault ${versionLabel(await installedVersion())}`); return 0; }
    if (args.length === 2 && args[0] === "local" && ["help", "--help"].includes(args[1])) { io.write(localHelp()); return 0; }
    const helped = helpFor(args, io); if (helped !== undefined) return helped;
    // --terminal keeps the password and approval prompts in this terminal even when the Vault app is installed; after "--" it belongs to the command.
    const cut = args.indexOf("--"), head = cut < 0 ? args : args.slice(0, cut), flagged = head.filter(arg => arg === "--terminal").length;
    if (flagged > 1) throw new VaultClientError("invalid");
    if (flagged) args = [...head.filter(arg => arg !== "--terminal"), ...args.slice(head.length)];
    // `vault` alone in a person's terminal opens the full-screen view; anywhere else it prints the help as before.
    if (args.length === 0 && !flagged && io === terminal && io.isTTY() && process.stdout.isTTY) {
      api = await connect({ home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" } }); await browse(api, installedApp(home) !== undefined); return 0;
    }
    // Vault's Windows passkey provider talks to Vault through this hidden command, one JSON line each way; it is not in the help.
    if (args.length === 1 && args[0] === "passkey-bridge" && !flagged) {
      api = await connect({ home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" } }); return await passkeyBridge(api, process.stdin, line => { process.stdout.write(`${line}\n`); }, installedApp(home) !== undefined);
    }
    const [command = "help", sub, third] = args;
    if (flagged && ["signing", "sign", "ask"].includes(command)) { io.error("invalid"); return SIGNING_EXITS.invalid; }
    if (flagged && !["unlock", "approve", "get", "import", "export", "restore", "run", "sync", "local", "phones", "add", "edit", "rm", "list", "ssh", "file", "erase", "keys", "copy"].includes(command)) throw new VaultClientError("invalid");
    // `vault` alone outside a terminal prints everything, as before.
    if (args.length === 0) { io.write(usage()); return 0; }
    if (command === "serve" && args.length === 1) { await serve(); return 0; }
    if (command === "dev-install" && args.length === 1) {
      prepareHome(home); await atomicJson(join(home, "install.json"), { version: 1, command: process.execPath, args: [fileURLToPath(new URL(`../../service/src/main${extname(import.meta.url)}`, import.meta.url))], ...process.platform === "win32" ? { helper: fileURLToPath(new URL("../../helper/bin/vault-helper.exe", import.meta.url)) } : {} });
      const manual = await installLauncher(home, fileURLToPath(import.meta.url));
      await browserAccess(home, process.execPath, fileURLToPath(import.meta.url), line => io.error(line));
      io.write(manual ? copy(`Development installation saved. Add ${manual} to PATH to use vault.`, `Se guardó la instalación de desarrollo. Para usar vault, agregar ${manual} al PATH.`) : copy("Development installation saved. Open a new terminal to use vault.", "Se guardó la instalación de desarrollo. vault ya se puede usar en una terminal nueva.")); return 0;
    }
    if (command === "install" && (args.length === 1 || args.length === 3 && sub === "--app")) {
      const place = layout(); if (!place) throw new VaultClientError("not_packaged");
      const manual = await install(home, place, args.length === 3 ? appFile(third) : undefined, line => io.error(line));
      io.write(manual ? copy(`Vault is installed. Add ${manual} to PATH to use vault.`, `Vault quedó instalado. Para usar vault, agregar ${manual} al PATH.`) : copy("Vault is installed. Open a new terminal to use vault.", "Vault quedó instalado. vault ya se puede usar en una terminal nueva.")); return 0;
    }
    if (command === "uninstall" && (args.length === 1 || args.length === 2 && sub === "--remove-data")) {
      const wipe = args.length === 2, word = copy("DELETE", "BORRAR");
      if (wipe && !io.isTTY()) throw new VaultClientError("terminal_required");
      if (wipe && (await io.ask(copy(`This deletes ${visible(home)}, with your vault and all its data, for good. Type ${word} to continue: `, `Esto borra ${visible(home)}, con la bóveda y todos sus datos, para siempre. Para seguir, escribir ${word}: `))).trim() !== word) throw new VaultClientError("cancelled");
      const manual = await uninstall(home, wipe);
      io.write(wipe ? copy("Vault is uninstalled and its data deleted.", "Se desinstaló Vault y se borraron sus datos.") : copy("Vault is uninstalled. Your data was kept.", "Se desinstaló Vault. Se conservaron los datos."));
      if (manual) io.write(copy(`Remove ${manual} from PATH if you added it.`, `Si ${manual} está en el PATH, quitarlo de ahí.`)); return 0;
    }
    // Off Windows the system can end the service when the person logs out. An installed copy then starts it again and says that Vault is locked, which it is.
    if (command === "status" && args.length === 1 && !await findService(home) && (windows || !existsSync(join(home, "install.json")))) { io.write(copy("Vault is stopped.", "Vault está detenido.")); return 0; }
    // An agent may not open an unlock prompt itself, so the unlock is asked in the name of this command line, as `vault unlock` does.
    const unlockForAgent = async (agent: boolean, reason: readonly [string, string]) => {
      const person = await connect({ home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" } });
      try { await unlocked(person, io, agent || installedApp(home) !== undefined, copy(...reason), !windows && installedApp(home) === undefined, true); } finally { await person.close().catch(() => undefined); }
    };
    // An agent that was never allowed waits on its card in Vault; it says so once.
    const callerApp = (agent?: string): Parameters<typeof connect>[0] => {
      if (!agent) return { home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" } };
      const name = agentName(agent);
      return { home, app: { id: agent, name, kind: "agent" }, onAccess: () => io.error(copy(`Waiting for Vault to allow ${visible(name)}.`, `Esperando que Vault permita a ${visible(name)}.`)) };
    };
    // A caller of the signing commands reads one fixed word on the last line, never the help, so a malformed one answers `invalid` too.
    let signing: ReturnType<typeof signingCommand>;
    try { signing = signingCommand(args, appIdPattern); if (!signing && command === "signing" || signing && flagged) throw new VaultClientError("invalid"); }
    catch { io.error("invalid"); return SIGNING_EXITS.invalid; }
    if (signing) {
      // Without a terminal, or when named, the caller is an agent; a person's terminal opens Vault in its window first when it needs to.
      const agent = signing.agent !== undefined || !io.isTTY() ? signing.agent ?? "agent" : undefined;
      try {
        api = await connect(callerApp(agent));
        if (!agent && signing.action === "public") await unlocked(api, io, installedApp(home) !== undefined, "vault signing", false, true, true);
        return await runSigning(api, io, signing, io.input ?? (() => readInput(process.stdin)), !windows && installedApp(home) === undefined, agent ? () => unlockForAgent(true, PUBLIC_UNLOCK_REASON) : undefined);
      } catch (error) {
        const code = error instanceof VaultClientError ? error.code : "failure";
        const shown = (SIGNING_CODES as readonly string[]).includes(code) ? code : code === "cancelled" ? "denied" : code === "unlock_expired" ? "expired" : ["not_installed", "invalid_install", "closed"].includes(code) ? "unavailable" : "failed";
        io.error(shown); return SIGNING_EXITS[shown] ?? 1;
      }
    }
    // `vault ask` answers like the signing commands: one fixed word on standard error and an exit code the caller reads.
    let asking: ReturnType<typeof askCommand>;
    try { asking = askCommand(args, appIdPattern); }
    catch { io.error("invalid"); return SIGNING_EXITS.invalid; }
    if (asking) {
      const agent = asking.agent !== undefined || !io.isTTY() ? asking.agent ?? "agent" : undefined;
      try {
        api = await connect(callerApp(agent));
        return await runAsk(api, io, asking, () => unlockForAgent(!!agent, ASK_UNLOCK_REASON), !windows && installedApp(home) === undefined);
      } catch (error) { const shown = askFailure(error); io.error(shown); return SIGNING_EXITS[shown] ?? 1; }
    }
    // The commands that do what the app does: each asks for the master password or Windows Hello itself (hidden, in this terminal) before it grants power or touches the vault, and the service asks again.
    // A person who mistyped hears it before anything is started or asked.
    if (io.isTTY() && diagnose(args, formOf)) throw new VaultClientError("invalid");
    if (command === "generate") { generateCommand(args.slice(1), line => io.write(line)); return 0; }
    if (command === "update") { if (args.length !== 1) throw new VaultClientError("invalid"); return await runUpdate(io); }
    if (["phones", "add", "edit", "rm", "list", "ssh", "file", "erase"].includes(command)) {
      const rest = args.slice(1), viaApp = !flagged && installedApp(home) !== undefined;
      if (command === "phones" && !(rest.length === 0 || rest.length === 1 && rest[0] === "pair" || rest.length === 2 && rest[0] === "remove" || rest.length === 3 && rest[0] === "rename" || rest[0] === "unlock" && (rest.length === 2 || rest.length === 3 && rest[2] === "off")) || command === "file" && rest[0] !== "get" || command === "erase" && rest.length) throw new VaultClientError("invalid");
      const noAgent = command === "ssh" ? sshWithoutAgent(io, rest) : undefined;
      if (noAgent !== undefined) return noAgent;
      api = await connect({ home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" } });
      if (command !== "erase" && !(command === "ssh" && rest[0] === "status")) await unlocked(api, io, viaApp, `vault ${command}`);
      if (command === "phones") { if (rest[0] === "pair") return await pairPhone(api, io, io.signal); if (rest[0] === "remove") await removePhone(api, io, rest[1]); else if (rest[0] === "rename") await renamePhone(api, io, rest[1], rest[2]); else if (rest[0] === "unlock") await unlockPhone(api, io, rest[1], rest.length === 2); else await listPhones(api, io); return 0; }
      if (command === "add") return await addEntry(api, io, rest);
      if (command === "edit") return await editEntry(api, io, rest);
      if (command === "rm") return await removeEntry(api, io, rest);
      if (command === "list") return await listEntries(api, io, rest);
      if (command === "ssh") return await runSsh(api, io, rest);
      if (command === "file") return await getFile(api, io, rest.slice(1));
      return await runErase(api, io);
    }
    const options = command === "run" ? runOptions(args, appIdPattern) : undefined, dotenv = command === "import" && args.length === 6 && third === "--from" && args[3] === "dotenv" && args[4] === "--project";
    const signin = command === "sync" && sub === "signin" ? quantumUrls(args.slice(2)) : undefined;
    const SOURCES = ["auto", "1password", "bitwarden", "chrome", "edge", "firefox", "apple", "keepass", "csv"];
    const importing = command === "import" && !dotenv ? (() => { try { const found = parseFlags(args.slice(1), { values: ["--from", "--prefer"] }); return found.positional.length === 1 && (found.value["--from"] === undefined || SOURCES.includes(found.value["--from"])) && (found.value["--prefer"] === undefined || ["file", "vault"].includes(found.value["--prefer"])) ? found : undefined; } catch { return undefined; } })() : undefined;
    const syncing = command === "sync" && (["status", "now", "conflicts", "leave", "signout"].includes(sub) && args.length === 2 || ["setup", "restore", "dismiss"].includes(sub) && args.length === 3 || sub === "join" && (args.length === 3 || args.length === 4 && args[3] === "--recovery") || sub === "switch" && args.length === 3 && third === "--quantum" || !!signin), quantum = syncing && third === "--quantum";
    const local = command === "local" && (["status", "default", "retry"].includes(sub) && args.length === 2 || sub === "change" && args.length === 3 || sub === "join" && (args.length === 3 || args.length === 4 && args[3] === "--recovery")) ? sub : syncing && !quantum && ["setup", "join"].includes(sub) ? sub === "setup" ? "change" : "join" : undefined;
    const valid = local || syncing || ["status", "unlock", "lock", "approve", "approvals", "keys"].includes(command) && args.length === 1 || command === "approve" && args.length === 2 && sub === "--all" || ["create", "recover"].includes(command) && args.length === 3 && sub === "--kit" || command === "apps" && (args.length === 1 || args.length === 3 && ["allow", "revoke"].includes(sub)) || command === "settings" && (args.length === 1 || args.length === 3 && sub === "approve-all" && third === "off" || args.length === 4 && sub === "set" || args.length === 5 && sub === "set" && third === "approve") || command === "password" && sub === "change" && args.length === 2 || !!options || dotenv || !!importing || command === "keys" && sub === "revoke" && args.length === 4 || ["export", "restore", "reject"].includes(command) && args.length === 2;
    const get = command === "get" && (args.length === 2 || args.length === 3 || args.length === 4 && args[3] === "--reveal");
    const copying = command === "copy" && (args.length === 2 || args.length === 3) && !args.slice(1).some(word => word.startsWith("--"));
    if (!valid && !get && !copying) throw new VaultClientError("invalid");
    // Where a command needs the person's password or approval, an installed Vault app asks in its window unless --terminal was given.
    const asks = ["unlock", "approve", "get", "copy", "import", "export", "restore", "run", "keys"].includes(command) || syncing && ["setup", "switch", "now", "conflicts", "restore", "dismiss"].includes(sub) || local !== undefined && ["change", "default", "retry"].includes(local);
    if (flagged && !asks) throw new VaultClientError("invalid");
    const viaApp = asks && !flagged && installedApp(home) !== undefined;
    if (command === "approve" && viaApp) {
      // With nobody at a terminal no window is brought up; the answer stays the one programs know.
      if (!io.isTTY()) { io.write(copy("Approvals happen in Vault's window.", "Las aprobaciones se hacen en la ventana de Vault.")); return 0; }
      if (!await (io.openApp ?? openApp)(installedApp(home)!)) { io.error(copy("Vault could not open its window. To answer here: vault approve --terminal.", "Vault no pudo abrir su ventana. Para responder en esta terminal: vault approve --terminal.")); return 1; }
      io.write(copy("The requests are in Vault's window.", "Los pedidos están en la ventana de Vault.")); return 0;
    }
    if (get && args.at(-1) !== "--reveal") { io.write(copy("Add --reveal to print a field value after terminal confirmation.", "Con --reveal se muestra el valor de un campo después de confirmar en la terminal.")); return 0; }
    if (get || copying) await confirmValues(io);
    if (local === "change" || local === "join") await localConsent(io);
    if (!local && syncing && ["setup", "join", "switch"].includes(sub)) {
      if (!io.isTTY()) throw new VaultClientError("terminal_required");
      io.write(copy("Encrypted copies of every entry and attachment are stored in the Cosmic account on Quantum. Quantum cannot read them. Keep the master password and the recovery kit yourself.", "Se guardan copias cifradas de cada entrada y adjunto en la cuenta Cosmic, en Quantum. Quantum no puede leerlas. Guardar la contraseña maestra y el kit de recuperación queda a cargo de cada persona."));
      if (!yes(await io.ask(copy("Continue? (y/n): ", "¿Continuar? (s/n): ")))) throw new VaultClientError("cancelled");
    }
    if ((command === "approve" || command === "approvals") && !io.isTTY()) throw new VaultClientError("terminal_required");
    // Without a terminal, or when named, the caller is an agent: it may only propose runs for a person to approve.
    const agent = options && (options.agent !== undefined || !io.isTTY()) ? options.agent ?? "agent" : undefined;
    api = await connect(callerApp(agent));
    if (command === "approvals") {
      await unlocked(api, io, false, "vault approvals");
      const { rules } = await api.approvals.always(), { approveAll } = await api.status();
      if (approveAll) io.write(approveAll.until === null ? copy("Everything until restart.", "Todo hasta reiniciar.") : copy(`Everything until ${approveAll.until}.`, `Todo hasta ${approveAll.until}.`));
      if (!rules.length && !approveAll) io.write(copy("No advance approvals.", "No hay aprobaciones por adelantado."));
      for (const rule of rules) io.write(`${rule.id} | ${visible(rule.app.name)} | ${visible(rule.title)} | ${visible(rule.detail)}`);
      return 0;
    }
    if (local) { await runLocal(api, io, local, third, args[3] === "--recovery", viaApp); return 0; }
    // With no window and no terminal nobody can be asked, and the keys answer that Vault is locked.
    if (["get", "copy", "import", "export", "restore"].includes(command) || command === "keys" && (viaApp || io.isTTY() || (await api.status()).phoneUnlock)) await unlocked(api, io, viaApp, `vault ${command}`, false, command === "keys", command === "keys");
    if (syncing) {
      const service = api;
      // Signing in or out rewrites where this vault goes; with no vault yet (a computer about to join) there is nothing to prove against.
      const guarded = async <T>(work: (proof?: ExportProof) => Promise<T>) => (await service.status()).created ? proven(io, work) : work();
      if (["setup", "switch", "now", "conflicts", "restore", "dismiss"].includes(sub)) await unlocked(service, io, viaApp, "vault sync");
      const finishSync = async (work: () => Promise<unknown>) => {
        try { await work(); return true; }
        catch (error) {
          if (!(error instanceof VaultClientError) || error.code !== "sync_acceptance_required" || !io.isTTY()) throw error;
          const started = await service.sync.quantum.acceptance(), destination = `${new URL(started.url).origin}${spanish() ? "/es/" : "/"}`;
          io.write(destination); openQuantum(destination);
          const controller = new AbortController(), onStop = () => { controller.abort(); void service.sync.quantum.cancelAcceptance(started.id).catch(() => undefined); };
          process.on("SIGINT", onStop);
          try {
            for (;;) {
              if (controller.signal.aborted) throw new VaultClientError("cancelled");
              const result = await service.sync.quantum.poll(started.id, controller.signal);
              if (controller.signal.aborted) throw new VaultClientError("cancelled");
              if ("account" in result) break;
            }
          } finally { process.off("SIGINT", onStop); }
          await service.sync.status();
          io.write(copy("The saved blockers are cleared. Retry the original command.", "Los bloqueos guardados se resolvieron. Hay que volver a intentar el comando original."));
          return false;
        }
      };
      if (sub === "status") {
        const account = await api.account.status();
        io.write(account.sync ? copy("Cosmic sync is on.", "La sincronización de Cosmic está activa.") : copy("Cosmic sync is off.", "La sincronización de Cosmic está desactivada."));
        io.write(copy(`Origin: ${account.sync ? "quantum" : "-"}`, `Origen: ${account.sync ? "quantum" : "-"}`));
        io.write(copy(`Account: ${visible(account.email ?? "-")}`, `Cuenta: ${visible(account.email ?? "-")}`));
        const storage = account.storage ? `${account.storage.used} / ${account.storage.pool ?? copy("unlimited", "sin límite")} bytes` : "-";
        io.write(copy(`Storage: ${storage}`, `Almacenamiento: ${storage}`));
        if (account.storageStale) io.write(copy("Storage is from the last successful check.", "El almacenamiento corresponde a la última comprobación correcta."));
        if (account.signedIn || account.sync) io.write(copy(`Managed sync: ${account.managedSync === true ? "allowed" : account.managedSync === false ? "plan required" : "unknown"}.`, `Sincronización administrada: ${account.managedSync === true ? "permitida" : account.managedSync === false ? "requiere un plan" : "sin confirmar"}.`));
        if (account.signedIn) for (const policy of (await api.sync.status()).missingPolicies ?? []) io.write(copy(`Acceptance required: ${visible(policy.id)} (${visible(policy.version)}). Review: ${visible(policy.url)}`, `Aceptación requerida: ${visible(policy.id)} (${visible(policy.version)}). Revisar: ${visible(policy.url)}`));
        io.write(copy(`Last synced: ${account.lastSynced ?? "-"}`, `Última sincronización: ${account.lastSynced ?? "-"}`));
        io.write(copy(`Devices: ${account.computers}. Pending changes: ${account.pending}. Conflicts: ${account.conflicts}.`, `Dispositivos: ${account.computers}. Cambios pendientes: ${account.pending}. Conflictos: ${account.conflicts}.`));
        if (account.problem) io.write(messages[account.problem] ? copy(...messages[account.problem]) : visible(account.problem));
      } else if (sub === "signin") { const result = await guarded(proof => service.sync.quantum.signIn(signin!.api, signin!.site, proof)); io.write(result.url); openQuantum(result.url); const { account } = await waitForSignIn(io, result.url, () => service.sync.quantum.wait(result.id)); io.write(copy(`Signed in as ${visible(account)}.`, `Se inició sesión como ${visible(account)}.`)); }
      else if (sub === "signout") { await guarded(proof => service.sync.quantum.signOut(proof)); io.write(copy("Signed out of Quantum.", "Se cerró la sesión en Quantum.")); }
      else if (sub === "setup") { if (!await finishSync(() => proven(io, proof => service.sync.setupQuantum(proof)))) return 1; io.write(copy("Sync configured.", "Se configuró la sincronización.")); }
      else if (sub === "join") { const recovery = args[3] === "--recovery", secret = await io.ask(copy(recovery ? "Recovery key: " : "Master password: ", recovery ? "Clave de recuperación: " : "Contraseña maestra: ")), credentials = recovery ? { recovery: secret } : { password: secret }; if (!await finishSync(() => service.sync.joinQuantum(credentials))) return 1; io.write(copy("This device joined Vault.", "Este dispositivo se unió a Vault.")); }
      else if (sub === "switch") { if (!await finishSync(() => proven(io, proof => service.sync.switchToQuantum(proof)))) return 1; io.write(copy("Sync switched to Quantum.", "Se cambió la sincronización a Quantum.")); }
      else if (sub === "now") { if (!await finishSync(() => service.sync.now())) return 1; io.write(copy("Sync finished. This device is up to date.", "Terminó la sincronización. Este dispositivo está al día.")); }
      else if (sub === "conflicts") { const conflicts = await api.sync.conflicts(); if (!conflicts.length) io.write(copy("No conflicts.", "No hay conflictos.")); for (const row of conflicts) io.write(`${row.id} | ${row.kind ?? copy("envelope", "bóveda")} | ${visible(row.title)} | ${row.deviceId} | ${row.time}${row.deleted ? copy(" | deleted", " | eliminada") : ""}`); }
      else if (sub === "restore") { await proven(io, proof => service.sync.restore(third, proof)); io.write(copy("The saved version was restored as a new change.", "Se restauró la versión guardada como un cambio nuevo.")); }
      else if (sub === "dismiss") { await proven(io, proof => service.sync.dismiss(third, proof)); io.write(copy("The saved version was dismissed.", "Se descartó la versión guardada.")); }
      else {
        if (!(await api.account.status()).sync) { io.write(copy("Cosmic sync is off. To return Local to the Vault home, run vault local default.", "La sincronización de Cosmic está desactivada. Para usar la carpeta predeterminada, ejecutar vault local default.")); return 0; }
        if (!io.isTTY()) throw new VaultClientError("terminal_required");
        const removeCopies = yes(await io.ask(copy("Remove this device's copies from Cosmic? (y/n): ", "¿Quitar las copias de este dispositivo de Cosmic? (s/n): ")));
        await proven(io, proof => api!.account.disconnect({ removeCopies, signOut: false }, proof)); io.write(copy("Cosmic sync disconnected.", "Se desconectó la sincronización de Cosmic."));
      }
    }
    else if (command === "password") await changePassword(api, io);
    else if (command === "status") { const status = await api.status(); io.write(copy(`Vault is ${status.created ? status.unlocked ? "unlocked" : "locked" : "not created"}.`, `Vault está ${status.created ? status.unlocked ? "desbloqueado" : "bloqueado" : "sin crear"}.`)); }
    else if (command === "create") {
      const password = await confirmedPassword(io); await kit(third, () => api!.create(password)); io.write(copy("Vault created. Recovery kit saved.", "Se creó Vault y se guardó el kit de recuperación."));
    } else if (command === "recover") {
      const recovery = await io.ask(copy("Recovery key: ", "Clave de recuperación: ")), password = await confirmedPassword(io);
      await kit(third, () => api!.recover(recovery, password)); io.write(copy("Master password replaced. New recovery kit saved.", "Se reemplazó la contraseña maestra y se guardó un kit nuevo."));
    } else if (command === "unlock") { if (viaApp) await unlocked(api, io, true, "vault unlock"); else await api.unlock(await io.ask(copy("Master password: ", "Contraseña maestra: "))); io.write(copy("Vault unlocked.", "Vault desbloqueado.")); }
    else if (command === "lock") { await api.lock(); io.write(copy("Vault locked.", "Vault bloqueado.")); }
    else if (command === "apps") {
      // Allowing an app gives it the person's vault, so it takes the person's own proof, typed here; an agent cannot give it.
      if (sub === "allow") { const app = third; await proven(io, proof => api!.apps.allow(app, proof)); } else if (sub === "revoke") await api.apps.revoke(third);
      else for (const app of await api.apps.list()) io.write(`${app.id} | ${copy(app.status, ({ granted: "autorizada", pending: "pendiente", revoked: "revocada" })[app.status])} | ${app.kinds.join(",")}${app.permissions.length ? ` | ${app.permissions.join(",")}` : ""}`);
      if (sub === "allow") io.write(copy(`${visible(third)} can now use Vault.`, `${visible(third)} ya puede usar Vault.`));
      else if (sub === "revoke") io.write(copy(`${visible(third)} can no longer use Vault.`, `${visible(third)} ya no puede usar Vault.`));
    } else if (command === "keys" && sub === "revoke") {
      const row = await findEntry(api, third); await api.keys.revoke(args[3], row.entry.id);
      io.write(copy(`${visible(args[3])} can no longer read the key "${visible(row.entry.title)}".`, `${visible(args[3])} ya no puede leer la clave "${visible(row.entry.title)}".`));
    } else if (command === "keys") {
      const entries = (await api.entries.list()).filter(row => row.entry.kind === "apikey" || keyApps(row.entry).length > 0);
      if (!entries.length) io.write(copy("No API keys.", "No hay claves de API."));
      for (const { entry } of entries) io.write(`${visible(entry.title)} | ${visible(keyApps(entry).join(", ") || "-")}`);
    } else if (command === "settings") {
      if (sub === "set" && third === "hello") await setHello(api, io, args[3]);
      else if (sub === "set" && (third === "approve" || third === "requests" || third === "allow")) await setTiming(api, io, third, args.slice(3));
      else if (sub === "approve-all") { await api.approvals.stop(); io.write(copy("Requests are asked again from now on.", "Desde ahora se vuelve a preguntar por cada pedido.")); }
      else if (sub === "set") { const before = choicesOf(await api.settings.get()), next = withSetting(before, third, args[3]); if (weakens(before, next)) await proven(io, proof => api!.settings.set(next, proof)); else await api.settings.set(next); io.write(copy(`The setting ${visible(third)} is now ${visible(args[3])}.`, `El ajuste ${visible(third)} ahora es ${visible(args[3])}.`)); }
      else { const view = await api.settings.get(), status = await api.status(); for (const line of settingLines(view, status.hello, visible, status.approveAll)) io.write(line); }
    } else if (command === "run") return await run(api, io, options!, agent, viaApp);
    else if (command === "approve") return await approve(api, io, sub === "--all");
    else if (command === "reject") { await api.runs.reject(sub); io.write(copy("Request rejected. Nothing ran.", "Pedido rechazado. No se ejecutó nada.")); }
    else if (command === "copy") {
      const found = await entryNamed(api, io, sub), row = await api.entries.get(found), entry = row.entry, family = familyOf(entry.kind);
      // The main value of each family: the password or key, the card number, the public half of a key, the text of a note.
      const id = third ?? (family === "key" ? secretId(entry.kind) : family === "card" ? "number" : family === "note" ? "@note" : "publicKey");
      const field = entry.fields.find(item => item.id === id);
      if (!field && !(id === "@note" || id === "note" && family === "note")) throw new VaultClientError("not_found");
      const value = !field ? (await revealValue(api, io, found, "@note")).value : secretField(entry, field) ? (await revealValue(api, io, found, id)).value : field.value;
      if (!value) throw new VaultClientError("not_found");
      await copyValue(io, value, visible(entry.title));
    }
    else if (command === "get") {
      const found = await entryNamed(api, io, sub), name = third === "--reveal" ? "password" : third, row = await api.entries.get(found), field = row.entry.fields.find(field => field.id === name);
      // A secure note's text is withheld like any secret; "vault get <note> --reveal" (or the name "note") asks for it with the same proof.
      const secureNote = familyOf(row.entry.kind) === "note";
      if (!field && (name === "note" || third === "--reveal" && secureNote)) {
        if (secureNote) io.write((await revealValue(api, io, found, "@note")).value);
        else if (row.entry.note) io.write(row.entry.note); else throw new VaultClientError("not_found");
        return 0;
      }
      if (!field) throw new VaultClientError("not_found");
      // The service withholds secret values from the console: they come only after Windows Hello or the master password.
      io.write(secretField(row.entry, field) ? (await revealValue(api, io, found, name)).value : field.value);
    }
    else if (dotenv) {
      const file = resolve(sub), text = await readCapped(file), counts = await proven(io, proof => api!.importEnv(args[5], text, proof)), shown = visible(file);
      io.write(copy(`Saved in ${visible(args[5])}: ${counts.added} new, ${counts.replaced} changed, ${counts.unchanged} the same, ${counts.kept} kept from before; ${counts.skipped} lines skipped.`, `Guardado en ${visible(args[5])}: ${counts.added} nuevas, ${counts.replaced} cambiadas, ${counts.unchanged} iguales, ${counts.kept} que ya estaban; ${counts.skipped} líneas omitidas.`));
      // The file is deleted only on the person's answer; without a terminal there is nobody to ask.
      const answer = io.isTTY() ? await io.ask(copy(`Delete ${shown} now? It holds the values in plain text. (y/n): `, `¿Borrar ${shown} ahora? Tiene las variables en texto plano. (s/n): `)) : "";
      if (yes(answer)) { await rm(file); io.write(copy(`${shown} was deleted.`, `Se borró ${shown}.`)); }
      else io.write(copy(`${shown} was kept. It holds the values in plain text.`, `Se dejó ${shown}. Tiene las variables en texto plano.`));
    }
    else if (command === "import") await runImport(api, io, resolve(importing!.positional[0]), (importing!.value["--from"] ?? "auto") as ImportSource, importing!.value["--prefer"] === "file" ? "replace" : "keep");
    else if (command === "export") {
      // The service asks every backup for the master password, as the window asks for it or Windows Hello.
      const masterPassword = await io.ask(copy("Master password: ", "Contraseña maestra: "));
      await api.exportToFile(await confirmedPassword(io, true), resolve(sub), { proof: { masterPassword } });
      io.write(copy("Encrypted backup saved.", "Se guardó la copia cifrada."));
    } else if (command === "restore") {
      const file = resolve(sub); let header: Backup | BackupHeader;
      try { header = JSON.parse(await readFirstLine(file)); } catch { header = JSON.parse(await readCapped(file)); }
      if (!header || header.format !== "vault-backup" || ![1, 2].includes(header.version)) throw new VaultClientError("invalid");
      const backup = header.version === 1 ? JSON.parse(await readCapped(file)) as Backup : undefined, password = await io.ask(copy("Backup password: ", "Contraseña de la copia: "));
      const counts = await proven(io, proof => backup ? api!.restore(backup, password, proof) : api!.restoreFromFile(file, password, proof));
      io.write(copy(`Restored: ${counts.imported}; duplicates: ${counts.duplicates}.`, `Restaurados: ${counts.imported}; duplicados: ${counts.duplicates}.`));
    }
    return 0;
  } catch (error) {
    const code = error instanceof VaultClientError ? error.code : "failure"; if (process.env.VAULT_CLI_DEBUG && !messages[code]) console.error(code, error);
    if (code === "clipboard") return 1; // said where it failed
    // A person at a terminal is told what is wrong with what was typed; a program reads the line it always read.
    const wrong = code === "invalid" && io.isTTY() ? diagnose(args, formOf) : undefined;
    if (wrong) { io.error(wrong); return 2; }
    if (args[0] === "phones" && args[1] === "rename") {
      if (code === "not_found") { io.error(copy("No paired device has that id.", "No hay un dispositivo vinculado con ese id.")); return 1; }
      if (code === "invalid") { io.error(copy("Use a name of 1 to 40 characters without hidden characters.", "Usar un nombre de 1 a 40 caracteres sin caracteres invisibles.")); return 2; }
    }
    const message = args[0] === "export" && code === "local_inside_home"
      ? copy("Choose a backup destination outside the Vault data folders.", "Elegir un destino para la copia fuera de las carpetas de datos de Vault.")
      : copy(...messages[code] ?? ["Vault could not complete the operation.", "Vault no pudo completar la operación."]);
    io.error(code === "vault_full" && error instanceof VaultClientError && error.fields?.entries && error.fields.limit ? fullText(error.fields) : code === "limited" && error instanceof VaultClientError && error.fields?.waiting ? copy("Too many requests are waiting for an answer. Approving or rejecting one of them makes room.", "Hay demasiados pedidos esperando respuesta. Aprobar o rechazar alguno deja lugar.") : code === "mapping_required" && error instanceof VaultClientError && error.fields?.columns ? `${message} ${copy("Columns found", "Columnas encontradas")}: ${visible(error.fields.columns)}.` : message);
    return code === "invalid" ? 2 : 1;
  }
  finally { if (api) await api.close().catch(() => undefined); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
