import { VaultClientError } from "../../client/src/index.ts";
import type { Client } from "../../client/src/types.ts";
import { copy } from "./copy.ts";
import type { CliIO } from "./main.ts";
/**
 * Makes sure Vault is open. In the terminal that is the master password typed here; when the Vault app is installed it is an
 * unlock prompt in the app's window, and the command waits for the person to answer it there. `noWindow` says that no window can show the prompt here:
 * the person unlocks from another terminal, which ends the prompt the same way, or on a paired phone that may unlock. `byPhone` marks a command that a call without a
 * terminal can make: there nobody can type the password, so it asks the same prompt and waits for the phone.
 */
export async function unlocked(api: Client, io: CliIO, viaApp: boolean, reason?: string, noWindow = false, byPhone = false, serves = false): Promise<void> {
  const status = await api.status(); if (status.unlocked || serves && status.serving) return;
  if (!viaApp && !(byPhone && status.phoneUnlock && !io.isTTY())) { await api.unlock(await io.ask(copy("Master password: ", "Contraseña maestra: "))); return; }
  const { id } = await api.prompts.unlock(reason);
  io.error(viaApp && !noWindow ? copy("Unlock Vault in its window.", "Desbloquear Vault en su ventana.") : status.phoneUnlock ? copy("Vault is locked. Approve it on the paired phone, or run \"vault unlock\" in another terminal.", "Vault está bloqueado. Aprobarlo en el celular vinculado o ejecutar \"vault unlock\" en otra terminal.") : copy("Vault is locked. Run \"vault unlock\" in another terminal to continue.", "Vault está bloqueado. Para continuar, ejecutar \"vault unlock\" en otra terminal."));
  for (;;) {
    const { state } = await api.prompts.wait(id);
    if (state === "done") return;
    if (state !== "pending") throw new VaultClientError(state === "cancelled" ? "cancelled" : "unlock_expired");
  }
}
