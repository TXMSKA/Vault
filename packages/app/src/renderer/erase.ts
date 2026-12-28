import type { EraseAction, ErasePreview } from "vault-client";
import type { AppState, Result } from "../shared/api.js";
import { cosmicProblem, localProblem } from "./account-state.ts";
import { div, h } from "./dom.ts";
import { eraseActions, eraseKey, eraseRows, eraseSteps, eraseWordMatches } from "./erase-state.ts";
import { openExport, openLockedExport } from "./export.ts";
import { icon } from "./icons.ts";
import { button, field, heading, iconButton, notice, reason, setToggle, toggle } from "./parts.ts";
import { session } from "./session.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";

export function openErase(from: "locked" | "settings") {
  go(() => { flow.erase = from; flow.eraseNote = undefined; });
}

export function eraseConfirmation({ t }: Context, from: "locked" | "settings"): HTMLElement {
  const locked = from === "locked";
  let facts: ErasePreview | undefined, edited = false, working = false, disposed = false;
  const form = h("form", { class: "colform", novalidate: true, onsubmit: (event: Event) => { event.preventDefault(); void start(); } });
  const title = heading(t.erase, locked ? 22 : 18);
  title.tabIndex = -1;
  const exit = () => {
    if (working) return;
    go(() => {
      flow.erase = undefined; flow.eraseNote = undefined;
      if (!locked) { session.page = "settings"; session.settingsAnchor = "data"; }
    });
    if (!locked) queueMicrotask(() => document.querySelector<HTMLElement>("#settings-data .settings-card.danger button")?.focus());
  };
  const back = iconButton("arrowLeft", t.back, exit, 18);
  const root = locked
    ? div("view", div("card w460", title, form))
    : div("view page columnpage", div("columnbar", div("columnhead", back, title)), div("columnscroll", div("column", form)));
  const word = field({ label: t.eraseConfirm, name: "erase-word", mono: true, t });
  const submit = button(t.erase, { glyph: "trash2", type: "submit", danger: true, disabled: true });
  submit.classList.add("solid");
  const cancel = button(t.cancel, { onclick: exit });
  const exportButton = button(t.exportAction, { onclick: () => {
    if (working || !facts) return;
    const resume = (saved: boolean) => go(() => { flow.erase = from; flow.eraseNote = saved ? "saved" : undefined; });
    const ways = { back: () => resume(false), saved: () => resume(true) };
    flow.erase = undefined;
    if (view.state().unlocked) openExport(ways); else openLockedExport(ways);
  } });
  const copiesLine = h("p", { class: "hint", id: "erase-copies-detail" });
  const remove = toggle(t.removeCopies, false, false, updateCopies);
  remove.setAttribute("aria-describedby", copiesLine.id);
  function updateCopies(on: boolean) {
    setToggle(remove, on);
    copiesLine.textContent = on ? t.eraseLegacy : t.eraseRetainCopies;
  }
  const saved = h("div", { class: "slot", role: "status" });
  const exportRow = div("erase-option", icon("upload", 18),
    div("erase-option-copy", h("strong", { class: "strong" }, t.exportRow), saved), exportButton);
  const copiesRow = div("erase-option", icon("cloud", 18),
    div("erase-option-copy", h("strong", { class: "strong" }, t.removeCopies), copiesLine), remove);
  const status = h("div", { class: "slot", role: "status" });
  let justSaved = flow.eraseNote === "saved";
  if (flow.eraseNote === "intact" || flow.eraseNote === "changed") {
    status.append(notice("info", flow.eraseNote === "intact" ? t.eraseIntact : t.eraseChanged));
  }
  flow.eraseNote = undefined;
  const wipe = () => { word.input.value = ""; edited = false; submit.disabled = true; };
  view.leave(() => { disposed = true; facts = undefined; wipe(); });
  root.addEventListener("keydown", event => {
    const action = eraseKey(event.key, event.repeat);
    if (action) event.preventDefault();
    if (action === "cancel") exit();
  });
  let renewing = false;
  const update = () => { submit.disabled = working || renewing || !eraseWordMatches(facts, word.input.value, edited, Date.now()); };
  word.input.addEventListener("input", () => {
    edited = true;
    if (facts && !renewing && Date.now() >= facts.expiresAt) void read(facts);
    update();
  });
  const buttons = div("actions gap");
  const failure = div("slot");
  failure.setAttribute("role", "status");
  const rows = div("xlist");
  const ready = () => {
    if (!facts) return;
    rows.replaceChildren(...eraseRows(t, facts).map(row => div("xrow", icon(row.glyph, 18),
      h("strong", { class: "strong" }, row.label),
      h("span", { class: "val", ...(row.full ? { title: row.value, role: "group", "aria-label": row.value } : {}) }, row.value))));
    const localNote = !facts.local.isDefault && !facts.local.reachable && h("p", { class: "hint" }, t.eraseFolderUnavailable);
    const sharedNote = facts.local.shared && h("p", { class: "hint" }, t.eraseShared);
    updateCopies(false);
    // The loading and refusal lines hold the same Cancel button, so it is put back each time the facts are drawn.
    buttons.replaceChildren(cancel, div("fill"), submit);
    form.replaceChildren(notice("triangleAlert", t.eraseWarning, "error"), status,
      div("erase-summary", rows, h("p", { class: "hint" }, t.eraseFacts), localNote, sharedNote),
      div("erase-options", exportRow, facts.cosmic.sync && copiesRow),
      word.root, failure, buttons);
    if (justSaved) {
      saved.append(notice("check", t.exportSaved, "primary"));
      justSaved = false;
    }
    word.input.placeholder = t.eraseType(facts.word);
  };
  async function read(previous?: ErasePreview) {
    if (previous) { renewing = true; update(); }
    else {
      wipe(); facts = undefined;
      form.replaceChildren(notice("info", t.eraseLoading), status, div("actions", cancel));
    }
    const result = await bridge.erasePreview().catch(() => ({ ok: false as const, code: "unavailable" }));
    renewing = false;
    if (disposed) return;
    if (!result.ok) {
      wipe(); facts = undefined;
      const retry = button(t.retryAccount, { onclick: () => { void read(); } });
      form.replaceChildren(notice("circleAlert", reason(t, result.code, { erase_changed: t.eraseChanged, erase_in_progress: t.eraseChecking }), "error"),
        status, div("actions gap", cancel, div("fill"), retry));
      retry.focus(); return;
    }
    facts = result.preview;
    if (previous) {
      const summary = ({ entries, hello, apps, cosmic, local, word }: ErasePreview) => JSON.stringify([entries, hello, apps, cosmic, local, word]);
      if (summary(previous) === summary(facts)) { update(); return; }
      wipe(); saved.replaceChildren();
      status.replaceChildren(notice("info", t.eraseChanged));
    }
    ready();
    // Keep the facts at the top in short windows. The field is next in tab order after the available choices.
    title.focus({ preventScroll: true });
  }
  async function start() {
    const value = word.input.value;
    if (!facts || working || renewing || disposed || document.hidden || !root.isConnected || root.closest("[inert]") || !edited || value !== facts.word) return;
    if (Date.now() >= facts.expiresAt) {
      await read(facts);
      if (!submit.disabled) await start();
      return;
    }
    const input = { challenge: facts.challenge, word: value, removeCopies: facts.cosmic.sync && remove.getAttribute("aria-checked") === "true" };
    working = true; facts = undefined; wipe();
    for (const control of [back, cancel, exportButton, remove, word.input]) control.disabled = true;
    form.setAttribute("aria-busy", "true");
    title.focus({ preventScroll: true });
    failure.replaceChildren(notice("info", t.eraseChecking));
    const answer = await bridge.eraseStart(input).catch(() => ({ ok: false as const, code: "unavailable" }));
    if (disposed) return;
    await view.sync().catch(() => undefined);
    if (disposed) return;
    for (const control of [back, cancel, exportButton, remove, word.input]) control.disabled = false;
    form.removeAttribute("aria-busy"); working = false; failure.replaceChildren();
    saved.replaceChildren();
    status.replaceChildren(notice("info", answer.ok ? t.eraseChecking : reason(t, answer.code, {
      erase_changed: t.eraseChanged, erase_word: t.eraseChanged, erase_in_progress: t.eraseChecking,
    })));
    await read();
  }
  queueMicrotask(() => { if (!disposed) { title.focus({ preventScroll: true }); void read(); } });
  return root;
}

export function eraseProgress({ state, t }: Context): HTMLElement {
  const title = heading(t.erasing, 22), steps = div("xlist"), note = div("slot"), actions = div("actions gap");
  title.tabIndex = -1;
  const live = h("span", { class: "sr", role: "status", "aria-live": "polite", "aria-atomic": "true" });
  const root = div("view", div("card w360", title, steps, live, note, actions));
  let previous = "", working = false, disposed = false, error = "";
  view.leave(() => { disposed = true; });
  const labels: Record<EraseAction, string> = { cancel: t.cancel, skip: t.eraseSkip, retry: t.retryAccount, erase_here: t.eraseHere };
  async function act(run: () => Promise<Result>) {
    if (working || disposed) return;
    working = true; error = ""; paint(view.state());
    const result = await run().catch(() => ({ ok: false as const, code: "unavailable" }));
    if (disposed) return;
    working = false;
    if (!result.ok) error = reason(t, result.code, { operation_missing: t.eraseChecking });
    paint(view.state());
  }
  function paint(next: AppState) {
    const { operation, checking } = next.erase ?? { checking: true };
    const key = JSON.stringify([operation, checking, working, error]);
    if (key === previous) return;
    previous = key;
    const focused = actions.contains(document.activeElement) ? (document.activeElement as HTMLButtonElement).dataset.action : undefined;
    const focuses = new Map<string, HTMLButtonElement>();
    const add = (id: string, label: string, run: () => Promise<Result>, primary = false) => {
      const item = button(label, { primary, onclick: () => { void act(run); } });
      if (working) item.setAttribute("aria-disabled", "true");
      item.dataset.action = id; focuses.set(id, item); actions.append(item);
    };
    steps.replaceChildren(); note.replaceChildren(); actions.replaceChildren();
    const phase = operation && "phase" in operation ? operation : undefined;
    const lines: string[] = [];
    if (phase) {
      const titles = { done: t.eraseStepDone, running: t.eraseStepRunning, waiting: t.eraseStepWaiting, blocked: t.eraseStepBlocked };
      for (const { active, label, mark } of eraseSteps(t, phase)) {
        const markIcon = mark === "done" ? icon("check", 16) : mark === "blocked" ? icon("circleAlert", 16) : div(mark === "running" ? "ring" : "dot");
        if (active) lines.push(`${label}. ${titles[mark]}.`);
        steps.append(div(`xrow ${mark}`, h("strong", { class: "strong" }, label), markIcon, h("span", { class: "sr" }, titles[mark])));
      }
    }
    steps.hidden = !phase;
    if (checking || !phase) note.append(notice("info", t.eraseChecking));
    else if (phase.state === "approval") {
      note.append(notice("info", t.eraseApproval)); lines.push(t.eraseApproval);
    } else if (phase.state === "blocked") {
      // There is no other folder to choose here, so a missing one is only named.
      const line = ["local_missing", "local_offline"].includes(phase.code) ? t.eraseFolderUnavailable
        : phase.code.startsWith("local_") ? localProblem(t, phase.code)
        : phase.problem === "cosmic" ? (["sync_unavailable", "sync_busy", "sync_timeout"].includes(phase.code) ? t.eraseOffline : cosmicProblem(t, phase.code))
        : reason(t, phase.code, { erase_incomplete: t.eraseIncomplete, locked: t.lockedError });
      note.append(notice("circleAlert", line, "error")); lines.push(line);
      if (phase.actions.includes("skip")) note.append(h("p", { class: "hint" }, t.eraseSkipFact));
      if (phase.actions.includes("erase_here")) note.append(h("p", { class: "hint" }, t.eraseHereFact));
    }
    if (phase?.outcome?.cosmic === "pending") note.append(h("p", { class: "hint" }, t.eraseCloudPending));
    if (error) note.append(notice("circleAlert", error, "error"));
    const announcement = checking ? t.eraseChecking : lines.join(" ");
    if (live.textContent !== announcement) live.textContent = announcement;
    if (!checking && phase) {
      for (const action of eraseActions(phase, checking)) {
        if (action !== "cancel" && focuses.size === Number(focuses.has("cancel"))) actions.append(div("fill"));
        add(action, labels[action], () => bridge.eraseControl({ id: phase.id, action }), action === "retry");
      }
      if (phase.state === "approval") {
        actions.append(div("fill"));
        add("open", t.eraseOpen, () => bridge.eraseOpen({ id: phase.id }), true);
      }
    }
    if (focused) {
      const nextFocus = focuses.get(focused);
      if (nextFocus) nextFocus.focus({ preventScroll: true });
      else (focuses.values().next().value ?? title).focus();
    }
  }
  paint(state); view.watch(paint);
  queueMicrotask(() => { if (!disposed) title.focus({ preventScroll: true }); });
  return root;
}
