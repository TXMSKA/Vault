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
  welcomeSub: 'Approve Vault requests from this phone.', signIn: 'Sign in', cosmicNeeded: 'A Cosmic account is required.',
  // pair
  pair: 'Pair', pairLead: 'On your computer, open Vault, Settings, Security, and press Pair.', pairLeadRest: 'It shows a QR and a code.',
  code: 'Code', scan: 'Scan',
  scanMsg: 'Point the camera at the QR in Vault.', scanNone: 'Scanning is not available here. Use Code.', scanNoCam: 'Camera unavailable. Use Code.',
  close: 'Close', back: 'Back',
  codeChecking: 'Checking', codeInvalid: 'That code is not valid. Check Vault and try again.', codeOffline: 'No connection. Check the connection and try again.',
  codeLead: 'Enter the 12 characters shown in Vault.', codePart: (i) => `Code part ${i}`,
  passkey: 'Passkey', onYourComputer: 'On your computer', confirmLead: 'Confirm with your passkey to finish pairing.', confirmRest: 'Requests from this computer will need it.',
  confirm: 'Confirm', pairing: 'Pairing',
  paired: 'Paired', passkeySetUp: 'Passkey set up', done: 'Done',
  // notes (internal keys shown as text)
  Cancelled: 'Cancelled', Failed: 'Failed', Offline: 'Offline', Invalid: 'Invalid', Expired: 'Expired', Timeout: 'Timeout', Sending: 'Sending',
  // list
  requests: 'Requests', history: 'History', settings: 'Settings', sections: 'Sections',
  approveAll: (n) => `Approve all (${n})`, rejectAll: (n) => `Reject all (${n})`, allFailed: (n) => (n === 1 ? '1 request was not answered.' : `${n} requests were not answered.`),
  pending: (n) => `${n} pending`, emptyList: 'No requests waiting.', emptyListRest: 'New requests appear here.', tapHint: 'Tap a request to review it.',
  noticeTimeout: ['Vault did not answer.', 'It may be locked. Unlock it and try again.'],
  noticeOffline: ['No connection.', 'Check the connection and try again.'],
  noticeLockedTimeout: ['Vault did not answer.', 'It may be locked. The request to unlock arrives here when something needs it.'],
  noticeUnlockTimeout: ['Vault did not answer.', 'Check that the computer is on and connected, and try again.'],
  // request
  request: 'Request', nextRequest: 'Next request', ofN: (i, n) => `${i} of ${n}`, left: (t) => `${t} left`, commandOf: (i, n) => `Command ${i} of ${n}`,
  scrollHint: 'Scroll to read every command', retry: 'Retry',
  approve: 'Approve', reject: 'Reject', allow: 'Allow', deny: 'Deny',
  fReason: 'Reason', fWaits: 'Waiting', tConnect: 'Connect over SSH', tAsk: 'Enter details', unlock: 'Unlock', rUnlocked: 'Vault unlocked',
  // unlocking Vault from this phone
  unlockTitle: 'Unlock Vault', unlockLead: (c) => `Use this phone to unlock Vault on ${c}.`, unlockRest: 'It is confirmed on the computer with the master password.',
  activate: 'Turn on', uOn: 'On', uReady: 'Waiting to be confirmed on the computer', uOff: 'Off', uNone: 'Not supported', uRepair: 'Pair again to unlock',
  uNoPrf: 'This phone cannot unlock Vault: its passkey gives no key for it.', uCancelled: 'Cancelled', uFailed: 'It could not be turned on. Try again.', uOffline: 'No connection. Check the connection and try again.',
  sUnreachableLocked: 'If it is locked, the request to unlock arrives here when something needs it.',
  fComputer: 'Computer', fAsked: 'Asked', fFolder: 'Folder', fTarget: 'Target', fApp: 'App', fKey: 'Key', fLabel: 'Label', fSha: 'SHA-256', fSite: 'Site', fAccount: 'Account',
  askedAt: (t) => `Asked ${t}`,
  // sheets
  unpair: 'Unpair', cancel: 'Cancel',
  unpairLead: (n) => `This phone stops approving requests from ${n}.`, unpair1: 'Vault on the computer removes it too.', unpair2: 'Pair again to restore it.', unpair3: 'Pending requests expire.',
  install: 'Install', addHome: 'Add to Home Screen', installLead: 'Install Vault to open it like an app.', installRest: 'It works the same from the Home Screen.',
  installIos: 'iPhone: tap Share, then Add to Home Screen.', installAndroid: 'Android: open the browser menu, then Install app.',
  // results
  rApproved: 'Approved', rAllowed: 'Allowed', rRejected: 'Rejected', rDenied: 'Denied', rExpired: 'Expired', rAnswered: 'Answered elsewhere', rFailed: 'Failed',
  lRejected: 'You rejected this request.', lDenied: 'You denied this request.', lExpired: 'This request has expired.', lFailed: 'Vault did not accept it.',
  approvedOther: 'Approved on another phone', rejectedOther: 'Rejected on another phone', answeredOn: (c) => `Answered on ${c}`, openVault: 'Open Vault on the computer to see the result.',
  reasons: { signature: 'Invalid signature', expired: 'Expired', locked: 'Vault is locked', unknown: 'Vault no longer has this request', replay: 'Already answered', share: 'This phone\'s key does not match. Turn unlock off and on again.', box: 'This phone\'s key does not match. Turn unlock off and on again.', phone: 'This phone may no longer unlock Vault.', stale: 'The unlock data is out of date. Unlock Vault once on the computer.', counter: 'The passkey\'s counter went back. Pair the phone again.' }, notAccepted: 'Not accepted',
  decided: 'Decided', reason: 'Reason',
  // states
  sOffline: 'Offline', sOfflineA: 'No connection.', sOfflineB: 'Requests arrive when it returns.',
  sUnreachable: 'Unreachable', sUnreachableA: (n) => `${n} is not answering.`, sUnreachableB: 'Vault must be running on the computer.',
  sRemoved: 'Removed', sRemovedA: 'This phone was unpaired from Vault.', sRemovedB: 'Pair it again to approve requests.', unpaired: 'Unpaired', lastSeen: 'Last seen',
  // history
  fAll: 'All', fApproved: 'Approved', fRejected: 'Rejected', fFailedF: 'Failed', fExpiredF: 'Expired',
  today: 'Today', yesterday: 'Yesterday', empty: 'Empty', noHistory: 'No answered requests yet.', noHistoryRest: 'They are kept on this phone only.',
  // settings
  account: 'Account', signOut: 'Sign out', computers: 'Computers', pairedOn: (d) => `Paired ${d}`, security: 'Security', required: 'Required',
  addComputer: 'Add a computer', nComputers: (n) => `${n} computers`, stConnected: 'Connected', stOffline: 'Offline', stSilent: 'Not answering', stRemoved: 'Removed', stPaired: 'Waiting',
  // sign in
  signingIn: 'Signing in', signinFailed: 'Sign-in did not finish. Try again.', signinExpired: 'That sign-in expired. Try again.', signinOffline: 'No connection. Check the connection and try again.',
  signinDevices: 'This Cosmic account reached its device limit. Remove a device from the account and sign in again.',
  // notifications
  notifications: 'Notifications', nOn: 'On', nOff: 'Off', nBlocked: 'Blocked by the system', nUnsupported: 'Not supported', nHome: 'Add to Home Screen first', turnOn: 'Turn on', turnOff: 'Turn off', notNow: 'Not now',
  notifySub: 'When a request waits', notifyLead: 'Get a notification when a request waits.', notifyRest: 'It names the computer, never the request.', nFailed: 'Notifications could not be turned on.',
  installNotify: 'On iPhone, notifications work only from the Home Screen.', pushWaits: (c) => `A request is waiting on ${c}.`,
  // review before Approve all
  review: 'Review', reviewLead: (n) => `${n} requests. Read them all before approving.`, reviewHint: 'Scroll to read every request', tPasskeyNew: 'Create a passkey', tPasskeyIn: 'Sign in with passkey',
  // unsupported
  unsupported: 'Unsupported', unsupportedA: 'This browser cannot use passkeys here.', unsupportedB: 'Open Vault in a current browser over HTTPS.',
};

export const ES = {
  welcomeSub: 'Aprobar los pedidos de Vault desde este teléfono.', signIn: 'Iniciar sesión', cosmicNeeded: 'Se necesita una cuenta de Cosmic.',
  pair: 'Vincular', pairLead: 'En el dispositivo con Vault, abrir Ajustes, Seguridad y tocar Vincular.', pairLeadRest: 'Muestra un QR y un código.',
  code: 'Código', scan: 'Escanear',
  scanMsg: 'Apuntar la cámara al QR de Vault.', scanNone: 'El escaneo no está disponible aquí. Usar Código.', scanNoCam: 'Cámara no disponible. Usar Código.',
  close: 'Cerrar', back: 'Volver',
  codeChecking: 'Verificando', codeInvalid: 'Ese código no es válido. Revisar Vault y volver a intentar.', codeOffline: 'Sin conexión. Revisar la conexión y volver a intentar.',
  codeLead: 'Escribir los 12 caracteres que muestra Vault.', codePart: (i) => `Parte ${i} del código`,
  passkey: 'Clave de acceso', onYourComputer: 'En el dispositivo', confirmLead: 'Confirmar con la clave de acceso para terminar de vincular.', confirmRest: 'Los pedidos de Vault la van a requerir.',
  confirm: 'Confirmar', pairing: 'Vinculando',
  paired: 'Vinculado', passkeySetUp: 'Clave de acceso configurada', done: 'Listo',
  Cancelled: 'Cancelado', Failed: 'Falló', Offline: 'Sin conexión', Invalid: 'No válido', Expired: 'Venció', Timeout: 'Tiempo agotado', Sending: 'Enviando',
  requests: 'Pedidos', history: 'Historial', settings: 'Ajustes', sections: 'Secciones',
  approveAll: (n) => `Aprobar todo (${n})`, rejectAll: (n) => `Rechazar todo (${n})`, allFailed: (n) => (n === 1 ? 'No se pudo responder 1 pedido.' : `No se pudieron responder ${n} pedidos.`),
  pending: (n) => (n === 1 ? '1 pendiente' : `${n} pendientes`), emptyList: 'No hay pedidos en espera.', emptyListRest: 'Los nuevos aparecen aquí.', tapHint: 'Tocar un pedido para revisarlo.',
  noticeTimeout: ['Vault no respondió.', 'Puede estar bloqueado. Desbloquearlo y volver a intentar.'],
  noticeOffline: ['Sin conexión.', 'Revisar la conexión y volver a intentar.'],
  noticeLockedTimeout: ['Vault no respondió.', 'Puede estar bloqueado. El pedido de desbloqueo llega aquí cuando algo lo necesite.'],
  noticeUnlockTimeout: ['Vault no respondió.', 'Revisar que el dispositivo esté encendido y conectado, y volver a intentar.'],
  request: 'Pedido', nextRequest: 'Pedido siguiente', ofN: (i, n) => `${i} de ${n}`, left: (t) => `Quedan ${t}`, commandOf: (i, n) => `Comando ${i} de ${n}`,
  scrollHint: 'Deslizar para leer todos los comandos', retry: 'Reintentar',
  approve: 'Aprobar', reject: 'Rechazar', allow: 'Permitir', deny: 'Denegar',
  fReason: 'Motivo', fWaits: 'En espera', tConnect: 'Conectar por SSH', tAsk: 'Ingresar datos', unlock: 'Desbloquear', rUnlocked: 'Vault desbloqueado',
  unlockTitle: 'Desbloquear Vault', unlockLead: (c) => `Usar este teléfono para desbloquear Vault en ${c}.`, unlockRest: 'Se confirma en el dispositivo con la contraseña maestra.',
  activate: 'Activar', uOn: 'Activado', uReady: 'Falta confirmar en el dispositivo', uOff: 'Desactivado', uNone: 'No compatible', uRepair: 'Vincular de nuevo para desbloquear',
  uNoPrf: 'Este teléfono no puede desbloquear Vault: su clave de acceso no da una clave para eso.', uCancelled: 'Cancelado', uFailed: 'No se pudo activar. Volver a intentar.', uOffline: 'Sin conexión. Revisar la conexión y volver a intentar.',
  sUnreachableLocked: 'Si está bloqueado, el pedido de desbloqueo llega aquí cuando algo lo necesite.',
  fComputer: 'Dispositivo', fAsked: 'Hora', fFolder: 'Carpeta', fTarget: 'Destino', fApp: 'App', fKey: 'Clave', fLabel: 'Etiqueta', fSha: 'SHA-256', fSite: 'Sitio', fAccount: 'Cuenta',
  askedAt: (t) => `Pedido a las ${t}`,
  unpair: 'Desvincular', cancel: 'Cancelar',
  unpairLead: (n) => `Este teléfono deja de aprobar pedidos de ${n}.`, unpair1: 'Vault en el dispositivo también lo quita.', unpair2: 'Vincular de nuevo para restaurarlo.', unpair3: 'Los pedidos pendientes vencen.',
  install: 'Instalar', addHome: 'Agregar a la pantalla de inicio', installLead: 'Instalar Vault para abrirlo como una app.', installRest: 'Funciona igual desde la pantalla de inicio.',
  installIos: 'iPhone: tocar Compartir y después Agregar a inicio.', installAndroid: 'Android: abrir el menú del navegador y tocar Instalar app.',
  rApproved: 'Aprobado', rAllowed: 'Permitido', rRejected: 'Rechazado', rDenied: 'Denegado', rExpired: 'Vencido', rAnswered: 'Respondido en otro lugar', rFailed: 'Falló',
  lRejected: 'Pedido rechazado.', lDenied: 'Pedido denegado.', lExpired: 'Este pedido venció.', lFailed: 'Vault no lo aceptó.',
  approvedOther: 'Aprobado en otro teléfono', rejectedOther: 'Rechazado en otro teléfono', answeredOn: (c) => `Respondido en ${c}`, openVault: 'Abrir Vault en el dispositivo para ver el resultado.',
  reasons: { signature: 'Firma no válida', expired: 'Vencido', locked: 'Vault está bloqueado', unknown: 'Vault ya no tiene este pedido', replay: 'Ya respondido', share: 'La clave de este teléfono no coincide. Desactivar el desbloqueo y volver a activarlo.', box: 'La clave de este teléfono no coincide. Desactivar el desbloqueo y volver a activarlo.', phone: 'Este teléfono ya no puede desbloquear Vault.', stale: 'Los datos de desbloqueo están desactualizados. Desbloquear Vault una vez en el dispositivo.', counter: 'El contador de la clave de acceso retrocedió. Vincular el teléfono de nuevo.' }, notAccepted: 'No aceptado',
  decided: 'Decidido', reason: 'Motivo',
  sOffline: 'Sin conexión', sOfflineA: 'Sin conexión.', sOfflineB: 'Los pedidos llegan cuando vuelva.',
  sUnreachable: 'Inaccesible', sUnreachableA: (n) => `${n} no responde.`, sUnreachableB: 'Vault tiene que estar abierto en el dispositivo.',
  sRemoved: 'Quitado', sRemovedA: 'Este teléfono se desvinculó de Vault.', sRemovedB: 'Vincular de nuevo para aprobar pedidos.', unpaired: 'Sin vincular', lastSeen: 'Visto por última vez',
  fAll: 'Todos', fApproved: 'Aprobados', fRejected: 'Rechazados', fFailedF: 'Fallidos', fExpiredF: 'Vencidos',
  today: 'Hoy', yesterday: 'Ayer', empty: 'Vacío', noHistory: 'Todavía no hay pedidos respondidos.', noHistoryRest: 'Se guardan solo en este teléfono.',
  account: 'Cuenta', signOut: 'Cerrar sesión', computers: 'Dispositivos', pairedOn: (d) => `Vinculado ${d}`, security: 'Seguridad', required: 'Requerida',
  addComputer: 'Agregar un dispositivo', nComputers: (n) => `${n} dispositivos`, stConnected: 'Conectado', stOffline: 'Sin conexión', stSilent: 'Sin respuesta', stRemoved: 'Quitado', stPaired: 'En espera',
  signingIn: 'Iniciando sesión', signinFailed: 'No se pudo iniciar sesión. Volver a intentar.', signinExpired: 'El inicio de sesión venció. Volver a intentar.', signinOffline: 'Sin conexión. Revisar la conexión y volver a intentar.',
  signinDevices: 'La cuenta de Cosmic llegó al límite de dispositivos. Quitar uno de la cuenta y volver a iniciar sesión.',
  notifications: 'Notificaciones', nOn: 'Activadas', nOff: 'Desactivadas', nBlocked: 'Bloqueadas por el sistema', nUnsupported: 'No compatibles', nHome: 'Requieren la pantalla de inicio', turnOn: 'Activar', turnOff: 'Desactivar', notNow: 'Ahora no',
  notifySub: 'Cuando un pedido espera', notifyLead: 'Recibir un aviso cuando un pedido espera.', notifyRest: 'El aviso nombra el dispositivo, nunca el pedido.', nFailed: 'No se pudieron activar las notificaciones.',
  installNotify: 'En iPhone, las notificaciones requieren la pantalla de inicio.', pushWaits: (c) => `Un pedido espera en ${c}.`,
  review: 'Revisar', reviewLead: (n) => `${n} pedidos. Leer todos antes de aprobar.`, reviewHint: 'Deslizar para leer todos los pedidos', tPasskeyNew: 'Crear clave de acceso', tPasskeyIn: 'Entrar con clave de acceso',
  unsupported: 'No compatible', unsupportedA: 'Este navegador no puede usar claves de acceso aquí.', unsupportedB: 'Abrir Vault en un navegador actual con HTTPS.',
  // titles of a request, as the desktop's cards name them (requests.ts / i18n.ts)
  tRun: (n) => `Ejecutar ${n} ${n === 1 ? 'comando' : 'comandos'}`, tKey: 'Usar una clave de API', tPerm: 'Importar contraseñas', tMk: 'Crear clave de firma', tSign: 'Firmar archivo', tPasskey: 'Usar una clave de acceso', tUnlock: 'Desbloquear Vault',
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
  const passkey = r.kind === 'passkey' ? (r.fields && r.fields.passkey) || r.passkey : '';
  if (passkey === 'create') return D.tPasskeyNew;
  if (passkey === 'signin') return D.tPasskeyIn;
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
