import type { Kind } from "vault-core";
import { ServiceError } from "./errors.ts";
import { accept, draft, missing, parsed, put, set, sites, typeOf } from "./import-model.ts";
import type { Attached, Parsed } from "./import-model.ts";
import type { Zip } from "./zip.ts";
type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const str = (value: unknown) => typeof value === "string" ? value : "";
const month = (value: unknown) => { const n = Number(str(value) || value); return Number.isInteger(n) && n >= 1 && n <= 12 ? String(n).padStart(2, "0") : ""; };
const IDENTITY: [string, string, boolean][] = [["title", "Title", false], ["firstName", "First name", false], ["middleName", "Middle name", false], ["lastName", "Last name", false], ["company", "Company", false], ["email", "Email", false], ["phone", "Phone", false],
  ["address1", "Address 1", false], ["address2", "Address 2", false], ["address3", "Address 3", false], ["city", "City", false], ["state", "State", false], ["postalCode", "Postal code", false], ["country", "Country", false], ["username", "Username", false],
  ["ssn", "Social security number", true], ["passportNumber", "Passport number", true], ["licenseNumber", "License number", true]];
/** Bitwarden's JSON export is plain when `encrypted` is false; an encrypted one (account restricted or password protected) is refused with its own code. */
export function bitwardenJson(data: unknown, zip?: Zip): Parsed {
  const root = object(data); if (!root) throw new ServiceError("wrong_format");
  if (root.encrypted === true || "encKeyValidation_DO_NOT_EDIT" in root || typeof root.data === "string" && !Array.isArray(root.items)) throw new ServiceError("encrypted_export");
  if (!Array.isArray(root.items)) throw new ServiceError("wrong_format");
  if (root.items.length > 10000) throw new ServiceError("too_large", 413);
  const folders = new Map(array(root.folders).map(object).flatMap(folder => folder ? [[str(folder.id), str(folder.name)] as const] : [])), out = parsed();
  const names = zip ? new Map(zip.entries.map(entry => [entry.name, entry])) : new Map(), claimed = new Set<string>();
  const called = new Map<string, number>(); for (const raw of root.items) { const name = str(object(raw)?.name); called.set(name, (called.get(name) ?? 0) + 1); }
  for (const raw of root.items) {
    const item = object(raw); if (!item) throw new ServiceError("invalid");
    const title = str(item.name), type = Number(item.type);
    if (item.deletedDate) { out.unmapped.push({ name: title, reason: "state" }); continue; }
    const login = object(item.login), card = object(item.card), identity = object(item.identity), ssh = object(item.sshKey);
    const kind: Kind | undefined = type === 1 ? "login" : type === 2 ? "note" : type === 3 ? "card" : type === 4 ? "custom" : type === 5 || ssh ? "key" : undefined;
    if (!kind) { out.unmapped.push({ name: title, reason: "kind" }); continue; }
    const entry = draft(kind, title); entry.favorite = item.favorite === true; entry.note = str(item.notes);
    if (kind === "login") {
      if (!login) throw new ServiceError("invalid");
      if (!Array.isArray(login.uris ?? [])) throw new ServiceError("invalid");
      if (array(login.uris).length > 100) throw new ServiceError("invalid");
      sites(entry, array(login.uris).map(uri => str(object(uri)?.uri))); set(entry, "username", str(login.username)); set(entry, "password", str(login.password)); entry.totp = str(login.totp);
      array(login.uris).forEach((uri, index) => { const match = object(uri)?.match; if (typeof match === "number" || typeof match === "string") put(entry, `website-match-${index + 1}`, `Website ${index + 1} match rule`, String(match)); });
      if (array(login.fido2Credentials).length) out.unmapped.push({ name: title, reason: "passkey" });
    } else if (kind === "card" && card) {
      const year = str(card.expYear).replace(/^(\d{2})(\d{2})$/, "$2"), expiry = [month(card.expMonth), year.slice(-2)].filter(Boolean).join("/");
      set(entry, "holder", str(card.cardholderName)); set(entry, "number", str(card.number)); set(entry, "securityCode", str(card.code)); set(entry, "expiry", expiry); put(entry, "brand", "Brand", str(card.brand));
    } else if (kind === "custom" && identity) {
      put(entry, "category", "Category", "Identity");
      for (const [key, name, secret] of IDENTITY) put(entry, key, name, str(identity[key]), secret);
    } else if (kind === "key" && ssh) {
      set(entry, "key", str(ssh.privateKey)); put(entry, "public-key", "Public key", str(ssh.publicKey)); put(entry, "fingerprint", "Fingerprint", str(ssh.keyFingerprint));
    }
    if (Number(item.reprompt)) put(entry, "reprompt", "Ask for the master password again", String(item.reprompt));
    const folder = folders.get(str(item.folderId)); if (folder) put(entry, "folder", "Folder", folder);
    for (const raw of array(item.fields)) {
      const field = object(raw); if (!field) continue;
      if (Number(field.type) === 3) { const linked = Number(field.linkedId); put(entry, str(field.name) || "field", str(field.name) || "Field", `Linked to ${linked === 100 ? "username" : linked === 101 ? "password" : `field ${field.linkedId}`}`); continue; }
      put(entry, str(field.name) || "field", str(field.name) || "Field", str(field.value), Number(field.type) === 1);
    }
    if (array(item.passwordHistory).length) out.unmapped.push({ name: title, reason: "history" });
    const attached: Attached[] = [], id = str(item.id);
    for (const raw of array(item.attachments)) {
      const file = object(raw), name = str(file?.fileName) || str(file?.name); if (!name) continue;
      const found = id && (names.get(`attachments/${id}/${name}`) ?? names.get(`${id}/${name}`)) || called.get(title) === 1 && names.get(`attachments/${title}/${name}`);
      if (found) { attached.push({ name, type: typeOf(name), size: found.size, zip: found.name }); claimed.add(found.name); } else missing(out, title, name);
    }
    // The folder of an attachment is the item's id, or (in the current layout, which has no attachment list in the JSON) the item's name when no other item shares it.
    const folderNames = [...id ? [`attachments/${id}/`, `${id}/`] : [], ...called.get(title) === 1 && title ? [`attachments/${title}/`] : []];
    if (zip) for (const entryFile of zip.entries) {
      const prefix = folderNames.find(folder => entryFile.name.startsWith(folder)), match = prefix ? entryFile.name.slice(prefix.length) : "";
      if (match && !match.includes("/") && !attached.some(a => a.zip === entryFile.name)) { attached.push({ name: match, type: typeOf(match), size: entryFile.size, zip: entryFile.name }); claimed.add(entryFile.name); }
    }
    accept(out, entry, attached, title);
  }
  if (zip) for (const entryFile of zip.entries) {
    if (!entryFile.name.startsWith("attachments/") || entryFile.name.endsWith("/") || claimed.has(entryFile.name)) continue;
    const [, owner = "", ...file] = entryFile.name.split("/"); missing(out, owner, file.join("/") || owner);
  }
  return out;
}
