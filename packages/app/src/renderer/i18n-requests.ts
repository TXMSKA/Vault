// The words of the locked screen and of the request cards. Spanish is impersonal.
const count = (n: number, one: string, many: string) => n === 1 ? one : many;
export type RequestsDictionary = {
  lockedTitle: string;
  useRecovery: string;
  recoveryKeyUse: string;
  folder: string;
  file: string;
  signingKey: string;
  site: string;
  account: string;
  apiKey: string;
  sshKey: string;
  sshWants(app: string): string;
  appAsk(name: string): string; appAgentSub: string; appBrowserSub: string;
  appAgentReads: string; appAgentNote: string; appBrowserReads: string; appBrowserNote: string; appAllReads: string; appAllNote: string;
  requestsTitle(count: number): string;
  viewAll: string;
  rejectEvery: string;
  unlockApprove: string;
  unlockConnect: string;
  unlockSign: string;
  unlockAllow: string;
  approveEverything: string;
  ruleNotKept: string;
  allowLabel: string;
  allowOnce: string;
  allowAlways: string;
  allowFor(time: string): string;
  allowRestart: string;
  allowCustom: string;
  lockForGood: string;
  phone: string;
  phoneWaiting: string;
  phoneRejected: string;
  phoneExpired: string;
  alsoPhone: string;
  programAsks(app: string): string;
  helloNoAnswer: string;
  unlockInProgress: string;
  working: string;
  heldRequests(count: number): string;
  lockedAsks(app: string, id: string): string;
  lockedReason(reason: string): string;
  helloTitle: string;
  helloBody: string;
  helloConfirm: string;
  helloWaiting: string;
  runAsk(count: number): string;
  permissionAsk: string;
  keyAsk: string;
  unlockAsk: string;
  sshUnlockAsk: string;
  permissionNote: string;
  keyNote(app: string): string;
  askKey: string;
  askEnv: string;
  askValue: string;
  askOnce: string;
  askExists(name: string, env: boolean, fields?: number, files?: number): string;
  askEntry(kind: string): string;
  askChoose: string;
  askChooseFile(label: string): string;
  askDropHere: string;
  askDropShort: string;
  askFilesSize: string;
  askFileEmpty: string;
  askChangeFile: string;
  askOneFile: string;
  askWaitingFile: string;
  askReadingFile: string;
  askFilesFull: string;
  pickAsk: string;
  pickSearch: string;
  pickNoMatch: string;
  pickNoKeys: string;
  pickNoKeysBody: string;
  pickNotAllowed(app: string): string;
  pickAdds(app: string): string;
  queueOf(index: number, count: number): string;
  moreCommands(count: number): string;
  runFolder(path: string): string;
  approveCount(count: number): string;
  reviewGone: string;
  batchFailed(count: number): string;
  runMissing(project: string): string;
  runAmbiguous(project: string): string;
  expires(minutes: number): string;
  approve: string;
  reject: string;
  useHello: string;
  usePassword: string;
  proofLapsed: string;
  requestExpired: string;
  requestAnswered: string;
};
export const enRequests: RequestsDictionary = {
  lockedTitle: "Vault is locked",
  useRecovery: "Recover",
  recoveryKeyUse: "Use the recovery key",
  folder: "Folder",
  file: "File",
  signingKey: "Signing key",
  site: "Site",
  account: "Account",
  apiKey: "API key",
  sshKey: "SSH key",
  sshWants: app => `${app} wants to connect over SSH`,
  appAsk: name => `Allow ${name}`, appAgentSub: "First request to Vault", appBrowserSub: "Vault extension",
  appAgentReads: "Ask for commands and keys", appAgentNote: "Each request is approved apart", appBrowserReads: "Website passwords", appBrowserNote: "Fill and save", appAllReads: "Every entry", appAllNote: "Read and save",
  requestsTitle: n => count(n, "1 request", `${n} requests`),
  viewAll: "View all",
  rejectEvery: "Reject all",
  unlockApprove: "Unlock and approve",
  unlockConnect: "Unlock and connect",
  unlockSign: "Unlock and sign",
  unlockAllow: "Unlock and allow",
  approveEverything: "Approve everything",
  ruleNotKept: "Approved. The rule for next time could not be saved.",
  allowLabel: "Allow",
  allowOnce: "Once",
  allowAlways: "This request from now on",
  allowFor: time => `Everything for ${time}`,
  allowRestart: "Everything until restart",
  allowCustom: "Everything, custom",
  lockForGood: "Lock completely",
  phone: "Phone",
  phoneWaiting: "Waiting for the phone",
  phoneRejected: "Rejected on the phone",
  phoneExpired: "Nobody answered on the phone",
  alsoPhone: "It can also be approved on the phone",
  programAsks: app => `${app} asks to unlock Vault`,
  helloNoAnswer: "Windows did not answer",
  unlockInProgress: "Another unlock is in progress",
  working: "Unlocking",
  heldRequests: n => count(n, "1 request is waiting", `${n} requests are waiting`),
  lockedAsks: (app, id) => `${app} (${id}) asks to unlock Vault.`,
  lockedReason: reason => `Reason given: ${reason}`,
  helloTitle: "Waiting for Windows Hello",
  helloBody: "Confirm it is you in the Windows Security window.",
  helloConfirm: "Confirm in the Windows Security window.",
  helloWaiting: "Waiting",
  runAsk: n => `Run ${n} ${count(n, "command", "commands")}`,
  permissionAsk: "Import passwords",
  keyAsk: "Use an API key",
  unlockAsk: "Unlock Vault",
  sshUnlockAsk: "Unlock and connect",
  permissionNote: "It can add passwords until its access is revoked.",
  keyNote: app => `${app} reads it on each request and keeps no copy.`,
  askKey: "Enter API key",
  askEnv: "Enter environment",
  askValue: "Value",
  askOnce: "Use once",
  askExists: (name, env, fields, files) => `${name} already exists: ${!env ? "Save creates another." : !files ? "Save updates its variables." : `${fields ? "Save updates its variables and adds" : "Save adds"} the ${files === 1 ? "file" : "files"}.`}`,
  askEntry: kind => ({ login: "Enter login", card: "Enter card", doc: "Enter document", note: "Enter note", key: "Enter key" } as Record<string, string>)[kind] ?? "Enter details",
  askChoose: "Choose file",
  askChooseFile: label => `Choose file: ${label}`,
  askDropHere: "Drop the file here",
  askDropShort: "Drop here",
  askFileEmpty: "The file is empty",
  askChangeFile: "Change file",
  askOneFile: "One file only. None was taken.",
  askWaitingFile: "Waiting for the file",
  askReadingFile: "Reading the file",
  askFilesFull: "An entry holds up to 50 files.",
  askFilesSize: "The files of one entry can add up to 80 MB.",
  pickAsk: "Choose key",
  pickSearch: "Search",
  pickNoMatch: "No keys match.",
  pickNoKeys: "Vault has no API keys.",
  pickNoKeysBody: "Keys added in Vault appear here.",
  pickNotAllowed: app => `Not allowed for ${app} yet`,
  pickAdds: app => `Once allowed, ${app} is added to this key and keeps no copy.`,
  queueOf: (index, n) => `${index} of ${n}`,
  moreCommands: n => `+${n} more`,
  runFolder: path => `Folder: ${path}`,
  approveCount: n => `Approve ${n}`,
  reviewGone: "The requests changed. Review them again.",
  batchFailed: n => n === 1 ? "1 request could not be approved." : `${n} requests could not be approved.`,
  runMissing: project => `"${project}" is not in Vault, so approving fails.`,
  runAmbiguous: project => `"${project}" names more than one entry in Vault, so approving fails.`,
  expires: minutes => minutes < 1 ? "This request has expired." : `Expires in ${minutes} ${count(minutes, "minute", "minutes")}.`,
  approve: "Approve",
  reject: "Reject",
  useHello: "Use Windows Hello",
  usePassword: "Use master password",
  proofLapsed: "The earlier confirmation has expired. Confirm again.",
  requestExpired: "This request has expired.",
  requestAnswered: "This request was already answered.",
};
export const esRequests: RequestsDictionary = {
  lockedTitle: "Vault está bloqueado",
  useRecovery: "Recuperar",
  recoveryKeyUse: "Usar la clave de recuperación",
  folder: "Carpeta",
  file: "Archivo",
  signingKey: "Clave de firma",
  site: "Sitio",
  account: "Cuenta",
  apiKey: "Clave de API",
  sshKey: "Clave SSH",
  sshWants: app => `${app} quiere conectar por SSH`,
  appAsk: name => `Permitir ${name}`, appAgentSub: "Primer pedido a Vault", appBrowserSub: "Extensión de Vault",
  appAgentReads: "Pedir comandos y claves", appAgentNote: "Cada pedido se aprueba aparte", appBrowserReads: "Claves de sitios web", appBrowserNote: "Completar y guardar", appAllReads: "Todas las entradas", appAllNote: "Leer y guardar",
  requestsTitle: n => count(n, "1 pedido", `${n} pedidos`),
  viewAll: "Ver todos",
  rejectEvery: "Rechazar todo",
  unlockApprove: "Desbloquear y aprobar",
  unlockConnect: "Desbloquear y conectar",
  unlockSign: "Desbloquear y firmar",
  unlockAllow: "Desbloquear y permitir",
  approveEverything: "Aprobar todo",
  ruleNotKept: "Aprobado. No se pudo guardar la regla para la próxima vez.",
  allowLabel: "Permitir",
  allowOnce: "Una vez",
  allowAlways: "Siempre este pedido",
  allowFor: time => `Todo por ${time}`,
  allowRestart: "Todo hasta reiniciar",
  allowCustom: "Todo, personalizado",
  lockForGood: "Bloquear del todo",
  phone: "Celular",
  phoneWaiting: "Esperando al celular",
  phoneRejected: "Rechazado en el celular",
  phoneExpired: "Nadie respondió en el celular",
  alsoPhone: "También se puede aprobar en el celular",
  programAsks: app => `${app} pide desbloquear Vault`,
  helloNoAnswer: "Windows no respondió",
  unlockInProgress: "Hay otro desbloqueo en curso",
  working: "Desbloqueando",
  heldRequests: n => count(n, "Hay 1 pedido en espera", `Hay ${n} pedidos en espera`),
  lockedAsks: (app, id) => `${app} (${id}) pide desbloquear Vault.`,
  lockedReason: reason => `Motivo indicado: ${reason}`,
  helloTitle: "Esperando a Windows Hello",
  helloBody: "Confirmar la identidad en la ventana de Seguridad de Windows.",
  helloConfirm: "Confirmar en la ventana de Seguridad de Windows.",
  helloWaiting: "Esperando",
  runAsk: n => `Ejecutar ${n} ${count(n, "comando", "comandos")}`,
  permissionAsk: "Importar contraseñas",
  keyAsk: "Usar una clave de API",
  unlockAsk: "Desbloquear Vault",
  sshUnlockAsk: "Desbloquear y conectar",
  permissionNote: "Podrá agregar contraseñas hasta que se revoque su acceso.",
  keyNote: app => `${app} la lee en cada pedido y no guarda copia.`,
  askKey: "Ingresar clave de API",
  askEnv: "Ingresar entorno",
  askValue: "Valor",
  askOnce: "Usar una vez",
  askExists: (name, env, fields, files) => `Ya existe ${name}: ${!env ? "Guardar crea otra." : !files ? "Guardar actualiza sus variables." : `${fields ? "Guardar actualiza sus variables y agrega" : "Guardar agrega"} ${files === 1 ? "el archivo" : "los archivos"}.`}`,
  askEntry: kind => ({ login: "Ingresar inicio de sesión", card: "Ingresar tarjeta", doc: "Ingresar documento", note: "Ingresar nota", key: "Ingresar clave" } as Record<string, string>)[kind] ?? "Ingresar datos",
  askChoose: "Elegir archivo",
  askChooseFile: label => `Elegir archivo: ${label}`,
  askDropHere: "Soltar el archivo aquí",
  askDropShort: "Soltar aquí",
  askFileEmpty: "El archivo está vacío",
  askChangeFile: "Cambiar archivo",
  askOneFile: "Se admite un solo archivo. No se tomó ninguno.",
  askWaitingFile: "Esperando el archivo",
  askReadingFile: "Leyendo el archivo",
  askFilesFull: "Una entrada admite hasta 50 archivos.",
  askFilesSize: "Los archivos de una entrada pueden sumar hasta 80 MB.",
  pickAsk: "Elegir clave",
  pickSearch: "Buscar",
  pickNoMatch: "Ninguna clave coincide.",
  pickNoKeys: "Vault no tiene claves de API.",
  pickNoKeysBody: "Las claves que se agreguen en Vault aparecen aquí.",
  pickNotAllowed: app => `Aún no permitida para ${app}`,
  pickAdds: app => `Al permitirla, ${app} se suma a esta clave y no guarda copia.`,
  queueOf: (index, n) => `${index} de ${n}`,
  moreCommands: n => `+${n} más`,
  runFolder: path => `Carpeta: ${path}`,
  approveCount: n => `Aprobar ${n}`,
  reviewGone: "Los pedidos cambiaron. Revisarlos de nuevo.",
  batchFailed: n => n === 1 ? "No se pudo aprobar 1 pedido." : `No se pudieron aprobar ${n} pedidos.`,
  runMissing: project => `"${project}" no está en Vault, así que aprobar falla.`,
  runAmbiguous: project => `"${project}" nombra más de una entrada de Vault, así que aprobar falla.`,
  expires: minutes => minutes < 1 ? "Este pedido venció." : `Vence en ${minutes} ${count(minutes, "minuto", "minutos")}.`,
  approve: "Aprobar",
  reject: "Rechazar",
  useHello: "Usar Windows Hello",
  usePassword: "Usar contraseña maestra",
  proofLapsed: "La confirmación anterior venció. Confirmar de nuevo.",
  requestExpired: "Este pedido venció.",
  requestAnswered: "Este pedido ya tuvo respuesta.",
};
