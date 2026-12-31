// The words of the frame, the list and its entries, the first run, the settings and the import, in the new look.
// Spanish is impersonal: no voseo and no tuteo.
export type HouseDictionary = {
  // Frame
  sections: string; dockEntries: string; dockGenerator: string; dockSettings: string; updateReady(version: string): string; updateVault: string;
  // Entries
  copyKey: string; copyUser: string; openSite: string; copyNumber: string; copySecurityCode: string; copyPublic: string; useServer: string; copiedIn(seconds: number): string; copiedLive: string;
  codeQr: string; codeQrTitle: string; codeQrScan: string; codeQrTooLong: string;
  generatedNote(count: number): string; adjust: string;
  emptyStart: string; emptyAdd: string; emptyImportLine: string; emptyPair: string; emptyPairLine: string;
  saveAsKey: string;
  allowUntil(time: string): string; allowUntilRestart: string; stopAllow: string; allowedLead: string; allowedUntil(time: string): string; allowedRestart: string; removeHost: string; removeHostFrom(name: string): string; newEntries(count: number): string; conflicting(count: number): string; attached(count: number): string;
  // First run
  welcomeLead: string; createVault: string; haveOne: string; withCosmic: string;
  createHeading: string; createLead: string; passwordLabel: string; repeatLabel: string; chars(count: number): string; missing(count: number): string; match: string;
  recoveryLead: string; sheetRow: string; savedByHand: string; saveShort: string; find: string; eraseWithout: string;
  // Settings
  summaryIdle(time: string): string; devicesTitle: string; summaryLinked(count: number): string; summaryApps(count: number): string; summaryNoAccount: string; summaryData: string;
  unlockVault: string; unlockMissing: string; unlockOnPhone: string; optionsOf(name: string): string; linkFirst: string; linkOther: string; devicesNote: string; lastUse(when: string): string; momentAgo: string; yesterday: string; inMinutes(n: number): string; inHours(n: number): string;
  pairHeading: string; pairExpiresIn(left: string): string; pairStep1Before: string; pairStep1After: string; pairStep2: string; pairedSubtitle: string;
  appsAsking: string; appsAllowed: string; appsRevoked: string; alwaysAllowed: string; automaticTitle: string; automaticLimit: string;
  importRow: string; importLine: string; exportCopy: string; exportLine: string; restoreCopy: string; restoreLine: string; eraseRow: string;
  groupAuto: string; allowEverything: string; allowLine: string; turnOn: string; allowDuration: string; allowDurationLine: string;
  groupConfirm: string; onThisDevice: string; onThisDeviceLine: string; onDevice(name: string): string; onDeviceLine: string; phonesConfirm: string; phonesConfirmLine: string; asDevice: string; everyTime: string; every(time: string): string; custom: string; never: string;
  groupRequests: string; waitTime: string; waitTimeLine: string;
  groupLock: string; idleRow: string; idleRowLine: string; lastAppRow: string; lastAppRowLine: string;
  groupUnlock: string; helloLine: string; masterRow: string; masterRowLine: string; changeButton: string;
  timeOf(minutes: number): string;
  customTitle: string; customEvery: string; during: string; unitMinutes: string; unitHours: string; customRange: string;
  allowWarning: string; neverTitle: string; neverWarning: string; useNever: string; proofTitle: string; proofBody: string; confirmButton: string; withHello: string;
  updatesRow: string; checkNow: string;

  // Import
  dropOrChoose: string; recognises: string; chooseFile: string; importFormats: string; changeSource: string; inFile: string; newKeys(count: number): string; already(count: number): string; importCount(count: number): string;
};

const plural = (n: number, one: string, many: string) => n === 1 ? one : many;
const span = (minutes: number, es: boolean) => minutes % 60 === 0 && minutes >= 60
  ? `${minutes / 60} ${plural(minutes / 60, es ? "hora" : "hour", es ? "horas" : "hours")}`
  : `${minutes} ${plural(minutes, es ? "minuto" : "minute", es ? "minutos" : "minutes")}`;

export const enHouse: HouseDictionary = {
  sections: "Sections", dockEntries: "Entries", dockGenerator: "Generator", dockSettings: "Settings", updateReady: version => version ? `${version} ready to install` : "Ready to install", updateVault: "Update Vault",
  copyKey: "Copy password", copyUser: "Copy username", openSite: "Open website", copyNumber: "Copy number", copySecurityCode: "Copy code", copyPublic: "Copy public key", useServer: "Use on a server",
  copiedIn: seconds => `Copied · clears in ${seconds} s`, copiedLive: "Copied",
  codeQr: "Show the code's QR", codeQrTitle: "Code in another app", codeQrScan: "Scan with Google Authenticator or another code app", codeQrTooLong: "This code's key is too long for a QR",
  generatedNote: count => `Generated · ${count} characters`, adjust: "Adjust",
  emptyStart: "To get started", emptyAdd: "Add a password", emptyImportLine: "From a browser or another manager", emptyPair: "Pair a device", emptyPairLine: "Approve and unlock from afar",
  saveAsKey: "Save as password",
  allowUntil: time => `Allow everything, until ${time}`, allowUntilRestart: "Allow everything, until restart", stopAllow: "Stop", allowedLead: "Allowed", allowedUntil: time => `until ${time}`, allowedRestart: "until restart", removeHost: "Remove", removeHostFrom: name => `Remove ${name}`, newEntries: count => plural(count, "new entry", "new entries"), conflicting: count => plural(count, "with changes", "with changes"), attached: count => plural(count, "file", "files"),
  welcomeLead: "Passwords, keys and permissions, encrypted.", createVault: "Create a vault", haveOne: "I already have one", withCosmic: "Continue with Cosmic",
  createHeading: "Master password", createLead: "A long phrase that is easy to remember.", passwordLabel: "Password", repeatLabel: "Repeat it", chars: count => `${count} characters`, missing: count => `${count} more needed`, match: "They match",
  recoveryLead: "It opens Vault if the password is forgotten.\nIt is shown only once.", sheetRow: "Sheet saved", savedByHand: "I wrote it down", saveShort: "Save sheet", find: "Search", eraseWithout: "Without the key: erase the vault",
  summaryIdle: time => `Locks after ${time}`, devicesTitle: "Devices", summaryLinked: count => count ? `${count} paired` : "None paired", summaryApps: count => `${count} with access`, summaryNoAccount: "No account", summaryData: "Import, export, erase",
  unlockVault: "Unlock Vault", unlockMissing: "The master password is missing", unlockOnPhone: "Turned on from the phone", optionsOf: name => `Options for ${name}`, linkFirst: "Pair a device", linkOther: "Pair another", devicesNote: "They approve requests and unlock Vault from afar.", lastUse: when => `Last used: ${when}`, momentAgo: "a moment ago", yesterday: "yesterday", inMinutes: n => `${n} min ago`, inHours: n => `${n} h ago`,
  pairHeading: "Pair a device", pairExpiresIn: left => `Expires in ${left}`, pairStep1Before: "Open ", pairStep1After: " on the other device", pairStep2: "Scan the code or type it", pairedSubtitle: "Paired, it now receives requests",
  appsAsking: "Asking for access", appsAllowed: "With access", appsRevoked: "Revoked", alwaysAllowed: "Always allowed", automaticTitle: "Automatic", automaticLimit: "Over the limit, it waited",
  importRow: "Import", importLine: "From a browser or another manager", exportCopy: "Export a copy", exportLine: "Encrypted with its own password", restoreCopy: "Restore a copy", restoreLine: "Adds its entries to this vault", eraseRow: "Erase the vault",
  groupAuto: "Automatic approval", allowEverything: "Allow everything", allowLine: "Approve each request without asking", turnOn: "Turn on", allowDuration: "Duration", allowDurationLine: "The one each request offers",
  groupConfirm: "Ask for confirmation", onThisDevice: "On this device", onThisDeviceLine: "Password or Windows Hello", onDevice: name => `On ${name}`, onDeviceLine: "Requests that come from there", phonesConfirm: "Phone and tablet", phonesConfirmLine: "Fingerprint or face when approving", asDevice: "Same as the device", everyTime: "Every time", every: time => `Every ${time}`, custom: "Custom", never: "Never",
  groupRequests: "Requests", waitTime: "Waiting time", waitTimeLine: "Then the request expires",
  groupLock: "Lock", idleRow: "Inactivity", idleRowLine: "Lock after this time", lastAppRow: "When the last app closes", lastAppRowLine: "Lock when none uses it",
  groupUnlock: "Unlock", helloLine: "Fingerprint, face or PIN instead of the password", masterRow: "Master password", masterRowLine: "The recovery key stays the same", changeButton: "Change",
  timeOf: minutes => span(minutes, false),
  customTitle: "Custom time", customEvery: "Ask for confirmation every", during: "For", unitMinutes: "minutes", unitHours: "hours", customRange: "From 1 minute to 24 hours",
  allowWarning: "Any request will be approved without asking.", neverTitle: "Never ask for confirmation", neverWarning: "Any request could then be approved without a password.", useNever: "Use Never", proofTitle: "Confirm the change", proofBody: "A longer time needs the master password.", confirmButton: "Confirm", withHello: "Windows Hello",
  updatesRow: "Updates", checkNow: "Check",

  dropOrChoose: "Drop the file or choose it", recognises: "Vault recognises where it comes from", chooseFile: "Choose file", importFormats: "Chrome, Firefox, 1Password, Bitwarden, Apple, KeePass, CSV and .env. It is read only on this device.", changeSource: "Change", inFile: "In the file",
  newKeys: count => plural(count, "new entry", "new entries"), already: count => plural(count, "already there, not repeated", "already there, not repeated"), importCount: count => `Import ${count}`,
};

export const esHouse: HouseDictionary = {
  sections: "Secciones", dockEntries: "Entradas", dockGenerator: "Generador", dockSettings: "Ajustes", updateReady: version => version ? `${version} lista para instalar` : "Lista para instalar", updateVault: "Actualizar Vault",
  copyKey: "Copiar clave", copyUser: "Copiar usuario", openSite: "Abrir sitio", copyNumber: "Copiar número", copySecurityCode: "Copiar código", copyPublic: "Copiar clave pública", useServer: "Usar en un servidor",
  copiedIn: seconds => `Copiada · se borra en ${seconds} s`, copiedLive: "Copiada",
  codeQr: "Ver QR del código", codeQrTitle: "Código en otra app", codeQrScan: "Escanear con Google Authenticator u otra app de códigos", codeQrTooLong: "La clave de este código es demasiado larga para un QR",
  generatedNote: count => `Generada · ${count} caracteres`, adjust: "Ajustar",
  emptyStart: "Para empezar", emptyAdd: "Agregar una clave", emptyImportLine: "De un navegador u otro administrador", emptyPair: "Vincular un dispositivo", emptyPairLine: "Aprobar y desbloquear desde lejos",
  saveAsKey: "Guardar como clave",
  allowUntil: time => `Permitir todo, hasta las ${time}`, allowUntilRestart: "Permitir todo, hasta reiniciar", stopAllow: "Detener", allowedLead: "Permitido", allowedUntil: time => `hasta ${time}`, allowedRestart: "hasta reiniciar", removeHost: "Quitar", removeHostFrom: name => `Quitar ${name}`, newEntries: count => plural(count, "entrada nueva", "entradas nuevas"), conflicting: count => plural(count, "con cambios", "con cambios"), attached: count => plural(count, "archivo", "archivos"),
  welcomeLead: "Contraseñas, claves y permisos, cifrados.", createVault: "Crear una bóveda", haveOne: "Ya tengo una", withCosmic: "Continuar con Cosmic",
  createHeading: "Contraseña maestra", createLead: "Una frase larga y fácil de recordar.", passwordLabel: "Contraseña", repeatLabel: "Repetirla", chars: count => `${count} caracteres`, missing: count => `Faltan ${count}`, match: "Coinciden",
  recoveryLead: "Abre Vault si se olvida la contraseña.\nSe muestra una sola vez.", sheetRow: "Hoja guardada", savedByHand: "La anoté a mano", saveShort: "Guardar hoja", find: "Buscar", eraseWithout: "Sin la clave: borrar la bóveda",
  summaryIdle: time => `Bloqueo a los ${time}`, devicesTitle: "Dispositivos", summaryLinked: count => count === 0 ? "Ninguno vinculado" : count === 1 ? "1 vinculado" : `${count} vinculados`, summaryApps: count => `${count} con acceso`, summaryNoAccount: "Sin cuenta", summaryData: "Importar, exportar, borrar",
  unlockVault: "Desbloquear Vault", unlockMissing: "Falta la contraseña maestra", unlockOnPhone: "Se activa en el celular", optionsOf: name => `Opciones de ${name}`, linkFirst: "Vincular un dispositivo", linkOther: "Vincular otro", devicesNote: "Aprueban pedidos y desbloquean Vault desde lejos.", lastUse: when => `Último uso: ${when}`, momentAgo: "hace un momento", yesterday: "ayer", inMinutes: n => `hace ${n} min`, inHours: n => `hace ${n} h`,
  pairHeading: "Vincular un dispositivo", pairExpiresIn: left => `Vence en ${left}`, pairStep1Before: "Abrir ", pairStep1After: " en el otro dispositivo", pairStep2: "Escanear el código o escribirlo", pairedSubtitle: "Vinculado, ya recibe pedidos",
  appsAsking: "Piden acceso", appsAllowed: "Con acceso", appsRevoked: "Revocadas", alwaysAllowed: "Permitidos siempre", automaticTitle: "Automático", automaticLimit: "Superó el límite y esperó",
  importRow: "Importar", importLine: "De un navegador u otro administrador", exportCopy: "Exportar una copia", exportLine: "Cifrada con una contraseña propia", restoreCopy: "Restaurar una copia", restoreLine: "Suma sus entradas a esta bóveda", eraseRow: "Borrar la bóveda",
  groupAuto: "Aprobación automática", allowEverything: "Permitir todo", allowLine: "Aprobar cada pedido sin preguntar", turnOn: "Activar", allowDuration: "Duración", allowDurationLine: "La que se ofrece en cada pedido",
  groupConfirm: "Pedir confirmación", onThisDevice: "En este dispositivo", onThisDeviceLine: "Contraseña o Windows Hello", onDevice: name => `En ${name}`, onDeviceLine: "Pedidos que llegan de ahí", phonesConfirm: "Celular y tablet", phonesConfirmLine: "Huella o rostro al aprobar", asDevice: "Según el dispositivo", everyTime: "Cada vez", every: time => `Cada ${time}`, custom: "Personalizado", never: "Nunca",
  groupRequests: "Pedidos", waitTime: "Tiempo de espera", waitTimeLine: "Después el pedido vence",
  groupLock: "Bloqueo", idleRow: "Sin uso", idleRowLine: "Bloquear tras este tiempo", lastAppRow: "Al cerrar la última app", lastAppRowLine: "Bloquear cuando ninguna lo usa",
  groupUnlock: "Desbloqueo", helloLine: "Huella, rostro o PIN en lugar de la contraseña", masterRow: "Contraseña maestra", masterRowLine: "La clave de recuperación no cambia", changeButton: "Cambiar",
  timeOf: minutes => span(minutes, true),
  customTitle: "Tiempo personalizado", customEvery: "Pedir confirmación cada", during: "Durante", unitMinutes: "minutos", unitHours: "horas", customRange: "De 1 minuto a 24 horas",
  allowWarning: "Cualquier pedido se aprobará sin preguntar.", neverTitle: "Nunca pedir confirmación", neverWarning: "Cualquier pedido se podrá aprobar sin contraseña.", useNever: "Usar Nunca", proofTitle: "Confirmar el cambio", proofBody: "Un tiempo más largo pide la contraseña maestra.", confirmButton: "Confirmar", withHello: "Windows Hello",
  updatesRow: "Actualizaciones", checkNow: "Buscar",

  dropOrChoose: "Soltar el archivo o elegirlo", recognises: "Vault reconoce de dónde viene", chooseFile: "Elegir archivo", importFormats: "Chrome, Firefox, 1Password, Bitwarden, Apple, KeePass, CSV y .env. Se lee solo en este dispositivo.", changeSource: "Cambiar", inFile: "En el archivo",
  newKeys: count => plural(count, "clave nueva", "claves nuevas"), already: count => plural(count, "ya estaba, no se repite", "ya estaban, no se repiten"), importCount: count => `Importar ${count}`,
};
