// The words of Phones in Settings and of the window that pairs a phone, in English and in Spanish. Spanish is impersonal.
export type RemoteDictionary = {
  phonesFull: string; phoneUnnamed: string;
  phonePaired(date: string): string;
  phoneRename: string; phoneNameLabel: string; phoneNameInvalid: string;
  phoneUnpair: string; phoneUnpairTitle: string; phoneUnpairBody(name: string): string;
  phoneAllowFrom(name: string): string; phoneDisallowFrom(name: string): string;
  allowTitle: string; allowBody: string; allowNot: string; allowYes: string; allowNotReady: string; phoneAllowed(name: string): string;
  pairSubtitle: string; pairSubtitleFailed: string; pairSubtitleExpired: string; pairOn(computer: string): string; pairQr: string; pairCode: string; pairCodeCopy: string; pairCodeCopied: string; pairCopyFailed: string;
  pairWaiting: string; pairStarting: string; pairDone(name: string): string; pairFailed: string; pairExpired: string; pairNew: string; pairOffline: string;
};
export const enRemote: RemoteDictionary = {
  phonesFull: "Limit of 5 devices reached. Unpair one to add another.", phoneUnnamed: "Phone",
  phonePaired: date => `Paired ${date}`,
  phoneRename: "Rename", phoneNameLabel: "Name", phoneNameInvalid: "Use a name without hidden characters.",
  phoneUnpair: "Unpair", phoneUnpairTitle: "Unpair this device?", phoneUnpairBody: name => `${name} stops approving requests until paired again.`,
  phoneAllowFrom: name => `Allow ${name} to unlock Vault`, phoneDisallowFrom: name => `Stop ${name} from unlocking Vault`,
  allowTitle: "Allow unlock", allowBody: "This phone will be able to unlock Vault on this device.", allowNot: "Not now", allowYes: "Allow", allowNotReady: "The phone no longer has unlock set up. Turn it on again on the phone.", phoneAllowed: name => `${name} can unlock Vault.`,
  pairSubtitle: "Scan with the camera", pairSubtitleFailed: "Not paired", pairSubtitleExpired: "Code expired", pairOn: computer => `On ${computer}`, pairQr: "QR code to pair a device", pairCode: "Code", pairCodeCopy: "Copy", pairCodeCopied: "Code copied.", pairCopyFailed: "The code could not be copied.",
  pairWaiting: "Waiting for the other device.", pairStarting: "Preparing the code.", pairDone: name => `${name} is paired.`, pairFailed: "Pairing failed: wrong code or lost connection. Try again with a new code.", pairExpired: "The code expired.", pairNew: "Retry", pairOffline: "Couldn't reach vault.txmska.com. Check the connection and try again.",
};
export const esRemote: RemoteDictionary = {
  phonesFull: "Límite de 5 dispositivos alcanzado. Desvincular uno para agregar otro.", phoneUnnamed: "Celular",
  phonePaired: date => `Vinculado ${date}`,
  phoneRename: "Cambiar nombre", phoneNameLabel: "Nombre", phoneNameInvalid: "Usar un nombre sin caracteres invisibles.",
  phoneUnpair: "Desvincular", phoneUnpairTitle: "¿Desvincular este dispositivo?", phoneUnpairBody: name => `${name} deja de aprobar pedidos hasta vincularse de nuevo.`,
  phoneAllowFrom: name => `Permitir que ${name} desbloquee Vault`, phoneDisallowFrom: name => `Quitar a ${name} el desbloqueo de Vault`,
  allowTitle: "Permitir desbloqueo", allowBody: "Este celular podrá desbloquear Vault en este dispositivo.", allowNot: "Ahora no", allowYes: "Permitir", allowNotReady: "El celular ya no tiene el desbloqueo preparado. Activarlo de nuevo en el celular.", phoneAllowed: name => `${name} puede desbloquear Vault.`,
  pairSubtitle: "Escanear con la cámara", pairSubtitleFailed: "Sin vincular", pairSubtitleExpired: "Código vencido", pairOn: computer => `En ${computer}`, pairQr: "Código QR para vincular un dispositivo", pairCode: "Código", pairCodeCopy: "Copiar", pairCodeCopied: "Código copiado.", pairCopyFailed: "No se pudo copiar el código.",
  pairWaiting: "Esperando al otro dispositivo.", pairStarting: "Preparando el código.", pairDone: name => `${name} quedó vinculado.`, pairFailed: "No se vinculó: código incorrecto o conexión perdida. Reintentar con un código nuevo.", pairExpired: "El código venció.", pairNew: "Reintentar", pairOffline: "No se pudo llegar a vault.txmska.com. Revisar la conexión y volver a intentar.",
};
