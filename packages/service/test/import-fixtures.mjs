// Synthetic exports in each product's layout, for the import tests and the app smoke. Every value is invented; the secrets are marked so a test can look for them.
import { generateKeyPairSync } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";
export const SECRET = "synthetic-import-secret", MiB = 1024 * 1024;
/** A zip archive. A file is [name, bytes, options]; `declared`, `flags`, `method` and `packed` let a test lie in the directory the way a hostile archive would. */
export function zip(files, { comment = "" } = {}) {
  const locals = [], central = []; let offset = 0;
  for (const [name, data, options = {}] of files) {
    const raw = Buffer.from(data), method = options.method ?? (options.store ? 0 : 8), packed = options.packed ?? (method === 8 ? deflateRawSync(raw) : raw), nameBytes = Buffer.from(name), flags = options.flags ?? 0x800;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8); local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(options.declared ?? raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(flags, 8); entry.writeUInt16LE(method, 10); entry.writeUInt32LE(crc32(raw), 16); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(options.declared ?? raw.length, 24); entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed); central.push(entry, nameBytes); offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), note = Buffer.from(comment);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(note.length, 20);
  return Buffer.concat([...locals, directory, end, note]);
}
const field = (title, id, value) => ({ title, id, value, indexAtSource: 0, guarded: false, multiline: false, dontGenerate: false, inputTraits: { keyboard: "default", correction: "default", capitalization: "default" } });
const item = (categoryUuid, overview, details, extra = {}) => ({ uuid: `${categoryUuid}-${overview.title}`.replace(/\W/g, ""), favIndex: 0, createdAt: 1700000000, updatedAt: 1700000100, state: "active", categoryUuid, details: { loginFields: [], notesPlain: "", sections: [], passwordHistory: [], ...details }, overview: { subtitle: "", urls: [], tags: [], ps: 0, ...overview }, ...extra });
export const DOCUMENT = Buffer.from("%PDF synthetic contract ñ\n".repeat(50)), NOTE_FILE = Buffer.from("hello");
/** A .1pux as 1Password 8 writes it: export.attributes, export.data and a files folder named after each document id. */
export function onePux({ big = false } = {}) {
  const login = item("001", { title: "Ejemplo Ñandú 日本語", url: "https://example.test/login", urls: [{ label: "", url: "https://example.test/login" }, { label: "", url: "https://alt.example.test" }], tags: ["work", "日本"] }, {
    loginFields: [{ value: "alex@example.test", id: "", name: "username", fieldType: "T", designation: "username" }, { value: `${SECRET}-login`, id: "", name: "password", fieldType: "P", designation: "password" }, { value: "A-1234", id: "", name: "Account number", fieldType: "T" }],
    notesPlain: "Línea 1\nLínea \"dos\", con coma", passwordHistory: [{ value: "old", time: 1 }],
    sections: [{ title: "", name: "Section_a", fields: [field("one-time password", "TOTP_1", { totp: "otpauth://totp/Ex:alex?secret=JBSWY3DPEHPK3PXP&issuer=Ex" }), field("Memorable word", "word", { concealed: "ñandú" })] }],
  }, { favIndex: 1 });
  const card = item("002", { title: "Tarjeta Ñ" }, { sections: [
    { title: "", name: "", fields: [field("cardholder name", "cardholder", { string: "Alex Ñ" }), field("type", "type", { creditCardType: "visa" }), field("number", "ccnum", { creditCardNumber: "4111111111111111" }), field("verification number", "cvv", { concealed: "123" }), field("expiry date", "expiry", { monthYear: 202712 }), field("valid from", "validFrom", { monthYear: 202301 })] },
    { title: "Additional Details", name: "extra", fields: [field("PIN", "pin", { concealed: "4321" }), field("issuing bank", "bank", { string: "Banco Ñ" })] }] });
  const note = item("003", { title: "Nota segura" }, { notesPlain: "Secure note text ✓" });
  const identity = item("004", { title: "Identidad" }, { sections: [{ title: "Identification", name: "name", fields: [field("first name", "firstname", { string: "Alex" }), field("birth date", "birthdate", { date: 631152000 }), field("gender", "gender", { gender: "female" })] }, { title: "Address", name: "address", fields: [field("address", "address", { address: { street: "1 Calle", city: "Madrid", country: "es", zip: "28001", state: "M" } })] }] });
  const document = item("006", { title: "Contrato" }, { documentAttributes: { fileName: "contract.pdf", documentId: "DOC1", decryptedSize: DOCUMENT.length } });
  const license = item("100", { title: "Licencia" }, { sections: [{ title: "", name: "", fields: [field("license key", "reg_code", { string: "LIC-0000-1111" }), field("version", "product_version", { string: "5" })] }] });
  const credential = item("112", { title: "Credencial API" }, { sections: [{ title: "", name: "", fields: [field("credential", "credential", { concealed: `${SECRET}-api` }), field("hostname", "hostname", { string: "api.example.test" })] }] });
  const password = item("005", { title: "Solo contraseña" }, { password: `${SECRET}-password` });
  const attached = item("001", { title: "Con adjunto", url: "https://files.example.test" }, { loginFields: [{ value: "u", id: "", name: "username", fieldType: "T", designation: "username" }, { value: "p", id: "", name: "password", fieldType: "P", designation: "password" }], sections: [{ title: "", name: "", fields: [field("notes.txt", "f1", { file: { fileName: "notes.txt", documentId: "DOC2", decryptedSize: NOTE_FILE.length } })] }] });
  const lost = item("001", { title: "Adjunto perdido", url: "https://lost.example.test" }, { sections: [{ title: "", name: "", fields: [field("gone.bin", "f2", { file: { fileName: "gone.bin", documentId: "DOC3", decryptedSize: 3 } })] }] });
  const huge = item("001", { title: "Adjunto enorme", url: "https://huge.example.test" }, { sections: [{ title: "", name: "", fields: [field("big.bin", "f3", { file: { fileName: "big.bin", documentId: "BIG", decryptedSize: 20 * MiB + 1 } })] }] });
  const exact = item("001", { title: "Adjunto justo", url: "https://exact.example.test" }, { sections: [{ title: "", name: "", fields: [field("exact.bin", "f4", { file: { fileName: "exact.bin", documentId: "EXACT", decryptedSize: 20 * MiB } })] }] });
  const archived = item("001", { title: "Archivado", url: "https://archived.example.test" }, {}, { state: "archived" });
  const trashed = item("001", { title: "En la papelera", url: "https://trashed.example.test" }, {}, { state: "trashed" });
  const shared = item("001", { title: "Compartido", url: "https://shared.example.test" }, { loginFields: [{ value: "team", id: "", name: "username", fieldType: "T", designation: "username" }, { value: "team-pw", id: "", name: "password", fieldType: "P", designation: "password" }] });
  const files = [["export.attributes", JSON.stringify({ version: 3, description: "1Password Unencrypted Export", createdAt: 1700000000 })]];
  const personal = [login, card, note, identity, document, license, credential, password, attached, lost, archived, trashed, ...big ? [huge, exact] : []];
  files.push(["export.data", JSON.stringify({ accounts: [{ attrs: { accountName: "Synthetic", name: "Synthetic", avatar: "", email: "s@example.test", uuid: "ACCT", domain: "https://my.1password.com/" }, vaults: [{ attrs: { uuid: "V1", desc: "", avatar: "", name: "Personal", type: "P" }, items: personal }, { attrs: { uuid: "V2", desc: "", avatar: "", name: "Shared", type: "U" }, items: [shared] }] }] })]);
  files.push(["files/DOC1___contract.pdf", DOCUMENT], ["files/DOC2___notes.txt", NOTE_FILE]);
  if (big) files.push(["files/BIG___big.bin", Buffer.alloc(20 * MiB + 1)], ["files/EXACT___exact.bin", Buffer.alloc(20 * MiB, 7)]);
  return zip(files);
}
export const sshFixture = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
/** Bitwarden's JSON export: the four documented item types, a folder, custom fields of each documented kind, a trashed item and a passkey. */
export function bitwardenJson() {
  const base = { organizationId: null, folderId: null, reprompt: 0, favorite: false, collectionIds: null, revisionDate: "2026-01-01T00:00:00.000Z", creationDate: "2026-01-01T00:00:00.000Z", deletedDate: null, passwordHistory: null, notes: null, fields: [] };
  return JSON.stringify({ encrypted: false, folders: [{ id: "F1", name: "Trabajo" }], items: [
    { ...base, id: "I1", folderId: "F1", type: 1, name: "Bitwarden Ñ", notes: "nota\ncon salto", favorite: true, fields: [{ name: "PIN", value: "9876", type: 1 }, { name: "Plain", value: "texto", type: 0 }, { name: "Flag", value: "true", type: 2 }, { name: "Linked", value: null, type: 3, linkedId: 100 }],
      login: { uris: [{ match: null, uri: "https://bw.example.test" }, { match: null, uri: "https://bw2.example.test" }], username: "bw-user", password: `${SECRET}-bitwarden`, totp: "otpauth://totp/Bw:u?secret=JBSWY3DPEHPK3PXP", fido2Credentials: [{ credentialId: "x" }] }, passwordHistory: [{ lastUsedDate: "2026-01-01T00:00:00.000Z", password: "old" }] },
    { ...base, id: "I2", type: 2, name: "Nota BW", notes: "texto de la nota", secureNote: { type: 0 } },
    { ...base, id: "I3", type: 3, name: "Tarjeta BW", card: { cardholderName: "Alex", brand: "Visa", number: "4111111111111111", expMonth: "3", expYear: "2029", code: "321" } },
    { ...base, id: "I4", type: 4, name: "Identidad BW", identity: { title: "Sra", firstName: "Alex", lastName: "Ñ", address1: "1 Calle", city: "Madrid", country: "ES", email: "a@example.test", ssn: "000-00-0000", passportNumber: "P123" } },
    { ...base, id: "I5", type: 5, name: "SSH BW", sshKey: { privateKey: sshFixture, publicKey: "ssh-ed25519 AAAA synthetic", keyFingerprint: "SHA256:synthetic" } },
    { ...base, id: "I6", type: 1, name: "Borrado", deletedDate: "2026-02-01T00:00:00.000Z", login: { uris: [], username: "x", password: "y" } },
  ] });
}
export const bitwardenZip = () => zip([["data.json", bitwardenJson().replace('"id":"I2"', '"id":"I2","attachments":[{"id":"A1","fileName":"manual.pdf","size":10},{"id":"A2","fileName":"absent.txt","size":1}]')], ["attachments/I2/manual.pdf", Buffer.from("manual bytes")], ["attachments/I1/stray.txt", Buffer.from("stray")]]);
export const bitwardenCsv = () => [
  "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
  `Trabajo,1,login,"Con, coma ""y comillas""","línea uno\nlínea dos","PIN: 1234\nOtra: valor: con dos puntos",0,"https://csv.example.test\nhttps://csv2.example.test",csv-user,${SECRET}-csv,otpauth://totp/Csv:u?secret=JBSWY3DPEHPK3PXP`,
  ",0,note,Nota CSV,solo texto,,0,,,,", ",0,card,Tarjeta CSV,,,0,,,,",
].join("\r\n") + "\r\n";
export const chromeCsv = () => `name,url,username,password,note\r\nChrome Ñ,https://chrome.example.test,u1,${SECRET}-chrome,"nota, con coma"\r\n`;
export const firefoxCsv = () => `"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\r\n"https://firefox.example.test","u2","${SECRET}-firefox","","https://firefox.example.test","{guid}",1,1,1\r\n`;
export const appleCsv = () => `Title,URL,Username,Password,Notes,OTPAuth\r\nApple Ñ,https://apple.example.test,u3,${SECRET}-apple,nota,otpauth://totp/Ap:u?secret=JBSWY3DPEHPK3PXP\r\n`;
export const onePasswordCsv = () => `Title,Website,Username,Password,One-time password,Favorite status,Archived status,Tags,Notes\r\n1P Ñ,https://onepassword.example.test,u4,${SECRET}-1p,otpauth://totp/P:u?secret=JBSWY3DPEHPK3PXP,true,false,"a, b","línea\r\ndos"\r\n`;
export const keepassCsv = () => `"Account","Login Name","Password","Web Site","Comments"\r\n"KP Ñ","u5","${SECRET}-kp","https://kp.example.test","c"\r\n`;
export const keepassXcCsv = () => `"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"\r\n"Root/Sub","KPXC Ñ","u6","${SECRET}-kpxc","https://kpxc.example.test","n","JBSWY3DPEHPK3PXP","0","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z"\r\n`;
export const genericCsv = () => `Sitio,Cuenta,Clave,Comentario,Secreto\r\nhttps://generic.example.test,u7,${SECRET}-generic,"c, d",JBSWY3DPEHPK3PXP\r\n`;
const string = (key, value, hidden = false) => `<String><Key>${key}</Key><Value${hidden ? ' ProtectInMemory="True"' : ""}>${value}</Value></String>`;
/** KeePass 2 XML: groups, the five standard strings, a protected-in-memory password, a custom string, an otp, tags, a history and an attachment, and the recycle bin. */
export function keepassXml() {
  const entry = (title, url, extra = "") => `<Entry><UUID>${Buffer.from(title).toString("base64")}</UUID>${string("Title", title)}${string("UserName", "kp-user")}${string("Password", `${SECRET}-keepass`, true)}${string("URL", url)}${string("Notes", "línea &amp; &lt;b&gt;")}${extra}</Entry>`;
  return `<?xml version="1.0" encoding="utf-8" standalone="yes"?><KeePassFile><Meta><RecycleBinUUID>QklO</RecycleBinUUID><Binaries><Binary ID="0" Compressed="False">${Buffer.from("keepass attachment").toString("base64")}</Binary></Binaries></Meta><Root><Group><UUID>Uk9PVA==</UUID><Name>Database</Name>`
    + entry("KeePass Ñ", "https://keepass.example.test", `${string("Custom", "valor", true)}${string("otp", "otpauth://totp/Kp:u?secret=JBSWY3DPEHPK3PXP")}<Tags>uno;dos</Tags><Binary><Key>adjunto.txt</Key><Value Ref="0"/></Binary><History>${entry("old", "https://old.example.test")}</History>`)
    + `<Group><UUID>U1VC</UUID><Name>Sub</Name>${entry("En subgrupo", "https://sub.example.test")}</Group><Group><UUID>QklO</UUID><Name>Recycle Bin</Name>${entry("Reciclada", "https://bin.example.test")}</Group></Group><DeletedObjects/></Root></KeePassFile>`;
}
