import { localProblem } from "./account-state.ts";
import { div, h } from "./dom.ts";
import type { Dictionary } from "./i18n.ts";
import { button, field, heading, iconButton, notice, reason } from "./parts.ts";
import { session } from "./session.ts";
import { bridge, flow, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** The way back, and what happens once the copy is saved. The page that opens the export gives both, so each returns the person to where they were. */
export type ExportWays = { back(): void; saved(): void };
/** Both first ask for the master password or Windows Hello, since every copy needs the person; "locked" opens the vault for this export only, and it stays locked. */
export type ExportOptions = ExportWays & { mode: "open" | "locked" };
export const PASSWORD_MIN = 15, PASSWORD_MAX = 128;

/** The line for a refusal or a failure of the copy; a code with no words of its own is the general one. */
export function exportFailure(t: Dictionary, code: string): string {
  if (code.startsWith("local_")) return localProblem(t, code);
  return reason(t, code, { aborted: t.exportCancelled, locked: t.exportLocked, backup_exists: t.sheetExists, backup_verify: t.localVerify });
}

/** The page behind Settings, Data: the new password twice, the system save dialog, and back with "Backup saved.". */
export function exportScreen(context: Context, options: ExportOptions): HTMLElement {
  const { state, t } = context, locked = options.mode === "locked";
  const password = field({ label: t.backupPassword, name: "export-password", mono: true, secret: true, reveal: true, hint: t.passwordRange, autocomplete: "new-password", t });
  const repeat = field({ label: t.repeatIt, name: "export-repeat", mono: true, secret: true, autocomplete: "new-password", t });
  const master = field({ label: t.masterPassword, name: "export-master", mono: true, secret: true, reveal: true, autocomplete: "current-password", t });
  const status = div("slot"), content = div(locked ? "card w360" : "column");
  status.setAttribute("aria-live", "polite");
  let step: "open" | "backup" = "open", viaHello = false, helloOff = flow.helloOff, working = false, disposed = false;
  const controls: HTMLButtonElement[] = [], inputs = [password.input, repeat.input, master.input];
  const wipe = () => { for (const input of inputs) input.value = ""; viaHello = false; };
  const stop = () => { if (working) void bridge.exportCancel(); };
  const back = iconButton("arrowLeft", t.back, () => { stop(); wipe(); options.back(); }, 18);
  // Like Erase, the open page aligns the arrow and title with the form. The locked screen uses a centred card.
  const root = locked ? div("view", content) : div("view page columnpage", div("columnbar", div("columnhead", back, h("h1", { class: "h h18" }, t.exportAction))), div("columnscroll", content));
  view.leave(() => { disposed = true; stop(); wipe(); });
  root.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault(); if (working) stop(); else { wipe(); options.back(); }
  });

  function lock(on: boolean) {
    working = on; if (on) root.setAttribute("aria-busy", "true"); else root.removeAttribute("aria-busy");
    for (const control of [...inputs, ...controls]) control.disabled = on;
  }
  function form(...children: (HTMLElement | null | false)[]) {
    return h("form", { class: "colform", novalidate: true, onsubmit: (event: Event) => { event.preventDefault(); void (step === "open" ? proceed() : submit()); } }, ...children);
  }
  function draw() {
    controls.length = 0;
    const hello = step === "open" && state.hello && !helloOff ? button(t.hello, { glyph: "fingerprint", onclick: () => { viaHello = true; master.input.value = ""; master.error(); status.replaceChildren(); step = "backup"; draw(); password.input.focus(); } }) : undefined;
    const next = button(step === "open" ? t.continue : t.exportAction, { primary: true, type: "submit" });
    const cancel = button(t.cancel, { onclick: () => { if (working) stop(); else { wipe(); options.back(); } } });
    controls.push(next); if (hello) controls.push(hello);
    const title = locked && heading(t.exportAction, 22);
    content.replaceChildren(step === "open"
      ? form(title, locked ? notice("lock", t.exportLockedNote) : notice("info", t.exportConfirmNote), master.root, status, div("actions gap", cancel, hello, div("fill"), next))
      : form(title, notice("info", t.exportNote), password.root, repeat.root, status, div("actions", cancel, div("fill"), next)));
    // What was disabled while the copy was written stays disabled if the page is drawn again then.
    if (working) lock(true);
  }

  /** A line about the copy takes the status place and is brought into view, so that a small window shows it without a scroll. */
  function say(line: HTMLElement) { status.replaceChildren(line); status.scrollIntoView({ block: "nearest" }); }

  async function proceed() {
    if (working) return;
    status.replaceChildren(); master.error();
    if (!master.input.value) { master.input.focus(); return; }
    viaHello = false; step = "backup"; draw(); password.input.focus();
  }
  /** Back to the first step, with the reason said where the person types again. */
  function reopen(note?: string) {
    step = "open"; viaHello = false; draw(); status.replaceChildren(...note ? [notice("circleAlert", note, "error")] : []);
    master.input.focus(); status.scrollIntoView({ block: "nearest" });
  }
  async function submit() {
    if (working || disposed) return;
    status.replaceChildren(); password.error(); repeat.error();
    const length = password.input.value.length;
    if (length < PASSWORD_MIN || length > PASSWORD_MAX) { password.error(t.passwordShort); password.input.focus(); password.root.scrollIntoView({ block: "nearest" }); return; }
    if (password.input.value !== repeat.input.value) { repeat.error(t.passwordMismatch); repeat.input.focus(); repeat.root.scrollIntoView({ block: "nearest" }); return; }
    lock(true); say(notice("info", t.exportWorking));
    const asked = viaHello;
    let result: Awaited<ReturnType<typeof bridge.exportBackup>>;
    try { result = await bridge.exportBackup({ password: password.input.value, proof: viaHello ? { hello: true as const } : { masterPassword: master.input.value } }); }
    catch { result = { ok: false, code: "unavailable" }; }
    if (disposed) return;
    lock(false); status.replaceChildren();
    if (result.ok) { wipe(); disposed = true; options.saved(); return; }
    const code = result.code;
    // The person closed the save dialog: nothing failed and what was typed stays.
    if (code === "cancelled") { controls[0]?.focus(); return; }
    if (code === "locked" || code === "limited" || asked && code === "unavailable") {
      if (asked && code === "unavailable") helloOff = true;
      reopen(asked ? (code === "unavailable" ? t.helloUnavailable : code === "limited" ? t.limited : t.helloFailed) : code === "limited" ? t.limited : undefined);
      if (!asked && code === "locked") { master.input.value = ""; master.error(t.passwordWrong); }
      return;
    }
    say(notice("circleAlert", exportFailure(t, code), "error")); controls[0]?.focus();
  }
  draw();
  queueMicrotask(() => { if (!disposed) (step === "open" ? master : password).input.focus(); });
  return root;
}

const toSettings = () => { session.page = "settings"; session.settingsAnchor = "data"; view.redraw(); };
/** Opens the export of an open vault. Without ways it returns to Settings, Data, which says the copy was saved. */
export function openExport(ways?: Partial<ExportWays>): void {
  session.export = { back: ways?.back ?? toSettings, saved: ways?.saved ?? (() => { session.saved = true; toSettings(); }) };
  session.page = "export"; view.redraw();
}
/** The export page of an open vault, as the page that opened it left its ways. */
export function exportPage(context: Context): HTMLElement {
  const ways = session.export ?? { back: toSettings, saved: toSettings };
  const done = (next: () => void) => () => { session.export = undefined; next(); };
  return exportScreen(context, { mode: "open", back: done(ways.back), saved: done(ways.saved) });
}
/** Opens the export from the locked screen: the person opens the vault for this export only, and it stays locked. `back` is where the person returns. */
export function openLockedExport(ways: ExportWays): void { flow.exportLocked = ways; view.redraw(); }
/** The export page of a locked vault. */
export function lockedExportPage(context: Context): HTMLElement {
  const ways = flow.exportLocked!;
  const done = (next: () => void) => () => { flow.exportLocked = undefined; next(); view.redraw(); };
  return exportScreen(context, { mode: "locked", back: done(ways.back), saved: done(ways.saved) });
}
