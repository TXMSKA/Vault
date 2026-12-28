import { VaultClientError } from "../../client/src/index.ts";
import type { Client } from "../../client/src/types.ts";
import { copy } from "./copy.ts";
import type { CliIO } from "./main.ts";
/**
 * `vault password change`: the current master password and the new one typed twice, each hidden. Windows Hello is not accepted here, because the current password is what is being replaced.
 * The service re-checks every rule (length, the two copies being equal, the new one being different) and throttles wrong guesses as it does for an unlock.
 */
export async function changePassword(api: Client, io: CliIO) {
  if (!io.isTTY()) throw new VaultClientError("terminal_required");
  const current = await io.ask(copy("Current master password: ", "Contraseña maestra actual: "));
  const next = await io.ask(copy("New master password (15 to 128 characters): ", "Contraseña maestra nueva (15 a 128 caracteres): "));
  if (next.length < 15 || next.length > 128) throw new VaultClientError("invalid");
  const again = await io.ask(copy("Confirm the new password: ", "Repetir la contraseña nueva: "));
  await api.password.change(current, next, again);
  io.write(copy("The master password was changed. The recovery key stays the same.", "Se cambió la contraseña maestra. La clave de recuperación sigue siendo la misma."));
}
