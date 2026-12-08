// The words of the list, the entries, their forms, the menu, the settings and the tips, in English and in Spanish, each written on its own.
// Spanish is impersonal: no voseo and no tuteo. A name that takes a kind, a field or a choice looks it up and answers the name itself when it is unknown.
export type EntriesDictionary = {
  // The menu
  menuGenerator: string; menuImport: string; menuSettings: string; menuUpdate: string; menuUpdates: string; menuUpdateReady: string;
  updateChecking: string; updateCurrent: string; updateDownloading: string; updateNone: string;
  // The list
  clearSearch: string; noMatches: string; chooseEntry: string; entriesLabel: string; resizeList: string; showLabel(filter: string): string; filterName(filter: string): string;
  kindName(kind: string): string; newTitle(kind: string): string; sub(kind: string, detail: string, count: number): string;
  // An open entry
  edit: string; favourite: string; addFavourite: string; removeFavourite: string; copyField(label: string): string; copyHint: string; openWebsite: string; oneTimeCode: string; secondsLeft(seconds: number): string; secondsAria: string;
  clipboardNote: string; filesLabel: string; noteLabel: string; codeInvalid: string; copied(label: string): string; copiedSelection: string; fieldLabel(id: string): string; deleted(title: string): string; undo: string;
  conflict: string; reload: string; entryGone: string; projectTaken(name: string): string; needName: string; badName(name: string): string; sameName(name: string): string; kb(size: number): string;
  // Forms
  save: string; deleteEntry: string; fieldPlaceholder(key: string): string; projectHint: string; unchangedHint: string;
  iconLabel: string; iconImage: string; iconLetter: string; iconUnreadable: string; colourLabel: string; ownColour: string; glyphName(glyph: string): string; colourName(at: number): string;
  dropFile: string; keptEncrypted: string; downloadFile(name: string): string; removeFile(name: string): string; fileSaved: string; fileTooLarge: string;
  generate: string; makeAnother: string; lengthLabel: string; symbolsLabel: string; numbersLabel: string; uppercaseLabel: string; useGenerated: string; copiedShort: string; clearsIn: string;
  shortTitle(count: number): string; shortBody(names: string[]): string; shortMark: string; dontShowAgain: string;
  valuesLabel: string; addValue: string; removeValue: string; fieldsLabel: string; addField: string; fieldNameHolder: string; valueHolder: string; hiddenOn: string; hiddenOff: string; formName: string;
  // Questions
  deleteFilesTitle(title: string): string; deleteFilesBody: string; deleteButton: string; discardTitle: string; discardBody: string; discard: string; keepEditing: string;
  closeKeyTitle: string; closeKeyBody: string; goBack: string; closeAnyway: string;
  // Settings
  settingsTitle: string; backToList: string; idleTitle: string; lastAppTitle: string; helloLine: string; helloUnset: string; languageTitle: string;
  tipsTitle: string; tipsShow: string; syncTitle: string; syncLine: string; idleChoice(minutes: number): string; languageChoice(code: string): string;
  helloOnTitle: string; helloOnBody: string; turnOn: string;
  // The tips
  tipsWelcome: string; tipsMore: string; tipsOf(page: number): string; tipAddTitle: string; tipAddLine: string; tipCopyTitle: string; tipCopyLine: string; tipUnlockTitle: string; tipUnlockLine: string;
  tipLockTitle: string; tipLockLine: string; tipAppsTitle: string; tipAppsLine: string; tipRecoveryTitle: string; tipRecoveryLine: string; gotIt: string; more: string; done: string;
};
const pick = (table: Record<string, string>, key: unknown) => Object.hasOwn(table, String(key)) ? table[String(key)] : String(key);
/** Names in a sentence: "A", "A and B", "A, B and C". */
const list = (names: string[], and: string) => { const all = [names].flat().map(String); return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} ${and} ${all[all.length - 1]}`; };
const low = (value: unknown) => String(value).toLowerCase();
const plural = (n: number, one: string, many: string) => n === 1 ? one : many;

const enKind ={ login: "Login", card: "Card", doc: "Document", note: "Note", key: "Key", custom: "Custom", env: "Environment", apikey: "API key" };
const enFilter = { all: "All entries", favourites: "Favourites", results: "Results", login: "Logins", card: "Cards", doc: "Documents", note: "Notes", key: "Keys", apikey: "API keys", env: "Environment", custom: "Custom" };
const enNew = { login: "New login", card: "New card", doc: "New document", note: "New note", key: "New key", apikey: "New API key", env: "New environment", custom: "New custom entry" };
const enField = {
  username: "Username", password: "Password", website: "Website", bank: "Bank", number: "Number", expiry: "Expires", securityCode: "Security code", holder: "Cardholder", pin: "PIN",
  key: "Key", license: "License key", passphrase: "Passphrase", note: "Note", totp: "One-time code key", name: "Name", project: "Project", text: "Text",
};
const enHolder = {
  loginName: "Northside Gym", username: "Email or user name", password: "Type one or generate it", website: "https://", cardName: "Atlas Card", holder: "Name on the card", number: "1234 5678 9012 3456",
  expiry: "MM/YY", securityCode: "CVC", docName: "Lease contract", optional: "Optional", noteName: "Home Wi-Fi", noteText: "Only you can read this", keyName: "Build server", key: "Paste the private key",
  passphrase: "Optional", project: "sprout", customName: "Gate code", totp: "Optional", apikeyName: "Service name", apikey: "Paste the key",
};
export const enEntries: EntriesDictionary = {
  iconLabel: "Icon", iconImage: "Image", iconLetter: "Letter", iconUnreadable: "That image cannot be used.", colourLabel: "Colour", ownColour: "Custom colour",
  glyphName: glyph => ({ globe: "Globe", mail: "Mail", landmark: "Bank", creditCard: "Card", shoppingCart: "Shopping", gamepad2: "Games", bot: "Assistant", codeXml: "Code", server: "Server", database: "Database", cloud: "Cloud", wifi: "Wi-Fi", house: "Home", briefcase: "Work", plane: "Travel", car: "Car", music: "Music", camera: "Camera", heart: "Heart", bookOpen: "Book", keyRound: "Key", shield: "Shield", phone: "Phone", star: "Star" } as Record<string, string>)[glyph] ?? "Icon",
  colourName: at => ["Grey", "Brass", "Red", "Orange", "Green", "Teal", "Blue", "Violet"][at] ?? "Colour",
  dropFile: "Drop a file here or choose one", keptEncrypted: "Kept encrypted inside Vault", downloadFile: name => `Save ${name}`, removeFile: name => `Remove ${name}`, fileSaved: "File saved", fileTooLarge: "The file is larger than 20 MB",
  menuGenerator: "Generator", menuImport: "Import", menuSettings: "Settings", menuUpdate: "Update", menuUpdates: "Updates", menuUpdateReady: "Menu, update available",
  updateChecking: "Checking", updateCurrent: "Up to date", updateDownloading: "Downloading", updateNone: "No answer",
  clearSearch: "Clear the search", noMatches: "No entries match.", chooseEntry: "Choose an entry to see it.", entriesLabel: "Entries", resizeList: "Resize list", showLabel: filter => `Show: ${filter}`, filterName: filter => pick(enFilter, filter),
  kindName: kind => pick(enKind, kind), newTitle: kind => pick(enNew, kind),
  sub: (kind, detail, count) => {
    if (kind === "env") return `Environment, ${count} ${plural(count, "value", "values")}`;
    if (kind === "custom") return `Custom, ${count} ${plural(count, "field", "fields")}`;
    if (kind === "doc") return detail ? `Document, ${detail}` : count > 1 ? `Document, ${count} files` : "Document";
    if (kind === "login") return detail || "Login";
    if (kind === "card") return detail ? `Card, ${detail}` : "Card";
    return pick(enKind, kind);
  },
  edit: "Edit", favourite: "Favourite", addFavourite: "Add to favourites", removeFavourite: "Remove from favourites", copyField: label => `Copy ${low(label)}`, copyHint: "Copy", openWebsite: "Open website", oneTimeCode: "One-time code",
  secondsLeft: seconds => `${seconds} s`, secondsAria: "Seconds left", clipboardNote: "Copied values clear from the clipboard after 30 seconds.", filesLabel: "File", noteLabel: "Note",
  codeInvalid: "The one-time code key is not valid.", copied: label => `${label} copied. It clears in 30 seconds.`, copiedSelection: "Selection copied. It clears in 30 seconds.", fieldLabel: id => pick(enField, id), deleted: title => `${title} deleted.`, undo: "Undo",
  conflict: "This entry was changed somewhere else. Reload it to see the latest version.", reload: "Reload", entryGone: "This entry no longer exists.", projectTaken: name => `There is already an environment named ${name}.`,
  needName: "A name is needed.", badName: name => `${name} is not a valid name.`, sameName: name => `${name} appears twice.`, kb: size => size < 1024 ? `${size} B` : size < 1048576 ? `${Math.round(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`,
  save: "Save", deleteEntry: "Delete entry", fieldPlaceholder: key => pick(enHolder, key), projectHint: "The name a run asks for: vault run --project sprout.", unchangedHint: "Unchanged. Type to replace it.",
  generate: "Generate a password", makeAnother: "Make another", lengthLabel: "Length", symbolsLabel: "Symbols", numbersLabel: "Numbers", uppercaseLabel: "Uppercase", useGenerated: "Use this password", copiedShort: "Copied", clearsIn: "Clears in 30 seconds",
  shortTitle: count => count === 1 ? "Value under 8 characters" : "Values under 8 characters", shortMark: "Value under 8 characters", dontShowAgain: "Don't show again",
  shortBody: names => `Vault cannot guarantee that ${list(names, "and")} ${[names].flat().length === 1 ? "is" : "are"} hidden in command output.`,
  valuesLabel: "Values", addValue: "Add value", removeValue: "Remove value", fieldsLabel: "Fields", addField: "Add field", fieldNameHolder: "Field name", valueHolder: "Value", hiddenOn: "Hidden", hiddenOff: "Shown", formName: "Name",
  deleteFilesTitle: title => `Delete ${title}?`, deleteFilesBody: "Its files are deleted with it and cannot be restored.", deleteButton: "Delete", discardTitle: "Discard the changes?", discardBody: "Nothing has been saved yet.", discard: "Discard", keepEditing: "Keep editing",
  closeKeyTitle: "Close without saving the recovery key?", closeKeyBody: "The recovery key is shown only once. Without it, a forgotten master password cannot be recovered.", goBack: "Go back", closeAnyway: "Close anyway",
  settingsTitle: "Settings", backToList: "Back to the list", idleTitle: "Lock after idle", lastAppTitle: "Lock when the last app closes",
  helloLine: "Unlock with your face, fingerprint or PIN instead of the master password.", helloUnset: "Windows Hello is not set up on this computer.",
  languageTitle: "Language", tipsTitle: "Tips", tipsShow: "Show", syncTitle: "Sync", syncLine: "Keep this vault the same on every computer, encrypted before it leaves.",
  idleChoice: minutes => minutes === 60 ? "1 hour" : minutes === 240 ? "4 hours" : `${minutes} ${plural(minutes, "minute", "minutes")}`,
  languageChoice: code => pick({ system: "System", en: "English", es: "Español" }, code),
  helloOnTitle: "Turn on Windows Hello", helloOnBody: "Type the master password once. After that, Windows Hello can unlock Vault.", turnOn: "Turn on",
  tipsWelcome: "Welcome to Vault", tipsMore: "A few more things", tipsOf: page => `${page} of 2`,
  tipAddTitle: "Add or import", tipAddLine: "Add an entry with +, or bring passwords from a browser or another manager with Import.",
  tipCopyTitle: "Copy, then it clears", tipCopyLine: "Copied values leave the clipboard after 30 seconds.", tipUnlockTitle: "One unlock for every app", tipUnlockLine: "Horizon, Nova and Nebula use this vault while it is unlocked.",
  tipLockTitle: "Lock", tipLockLine: "Lock, in the menu, closes Vault for every app. It also locks itself when idle.", tipAppsTitle: "Apps", tipAppsLine: "Each app sees only its own kind of entry, and you choose which apps get in with vault apps.",
  tipRecoveryTitle: "Recovery key", tipRecoveryLine: "It is the only way back in without the master password. Keep it safe.", gotIt: "Got it", more: "More", done: "Done",
};

const esKind = { login: "Inicio de sesión", card: "Tarjeta", doc: "Documento", note: "Nota", key: "Clave", custom: "Personalizada", env: "Entorno", apikey: "Clave de API" };
const esFilter = { all: "Todas las entradas", favourites: "Favoritas", results: "Resultados", login: "Inicios de sesión", card: "Tarjetas", doc: "Documentos", note: "Notas", key: "Claves", apikey: "Claves de API", env: "Entornos", custom: "Personalizadas" };
const esNew = { login: "Nuevo inicio de sesión", card: "Nueva tarjeta", doc: "Nuevo documento", note: "Nueva nota", key: "Nueva clave", apikey: "Nueva clave de API", env: "Nuevo entorno", custom: "Nueva entrada personalizada" };
const esField = {
  username: "Usuario", password: "Contraseña", website: "Sitio web", bank: "Banco", number: "Número", expiry: "Vencimiento", securityCode: "Código de seguridad", holder: "Titular", pin: "PIN",
  key: "Clave", license: "Clave de licencia", passphrase: "Frase de paso", note: "Nota", totp: "Clave del código de un solo uso", name: "Nombre", project: "Proyecto", text: "Texto",
};
const esHolder = {
  loginName: "Gimnasio Norte", username: "Correo o nombre de usuario", password: "Escribirla o generarla", website: "https://", cardName: "Tarjeta Atlas", holder: "Nombre que figura en la tarjeta", number: "1234 5678 9012 3456",
  expiry: "MM/AA", securityCode: "CVC", docName: "Contrato de alquiler", optional: "Opcional", noteName: "Wi-Fi de casa", noteText: "Solo se puede leer aquí", keyName: "Servidor de compilación", key: "Pegar la clave privada",
  passphrase: "Opcional", project: "sprout", customName: "Código del portón", totp: "Opcional", apikeyName: "Nombre del servicio", apikey: "Pegar la clave",
};
export const esEntries: EntriesDictionary = {
  iconLabel: "Ícono", iconImage: "Imagen", iconLetter: "Letra", iconUnreadable: "Esa imagen no se puede usar.", colourLabel: "Color", ownColour: "Color propio",
  glyphName: glyph => ({ globe: "Globo", mail: "Correo", landmark: "Banco", creditCard: "Tarjeta", shoppingCart: "Compras", gamepad2: "Juegos", bot: "Asistente", codeXml: "Código", server: "Servidor", database: "Base de datos", cloud: "Nube", wifi: "Wi-Fi", house: "Casa", briefcase: "Trabajo", plane: "Viajes", car: "Auto", music: "Música", camera: "Cámara", heart: "Corazón", bookOpen: "Libro", keyRound: "Llave", shield: "Escudo", phone: "Teléfono", star: "Estrella" } as Record<string, string>)[glyph] ?? "Ícono",
  colourName: at => ["Gris", "Latón", "Rojo", "Naranja", "Verde", "Turquesa", "Azul", "Violeta"][at] ?? "Color",
  dropFile: "Soltar un archivo aquí o elegir uno", keptEncrypted: "Se guarda cifrado dentro de Vault", downloadFile: name => `Guardar ${name}`, removeFile: name => `Quitar ${name}`, fileSaved: "Archivo guardado", fileTooLarge: "El archivo supera los 20 MB",
  menuGenerator: "Generador", menuImport: "Importar", menuSettings: "Ajustes", menuUpdate: "Actualizar", menuUpdates: "Actualizaciones", menuUpdateReady: "Menú, actualización disponible",
  updateChecking: "Buscando", updateCurrent: "Al día", updateDownloading: "Descargando", updateNone: "Sin respuesta",
  clearSearch: "Borrar la búsqueda", noMatches: "Ninguna entrada coincide.", chooseEntry: "Elegir una entrada para verla.", entriesLabel: "Entradas", resizeList: "Cambiar el ancho de la lista", showLabel: filter => `Mostrar: ${filter}`, filterName: filter => pick(esFilter, filter),
  kindName: kind => pick(esKind, kind), newTitle: kind => pick(esNew, kind),
  sub: (kind, detail, count) => {
    if (kind === "env") return `Entorno, ${count} ${plural(count, "valor", "valores")}`;
    if (kind === "custom") return `Personalizada, ${count} ${plural(count, "campo", "campos")}`;
    if (kind === "doc") return detail ? `Documento, ${detail}` : count > 1 ? `Documento, ${count} archivos` : "Documento";
    if (kind === "login") return detail || "Inicio de sesión";
    if (kind === "card") return detail ? `Tarjeta, ${detail}` : "Tarjeta";
    return pick(esKind, kind);
  },
  edit: "Editar", favourite: "Favorita", addFavourite: "Agregar a favoritas", removeFavourite: "Quitar de favoritas", copyField: label => `Copiar ${low(label)}`, copyHint: "Copiar", openWebsite: "Abrir el sitio web", oneTimeCode: "Código de un solo uso",
  secondsLeft: seconds => `${seconds} s`, secondsAria: "Segundos restantes", clipboardNote: "Los valores copiados se borran del portapapeles a los 30 segundos.", filesLabel: "Archivo", noteLabel: "Nota",
  codeInvalid: "La clave del código de un solo uso no es válida.", copied: label => `Copiado: ${low(label)}. Se borra en 30 segundos.`, copiedSelection: "Selección copiada. Se borra en 30 segundos.", fieldLabel: id => pick(esField, id), deleted: title => `Se eliminó ${title}.`, undo: "Deshacer",
  conflict: "Esta entrada se cambió en otro lugar. Volver a cargarla para ver la última versión.", reload: "Volver a cargar", entryGone: "Esta entrada ya no existe.", projectTaken: name => `Ya hay un entorno llamado ${name}.`,
  needName: "Falta el nombre.", badName: name => `${name} no es un nombre válido.`, sameName: name => `${name} está repetido.`, kb: size => size < 1024 ? `${size} B` : size < 1048576 ? `${Math.round(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`,
  save: "Guardar", deleteEntry: "Eliminar entrada", fieldPlaceholder: key => pick(esHolder, key), projectHint: "El nombre que pide una ejecución: vault run --project sprout.", unchangedHint: "Sin cambios. Escribir para reemplazarlo.",
  generate: "Generar una contraseña", makeAnother: "Generar otra", lengthLabel: "Longitud", symbolsLabel: "Símbolos", numbersLabel: "Números", uppercaseLabel: "Mayúsculas", useGenerated: "Usar esta contraseña", copiedShort: "Copiada", clearsIn: "Se borra en 30 segundos",
  shortTitle: count => count === 1 ? "Valor menor a 8 caracteres" : "Valores menores a 8 caracteres", shortMark: "Valor menor a 8 caracteres", dontShowAgain: "No volver a mostrar",
  shortBody: names => `Vault no puede garantizar que ${list(names, "y")} se ${[names].flat().length === 1 ? "oculte" : "oculten"} en la salida de los comandos.`,
  valuesLabel: "Valores", addValue: "Agregar valor", removeValue: "Quitar valor", fieldsLabel: "Campos", addField: "Agregar campo", fieldNameHolder: "Nombre del campo", valueHolder: "Valor", hiddenOn: "Oculto", hiddenOff: "Visible", formName: "Nombre",
  deleteFilesTitle: title => `¿Eliminar ${title}?`, deleteFilesBody: "Sus archivos se eliminan con ella y no se pueden restaurar.", deleteButton: "Eliminar", discardTitle: "¿Descartar los cambios?", discardBody: "Todavía no se guardó nada.", discard: "Descartar", keepEditing: "Seguir editando",
  closeKeyTitle: "¿Cerrar sin guardar la clave de recuperación?", closeKeyBody: "La clave se muestra una sola vez. Sin ella, una contraseña maestra olvidada no se puede recuperar.", goBack: "Volver", closeAnyway: "Cerrar de todos modos",
  settingsTitle: "Ajustes", backToList: "Volver a la lista", idleTitle: "Bloquear por inactividad", lastAppTitle: "Bloquear al cerrar la última app",
  helloLine: "Desbloquear con el rostro, la huella o el PIN en lugar de la contraseña maestra.", helloUnset: "Windows Hello no está configurado en este dispositivo.",
  languageTitle: "Idioma", tipsTitle: "Consejos", tipsShow: "Mostrar", syncTitle: "Sincronización", syncLine: "Mantener esta bóveda igual en cada dispositivo, cifrada antes de salir.",
  idleChoice: minutes => minutes === 60 ? "1 hora" : minutes === 240 ? "4 horas" : `${minutes} ${plural(minutes, "minuto", "minutos")}`,
  languageChoice: code => pick({ system: "Sistema", en: "English", es: "Español" }, code),
  helloOnTitle: "Activar Windows Hello", helloOnBody: "Escribir la contraseña maestra una vez. Después, Windows Hello puede desbloquear Vault.", turnOn: "Activar",
  tipsWelcome: "Bienvenido a Vault", tipsMore: "Algunas cosas más", tipsOf: page => `${page} de 2`,
  tipAddTitle: "Agregar o importar", tipAddLine: "Agregar una entrada con +, o traer contraseñas de un navegador u otro administrador con Importar.",
  tipCopyTitle: "Copiar, y después se borra", tipCopyLine: "Los valores copiados salen del portapapeles a los 30 segundos.", tipUnlockTitle: "Un desbloqueo para todas las apps", tipUnlockLine: "Horizon, Nova y Nebula usan esta bóveda mientras está desbloqueada.",
  tipLockTitle: "Bloquear", tipLockLine: "Bloquear, en el menú, cierra Vault para todas las apps. También se bloquea solo cuando está inactivo.", tipAppsTitle: "Apps", tipAppsLine: "Cada app ve solo su propio tipo de entrada, y se elige qué apps entran con vault apps.",
  tipRecoveryTitle: "Clave de recuperación", tipRecoveryLine: "Es la única forma de volver a entrar sin la contraseña maestra. Conviene guardarla bien.", gotIt: "Entendido", more: "Más", done: "Listo",
};
