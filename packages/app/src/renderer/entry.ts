import type { EntryView, FieldView } from "../shared/api.js";
import { copyTarget } from "./copy-target.ts";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { fieldTitle, ordered } from "./kinds.ts";
import { button, iconButton, notice } from "./parts.ts";
import { protectSelectionCopy } from "./selection-copy.ts";
import { codeGroups } from "./text.ts";
import { tile } from "./tile.ts";
import { bridge } from "./ui.ts";
import type { Context } from "./ui.ts";
export type EntryHooks = {
  edit(): void;
  favourite(favorite: boolean): void;
  toast(text: string, glyph?: IconName): void;
  /** A call failed; the code says why. */
  failed(code: string): void;
  /** The entry changed here (an app was stopped): read it again. */
  changed(): void;
};
export type EntryPane = { root: HTMLElement; dispose(): void };
const DOTS = "•".repeat(14);
/** How an app that may read an API key is named on the open entry. */
const appNames: Record<string, string> = { lyra: "Lyra", hivem1nd: "ONEM1ND" };
type Row = { label: string; part?: string; secret: boolean; text?: string; mono?: boolean; block?: boolean; site?: boolean; short?: boolean };
/**
 * An open entry, as the board draws it: its head with the favourite star and Edit, its fields in one bordered group, and a line about the clipboard. A secret field
 * shows dots until the person reveals it, which fetches the value for that one field; copying never shows it. A login's one-time code is asked for as
 * a code and shown with the seconds it has left. Nothing here keeps a value once the pane is replaced.
 */
export function entryPane({ t }: Context, entry: EntryView, hooks: EntryHooks): EntryPane {
  let disposed = false, timer: number | undefined;
  const copy = async (label: string, part: string) => {
    const result = await bridge.entryCopy({ id: entry.id, part });
    if (result.ok) hooks.toast(t.copied(label)); else hooks.failed(result.code);
  };
  const copyHint = () => h("span", { class: "hint-copy", "aria-hidden": "true" }, t.copyHint);
  // One value is shown at a time: showing another hides the one before.
  let hideShown: (() => void) | undefined;
  const rowFor = (spec: Row): HTMLElement => {
    let shown: string | undefined;
    const value = h("div", { class: "value" }), actions: HTMLElement[] = [];
    const paint = () => {
      value.textContent = shown ?? (spec.secret ? DOTS : spec.text ?? "");
      value.className = `value${spec.mono || spec.secret ? " mono" : ""}${spec.block && shown !== undefined ? " block" : ""}`;
      if (spec.secret && shown !== undefined) value.setAttribute("data-protected", ""); else value.removeAttribute("data-protected");
    };
    if (spec.secret && spec.part) {
      const set = (next: string | undefined) => {
        shown = next; const on = shown !== undefined;
        eye.replaceChildren(icon(on ? "eyeOff" : "eye", 16)); eye.setAttribute("aria-label", on ? t.hide : t.reveal); eye.title = on ? t.hide : t.reveal; eye.setAttribute("aria-pressed", String(on)); row.classList.toggle("shown", on); paint();
      };
      const hide = () => { set(undefined); if (hideShown === hide) hideShown = undefined; };
      const part = spec.part, eye = iconButton("eye", t.reveal, async () => {
        if (shown !== undefined) { hide(); return; }
        const result = await bridge.entryReveal({ id: entry.id, part }); if (disposed) return; if (!result.ok) { hooks.failed(result.code); return; }
        if (hideShown !== hide) hideShown?.();
        set(result.value); hideShown = hide;
      });
      eye.setAttribute("aria-pressed", "false"); actions.push(eye);
    }
    if (spec.site) actions.push(iconButton("externalLink", t.openWebsite, async () => { const result = await bridge.entryOpenSite({ id: entry.id }); if (!result.ok) hooks.failed(result.code); }));
    paint();
    // A value under 8 characters carries a warning after its name; the window only knows that it is short, never the value.
    const flag = spec.short ? h("span", { class: "short-mark", role: "img", "aria-label": t.shortMark, title: t.shortMark }, icon("triangleAlert", 12)) : null;
    // A row's buttons sit in segments at its right edge, shown while the pointer is on the row or the keyboard focus is in it (and while a value is shown, so Hide stays in reach);
    // "Copy" before them says what a press on the row does.
    for (const action of actions) action.classList.add("seg");
    const row = div("frow", div("fcopy", h("span", { class: `label${flag ? " flagged" : ""}` }, spec.label, flag), value), spec.part ? copyHint() : null, ...actions);
    if (spec.part) { const part = spec.part; copyTarget(row, t.copyField(spec.label), () => copy(spec.label, part)); }
    return row;
  };
  const fieldRow = (field: FieldView, mono = false): Row => ({ label: fieldTitle(t, entry.kind, field), part: `f:${field.id}`, secret: field.secret, text: field.value ?? "", mono: mono || field.id === "key", block: field.id === "key", site: field.id === "website", short: field.short });
  const rows: HTMLElement[] = [];
  const shownFields = ordered(entry).filter(field => field.filled && !(entry.kind === "apikey" && field.id === "apps"));
  for (const field of shownFields) {
    rows.push(rowFor(fieldRow(field, entry.kind === "env")));
    if (entry.kind === "login" && field.id === "password" && entry.totp) rows.push(codeRow());
  }
  if (entry.kind === "login" && entry.totp && !shownFields.some(field => field.id === "password")) rows.unshift(codeRow());
  for (const file of entry.files) rows.push(div("frow file", icon(file.type === "application/zip" ? "fileArchive" : "fileText", 18), div("fcopy", h("span", { class: "value" }, file.name)), h("span", { class: "dim" }, t.kb(file.size)), iconButton("download", t.downloadFile(file.name), async () => {
    const result = await bridge.entryDownload({ id: entry.id, file: file.id }); if (disposed) return;
    if (result.ok) hooks.toast(t.fileSaved); else if (result.code !== "cancelled") hooks.failed(result.code);
  })));
  if (entry.note.filled) rows.push(rowFor({ label: entry.kind === "note" ? t.fieldLabel("text") : t.noteLabel, part: "note", secret: true, block: true }));
  function codeRow(): HTMLElement {
    let code: string | undefined, expires = 0, retryAt = 0, bad = false, fetching = false;
    const hidden = `${"•".repeat(3)} ${"•".repeat(3)}`;
    const value = h("div", { class: "value mono accent" }, hidden), seconds = h("span", { class: "seconds" }, "");
    seconds.setAttribute("aria-label", t.secondsAria);
    const paint = () => {
      if (bad) { value.className = "value"; value.textContent = t.codeInvalid; seconds.textContent = ""; return; }
      value.className = "value mono accent";
      if (code) { value.textContent = codeGroups(code); seconds.textContent = t.secondsLeft(Math.max(0, Math.ceil((expires - Date.now()) / 1000))); }
      else { value.textContent = hidden; seconds.textContent = ""; }
    };
    const fetchCode = async () => {
      fetching = true; const result = await bridge.entryCode({ id: entry.id }); fetching = false;
      if (disposed) return;
      // Only a key that cannot be read is final; any other failure (a busy service, a locked vault) clears the code and asks again in 5 seconds.
      if (result.ok) { code = result.code; expires = Date.now() + result.remaining * 1000; bad = false; }
      else { code = undefined; bad = result.code === "invalid_code_key"; retryAt = Date.now() + 5000; }
      paint();
    };
    void fetchCode();
    // Once a second the seconds go down; at zero the next code is asked for, and after a failure it is asked for again once the wait is over.
    timer ??= window.setInterval(() => {
      if (code) { paint(); if (!fetching && Date.now() >= expires) void fetchCode(); }
      else if (!bad && !fetching && Date.now() >= retryAt) void fetchCode();
    }, 1000);
    value.setAttribute("data-protected", "");
    const label = t.oneTimeCode;
    return copyTarget(div("frow", div("fcopy", h("span", { class: "label" }, label), value), seconds, copyHint()), t.copyField(label), async () => {
      const result = await bridge.entryCopyCode({ id: entry.id });
      if (result.ok) hooks.toast(t.copied(label)); else hooks.failed(result.code);
    });
  }
  const star = iconButton("star", entry.favorite ? t.removeFavourite : t.addFavourite, () => hooks.favourite(!entry.favorite));
  star.classList.toggle("on", entry.favorite); star.setAttribute("aria-pressed", String(entry.favorite));
  const edit = h("button", { class: "small folds", type: "button", "aria-label": t.edit, title: t.edit, onclick: () => hooks.edit() }, icon("pencil", 14), h("span", {}, t.edit));
  // An API key lists the apps that may read it, when each last did, and a way to stop each one.
  const apps = entry.kind === "apikey" ? div("keyapps") : null;
  async function paintApps() {
    const allowed = (entry.fields.find(field => field.id === "apps")?.value ?? "").split(",").map(app => app.trim()).filter(Boolean);
    const usage = allowed.length ? await bridge.keyUsage() : undefined; if (disposed || !apps) return;
    const rows = allowed.map(app => {
      const used = usage?.ok ? usage.usage.find(item => item.entry === entry.id && item.app === app) : undefined, name = appNames[app] ?? app;
      const stop = button(t.stop(name), { onclick: async () => { const result = await bridge.keyRevoke({ app, entry: entry.id }); if (result.ok) hooks.changed(); else hooks.failed(result.code); } });
      return div("keyapp", div("appicon", icon("wandSparkles", 18)), div("acopy", h("strong", { class: "strong" }, name), h("span", { class: "line" }, used ? t.lastRead(t.ago((Date.now() - Date.parse(used.lastRead)) / 60000)) : t.notReadYet)), stop);
    });
    apps.replaceChildren(h("span", { class: "label" }, t.appsTitle), ...rows.length ? rows : [h("span", { class: "line dim" }, t.noApps)], notice("info", t.keyInfo));
  }
  if (apps) void paintApps();
  const root = div("entry",
    div("head", tile(entry, 48), div("titles", h("h1", { class: "h h20 selectable" }, entry.title), h("span", { class: "kind" }, t.kindName(entry.kind))), div("headtools", star, edit)),
    rows.length ? div("group", ...rows) : null,
    apps,
    div("clip", icon("clock", 14), h("span", {}, t.clipboardNote)));
  const unprotect = protectSelectionCopy(document, root, async text => { const result = await bridge.entryCopySelection({ text }); if (disposed) return; if (result.ok) hooks.toast(t.copiedSelection); else hooks.failed(result.code); });
  return { root, dispose() { unprotect(); disposed = true; if (timer !== undefined) clearInterval(timer); timer = undefined; } };
}
