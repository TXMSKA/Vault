import { VaultClientError } from "../../client/src/errors.ts";
import type { Client, LocalView } from "../../client/src/types.ts";
import type { CliIO } from "./main.ts";
import { copy, yes } from "./copy.ts";
import { visible } from "./run.ts";
import { unlocked } from "./unlock.ts";
import { proven } from "./proof.ts";

export const localHelp = () => copy(
  "Folder\n  vault local status: show the vault folder\n  vault local change <folder>: move the vault to another folder\n  vault local default: go back to the default folder\n  vault local retry: try the last folder step again\n  vault local join <folder> [--recovery]: join this computer to the vault in a folder",
  "Carpeta\n  vault local status: consultar la carpeta\n  vault local change <carpeta>: cambiar la carpeta\n  vault local default: usar la carpeta predeterminada\n  vault local retry: volver a intentar\n  vault local join <carpeta> [--recovery]: unir este dispositivo");

export const localMessages: Record<string, [string, string]> = {
  local_invalid: ["Choose a valid folder.", "Elegir una carpeta válida."],
  local_relative: ["Enter the full folder path.", "Ingresar la ruta completa de la carpeta."],
  local_unsafe: ["Vault cannot use this folder safely.", "Vault no puede usar esta carpeta de forma segura."],
  local_system: ["Choose a folder outside the system directories.", "Elegir una carpeta fuera de las carpetas del sistema."],
  local_inside_home: ["Choose the default folder or a separate location.", "Elegir la carpeta predeterminada o una ubicación independiente."],
  local_too_long: ["Choose a shorter folder path.", "Elegir una ruta de carpeta más corta."],
  local_missing: ["The selected folder or vault files are missing. Changes are not saved to the folder meanwhile.", "Falta la carpeta seleccionada o sus archivos de Vault. Mientras tanto, los cambios no se guardan en la carpeta."],
  local_offline: ["The folder is offline. Changes are not saved to it meanwhile.", "La carpeta está sin conexión. Mientras tanto, los cambios no se guardan en ella."],
  local_permission: ["Vault needs write access to this folder.", "Vault necesita permiso de escritura en esta carpeta."],
  local_changed: ["The folder or vault changed. Check its status and try again.", "La carpeta o la bóveda cambió. Consultar su estado y volver a intentar."],
  local_different_vault: ["This folder contains a different vault.", "Esta carpeta contiene otra bóveda."],
  local_multiple: ["This folder contains several vaults.", "Esta carpeta contiene varias bóvedas."],
  local_empty: ["No vault was found in this folder.", "No se encontró una bóveda en esta carpeta."],
  local_unsupported_format: ["This folder uses an unsupported vault format.", "El formato de la bóveda de esta carpeta no es compatible."],
  local_locked: ["A file is in use. Close it and try again.", "Hay un archivo en uso. Cerrarlo y volver a intentar."],
  local_incomplete: ["The folder has an incomplete vault copy.", "La carpeta tiene una copia incompleta de la bóveda."],
  local_unsupported: ["This filesystem cannot safely publish Vault files.", "Este sistema de archivos no puede publicar los archivos de Vault de forma segura."],
  local_verify: ["Vault could not verify the copy.", "Vault no pudo verificar la copia."],
  local_cleanup: ["The folder changed. Run vault local retry to finish cleaning the previous folder.", "Se cambió la carpeta. Ejecutar vault local retry para terminar de limpiar la carpeta anterior."],
  local_full: ["There is no space left for the vault copy.", "No queda espacio para la copia de la bóveda."],
  not_present: ["Connect with an active Vault session and retry.", "Conectar con una sesión activa de Vault y volver a intentar."],
};

const states: Record<LocalView["state"], [string, string]> = {
  ready: ["Ready", "Disponible"], checking: ["Checking", "Comprobando"], moving: ["Moving", "Moviendo"], missing: ["Missing", "Ausente"],
  offline: ["Offline", "Sin conexión"], permission: ["Permission", "Permisos"], changed: ["Changed", "Cambió"], incomplete: ["Incomplete", "Incompleta"], error: ["Error", "Error"],
};

export async function localConsent(io: CliIO) {
  if (!io.isTTY()) throw new VaultClientError("terminal_required");
  io.write(copy("Encrypted entries and attachments are stored in the selected folder. The strength of your master password matters if the folder is shared or backed up.", "Las entradas y los adjuntos cifrados se guardan en la carpeta elegida. La fortaleza de la contraseña maestra importa si se comparte la carpeta o se guarda una copia."));
  if (!yes(await io.ask(copy("Continue? (y/n): ", "¿Continuar? (s/n): ")))) throw new VaultClientError("cancelled");
}

export async function runLocal(api: Client, io: CliIO, action: string, path: string, recovery: boolean, viaApp: boolean) {
  if (action === "join") {
    const selected = await api.local.inspect(path, "join");
    const secret = await io.ask(recovery ? copy("Recovery key: ", "Clave de recuperación: ") : copy("Master password: ", "Contraseña maestra: "));
    await api.local.join(selected.selection, recovery ? { recovery: secret } : { password: secret });
    io.write(copy("This computer joined Vault.", "Este dispositivo se unió a Vault."));
    return;
  }
  if (action !== "status") await unlocked(api, io, viaApp, "vault local");
  let status = await api.local.status();
  if (action === "change" || action === "default") {
    const selection = action === "change" ? (await api.local.inspect(path, "move")).selection : "", revision = status.revision;
    const result = await proven(io, proof => action === "change" ? api.local.change(selection, revision, proof) : api.local.default(revision, proof));
    if (result.problem && !localMessages[result.problem]) throw new VaultClientError(result.problem);
    status = await api.local.status();
  } else if (action === "retry") status = await api.local.retry(status.revision);
  const location = status.isDefault ? copy("Default", "Predeterminada") : copy("External", "Externa");
  io.write(`${copy("Folder", "Carpeta")}: ${visible(status.path)} (${location})`);
  io.write(`${copy("State", "Estado")}: ${copy(...states[status.state])}`);
  if (action === "retry" && status.problem) throw new VaultClientError(status.problem);
  if (status.problem && localMessages[status.problem]) io.write(copy(...localMessages[status.problem]));
}
