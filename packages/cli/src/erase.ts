import { VaultClientError } from "../../client/src/index.ts";
import type { Client, EraseAction, EraseOperation, EraseResult } from "../../client/src/types.ts";
import { copy, yes, windows } from "./copy.ts";
import { proven } from "./proof.ts";
import { visible } from "./run.ts";
import type { CliIO } from "./main.ts";
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const RESULT = {
  folder: { default: ["The vault files were deleted.", "Se borraron los archivos de la bóveda."], erased: ["The vault folder was emptied.", "Se vació la carpeta de la bóveda."], files_remain: ["Some files remain in the vault folder.", "Quedaron archivos en la carpeta de la bóveda."], left_untouched: ["The chosen vault folder was left as it was.", "La carpeta elegida para la bóveda quedó como estaba."] },
  cosmic: { not_requested: ["The copies in Cosmic were not touched.", "No se tocaron las copias en Cosmic."], left_behind: ["The copies in Cosmic were left in place.", "Las copias en Cosmic quedaron en su lugar."], this_device_only: ["Only this device's copies were removed from Cosmic.", "Solo se quitaron de Cosmic las copias de este dispositivo."], pending: ["Cosmic is still removing the copies.", "Cosmic todavía está quitando las copias."], erased: ["The copies in Cosmic were removed.", "Se quitaron las copias en Cosmic."], empty: ["There were no copies in Cosmic.", "No había copias en Cosmic."], unconfirmed: ["Cosmic did not confirm the removal of the copies. Check the Cosmic account.", "Cosmic no confirmó que se quitaran las copias. Revisar la cuenta de Cosmic."] },
  signOut: { not_signed_in: ["This device was not signed in to Cosmic.", "Este dispositivo no tenía la sesión de Cosmic iniciada."], confirmed: ["The Cosmic session was closed.", "Se cerró la sesión de Cosmic."], unconfirmed: ["The Cosmic session may still be open. Sign out in the Cosmic account.", "Puede que la sesión de Cosmic siga abierta. Cerrarla desde la cuenta de Cosmic."] },
} as const satisfies Record<string, Record<string, readonly [string, string]>>;
// Where there is no Vault app, an erase that stopped is answered here: why it stopped and what can be done about it.
const PROBLEM = {
  folder: ["the chosen vault folder could not be read or changed", "no se pudo leer o cambiar la carpeta elegida para la bóveda"],
  cosmic: ["Cosmic could not remove the copies", "Cosmic no pudo quitar las copias"],
  erase_incomplete: ["one of its steps did not finish", "uno de sus pasos no terminó"],
} as const satisfies Record<string, readonly [string, string]>;
const ACTION: Record<EraseAction, readonly [string, string]> = {
  retry: ["try again", "reintentar"], skip: ["go on and leave the copies in Cosmic", "seguir y dejar las copias en Cosmic"],
  erase_here: ["go on and leave that folder as it is", "seguir y dejar esa carpeta como está"], cancel: ["cancel the erase", "cancelar el borrado"],
};
/** Asks what to do with an erase that stopped; nothing when the answer is not one of the numbers shown. */
async function answer(io: CliIO, operation: Extract<EraseOperation, { state: "blocked" }>): Promise<EraseAction | undefined> {
  io.write(copy(`The erase stopped: ${PROBLEM[operation.problem][0]} (${operation.code}).`, `El borrado se detuvo: ${PROBLEM[operation.problem][1]} (${operation.code}).`));
  operation.actions.forEach((action, index) => io.write(`  ${index + 1}. ${copy(...ACTION[action])}`));
  const typed = (await io.ask(copy("Number of the option, or Enter to leave it stopped: ", "Número de la opción, o Enter para dejarlo detenido: "))).trim();
  return /^[1-9]$/.test(typed) ? operation.actions[Number(typed) - 1] : undefined;
}
/** The erase this console started and that has not ended, if there is one. */
async function underWay(api: Client): Promise<EraseOperation | undefined> {
  try { const operation = await api.erase.progress(); return operation.state === "complete" || operation.state === "cancelled" ? undefined : operation; }
  catch (error) { if (error instanceof VaultClientError && error.code === "operation_missing") return undefined; throw error; }
}
/**
 * `vault erase`: what Vault holds and where, then the typed word and the person's proof, then the same erase as the app. The word and the proof are both needed, so a
 * program that runs this command cannot erase the vault; the service asks for the proof itself. `app` says that the Vault app exists here: there an erase that
 * stops is answered in it, and elsewhere in this terminal, where running the command again goes on with the erase under way.
 */
export async function runErase(api: Client, io: CliIO, wait: (ms: number) => Promise<void> = pause, app = windows): Promise<number> {
  if (!io.isTTY()) throw new VaultClientError("terminal_required");
  const already = app ? undefined : await underWay(api);
  if (already) io.write(copy("Vault is already being erased. This goes on with that erase.", "El borrado de Vault ya está en curso. Se continúa con ese borrado."));
  let operation = already ?? await begin(api, io), shown = "";
  for (;;) {
    if (operation.state === "complete") { printResult(io, operation.result); return 0; }
    if (operation.state === "cancelled") { io.write(operation.reason === "approval_expired" ? copy("The approval in Cosmic expired. Vault was not erased.", "La aprobación en Cosmic venció. No se borró Vault.") : copy("The erase was cancelled.", "Se canceló el borrado.")); return 1; }
    let action: EraseAction | undefined;
    if (operation.state === "blocked") {
      if (app) { io.write(copy(`The erase stopped at the step "${operation.phase}" (${operation.problem}). Open the Vault app to retry, skip or cancel it.`, `El borrado se detuvo en el paso "${operation.phase}" (${operation.problem}). Abrir la app de Vault para reintentar, omitir o cancelar.`)); return 1; }
      action = await answer(io, operation);
      if (!action) { io.write(copy("The erase stays stopped, and Vault cannot be used meanwhile. Run vault erase again to answer.", "El borrado queda detenido y, mientras tanto, Vault no se puede usar. Para responder, ejecutar vault erase otra vez.")); return 1; }
    }
    if (operation.state === "approval" && shown !== operation.approveUrl) { shown = operation.approveUrl; io.write(copy(`Approve removing the copies in Cosmic at: ${operation.approveUrl}`, `Para aprobar que se quiten las copias en Cosmic: ${operation.approveUrl}`)); }
    if (!action) await wait(1000);
    try { operation = action ? await api.erase.control(operation.id, action) : await api.erase.progress(operation.id); }
    catch (error) {
      if (!(error instanceof VaultClientError) || error.code !== "operation_missing") throw error;
      // The operation is gone, which alone says nothing: only a service that no longer has a vault is proof that it was erased.
      if (await api.status().then(status => status.created === false, () => false)) { io.write(copy("Vault was erased.", "Se borró Vault.")); return 0; }
      io.write(app ? copy("The result of the erase could not be confirmed. Open the Vault app or run vault status to check.", "No se pudo confirmar el resultado del borrado. Abrir la app de Vault o ejecutar vault status para comprobarlo.") : copy("The result of the erase could not be confirmed. Run vault status to check.", "No se pudo confirmar el resultado del borrado. Ejecutar vault status para comprobarlo."));
      return 1;
    }
  }
}
/** What is lost, the typed word and the proof; answers the erase the service started. */
async function begin(api: Client, io: CliIO): Promise<EraseOperation> {
  const preview = await api.erase.preview();
  io.write(windows ? copy("This erases Vault for good: every entry and attachment on this device, the recovery kit stops working, and Windows Hello is turned off.", "Esto borra Vault para siempre: todas las entradas y los adjuntos de este dispositivo, el kit de recuperación deja de servir y se desactiva Windows Hello.") : copy("This erases Vault for good: every entry and attachment on this device, and the recovery kit stops working.", "Esto borra Vault para siempre: todas las entradas y los adjuntos de este dispositivo, y el kit de recuperación deja de servir."));
  io.write(copy(`Entries: ${preview.entries === null ? "unknown while Vault is locked" : preview.entries}. Folder: ${visible(preview.local.path)}.`, `Entradas: ${preview.entries === null ? "no se sabe mientras Vault está bloqueado" : preview.entries}. Carpeta: ${visible(preview.local.path)}.`));
  if (preview.apps.length) io.write(copy(`Apps that lose access: ${preview.apps.map(app => visible(app.name)).join(", ")}.`, `Apps que pierden el acceso: ${preview.apps.map(app => visible(app.name)).join(", ")}.`));
  let removeCopies = false;
  if (preview.cosmic.sync) removeCopies = yes(await io.ask(copy(`Also remove the copies of this vault from Cosmic${preview.cosmic.email ? ` (${visible(preview.cosmic.email)})` : ""}? (y/n): `, `¿Quitar también las copias de esta bóveda de Cosmic${preview.cosmic.email ? ` (${visible(preview.cosmic.email)})` : ""}? (s/n): `)));
  if ((await io.ask(copy(`Type ${preview.word} to erase Vault for good: `, `Para borrar Vault para siempre, escribir ${preview.word}: `))).trim() !== preview.word) throw new VaultClientError("cancelled");
  return proven(io, proof => api.erase.start({ challenge: preview.challenge, word: preview.word, removeCopies }, proof));
}
function printResult(io: CliIO, result: EraseResult) {
  io.write(copy("Vault was erased.", "Se borró Vault."));
  for (const key of ["folder", "cosmic", "signOut"] as const) io.write(copy(...(RESULT[key] as Record<string, readonly [string, string]>)[result[key]]));
}
