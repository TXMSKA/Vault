import type { EntryInput, EntryView, Family, FieldInput, FieldView, FileView, PasskeyRow, PinResult } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { rebased } from "./filter.ts";
import { chosen as generatorChoice, generatorPanel, generatorTuner } from "./generator-panel.ts";
import { generate } from "./generator.ts";
import { house } from "./house-words.ts";
import { icon } from "./icons.ts";
import { iconPanel, readPicture, tile } from "./tile.ts";
import { ALWAYS, CHIPS, KIND_GLYPH, KIND_TINT, MAX_FIELDS, MAX_FILES, knownFields, plan } from "./kinds.ts";
import type { ChipId, Slot } from "./kinds.ts";
import { closePopovers, openPopover, opened } from "./menu.ts";
import { shortValues } from "./overlays.ts";
import { busy, button, iconButton, notice, reason } from "./parts.ts";
import { dayOf, shortNames, visible } from "./text.ts";
import { SHAPES, expiryOf, reformat } from "./card-format.ts";
import { protectFieldCopy } from "./selection-copy.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";
export type FormHooks = {
  cancel(): void;
  /** The entry was saved. */
  saved(id: string): void;
  /** The person asked to delete the entry that is being edited. */
  remove(entry: EntryView): void;
  /** The entry changed somewhere else: show it again as it is now. */
  reload(): void;
  /** Part of a secret was copied out of the form. */
  copied(): void;
};
export type FormPane = { root: HTMLElement; dirty(): boolean; saving(): Promise<void> | undefined; rebase(next: PinResult & { favorite: boolean }): void; removed(): Family; dispose(): void };
/** What the rows hand to the entry being saved, and the first row that is not right. */
type Out = { fields: Map<string, FieldInput>; apps?: string[]; note?: string; totp?: string; files: string[]; passkeys: string[]; bad?: HTMLElement };
/** One row of the card: it knows how to be focused and what it adds to the entry. `chip` is the chip that brings it back when it is taken away. */
type Part = { root: HTMLElement; chip?: ChipId; fields: number; id?: string; file?: string; passkey?: string; focus(): void; focusValue?(): void; name?(): string; collect(out: Out): void };
const DOTS = "••••••••";
const MAX_TITLE = 500, MAX_NAME = 100, MAX_VALUE = 32000, MAX_PHRASE = 8192, MAX_TOTP = 8192, MAX_APPS = 20;
/** The apps a Key can be given to, by the id the service knows them by. */
const APPS: readonly (readonly [string, string])[] = [["lyra", "Lyra"], ["hivem1nd", "ONEM1ND"]];
/** Fields that can be taken away, and the ones that start out hidden. */
const REMOVABLE = new Set(["username", "website", "bank", "pin"]), SECRET = new Set(["password", "number", "securityCode", "pin", "key"]);
/** The fields an SSH entry's key is made of: the main process fills them, and the form sends only the person's own fields. */
const SSH_FIELDS = knownFields("ssh");
let counter = 0;
const uid = (name: string) => `${name}-${++counter}`;
type Spec = { id: string; label: string; placeholder?: string; secret: boolean; main?: boolean; own?: boolean; chip?: ChipId; existing?: FieldView };
/**
 * The form of an entry, new or being edited: one card with a row for each thing the entry holds, and under it the chips that add what it does not hold yet.
 * What the person did not change stays as it is: a secret value the form never held is not sent back, and the main process puts it back from the entry it
 * fetches. `collect` gives the entry to save, or says what is wrong.
 */
export function formPane({ t, state }: Context, options: { kind: Family; entry?: EntryView; /** A password made before the form, which a new entry starts with. */ preset?: string; hooks: FormHooks }): FormPane {
  const { kind, entry, hooks } = options, env = kind === "env", ssh = kind === "ssh", signing = kind === "signing", known = new Map((entry?.fields ?? []).map(item => [item.id, item]));
  const undrawn = new Set(known.keys()), removed = new Set<ChipId>();
  const words = house(state?.language ?? "en");
  let dirty = !!options.preset, disposed = false, confirming = false, attaching = false, saving: Promise<void> | undefined, base = { version: entry?.version ?? 0, favorite: entry?.favorite ?? false };
  const status = div("slot"), group = div("ngroup"), chips = div("nchips"), parts: Part[] = [], chipButtons = new Map<ChipId, HTMLButtonElement>();
  const mark = () => { dirty = true; };
  const hold = (id: string) => { const text = t.fieldPlaceholder(id); return text === id ? undefined : text; };
  // A Key keeps one field for its apps; a new SSH entry gets the four fields of its key when it is saved.
  const room = kind === "key" ? MAX_FIELDS - 1 : ssh && !entry ? MAX_FIELDS - SSH_FIELDS.length : MAX_FIELDS;
  /** A row of the card: its label, its control, its buttons, and the line where its error shows. */
  function line(label: HTMLElement | undefined, control: HTMLElement, trail: HTMLElement[], controls: () => HTMLElement[]) {
    const note = h("span", { class: "nerr", id: uid("error"), role: "alert", hidden: true }), root = div("nrow", div("ncopy", ...label ? [label] : [], control, note), ...trail);
    const error = (message?: string) => {
      root.classList.toggle("bad", !!message); note.hidden = !message; note.textContent = message ?? ""; note.title = message ?? "";
      for (const item of controls()) { if (message) { item.setAttribute("aria-invalid", "true"); item.setAttribute("aria-describedby", note.id); } else { item.removeAttribute("aria-invalid"); item.removeAttribute("aria-describedby"); } }
    };
    return { root, error };
  }
  /** Eye of a hidden value: shows or hides it, and on a stored value that was never loaded it asks for that one value first. `keyed` says it was pressed from the keyboard. */
  function eyeButton(toggle: (keyed: boolean) => Promise<void>) {
    const eye = iconButton("eye", t.reveal, event => { void toggle(event.detail === 0); });
    const paint = (hidden: boolean) => { eye.replaceChildren(icon(hidden ? "eye" : "eyeOff", 16)); eye.setAttribute("aria-label", hidden ? t.reveal : t.hide); eye.title = hidden ? t.reveal : t.hide; eye.setAttribute("aria-pressed", String(!hidden)); };
    paint(true); return { eye, paint };
  }
  /** A secret copied or cut out of the form goes to the clipboard as a copied row does; hidden, nothing leaves it. */
  const protect = (input: HTMLInputElement | HTMLTextAreaElement, secret: () => boolean, hidden: () => boolean, failed: (message: string) => void) =>
    protectFieldCopy(input, secret, hidden, async text => { const result = await bridge.entryCopySelection({ text }); if (disposed) return; if (result.ok) hooks.copied(); else failed(reason(t, result.code)); });
  const fieldCount = () => parts.reduce((total, part) => total + part.fields, undrawn.size), fileCount = () => parts.filter(part => part.file !== undefined).length;
  /** Which chips show and which are out of reach: a chip is gone while its row is on the card; File, Other and Value stay, and wait while the card is full. */
  function syncChips() {
    const have = new Set(parts.flatMap(part => part.chip ? [part.chip] : []));
    for (const [id, button] of chipButtons) {
      button.hidden = !ALWAYS.has(id) && have.has(id);
      button.disabled = id === "file" ? fileCount() >= MAX_FILES : id === "totp" || id === "note" ? false : fieldCount() >= (id === "apps" ? MAX_FIELDS : room);
    }
  }
  function put(part: Part, user = true) { parts.push(part); group.append(part.root); if (user) { mark(); syncChips(); } }
  function remove(part: Part) {
    if (part.id) known.delete(part.id);
    if (part.chip) removed.add(part.chip);
    parts.splice(parts.indexOf(part), 1); part.root.remove(); mark(); syncChips();
    const back = chipButtons.get(part.chip ?? (part.file !== undefined ? "file" : env ? "value" : "other")); if (back && !back.hidden && !back.disabled) back.focus(); else nameInput.focus();
  }
  const taker = (part: () => Part, label: () => string) => iconButton("x", t.removeRow(label()), () => remove(part()));
  /** A line of text or a hidden value: a Key's username, website or main secret, a card's number, an own field or an environment value. */
  function fieldRow(spec: Spec): Part {
    const { existing, main, own } = spec, persist = !!own && !env, had = !!existing?.secret && existing.filled, fixed = existing?.id ?? (own ? env ? "" : crypto.randomUUID() : spec.id);
    undrawn.delete(fixed);
    let flag = existing ? existing.secret : env || spec.secret, hidden = flag, touched = false, loaded: string | undefined;
    const inputId = uid("value"), pasted = (value: string) => { touched = true; mark(); return value; };
    let input: HTMLInputElement | HTMLTextAreaElement = h("input", { id: inputId, type: hidden ? "password" : "text", name: own ? "field-value" : spec.id, placeholder: had ? DOTS : own ? t.valueHolder : spec.placeholder, autocomplete: "off", spellcheck: "false", autocapitalize: "off", "aria-label": own ? t.valueHolder : undefined, value: existing && !existing.secret ? existing.value ?? "" : undefined });
    const nameInput = own ? h("input", { class: "nname", id: uid("name"), type: "text", name: "field-name", value: existing ? existing.name || existing.id : undefined, placeholder: t.fieldNameHolder, autocomplete: "off", spellcheck: "false", autocapitalize: "off", "aria-label": t.fieldNameHolder, readonly: env && !!existing }) : undefined;
    // A card's fields and a Key's website have a shape: the keyboard they offer, how they are written as they are typed, and what a good value is.
    const shape = own ? undefined : SHAPES[spec.id];
    if (shape?.numeric) input.setAttribute("inputmode", "numeric");
    if (shape && existing && !existing.secret && existing.value) input.value = spec.id === "expiry" ? expiryOf(existing.value) ?? existing.value : shape.typed ? shape.typed(existing.value) : existing.value;
    const label = nameInput ?? h("label", { class: "nlabel", for: inputId }, spec.label), controls = () => [input, ...nameInput ? [nameInput] : []];
    const shell = line(label, input, [], controls), trail: HTMLElement[] = [];
    let under: HTMLElement[] = [];
    /** True while the field holds a password made here that nobody has edited: what is pasted then takes its place, never a spot inside it. */
    let offered = () => false;
    const paint = () => { if (input instanceof HTMLInputElement) input.type = hidden ? "password" : "text"; else input.classList.toggle("masked", hidden); eyes?.paint(hidden); };
    // Only a field of no shape can hold line breaks. A paste keeps them in the main secret and in a field of the person's own; a stored value keeps them in any.
    const long = !shape && (main || !!own);
    const set = (value: string, focus: boolean) => { if (!shape && /[\r\n]/.test(value)) { area(value.replace(/\r\n?/g, "\n"), focus); input.setSelectionRange(0, 0); input.scrollTop = 0; } else input.value = shape?.typed ? shape.typed(value) : value; };
    /** A value with a line break is a text area as tall as the field it takes the place of, so showing it moves nothing; the text scrolls inside. */
    function area(value: string, focus: boolean) {
      const next = h("textarea", { id: inputId, class: "narea mono", name: own ? "field-value" : spec.id, placeholder: input.placeholder, autocomplete: "off", spellcheck: "false", rows: 1, "aria-label": own ? t.valueHolder : undefined });
      next.value = value; input.replaceWith(next); input = next; wire(next); paint(); if (focus) next.focus();
    }
    function wire(el: HTMLInputElement | HTMLTextAreaElement) {
      el.addEventListener("input", () => { if (shape?.typed) reformat(el, shape.typed); pasted(""); shell.error(); });
      el.addEventListener("paste", () => { if (offered()) el.select(); }, true);
      if (long && el instanceof HTMLInputElement) el.addEventListener("paste", event => {
        const text = event.clipboardData?.getData("text") ?? ""; if (!/[\r\n]/.test(text)) return;
        event.preventDefault(); area(el.value.slice(0, el.selectionStart ?? 0) + text.replace(/\r\n?/g, "\n") + el.value.slice(el.selectionEnd ?? 0), true); pasted("");
      });
      protect(el, () => hidden || flag || had, () => hidden, shell.error);
    }
    const originalName = nameInput?.value;
    wire(input); nameInput?.addEventListener("input", () => { mark(); shell.error(); taking?.setAttribute("aria-label", t.removeRow(nameInput.value.trim() || t.fieldNameHolder)); });
    const eyes = flag || own ? eyeButton(async keyed => {
      if (hidden && had && !touched && input.value === "") {
        const result = await bridge.entryReveal({ id: entry!.id, part: `f:${existing!.id}` });
        if (!result.ok) { shell.error(reason(t, result.code)); return; }
        // From the keyboard the focus stays on the eye, so the same key hides the value again.
        loaded = result.value; set(loaded, !keyed);
      }
      hidden = !hidden; if (persist) { flag = hidden; mark(); } paint();
    }) : undefined;
    if (eyes) trail.push(eyes.eye);
    // A new password entry starts with one already made, in sight; typing over it takes the line that says so away. It does not count as a change on its own.
    if (main && !entry && kind === "key") {
      const first = options.preset ?? generate(generatorChoice), text = h("span", {}, words.generatedNote(first.length)), tune = div("v-tune");
      const adjust = h("button", { class: "v-quiet", type: "button", "aria-expanded": "false", onclick: () => {
        const open = !tune.childElementCount;
        tune.replaceChildren(...open ? [generatorTuner(t, password => use(password))] : []);
        adjust.setAttribute("aria-expanded", String(open));
      } }, words.adjust);
      const made = div("v-generated", text, adjust);
      const use = (password: string) => { set(password, false); hidden = false; touched = true; mark(); made.hidden = false; text.textContent = words.generatedNote(password.length); paint(); };
      set(first, false); hidden = false; touched = true;
      offered = () => !made.hidden;
      input.addEventListener("input", () => { made.hidden = true; tune.replaceChildren(); });
      // Under the box, not in it: the line says where the value came from and is no part of the field.
      under = [made, tune];
      trail.push(iconButton("refreshCw", t.makeAnother, () => use(generate(generatorChoice))));
    } else if (main) {
      const wand = iconButton("wandSparkles", t.generate, () => {
        if (opened(wand)) { closePopovers(); return; }
        const popover = openPopover(wand, generatorPanel(t, password => { set(password, true); hidden = false; touched = true; mark(); paint(); popover.close(); wand.focus(); }), { width: 340, align: "right", label: t.generate });
      });
      wand.setAttribute("aria-haspopup", "dialog"); wand.setAttribute("aria-expanded", "false"); trail.push(wand);
    }
    const part: Part = {
      root: under.length ? div("v-genrow", shell.root, ...under) : shell.root, chip: spec.chip, fields: 1, id: fixed, focus: () => (nameInput && !nameInput.value ? nameInput : input).focus(), focusValue: () => input.focus(), name: () => nameInput?.value.trim() ?? "",
      collect(out) {
        shell.error();
        const typed = spec.id === "website" && !own ? input.value.trim() : input.value;
        const renamed = nameInput && (!existing || nameInput.value !== originalName), name = renamed ? nameInput.value.trim() : existing?.name ?? "";
        if (!existing && typed === "" && (!main || entry) && (!own || !name)) return;
        if (renamed) {
          const wrong = !name ? t.needName : name.length > MAX_NAME ? t.maxChars(MAX_NAME) : env && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? t.badName(name) :
            parts.some(other => other !== part && (other.name?.().toLowerCase() === name.toLowerCase() || env && other.id?.toLowerCase() === name.toLowerCase())) ? t.sameName(name) : undefined;
          if (wrong) { shell.error(wrong); out.bad ??= nameInput; return; }
        }
        const id = fixed || name;
        if (existing && (!touched || had && !typed && spec.id !== "website")) {
          const field = out.fields.get(id)!; field.name = name; field.secret = flag;
          if (recreate && had && input.value) field.value = loaded;
          return;
        }
        if (typed === "" && !own && !main) { out.fields.delete(id); return; }
        const value = shape && typed.trim() ? shape.saved(typed) : typed;
        if (value === undefined) { shell.error(t.badValue(spec.id)); out.bad ??= input; return; }
        if (value.length > MAX_VALUE) { shell.error(t.maxChars(MAX_VALUE)); out.bad ??= input; return; }
        if (!out.fields.has(id) && out.fields.size >= MAX_FIELDS) { shell.error(t.maxFields(MAX_FIELDS)); out.bad ??= input; return; }
        out.fields.set(id, { id, name, secret: flag, value });
      },
    };
    const taking = spec.chip || own ? taker(() => part, () => own ? nameInput!.value.trim() || t.fieldNameHolder : spec.label) : undefined;
    if (taking) trail.push(taking);
    if (!shape && existing && !existing.secret && existing.value) set(existing.value, false);
    shell.root.append(...trail); paint(); return part;
  }
  const known2 = (id: string, existing?: FieldView): Spec => ({ id, label: t.fieldLabel(id), placeholder: hold(id), secret: SECRET.has(id), existing, chip: REMOVABLE.has(id) ? id as ChipId : undefined });
  /** Expiry and security code of a card share one row. */
  function pairRow(): Part {
    const left = fieldRow(known2("expiry", known.get("expiry"))), right = fieldRow(known2("securityCode", known.get("securityCode")));
    return { root: div("nsplit", left.root, right.root), fields: 2, focus: () => left.focus(), collect(out) { left.collect(out); right.collect(out); } };
  }
  /**
   * The private key of an SSH import. It is not typed: Paste takes it from the clipboard and Browse from a file. It shows as its first and last lines with
   * dots between them until Show draws it whole, laid out evenly to the width of the row, in a box of one height that the shown key scrolls inside, so the
   * row neither moves nor tells how long the key is. A key that says it is encrypted asks for its passphrase at once.
   */
  function sshRows() {
    let value = "", shown = false;
    const labelId = uid("private"), phrase = h("input", { id: uid("phrase"), name: "passphrase", type: "password", autocomplete: "off", spellcheck: "false" });
    const file = h("input", { type: "file", hidden: true, name: "ssh-file" });
    const paste = h("button", { class: "btn", type: "button", name: "ssh-paste", onclick: () => { void fromClipboard(); } }, t.sshPaste);
    const browse = h("button", { class: "btn", type: "button", name: "ssh-browse", onclick: () => file.click() }, t.sshBrowse);
    const toggle = h("button", { class: "btn", type: "button", name: "ssh-show", "aria-pressed": "false", onclick: () => { shown = !shown; paint(); } });
    const keyView = div("nkey"); keyView.setAttribute("aria-labelledby", labelId);
    const privateRow = line(h("span", { class: "nlabel", id: labelId }, t.fieldLabel("privateKey")), div("nkeybox", keyView, div("nkeybar", paste, browse, toggle), file), [], () => [paste]);
    const passRow = line(h("label", { class: "nlabel", for: phrase.id }, t.fieldLabel("passphrase")), phrase, [], () => [phrase]);
    privateRow.root.classList.add("tall", "sshkey");
    let importing = false;
    const generate = h("button", { class: "napp", type: "button", onclick: () => select(false) }, t.sshGenerate);
    const pick = h("button", { class: "napp", type: "button", onclick: () => select(true) }, t.import);
    const reset = () => { privateRow.error(); phrase.value = ""; passRow.error(); passRow.root.hidden = true; };
    const clear = () => { value = ""; shown = false; reset(); paint(); };
    /** How many characters of the key's font fit on one line of the row. */
    function room() {
      const probe = h("span", { class: "nkeyprobe" }, "•".repeat(10)); keyView.append(probe);
      const each = probe.getBoundingClientRect().width / 10, width = keyView.clientWidth; probe.remove();
      return each > 0 && width > 0 ? Math.max(8, Math.floor(width / each)) : 64;
    }
    function paint() {
      keyView.hidden = toggle.hidden = !value; keyView.classList.toggle("open", shown); keyView.scrollTop = 0;
      if (shown) keyView.tabIndex = 0; else keyView.removeAttribute("tabindex");
      toggle.setAttribute("aria-pressed", String(shown)); toggle.replaceChildren(icon(shown ? "eyeOff" : "eye", 16), shown ? t.hide : t.reveal);
      if (!value) { keyView.replaceChildren(); return; }
      const lines = value.split("\n"), framed = lines.length > 2 && /^-----BEGIN [A-Z0-9 ]+-----$/.test(lines[0]) && /^-----END [A-Z0-9 ]+-----$/.test(lines.at(-1)!);
      const body = framed ? lines.slice(1, -1) : lines, frame = (text: string) => div("nkeyline soft", text);
      if (shown) {
        // The base64 lines are drawn as one run that breaks at the edge of the row; a header line of an old PEM key keeps its own line.
        const heads = body.filter(item => /^[A-Za-z-]+:/.test(item)), data = body.filter(item => item.trim() && !/^[A-Za-z-]+:/.test(item));
        keyView.replaceChildren(...framed ? [frame(lines[0])] : [], ...heads.map(item => div("nkeyline", item)), ...(framed ? [data.join("")] : data).map(item => div("nkeyline", item)), ...framed ? [frame(lines.at(-1)!)] : []);
        return;
      }
      const fit = room();
      keyView.replaceChildren(...framed ? [frame(lines[0])] : [], ...Array.from({ length: framed ? 3 : 5 }, () => div("nkeyline dots", "•".repeat(fit))), ...framed ? [frame(lines.at(-1)!)] : []);
      keyView.setAttribute("aria-label", t.fieldLabel("privateKey"));
    }
    /** A key that says it is encrypted: a PKCS#8 or PEM header, an OpenSSH key whose cipher is not "none", or a PuTTY file with an encryption. */
    function locked(text: string) {
      if (/^-----BEGIN ENCRYPTED PRIVATE KEY-----/m.test(text) || /^Proc-Type:\s*4,ENCRYPTED/m.test(text) || /^Encryption:\s*(?!none\s*$)\S/m.test(text)) return true;
      const body = /^-----BEGIN OPENSSH PRIVATE KEY-----\n([\s\S]*?)\n-----END/m.exec(text)?.[1].replace(/\s/g, "");
      if (!body) return false;
      try {
        const head = atob(body.slice(0, 64)), magic = "openssh-key-v1\0";
        if (!head.startsWith(magic)) return false;
        const at = magic.length, size = (head.charCodeAt(at) << 24 | head.charCodeAt(at + 1) << 16 | head.charCodeAt(at + 2) << 8 | head.charCodeAt(at + 3)) >>> 0;
        return size > 0 && size < 32 && head.slice(at + 4, at + 4 + size) !== "none";
      } catch { return false; }
    }
    function take(text: string) {
      reset(); mark();
      const next = text.replace(/\r\n?/g, "\n").trim();
      if (!next || next.includes("\0")) { privateRow.error(t.sshError("ssh_invalid")); paste.focus(); return; }
      if (next.length > MAX_VALUE) { privateRow.error(t.maxChars(MAX_VALUE)); paste.focus(); return; }
      value = next; shown = false; paint();
      if (locked(next)) { passRow.root.hidden = false; phrase.focus(); } else paste.focus();
    }
    async function fromClipboard() {
      const result = await bridge.entryPaste(); if (disposed) return;
      if (result.ok) take(result.text); else { privateRow.error(reason(t, result.code)); paste.focus(); }
    }
    function select(next: boolean) {
      if (next !== importing) { mark(); clear(); }
      importing = next; privateRow.root.hidden = !next;
      for (const control of [generate, pick]) {
        const on = next === (control === pick); control.classList.toggle("on", on); control.setAttribute("aria-pressed", String(on));
      }
      if (next) paste.focus();
    }
    // Ctrl+V on the row's buttons pastes too.
    privateRow.root.addEventListener("paste", event => { const text = (event as ClipboardEvent).clipboardData?.getData("text") ?? ""; event.preventDefault(); take(text); });
    if (typeof ResizeObserver === "function") new ResizeObserver(() => { if (value && !shown) paint(); }).observe(keyView);
    phrase.addEventListener("input", () => { mark(); passRow.error(); });
    /** Binary PKCS files carry the same DER bytes as PEM, without a label. */
    async function fileText(chosen: File) {
      const bytes = new Uint8Array(await chosen.arrayBuffer());
      try {
        if (bytes[0] !== 0x30) return new TextDecoder().decode(bytes);
        if (bytes.length > MAX_VALUE) return "";
        const first = 2 + (bytes[1] & 128 ? bytes[1] & 127 : 0);
        const prefix = bytes[first] === 0x30 ? "ENCRYPTED " : bytes[first + 3] === 2 ? "RSA " : "";
        const label = prefix + "PRIVATE KEY", body = btoa(String.fromCharCode(...bytes)).match(/.{1,64}/g)!.join("\n");
        return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----`;
      } finally { bytes.fill(0); }
    }
    file.addEventListener("change", async () => {
      const chosen = file.files?.[0]; file.value = ""; if (!chosen || disposed) return;
      const text = chosen.size <= MAX_VALUE * 4 ? await busy(root, () => fileText(chosen).catch(() => "")) : "";
      if (disposed) return;
      if (text.length > MAX_VALUE) { reset(); mark(); privateRow.error(t.maxChars(MAX_VALUE)); browse.focus(); return; }
      take(text);
    });
    function failed(code: string) {
      const message = t.sshError(code); if (!importing || message === code) return false;
      if (code === "ssh_passphrase" || code === "ssh_wrong") {
        phrase.value = ""; passRow.root.hidden = false; passRow.error(message); phrase.focus();
      } else { privateRow.error(message); paste.focus(); }
      return true;
    }
    function collect(out: Out): EntryInput["ssh"] {
      if (!importing) return {};
      if (!value) { privateRow.error(t.sshError("ssh_invalid")); out.bad ??= paste; return; }
      if (!passRow.root.hidden && (!phrase.value || phrase.value.length > MAX_PHRASE)) {
        passRow.error(phrase.value ? t.maxChars(MAX_PHRASE) : t.sshError("ssh_passphrase")); out.bad ??= phrase; return;
      }
      return { privateKey: value, ...phrase.value ? { passphrase: phrase.value } : {} };
    }
    select(false); reset(); paint(); group.append(div("napps", generate, pick), privateRow.root, passRow.root);
    return { collect, failed, clear };
  }
  /** The text of a note, or the note a Key or a card can have. A stored one is not loaded: it shows dots until the eye asks for it. */
  function noteRow(fixed: boolean): Part {
    const had = !!entry?.note.filled && !removed.has("note"), inputId = uid("note"); let touched = false, hidden = had, loaded: string | undefined;
    const input = h("textarea", { id: inputId, class: "narea", name: "note", placeholder: had ? DOTS : hold("noteText"), autocomplete: "off", spellcheck: "false", rows: fixed && !had ? 5 : 4 });
    const shell = line(h("label", { class: "nlabel", for: inputId }, t.fieldLabel(fixed ? "text" : "note")), input, [], () => [input]);
    shell.root.classList.add("tall"); input.classList.toggle("masked", hidden);
    input.addEventListener("input", () => { touched = true; mark(); shell.error(); });
    protect(input, () => had, () => hidden, shell.error);
    const eyes = had ? eyeButton(async () => {
      if (hidden && !touched && input.value === "") {
        const result = await bridge.entryReveal({ id: entry!.id, part: "note" });
        if (!result.ok) { shell.error(reason(t, result.code)); return; }
        input.value = loaded = result.value;
      }
      hidden = !hidden; input.classList.toggle("masked", hidden); eyes!.paint(hidden);
    }) : undefined;
    if (eyes) shell.root.append(eyes.eye);
    const part: Part = { root: shell.root, chip: fixed ? undefined : "note", fields: 0, focus: () => input.focus(), collect(out) {
      if (had && (!input.value || !touched && !recreate)) return;
      if (input.value.length > MAX_VALUE) { shell.error(t.maxChars(MAX_VALUE)); out.bad ??= input; return; }
      out.note = touched ? input.value : loaded ?? input.value;
    } };
    if (!fixed) shell.root.append(taker(() => part, () => t.fieldLabel("note"))); return part;
  }
  /** The key of the one-time code: a stored one is never shown, only replaced. */
  function totpRow(): Part {
    const had = !!entry?.totp && !removed.has("totp"), inputId = uid("code"); let touched = false, hidden = true;
    const input = h("input", { id: inputId, class: "mono", type: "password", name: "totp", placeholder: had ? DOTS : hold("totp"), autocomplete: "off", spellcheck: "false", autocapitalize: "off" });
    const shell = line(h("label", { class: "nlabel", for: inputId }, t.fieldLabel("totp")), input, [], () => [input]);
    input.addEventListener("input", () => { touched = true; mark(); shell.error(); });
    protect(input, () => true, () => hidden, shell.error);
    const eyes = had ? undefined : eyeButton(async () => { hidden = !hidden; input.type = hidden ? "password" : "text"; eyes!.paint(hidden); });
    if (eyes) shell.root.append(eyes.eye);
    const part: Part = { root: shell.root, chip: "totp", fields: 0, focus: () => input.focus(), collect(out) {
      if (had && (!touched || !input.value.trim())) return;
      out.totp = input.value.trim();
      if (out.totp.length > MAX_TOTP) { shell.error(t.maxChars(MAX_TOTP)); out.bad ??= input; }
    } };
    shell.root.append(taker(() => part, () => t.fieldLabel("totp"))); return part;
  }
  /** The apps that may read a Key: each one a toggle. An app this window does not know stays on the row, named by its id. */
  function appsRow(): Part {
    let chosen = removed.has("apps") ? [] : [...entry?.apps ?? []]; const labelId = uid("apps");
    const names: [string, string][] = [...APPS.map(([id, name]): [string, string] => [id, name]), ...chosen.filter(id => !APPS.some(([app]) => app === id)).map((id): [string, string] => [id, id])];
    const toggles = names.map(([id, name]) => {
      const toggle = h("button", { class: "napp", type: "button", "aria-pressed": String(chosen.includes(id)) });
      const paint = () => { const on = chosen.includes(id); toggle.classList.toggle("on", on); toggle.setAttribute("aria-pressed", String(on)); toggle.replaceChildren(...on ? [icon("check", 14)] : [], name); };
      toggle.addEventListener("click", () => { chosen = chosen.includes(id) ? chosen.filter(app => app !== id) : [...chosen, id]; paint(); mark(); }); paint(); return toggle;
    });
    const list = div("napps", ...toggles); list.setAttribute("role", "group"); list.setAttribute("aria-labelledby", labelId);
    const shell = line(h("span", { class: "nlabel", id: labelId }, t.fieldLabel("apps")), list, [], () => [list]);
    const part: Part = { root: shell.root, chip: "apps", fields: 0, focus: () => toggles[0].focus(), collect(out) {
      shell.error();
      if (chosen.length > MAX_APPS) { shell.error(t.maxApps(MAX_APPS)); out.bad ??= toggles[0]; return; }
      if (chosen.length && out.fields.size >= MAX_FIELDS) { shell.error(t.maxFields(MAX_FIELDS)); out.bad ??= toggles[0]; return; }
      out.apps = [...chosen];
    } };
    shell.root.append(taker(() => part, () => t.fieldLabel("apps"))); return part;
  }
  /** A file of the entry, by its name and size. It stays in the main process until the entry is saved or the form is discarded. */
  function fileRow(file: FileView): Part {
    const label = h("span", { class: "nlabel" }, `${t.filesLabel}, ${t.kb(file.size)}`), shell = line(label, h("span", { class: "nfile", title: file.name }, file.name), [], () => []);
    const part: Part = { root: shell.root, fields: 0, file: file.id, focus: () => shell.root.querySelector<HTMLElement>("button")?.focus(), collect(out) { out.files.push(file.id); } };
    shell.root.append(taker(() => part, () => file.name)); part.root.querySelector("button")?.setAttribute("aria-label", t.removeFile(file.name)); return part;
  }
  /** A passkey of the login: the day it was made, and Remove. It cannot be changed or added here. */
  function passkeyRow(passkey: PasskeyRow): Part {
    const many = (entry?.passkeys.length ?? 0) > 1, words = `${many ? `${visible(passkey.user)} · ` : ""}${t.passkeyCreated(dayOf(passkey.created, view.state().language))}`;
    const shell = line(h("span", { class: "nlabel" }, t.passkeyLabel), h("span", { class: "nfile", title: visible(passkey.site) }, words), [], () => []);
    shell.root.classList.add("passkey");
    const part: Part = { root: shell.root, fields: 0, passkey: passkey.id, focus: () => shell.root.querySelector<HTMLElement>("button")?.focus(), collect(out) { out.passkeys.push(passkey.id); } };
    shell.root.append(taker(() => part, () => t.passkeyLabel)); part.root.querySelector("button")?.setAttribute("aria-label", t.removePasskey); return part;
  }
  async function attach(dropped?: File): Promise<boolean> {
    if (attaching || root.hasAttribute("aria-busy") || fileCount() >= MAX_FILES) return false;
    attaching = true;
    const result = await busy(root, () => dropped ? bridge.entryAttachDropped(dropped) : bridge.entryAttach()); attaching = false;
    if (disposed) { await bridge.entryDiscard(); return false; }
    if (result.ok) { put(fileRow(result.file)); return true; }
    // The file is read on this machine: one that cannot be (a folder, one in use or gone) is not Vault out of reach.
    if (result.code !== "cancelled") status.replaceChildren(notice("circleAlert", reason(t, result.code, { invalid: t.fileUnreadable, unavailable: t.fileUnreadable }), "error"));
    syncChips(); return false;
  }
  async function add(id: ChipId) {
    if (id === "file") { await attach(); chipButtons.get("file")?.focus(); return; }
    const part = id === "totp" ? totpRow() : id === "apps" ? appsRow() : id === "note" ? noteRow(false) : id === "other" || id === "value" ? fieldRow({ id: "", label: "", secret: true, own: true }) : fieldRow(known2(id));
    put(part); part.focus();
  }
  function fromSlot(slot: Slot): Part {
    const id = slot.id ?? "";
    switch (slot.row) {
      case "main": return fieldRow({ id, label: t.fieldLabel(id), placeholder: hold("key"), secret: true, main: true, existing: known.get(id) });
      case "known": return fieldRow(known2(id, known.get(id)));
      case "pair": return pairRow();
      case "text": return noteRow(true);
      case "totp": return totpRow();
      case "apps": return appsRow();
      case "note": return noteRow(false);
      case "file": return fileRow(entry!.files.find(file => file.id === id)!);
      default: return fieldRow({ id, label: "", secret: true, own: true, existing: known.get(id) });
    }
  }
  // The name of the entry is the first row. The button of its icon opens the row, and no label shows over the name, so that it reads as the heading of the card and not as one more field.
  let worn = entry?.icon ?? ""; const before = worn;
  const nameInput = h("input", { class: "ntitle", type: "text", name: "title", "aria-label": env ? t.fieldLabel("project") : t.formName, value: entry?.title, placeholder: env ? hold("project") : hold(ssh ? "sshName" : kind === "key" ? "keyName" : kind === "card" ? "cardName" : "noteName"), autocomplete: "off", spellcheck: "false", autocapitalize: "off" });
  const originalTitle = nameInput.value;
  if (env) nameInput.classList.add("mono");
  const nameLine = line(undefined, nameInput, [], () => [nameInput]);
  nameLine.root.classList.add("title");
  const tileOf = () => worn || nameInput.value.trim() ? tile({ title: nameInput.value, icon: worn, kind, main: entry?.main }, 40) : div(`tile s40 kind ${KIND_TINT[kind]}`, icon(KIND_GLYPH[kind], 18));
  const anchor = h("button", { class: "pickicon", type: "button", "aria-label": t.iconLabel, title: t.iconLabel, "aria-haspopup": "dialog", "aria-expanded": "false" });
  const paintIcon = () => { anchor.replaceChildren(tileOf()); };
  const chooser = h("input", { type: "file", name: "icon-file", hidden: true, accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/x-icon", onchange: async () => {
    const file = chooser.files?.[0]; chooser.value = ""; if (!file) return;
    const value = await readPicture(file); if (disposed) return;
    if (value) { resetStatus(); worn = value; mark(); paintIcon(); } else status.replaceChildren(notice("circleAlert", t.iconUnreadable, "error"));
  } });
  anchor.addEventListener("click", () => {
    if (opened(anchor)) { closePopovers(); return; }
    const popover = openPopover(anchor, iconPanel(t, worn, { change: value => { worn = value; mark(); paintIcon(); }, browse: () => { popover.close(); anchor.focus(); chooser.click(); } }), { width: 264, label: t.iconLabel });
    popover.root.querySelector<HTMLElement>('.glyphs [tabindex="0"]')?.focus();
  });
  nameInput.addEventListener("input", () => { mark(); paintIcon(); nameLine.error(); }); paintIcon();
  nameLine.root.prepend(anchor); nameLine.root.append(chooser);
  const head = div("v-formhead", nameLine.root);
  const source = ssh && !entry ? sshRows() : undefined;
  for (const slot of plan(kind, entry)) put(fromSlot(slot), false);
  // The passkeys go under the username, or last when there is none.
  for (const part of (entry?.passkeys ?? []).map(passkeyRow).reverse()) {
    const user = parts.find(item => item.id === "username");
    if (!user) { put(part, false); continue; }
    parts.splice(parts.indexOf(user) + 1, 0, part); user.root.after(part.root);
  }
  for (const id of CHIPS[kind]) {
    const chip = h("button", { class: "nchip", type: "button", "aria-label": t.addRow(t.fieldLabel(id)), onclick: () => { void add(id); } }, icon("plus", 14), t.fieldLabel(id));
    chipButtons.set(id, chip); chips.append(chip);
  }
  syncChips();
  // Only an entry with a File chip takes attachments.
  group.addEventListener("dragover", event => { event.preventDefault(); if (!ssh && !signing && !attaching) group.classList.add("over"); });
  group.addEventListener("dragleave", () => group.classList.remove("over"));
  group.addEventListener("drop", event => {
    event.preventDefault(); group.classList.remove("over"); if (ssh || signing) return;
    const dropped = [...event.dataTransfer?.files ?? []]; void (async () => { for (const file of dropped) if (!(await attach(file))) break; })();
  });
  const save = button(t.save, { primary: true, type: "submit" });
  const erase = entry ? button(t.deleteEntry, { danger: true, glyph: "trash2", label: t.deleteEntry, onclick: () => hooks.remove({ ...entry, version: base.version }) }) : null;
  if (erase) { erase.classList.add("folds"); erase.title = t.deleteEntry; }
  const foot = div("actions gap", erase, div("fill"), button(t.cancel, { onclick: () => hooks.cancel() }), save);
  const root = h("form", { class: "formpane", novalidate: true, "aria-label": entry ? entry.title : t.newTitle(kind) }, head, div("nscroll", group, chips), status, foot);

  let recreate = false;
  const resetStatus = () => status.replaceChildren(...recreate ? [notice("circleAlert", t.entryRecreate, "error")] : []);
  function deleted() {
    if (ssh || signing) { erase?.remove(); save.disabled = true; status.replaceChildren(notice("circleAlert", t.entryGone, "error")); return kind; }
    recreate = true; erase?.remove(); resetStatus();
    // Files attached in this draft are still pending. The stored ones went with the entry.
    for (const part of [...parts]) if (part.passkey || part.file && entry?.files.some(old => old.id === part.file)) { parts.splice(parts.indexOf(part), 1); part.root.remove(); }
    syncChips(); return kind;
  }
  function collect(): EntryInput | undefined {
    resetStatus(); nameLine.error();
    const out: Out = { fields: new Map(), files: [], passkeys: [] }, title = entry && nameInput.value === originalTitle ? entry.title : nameInput.value.trim();
    if (!title.trim() || title.length > MAX_TITLE) { nameLine.error(title.length > MAX_TITLE ? t.maxChars(MAX_TITLE) : t.needName); out.bad = nameInput; }
    // Start from stored order, including fields without rows. Single-line controls cannot reproduce multiline values.
    const key = source?.collect(out);
    // A signing key's fields are the service's: the form only renames it and keeps its note.
    if (!signing) for (const { id, name, secret, value } of known.values()) if (!ssh || !SSH_FIELDS.includes(id)) out.fields.set(id, { id, name, secret, ...value !== null ? { value } : {} });
    for (const part of parts) part.collect(out);
    if (out.bad) { out.bad.focus(); return undefined; }
    if (removed.has("note")) out.note ??= "";
    if (removed.has("totp")) out.totp ??= "";
    return {
      id: entry && !recreate ? entry.id : crypto.randomUUID(), kind, title, favorite: base.favorite, fields: [...out.fields.values()], ...kind === "key" ? { apps: out.apps ?? [] } : {}, ...worn !== before || recreate && worn ? { icon: worn } : {},
      ...key ? { ssh: key } : {}, ...!ssh && !signing ? { files: out.files } : {}, ...out.note !== undefined ? { note: out.note } : {}, ...out.totp !== undefined ? { totp: out.totp } : {},
      ...entry?.passkeys.length ? { passkeys: out.passkeys } : {},
    };
  }
  root.addEventListener("submit", async event => {
    event.preventDefault(); if (attaching || confirming || root.hasAttribute("aria-busy")) return; const input = collect(); if (!input) return;
    const expected = recreate ? 0 : base.version;
    // Values the person typed in this edit that are under 8 characters are asked about before saving; a value left as it was is not measured.
    const short = env && view.state().shortNotice ? shortNames(input.fields.flatMap(item => item.value === undefined ? [] : [{ name: item.name, value: item.value }])) : [];
    let shortNotice: "confirm" | "hide" | undefined;
    if (short.length) {
      confirming = true;
      const answer = await shortValues(t, short);
      confirming = false;
      if (disposed) return;
      if (!answer.save) { queueMicrotask(() => parts.find(part => short.includes(part.name?.() ?? ""))?.focusValue?.()); return; }
      shortNotice = answer.hide ? "hide" : "confirm";
    }
    let settled = () => {}; saving = new Promise<void>(done => { settled = done; });
    try {
      const result = await busy(root, async () => { const result = await bridge.entrySave({ entry: input, expected, ...shortNotice ? { shortNotice } : {} }); await bridge.entryDiscard(); return result; });
      if (result.ok) { dirty = false; source?.clear(); }
      if (disposed) return;
      if (result.ok) { hooks.saved(input.id); return; }
      // A failed save leaves the main process with none of the files attached in this edit.
      for (const part of [...parts]) if (part.file !== undefined && !entry?.files.some(old => old.id === part.file)) { parts.splice(parts.indexOf(part), 1); part.root.remove(); }
      syncChips();
      if (source?.failed(result.code)) return;
      if (result.code === "conflict") { status.replaceChildren(notice("circleAlert", t.conflict, "error"), button(t.reload, { onclick: () => hooks.reload() })); return; }
      if (result.code === "project_taken") { nameLine.error(t.projectTaken(input.title)); nameInput.focus(); return; }
      if (result.code === "not_found" && entry && expected) { if (recreate) resetStatus(); else status.replaceChildren(notice("circleAlert", t.entryGone, "error")); return; }
      status.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
    } finally { saving = undefined; settled(); }
  });
  root.addEventListener("keydown", event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); hooks.cancel(); } });
  queueMicrotask(() => nameInput.focus());
  return { root, dirty: () => dirty, saving: () => saving, removed: deleted, rebase: next => { base = rebased(base, next); }, dispose() { disposed = true; source?.clear(); closePopovers(); void bridge.entryDiscard(); } };
}
