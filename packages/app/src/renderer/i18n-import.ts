// The words of the import page, in English and in Spanish, each written on its own. Spanish is impersonal: no voseo and no tuteo.
export type ImportDictionary = {
  importSourceLabel: string; importSourceName(source: string): string;
  importFileLabel: string; importFirst: string;
  importWrongFormat: string; importEncrypted: string; importEmptyFile: string; importTooLarge: string; importFull: string; importNotFound: string; importLocked: string;
  importMapTitle: string; importMapBody: string; importMapPart(part: string): string; importMapNone: string; importColumn(number: number, name: string): string; importMapNeed: string;
  importRead(file: string): string;
  importNothing: string; importUnmappedTitle(count: number): string; importWhy(reason: string): string; importMore(count: number): string; importShowAll(count: number): string; importFullCount(entries: number, held: number, limit: number): string; importShowFewer: string;
  importReview: string; importStart: string; importWorking: string;
  importConflictOf(index: number, total: number): string; importConflictBody: string; importInVault: string; importEarlier: string; importInFile: string; importShow: string; importHide: string; importDiffers: string; importEmptyValue: string;
  importKeepBoth: string; importKeepBothLine: string; importKeepVault: string; importKeepVaultLine: string; importUseFile: string; importUseFileLine: string; importApplyRest(count: number): string; importNext: string; importPrevious: string;
  importDoneTitle: string; importAdded(count: number): string; importReplaced(count: number): string; importKept(count: number): string; importSkipped(count: number): string; importFiles(count: number): string; importDone: string; importAgain: string;
};
const many = (n: unknown, one: string, other: string) => Number(n) === 1 ? one : other;
const SOURCES_EN: Record<string, string> = { auto: "Automatic", dotenv: ".env file", "1password": "1Password", bitwarden: "Bitwarden", chrome: "Chrome or Edge", firefox: "Firefox", apple: "Apple Passwords or iCloud Keychain", keepass: "KeePass", csv: "Other (CSV)" };
const SOURCES_ES: Record<string, string> = { auto: "Automático", dotenv: "Archivo .env", "1password": "1Password", bitwarden: "Bitwarden", chrome: "Chrome o Edge", firefox: "Firefox", apple: "Contraseñas de Apple o Llavero de iCloud", keepass: "KeePass", csv: "Otro (CSV)" };
const LINES_EN: Record<string, string> = { "1password": "The full export (.1pux) or the CSV export.", bitwarden: "The unencrypted JSON, the .zip with attachments or the CSV.", chrome: "The CSV from the password manager of either browser.", firefox: "The CSV from Passwords (about:logins).", apple: "The CSV from the Passwords app.", keepass: "KeePass 2 XML or the CSV from KeePass or KeePassXC.", dotenv: "A .env file of NAME=value lines, saved into one environment entry.", csv: "Any CSV with a header row; the columns can be matched by hand." };
const LINES_ES: Record<string, string> = { "1password": "La exportación completa (.1pux) o la exportación en CSV.", bitwarden: "El JSON sin cifrar, el .zip con adjuntos o el CSV.", chrome: "El CSV del administrador de contraseñas de cualquiera de los dos navegadores.", firefox: "El CSV de Contraseñas (about:logins).", apple: "El CSV de la app Contraseñas.", keepass: "El XML de KeePass 2 o el CSV de KeePass o KeePassXC.", dotenv: "Un archivo .env de líneas NOMBRE=valor, guardado en una entrada de entorno.", csv: "Cualquier CSV con fila de encabezado; las columnas se pueden asignar a mano." };
const PARTS_EN: Record<string, string> = { title: "Title", website: "Website", username: "Username", password: "Password", notes: "Notes", totp: "One-time code" };
const PARTS_ES: Record<string, string> = { title: "Título", website: "Sitio web", username: "Usuario", password: "Contraseña", notes: "Notas", totp: "Código de un solo uso" };
const WHY_EN: Record<string, string> = { kind: "a type of item Vault does not keep", state: "deleted or inactive in the source", passkey: "passkeys cannot be imported", history: "password history is not imported", limits: "too large for a Vault entry", attachment_large: "attachment over 20 MB", attachment_missing: "attachment missing from the file", attachment_room: "no room left in Vault for the attachment", otp: "one-time code settings Vault cannot run; kept as fields on the entry" };
const WHY_ES: Record<string, string> = { kind: "un tipo de elemento que Vault no guarda", state: "eliminado o inactivo en el origen", passkey: "las claves de acceso no se pueden importar", history: "el historial de contraseñas no se importa", limits: "demasiado grande para una entrada de Vault", attachment_large: "adjunto de más de 20 MB", attachment_missing: "adjunto que falta en el archivo", attachment_room: "no queda lugar en Vault para el adjunto", otp: "ajustes de código de un solo uso que Vault no puede ejecutar; se guardaron como campos de la entrada" };
const pick = (table: Record<string, string>, key: unknown) => Object.hasOwn(table, String(key)) ? table[String(key)] : String(key);
export const enImport: ImportDictionary = {

  importSourceLabel: "Source", importSourceName: source => pick(SOURCES_EN, source),
  importFileLabel: "File", importFirst: "Choose a file first.",
  importWrongFormat: "That file does not look like an export from the source chosen. Choose another source, or let Vault detect it.", importEncrypted: "That export is encrypted. Export it again from the other app without encryption, then choose the new file.",
  importEmptyFile: "That file is empty or damaged.", importTooLarge: "That file is too large to import.", importFull: "Importing this file would take Vault past its limit of 4,096 entries.", importNotFound: "Vault could not open that file. Choose it again.", importLocked: "Vault is locked. Unlock it and try again.",
  importMapTitle: "Match the columns", importMapBody: "Vault did not recognise this file's columns. Choose which column holds each part.", importMapPart: part => pick(PARTS_EN, part), importMapNone: "Not in the file", importColumn: (number, name) => `Column ${number}: ${name || "no name"}`,
  importMapNeed: "Choose the password column and a website or username column, and use each column once.",
  importRead: file => `Read ${file}.`,
  importNothing: "There is nothing new to import.",
  importUnmappedTitle: n => `${n} ${many(n, "item cannot", "items cannot")} be imported`, importWhy: reason => pick(WHY_EN, reason), importMore: n => `and ${n} more`, importShowAll: n => `Show all ${n}`, importFullCount: (entries, held, limit) => `This file has ${Number(entries).toLocaleString("en")} entries${held ? ` and Vault already holds ${Number(held).toLocaleString("en")}` : ""}, and Vault keeps at most ${Number(limit).toLocaleString("en")}. Nothing was imported.`, importShowFewer: "Show fewer",
  importReview: "Review conflicts", importStart: "Import", importWorking: "Importing",
  importConflictOf: (index, total) => `Conflict ${index} of ${total}`, importConflictBody: "Vault already has an entry for the same site and user, or with the same name, and it differs from the one in the file.", importInVault: "In Vault", importEarlier: "Earlier in the file", importInFile: "In the file",
  importShow: "Show passwords", importHide: "Hide passwords", importDiffers: "Different", importEmptyValue: "Empty",
  importKeepBoth: "Keep both", importKeepBothLine: "Add the imported entry beside the one in Vault.", importKeepVault: "Keep Vault's", importKeepVaultLine: "Leave Vault as it is and do not import this entry.",
  importUseFile: "Use the imported one", importUseFileLine: "Replace the fields in Vault with the file's. Attachments already in Vault stay.", importApplyRest: n => `Use this choice for ${many(n, "the remaining conflict", `the ${n} remaining conflicts`)}`, importNext: "Next", importPrevious: "Previous",
  importDoneTitle: "Import finished", importAdded: n => `${n} ${many(n, "entry", "entries")} added`, importReplaced: n => `${n} ${many(n, "entry", "entries")} replaced`, importKept: n => `${n} ${many(n, "entry", "entries")} kept as in Vault`, importSkipped: n => `${n} already in Vault`,
  importFiles: n => `${n} ${many(n, "attachment", "attachments")} stored`, importDone: "Done", importAgain: "Import another file",
};
export const esImport: ImportDictionary = {

  importSourceLabel: "Origen", importSourceName: source => pick(SOURCES_ES, source),
  importFileLabel: "Archivo", importFirst: "Primero hay que elegir un archivo.",
  importWrongFormat: "Ese archivo no parece una exportación del origen elegido. Elegir otro origen o dejar que Vault lo detecte.", importEncrypted: "Esa exportación está cifrada. Volver a exportarla desde la otra app sin cifrado y elegir el archivo nuevo.",
  importEmptyFile: "Ese archivo está vacío o dañado.", importTooLarge: "Ese archivo es demasiado grande para importarlo.", importFull: "Importar este archivo superaría el límite de 4096 entradas de Vault.", importNotFound: "Vault no pudo abrir ese archivo. Volver a elegirlo.", importLocked: "Vault está bloqueado. Desbloquearlo y volver a intentar.",
  importMapTitle: "Asignar las columnas", importMapBody: "Vault no reconoció las columnas de este archivo. Elegir qué columna contiene cada parte.", importMapPart: part => pick(PARTS_ES, part), importMapNone: "No está en el archivo", importColumn: (number, name) => `Columna ${number}: ${name || "sin nombre"}`,
  importMapNeed: "Elegir la columna de la contraseña y una de sitio web o de usuario, y usar cada columna una sola vez.",
  importRead: file => `Se leyó ${file}.`,
  importNothing: "No hay nada nuevo para importar.",
  importUnmappedTitle: n => `${n} ${many(n, "elemento no se puede", "elementos no se pueden")} importar`, importWhy: reason => pick(WHY_ES, reason), importMore: n => `y ${n} más`, importShowAll: n => `Mostrar los ${n}`, importFullCount: (entries, held, limit) => `Este archivo tiene ${Number(entries).toLocaleString("es")} entradas${held ? ` y Vault ya guarda ${Number(held).toLocaleString("es")}` : ""}, y Vault guarda como máximo ${Number(limit).toLocaleString("es")}. No se importó nada.`, importShowFewer: "Mostrar menos",
  importReview: "Revisar los conflictos", importStart: "Importar", importWorking: "Importando",
  importConflictOf: (index, total) => `Conflicto ${index} de ${total}`, importConflictBody: "Vault ya tiene una entrada para el mismo sitio y usuario, o con el mismo nombre, y difiere de la del archivo.", importInVault: "En Vault", importEarlier: "Antes en el archivo", importInFile: "En el archivo",
  importShow: "Mostrar las contraseñas", importHide: "Ocultar las contraseñas", importDiffers: "Distinto", importEmptyValue: "Vacío",
  importKeepBoth: "Conservar ambas", importKeepBothLine: "Agregar la entrada importada junto a la de Vault.", importKeepVault: "Conservar la de Vault", importKeepVaultLine: "Dejar Vault como está y no importar esta entrada.",
  importUseFile: "Usar la importada", importUseFileLine: "Reemplazar los campos de Vault por los del archivo. Los adjuntos que ya están en Vault se conservan.", importApplyRest: n => `Aplicar esta elección ${many(n, "al conflicto restante", `a los ${n} conflictos restantes`)}`, importNext: "Siguiente", importPrevious: "Anterior",
  importDoneTitle: "Importación terminada", importAdded: n => `${n} ${many(n, "entrada agregada", "entradas agregadas")}`, importReplaced: n => `${n} ${many(n, "entrada reemplazada", "entradas reemplazadas")}`, importKept: n => `${n} ${many(n, "entrada conservada", "entradas conservadas")} como en Vault`, importSkipped: n => `${n} ya ${many(n, "estaba", "estaban")} en Vault`,
  importFiles: n => `${n} ${many(n, "adjunto guardado", "adjuntos guardados")}`, importDone: "Listo", importAgain: "Importar otro archivo",
};
