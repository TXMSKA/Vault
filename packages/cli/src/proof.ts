import { VaultClientError } from "../../client/src/index.ts";
import type { ExportProof } from "../../client/src/types.ts";
import { copy, windows } from "./copy.ts";
import { foregroundWindow } from "./window.ts";
import type { CliIO } from "./main.ts";
/** What the proof is asked with: the master password, or Enter for Windows Hello where there is one. */
export const proofLabel = () => windows ? copy("Master password, or press Enter to use Windows Hello: ", "Contraseña maestra, o Enter para usar Windows Hello: ") : copy("Master password: ", "Contraseña maestra: ");
/**
 * The person's own proof, asked at the moment a command grants power or touches their data: the master password typed here (hidden), or Windows Hello over this
 * window when Enter is pressed. A standing session or token is never enough: the service asks for this proof itself, so a program that runs `vault` on this account has none to give.
 * `typed` is a password already typed in this command, so a command that asks twice needs the password once.
 */
export async function proven<T>(io: CliIO, work: (proof: ExportProof) => Promise<T>, typed?: { password?: string }): Promise<T> {
  if (!io.isTTY()) throw new VaultClientError("terminal_required");
  const password = typed?.password ?? await io.ask(proofLabel());
  if (typed && password) typed.password = password;
  try { return await work(password ? { masterPassword: password } : { hwnd: await foregroundWindow() }); }
  catch (error) {
    if (!(error instanceof VaultClientError)) throw error;
    if (error.code === "locked" && password) throw new VaultClientError("not_verified");
    if (!password && ["not_found", "unavailable", "locked"].includes(error.code)) throw new VaultClientError("hello_unavailable");
    throw error;
  }
}
