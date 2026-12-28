import type { Kind } from "vault-core";
import { ServiceError } from "./errors.ts";
import { accept, draft, missing, parsed, put, set, sites, typeOf } from "./import-model.ts";
import type { Attached, Parsed } from "./import-model.ts";
import type { Zip } from "./zip.ts";
export const DATA_CAP = 64 * 1024 * 1024;
type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const str = (value: unknown) => typeof value === "string" ? value : "";
const invalid = () => new ServiceError("invalid");
// The category names of 1Password items; a code not listed here is shown as "Category <code>".
const CATEGORIES: Record<string, string> = {
  "001": "Login", "002": "Credit Card", "003": "Secure Note", "004": "Identity", "005": "Password", "006": "Document", "100": "Software License", "101": "Bank Account", "102": "Database",
  "103": "Driver License", "104": "Outdoor License", "105": "Membership", "106": "Passport", "107": "Reward Program", "108": "Social Security Number", "109": "Wireless Router",
  "110": "Server", "111": "Email Account", "112": "API Credential", "113": "Medical Record", "114": "SSH Key",
};
const two = (n: number) => String(n).padStart(2, "0");
/** A field value of the export as text: strings as they are, dates and months as dates, an address on lines. Anything with another shape is nothing. */
function text(value: unknown): { text: string; secret: boolean; kind: string; more?: [string, string, string][] } | undefined {
  const v = object(value); if (!v) return undefined;
  const [kind] = Object.keys(v); if (kind === undefined) return { text: "", secret: false, kind: "" };
  const raw = v[kind];
  if (kind === "concealed") return typeof raw === "string" ? { text: raw, secret: true, kind } : undefined;
  if (kind === "totp") return typeof raw === "string" ? { text: raw, secret: true, kind } : undefined;
  if (kind === "date") return Number.isFinite(raw) ? { text: new Date(Number(raw) * 1000).toISOString().slice(0, 10), secret: false, kind } : undefined;
  if (kind === "monthYear") { const n = Number(raw); return Number.isInteger(n) && n > 100000 ? { text: `${two(n % 100)}/${Math.floor(n / 100)}`, secret: false, kind } : undefined; }
  if (kind === "address") { const a = object(raw); return a ? { text: [a.street, [a.city, a.state, a.zip].map(str).filter(Boolean).join(" "), a.country].map(str).filter(Boolean).join("\n"), secret: false, kind } : undefined; }
  if (kind === "email") { const e = object(raw); return e ? { text: str(e.email_address), secret: false, kind, more: [["provider", "Email provider", str(e.provider)]] } : typeof raw === "string" ? { text: raw, secret: false, kind } : undefined; }
  if (kind === "sshKey") { const k = object(raw), meta = object(k?.metadata); return k ? { text: str(k.privateKey) || str(meta?.privateKey), secret: true, kind, more: [["public-key", "Public key", str(meta?.publicKey)], ["fingerprint", "Fingerprint", str(meta?.fingerprint)], ["key-type", "Key type", str(meta?.keyType)]] } : undefined; }
  if (typeof raw === "string") return { text: raw, secret: false, kind };
  if (typeof raw === "number" || typeof raw === "boolean") return { text: String(raw), secret: false, kind };
  if (raw !== null && typeof raw === "object") return { text: JSON.stringify(raw), secret: false, kind };
  return undefined;
}
const CARD: [RegExp, string][] = [[/^(cardholder|cardholder name|holder)$/, "holder"], [/^(ccnum|number|card number)$/, "number"], [/^(cvv|verification number|security code)$/, "securityCode"], [/^(expiry|expiry date|expires)$/, "expiry"], [/^pin$/, "pin"], [/^(bank|issuing bank)$/, "bank"]];
/** Reads an unpacked .1pux: its export.data, and the files folder for the attachments. */
export async function onePassword(zip: Zip): Promise<Parsed> {
  const data = zip.entries.find(entry => entry.name === "export.data");
  if (!data) throw new ServiceError("wrong_format");
  let root: Json | undefined; try { root = object(JSON.parse((await zip.read(data, DATA_CAP)).toString("utf8"))); } catch (error) { if (error instanceof ServiceError) throw error; throw invalid(); }
  if (!root || !Array.isArray(root.accounts)) throw new ServiceError("wrong_format");
  const files = new Map(zip.entries.filter(entry => entry.name.startsWith("files/")).map(entry => [entry.name, entry])), out = parsed();
  const vaults = array(root.accounts).flatMap(account => array(object(account)?.vaults)), many = vaults.length > 1;
  const find = (id: string, name: string) => files.get(`files/${id}___${name}`) ?? [...files.values()].find(entry => entry.name.startsWith(`files/${id}__`));
  for (const vault of vaults) {
    const vaultName = str(object(object(vault)?.attrs)?.name);
    for (const raw of array(object(vault)?.items)) {
      const item = object(raw), details = object(item?.details) ?? {}, overview = object(item?.overview) ?? {}; if (!item) throw invalid();
      const title = str(overview.title), state = str(item.state) || "active", code = str(item.categoryUuid);
      if (state !== "active" && state !== "archived") { out.unmapped.push({ name: title || code, reason: "state" }); continue; }
      const kind: Kind = code === "001" || code === "005" ? "login" : code === "002" ? "card" : code === "003" ? "note" : code === "006" ? "doc" : code === "114" ? "ssh" : code === "100" ? "key" : "custom";
      const entry = draft(kind, title); entry.favorite = Number(item.favIndex) > 0; entry.note = str(details.notesPlain);
      const attached: Attached[] = [];
      const attach = (file: unknown) => {
        const f = object(file), name = str(f?.fileName) || str(f?.attachmentName) || "file", id = str(f?.documentId) || str(f?.documentID);
        const found = id ? find(id, name) : undefined;
        if (found) attached.push({ name, type: typeOf(name), size: found.size, zip: found.name }); else missing(out, title || code, name);
      };
      const urls = [str(overview.url), ...array(overview.urls).map(link => str(object(link)?.url))];
      if (kind === "login") {
        sites(entry, urls);
        for (const field of array(details.loginFields).map(object)) {
          if (!field) continue; const value = str(field.value), designation = str(field.designation), name = str(field.name) || str(field.id);
          if (designation === "username" || designation === "password") set(entry, designation, value); else put(entry, name || "field", name || "Field", value, field.fieldType === "P");
        }
        if (typeof details.password === "string") set(entry, "password", details.password);
      } else if (kind === "doc" || kind === "custom" || kind === "key") {
        if (kind === "custom") put(entry, "category", "Category", CATEGORIES[code] ?? `Category ${code}`);
        urls.filter(Boolean).forEach((url, index) => put(entry, `website-${index + 1}`, index ? `Website ${index + 1}` : "Website", url));
      }
      if (object(details.documentAttributes)) attach(details.documentAttributes);
      for (const section of array(details.sections).map(object)) {
        if (!section) continue;
        for (const raw of array(section.fields)) {
          const field = object(raw); if (!field) continue;
          const title = str(field.title) || str(field.id), id = str(field.id).toLowerCase(), label = title.toLowerCase(), value = object(field.value);
          if (value && "file" in value) { attach(value.file); continue; }
          const read = text(field.value); if (!read) { out.unmapped.push({ name: `${entry.title}: ${title}`.slice(0, 200), reason: "kind" }); continue; }
          if (read.kind === "totp") { if (!entry.totp) entry.totp = read.text; else put(entry, `totp-${id}`, title, read.text, true); continue; }
          if (kind === "card") {
            const known = CARD.find(([pattern]) => pattern.test(id) || pattern.test(label));
            if (known) { const slot = entry.fields.find(f => f.id === known[1])!; if (!slot.value) { slot.value = known[1] === "expiry" ? read.text.replace(/^(\d{2})\/\d{2}(\d{2})$/, "$1/$2") : read.text; continue; } }
          }
          if (kind === "ssh" && (read.kind === "sshKey" || id === "private_key" || id === "privatekey" || label === "private key")) { set(entry, "privateKey", read.text); continue; }
          if (kind === "key" && read.text && (read.kind === "sshKey" || id === "reg_code" || id === "private_key" || /^(license key|private key)$/.test(label))) { const slot = entry.fields.find(f => f.id === (id === "reg_code" || label === "license key" ? "license" : "key"))!; if (!slot.value) { slot.value = read.text; for (const [more, name, value] of read.more ?? []) put(entry, more, name, value); continue; } }
          put(entry, id || "field", title || "Field", read.text, read.secret || /password|pin|secret/.test(id));
          for (const [more, name, value] of read.more ?? []) put(entry, `${id}-${more}`, `${title} ${name.toLowerCase()}`, value);
        }
      }
      if (many && vaultName) put(entry, "folder", "Folder", vaultName);
      put(entry, "tags", "Tags", array(overview.tags).map(str).filter(Boolean).join(", "));
      if (array(details.passwordHistory).length) out.unmapped.push({ name: title || code, reason: "history" });
      accept(out, entry, attached, title || code);
    }
  }
  return out;
}
