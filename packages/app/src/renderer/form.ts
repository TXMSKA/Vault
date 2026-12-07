import type { EntryInput, EntryView, FieldInput, FieldView, FileView, Kind } from "../shared/api.js";
import { div, h } from "./dom.ts";
import type { Child } from "./dom.ts";
import { clampLength, DEFAULT_GENERATOR, generate, LENGTH_MAX, LENGTH_MIN } from "./generator.ts";
import type { GeneratorOptions } from "./generator.ts";
import { icon } from "./icons.ts";
import { iconPanel, readPicture, tile } from "./tile.ts";
import { KIND_GLYPH, KNOWN_FIELDS } from "./kinds.ts";
import { closePopovers, openPopover, opened } from "./menu.ts";
import { shortValues } from "./overlays.ts";
import { busy, button, checkbox, field, iconButton, notice, reason } from "./parts.ts";
import { shortNames } from "./text.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";
import type { Dictionary } from "./i18n.ts";
export type FormHooks = {
  cancel(): void;
  /** The entry was saved. */
  saved(id: string): void;
  /** The person asked to delete the entry that is being edited. */
  remove(entry: EntryView): void;
  /** The entry changed somewhere else: show it again as it is now. */
  reload(): void;
};
export type FormPane = { root: HTMLElement; dirty(): boolean; dispose(): void };
type Control = { root: HTMLElement; input: HTMLInputElement | HTMLTextAreaElement; box: HTMLElement; error(message?: string): void };
/** What a control stands for in the entry: its title, one of its fields, its note or its one-time code key. */
type Slot = { target: "title" | "field" | "note" | "totp"; id: string; name: string; secret: boolean; had: boolean; touched: boolean; control: Control };
type VRow = { existing: FieldView | undefined; id: string; name: HTMLInputElement; value: HTMLInputElement; secret: boolean; touched: boolean; root: HTMLElement; gone: boolean };
const DOTS = "••••••••";
let generator: GeneratorOptions = { ...DEFAULT_GENERATOR };
/** A multi-line control in the look of the board's fields; `tall` is its height in pixels. */
function area(options: { label: string; name: string; mono?: boolean; placeholder?: string; tall: number; hint?: string; trail?: HTMLElement[] }): Control {
  const input = h("textarea", { name: options.name, placeholder: options.placeholder, autocomplete: "off", spellcheck: "false", "aria-label": options.label });
  const box = div(`input area${options.mono ? " mono" : ""}`, input, ...options.trail ?? []);
  box.style.height = `${options.tall}px`;
  const below = div("below"), root = div("fg", h("label", { class: "label" }, options.label), box, below);
  const hint = () => { below.replaceChildren(...options.hint ? [h("span", { class: "hint" }, options.hint)] : []); box.classList.remove("error"); input.removeAttribute("aria-invalid"); };
  hint(); input.addEventListener("input", () => { if (box.classList.contains("error")) hint(); });
  return { root, input, box, error(message) { if (!message) { hint(); return; } below.replaceChildren(notice("circleAlert", message, "error")); box.classList.add("error"); input.setAttribute("aria-invalid", "true"); } };
}
/**
 * The generator under a password field: a length and three switches, a new password each time something changes, and one button that puts it in the field.
 * The password only exists here until it is used.
 */
function generatorPanel(t: Dictionary, use: (password: string) => void): HTMLElement {
  let current = generate(generator);
  const preview = h("div", { class: "preview mono selectable" }, current), length = h("span", { class: "strong" }, String(generator.length));
  const again = () => { current = generate(generator); preview.textContent = current; };
  const slider = h("input", { type: "range", class: "slider", min: LENGTH_MIN, max: LENGTH_MAX, step: 1, value: generator.length, "aria-label": t.lengthLabel });
  const fill = () => slider.style.setProperty("--fill", `${(generator.length - LENGTH_MIN) / (LENGTH_MAX - LENGTH_MIN) * 100}%`);
  fill();
  slider.addEventListener("input", () => { generator.length = clampLength(Number(slider.value)); length.textContent = String(generator.length); fill(); again(); });
  const option = (text: string, key: "symbols" | "numbers" | "uppercase") => checkbox(text, generator[key], on => { generator[key] = on; again(); }).root;
  return div("generator",
    div("row", h("strong", { class: "strong" }, t.generate), div("fill"), iconButton("refreshCw", t.makeAnother, again)),
    preview,
    div("fg", div("row", h("span", { class: "label" }, t.lengthLabel), div("fill"), length), slider),
    div("row gap16", option(t.symbolsLabel, "symbols"), option(t.numbersLabel, "numbers"), option(t.uppercaseLabel, "uppercase")),
    div("row", div("fill"), button(t.useGenerated, { primary: true, onclick: () => use(current) })));
}
/**
 * The form of an entry, new or being edited, as the board draws each kind. What the person did not change stays as it is: a secret value the form never held is
 * not sent back, and the main process puts it back from the entry it fetches. `collect` gives the entry to save, or says what is wrong.
 */
export function formPane({ t }: Context, options: { kind: Kind; entry?: EntryView; hooks: FormHooks }): FormPane {
  const { kind, entry, hooks } = options, known = new Map((entry?.fields ?? []).map(item => [item.id, item]));
  let dirty = false, disposed = false, confirming = false;
  const slots: Slot[] = [], rows: VRow[] = [], status = div("slot"), body = div("fields");
  let files: FileView[] = [...entry?.files ?? []], attaching = false;
  const fileList = div("filelist");
  // The apps that may read an API key are chosen, not typed; none is allowed until the person allows it.
  // Kept in stored order; an app this form does not offer stays shared as it was.
  const sharedWith = new Set((known.get("apps")?.value ?? "").split(",").map(app => app.trim()).filter(Boolean));
  const mark = () => { dirty = true; };
  // The entry's icon is chosen beside its name and shown at once; only a save keeps it.
  let worn = entry?.icon ?? ""; const before = worn;
  const own = (size: 40 | 48, title: string) => worn || (size === 48 ? entry : title.trim()) ? tile({ title, icon: worn }, size) : div(`tile s${size} kind`, icon(KIND_GLYPH[kind], size === 48 ? 22 : 18));
  let headTile = own(48, entry?.title ?? "");
  /** Puts the icon button at the left of the name. A picture is read and drawn here, in the window; the file itself goes nowhere. */
  function withIcon(control: Control): void {
    const anchor = h("button", { class: "pickicon", type: "button", "aria-label": t.iconLabel, title: t.iconLabel, "aria-haspopup": "dialog", "aria-expanded": "false" });
    const paint = () => { anchor.replaceChildren(own(40, control.input.value)); };
    const change = (value: string) => { worn = value; mark(); paint(); const next = own(48, entry?.title ?? control.input.value); headTile.replaceWith(next); headTile = next; };
    const chooser = h("input", { type: "file", name: "icon-file", hidden: true, accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/x-icon", onchange: async () => {
      const file = chooser.files?.[0]; chooser.value = ""; if (!file) return;
      const value = await readPicture(file); if (disposed) return;
      if (value) { status.replaceChildren(); change(value); } else status.replaceChildren(notice("circleAlert", t.iconUnreadable, "error"));
    } });
    anchor.addEventListener("click", () => {
      if (opened(anchor)) { closePopovers(); return; }
      const popover = openPopover(anchor, iconPanel(t, worn, { change, browse: () => { popover.close(); anchor.focus(); chooser.click(); } }), { width: 264, label: t.iconLabel });
      popover.root.querySelector<HTMLElement>('.glyphs [tabindex="0"]')?.focus();
    });
    control.input.addEventListener("input", paint); paint();
    const row = div("named"); control.box.replaceWith(row); row.append(anchor, control.box, chooser);
  }
  const eyes = new Map<Control, HTMLButtonElement>();
  /** Shows or hides what a secret control holds, and keeps its eye button saying which. */
  function setShown(control: Control, on: boolean) {
    control.box.classList.toggle("shown", on);
    if (control.input instanceof HTMLInputElement) control.input.type = on ? "text" : "password"; else control.box.classList.toggle("masked", !on);
    const eye = eyes.get(control); if (!eye) return;
    eye.replaceChildren(icon(on ? "eyeOff" : "eye", 16)); eye.setAttribute("aria-label", on ? t.hide : t.reveal); eye.title = on ? t.hide : t.reveal; eye.setAttribute("aria-pressed", String(on));
  }
  /** The eye of a secret control. On an existing value that was never loaded it asks for that one value first, since showing it is the person's choice. */
  function eyeFor(slot: () => Slot, revealable: string | undefined): HTMLButtonElement {
    const eye = iconButton("eye", t.reveal, async () => {
      const current = slot(), control = current.control, hidden = !control.box.classList.contains("shown");
      if (hidden && revealable && current.had && !current.touched && control.input.value === "") {
        const result = await bridge.entryReveal({ id: entry!.id, part: revealable });
        if (!result.ok) { control.error(reason(t, result.code)); return; }
        control.input.value = result.value;
      }
      setShown(control, hidden);
    });
    eye.setAttribute("aria-pressed", "false"); return eye;
  }
  /** One control of the entry's own: a name, a field, the note or the one-time code key. */
  function slotFor(spec: { target: Slot["target"]; id?: string; label: string; placeholder?: string; secret?: boolean; mono?: boolean; tall?: number; hint?: string; part?: string; generator?: boolean; reveals?: boolean }): HTMLElement {
    const old = spec.target === "field" ? known.get(spec.id!) : undefined;
    const secret = spec.target === "note" || spec.target === "totp" ? true : old ? old.secret : spec.secret ?? false;
    const had = spec.target === "title" ? false : spec.target === "note" ? !!entry?.note.filled : spec.target === "totp" ? !!entry?.totp : !!old?.filled && secret;
    const slotRef: { current?: Slot } = {};
    const trail: HTMLElement[] = [];
    // A new multi-line secret (a note, a key) is plain text to type, as the board draws it; it has an eye only once it holds something to hide.
    const wantsEye = secret && spec.reveals !== false && (!spec.tall || had);
    const eye = wantsEye ? eyeFor(() => slotRef.current!, spec.part) : undefined;
    if (eye) trail.push(eye);
    if (spec.generator) {
      const wand = iconButton("wandSparkles", t.generate, () => {
        if (opened(wand)) { closePopovers(); return; }
        const popover = openPopover(wand, generatorPanel(t, password => { control.input.value = password; setShown(control, true); mark(); current.touched = true; popover.close(); wand.focus(); }), { width: 340, align: "right", label: t.generate });
      });
      wand.setAttribute("aria-haspopup", "dialog"); wand.setAttribute("aria-expanded", "false"); trail.push(wand);
    }
    const placeholder = had ? DOTS : spec.placeholder;
    const control: Control = spec.tall
      ? area({ label: spec.label, name: spec.id ?? spec.target, mono: spec.mono, placeholder, tall: spec.tall, hint: had ? t.unchangedHint : spec.hint, trail })
      : field({ label: spec.label, name: spec.id ?? spec.target, mono: spec.mono, secret, placeholder, hint: had && spec.target !== "totp" ? t.unchangedHint : spec.hint, trail, t, value: !secret ? (spec.target === "title" ? entry?.title : old?.value ?? undefined) : undefined });
    if (spec.tall && !secret) control.input.value = spec.target === "title" ? entry?.title ?? "" : old?.value ?? "";
    if (eye) eyes.set(control, eye);
    if (secret && had && control.input instanceof HTMLTextAreaElement) control.box.classList.add("masked");
    const current: Slot = { target: spec.target, id: spec.id ?? "", name: old?.name ?? "", secret, had, touched: false, control };
    slotRef.current = current; slots.push(current);
    control.input.addEventListener("input", () => { current.touched = true; mark(); });
    if (spec.target === "title") withIcon(control);
    return control.root;
  }
  const layout: Record<Kind, () => Child[]> = {
    login: () => [
      slotFor({ target: "title", label: t.formName, placeholder: t.fieldPlaceholder("loginName") }),
      slotFor({ target: "field", id: "username", label: t.fieldLabel("username"), placeholder: t.fieldPlaceholder("username") }),
      slotFor({ target: "field", id: "password", label: t.fieldLabel("password"), placeholder: t.fieldPlaceholder("password"), secret: true, mono: true, part: "f:password", generator: true }),
      div("pair login", slotFor({ target: "field", id: "website", label: t.fieldLabel("website"), placeholder: t.fieldPlaceholder("website") }), slotFor({ target: "totp", label: t.fieldLabel("totp"), placeholder: t.fieldPlaceholder("totp"), mono: true, reveals: !entry?.totp })),
    ],
    card: () => [
      slotFor({ target: "title", label: t.formName, placeholder: t.fieldPlaceholder("cardName") }),
      slotFor({ target: "field", id: "holder", label: t.fieldLabel("holder"), placeholder: t.fieldPlaceholder("holder") }),
      slotFor({ target: "field", id: "number", label: t.fieldLabel("number"), placeholder: t.fieldPlaceholder("number"), secret: true, mono: true, part: "f:number" }),
      div("pair", slotFor({ target: "field", id: "expiry", label: t.fieldLabel("expiry"), placeholder: t.fieldPlaceholder("expiry") }), slotFor({ target: "field", id: "securityCode", label: t.fieldLabel("securityCode"), placeholder: t.fieldPlaceholder("securityCode"), secret: true, mono: true, part: "f:securityCode" })),
    ],
    doc: () => [
      slotFor({ target: "title", label: t.formName, placeholder: t.fieldPlaceholder("docName") }),
      fileField(),
      slotFor({ target: "note", label: t.noteLabel, placeholder: t.fieldPlaceholder("optional"), tall: 96, part: "note" }),
    ],
    note: () => [
      slotFor({ target: "title", label: t.formName, placeholder: t.fieldPlaceholder("noteName") }),
      slotFor({ target: "note", label: t.fieldLabel("text"), placeholder: t.fieldPlaceholder("noteText"), tall: 220, part: "note" }),
    ],
    key: () => [
      slotFor({ target: "title", label: t.formName, placeholder: t.fieldPlaceholder("keyName") }),
      slotFor({ target: "field", id: "key", label: t.fieldLabel("key"), placeholder: t.fieldPlaceholder("key"), secret: true, mono: true, tall: 152, part: "f:key" }),
      slotFor({ target: "field", id: "passphrase", label: t.fieldLabel("passphrase"), placeholder: t.fieldPlaceholder("passphrase"), secret: true, mono: true, part: "f:passphrase" }),
    ],
    env: () => [
      slotFor({ target: "title", label: t.fieldLabel("project"), placeholder: t.fieldPlaceholder("project"), hint: t.projectHint, mono: true }),
      h("span", { class: "label" }, t.valuesLabel), valueRows(),
    ],
    apikey: () => [
      slotFor({ target: "title", label: t.formName, placeholder: t.fieldPlaceholder("apikeyName") }),
      slotFor({ target: "field", id: "key", label: t.fieldLabel("key"), placeholder: t.fieldPlaceholder("apikey"), secret: true, mono: true, part: "f:key" }),
      keyAppsField(),
    ],
    custom: () => [
      slotFor({ target: "title", label: t.formName, placeholder: t.fieldPlaceholder("customName") }),
      h("span", { class: "label" }, t.fieldsLabel), valueRows(),
    ],
  };
  function paintFiles() {
    fileList.replaceChildren(...files.map(file => div("frow file", icon(file.type === "application/zip" ? "fileArchive" : "fileText", 18), div("fcopy", h("span", { class: "value" }, file.name)), h("span", { class: "dim" }, t.kb(file.size)), iconButton("trash2", t.removeFile(file.name), () => { files = files.filter(item => item.id !== file.id); paintFiles(); mark(); }))));
  }
  /** A file stays in the main process until the entry is saved or the form is discarded. */
  function fileField(): HTMLElement {
    const attach = async (file?: File) => {
      if (attaching || root.hasAttribute("aria-busy") || files.length >= 50) return;
      attaching = true;
      const result = await busy(root, () => file ? bridge.entryAttachDropped(file) : bridge.entryAttach()); attaching = false;
      if (disposed) { await bridge.entryDiscard(); return; }
      if (result.ok) { files.push(result.file); paintFiles(); mark(); }
      else if (result.code !== "cancelled") status.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
    };
    const zone = h("button", { class: "dropzone", type: "button", onclick: () => { void attach(); } }, icon("upload", 20), h("span", {}, t.dropFile), h("span", { class: "hint" }, t.keptEncrypted));
    zone.addEventListener("dragover", event => { event.preventDefault(); if (!attaching) zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", event => { event.preventDefault(); zone.classList.remove("over"); const file = event.dataTransfer?.files[0]; if (file) void attach(file); });
    paintFiles(); return div("fg", h("span", { class: "label" }, t.filesLabel), fileList, zone);
  }
  /** Which apps may read the key; each still asks once in Vault before its first read. */
  function keyAppsField(): HTMLElement {
    const boxes = ([["lyra", t.lyraCanUse], ["hivem1nd", t.onem1ndCanUse]] as const).map(([app, label]) => checkbox(label, sharedWith.has(app), on => { if (on) sharedWith.add(app); else sharedWith.delete(app); mark(); }));
    return div("fg", ...boxes.map(box => box.root));
  }
  /** The rows of an environment entry (a name and a value) or of a custom one (a name, a value and whether it is hidden), with the buttons to add and remove. */
  function valueRows(): HTMLElement {
    const list = div("vrows"), env = kind === "env";
    function add(existing?: FieldView): VRow {
      const secret = env || (existing?.secret ?? true), had = !!existing?.filled && !!existing.secret;
      const name = h("input", { type: "text", name: "field-name", value: existing ? existing.name || existing.id : undefined, placeholder: env ? "API_TOKEN" : t.fieldNameHolder, autocomplete: "off", spellcheck: "false", "aria-label": t.fieldNameHolder, readonly: env && !!existing });
      const value = h("input", { type: secret ? "password" : "text", name: "field-value", value: existing && !existing.secret ? existing.value ?? undefined : undefined, placeholder: had ? DOTS : t.valueHolder, autocomplete: "off", spellcheck: "false", "aria-label": t.valueHolder });
      const row: VRow = { existing, id: existing?.id ?? "", name, value, secret, touched: false, root: div("vrow"), gone: false };
      value.addEventListener("input", () => { row.touched = true; mark(); }); name.addEventListener("input", mark);
      const hide = iconButton(row.secret ? "eyeOff" : "eye", row.secret ? t.hiddenOn : t.hiddenOff, async () => {
        const toShown = row.secret;
        // A hidden value that was never loaded is asked for before it is shown, since showing it is the person's choice.
        if (toShown && existing && had && !row.touched && value.value === "") {
          const result = await bridge.entryReveal({ id: entry!.id, part: `f:${existing.id}` });
          if (!result.ok) { status.replaceChildren(notice("circleAlert", reason(t, result.code), "error")); return; }
          value.value = result.value; row.touched = true;
        }
        row.secret = !toShown; value.type = row.secret ? "password" : "text"; hide.replaceChildren(icon(row.secret ? "eyeOff" : "eye", 16)); hide.setAttribute("aria-label", row.secret ? t.hiddenOn : t.hiddenOff); hide.title = row.secret ? t.hiddenOn : t.hiddenOff; mark();
      });
      const remove = iconButton("x", t.removeValue, () => { row.gone = true; row.root.remove(); mark(); });
      row.root.append(div("input mono w200", name), div(`input mono grow${env ? "" : ""}`, value), ...env ? [] : [hide], remove);
      rows.push(row); list.append(row.root); return row;
    }
    for (const item of entry?.fields ?? []) add(item);
    if (!entry && !rows.length) add();
    const addButton = h("button", { class: "small", type: "button", onclick: () => { const row = add(); mark(); row.name.focus(); } }, icon("plus", 14), h("span", {}, env ? t.addValue : t.addField));
    return div("vlist", list, div("row start", addButton));
  }
  // The other fields of an existing login, card or key (a bank, a licence key) have a line each after the ones the board draws.
  const PLANNED: Partial<Record<Kind, string[]>> = { login: ["username", "password", "website"], card: ["holder", "number", "expiry", "securityCode"], key: ["key", "passphrase"] };
  const extras = (): Child[] => {
    const planned = PLANNED[kind]; if (!planned) return [];
    return (entry?.fields ?? []).filter(item => !planned.includes(item.id) && item.filled).map(item => slotFor({
      target: "field", id: item.id, label: KNOWN_FIELDS[kind]?.includes(item.id) ? t.fieldLabel(item.id) : item.name || item.id, mono: item.secret, part: `f:${item.id}`,
    }));
  };
  const title = entry ? entry.title : t.newTitle(kind);
  const head = div("head", headTile, div("titles", h("h1", { class: "h h20" }, title), h("span", { class: "kind" }, t.kindName(kind))));
  body.append(...[...layout[kind](), ...extras()].filter((node): node is string | Node => node != null && node !== false));
  const save = button(t.save, { primary: true, type: "submit" });
  const remove = entry ? button(t.deleteEntry, { danger: true, glyph: "trash2", label: t.deleteEntry, onclick: () => hooks.remove(entry) }) : null;
  if (remove) { remove.classList.add("folds"); remove.title = t.deleteEntry; }
  const foot = div("actions gap", remove, div("fill"), button(t.cancel, { onclick: () => hooks.cancel() }), save);
  const root = h("form", { class: "formpane", novalidate: true }, head, body, status, foot);

  function collect(): EntryInput | undefined {
    status.replaceChildren(); for (const slot of slots) slot.control.error(); let bad = false;
    const result: { title: string; fields: FieldInput[]; note?: string; totp?: string } = { title: "", fields: [] };
    for (const slot of slots) {
      const value = slot.control.input.value, keep = slot.secret && slot.had && !slot.touched;
      if (slot.target === "title") { result.title = value.trim(); if (!result.title) { slot.control.error(t.needName); bad = true; } }
      else if (slot.target === "note") { if (!keep) result.note = value; }
      else if (slot.target === "totp") { if (!keep) result.totp = value.trim(); }
      else result.fields.push(keep ? { id: slot.id, name: slot.name, secret: true } : { id: slot.id, name: slot.name, secret: slot.secret, value });
    }
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.gone) continue;
      const name = row.name.value.trim(), value = row.value.value;
      if (!name && !value && !row.existing) continue;
      if (!name) { status.replaceChildren(notice("circleAlert", t.needName, "error")); row.name.focus(); bad = true; continue; }
      if (kind === "env" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { status.replaceChildren(notice("circleAlert", t.badName(name), "error")); row.name.focus(); bad = true; continue; }
      if (seen.has(name.toLowerCase())) { status.replaceChildren(notice("circleAlert", t.sameName(name), "error")); row.name.focus(); bad = true; continue; }
      seen.add(name.toLowerCase());
      const id = kind === "env" ? name : row.existing?.id ?? crypto.randomUUID(), keep = !!row.existing?.secret && row.existing.filled && !row.touched && row.secret;
      result.fields.push(keep ? { id, name, secret: true } : { id, name: kind === "env" ? name : name, secret: kind === "env" ? true : row.secret, value });
    }
    if (kind === "apikey") result.fields.push({ id: "apps", name: "", secret: false, value: [...sharedWith].join(",") });
    if (bad) return undefined;
    return { id: entry?.id ?? crypto.randomUUID(), kind, title: result.title, favorite: entry?.favorite ?? false, fields: result.fields, ...worn !== before ? { icon: worn } : {}, ...kind === "doc" ? { files: files.map(file => file.id) } : {}, ...result.note !== undefined ? { note: result.note } : {}, ...result.totp !== undefined ? { totp: result.totp } : {} };
  }
  root.addEventListener("submit", async event => {
    event.preventDefault(); if (attaching || confirming || root.hasAttribute("aria-busy")) return; const input = collect(); if (!input) return;
    // Values the person typed in this edit that are under 8 characters are asked about before saving; a value left as it was is not measured.
    const short = kind === "env" && view.state().shortNotice ? shortNames(input.fields.flatMap(item => item.value === undefined ? [] : [{ name: item.name, value: item.value }])) : [];
    let shortNotice: "confirm" | "hide" | undefined;
    if (short.length) {
      confirming = true;
      const answer = await shortValues(t, short);
      confirming = false;
      if (disposed) return;
      if (!answer.save) { queueMicrotask(() => rows.find(row => !row.gone && short.includes(row.name.value.trim()))?.value.focus()); return; }
      shortNotice = answer.hide ? "hide" : "confirm";
    }
    const result = await busy(root, async () => { const result = await bridge.entrySave({ entry: input, expected: entry?.version ?? 0, ...shortNotice ? { shortNotice } : {} }); await bridge.entryDiscard(); return result; });
    if (disposed) return;
    if (result.ok) { hooks.saved(input.id); return; }
    files = files.filter(file => entry?.files.some(old => old.id === file.id)); paintFiles();
    if (result.code === "conflict") { status.replaceChildren(notice("circleAlert", t.conflict, "error"), button(t.reload, { onclick: () => hooks.reload() })); return; }
    if (result.code === "project_taken") { slots[0].control.error(t.projectTaken(input.title)); slots[0].control.input.focus(); return; }
    if (result.code === "not_found" && entry) { status.replaceChildren(notice("circleAlert", t.entryGone, "error")); return; }
    status.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
  });
  root.addEventListener("keydown", event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); hooks.cancel(); } });
  queueMicrotask(() => (slots[0]?.control.input ?? rows[0]?.name)?.focus());
  return { root, dirty: () => dirty, dispose() { disposed = true; closePopovers(); void bridge.entryDiscard(); } };
}
