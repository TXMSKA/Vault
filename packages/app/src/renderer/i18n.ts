import { enEntries, esEntries } from "./i18n-entries.ts";
import type { EntriesDictionary } from "./i18n-entries.ts";
import { enSync, esSync } from "./i18n-sync.ts";
import { enImport, esImport } from "./i18n-import.ts";
import type { ImportDictionary } from "./i18n-import.ts";
import { enExport, esExport } from "./i18n-export.ts";
import type { ExportDictionary } from "./i18n-export.ts";
import { enErase, esErase } from "./i18n-erase.ts";
import type { EraseDictionary } from "./i18n-erase.ts";
import { enPassword, esPassword } from "./i18n-password.ts";
import type { PasswordDictionary } from "./i18n-password.ts";
import type { SyncDictionary } from "./i18n-sync.ts";
import { enRemote, esRemote } from "./i18n-remote.ts";
import type { RemoteDictionary } from "./i18n-remote.ts";
import { enManage, esManage } from "./i18n-manage.ts";
import type { ManageDictionary } from "./i18n-manage.ts";
// The words of Vault's window, in English and in Spanish, each written on its own. Spanish is impersonal: no voseo and no tuteo.
// The list, the entries, the settings and the tips have theirs in i18n-entries.ts.
export type Dictionary = EntriesDictionary & SyncDictionary & ImportDictionary & ExportDictionary & EraseDictionary & RemoteDictionary & ManageDictionary & PasswordDictionary & {
  // The title bar
  lock: string; menu: string; minimize: string; maximize: string; restore: string; close: string;
  // Shared
  back: string; cancel: string; reveal: string; hide: string; masterPassword: string; repeatIt: string; passwordRange: string; passwordShort: string; passwordMismatch: string;
  unavailable: string; busy: string; limited: string;
  // First run
  welcomeTitle: string; welcomeBody: string; createNew: string; useExisting: string; useCosmic: string; continue: string;
  createTitle: string; createBody: string; createNotice: string; createButton: string;
  recoveryTitle: string; recoveryBody: string; saveSheet: string; printSheet: string; sheetSaved: string; sheetSaveFailed: string; sheetExists: string; sheetPrintFailed: string; sheetChecked: string; openVault: string; notRestored: string;
  restoreTitle: string; restoreBody: string; backupFile: string; noFile: string; choose: string; backupPassword: string; restoreNotice: string; restoreButton: string; backupWrong: string; backupInvalid: string; backupFirst: string;
  // Unlock
  lockedTitle: string; unlock: string; hello: string; useRecovery: string; lockedError: string; lockedAsks(app: string, id: string): string; lockedReason(reason: string): string;
  helloTitle: string; helloBody: string; helloConfirm: string; helloWaiting: string; helloUse: string; helloFailed: string; helloUnavailable: string;
  recoveryUnlockTitle: string; recoveryUnlockBody: string; recoveryKey: string; newPassword: string; recoveryUnlockNotice: string; recoveryWrong: string;
  // Requests
  runAsk(count: number): string; permissionAsk: string; keyAsk: string; unlockAsk: string; sshUnlockAsk: string;
  permissionNote: string; keyNote(app: string): string;
  askKey: string; askEnv: string; askValue: string; askOnce: string; askExists(name: string, env: boolean, fields?: number, files?: number): string;
  askEntry(kind: string): string; askChoose: string; askChooseFile(label: string): string; askDropHere: string; askDropShort: string; askFilesSize: string; askFileEmpty: string; askChangeFile: string; askOneFile: string; askWaitingFile: string; askReadingFile: string; askFilesFull: string; fileUnreadable: string;
  pickAsk: string; pickSearch: string; pickNoMatch: string; pickNoKeys: string; pickNoKeysBody: string; pickNotAllowed(app: string): string; pickAdds(app: string): string;
  queueOf(index: number, count: number): string; moreCommands(count: number): string; runFolder(path: string): string;
  approveAll(count: number): string; rejectAll(count: number): string; reviewAsk(count: number): string; approveCount(count: number): string; reviewGone: string; batchFailed(count: number): string;
  runMissing(project: string): string; runAmbiguous(project: string): string;
  expires(minutes: number): string; approve: string; reject: string; useHello: string; usePassword: string; proofLapsed: string; passwordWrong: string; requestExpired: string; requestAnswered: string;
  allow: string; deny: string;
  // The list, until it is built
  search: string; addEntry: string; emptyTitle: string; emptyBody: string; import: string;
  // Out of reach
  outTitle: string; outBody: string; notInstalledBody: string; tryAgain: string;
  // The printed sheet
  sheetTitle: string; sheetMade(date: string, computer: string): string; sheetKey: string; sheetUseTitle: string; sheetUse: string; sheetKeepTitle: string; sheetKeep: string; sheetFoot: string;
};
const count = (n: number, one: string, many: string) => n === 1 ? one : many;
export const en: Dictionary = {
  ...enEntries, ...enSync, ...enImport, ...enExport, ...enErase, ...enRemote, ...enManage, ...enPassword,
  lock: "Lock", menu: "Menu", minimize: "Minimize", maximize: "Maximize", restore: "Restore", close: "Close",
  back: "Back", cancel: "Cancel", reveal: "Reveal", hide: "Hide", masterPassword: "Master password", repeatIt: "Repeat it", passwordRange: "15 to 128 characters.", passwordShort: "Use 15 to 128 characters.", passwordMismatch: "The two passwords are not the same.",
  unavailable: "Vault could not be reached. Try again.", busy: "Vault is busy. Try again in a moment.", limited: "Too many attempts. Wait a moment and try again.",
  welcomeTitle: "Welcome to Vault", welcomeBody: "Vault keeps your passwords encrypted on this computer and shares them only with the Cosmic apps you allow.",
  createNew: "Create new", useExisting: "Use existing", useCosmic: "Use Cosmic", continue: "Continue",
  createTitle: "Choose a master password", createBody: "It unlocks Vault in every app. A long phrase you can remember works best.", createNotice: "Nobody can recover this password for you. The recovery key on the next step can.", createButton: "Create vault",
  recoveryTitle: "Your recovery key", recoveryBody: "It opens Vault if you forget the master password. It is shown only now, so save or print the recovery sheet.", saveSheet: "Save recovery sheet", printSheet: "Print",
  sheetSaved: "Recovery sheet saved.", sheetSaveFailed: "The recovery sheet could not be saved.", sheetExists: "That file already exists. Choose another name.", sheetPrintFailed: "The recovery sheet could not be printed.", sheetChecked: "I saved or printed the recovery sheet", openVault: "Open Vault",
  notRestored: "The backup could not be restored, so the vault is empty.",
  restoreTitle: "Restore a backup", restoreBody: "Choose a Vault backup and type the password it was made with.", backupFile: "Backup", noFile: "No file chosen", choose: "Choose", backupPassword: "Backup password",
  restoreNotice: "The restored vault keeps that backup's master password and gets a new recovery key.", restoreButton: "Restore", backupWrong: "That backup password is not right.", backupInvalid: "That file is not a Vault backup.", backupFirst: "Choose a backup file first.",
  lockedTitle: "Vault is locked", unlock: "Unlock", hello: "Windows Hello", useRecovery: "Recover",
  lockedError: "That password is not right. Try again or use the recovery key.", lockedAsks: (app, id) => `${app} (${id}) asks to unlock Vault.`, lockedReason: reason => `Reason given: ${reason}`,
  helloTitle: "Waiting for Windows Hello", helloBody: "Confirm it is you in the Windows Security window.", helloConfirm: "Confirm in the Windows Security window.", helloWaiting: "Waiting", helloUse: "Confirm with Windows Hello.", helloFailed: "Windows Hello could not confirm it is you. Type the master password instead.", helloUnavailable: "Windows Hello is not available for Vault here. Type the master password instead.",
  recoveryUnlockTitle: "Use the recovery key", recoveryUnlockBody: "Type the key from your recovery sheet. Then choose a new master password.", recoveryKey: "Recovery key", newPassword: "New master password",
  recoveryUnlockNotice: "Windows Hello turns off and a new recovery key replaces this one.", recoveryWrong: "That recovery key is not right.",
  runAsk: n => `Run ${n} ${count(n, "command", "commands")}`, permissionAsk: "Import passwords", keyAsk: "Use an API key", unlockAsk: "Unlock Vault", sshUnlockAsk: "Unlock and connect",
  permissionNote: "It can add passwords until its access is revoked.", keyNote: app => `${app} reads it on each request and keeps no copy.`,
  askKey: "Enter API key", askEnv: "Enter environment", askValue: "Value", askOnce: "Use once", askExists: (name, env, fields, files) => `${name} already exists: ${!env ? "Save creates another." : !files ? "Save updates its variables." : `${fields ? "Save updates its variables and adds" : "Save adds"} the ${files === 1 ? "file" : "files"}.`}`,
  askEntry: kind => ({ login: "Enter login", card: "Enter card", doc: "Enter document", note: "Enter note", key: "Enter key" } as Record<string, string>)[kind] ?? "Enter details", askChoose: "Choose file", askChooseFile: label => `Choose file: ${label}`, askDropHere: "Drop the file here", askDropShort: "Drop here", askFileEmpty: "The file is empty", askChangeFile: "Change file", askOneFile: "One file only. None was taken.", askWaitingFile: "Waiting for the file", askReadingFile: "Reading the file", askFilesFull: "An entry holds up to 50 files.", askFilesSize: "The files of one entry can add up to 80 MB.", fileUnreadable: "The file cannot be read.",
  pickAsk: "Choose key", pickSearch: "Search", pickNoMatch: "No keys match.", pickNoKeys: "Vault has no API keys.", pickNoKeysBody: "Keys added in Vault appear here.", pickNotAllowed: app => `Not allowed for ${app} yet`, pickAdds: app => `Once allowed, ${app} is added to this key and keeps no copy.`,
  queueOf: (index, n) => `${index} of ${n}`, moreCommands: n => `+${n} more`, runFolder: path => `Folder: ${path}`,
  approveAll: n => `Approve all (${n})`, rejectAll: n => `Reject all (${n})`, reviewAsk: n => `Review ${n} requests`, approveCount: n => `Approve ${n}`, reviewGone: "The requests changed. Review them again.", batchFailed: n => n === 1 ? "1 request could not be approved." : `${n} requests could not be approved.`,
  runMissing: project => `"${project}" is not in Vault, so approving fails.`, runAmbiguous: project => `"${project}" names more than one entry in Vault, so approving fails.`,
  expires: minutes => minutes < 1 ? "This request has expired." : `Expires in ${minutes} ${count(minutes, "minute", "minutes")}.`,
  approve: "Approve", reject: "Reject", useHello: "Use Windows Hello", usePassword: "Use master password", proofLapsed: "The earlier confirmation has expired. Confirm again.", passwordWrong: "That password is not right.", requestExpired: "This request has expired.", requestAnswered: "This request was already answered.",
  allow: "Allow", deny: "Deny",
  search: "Search Vault", addEntry: "Add an entry", emptyTitle: "Your vault is empty", emptyBody: "Add your first entry, or bring passwords from a browser or another manager.", import: "Import",
  outTitle: "Vault is not available", outBody: "Vault could not be reached. Try again in a moment.", notInstalledBody: "Vault is not installed on this computer yet.", tryAgain: "Try again",
  sheetTitle: "Vault recovery sheet", sheetMade: (date, computer) => `Made on ${date} on the computer named ${computer}.`, sheetKey: "Recovery key", sheetUseTitle: "How to use it",
  sheetUse: "On Vault's locked screen, choose Recover, type this key and choose a new master password. A new recovery key and sheet replace this one.", sheetKeepTitle: "Keep it safe",
  sheetKeep: "Keep this sheet offline, somewhere only you can reach. Anyone with this key and a copy of your vault can open it.", sheetFoot: "Vault does not keep a copy of this key and cannot send it again.",
};
export const es: Dictionary = {
  ...esEntries, ...esSync, ...esImport, ...esExport, ...esErase, ...esRemote, ...esManage, ...esPassword,
  lock: "Bloquear", menu: "Menú", minimize: "Minimizar", maximize: "Maximizar", restore: "Restaurar", close: "Cerrar",
  back: "Atrás", cancel: "Cancelar", reveal: "Mostrar", hide: "Ocultar", masterPassword: "Contraseña maestra", repeatIt: "Repetirla", passwordRange: "De 15 a 128 caracteres.", passwordShort: "Debe tener de 15 a 128 caracteres.", passwordMismatch: "Las dos contraseñas no coinciden.",
  unavailable: "No se pudo conectar con Vault. Volver a intentar.", busy: "Vault está ocupado. Volver a intentar en un momento.", limited: "Demasiados intentos. Esperar un momento y volver a intentar.",
  welcomeTitle: "Bienvenido a Vault", welcomeBody: "Vault guarda las contraseñas cifradas en este dispositivo y las comparte solo con las apps de Cosmic autorizadas.",
  createNew: "Crear nueva", useExisting: "Usar existente", useCosmic: "Usar Cosmic", continue: "Continuar",
  createTitle: "Elegir una contraseña maestra", createBody: "Desbloquea Vault en todas las apps. Lo mejor es una frase larga y fácil de recordar.", createNotice: "Nadie puede recuperar esta contraseña. La clave de recuperación del paso siguiente sí puede.", createButton: "Crear bóveda",
  recoveryTitle: "La clave de recuperación", recoveryBody: "Abre Vault si se olvida la contraseña maestra. Se muestra solo ahora, por eso conviene guardar o imprimir la hoja de recuperación.", saveSheet: "Guardar hoja de recuperación", printSheet: "Imprimir",
  sheetSaved: "Hoja de recuperación guardada.", sheetSaveFailed: "No se pudo guardar la hoja de recuperación.", sheetExists: "Ese archivo ya existe. Elegir otro nombre.", sheetPrintFailed: "No se pudo imprimir la hoja de recuperación.", sheetChecked: "Guardé o imprimí la hoja de recuperación", openVault: "Abrir Vault",
  notRestored: "No se pudo restaurar la copia, así que la bóveda quedó vacía.",
  restoreTitle: "Restaurar una copia", restoreBody: "Elegir una copia de Vault y escribir la contraseña con la que se hizo.", backupFile: "Copia", noFile: "Ningún archivo elegido", choose: "Elegir", backupPassword: "Contraseña de la copia",
  restoreNotice: "La bóveda restaurada conserva la contraseña maestra de esa copia y recibe una clave de recuperación nueva.", restoreButton: "Restaurar", backupWrong: "Esa contraseña de la copia no es correcta.", backupInvalid: "Ese archivo no es una copia de Vault.", backupFirst: "Primero hay que elegir el archivo de la copia.",
  lockedTitle: "Vault está bloqueado", unlock: "Desbloquear", hello: "Windows Hello", useRecovery: "Recuperar",
  lockedError: "Esa contraseña no es correcta. Volver a intentar o usar la clave de recuperación.", lockedAsks: (app, id) => `${app} (${id}) pide desbloquear Vault.`, lockedReason: reason => `Motivo indicado: ${reason}`,
  helloTitle: "Esperando a Windows Hello", helloBody: "Confirmar la identidad en la ventana de Seguridad de Windows.", helloConfirm: "Confirmar en la ventana de Seguridad de Windows.", helloWaiting: "Esperando", helloUse: "Confirmar con Windows Hello.", helloFailed: "Windows Hello no pudo confirmar la identidad. Escribir la contraseña maestra.", helloUnavailable: "Windows Hello no está disponible para Vault aquí. Escribir la contraseña maestra.",
  recoveryUnlockTitle: "Usar la clave de recuperación", recoveryUnlockBody: "Escribir la clave de la hoja de recuperación. Después, elegir una contraseña maestra nueva.", recoveryKey: "Clave de recuperación", newPassword: "Contraseña maestra nueva",
  recoveryUnlockNotice: "Windows Hello se desactiva y una clave de recuperación nueva reemplaza a esta.", recoveryWrong: "Esa clave de recuperación no es correcta.",
  runAsk: n => `Ejecutar ${n} ${count(n, "comando", "comandos")}`, permissionAsk: "Importar contraseñas", keyAsk: "Usar una clave de API", unlockAsk: "Desbloquear Vault", sshUnlockAsk: "Desbloquear y conectar",
  permissionNote: "Podrá agregar contraseñas hasta que se revoque su acceso.", keyNote: app => `${app} la lee en cada pedido y no guarda copia.`,
  askKey: "Ingresar clave de API", askEnv: "Ingresar entorno", askValue: "Valor", askOnce: "Usar una vez", askExists: (name, env, fields, files) => `Ya existe ${name}: ${!env ? "Guardar crea otra." : !files ? "Guardar actualiza sus variables." : `${fields ? "Guardar actualiza sus variables y agrega" : "Guardar agrega"} ${files === 1 ? "el archivo" : "los archivos"}.`}`,
  askEntry: kind => ({ login: "Ingresar inicio de sesión", card: "Ingresar tarjeta", doc: "Ingresar documento", note: "Ingresar nota", key: "Ingresar clave" } as Record<string, string>)[kind] ?? "Ingresar datos", askChoose: "Elegir archivo", askChooseFile: label => `Elegir archivo: ${label}`, askDropHere: "Soltar el archivo aquí", askDropShort: "Soltar aquí", askFileEmpty: "El archivo está vacío", askChangeFile: "Cambiar archivo", askOneFile: "Se admite un solo archivo. No se tomó ninguno.", askWaitingFile: "Esperando el archivo", askReadingFile: "Leyendo el archivo", askFilesFull: "Una entrada admite hasta 50 archivos.", askFilesSize: "Los archivos de una entrada pueden sumar hasta 80 MB.", fileUnreadable: "No se puede leer el archivo.",
  pickAsk: "Elegir clave", pickSearch: "Buscar", pickNoMatch: "Ninguna clave coincide.", pickNoKeys: "Vault no tiene claves de API.", pickNoKeysBody: "Las claves que se agreguen en Vault aparecen aquí.", pickNotAllowed: app => `Aún no permitida para ${app}`, pickAdds: app => `Al permitirla, ${app} se suma a esta clave y no guarda copia.`,
  queueOf: (index, n) => `${index} de ${n}`, moreCommands: n => `+${n} más`, runFolder: path => `Carpeta: ${path}`,
  approveAll: n => `Aprobar todo (${n})`, rejectAll: n => `Rechazar todo (${n})`, reviewAsk: n => `Revisar ${n} pedidos`, approveCount: n => `Aprobar ${n}`, reviewGone: "Los pedidos cambiaron. Revisarlos de nuevo.", batchFailed: n => n === 1 ? "No se pudo aprobar 1 pedido." : `No se pudieron aprobar ${n} pedidos.`,
  runMissing: project => `"${project}" no está en Vault, así que aprobar falla.`, runAmbiguous: project => `"${project}" nombra más de una entrada de Vault, así que aprobar falla.`,
  expires: minutes => minutes < 1 ? "Este pedido venció." : `Vence en ${minutes} ${count(minutes, "minuto", "minutos")}.`,
  approve: "Aprobar", reject: "Rechazar", useHello: "Usar Windows Hello", usePassword: "Usar contraseña maestra", proofLapsed: "La confirmación anterior venció. Confirmar de nuevo.", passwordWrong: "Esa contraseña no es correcta.", requestExpired: "Este pedido venció.", requestAnswered: "Este pedido ya tuvo respuesta.",
  allow: "Permitir", deny: "Denegar",
  search: "Buscar en Vault", addEntry: "Agregar una entrada", emptyTitle: "La bóveda está vacía", emptyBody: "Agregar la primera entrada o traer contraseñas desde un navegador u otro administrador.", import: "Importar",
  outTitle: "Vault no está disponible", outBody: "No se pudo conectar con Vault. Volver a intentar en un momento.", notInstalledBody: "Vault todavía no está instalado en este dispositivo.", tryAgain: "Volver a intentar",
  sheetTitle: "Hoja de recuperación de Vault", sheetMade: (date, computer) => `Hecha el ${date} en el dispositivo ${computer}.`, sheetKey: "Clave de recuperación", sheetUseTitle: "Cómo usarla",
  sheetUse: "En la pantalla de bloqueo de Vault, elegir Recuperar, escribir esta clave y elegir una contraseña maestra nueva. Una clave y una hoja nuevas reemplazan a esta.", sheetKeepTitle: "Guardarla bien",
  sheetKeep: "Guardar esta hoja fuera de línea, en un lugar al que solo se acceda personalmente. Quien tenga esta clave y una copia de la bóveda puede abrirla.", sheetFoot: "Vault no guarda copia de esta clave y no puede enviarla de nuevo.",
};
export const dictionary = (language: "en" | "es"): Dictionary => language === "es" ? es : en;
