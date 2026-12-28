// The words of the encrypted copy (Settings, Data, and the page that makes it), in English and in Spanish, each written on its own. Spanish is impersonal: no voseo and no tuteo.
// A failure of the service that has words elsewhere (the folder, the drive, the permission, the wait after wrong passwords) is said with those words.
export type ExportDictionary = {
  exportRow: string; exportAction: string; exportSaved: string; exportWorking: string; exportNote: string; exportLockedNote: string; exportConfirmNote: string; exportCancelled: string; exportLocked: string;
};
export const enExport: ExportDictionary = {
  exportRow: "Encrypted backup", exportAction: "Export", exportSaved: "Backup saved.", exportWorking: "Exporting.",
  exportNote: "Vault does not keep this password.", exportLockedNote: "Vault stays locked.", exportConfirmNote: "Confirm it is you to export.", exportCancelled: "Export cancelled.", exportLocked: "Vault was locked. Unlock it and try again.",
};
export const esExport: ExportDictionary = {
  exportRow: "Copia cifrada", exportAction: "Exportar", exportSaved: "Copia guardada.", exportWorking: "Exportando.",
  exportNote: "Vault no guarda esta contraseña.", exportLockedNote: "Vault sigue bloqueado.", exportConfirmNote: "Confirmar la identidad para exportar.", exportCancelled: "Exportación cancelada.", exportLocked: "Vault se bloqueó. Desbloquear y volver a intentar.",
};
