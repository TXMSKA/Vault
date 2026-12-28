// The words of Phones in Settings and of the window that pairs a phone, in English and in Spanish. Spanish is impersonal.
export type RemoteDictionary = {
  phonesTitle: string; phonesBody: string; phonesPair: string; phonesFull: string; phoneUnnamed: string;
  phonePaired(date: string): string; phoneSeen(ago: string): string;
  phoneUnpair: string; phoneUnpairFrom(name: string): string; phoneUnpairTitle: string; phoneUnpairBody(name: string): string;
  phoneUnlocks: string; phoneUnlockReady: string; phoneUnlockOff: string; phoneAllow: string; phoneAllowFrom(name: string): string; phoneDisallow: string; phoneDisallowFrom(name: string): string;
  allowTitle: string; allowBody: string; allowNot: string; allowYes: string; allowNotReady: string; phoneAllowed(name: string): string;
  pairTitle: string; pairSubtitle: string; pairSubtitlePaired: string; pairSubtitleFailed: string; pairSubtitleExpired: string; pairOn(computer: string): string; pairQr: string; pairCode: string; pairCodeCopy: string; pairCodeCopied: string; pairCopyFailed: string;
  pairExpires(time: string): string; pairWaiting: string; pairStarting: string; pairDone(name: string): string; pairFailed: string; pairExpired: string; pairNew: string; pairOffline: string;
};
export const enRemote: RemoteDictionary = {
  phonesTitle: "Phones", phonesBody: "Approve requests from a phone.", phonesPair: "Pair", phonesFull: "Limit of 5 phones reached. Unpair one to add another.", phoneUnnamed: "Phone",
  phonePaired: date => `Paired ${date}`, phoneSeen: ago => `Seen ${ago}`,
  phoneUnpair: "Unpair", phoneUnpairFrom: name => `Unpair ${name}`, phoneUnpairTitle: "Unpair this phone?", phoneUnpairBody: name => `${name} stops approving requests until paired again.`,
  phoneUnlocks: "Unlocks Vault", phoneUnlockReady: "Unlock not allowed", phoneUnlockOff: "No unlock",
  phoneAllow: "Allow unlock", phoneAllowFrom: name => `Allow ${name} to unlock Vault`, phoneDisallow: "Remove unlock", phoneDisallowFrom: name => `Stop ${name} from unlocking Vault`,
  allowTitle: "Allow unlock", allowBody: "This phone will be able to unlock Vault on this device.", allowNot: "Not now", allowYes: "Allow", allowNotReady: "The phone no longer has unlock set up. Turn it on again on the phone.", phoneAllowed: name => `${name} can unlock Vault.`,
  pairTitle: "Pair", pairSubtitle: "Scan with the phone's camera", pairSubtitlePaired: "Ready for requests", pairSubtitleFailed: "Not paired", pairSubtitleExpired: "Code expired", pairOn: computer => `On ${computer}`, pairQr: "QR code to pair a phone", pairCode: "Code", pairCodeCopy: "Copy", pairCodeCopied: "Code copied.", pairCopyFailed: "The code could not be copied.",
  pairExpires: time => `Valid until ${time}`, pairWaiting: "Waiting for the phone.", pairStarting: "Preparing the code.", pairDone: name => `${name} is paired.`, pairFailed: "Pairing failed: wrong code or lost connection. Try again with a new code.", pairExpired: "The code expired.", pairNew: "Retry", pairOffline: "Couldn't reach vault.txmska.com. Check the connection and try again.",
};
export const esRemote: RemoteDictionary = {
  phonesTitle: "Teléfonos", phonesBody: "Aprobar pedidos desde un teléfono.", phonesPair: "Vincular", phonesFull: "Límite de 5 teléfonos alcanzado. Desvincular uno para agregar otro.", phoneUnnamed: "Teléfono",
  phonePaired: date => `Vinculado ${date}`, phoneSeen: ago => `Visto ${ago}`,
  phoneUnpair: "Desvincular", phoneUnpairFrom: name => `Desvincular ${name}`, phoneUnpairTitle: "¿Desvincular este teléfono?", phoneUnpairBody: name => `${name} deja de aprobar pedidos hasta vincularse de nuevo.`,
  phoneUnlocks: "Desbloquea Vault", phoneUnlockReady: "Desbloqueo sin permitir", phoneUnlockOff: "Sin desbloqueo",
  phoneAllow: "Permitir desbloqueo", phoneAllowFrom: name => `Permitir que ${name} desbloquee Vault`, phoneDisallow: "Quitar desbloqueo", phoneDisallowFrom: name => `Quitar a ${name} el desbloqueo de Vault`,
  allowTitle: "Permitir desbloqueo", allowBody: "Este teléfono podrá desbloquear Vault en este dispositivo.", allowNot: "Ahora no", allowYes: "Permitir", allowNotReady: "El teléfono ya no tiene el desbloqueo preparado. Activarlo de nuevo en el teléfono.", phoneAllowed: name => `${name} puede desbloquear Vault.`,
  pairTitle: "Vincular", pairSubtitle: "Escanear con la cámara", pairSubtitlePaired: "Listo para pedidos", pairSubtitleFailed: "Sin vincular", pairSubtitleExpired: "Código vencido", pairOn: computer => `En ${computer}`, pairQr: "Código QR para vincular un teléfono", pairCode: "Código", pairCodeCopy: "Copiar", pairCodeCopied: "Código copiado.", pairCopyFailed: "No se pudo copiar el código.",
  pairExpires: time => `Válido hasta ${time}`, pairWaiting: "Esperando al teléfono.", pairStarting: "Preparando el código.", pairDone: name => `${name} quedó vinculado.`, pairFailed: "No se vinculó: código incorrecto o conexión perdida. Reintentar con un código nuevo.", pairExpired: "El código venció.", pairNew: "Reintentar", pairOffline: "No se pudo llegar a vault.txmska.com. Revisar la conexión y volver a intentar.",
};
