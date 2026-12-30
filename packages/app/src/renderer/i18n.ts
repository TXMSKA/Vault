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
import { enRequests, esRequests } from "./i18n-requests.ts";
import type { RequestsDictionary } from "./i18n-requests.ts";
import { enRemote, esRemote } from "./i18n-remote.ts";
import type { RemoteDictionary } from "./i18n-remote.ts";
import { enManage, esManage } from "./i18n-manage.ts";
import type { ManageDictionary } from "./i18n-manage.ts";
// The words of Vault's window, in English and in Spanish, each written on its own. Spanish is impersonal: no voseo and no tuteo.
// The list, the entries, the settings and the tips have theirs in i18n-entries.ts.
export type Dictionary = EntriesDictionary & SyncDictionary & ImportDictionary & ExportDictionary & EraseDictionary & RemoteDictionary & ManageDictionary & PasswordDictionary & RequestsDictionary & {
  // The title bar
  lock: string; menu: string; minimize: string; maximize: string; restore: string; close: string;
  // Shared
  back: string; cancel: string; reveal: string; hide: string; masterPassword: string; repeatIt: string; passwordRange: string; passwordShort: string; passwordMismatch: string;
  unavailable: string; busy: string; limited: string;
  // First run
  welcomeTitle: string; createNew: string; useExisting: string; continue: string;
  createButton: string;
  recoveryTitle: string; printSheet: string; sheetSaveFailed: string; sheetExists: string; sheetPrintFailed: string; openVault: string; notRestored: string;
  restoreTitle: string; restoreBody: string; backupFile: string; noFile: string; choose: string; backupPassword: string; restoreNotice: string; restoreButton: string; backupWrong: string; backupInvalid: string; backupFirst: string;
  // Unlock
  unlock: string; hello: string; lockedError: string;
  helloFailed: string; helloUnavailable: string;
  recoveryUnlockTitle: string; recoveryUnlockBody: string; recoveryKey: string; newPassword: string; recoveryUnlockNotice: string; recoveryWrong: string;
  // Requests
  fileUnreadable: string;
  passwordWrong: string;
  allow: string; deny: string;
  // The list, until it is built
  search: string; addEntry: string; import: string;
  // Out of reach
  outTitle: string; outBody: string; notInstalledBody: string; tryAgain: string;
  // The printed sheet
  sheetTitle: string; sheetMade(date: string, computer: string): string; sheetKey: string; sheetUseTitle: string; sheetUse: string; sheetKeepTitle: string; sheetKeep: string; sheetFoot: string;
};
const count = (n: number, one: string, many: string) => n === 1 ? one : many;
export const en: Dictionary = {
  ...enEntries, ...enSync, ...enImport, ...enExport, ...enErase, ...enRemote, ...enRequests, ...enManage, ...enPassword,
  lock: "Lock", menu: "Menu", minimize: "Minimize", maximize: "Maximize", restore: "Restore", close: "Close",
  back: "Back", cancel: "Cancel", reveal: "Reveal", hide: "Hide", masterPassword: "Master password", repeatIt: "Repeat it", passwordRange: "15 to 128 characters.", passwordShort: "Use 15 to 128 characters.", passwordMismatch: "The two passwords are not the same.",
  unavailable: "Vault could not be reached. Try again.", busy: "Vault is busy. Try again in a moment.", limited: "Too many attempts. Wait a moment and try again.",
  welcomeTitle: "Welcome to Vault",
  createNew: "Create new", useExisting: "Use existing", continue: "Continue",
  createButton: "Create vault",
  recoveryTitle: "Your recovery key", printSheet: "Print",
  sheetSaveFailed: "The recovery sheet could not be saved.", sheetExists: "That file already exists. Choose another name.", sheetPrintFailed: "The recovery sheet could not be printed.", openVault: "Open Vault",
  notRestored: "The backup could not be restored, so the vault is empty.",
  restoreTitle: "Restore a backup", restoreBody: "Choose a Vault backup and type the password it was made with.", backupFile: "Backup", noFile: "No file chosen", choose: "Choose", backupPassword: "Backup password",
  restoreNotice: "The restored vault keeps that backup's master password and gets a new recovery key.", restoreButton: "Restore", backupWrong: "That backup password is not right.", backupInvalid: "That file is not a Vault backup.", backupFirst: "Choose a backup file first.",
  unlock: "Unlock", hello: "Windows Hello",
  lockedError: "That password is not right. Try again or use the recovery key.",
  helloFailed: "Windows Hello could not confirm it is you. Type the master password instead.", helloUnavailable: "Windows Hello is not available for Vault here. Type the master password instead.",
  recoveryUnlockTitle: "Use the recovery key", recoveryUnlockBody: "Type the key from your recovery sheet. Then choose a new master password.", recoveryKey: "Recovery key", newPassword: "New master password",
  recoveryUnlockNotice: "Windows Hello turns off and a new recovery key replaces this one.", recoveryWrong: "That recovery key is not right.",
  fileUnreadable: "The file cannot be read.",
  passwordWrong: "That password is not right.",
  allow: "Allow", deny: "Deny",
  search: "Search Vault", addEntry: "Add an entry", import: "Import",
  outTitle: "Vault is not available", outBody: "Vault could not be reached. Try again in a moment.", notInstalledBody: "Vault is not installed on this device yet.", tryAgain: "Try again",
  sheetTitle: "Vault recovery sheet", sheetMade: (date, computer) => `Made on ${date} on the device named ${computer}.`, sheetKey: "Recovery key", sheetUseTitle: "How to use it",
  sheetUse: "On Vault's locked screen, choose Recover, type this key and choose a new master password. A new recovery key and sheet replace this one.", sheetKeepTitle: "Keep it safe",
  sheetKeep: "Keep this sheet offline, somewhere only you can reach. Anyone with this key and a copy of your vault can open it.", sheetFoot: "Vault does not keep a copy of this key and cannot send it again.",
};
export const es: Dictionary = {
  ...esEntries, ...esSync, ...esImport, ...esExport, ...esErase, ...esRemote, ...esRequests, ...esManage, ...esPassword,
  lock: "Bloquear", menu: "Menú", minimize: "Minimizar", maximize: "Maximizar", restore: "Restaurar", close: "Cerrar",
  back: "Atrás", cancel: "Cancelar", reveal: "Mostrar", hide: "Ocultar", masterPassword: "Contraseña maestra", repeatIt: "Repetirla", passwordRange: "De 15 a 128 caracteres.", passwordShort: "Debe tener de 15 a 128 caracteres.", passwordMismatch: "Las dos contraseñas no coinciden.",
  unavailable: "No se pudo conectar con Vault. Volver a intentar.", busy: "Vault está ocupado. Volver a intentar en un momento.", limited: "Demasiados intentos. Esperar un momento y volver a intentar.",
  welcomeTitle: "Bienvenido a Vault",
  createNew: "Crear nueva", useExisting: "Usar existente", continue: "Continuar",
  createButton: "Crear bóveda",
  recoveryTitle: "Clave de recuperación", printSheet: "Imprimir",
  sheetSaveFailed: "No se pudo guardar la hoja de recuperación.", sheetExists: "Ese archivo ya existe. Elegir otro nombre.", sheetPrintFailed: "No se pudo imprimir la hoja de recuperación.", openVault: "Abrir Vault",
  notRestored: "No se pudo restaurar la copia, así que la bóveda quedó vacía.",
  restoreTitle: "Restaurar una copia", restoreBody: "Elegir una copia de Vault y escribir la contraseña con la que se hizo.", backupFile: "Copia", noFile: "Ningún archivo elegido", choose: "Elegir", backupPassword: "Contraseña de la copia",
  restoreNotice: "La bóveda restaurada conserva la contraseña maestra de esa copia y recibe una clave de recuperación nueva.", restoreButton: "Restaurar", backupWrong: "Esa contraseña de la copia no es correcta.", backupInvalid: "Ese archivo no es una copia de Vault.", backupFirst: "Primero hay que elegir el archivo de la copia.",
  unlock: "Desbloquear", hello: "Windows Hello",
  lockedError: "Esa contraseña no es correcta. Volver a intentar o usar la clave de recuperación.",
  helloFailed: "Windows Hello no pudo confirmar la identidad. Escribir la contraseña maestra.", helloUnavailable: "Windows Hello no está disponible para Vault aquí. Escribir la contraseña maestra.",
  recoveryUnlockTitle: "Usar la clave de recuperación", recoveryUnlockBody: "Escribir la clave de la hoja de recuperación. Después, elegir una contraseña maestra nueva.", recoveryKey: "Clave de recuperación", newPassword: "Contraseña maestra nueva",
  recoveryUnlockNotice: "Windows Hello se desactiva y una clave de recuperación nueva reemplaza a esta.", recoveryWrong: "Esa clave de recuperación no es correcta.",
  fileUnreadable: "No se puede leer el archivo.",
  passwordWrong: "Esa contraseña no es correcta.",
  allow: "Permitir", deny: "Denegar",
  search: "Buscar en Vault", addEntry: "Agregar una entrada", import: "Importar",
  outTitle: "Vault no está disponible", outBody: "No se pudo conectar con Vault. Volver a intentar en un momento.", notInstalledBody: "Vault todavía no está instalado en este dispositivo.", tryAgain: "Volver a intentar",
  sheetTitle: "Hoja de recuperación de Vault", sheetMade: (date, computer) => `Hecha el ${date} en el dispositivo ${computer}.`, sheetKey: "Clave de recuperación", sheetUseTitle: "Cómo usarla",
  sheetUse: "En la pantalla de bloqueo de Vault, elegir Recuperar, escribir esta clave y elegir una contraseña maestra nueva. Una clave y una hoja nuevas reemplazan a esta.", sheetKeepTitle: "Guardarla bien",
  sheetKeep: "Guardar esta hoja fuera de línea, en un lugar al que solo se acceda personalmente. Quien tenga esta clave y una copia de la bóveda puede abrirla.", sheetFoot: "Vault no guarda copia de esta clave y no puede enviarla de nuevo.",
};
export const dictionary = (language: "en" | "es"): Dictionary => language === "es" ? es : en;
