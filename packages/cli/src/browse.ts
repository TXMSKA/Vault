import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { familyOf, APPS_FIELD } from "vault-core";
import type { Entry } from "vault-core";
import { VaultClientError } from "../../client/src/index.ts";
import { runHelper } from "../../client/src/helper.ts";
import type { Client, EntryRow } from "../../client/src/types.ts";
import { secretField } from "../../service/src/vault.ts";
import { copy, spanish, windows } from "./copy.ts";
import { foregroundWindow } from "./window.ts";

// `vault` alone in a terminal opens a full-screen view of the vault: a list with search, an entry's fields, and each secret value shown or
// copied only after Windows Hello or the master password. Values come from the service, which withholds every secret from the console.

export type Style = "title" | "text" | "soft" | "dim" | "gold" | "warn" | "err" | "line" | "key";
export type Seg = [text: string, style: Style, selected?: boolean];
type Item = { id: string; label: string; value: string; secret: boolean };
type Action = "show" | "copy";
type Shown = { value: string; until: number; code?: boolean };
export type View = {
  rows: EntryRow[]; query: string; mode: "list" | "search" | "fields"; at: number; top: number; field: number; locked: boolean; loaded: boolean;
  shown: Map<string, Shown>; waiting?: { key: string; action: Action }; password?: { key: string; action: Action; typed: string } | { unlock: true; typed: string };
  unlocking?: boolean; notice?: { text: string; style: Style; until: number; key?: string };
};

export const CLIPBOARD_MS = 30000;
const SHOW_MS = 20000, NOTICE_MS = 4000, WIDE = 90;
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, " ");
const length = (text: string) => [...text].length;
const cut = (text: string, width: number) => { const chars = [...text]; return width <= 0 ? "" : chars.length > width ? `${chars.slice(0, width - 1).join("")}…` : text; };
const pad = (text: string, width: number) => { const fitted = cut(text, width); return fitted + " ".repeat(Math.max(0, width - length(fitted))); };
/** Splits text into lines no wider than `width`, keeping its own line breaks. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) { const chars = [...clean(line)]; if (!chars.length) lines.push(""); for (let i = 0; i < chars.length; i += width) lines.push(chars.slice(i, i + width).join("")); }
  return lines;
}

const KIND = {
  en: { login: "Login", apikey: "API key", key: "Key", card: "Card", note: "Note", env: "Environment", ssh: "SSH", signing: "Signing" },
  es: { login: "Inicio de sesión", apikey: "Clave de API", key: "Clave", card: "Tarjeta", note: "Nota", env: "Entorno", ssh: "SSH", signing: "Firma" },
} as const;
const FIELD = {
  en: { privateKey: "Private key", publicKey: "Public key", fingerprint: "Fingerprint", type: "Type", passphrase: "Passphrase", username: "Username", password: "Password", website: "Website", bank: "Bank", number: "Number", expiry: "Expires", securityCode: "Security code", holder: "Cardholder", pin: "PIN", key: "Key", license: "License", "@code": "Code", "@note": "Note" },
  es: { privateKey: "Clave privada", publicKey: "Clave pública", fingerprint: "Huella", type: "Tipo", passphrase: "Frase de contraseña", username: "Usuario", password: "Contraseña", website: "Sitio web", bank: "Banco", number: "Número", expiry: "Vencimiento", securityCode: "Código de seguridad", holder: "Titular", pin: "PIN", key: "Clave", license: "Licencia", "@code": "Código", "@note": "Nota" },
} as const;
const words = () => spanish() ? "es" : "en";
export function kindLabel(entry: Entry): string {
  const table = KIND[words()];
  return entry.kind === "login" ? table.login : entry.kind === "apikey" ? table.apikey : table[familyOf(entry.kind)];
}
/** The second column of the list: who a login belongs to, how many values an environment keeps, otherwise its kind. */
function detailOf(entry: Entry): string {
  if (entry.kind === "login") return entry.fields.find(field => field.id === "username")?.value || kindLabel(entry);
  if (entry.kind === "env") return `${kindLabel(entry)} · ${entry.fields.length}`;
  return kindLabel(entry);
}
/** The fields a person can move through and act on, in the order they were saved, with the 2FA code after them. */
export function itemsOf(row: EntryRow): Item[] {
  const { entry } = row, labels: Record<string, string> = FIELD[words()];
  const items = entry.fields.filter(field => field.id !== APPS_FIELD && !(entry.kind === "signing" && (field.id === "privateKey" || field.id === "history")))
    .map(field => ({ id: field.id, label: clean(entry.kind !== "env" && labels[field.id] || field.name.trim() || field.id), value: field.value, secret: secretField(entry, field) }));
  // A secure note's text is withheld from the console like any secret, and shown the same way.
  if (familyOf(entry.kind) === "note") items.push({ id: "@note", label: labels["@note"], value: "", secret: true });
  if (row.hasCode) items.push({ id: "@code", label: labels["@code"], value: "", secret: true });
  return items;
}
export function filtered(view: Pick<View, "rows" | "query">): EntryRow[] {
  const query = view.query.trim().toLowerCase();
  if (!query) return view.rows;
  return view.rows.filter(({ entry }) => [entry.title, detailOf(entry), kindLabel(entry)].some(text => text.toLowerCase().includes(query)));
}
export const keyOf = (row: EntryRow, item: Item) => `${row.entry.id}:${item.id}`;

// ---- Drawing: rows of styled segments, as wide as the terminal. ----
function box(segs: Seg[], width: number, selected = false): Seg[] {
  const out: Seg[] = []; let used = 0;
  for (const [text, style] of segs) { const room = width - used; if (room <= 0) break; const fitted = cut(text, room); out.push([fitted, style, selected]); used += length(fitted); }
  if (used < width) out.push([" ".repeat(width - used), "text", selected]);
  return out;
}
const rule = (width: number): Seg[] => [["─".repeat(width), "line"]];
function keys(list: [string, string][]): Seg[] { const segs: Seg[] = [[" ", "text"]]; for (const [key, label] of list) segs.push([` ${key} `, "key"], [` ${label}   `, "soft"]); return segs; }
const KEYS = {
  list: () => [["↑↓", copy("Move", "Mover")], ["Enter", copy("Open", "Abrir")], ["/", copy("Search", "Buscar")], [copy("L", "B"), copy("Lock", "Bloquear")], ["Esc", copy("Quit", "Salir")]] as [string, string][],
  search: () => [["↑↓", copy("Move", "Mover")], ["Enter", copy("Open", "Abrir")], ["Esc", copy("Clear", "Limpiar")]] as [string, string][],
  fields: () => [["↑↓", copy("Field", "Campo")], [copy("S", "M"), copy("Show", "Mostrar")], ["C", copy("Copy", "Copiar")], ["←", copy("List", "Lista")], ["Esc", copy("Quit", "Salir")]] as [string, string][],
  waiting: () => [["Esc", copy("Cancel", "Cancelar")]] as [string, string][],
  password: () => [["Enter", copy("Confirm", "Confirmar")], ["Esc", copy("Cancel", "Cancelar")]] as [string, string][],
  locked: () => [["Enter", copy("Unlock", "Desbloquear")], ["Esc", copy("Quit", "Salir")]] as [string, string][],
  empty: () => [[copy("L", "B"), copy("Lock", "Bloquear")], ["Esc", copy("Quit", "Salir")]] as [string, string][],
};
const seconds = (ms: number) => `${Math.max(1, Math.ceil(ms / 1000))} s`;
function valueSegs(view: View, row: EntryRow, item: Item, now: number): Seg[] {
  const key = keyOf(row, item), shown = view.shown.get(key);
  if (view.waiting?.key === key) return [[copy("Waiting for Windows Hello…", "Esperando Windows Hello…"), "warn"]];
  if (view.password && "key" in view.password && view.password.key === key) return [[copy("Waiting for the master password…", "Esperando la contraseña maestra…"), "warn"]];
  const copied = view.notice?.key === key && view.notice.until > now ? [["   " + view.notice.text, view.notice.style] as Seg] : [];
  if (shown && shown.until > now) {
    // A note keeps its own lines, under its label.
    const text = item.id === "@note" ? "" : shown.code ? clean(shown.value).replace(/^(\d{3})(\d{3,})$/, "$1 $2") : clean(shown.value).replace(/\s*\n\s*/g, " ");
    return [[text, "gold"], [shown.code ? `   ${seconds(shown.until - now)}` : `   ${copy("hides in", "se oculta en")} ${seconds(shown.until - now)}`, "dim"], ...copied];
  }
  if (item.secret) return [["••••••••••••", "text"], ...copied];
  return [[clean(item.value).replace(/\s*\n\s*/g, " ") || "—", item.value ? "text" : "dim"], ...copied];
}
function detailLines(view: View, row: EntryRow | undefined, width: number, now: number, focused: boolean): Seg[][] {
  if (!row) return [];
  // The labels share one column as wide as the longest of them, within a third of the pane, so every value starts at the same place.
  const { entry } = row, lines: Seg[][] = [], items = itemsOf(row), label = Math.max(10, Math.min(22, Math.floor(width / 3), Math.max(0, ...items.map(item => length(item.label))) + 2));
  for (const part of wrap(entry.title || copy("Untitled", "Sin título"), Math.max(8, width - 4))) lines.push([[`   ${part}`, "title"]]);
  lines.push([[`   ${kindLabel(entry)}`, "dim"]], []);
  items.forEach((item, index) => {
    const selected = focused && index === view.field, room = width - 3 - label;
    const segs = valueSegs(view, row, item, now);
    // A long visible value wraps under itself; the countdown and notes stay on the first line.
    const value = segs[0], rest = segs.slice(1), first = [...value[0]];
    const head = first.slice(0, room).join(""), tail = first.slice(room).join("");
    lines.push(box([[selected ? " › " : "   ", "gold"], [pad(item.label, label), selected ? "title" : "soft"], [head, value[1]], ...length(value[0]) <= room ? rest : []], width, selected));
    for (let i = 0; i < tail.length && lines.length < 200; i += room) lines.push(box([[" ".repeat(3 + label), "text"], [[...tail].slice(i, i + room).join(""), value[1]]], width, selected));
    const note = item.id === "@note" ? view.shown.get(keyOf(row, item)) : undefined;
    if (note && note.until > now) for (const part of wrap(note.value, Math.max(8, width - 6))) lines.push([[`   ${part}`, "text"]]);
  });
  if (entry.note.trim()) { if (items.length) lines.push([]); lines.push([[`   ${copy("Note", "Nota")}`, "soft"]]); for (const part of wrap(entry.note, Math.max(8, width - 6))) lines.push([[`   ${part}`, "text"]]); }
  if (entry.files.length) { if (items.length || entry.note.trim()) lines.push([]); lines.push([[`   ${copy("Files", "Archivos")}`, "soft"]]); for (const file of entry.files) lines.push([[`   ${clean(file.name)}`, "text"]]); }
  return lines;
}
function listRow(row: EntryRow, selected: boolean, width: number, away: boolean): Seg[] {
  const name = Math.max(10, Math.min(28, Math.floor((width - 4) * 0.55)));
  return box([[selected ? " › " : "   ", away ? "dim" : "gold"], [pad(clean(row.entry.title) || copy("Untitled", "Sin título"), name), selected && !away ? "title" : "text"], [" ", "text"], [clean(detailOf(row.entry)), "dim"]], width, selected);
}
function header(view: View, width: number): Seg[] {
  const right = view.locked ? copy("Locked", "Bloqueado") : !view.loaded ? copy("Loading…", "Cargando…") : `${copy("Unlocked", "Desbloqueado")} · ${view.rows.length} ${view.rows.length === 1 ? copy("entry", "entrada") : copy("entries", "entradas")}`;
  return box([[" Vault", "gold"], [" ".repeat(Math.max(1, width - 6 - length(right) - 1)), "text"], [right, "soft"]], width);
}
function footer(view: View, width: number, now: number): Seg[][] {
  let status: Seg[] = [];
  if (view.password) status = [[` ${copy("Master password: ", "Contraseña maestra: ")}`, "soft"], ["•".repeat(Math.min(length(view.password.typed), width - 24)), "text"], ["▏", "gold"]];
  else if (view.waiting) status = [[` ${copy("Confirm in the Windows Hello window.", "Confirmar en la ventana de Windows Hello.")}`, "warn"]];
  else if (view.unlocking) status = [[` ${copy("Unlock Vault in its window.", "Desbloquear Vault en su ventana.")}`, "warn"]];
  else if (view.notice && !view.notice.key && view.notice.until > now) status = [[` ${view.notice.text}`, view.notice.style]];
  const set = view.password ? KEYS.password() : view.waiting || view.unlocking ? KEYS.waiting() : view.locked ? KEYS.locked() : view.loaded && !view.rows.length ? KEYS.empty() : KEYS[view.mode]();
  return [rule(width), box(status, width), box(keys(set), width)];
}
function centred(view: View, width: number, height: number, now: number, lines: Seg[]): Seg[][] {
  const out: Seg[][] = [header(view, width), rule(width)], room = height - 5, start = Math.max(0, Math.floor((room - lines.length) / 2));
  for (let i = 0; i < room; i++) { const line = lines[i - start]; out.push(line ? box([[" ".repeat(Math.max(0, Math.floor((width - length(line[0])) / 2))), "text"], line], width) : box([], width)); }
  return [...out, ...footer(view, width, now)];
}
/** The whole screen for a terminal of `width` by `height` cells. */
export function render(view: View, width: number, height: number, now = Date.now()): Seg[][] {
  if (width < 40 || height < 12) return Array.from({ length: height }, (_, i) => box(i === 0 ? [[copy(" The window is too small for Vault.", " La ventana es muy chica para Vault."), "soft"]] : [], width));
  if (view.locked && !view.unlocking && !view.password) return centred(view, width, height, now, [[copy("Vault is locked", "Vault está bloqueado"), "title"]]);
  if (view.locked) return centred(view, width, height, now, [[copy("Vault is locked", "Vault está bloqueado"), "title"]]);
  if (view.loaded && !view.rows.length) return centred(view, width, height, now, [[copy("No entries", "No hay entradas"), "title"], ["", "text"], [windows ? copy("Entries are added in the app.", "Las entradas se agregan desde la app.") : copy("Entries are added with vault add.", "Las entradas se agregan con vault add."), "soft"]]);
  const list = filtered(view), count = height - 8, current = list[view.at], wide = width >= WIDE, focused = view.mode === "fields";
  const out: Seg[][] = [header(view, width), rule(width)];
  const search: Seg[] = view.mode === "search" || view.query ? [[" / ", "gold"], [clean(view.query), "title"], ...view.mode === "search" ? [["▏", "gold"] as Seg] : []] : [[" / ", "dim"], [copy("Search", "Buscar"), "dim"]];
  const range = list.length ? `${view.top + 1}–${Math.min(list.length, view.top + count)} ${copy("of", "de")} ${list.length}` : `0 ${copy("of", "de")} ${view.rows.length}`;
  const countText = view.query ? `${list.length} ${copy("of", "de")} ${view.rows.length}` : range;
  const listLines = (w: number): Seg[][] => {
    const lines: Seg[][] = [box(search, w), rule(w)];
    for (let i = 0; i < count; i++) { const row = list[view.top + i]; lines.push(row ? listRow(row, view.top + i === view.at, w, focused) : box(!list.length && i === 1 ? [[`   ${copy("No results", "Sin resultados")}`, "soft"]] : [], w)); }
    lines.push(box([[`   ${countText}`, "dim"]], w)); return lines;
  };
  if (wide) {
    const left = Math.min(46, Math.floor(width * 0.42)), right = width - left - 1, lines = listLines(left), detail = detailLines(view, current, right, now, focused);
    for (let i = 0; i < lines.length; i++) out.push([...lines[i], ["│", "line"], ...box(detail[i] ?? [], right, (detail[i] ?? []).some(seg => seg[2]))]);
  } else if (focused) {
    const detail = detailLines(view, current, width, now, true);
    for (let i = 0; i < height - 5; i++) out.push(box(detail[i] ?? [], width, (detail[i] ?? []).some(seg => seg[2])));
  } else out.push(...listLines(width));
  return [...out, ...footer(view, width, now)];
}
const COLORS: Record<Style, string> = { title: "241;243;245", text: "221;225;230", soft: "168;176;186", dim: "111;122;137", gold: "214;180;110", warn: "224;176;74", err: "240;150;139", line: "54;64;76", key: "15;18;22" };
/** The screen as terminal output: home, then every row in its colours. The last cell is left empty so no terminal scrolls. */
export function ansi(lines: Seg[][], width: number): string {
  let out = "\x1b[H";
  lines.forEach((segs, row) => {
    let used = 0;
    for (const [text, style, selected] of segs) {
      let fitted = text; if (row === lines.length - 1 && used + length(text) >= width) fitted = cut(text, Math.max(0, width - 1 - used));
      if (!fitted) continue;
      const back = style === "key" ? "48;2;168;176;186" : selected ? "48;2;35;42;51" : "49", bold = style === "title" || style === "key" ? "1" : "22";
      out += `\x1b[${bold};38;2;${COLORS[style]};${back}m${fitted}`; used += length(fitted);
    }
    out += "\x1b[0m\x1b[K"; if (row < lines.length - 1) out += "\r\n";
  });
  return out;
}

// ---- Behaviour. ----
export type Key = "up" | "down" | "left" | "right" | "pageup" | "pagedown" | "home" | "end" | "enter" | "escape" | "backspace" | "tab" | "quit" | { char: string };
export function decode(chunk: string): Key[] {
  const keys: Key[] = [], named: [string, Key][] = [["\x1b[A", "up"], ["\x1bOA", "up"], ["\x1b[B", "down"], ["\x1bOB", "down"], ["\x1b[C", "right"], ["\x1bOC", "right"], ["\x1b[D", "left"], ["\x1bOD", "left"], ["\x1b[5~", "pageup"], ["\x1b[6~", "pagedown"], ["\x1b[H", "home"], ["\x1b[1~", "home"], ["\x1b[F", "end"], ["\x1b[4~", "end"]];
  for (let i = 0; i < chunk.length;) {
    const hit = named.find(([sequence]) => chunk.startsWith(sequence, i));
    if (hit) { keys.push(hit[1]); i += hit[0].length; continue; }
    if (chunk[i] === "\x1b" && chunk[i + 1] === "[") { let j = i + 2; while (j < chunk.length && !/[A-Za-z~]/.test(chunk[j])) j++; i = j + 1; continue; }
    const char = String.fromCodePoint(chunk.codePointAt(i)!); i += char.length;
    if (char === "\x1b") keys.push("escape"); else if (char === "\r" || char === "\n") keys.push("enter"); else if (char === "\x7f" || char === "\b") keys.push("backspace");
    else if (char === "\t") keys.push("tab"); else if (char === "\x03" || char === "\x04") keys.push("quit"); else if (char >= " ") keys.push({ char });
  }
  return keys;
}
export type BrowseDeps = {
  api: Client; viaApp: boolean; now?: () => number;
  /** The window Windows Hello asks over; it throws when there is none, and the master password is asked here instead. */
  hwnd?: () => Promise<string>;
  clipboard?: { copy(value: string): Promise<void>; close(): Promise<void> };
  /** Draws a frame; a test keeps it instead. */
  paint(view: View): void;
  /** Called once the person quits. */
  done(): void;
};
const MESSAGES: Record<string, [string, string]> = {
  not_verified: ["Vault could not confirm it is you.", "Vault no pudo confirmar la identidad."],
  rate_limited: ["Too many requests. Try again in a minute.", "Demasiados pedidos. Se puede volver a intentar en un minuto."],
  limited: ["Too many requests. Try again in a minute.", "Demasiados pedidos. Se puede volver a intentar en un minuto."],
  not_found: ["That value is no longer there.", "Ese valor ya no está."],
  clipboard: windows ? ["The clipboard is not available.", "El portapapeles no está disponible."] : ["No clipboard here. Press S to show the value.", "No hay portapapeles. Con M se muestra el valor."],
};
const message = (code: string) => { const [en, es] = MESSAGES[code] ?? ["The value could not be read.", "No se pudo leer el valor."]; return copy(en, es); };
export function createBrowser(deps: BrowseDeps) {
  const now = deps.now ?? Date.now, hwnd = deps.hwnd ?? foregroundWindow;
  const view: View = { rows: [], query: "", mode: "list", at: 0, top: 0, field: 0, locked: false, loaded: false, shown: new Map() };
  let size = { width: 100, height: 28 }, ticket = 0, closed = false;
  const paint = () => { if (!closed) deps.paint(view); };
  const list = () => filtered(view), current = () => list()[view.at];
  const visibleRows = () => Math.max(1, size.height - 8);
  function settle() {
    const total = list().length; view.at = Math.max(0, Math.min(view.at, total - 1));
    if (view.at < view.top) view.top = view.at; if (view.at >= view.top + visibleRows()) view.top = view.at - visibleRows() + 1;
    view.top = Math.max(0, Math.min(view.top, Math.max(0, total - visibleRows())));
    const items = current() ? itemsOf(current()!).length : 0; view.field = Math.max(0, Math.min(view.field, items - 1));
  }
  async function load() {
    try {
      const status = await deps.api.status(); view.locked = !status.unlocked;
      if (!view.locked) { const keep = current()?.entry.id; view.rows = (await deps.api.entries.list()).sort((a, b) => a.entry.title.localeCompare(b.entry.title)); view.loaded = true; if (keep) { const at = list().findIndex(row => row.entry.id === keep); if (at >= 0) view.at = at; } }
      else { view.shown.clear(); view.rows = []; view.mode = "list"; view.query = ""; }
    } catch (error) { if (error instanceof VaultClientError && error.code === "locked") { view.locked = true; view.rows = []; view.shown.clear(); } else throw error; }
    settle(); paint();
  }
  function hideExpired() { const at = now(); for (const [key, shown] of view.shown) if (shown.until <= at) view.shown.delete(key); }
  async function reveal(action: Action, proof?: string) {
    const row = current(), item = row ? itemsOf(row)[view.field] : undefined;
    if (!row || !item) return;
    const key = keyOf(row, item), mine = ++ticket;
    if (!item.secret) { await finish(action, row, item, item.value); return; }
    let answer: { value: string };
    try {
      if (proof === undefined) {
        let window: string;
        try { window = await hwnd(); } catch { view.password = { key, action, typed: "" }; paint(); return; }
        view.waiting = { key, action }; paint();
        try { answer = await deps.api.entries.reveal(row.entry.id, item.id, { hwnd: window }); }
        catch (error) { if (mine !== ticket) return; if (error instanceof VaultClientError && ["unavailable", "hello_unavailable"].includes(error.code)) { view.waiting = undefined; view.password = { key, action, typed: "" }; paint(); return; } throw error; }
      } else { view.waiting = { key, action }; paint(); answer = await deps.api.entries.reveal(row.entry.id, item.id, { masterPassword: proof }); }
    } catch (error) {
      if (mine !== ticket) return; view.waiting = undefined;
      const code = error instanceof VaultClientError ? error.code : "failure";
      // A wrong proof also answers `locked`; only a vault that really locked shows the locked screen.
      if (code === "locked") { const open = await deps.api.status().then(status => status.unlocked, () => false); if (!open) { await load(); return; } view.notice = { text: message("not_verified"), style: "err", until: now() + NOTICE_MS }; paint(); return; }
      if (code !== "cancelled") view.notice = { text: message(code), style: "err", until: now() + NOTICE_MS };
      paint(); return;
    }
    if (mine !== ticket) return; view.waiting = undefined; await finish(action, row, item, answer.value);
  }
  async function finish(action: Action, row: EntryRow, item: Item, value: string) {
    const key = keyOf(row, item);
    if (action === "show") { const at = now(), code = item.id === "@code"; view.shown.set(key, { value, code, until: code ? Math.min(at + SHOW_MS, at + 30000 - at % 30000) : at + SHOW_MS }); }
    else {
      try { if (!deps.clipboard) throw new Error("clipboard"); await deps.clipboard.copy(value); view.notice = { text: copy("Copied", "Copiado"), style: "gold", until: now() + NOTICE_MS, key }; }
      catch { view.notice = { text: message("clipboard"), style: "err", until: now() + NOTICE_MS }; }
    }
    paint();
  }
  async function unlock(password?: string) {
    if (!deps.viaApp && password === undefined) { view.password = { unlock: true, typed: "" }; paint(); return; }
    try {
      if (password !== undefined) await deps.api.unlock(password);
      else {
        view.unlocking = true; paint(); const { id } = await deps.api.prompts.unlock("vault");
        for (;;) { const { state } = await deps.api.prompts.wait(id); if (state === "done") break; if (state !== "pending") throw new VaultClientError(state === "cancelled" ? "cancelled" : "unlock_expired"); }
      }
    } catch (error) { const code = error instanceof VaultClientError ? error.code : "failure"; if (code !== "cancelled") view.notice = { text: code === "unlock_expired" ? copy("Nobody unlocked Vault in time.", "Nadie desbloqueó Vault a tiempo.") : message(code), style: "err", until: now() + NOTICE_MS }; }
    finally { view.unlocking = false; }
    await load();
  }
  async function quit() { if (closed) return; closed = true; ticket++; view.shown.clear(); try { await deps.clipboard?.close(); } finally { deps.done(); } }
  async function press(key: Key) {
    if (closed) return;
    if (key === "quit") { await quit(); return; }
    const char = typeof key === "object" ? key.char : undefined, letter = char?.toLowerCase();
    if (view.password) {
      const typing = view.password;
      if (key === "escape") { view.password = undefined; ticket++; }
      else if (key === "backspace") typing.typed = [...typing.typed].slice(0, -1).join("");
      else if (char && length(typing.typed) < 128) typing.typed += char;
      else if (key === "enter" && typing.typed) { const typed = typing.typed; typing.typed = ""; view.password = undefined; if ("unlock" in typing) await unlock(typed); else await reveal(typing.action, typed); return; }
      paint(); return;
    }
    if (view.waiting || view.unlocking) { if (key === "escape") { ticket++; view.waiting = undefined; } paint(); return; }
    if (view.locked) { if (key === "enter") await unlock(); else if (key === "escape") await quit(); return; }
    if (view.loaded && !view.rows.length) { if (letter === "b" || letter === "l") await lock(); else if (key === "escape") await quit(); return; }
    const total = list().length, page = visibleRows();
    if (view.mode === "fields") {
      const items = current() ? itemsOf(current()!).length : 0;
      if (key === "up") view.field = Math.max(0, view.field - 1); else if (key === "down" || key === "tab") view.field = Math.min(items - 1, view.field + 1);
      else if (key === "left" || key === "backspace") { view.mode = "list"; }
      else if (key === "escape") { await quit(); return; }
      else if (letter === "m" || letter === "s") { await reveal("show"); return; }
      else if (letter === "c") { await reveal("copy"); return; }
      paint(); return;
    }
    if (key === "up") view.at--; else if (key === "down") view.at++; else if (key === "pageup") view.at -= page; else if (key === "pagedown") view.at += page;
    else if (key === "home") view.at = 0; else if (key === "end") view.at = total - 1;
    else if ((key === "enter" || key === "right") && current() && itemsOf(current()!).length) { view.mode = "fields"; view.field = 0; }
    else if (view.mode === "search") {
      if (key === "escape") { view.query = ""; view.mode = "list"; } else if (key === "backspace") view.query = [...view.query].slice(0, -1).join(""); else if (char && length(view.query) < 100) view.query += char;
      view.at = 0; view.top = 0;
    } else if (char === "/") { view.mode = "search"; }
    else if (letter === "b" || letter === "l") { await lock(); return; }
    else if (key === "escape") { if (view.query) { view.query = ""; view.at = 0; view.top = 0; } else { await quit(); return; } }
    settle(); paint();
  }
  async function lock() { try { await deps.api.lock(); } catch { /* the next status read shows whatever state Vault is in */ } view.shown.clear(); await load(); }
  return {
    view, load, press, quit,
    resize(width: number, height: number) { size = { width, height }; settle(); paint(); },
    /** Once a second: values whose time is up are hidden, and a vault that locked meanwhile shows as locked. */
    async tick(checkStatus: boolean) { hideExpired(); if (view.notice && view.notice.until <= now()) view.notice = undefined; if (checkStatus && !view.waiting && !view.unlocking) { try { const locked = !(await deps.api.status()).unlocked; if (locked !== view.locked) await load(); } catch { /* the service may be restarting; the next tick tries again */ } } paint(); },
  };
}

/** A value copied from the console leaves the clipboard after 30 seconds, or at once when the console closes, unless something else was copied since. */
export function windowsClipboard(ms = CLIPBOARD_MS) {
  let marker: string | undefined, timer: NodeJS.Timeout | undefined;
  const clear = async () => { const owned = marker; marker = undefined; if (timer) clearTimeout(timer); timer = undefined; if (owned) await runHelper("clipboard-clear", { marker: owned }).catch(() => undefined); };
  return {
    async copy(value: string) {
      if (process.platform !== "win32") throw new VaultClientError("unavailable");
      await clear(); const next = randomBytes(16).toString("hex");
      await runHelper("clipboard-set", { data: value, marker: next }); marker = next; timer = setTimeout(() => { void clear(); }, ms);
    },
    close: clear,
  };
}

// Runs one clipboard program. The value goes in on standard input, never on a command line. wl-copy and xclip leave a process behind that holds the
// clipboard, so a write ends when the program exits and only a read waits for its output.
function clip(command: string[], env: NodeJS.ProcessEnv, input?: string): Promise<string> {
  return new Promise((done, fail) => {
    const read = input === undefined, child = spawn(command[0], command.slice(1), { env, shell: false, windowsHide: true, stdio: [read ? "ignore" : "pipe", read ? "pipe" : "ignore", "ignore"], timeout: 5000 });
    const parts: Buffer[] = []; child.stdout?.on("data", (part: Buffer) => parts.push(part));
    child.once("error", fail);
    child.once(read ? "close" : "exit", (code: number | null) => { if (code === 0) done(Buffer.concat(parts).toString("utf8")); else fail(new Error("clipboard")); });
    child.stdin?.on("error", () => {}); child.stdin?.end(input);
  });
}
/** The clipboard of a Linux desktop, through wl-copy (Wayland) or xclip (X11) when one is there. It clears what it copied as the Windows one does. */
export function linuxClipboard(ms = CLIPBOARD_MS, env: NodeJS.ProcessEnv = process.env) {
  const tools = [
    ...env.WAYLAND_DISPLAY ? [{ copy: ["wl-copy"], paste: ["wl-paste", "--no-newline"], clear: ["wl-copy", "--clear"] }] : [],
    ...env.DISPLAY ? [{ copy: ["xclip", "-selection", "clipboard"], paste: ["xclip", "-selection", "clipboard", "-o"], clear: ["xclip", "-selection", "clipboard"] }] : [],
  ];
  const sum = (value: string) => createHash("sha256").update(value).digest("hex");
  let owned: { tool: (typeof tools)[number]; sum: string } | undefined, timer: NodeJS.Timeout | undefined;
  // Only what is still there is removed: something copied since stays.
  const clear = async () => {
    const mine = owned; owned = undefined; if (timer) clearTimeout(timer); timer = undefined;
    if (mine && await clip(mine.tool.paste, env).then(value => sum(value) === mine.sum, () => false)) await clip(mine.tool.clear, env, "").catch(() => undefined);
  };
  return {
    async copy(value: string) {
      await clear();
      for (const tool of tools) {
        try { await clip(tool.copy, env, value); } catch { continue; }
        owned = { tool, sum: sum(value) }; timer = setTimeout(() => { void clear(); }, ms); return;
      }
      throw new VaultClientError("unavailable");
    },
    close: clear,
  };
}

/** Opens the full-screen view in this terminal and resolves when the person quits. */
export async function browse(api: Client, viaApp: boolean): Promise<void> {
  const input = process.stdin, output = process.stdout, clipboard = windows ? windowsClipboard() : linuxClipboard();
  let finished!: () => void; const ended = new Promise<void>(resolve => { finished = resolve; });
  const draw = (view: View) => output.write(ansi(render(view, output.columns || 100, output.rows || 28), output.columns || 100));
  const browser = createBrowser({ api, viaApp, clipboard, paint: draw, done: () => finished() });
  const restore = () => { output.write("\x1b[0m\x1b[?25h\x1b[?1049l"); if (input.isTTY) input.setRawMode(false); input.pause(); };
  output.write("\x1b[?1049h\x1b[?25l\x1b[2J"); input.setRawMode(true); input.setEncoding("utf8"); input.resume();
  const onData = (chunk: string) => { void (async () => { for (const key of decode(chunk)) await browser.press(key); })().catch(() => { void browser.quit(); }); };
  const onResize = () => { output.write("\x1b[2J"); browser.resize(output.columns || 100, output.rows || 28); };
  input.on("data", onData); output.on("resize", onResize);
  // On Linux a terminal that closes ends the program with a signal, which must not leave a copied value in the clipboard. Nothing can be drawn by then.
  const onEnd = () => { output.on("error", () => {}); void browser.quit(); }, signals = windows ? [] : ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  for (const signal of signals) process.on(signal, onEnd);
  let ticks = 0; const timer = setInterval(() => { void browser.tick(++ticks % 5 === 0); }, 1000);
  try { browser.resize(output.columns || 100, output.rows || 28); await browser.load(); await ended; }
  finally { clearInterval(timer); input.off("data", onData); output.off("resize", onResize); await clipboard.close(); restore(); for (const signal of signals) process.off(signal, onEnd); }
}
