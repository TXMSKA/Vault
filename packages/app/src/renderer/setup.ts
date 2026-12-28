import { div, h } from "./dom.ts";
import { appIcon, icon, mark } from "./icons.ts";
import { busy, button, centred, checkbox, field, heading, lead, notice, reason } from "./parts.ts";
import { backupPicker } from "./restore.ts";
import { keyLines } from "./text.ts";
import { eraseEnd } from "./erase-state.ts";
import { session } from "./session.ts";
import { openSettings } from "./settings.ts";
import { cloudTag, cosmicMark } from "./sync.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** The first open on a computer with no vault. */
export function welcome({ t }: Context): HTMLElement {
  const start = (first: "create" | "existing" | "cosmic") => () => go(() => { flow.eraseResult = undefined; flow.first = first; });
  const createNew = button(t.createNew, { primary: true, block: true, large: true, onclick: start("create") });
  const useExisting = button(t.useExisting, { block: true, large: true, onclick: start("existing") });
  const useCosmic = h("button", { class: "wcosmic", type: "button", onclick: start("cosmic"), "aria-label": `${t.useCosmic} ${t.cloudTag}` },
    cosmicMark(28), h("strong", { class: "strong" }, t.useCosmic), div("fill"), cloudTag(t), icon("chevronRight", 16));
  const result = flow.eraseResult, remaining = result ? eraseEnd(t, result) : "";
  const root = centred(400, div("intro", appIcon(56), div("heads", heading(t.welcomeTitle, 24), lead(t.welcomeBody))),
    result && div("slot", notice("check", t.eraseDone, "primary"), remaining && h("p", { class: "hint" }, remaining)),
    div("choices", createNew, useExisting), div("wline"), useCosmic);
  queueMicrotask(() => createNew.focus());
  return root;
}

/** Two fields, 15 to 128 characters, typed twice. */
export function create({ t }: Context): HTMLElement {
  const password = field({ label: t.masterPassword, name: "password", mono: true, secret: true, reveal: true, hint: t.passwordRange, autocomplete: "new-password", t });
  const repeat = field({ label: t.repeatIt, name: "repeat", mono: true, secret: true, autocomplete: "new-password", t });
  const failure = div("slot");
  const submit = button(t.createButton, { primary: true, type: "submit" });
  const root = centred(400, div("heads", heading(t.createTitle, 22), lead(t.createBody)), password.root, repeat.root, notice("info", t.createNotice), failure, div("actions",
    button(t.back, { onclick: () => go(() => { flow.first = flow.createAccount ? "cosmic" : "welcome"; }) }), div("fill"), submit));
  root.querySelector("form")!.addEventListener("submit", async () => {
    if (submit.disabled) return;
    const first = password.input.value, second = repeat.input.value;
    password.error(); repeat.error(); failure.replaceChildren();
    if (first.length < 15 || first.length > 128) { password.error(t.passwordShort); password.input.focus(); return; }
    if (first !== second) { repeat.error(t.passwordMismatch); repeat.input.focus(); return; }
    const result = await busy(root, () => bridge.create({ password: first }));
    if (!result.ok) { failure.replaceChildren(notice("circleAlert", reason(t, result.code), "error")); password.input.focus(); await view.sync(); return; }
    password.input.value = ""; repeat.input.value = "";
    go(() => { flow.setup = { recovery: result.recovery, restored: true }; }); await view.sync();
  });
  queueMicrotask(() => password.input.focus());
  return root;
}

/** The key is shown once. Save writes the plain-text kit, Print the sheet; Open Vault waits for the checkbox, and unticking it blocks the button again. */
export function recoveryKey({ state, t }: Context): HTMLElement {
  const setup = flow.setup!, status = div("slot");
  view.sheet(sheet({ state, t }, setup.recovery));
  const open = button(t.openVault, { primary: true, disabled: true, onclick: async () => {
    if (!saved.input.checked || setup.opening || flow.setup !== setup) return;
    setup.opening = true;
    await busy(root, bridge.finishSetup);
    if (flow.setup !== setup) return;
    const enableSync = Boolean(flow.createAccount);
    go(() => { flow.setup = undefined; flow.createAccount = undefined; flow.first = "welcome"; });
    await view.sync();
    if (!enableSync) return;
    const result = await bridge.syncEnable().catch(() => ({ ok: false as const, code: "unavailable" }));
    if (result.ok || !view.state().unlocked) return;
    session.accountIssue = result.code;
    openSettings();
    view.redraw();
  } });
  const saved = checkbox(t.sheetChecked, false, checked => { open.disabled = !checked; });
  const say = (tone: "soft" | "error", text: string) => status.replaceChildren(notice(tone === "error" ? "circleAlert" : "check", text, tone === "error" ? "error" : "primary"));
  const save = button(t.saveSheet, { glyph: "download", onclick: async () => {
    status.replaceChildren(); const result = await bridge.saveRecoverySheet();
    if (result.ok) say("soft", t.sheetSaved); else if (result.code !== "cancelled") say("error", result.code === "exists" ? t.sheetExists : t.sheetSaveFailed);
  } });
  const print = button(t.printSheet, { glyph: "fileText", onclick: async () => {
    status.replaceChildren(); const result = await bridge.printRecoverySheet();
    if (!result.ok && result.code !== "cancelled") say("error", t.sheetPrintFailed);
  } });
  const keys = div("keybox selectable", ...keyLines(setup.recovery).map(line => div("line", line)));
  keys.setAttribute("role", "group"); keys.setAttribute("aria-label", t.sheetKey);
  const root = centred(460, div("heads", heading(t.recoveryTitle, 22), lead(t.recoveryBody)), !setup.restored && notice("circleAlert", t.notRestored, "error"), keys, div("actions gap", save, print), status, saved.root, div("actions", div("fill"), open));
  queueMicrotask(() => save.focus());
  return root;
}

/** The recovery sheet as printed: an A4 page in print colours, not the app's theme. Shown on paper only. */
function sheet({ state, t }: Context, recovery: string): HTMLElement {
  const date = new Date().toLocaleDateString(state.language === "es" ? "es" : "en-GB", { day: "numeric", month: "long", year: "numeric" });
  return div("page",
    div("page-head", mark(36, "ink"), h("div", { class: "page-title" }, t.sheetTitle)),
    h("p", { class: "page-line" }, t.sheetMade(date, state.computer)),
    div("page-key", div("page-label", t.sheetKey), ...keyLines(recovery).map(line => div("page-code", line))),
    div("page-block", div("page-label dark", t.sheetUseTitle), h("p", { class: "page-line" }, t.sheetUse)),
    div("page-block", div("page-label dark", t.sheetKeepTitle), h("p", { class: "page-line" }, t.sheetKeep)),
    div("page-fill"), div("page-rule"), h("p", { class: "page-line small" }, t.sheetFoot));
}

/** Choose a backup and type its password. The restored vault keeps that password and gets a new recovery key. */
export function restore({ t }: Context): HTMLElement {
  const picker = backupPicker(t, () => password.input.focus()), { file, choose } = picker;
  const password = field({ label: t.backupPassword, name: "backup-password", mono: true, secret: true, reveal: true, autocomplete: "off", t });
  const failure = div("slot");
  const root = centred(420, div("heads", heading(t.restoreTitle, 22), lead(t.restoreBody)), picker.root, password.root, notice("info", t.restoreNotice), failure,
    div("actions", button(t.back, { onclick: () => go(() => { flow.first = "existing"; }) }), div("fill"), button(t.restoreButton, { primary: true, type: "submit" })));
  root.querySelector("form")!.addEventListener("submit", async () => {
    file.error(); password.error(); failure.replaceChildren();
    if (!picker.chosen()) { file.error(t.backupFirst); return; }
    const typed = password.input.value;
    if (typed.length < 15 || typed.length > 128) { password.error(t.backupWrong); password.input.focus(); return; }
    const result = await busy(root, () => bridge.restoreBackup({ password: typed }));
    if (!result.ok) {
      if (result.code === "wrong_backup_password") password.error(t.backupWrong);
      else if (result.code === "no_backup") file.error(t.backupFirst);
      else failure.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
      password.input.focus(); await view.sync(); return;
    }
    password.input.value = "";
    go(() => { flow.setup = { recovery: result.recovery, restored: result.restored }; }); await view.sync();
  });
  queueMicrotask(() => choose.focus());
  return root;
}
