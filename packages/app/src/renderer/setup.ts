import { div, h } from "./dom.ts";
import { appIcon, icon, mark } from "./icons.ts";
import { busy, button, centred, checkbox, field, heading, lead, notice, reason } from "./parts.ts";
import { house } from "./house-words.ts";
import { backupPicker } from "./restore.ts";
import { keyLines } from "./text.ts";
import { eraseEnd } from "./erase-state.ts";
import { session } from "./session.ts";
import { openSettings } from "./settings.ts";
import { cosmicMark } from "./sync.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** The first open on a computer with no vault. */
export function welcome({ state, t }: Context): HTMLElement {
  const words = house(state.language);
  const start = (first: "create" | "existing" | "cosmic") => () => go(() => { flow.eraseResult = undefined; flow.first = first; });
  const createNew = button(words.createVault, { primary: true, block: true, large: true, onclick: start("create") });
  const useExisting = button(words.haveOne, { block: true, large: true, onclick: start("existing") });
  const useCosmic = h("button", { class: "wcosmic v-cos", type: "button", onclick: start("cosmic") }, cosmicMark(20), h("strong", { class: "strong" }, words.withCosmic));
  const result = flow.eraseResult, remaining = result ? eraseEnd(t, result) : "";
  const root = centred(360, div("intro center", appIcon(64), div("heads center", heading("Vault", 24), lead(words.welcomeLead))),
    result && div("slot", notice("check", t.eraseDone, "primary"), remaining && h("p", { class: "hint" }, remaining)),
    div("choices", createNew, useExisting, useCosmic));
  root.classList.add("v-welcome");
  queueMicrotask(() => createNew.focus());
  return root;
}

/** Two fields, 15 to 128 characters, typed twice. */
export function create({ state, t }: Context): HTMLElement {
  const words = house(state.language);
  const password = field({ label: words.passwordLabel, name: "password", mono: true, secret: true, reveal: true, autocomplete: "new-password", t });
  const repeat = field({ label: words.repeatLabel, name: "repeat", mono: true, secret: true, autocomplete: "new-password", t });
  // Both lines keep their height while they are empty, so nothing moves as the words appear.
  const counted = h("p", { class: "v-count", "aria-live": "polite" }), matched = h("p", { class: "v-count good", "aria-live": "polite" });
  const count = () => {
    const length = password.input.value.length, enough = length >= 15;
    counted.textContent = !length ? t.passwordRange : enough ? words.chars(length) : words.missing(15 - length);
    counted.classList.toggle("good", enough);
    matched.textContent = enough && repeat.input.value === password.input.value ? words.match : "";
  };
  count();
  const failure = div("slot");
  const submit = button(t.createButton, { primary: true, type: "submit" });
  const root = centred(360, div("heads", heading(words.createHeading, 24), lead(words.createLead)), div("v-counted", password.root, counted), div("v-counted", repeat.root, matched), failure, div("actions gap v-createways",
    button(t.back, { onclick: () => go(() => { flow.first = flow.createAccount ? "cosmic" : "welcome"; }) }), submit));
  root.querySelector("form")!.addEventListener("input", count);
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

/** The key is shown once. Saving the sheet, printing it or saying it was written down brings Open Vault; a save or a print that failed or was cancelled does not. */
export function recoveryKey({ state, t }: Context): HTMLElement {
  const words = house(state.language), setup = flow.setup!, status = div("slot"), kept = div("v-kept");
  view.sheet(sheet({ state, t }, setup.recovery));
  let saved = false, printed = false;
  const open = button(t.openVault, { primary: true, block: true, large: true, disabled: true, onclick: async () => {
    if (open.disabled || setup.opening || flow.setup !== setup) return;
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
    openSettings("account");
    view.redraw();
  } });
  let written = false;
  const byHand = h("button", { class: "v-quiet v-byhand", type: "button", "aria-pressed": "false", onclick: () => { written = !written; byHand.setAttribute("aria-pressed", String(written)); ready(); } }, words.savedByHand);
  const ready = () => { open.disabled = !saved && !printed && !written; open.classList.toggle("v-wait", open.disabled); };
  ready();
  const say = (text: string) => status.replaceChildren(notice("circleAlert", text, "error"));
  const print = async () => {
    status.replaceChildren(); const result = await bridge.printRecoverySheet();
    if (result.ok) { printed = true; ready(); } else if (result.code !== "cancelled") say(t.sheetPrintFailed);
  };
  const save = button(words.saveShort, { glyph: "download", primary: true, onclick: async () => {
    status.replaceChildren(); const result = await bridge.saveRecoverySheet();
    if (!result.ok) { if (result.code !== "cancelled") say(result.code === "exists" ? t.sheetExists : t.sheetSaveFailed); return; }
    saved = true; ready();
    const again = h("button", { class: "v-quiet", type: "button", onclick: print }, t.printSheet);
    kept.replaceChildren(div("v-gi good", icon("check", 18)), div("v-fact", h("strong", {}, words.sheetRow), h("span", { title: result.name }, result.name)), again);
    kept.setAttribute("role", "status"); actions.replaceChildren(kept); byHand.hidden = true; open.focus();
  } });
  const actions = div("actions gap v-sheetways", button(t.printSheet, { glyph: "fileText", onclick: print }), save);
  const keys = div("keybox selectable", ...keyLines(setup.recovery).map(line => div("line", line)));
  keys.setAttribute("role", "group"); keys.setAttribute("aria-label", t.sheetKey);
  const root = centred(360, div("heads", heading(t.recoveryTitle, 24), lead(words.recoveryLead)), !setup.restored && notice("circleAlert", t.notRestored, "error"), keys, actions, status, byHand, open);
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
