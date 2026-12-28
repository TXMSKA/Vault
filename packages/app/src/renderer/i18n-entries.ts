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
  edit: string; open: string; pin: string; pinned: string; copyField(label: string, own?: boolean): string; copyHint: string; openWebsite: string; oneTimeCode: string; secondsLeft(seconds: number): string; secondsAria: string;
  filesLabel: string; noteLabel: string; codeInvalid: string; copied(label: string, own?: boolean): string; copiedSelection: string; fieldLabel(id: string): string; deleted(title: string): string; undo: string;
  conflict: string; reload: string; entryGone: string; entryRecreate: string; projectTaken(name: string): string; needName: string; badName(name: string): string; sameName(name: string): string; kb(size: number): string;
  passkeyLabel: string; passkeyCreated(date: string): string; passkeySaveAsk: string; passkeySignInAsk: string; passkeySave: string; passkeyContinue: string; passkeyNewEntry: string;
  passkeyGoesNew: string; passkeyReplaces: string; passkeyNone(site: string): string; passkeyNoneBody: string; removePasskey: string;
  signAsk: string; signCreateAsk: string; signAction: string; signCreate: string; signatures: string; signShow: string; signSearch: string; signNone: string; signNoMatch: string; signOf(total: number): string; signPrev: string; signNext: string; signPerPage: string; signExists: string;
  sshGenerate: string; sshBusy: string; sshNoHost: string; sshNoHostWhy: string; sshAdd: string; sshAddTo: string; sshNewHost: string; sshHosts: string; sshUse: string; sshUseTitle(host: string): string; sshUseBody(host: string): string; sshUsed(host: string): string; sshHostName: string; sshHostAddress: string; sshHostUser: string; sshHostMissing: string; sshAsk: string; sshPaste: string; sshBrowse: string; sshError(code: string): string;
  // Forms
  save: string; deleteEntry: string; fieldPlaceholder(key: string): string; addRow(label: string): string; removeRow(label: string): string;
  iconLabel: string; iconImage: string; iconLetter: string; iconUnreadable: string; colourLabel: string; ownColour: string; glyphName(glyph: string): string; colourName(at: number): string;
  downloadFile(name: string): string; removeFile(name: string): string; fileSaved: string; fileTooLarge: string;
  generate: string; makeAnother: string; lengthLabel: string; symbolsLabel: string; numbersLabel: string; uppercaseLabel: string; useGenerated: string; copiedShort: string; clearsIn: string;
  shortTitle(count: number): string; shortBody(names: string[]): string; shortMark: string; dontShowAgain: string;
  fieldNameHolder: string; valueHolder: string; formName: string; badValue(id: string): string;
  maxChars(limit: number): string; maxApps(limit: number): string; maxFields(limit: number): string;
  // Questions
  deleteFilesTitle(title: string): string; deleteFilesBody: string; deleteSigningBody: string; deleteButton: string; discardTitle: string; discardBody: string; discard: string; keepEditing: string;
  closeKeyTitle: string; closeKeyBody: string; goBack: string; closeAnyway: string;
  // Settings
  settingsTitle: string; accountTitle: string; securityTitle: string; dataTitle: string; generalTitle: string; categoriesTitle: string;
  backToList: string; idleTitle: string; lastAppTitle: string; passkeysTitle: string; passkeysOn: string; passkeysOff: string; passkeysOpen: string; helloUnset: string; languageTitle: string; passwordsTitle: string; versionTitle: string;
  tipsTitle: string; tipsShow: string; syncTitle: string; idleChoice(minutes: number): string; languageChoice(code: string): string;
  helloOnTitle: string; helloOnBody: string; turnOn: string;
  // The tips
  tipsWelcome: string; tipsMore: string; tipsOf(page: number): string; tipAddTitle: string; tipAddLine: string; tipCopyTitle: string; tipCopyLine: string; tipUnlockTitle: string; tipUnlockLine: string;
  tipLockTitle: string; tipLockLine: string; tipAppsTitle: string; tipAppsLine: string; tipRecoveryTitle: string; tipRecoveryLine: string; gotIt: string; more: string; done: string;
};
const pick = (table: Record<string, string>, key: unknown) => Object.hasOwn(table, String(key)) ? table[String(key)] : String(key);
/** Names in a sentence: "A", "A and B", "A, B and C". */
const list = (names: string[], and: string) => { const all = [names].flat().map(String); return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} ${and} ${all[all.length - 1]}`; };
/** One of Vault's own labels inside a sentence. A name the person gave (`own`) is never changed. */
const low = (value: unknown) => String(value).toLowerCase();
const plural = (n: number, one: string, many: string) => n === 1 ? one : many;

const enKind = { key: "Key", login: "Login", apikey: "API key", card: "Card", note: "Note", env: "Environment", ssh: "SSH", signing: "Signing" };
const enFilter = { all: "All entries", pinned: "Pinned", results: "Results", key: "Keys", passkey: "Passkeys", card: "Cards", note: "Notes", env: "Environment", ssh: "SSH", signing: "Signing" };
const enNew = { key: "New key", card: "New card", note: "New note", env: "New environment", ssh: "SSH", signing: "Signing" };
const enField = {
  privateKey: "Private key", publicKey: "Public key", fingerprint: "Fingerprint", type: "Type", passphrase: "Passphrase",
  username: "Username", password: "Password or key", website: "Website", bank: "Bank", number: "Number", expiry: "Expires", securityCode: "Security code", holder: "Cardholder", pin: "PIN",
  key: "Password or key", note: "Note", totp: "2FA key", name: "Name", project: "Project", text: "Text", apps: "Apps", file: "File", other: "Other", value: "Value",
};
const enHolder = {
  sshName: "Server, GitHub", privateKey: "Paste the key or choose a file",
  keyName: "Mail, bank, work", username: "name@example.com", key: "Type, paste or generate", website: "https://", cardName: "Atlas Card", holder: "Name on the card", number: "1234 5678 9012 3456",
  expiry: "MM/YY", securityCode: "CVC", bank: "Atlas Bank", noteName: "Note name", noteText: "Write", project: "Project name", totp: "Paste the key",
};
export const enEntries: EntriesDictionary = {
  iconLabel: "Icon", iconImage: "Image", iconLetter: "Letter", iconUnreadable: "That image cannot be used.", colourLabel: "Colour", ownColour: "Custom colour",
  glyphName: glyph => ({ globe: "Globe", mail: "Mail", landmark: "Bank", creditCard: "Card", shoppingCart: "Shopping", gamepad2: "Games", bot: "Assistant", codeXml: "Code", server: "Server", database: "Database", cloud: "Cloud", wifi: "Wi-Fi", house: "Home", briefcase: "Work", plane: "Travel", car: "Car", music: "Music", camera: "Camera", heart: "Heart", bookOpen: "Book", keyRound: "Key", shield: "Shield", phone: "Phone", star: "Star" } as Record<string, string>)[glyph] ?? "Icon",
  colourName: at => ["Grey", "Brass", "Red", "Orange", "Green", "Teal", "Blue", "Violet"][at] ?? "Colour",
  downloadFile: name => `Save ${name}`, removeFile: name => `Remove ${name}`, fileSaved: "File saved", fileTooLarge: "The file is larger than 20 MB",
  menuGenerator: "Generator", menuImport: "Import", menuSettings: "Settings", menuUpdate: "Update", menuUpdates: "Updates", menuUpdateReady: "Menu, update available",
  updateChecking: "Checking", updateCurrent: "Up to date", updateDownloading: "Downloading", updateNone: "No answer",
  clearSearch: "Clear the search", noMatches: "No entries match.", chooseEntry: "Choose an entry to see it.", entriesLabel: "Entries", resizeList: "Resize list", showLabel: filter => `Show: ${filter}`, filterName: filter => pick(enFilter, filter),
  kindName: kind => pick(enKind, kind), newTitle: kind => pick(enNew, kind),
  sub: (kind, detail, count) => {
    if (kind === "env") return `Environment, ${count} ${plural(count, "value", "values")}`;
    if (kind === "note") return count > 1 ? `Note, ${count} files` : detail ? `Note, ${detail}` : "Note";
    if (kind === "card") return detail ? `Card, ${detail}` : "Card";
    return kind === "key" && detail ? detail : pick(enKind, kind);
  },
  edit: "Edit", open: "Open", pin: "Pin", pinned: "Pinned", copyField: (label, own) => `Copy ${own ? label : low(label)}`, copyHint: "Copy", openWebsite: "Open website", oneTimeCode: "One-time code",
  secondsLeft: seconds => `${seconds} s`, secondsAria: "Seconds left", filesLabel: "File", noteLabel: "Note",
  codeInvalid: "The 2FA key is not valid.", copied: label => `${label} copied. It clears in 30 seconds.`, copiedSelection: "Selection copied. It clears in 30 seconds.", fieldLabel: id => pick(enField, id), deleted: title => `${title} deleted.`, undo: "Undo",
  conflict: "This entry was changed somewhere else. Reload it to see the latest version.", reload: "Reload", entryGone: "This entry no longer exists.", entryRecreate: "This entry no longer exists. Save creates it again.", projectTaken: () => "Name in use",
  needName: "Name needed", badName: () => "Not a valid name", sameName: () => "Repeated name", kb: size => size < 1024 ? `${size} B` : size < 1048576 ? `${Math.round(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`,
  save: "Save", deleteEntry: "Delete entry", fieldPlaceholder: key => pick(enHolder, key), addRow: label => `Add ${label}`, removeRow: label => `Remove ${label}`,
  sshGenerate: "Generate", sshBusy: "Another program is already the SSH agent. Turn its agent off to use Vault for SSH.", sshNoHost: "This key is not used on any server yet.", sshNoHostWhy: "Another program is the SSH agent.", sshAdd: "Add", sshAddTo: "Add to a server", sshNewHost: "New server", sshHosts: "Servers", sshUse: "Use", sshUseTitle: host => `Use on ${host}`, sshUseBody: host => `Connecting to ${host} will use this key from Vault.`, sshUsed: host => `This key is now used on ${host}.`, sshHostName: "Name", sshHostAddress: "Address", sshHostUser: "User", sshHostMissing: "Required.",
  passkeyLabel: "Passkey", passkeyCreated: date => `Created ${date}`, passkeySaveAsk: "Save passkey", passkeySignInAsk: "Sign in", passkeySave: "Save", passkeyContinue: "Continue", passkeyNewEntry: "New entry",
  passkeyGoesNew: "It is saved in a new entry.", passkeyReplaces: "It replaces the passkey this entry has.", passkeyNone: site => `No passkeys for ${site}.`, passkeyNoneBody: "Passkeys saved in Vault show here.", removePasskey: "Remove passkey",
  signAsk: "Sign file", signCreateAsk: "Create signing key", signAction: "Sign", signCreate: "Create", signatures: "Signatures", signShow: "Show", signSearch: "Search signatures",
  signNone: "No signatures yet.", signNoMatch: "No signatures match.", signOf: total => ` of ${total}`, signPrev: "Previous page", signNext: "Next page", signPerPage: "Signatures per page", signExists: "A signing key with this name already exists.",
  sshAsk: "Use SSH key", sshPaste: "Paste", sshBrowse: "Browse",
  sshError: code => pick({ ssh_passphrase: "Passphrase required", ssh_wrong: "Incorrect passphrase", ssh_invalid: "Invalid private key", ssh_short: "RSA requires at least 2048 bits", ssh_unsupported: "Use Ed25519 or RSA in OpenSSH or PEM", ssh_host_invalid: "Use one word without spaces", ssh_host_taken: "A server with this name already exists", ssh_address_invalid: "Invalid address", ssh_user_invalid: "Invalid user", ssh_order: "Another rule in the SSH config picks the agent for this server", ssh_config: "The SSH config has an error" }, code),
  generate: "Generate a password", makeAnother: "Make another", lengthLabel: "Length", symbolsLabel: "Symbols", numbersLabel: "Numbers", uppercaseLabel: "Uppercase", useGenerated: "Use this password", copiedShort: "Copied", clearsIn: "Clears in 30 seconds",
  shortTitle: count => count === 1 ? "Value under 8 characters" : "Values under 8 characters", shortMark: "Value under 8 characters", dontShowAgain: "Don't show again",
  shortBody: names => `Vault cannot guarantee that ${list(names, "and")} ${[names].flat().length === 1 ? "is" : "are"} hidden in command output.`,
  fieldNameHolder: "Name", valueHolder: "Value", formName: "Name",
  maxChars: limit => `${limit} characters max`, maxApps: limit => `${limit} apps max`, maxFields: limit => `${limit} fields max`,
  badValue: id => ({ number: "Not valid", expiry: "Use MM/YY", securityCode: "3 or 4 digits", pin: "4 to 12 digits", website: "Not valid" } as Record<string, string>)[id] ?? "Not valid",
  deleteFilesTitle: title => `Delete ${title}?`, deleteFilesBody: "Its files are deleted with it and cannot be restored.", deleteSigningBody: "The key cannot be restored, and nothing can sign with it again.", deleteButton: "Delete", discardTitle: "Discard the changes?", discardBody: "Nothing has been saved yet.", discard: "Discard", keepEditing: "Keep editing",
  closeKeyTitle: "Close without saving the recovery key?", closeKeyBody: "The recovery key is shown only once. Without it, a forgotten master password cannot be recovered.", goBack: "Go back", closeAnyway: "Close anyway",
  settingsTitle: "Settings", accountTitle: "Account", securityTitle: "Security", dataTitle: "Data", generalTitle: "General", categoriesTitle: "Categories",
  backToList: "Back to the list", idleTitle: "Inactivity", lastAppTitle: "Last app", passkeysTitle: "Passkeys", passkeysOn: "On in Windows", passkeysOff: "Off in Windows", passkeysOpen: "Open", helloUnset: "Windows Hello is not set up on this computer.",
  languageTitle: "Language", passwordsTitle: "Passwords", versionTitle: "Version", tipsTitle: "Tips", tipsShow: "Show", syncTitle: "Sync",
  idleChoice: minutes => minutes === 60 ? "1 hour" : minutes === 240 ? "4 hours" : `${minutes} ${plural(minutes, "minute", "minutes")}`,
  languageChoice: code => pick({ system: "System", en: "English", es: "Español" }, code),
  helloOnTitle: "Turn on Windows Hello", helloOnBody: "Type the master password once. After that, Windows Hello can unlock Vault.", turnOn: "Turn on",
  tipsWelcome: "Welcome to Vault", tipsMore: "A few more things", tipsOf: page => `${page} of 2`,
  tipAddTitle: "Add or import", tipAddLine: "Add an entry with +, or bring passwords from a browser or another manager with Import.",
  tipCopyTitle: "Copy, then it clears", tipCopyLine: "Copied values leave the clipboard after 30 seconds.", tipUnlockTitle: "One unlock for every app", tipUnlockLine: "Horizon, Nova and Nebula use this vault while it is unlocked.",
  tipLockTitle: "Lock", tipLockLine: "Lock, in the menu, closes Vault for every app. It also locks itself when idle.", tipAppsTitle: "Apps", tipAppsLine: "Each app sees only its own kind of entry, and you choose which apps get in with vault apps.",
  tipRecoveryTitle: "Recovery key", tipRecoveryLine: "It is the only way back in without the master password. Keep it safe.", gotIt: "Got it", more: "More", done: "Done",
};

const esKind = { key: "Clave", login: "Inicio de sesión", apikey: "Clave de API", card: "Tarjeta", note: "Nota", env: "Entorno", ssh: "SSH", signing: "Firma" };
const esFilter = { all: "Todas las entradas", pinned: "Destacadas", results: "Resultados", key: "Claves", passkey: "Claves de acceso", card: "Tarjetas", note: "Notas", env: "Entornos", ssh: "SSH", signing: "Firmas" };
const esNew = { key: "Nueva clave", card: "Nueva tarjeta", note: "Nueva nota", env: "Nuevo entorno", ssh: "SSH", signing: "Firma" };
const esField = {
  privateKey: "Clave privada", publicKey: "Clave pública", fingerprint: "Huella", type: "Tipo", passphrase: "Frase de contraseña",
  username: "Usuario", password: "Clave", website: "Sitio web", bank: "Banco", number: "Número", expiry: "Vencimiento", securityCode: "Código", holder: "Titular", pin: "PIN",
  key: "Clave", note: "Nota", totp: "Clave 2FA", name: "Nombre", project: "Proyecto", text: "Texto", apps: "Apps", file: "Archivo", other: "Otro", value: "Valor",
};
const esHolder = {
  sshName: "Servidor, GitHub", privateKey: "Pegar la clave o elegir un archivo",
  keyName: "Correo, banco, trabajo", username: "nombre@correo.com", key: "Escribir, pegar o generar", website: "https://", cardName: "Tarjeta Atlas", holder: "Nombre que figura en la tarjeta", number: "1234 5678 9012 3456",
  expiry: "MM/AA", securityCode: "CVC", bank: "Banco Atlas", noteName: "Nombre de la nota", noteText: "Escribir", project: "Nombre del proyecto", totp: "Pegar la clave",
};
export const esEntries: EntriesDictionary = {
  iconLabel: "Ícono", iconImage: "Imagen", iconLetter: "Letra", iconUnreadable: "Esa imagen no se puede usar.", colourLabel: "Color", ownColour: "Color propio",
  glyphName: glyph => ({ globe: "Globo", mail: "Correo", landmark: "Banco", creditCard: "Tarjeta", shoppingCart: "Compras", gamepad2: "Juegos", bot: "Asistente", codeXml: "Código", server: "Servidor", database: "Base de datos", cloud: "Nube", wifi: "Wi-Fi", house: "Casa", briefcase: "Trabajo", plane: "Viajes", car: "Auto", music: "Música", camera: "Cámara", heart: "Corazón", bookOpen: "Libro", keyRound: "Llave", shield: "Escudo", phone: "Teléfono", star: "Estrella" } as Record<string, string>)[glyph] ?? "Ícono",
  colourName: at => ["Gris", "Latón", "Rojo", "Naranja", "Verde", "Turquesa", "Azul", "Violeta"][at] ?? "Color",
  downloadFile: name => `Guardar ${name}`, removeFile: name => `Quitar ${name}`, fileSaved: "Archivo guardado", fileTooLarge: "El archivo supera los 20 MB",
  menuGenerator: "Generador", menuImport: "Importar", menuSettings: "Ajustes", menuUpdate: "Actualizar", menuUpdates: "Actualizaciones", menuUpdateReady: "Menú, actualización disponible",
  updateChecking: "Buscando", updateCurrent: "Al día", updateDownloading: "Descargando", updateNone: "Sin respuesta",
  clearSearch: "Borrar la búsqueda", noMatches: "Ninguna entrada coincide.", chooseEntry: "Elegir una entrada para verla.", entriesLabel: "Entradas", resizeList: "Cambiar el ancho de la lista", showLabel: filter => `Mostrar: ${filter}`, filterName: filter => pick(esFilter, filter),
  kindName: kind => pick(esKind, kind), newTitle: kind => pick(esNew, kind),
  sub: (kind, detail, count) => {
    if (kind === "env") return `Entorno, ${count} ${plural(count, "valor", "valores")}`;
    if (kind === "note") return count > 1 ? `Nota, ${count} archivos` : detail ? `Nota, ${detail}` : "Nota";
    if (kind === "card") return detail ? `Tarjeta, ${detail}` : "Tarjeta";
    return kind === "key" && detail ? detail : pick(esKind, kind);
  },
  edit: "Editar", open: "Abrir", pin: "Destacar", pinned: "Destacada", copyField: (label, own) => `Copiar ${own ? label : low(label)}`, copyHint: "Copiar", openWebsite: "Abrir el sitio web", oneTimeCode: "Código de un solo uso",
  secondsLeft: seconds => `${seconds} s`, secondsAria: "Segundos restantes", filesLabel: "Archivo", noteLabel: "Nota",
  codeInvalid: "La clave 2FA no es válida.", copied: (label, own) => `Copiado: ${own ? label : low(label)}. Se borra en 30 segundos.`, copiedSelection: "Selección copiada. Se borra en 30 segundos.", fieldLabel: id => pick(esField, id), deleted: title => `Se eliminó ${title}.`, undo: "Deshacer",
  conflict: "Esta entrada se cambió en otro lugar. Volver a cargarla para ver la última versión.", reload: "Volver a cargar", entryGone: "Esta entrada ya no existe.", entryRecreate: "Esta entrada ya no existe. Guardar la crea de nuevo.", projectTaken: () => "Nombre en uso",
  needName: "Falta el nombre", badName: () => "Nombre no válido", sameName: () => "Nombre repetido", kb: size => size < 1024 ? `${size} B` : size < 1048576 ? `${Math.round(size / 1024)} KB` : `${(size / 1048576).toFixed(1).replace(".", ",")} MB`,
  save: "Guardar", deleteEntry: "Eliminar entrada", fieldPlaceholder: key => pick(esHolder, key), addRow: label => `Agregar ${label}`, removeRow: label => `Quitar ${label}`,
  sshGenerate: "Generar", sshBusy: "Otro programa ya hace de agente SSH. Hay que apagar su agente para usar Vault con SSH.", sshNoHost: "Esta clave todavía no se usa en ningún servidor.", sshNoHostWhy: "Otro programa hace de agente SSH.", sshAdd: "Agregar", sshAddTo: "Agregar a un servidor", sshNewHost: "Nuevo servidor", sshHosts: "Servidores", sshUse: "Usar", sshUseTitle: host => `Usar en ${host}`, sshUseBody: host => `Al conectarse a ${host} se va a usar esta clave de Vault.`, sshUsed: host => `Esta clave ya se usa en ${host}.`, sshHostName: "Nombre", sshHostAddress: "Dirección", sshHostUser: "Usuario", sshHostMissing: "Falta completar.",
  passkeyLabel: "Clave de acceso", passkeyCreated: date => `Creada el ${date}`, passkeySaveAsk: "Guardar clave de acceso", passkeySignInAsk: "Iniciar sesión", passkeySave: "Guardar", passkeyContinue: "Continuar", passkeyNewEntry: "Nueva entrada",
  passkeyGoesNew: "Se guarda en una entrada nueva.", passkeyReplaces: "Reemplaza la clave de acceso que ya tiene.", passkeyNone: site => `No hay claves de acceso para ${site}.`, passkeyNoneBody: "Las que se guarden en Vault aparecen aquí.", removePasskey: "Quitar clave de acceso",
  signAsk: "Firmar archivo", signCreateAsk: "Crear clave de firma", signAction: "Firmar", signCreate: "Crear", signatures: "Firmas", signShow: "Mostrar", signSearch: "Buscar firmas",
  signNone: "Todavía no hay firmas.", signNoMatch: "Ninguna firma coincide.", signOf: total => ` de ${total}`, signPrev: "Página anterior", signNext: "Página siguiente", signPerPage: "Firmas por página", signExists: "Ya existe una clave de firma con ese nombre.",
  sshAsk: "Usar clave SSH", sshPaste: "Pegar", sshBrowse: "Examinar",
  sshError: code => pick({ ssh_passphrase: "Falta la frase de contraseña", ssh_wrong: "Frase de contraseña incorrecta", ssh_invalid: "Clave privada no válida", ssh_short: "RSA requiere al menos 2048 bits", ssh_unsupported: "Usar Ed25519 o RSA en OpenSSH o PEM", ssh_host_invalid: "Una sola palabra, sin espacios", ssh_host_taken: "Ya hay un servidor con ese nombre", ssh_address_invalid: "Dirección no válida", ssh_user_invalid: "Usuario no válido", ssh_order: "Otra regla de la configuración SSH elige el agente de este servidor", ssh_config: "La configuración SSH tiene un error" }, code),
  generate: "Generar una contraseña", makeAnother: "Generar otra", lengthLabel: "Longitud", symbolsLabel: "Símbolos", numbersLabel: "Números", uppercaseLabel: "Mayúsculas", useGenerated: "Usar esta contraseña", copiedShort: "Copiada", clearsIn: "Se borra en 30 segundos",
  shortTitle: count => count === 1 ? "Valor menor a 8 caracteres" : "Valores menores a 8 caracteres", shortMark: "Valor menor a 8 caracteres", dontShowAgain: "No volver a mostrar",
  shortBody: names => `Vault no puede garantizar que ${list(names, "y")} se ${[names].flat().length === 1 ? "oculte" : "oculten"} en la salida de los comandos.`,
  fieldNameHolder: "Nombre", valueHolder: "Valor", formName: "Nombre",
  maxChars: limit => `Máximo ${limit} caracteres`, maxApps: limit => `Máximo ${limit} apps`, maxFields: limit => `Máximo ${limit} campos`,
  badValue: id => ({ number: "No válido", expiry: "Usar MM/AA", securityCode: "3 o 4 dígitos", pin: "4 a 12 dígitos", website: "No válida" } as Record<string, string>)[id] ?? "No válido",
  deleteFilesTitle: title => `¿Eliminar ${title}?`, deleteFilesBody: "Sus archivos se eliminan con ella y no se pueden restaurar.", deleteSigningBody: "La clave no se puede restaurar y ya no se podrá firmar con ella.", deleteButton: "Eliminar", discardTitle: "¿Descartar los cambios?", discardBody: "Todavía no se guardó nada.", discard: "Descartar", keepEditing: "Seguir editando",
  closeKeyTitle: "¿Cerrar sin guardar la clave de recuperación?", closeKeyBody: "La clave se muestra una sola vez. Sin ella, una contraseña maestra olvidada no se puede recuperar.", goBack: "Volver", closeAnyway: "Cerrar de todos modos",
  settingsTitle: "Ajustes", accountTitle: "Cuenta", securityTitle: "Seguridad", dataTitle: "Datos", generalTitle: "General", categoriesTitle: "Categorías",
  backToList: "Volver a la lista", idleTitle: "Inactividad", lastAppTitle: "Última app", passkeysTitle: "Claves de acceso", passkeysOn: "Activadas en Windows", passkeysOff: "Desactivadas en Windows", passkeysOpen: "Abrir", helloUnset: "Windows Hello no está configurado en este dispositivo.",
  languageTitle: "Idioma", passwordsTitle: "Contraseñas", versionTitle: "Versión", tipsTitle: "Consejos", tipsShow: "Mostrar", syncTitle: "Sincronización",
  idleChoice: minutes => minutes === 60 ? "1 hora" : minutes === 240 ? "4 horas" : `${minutes} ${plural(minutes, "minuto", "minutos")}`,
  languageChoice: code => pick({ system: "Sistema", en: "English", es: "Español" }, code),
  helloOnTitle: "Activar Windows Hello", helloOnBody: "Escribir la contraseña maestra una vez. Después, Windows Hello puede desbloquear Vault.", turnOn: "Activar",
  tipsWelcome: "Bienvenido a Vault", tipsMore: "Algunas cosas más", tipsOf: page => `${page} de 2`,
  tipAddTitle: "Agregar o importar", tipAddLine: "Agregar una entrada con +, o traer contraseñas de un navegador u otro administrador con Importar.",
  tipCopyTitle: "Copiar, y después se borra", tipCopyLine: "Los valores copiados salen del portapapeles a los 30 segundos.", tipUnlockTitle: "Un desbloqueo para todas las apps", tipUnlockLine: "Horizon, Nova y Nebula usan esta bóveda mientras está desbloqueada.",
  tipLockTitle: "Bloquear", tipLockLine: "Bloquear, en el menú, cierra Vault para todas las apps. También se bloquea solo cuando está inactivo.", tipAppsTitle: "Apps", tipAppsLine: "Cada app ve solo su propio tipo de entrada, y se elige qué apps entran con vault apps.",
  tipRecoveryTitle: "Clave de recuperación", tipRecoveryLine: "Es la única forma de volver a entrar sin la contraseña maestra. Conviene guardarla bien.", gotIt: "Entendido", more: "Más", done: "Listo",
};
