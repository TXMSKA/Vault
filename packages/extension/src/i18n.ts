// The words of the extension, English and Spanish side by side; test/spanish.mjs reads each pair. Spanish is impersonal: no voseo and no tuteo.
const WORDS = {
  waiting: ["Waiting for Vault", "Esperando a Vault"],
  unlockVault: ["Unlock Vault", "Desbloquear Vault"], opensApp: ["The Vault app opens", "Se abre la app de Vault"],
  connectVault: ["Connect to Vault", "Conectar con Vault"], asksOnce: ["Vault asks for permission only once", "Vault pide permiso una sola vez"],
  missingVault: ["Vault is missing", "Falta Vault"], usesApp: ["The extension uses the installed app", "La extensión usa la app instalada"],
  download: ["Download Vault", "Descargar Vault"], oldVault: ["Update Vault", "Actualizar Vault"], oldLine: ["A newer version is needed", "Hace falta una versión más nueva"],
  denied: ["Permission denied", "Permiso denegado"], deniedLine: ["It changes in Apps, in Vault", "Se cambia en Apps, en Vault"],
  unreachable: ["Vault did not answer", "Vault no respondió"], tryAgain: ["Try again", "Volver a intentar"], notConnected: ["It was not possible to connect", "No se pudo conectar"],
  searchVault: ["Search Vault", "Buscar en Vault"], noneHere: ["No login for this site", "Ninguna clave para este sitio"], addLogin: ["Add a login", "Agregar una clave"],
  seeAll: ["See all {n}", "Ver las {n}"], useStrong: ["Use a strong password", "Usar clave segura"], another: ["Make another", "Generar otra"],
  noCode: ["No code for this site", "Ningún código para este sitio"],
  otherSite: ["It is another site", "Es otro sitio"], savedFor: ["Saved for {site}", "Guardada para {site}"], cancel: ["Cancel", "Cancelar"], useHere: ["Use here", "Usar aquí"],
  locked: ["Vault is locked", "Vault bloqueado"], unlockLine: ["It is unlocked in the Vault app", "Se desbloquea en la app de Vault"], unlock: ["Unlock", "Desbloquear"], connect: ["Connect", "Conectar"],
  saveLogin: ["Save login", "Guardar clave"], updateLogin: ["Update login", "Actualizar clave"], username: ["Username", "Usuario"], password: ["Password", "Clave"], newPassword: ["New password", "Clave nueva"],
  notNow: ["Not now", "Ahora no"], save: ["Save", "Guardar"], update: ["Update", "Actualizar"], unlockSave: ["Unlock and save", "Desbloquear y guardar"],
  never: ["Never on this site", "Nunca en este sitio"], editInVault: ["Edit in Vault", "Editar en Vault"], saved: ["Login saved", "Clave guardada"], updated: ["Login updated", "Clave actualizada"],
  already: ["Already saved", "Ya estaba guardada"], undo: ["Undo", "Deshacer"], undone: ["Undone", "Se deshizo"], failed: ["It could not be done", "No se pudo hacer"],
  options: ["Options", "Opciones"], close: ["Close", "Cerrar"], edit: ["Edit", "Editar"], reveal: ["Show", "Mostrar"], hide: ["Hide", "Ocultar"],
  search: ["Search", "Buscar"], clear: ["Clear", "Borrar"], onSite: ["On this site", "En este sitio"], all: ["All", "Todas"], withCode: ["With a code", "Con código"], results: ["Results", "Resultados"],
  noResults: ["Nothing found", "Sin resultados"], noLogins: ["No logins yet", "Todavía no hay claves"], noSaved: ["No saved login", "Sin clave guardada"], add: ["Add", "Agregar"],
  fill: ["Fill in", "Completar"], copy: ["Copy", "Copiar"], copyUser: ["Copy username", "Copiar usuario"], copyPassword: ["Copy password", "Copiar clave"], copied: ["Copied", "Se copió"],
  code: ["One-time code", "Código de un solo uso"], website: ["Website", "Sitio web"], openSite: ["Open site", "Abrir sitio"], login: ["Login", "Clave"], entries: ["Entries", "Entradas"],
  generator: ["Generator", "Generador"], lock: ["Lock", "Bloquear"], addTitle: ["Add login", "Agregar clave"], name: ["Name", "Nombre"], newName: ["New", "Nuevo"],
  openVault: ["Open Vault", "Abrir Vault"], pause: ["Pause on this site", "Pausar en este sitio"], resume: ["Resume on this site", "Reanudar en este sitio"], resumeShort: ["Resume", "Reanudar"], settings: ["Settings", "Ajustes"],
  length: ["Length", "Largo"], symbols: ["Symbols", "Símbolos"], numbers: ["Numbers", "Números"], uppercase: ["Capitals", "Mayúsculas"],
  noField: ["No field to fill on this page", "No hay campos para completar en esta página"], needPassword: ["The password is missing", "Falta la clave"], needSite: ["The website is missing", "Falta el sitio web"],
  addedDone: ["Login saved", "Clave guardada"], subtitle: ["Browser extension", "Extensión del navegador"], browser: ["Browser", "Navegador"],
  onlyVault: ["Use only Vault", "Usar solo Vault"], onlyVaultLine: ["{browser} stops offering to save passwords", "{browser} deja de ofrecer guardar claves"],
  cannotChange: ["It cannot be changed in this browser", "No se puede cambiar en este navegador"], paused: ["Paused", "En pausa"], neverSave: ["Never save", "Nunca guardar"], remove: ["Remove", "Quitar"],
} as const;
export type Key = keyof typeof WORDS;
export type Language = "en" | "es";
export function words(language: Language) {
  return (key: Key, values: Record<string, string | number> = {}): string => WORDS[key][language === "es" ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}
export type Words = ReturnType<typeof words>;
export const BROWSER_NAMES: Record<string, string> = { edge: "Edge", chrome: "Chrome", opera: "Opera", brave: "Brave", vivaldi: "Vivaldi", chromium: "Chromium" };
