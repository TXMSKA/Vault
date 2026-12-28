// The words of what the command line also does and the window now does too: sync conflicts, apps, restoring a backup into the open vault, a .env import, the lines under
// three settings and the address of the phone page. The meaning and the outcome lines are the command line's. Spanish is impersonal: no voseo and no tuteo.
export type ManageDictionary = {
  conflictsTitle: string; conflictsRow(count: number): string; conflictsReview: string; conflictsBody: string; conflictsNone: string; conflictVault: string; conflictDeleted: string;
  conflictDevice(id: string): string; conflictRestore: string; conflictDismiss: string; conflictRestoreOf(name: string): string; conflictDismissOf(name: string): string;
  conflictRestored: string; conflictDismissed: string;
  appsTitle: string; appsBody: string; appAllow: string; appRevoke: string; appRevokeFrom(name: string): string; appAllowFor(name: string): string;
  appStatus(status: string): string; appRevokeTitle: string; appRevokeBody(name: string): string; appUnnamed: string;
  restoreIntoTitle: string; restoreIntoBody: string; restoreIntoAction: string; restoreIntoNotice: string; restoreIntoDone(imported: number, duplicates: number): string;
  importEnvProject: string; importEnvProjectHint: string; importEnvProjectFirst: string; importEnvTitle(project: string): string;
  importEnvAdded(count: number): string; importEnvReplaced(count: number): string; importEnvUnchanged(count: number): string; importEnvKept(count: number): string; importEnvSkipped(count: number): string;
  importEnvFile(file: string): string;
  idleDetail: string; lastAppDetail: string; helloDetail: string;
  pairAddress: string;
};
const STATUS_EN: Record<string, string> = { granted: "allowed", pending: "pending", revoked: "revoked" };
const STATUS_ES: Record<string, string> = { granted: "autorizada", pending: "pendiente", revoked: "revocada" };
const pick = (table: Record<string, string>, key: unknown) => Object.hasOwn(table, String(key)) ? table[String(key)] : String(key);
export const enManage: ManageDictionary = {
  conflictsTitle: "Sync conflicts", conflictsRow: count => `Conflicts (${count})`, conflictsReview: "Review",
  conflictsBody: "Another computer changed these at the same time. Restore brings a version back as a new change. Dismiss discards it.",
  conflictsNone: "No conflicts.", conflictVault: "Vault", conflictDeleted: "Deleted", conflictDevice: id => `Device ${id}`,
  conflictRestore: "Restore", conflictDismiss: "Dismiss", conflictRestoreOf: name => `Restore ${name}`, conflictDismissOf: name => `Dismiss ${name}`,
  conflictRestored: "Restored as a new change.", conflictDismissed: "Dismissed.",
  appsTitle: "Apps", appsBody: "Apps that ask to use Vault. Allow only the ones you trust.", appAllow: "Allow", appRevoke: "Revoke", appRevokeFrom: name => `Revoke ${name}`, appAllowFor: name => `Allow ${name}`,
  appStatus: status => pick(STATUS_EN, status), appRevokeTitle: "Revoke this app?", appRevokeBody: name => `${name} can no longer use Vault.`, appUnnamed: "App",
  restoreIntoTitle: "Restore backup", restoreIntoBody: "Add the entries of a Vault backup to this vault.", restoreIntoAction: "Restore",
  restoreIntoNotice: "Entries already in Vault are skipped. The master password does not change.", restoreIntoDone: (imported, duplicates) => `Restored: ${imported}; duplicates: ${duplicates}.`,
  importEnvProject: "Environment name", importEnvProjectHint: "The environment entry the variables go into. It is created if it does not exist.", importEnvProjectFirst: "Type the name of the environment first.",
  importEnvTitle: project => `Saved in ${project}`, importEnvAdded: n => `${n} new`, importEnvReplaced: n => `${n} changed`, importEnvUnchanged: n => `${n} the same`, importEnvKept: n => `${n} kept from before`, importEnvSkipped: n => `${n} lines skipped`,
  importEnvFile: file => `${file} was kept. It holds the values in plain text.`,
  idleDetail: "Lock Vault after this long without use.", lastAppDetail: "Lock Vault when the last app using it closes.", helloDetail: "Unlock Vault and approve requests without typing the master password.",
  pairAddress: "Cannot scan? Open this address on the phone and type the code.",
};
export const esManage: ManageDictionary = {
  conflictsTitle: "Conflictos de sincronización", conflictsRow: count => `Conflictos (${count})`, conflictsReview: "Revisar",
  conflictsBody: "Otro dispositivo cambió estos elementos al mismo tiempo. Restaurar recupera una versión como un cambio nuevo. Descartar la elimina.",
  conflictsNone: "No hay conflictos.", conflictVault: "Bóveda", conflictDeleted: "Eliminada", conflictDevice: id => `Dispositivo ${id}`,
  conflictRestore: "Restaurar", conflictDismiss: "Descartar", conflictRestoreOf: name => `Restaurar ${name}`, conflictDismissOf: name => `Descartar ${name}`,
  conflictRestored: "Se restauró como un cambio nuevo.", conflictDismissed: "Se descartó.",
  appsTitle: "Apps", appsBody: "Apps que piden usar Vault. Permitir solo las de confianza.", appAllow: "Permitir", appRevoke: "Revocar", appRevokeFrom: name => `Revocar ${name}`, appAllowFor: name => `Permitir ${name}`,
  appStatus: status => pick(STATUS_ES, status), appRevokeTitle: "¿Revocar esta app?", appRevokeBody: name => `${name} ya no puede usar Vault.`, appUnnamed: "App",
  restoreIntoTitle: "Restaurar copia", restoreIntoBody: "Agregar a esta bóveda las entradas de una copia de Vault.", restoreIntoAction: "Restaurar",
  restoreIntoNotice: "Las entradas que ya están en Vault se omiten. La contraseña maestra no cambia.", restoreIntoDone: (imported, duplicates) => `Restaurados: ${imported}; duplicados: ${duplicates}.`,
  importEnvProject: "Nombre del entorno", importEnvProjectHint: "La entrada de entorno donde se guardan las variables. Se crea si no existe.", importEnvProjectFirst: "Primero hay que escribir el nombre del entorno.",
  importEnvTitle: project => `Guardado en ${project}`, importEnvAdded: n => `${n} nuevas`, importEnvReplaced: n => `${n} cambiadas`, importEnvUnchanged: n => `${n} iguales`, importEnvKept: n => `${n} que ya estaban`, importEnvSkipped: n => `${n} líneas omitidas`,
  importEnvFile: file => `Se dejó ${file}. Tiene las variables en texto plano.`,
  idleDetail: "Bloquear Vault tras este tiempo sin uso.", lastAppDetail: "Bloquear Vault al cerrarse la última app que lo usa.", helloDetail: "Desbloquear Vault y aprobar pedidos sin escribir la contraseña maestra.",
  pairAddress: "¿No se puede escanear? Abrir esta dirección en el teléfono y escribir el código.",
};
