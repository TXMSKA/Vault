import type { Client, ImportSource, ImportUnmapped } from "../../client/src/types.ts";
import { VaultClientError } from "../../client/src/index.ts";
import { copy } from "./copy.ts";
import { proven } from "./proof.ts";
import { visible } from "./run.ts";
import type { CliIO } from "./main.ts";
const WHY: Record<ImportUnmapped["reason"], [string, string]> = {
  kind: ["not a kind Vault keeps", "no es un tipo que Vault guarde"], state: ["deleted or inactive", "eliminado o inactivo"], passkey: ["passkeys cannot be imported", "las claves de acceso no se pueden importar"],
  history: ["password history is not imported", "el historial de contraseñas no se importa"], limits: ["too large for Vault", "demasiado grande para Vault"], attachment_large: ["attachment over 20 MiB", "adjunto de más de 20 MiB"],
  attachment_missing: ["attachment not found in the file", "adjunto que no está en el archivo"], attachment_room: ["no room left for the attachment", "no queda lugar para el adjunto"],
  otp: ["one-time code settings Vault cannot run, kept as fields", "ajustes de código de un solo uso que Vault no puede ejecutar, guardados como campos"],
};
/** Reads the file, keeps Vault's own entry wherever one conflicts with the file's, writes the rest and lists what was not imported. Only names are printed, never values. */
export async function runImport(api: Client, io: CliIO, path: string, source: ImportSource, prefer: "keep" | "replace" = "keep") {
  const preview = await api.importer.preview(path, source);
  // A generic CSV whose columns Vault cannot place is refused with the names of its columns, so the person can rename them.
  if (preview.columns) { await api.importer.cancel(preview.session).catch(() => undefined); throw new VaultClientError("mapping_required", { fields: { columns: preview.columns.slice(0, 30).join(", ").slice(0, 600) } }); }
  // On a conflict the file's entry never replaces Vault's unless the person said so with --prefer file.
  const result = await proven(io, proof => api.importer.commit(preview.session, { rest: prefer, items: {} }, proof)).catch(async error => { await api.importer.cancel(preview.session).catch(() => undefined); throw error; }), lost = [...preview.unmapped, ...result.unmapped];
  const conflicts = prefer === "replace" ? copy(`replaced Vault's version of ${result.replaced} conflicting with the file's`, `se reemplazó la versión de Vault en ${result.replaced} en conflicto por la del archivo`) : copy(`kept Vault's version of ${result.kept} conflicting`, `se conservó la versión de Vault en ${result.kept} en conflicto`);
  io.write(copy(`Imported: ${result.imported}; already in Vault: ${result.duplicates}; ${conflicts}; not imported: ${result.skipped + result.unmapped.length}.`, `Importados: ${result.imported}; ya estaban en Vault: ${result.duplicates}; ${conflicts}; no importados: ${result.skipped + result.unmapped.length}.`));
  for (const item of lost) io.write(`${visible(item.name)}: ${copy(...WHY[item.reason])}`);
}
