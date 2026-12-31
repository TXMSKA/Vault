// Vault phone app: the words, in English and in Spanish. The language is picked once from the browser (es* is Spanish, anything else English).
// Spanish uses the desktop Vault's words for the same things (Vincular, Aprobar, Rechazar, Permitir, Denegar, Ajustes, Historial, Clave de acceso), impersonal, and "pedido" for a request.

const lang = () => {
  let l = '';
  try { l = String((navigator.languages && navigator.languages[0]) || navigator.language || ''); } catch { /* ignore */ }
  return /^es(\b|-|_)/i.test(l) ? 'es' : 'en';
};
export const LANG = lang();
const rawLocale = () => { try { return navigator.language || 'es'; } catch { return 'es'; } };
export const LOCALE = LANG === 'es' ? rawLocale() : 'en-GB';

export const EN = {
  // welcome
  welcomeSub: 'Approve Vault requests from afar.', signIn: 'Continue with Cosmic',
  // pair
  pair: 'Pair', pairTitle: 'Pair Vault', pairLead: 'In Vault: Settings, Devices.',
  scanQr: 'Scan QR', scanHint: 'Point at the QR', scanNoCam: 'Camera unavailable', orCode: 'or type the code',
  close: 'Close', back: 'Back',
  codeChecking: 'Checking', codeInvalid: 'That code is not valid. Ask Vault for a new one.', codeOffline: 'No connection. Check the connection and try again.',
  codePart: (i) => `Code part ${i}`,
  confirmLead: 'Create the passkey that approves its requests.', confirm: 'Create passkey', pairing: 'Pairing',
  pairedName: (n) => `${n} paired`, pairedLead: 'Settings to use Vault from afar.', pairedNotify: 'When a request arrives', fromDevice: 'From this device', done: 'Done',
  // notes (internal keys shown as text)
  Cancelled: 'Cancelled', Failed: 'Failed', Offline: 'Offline', Invalid: 'Invalid', Expired: 'Expired', Timeout: 'Timeout', Sending: 'Sending',
  // list
  requests: 'Requests', history: 'History', settings: 'Settings', sections: 'Sections',
  nRequests: (n) => (n === 1 ? '1 request' : `${n} requests`),
  allFailed: (n) => (n === 1 ? '1 request was not answered.' : `${n} requests were not answered.`),
  nothing: 'Nothing pending', nothingSub: 'Requests appear here as they arrive.',
  noticeTimeout: ['Vault did not answer.', 'It may be locked. Unlock it and try again.'],
  noticeOffline: ['No connection.', 'Check the connection and try again.'],
  noticeLockedTimeout: ['Vault did not answer.', 'It may be locked. The request to unlock arrives here when something needs it.'],
  noticeUnlockTimeout: ['Vault did not answer.', 'Check that the device is on and connected, and try again.'],
  // request
  nextRequest: 'Next request', ofN: (i, n) => `${i} of ${n}`, left: (t) => `${t} left`, scrollHint: 'Scroll to read all', retry: 'Retry',
  resolveAll: 'Resolve all', viewAll: 'View all', rejectAll: 'Reject all', readAll: 'Read to the end', optionsFor: (n) => `Options for ${n}`,
  lockedNote: 'Vault is locked', unlockApprove: 'Unlock and approve', unlockConnect: 'Unlock and connect', unlockSign: 'Unlock and sign',
  approve: 'Approve', reject: 'Reject', allow: 'Allow', deny: 'Deny',
  choiceLabel: 'Allow', allowOnce: 'Once', allowAlways: 'Always this request', allowFor: (d) => `Everything for ${d}`, allowRestart: 'Everything until restart', allowCustom: 'Everything, custom', allowRange: 'Choose 1 minute to 24 hours, with 0 to 59 minutes in the minutes field.',
  allowWarn: 'Any request will be approved without asking.', approveEverything: 'Approve all', nHours: (n) => (n === 1 ? '1 hour' : `${n} hours`), nMinutes: (n) => (n === 1 ? '1 minute' : `${n} minutes`),
  hoursLabel: 'Hours', minutesLabel: 'Minutes', accept: 'Accept', allUntil: (h) => `Allowing everything until ${h}`, allUntilRestart: 'Allowing everything until restart', allStop: 'Stop',
  hAuto: 'Automatic', pushEnded: (c) => `Automatic approval ended on ${c}.`,
  fReason: 'Reason', fWaits: 'Waiting', tConnect: 'Connect over SSH', tAsk: 'Enter details', unlock: 'Unlock', rUnlocked: 'Vault unlocked',
  uSsh: (a) => `${a} wants to connect over SSH`, uAsk: (a) => `${a} asks for details`, uOpen: (a) => `${a} needs Vault open`,
  // unlocking Vault from this phone
  unlockTitle: 'Unlock Vault', uReady: 'To confirm in Vault', uNone: 'Not supported', uRepair: 'Pair again to unlock',
  uNoPrf: 'This device cannot unlock Vault: its passkey gives no key for it.', uCancelled: 'Cancelled', uFailed: 'It could not be turned on. Try again.', uOffline: 'No connection. Check the connection and try again.',
  fComputer: 'Device', fFolder: 'Folder', fTarget: 'Target', fApp: 'App', fKey: 'Key', fLabel: 'Label', fSha: 'SHA-256', fSite: 'Site', fAccount: 'Account',
  tApp: (name) => `Allow ${name}`, appAgent: 'Ask for commands and keys', appAgentNote: 'Each request is approved apart', appBrowser: 'Website passwords', appBrowserNote: 'Fill and save', appAll: 'Every entry', appAllNote: 'Read and save',
  // review before approving several
  approveN: (n) => `Approve ${n}`, approveOn: (n, name) => `Approve ${n} on ${name}`, tPasskeyNew: 'Create a passkey', tPasskeyIn: 'Sign in with passkey',
  // sheets
  unpair: 'Unpair', cancel: 'Cancel', unpairTitle: (n) => `Unpair ${n}`, unpairSub: 'Stops approving its requests',
  unpairBody: 'It is removed in Vault too and pending requests expire. To use it again, pair again.',
  install: 'Install', installVault: 'Install Vault', installSub: 'Needed to get notifications', installBefore: 'Before signing in', addHome: 'Add to Home Screen',
  installStep1: 'Tap <strong>Share</strong> in Safari.', installStep2: 'Choose <strong>Add to Home Screen</strong>.', installStep3: 'Open Vault from the new icon.',
  installAndroid: 'Android: open the browser menu, then <strong>Install app</strong>.', installSkip: 'Go on without installing',
  // results
  rApproved: 'Approved', rAllowed: 'Allowed', rRejected: 'Rejected', rDenied: 'Denied', rExpired: 'Expired', rAnswered: 'Answered elsewhere', rFailed: 'Failed',
  expiredLine: (n) => `${n >= 60 && n % 60 === 0 ? (n === 60 ? '1 hour' : `${n / 60} hours`) : n === 1 ? '1 minute' : `${n} minutes`} passed with no answer. Nothing was run.`, backToRequests: 'Back to requests', sshRepeat: 'If the connection already closed, run the command again within 5 minutes: this answer covers it.',
  approvedOther: 'Approved on another device', rejectedOther: 'Rejected on another device', answeredOn: (c) => `Answered on ${c}`, openVault: 'Open Vault on the device to see the result.',
  reasons: { not_saved: 'Could not save the rule. The next request will ask again', signature: 'Invalid signature', expired: 'Expired', locked: 'Vault is locked', unknown: 'Vault no longer has this request', replay: 'Already answered', share: 'This device\'s key does not match. Turn unlock off and on again.', box: 'This device\'s key does not match. Turn unlock off and on again.', phone: 'This device may no longer unlock Vault.', stale: 'The unlock data is out of date. Unlock Vault once on the device.', counter: 'The passkey\'s counter went back. Pair the phone again.' }, notAccepted: 'Not accepted',
  // states
  sOffline: 'Offline', sOfflineB: 'Requests arrive when it returns.',
  silentTitle: (n) => `${n} is not answering`, silentBody: (t) => `Last connection: ${t}. Check that it is on.`,
  removedTitle: 'Device unpaired', removedBody: 'Pair again to approve requests.',
  // history
  fAll: 'All', fApproved: 'Approved', fRejected: 'Rejected', fFailedF: 'Failed', fExpiredF: 'Expired', hUnlocked: 'Unlocked',
  today: 'Today', yesterday: 'Yesterday', noHistory: 'No history', noHistoryRest: 'Answers stay on this device only.',
  // settings
  account: 'Account', signOut: 'Sign out', computers: 'Devices', pairedSub: (d) => `paired ${d}`,
  pairAnother: 'Pair another', nComputers: (n) => `${n} devices`, stConnected: 'Connected', stOffline: 'Offline', stSilent: 'Not answering', stRemoved: 'Removed', stPaired: 'Waiting',
  // sign in
  signingIn: 'Signing in', signinFailed: 'Sign-in did not finish. Try again.', signinExpired: 'That sign-in expired. Try again.', signinOffline: 'No connection. Check the connection and try again.',
  signinDevices: 'This Cosmic account reached its device limit. Remove a device from the account and sign in again.',
  // notifications
  notifications: 'Notifications', newRequests: 'New requests', tellHere: 'Tell on this device', nBlocked: 'Blocked by the system', nUnsupported: 'Not supported', nHome: 'Add to Home Screen first',
  nFailed: 'Notifications could not be turned on.', pushWaits: (c) => `A request is waiting on ${c}.`,
  // unsupported
  unsupported: 'Browser not supported', unsupportedBody: 'Vault needs passkeys. Open this page in a current Safari or Chrome.',
};

export const ES = {
  welcomeSub: 'Aprobar los pedidos de Vault desde lejos.', signIn: 'Continuar con Cosmic',
  pair: 'Vincular', pairTitle: 'Vincular Vault', pairLead: 'En Vault: Ajustes, Dispositivos.',
  scanQr: 'Escanear QR', scanHint: 'Apuntar al QR', scanNoCam: 'Cámara no disponible', orCode: 'o escribir el código',
  close: 'Cerrar', back: 'Volver',
  codeChecking: 'Verificando', codeInvalid: 'Ese código no es válido. Pedir uno nuevo en Vault.', codeOffline: 'Sin conexión. Revisar la conexión y volver a intentar.',
  codePart: (i) => `Parte ${i} del código`,
  confirmLead: 'Crear la clave de acceso que aprueba sus pedidos.', confirm: 'Crear clave de acceso', pairing: 'Vinculando',
  pairedName: (n) => `${n} vinculado`, pairedLead: 'Ajustes para usar Vault desde lejos.', pairedNotify: 'Al llegar un pedido', fromDevice: 'Desde este dispositivo', done: 'Listo',
  Cancelled: 'Cancelado', Failed: 'Falló', Offline: 'Sin conexión', Invalid: 'No válido', Expired: 'Venció', Timeout: 'Tiempo agotado', Sending: 'Enviando',
  requests: 'Pedidos', history: 'Historial', settings: 'Ajustes', sections: 'Secciones',
  nRequests: (n) => (n === 1 ? '1 pedido' : `${n} pedidos`),
  allFailed: (n) => (n === 1 ? 'No se pudo responder 1 pedido.' : `No se pudieron responder ${n} pedidos.`),
  nothing: 'Nada pendiente', nothingSub: 'Los pedidos aparecen aquí apenas llegan.',
  noticeTimeout: ['Vault no respondió.', 'Puede estar bloqueado. Desbloquearlo y volver a intentar.'],
  noticeOffline: ['Sin conexión.', 'Revisar la conexión y volver a intentar.'],
  noticeLockedTimeout: ['Vault no respondió.', 'Puede estar bloqueado. El pedido de desbloqueo llega aquí cuando algo lo necesite.'],
  noticeUnlockTimeout: ['Vault no respondió.', 'Revisar que el dispositivo esté encendido y conectado, y volver a intentar.'],
  nextRequest: 'Siguiente pedido', ofN: (i, n) => `${i} de ${n}`, left: (t) => `Quedan ${t}`, scrollHint: 'Deslizar para leer todo', retry: 'Reintentar',
  resolveAll: 'Resolver todo', viewAll: 'Ver todos', rejectAll: 'Rechazar todo', readAll: 'Leer hasta el final', optionsFor: (n) => `Opciones de ${n}`,
  lockedNote: 'Vault está bloqueado', unlockApprove: 'Desbloquear y aprobar', unlockConnect: 'Desbloquear y conectar', unlockSign: 'Desbloquear y firmar',
  approve: 'Aprobar', reject: 'Rechazar', allow: 'Permitir', deny: 'Denegar',
  choiceLabel: 'Permitir', allowOnce: 'Una vez', allowAlways: 'Siempre este pedido', allowFor: (d) => `Todo por ${d}`, allowRestart: 'Todo hasta reiniciar', allowCustom: 'Todo, personalizado', allowRange: 'Elegir de 1 minuto a 24 horas, con 0 a 59 en el campo de minutos.',
  allowWarn: 'Cualquier pedido se aprobará sin preguntar.', approveEverything: 'Aprobar todo', nHours: (n) => (n === 1 ? '1 hora' : `${n} horas`), nMinutes: (n) => (n === 1 ? '1 minuto' : `${n} minutos`),
  hoursLabel: 'Horas', minutesLabel: 'Minutos', accept: 'Aceptar', allUntil: (h) => `Permitir todo, hasta las ${h}`, allUntilRestart: 'Permitir todo, hasta reiniciar', allStop: 'Detener',
  hAuto: 'Automático', pushEnded: (c) => `Terminó la aprobación automática en ${c}.`,
  fReason: 'Motivo', fWaits: 'En espera', tConnect: 'Conectar por SSH', tAsk: 'Ingresar datos', unlock: 'Desbloquear', rUnlocked: 'Vault desbloqueado',
  uSsh: (a) => `${a} quiere conectar por SSH`, uAsk: (a) => `${a} pide datos`, uOpen: (a) => `${a} necesita Vault abierto`,
  unlockTitle: 'Desbloquear Vault', uReady: 'Falta confirmar en Vault', uNone: 'No compatible', uRepair: 'Vincular de nuevo para desbloquear',
  uNoPrf: 'Este dispositivo no puede desbloquear Vault: su clave de acceso no da una clave para eso.', uCancelled: 'Cancelado', uFailed: 'No se pudo activar. Volver a intentar.', uOffline: 'Sin conexión. Revisar la conexión y volver a intentar.',
  fComputer: 'Dispositivo', fFolder: 'Carpeta', fTarget: 'Destino', fApp: 'App', fKey: 'Clave', fLabel: 'Etiqueta', fSha: 'SHA-256', fSite: 'Sitio', fAccount: 'Cuenta',
  appAgent: 'Pedir comandos y claves', appAgentNote: 'Cada pedido se aprueba aparte', appBrowser: 'Claves de sitios web', appBrowserNote: 'Completar y guardar', appAll: 'Todas las entradas', appAllNote: 'Leer y guardar',
  approveN: (n) => `Aprobar ${n}`, approveOn: (n, name) => `Aprobar ${n} en ${name}`, tPasskeyNew: 'Crear clave de acceso', tPasskeyIn: 'Entrar con clave de acceso',
  unpair: 'Desvincular', cancel: 'Cancelar', unpairTitle: (n) => `Desvincular ${n}`, unpairSub: 'Deja de aprobar sus pedidos',
  unpairBody: 'También se quita en Vault y los pedidos pendientes vencen. Para volver a usarlo hay que vincular de nuevo.',
  install: 'Instalar', installVault: 'Instalar Vault', installSub: 'Necesario para recibir avisos', installBefore: 'Antes de iniciar sesión', addHome: 'Agregar a inicio',
  installStep1: 'Tocar <strong>Compartir</strong> en Safari.', installStep2: 'Elegir <strong>Agregar a inicio</strong>.', installStep3: 'Abrir Vault desde el ícono nuevo.',
  installAndroid: 'Android: abrir el menú del navegador y tocar <strong>Instalar app</strong>.', installSkip: 'Seguir sin instalar',
  rApproved: 'Aprobado', rAllowed: 'Permitido', rRejected: 'Rechazado', rDenied: 'Denegado', rExpired: 'Vencido', rAnswered: 'Respondido en otro lugar', rFailed: 'Falló',
  expiredLine: (n) => `${n >= 60 && n % 60 === 0 ? (n === 60 ? 'Pasó 1 hora' : `Pasaron ${n / 60} horas`) : n === 1 ? 'Pasó 1 minuto' : `Pasaron ${n} minutos`} sin respuesta. No se ejecutó nada.`, backToRequests: 'Volver a pedidos', sshRepeat: 'Si la conexión ya se cerró, repetir el comando antes de 5 minutos: este permiso lo cubre.',
  approvedOther: 'Aprobado en otro dispositivo', rejectedOther: 'Rechazado en otro dispositivo', answeredOn: (c) => `Respondido en ${c}`, openVault: 'Abrir Vault en el dispositivo para ver el resultado.',
  reasons: { not_saved: 'No se pudo guardar la regla. El próximo pedido vuelve a preguntar', signature: 'Firma no válida', expired: 'Vencido', locked: 'Vault está bloqueado', unknown: 'Vault ya no tiene este pedido', replay: 'Ya respondido', share: 'La clave de este dispositivo no coincide. Desactivar el desbloqueo y volver a activarlo.', box: 'La clave de este dispositivo no coincide. Desactivar el desbloqueo y volver a activarlo.', phone: 'Este dispositivo ya no puede desbloquear Vault.', stale: 'Los datos de desbloqueo están desactualizados. Desbloquear Vault una vez en el dispositivo.', counter: 'El contador de la clave de acceso retrocedió. Vincular el celular de nuevo.' }, notAccepted: 'No aceptado',
  sOffline: 'Sin conexión', sOfflineB: 'Los pedidos llegan cuando vuelva.',
  silentTitle: (n) => `${n} no responde`, silentBody: (t) => `Última conexión: ${t}. Revisar que esté encendido.`,
  removedTitle: 'Dispositivo desvinculado', removedBody: 'Vincular de nuevo para aprobar pedidos.',
  fAll: 'Todos', fApproved: 'Aprobados', fRejected: 'Rechazados', fFailedF: 'Fallidos', fExpiredF: 'Vencidos', hUnlocked: 'Desbloqueado',
  today: 'Hoy', yesterday: 'Ayer', noHistory: 'Sin historial', noHistoryRest: 'Las respuestas quedan solo en este dispositivo.',
  account: 'Cuenta', signOut: 'Salir', computers: 'Dispositivos', pairedSub: (d) => `vinculado el ${d}`,
  pairAnother: 'Vincular otro', nComputers: (n) => `${n} dispositivos`, stConnected: 'Conectado', stOffline: 'Sin conexión', stSilent: 'Sin respuesta', stRemoved: 'Quitado', stPaired: 'En espera',
  signingIn: 'Iniciando sesión', signinFailed: 'No se pudo iniciar sesión. Volver a intentar.', signinExpired: 'El inicio de sesión venció. Volver a intentar.', signinOffline: 'Sin conexión. Revisar la conexión y volver a intentar.',
  signinDevices: 'La cuenta de Cosmic llegó al límite de dispositivos. Quitar uno de la cuenta y volver a iniciar sesión.',
  notifications: 'Notificaciones', newRequests: 'Pedidos nuevos', tellHere: 'Avisar en este dispositivo', nBlocked: 'Bloqueadas por el sistema', nUnsupported: 'No compatibles', nHome: 'Requieren la pantalla de inicio',
  nFailed: 'No se pudieron activar las notificaciones.', pushWaits: (c) => `Un pedido espera en ${c}.`,
  unsupported: 'Navegador no compatible', unsupportedBody: 'Vault necesita claves de acceso. Abrir esta página en Safari o Chrome actualizado.',
  // titles of a request, as the desktop's cards name them (requests.ts / i18n.ts)
  tRun: (n) => `Ejecutar ${n} ${n === 1 ? 'comando' : 'comandos'}`, tKey: 'Usar una clave de API', tPerm: 'Importar contraseñas', tMk: 'Crear clave de firma', tSign: 'Firmar archivo', tPasskey: 'Usar una clave de acceso', tUnlock: 'Desbloquear Vault', tApp: (name) => `Permitir ${name}`,
};
EN.tRun = (n) => `Run ${n} ${n === 1 ? 'command' : 'commands'}`;

const D = LANG === 'es' ? ES : EN;
export const t = (k, ...a) => { const v = D[k]; return typeof v === 'function' ? v(...a) : v; };
// A note kept as an English key ('Failed', 'Sending') is shown translated; any other text passes unchanged.
const NOTE_KEYS = new Set(['Cancelled', 'Failed', 'Offline', 'Invalid', 'Expired', 'Timeout', 'Sending']);
export const tn = (k) => (NOTE_KEYS.has(k) ? D[k] : k);
// The date as the person reads it: "12 Dec" in English, "12 dic" in Spanish.
export const dateText = (ms, withYear) => new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', year: withYear ? 'numeric' : undefined }).format(new Date(ms));
try { document.documentElement.lang = LANG; } catch { /* ignore */ }
// The title of a request as the person reads it. English is what the service sent; Spanish is built from the kind and the structured fields
// (the desktop's own titles), never from the English text, except the command count of an old history row. A passkey says whether it is created or
// used to sign in, in both languages, when the service says so.
export function titleOf(r) {
  // An SSH connection has one name in both languages' own words, whatever the service sent.
  if (r.kind === 'ssh') return D.tConnect;
  const passkey = r.kind === 'passkey' ? (r.fields && r.fields.passkey) || r.passkey : '';
  if (passkey === 'create') return D.tPasskeyNew;
  if (passkey === 'signin') return D.tPasskeyIn;
  // The wire title fits older phones. The full name travels separately.
  if (r.kind === 'app') return D.tApp((r.fields && r.fields.app) || r.app || r.sub);
  if (LANG !== 'es') return r.title;
  const n = r.fields && Array.isArray(r.fields.commands) ? r.fields.commands.length : Number.isInteger(r.count) ? r.count : (/^Run (\d+) command/.exec(r.title) || [])[1];
  switch (r.kind) {
    case 'run': return n !== undefined ? ES.tRun(Number(n)) : r.title;
    case 'key': return ES.tKey;
    case 'perm': return ES.tPerm;
    case 'mk': return ES.tMk;
    case 'sign': return ES.tSign;
    case 'passkey': return ES.tPasskey;
    case 'unlock': return ES.tUnlock;
    default: return r.title;
  }
}
