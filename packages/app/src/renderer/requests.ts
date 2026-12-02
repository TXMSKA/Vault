import type { PromptView } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { busy, button, field, heading, link, notice, reason } from "./parts.ts";
import { clockLeft, COMMANDS_SHOWN, commandLine, commandsShown, minutesLeft, pathCuts, visible, visiblePath } from "./text.ts";
import { attemptUnlock } from "./unlock.ts";
import { bridge, flow, view } from "./ui.ts";
import type { Context } from "./ui.ts";
export type Dialog = { root: HTMLElement; updateWaiting(count: number): void; dispose(): void };
const GLYPH: Record<PromptView["kind"], IconName> = { run: "squareTerminal", permission: "download", key: "keyRound", unlock: "lock" };

/**
 * A request that waits for the person, as the board's lean card: what is asked, who asks, the time left in a chip beside them, the commands, Reject and
 * Approve side by side, and a footer line only when there is another way to confirm. Over the open window it is a dialog; in the request window it is the whole window.
 * Approving takes Windows Hello when it is set up, or the master password. An unlock request is the same card with the password field and Cancel.
 */
export function request({ state, t }: Context, prompt: PromptView): Dialog {
  let hello = state.hello && !flow.helloOff, limit = COMMANDS_SHOWN;
  const run = prompt.kind === "run" ? prompt : undefined, key = prompt.kind === "key" ? prompt : undefined, unlock = prompt.kind === "unlock" ? prompt : undefined;
  const name = visible(prompt.app.name), titleId = "dialog-title", inWindow = state.requestWindow;
  const title = run ? t.runAsk(run.commands.length) : key ? t.keyAsk : unlock ? t.unlockAsk : t.permissionAsk;
  const subtitle = run ? `${name} · ${visible(run.project)}` : key ? `${name} · ${visible(key.label)}`
    : unlock ? `${name} (${visible(prompt.app.id)})${unlock.reason !== null ? ` · ${visible(unlock.reason)}` : ""}` : `${name} (${visible(prompt.app.id)})`;
  // The time left is a chip in the head that counts down by the second ("10:00", "09:59") in the mono font, so the digits do not shift; it is read in full
  // ("Expires in 10 minutes."). Once the request expires the chip goes and the card says so above the answers.
  const countdown = h("span", {}), chip = h("div", { class: "rcount rtime mono", role: "timer" }, icon("clock", 12), countdown), late = div("slot");
  const queue = h("span", { class: "rqueue" });
  let footer: HTMLElement, other: HTMLElement | null, answer: HTMLButtonElement;
  let helloAnswer: HTMLButtonElement | undefined;
  let expired = false;
  let fitFolder: ResizeObserver | undefined;
  const updateWaiting = (count: number) => {
    queue.hidden = count < 2; queue.textContent = count > 1 ? t.queueOf(1, count) : "";
    if (footer) footer.hidden = queue.hidden && !other;
  };
  updateWaiting(state.waiting);
  const tick = () => {
    if (!expired) {
      const now = Date.now(), minutes = minutesLeft(prompt.expiresAt, now);
      if (minutes > 0) { chip.setAttribute("aria-label", t.expires(minutes)); countdown.textContent = clockLeft(prompt.expiresAt, now); }
      else { expired = true; chip.hidden = true; late.replaceChildren(notice("clock", t.expires(0))); }
    }
    if (expired) { if (answer) answer.disabled = true; if (helloAnswer) helloAnswer.disabled = true; }
  };
  tick(); const timer = setInterval(tick, 1000);
  const root = div("scrim"), dialog = h("form", { class: "dialog request", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, novalidate: true, tabindex: "-1", onsubmit: (event: Event) => event.preventDefault() });
  root.append(dialog);
  // In the request window the card tells the window how tall it is, so the window is exactly as tall as the card.
  let reported = 0;
  const report = () => {
    if (!inWindow || !dialog.isConnected) return;
    const height = Math.min(4000, Math.ceil(dialog.getBoundingClientRect().height));
    if (height > 0 && height !== reported) { reported = height; void bridge.fitRequest({ id: prompt.id, height }); }
  };
  const observer = inWindow && typeof ResizeObserver !== "undefined" ? new ResizeObserver(report) : undefined; observer?.observe(dialog);
  function build(first?: string) {
    // Windows Hello is only offered while it is set up; a failure that says it is not set up takes it away for the session.
    const canHello = state.hello && !flow.helloOff; if (!canHello) hello = false;
    const password = unlock !== undefined || !hello ? field({ name: "password", placeholder: t.masterPassword, mono: true, secret: true, reveal: true, autocomplete: "current-password", t }) : undefined;
    password?.input.setAttribute("aria-label", t.masterPassword);
    const slot = div("slot", ...first ? [notice("circleAlert", first, "error")] : []), waiting = div("slot");
    const head = div("rhead", div("rtile", icon(GLYPH[prompt.kind], 20)), div("rtitles", heading(title, 18, titleId), h("p", { class: "rwho selectable" }, subtitle)),
      div("rchips", chip));
    let body: Node | null = null;
    if (run) {
      const { shown, hidden } = commandsShown(run.commands, limit);
      // Only a project that is missing or named twice is said under the commands.
      const lines = run.problem ? [notice("circleAlert", run.problem === "missing" ? t.runMissing(visible(run.project)) : t.runAmbiguous(visible(run.project)), "error")] : [];
      // The folder the commands run in heads their box on a band of its own, in the interface font, so it does not read as one more command. A path too long
      // for the card loses its first folders to "…"; the last folder stays whole and the full path is in the tooltip.
      const path = visiblePath(run.cwd), cuts = run.cwd === path ? pathCuts(path) : [path], where = h("span", {}, path);
      const folder = h("div", { class: "rfolder selectable", role: "note", title: path, "aria-label": t.runFolder(path) }, icon("folder", 14), where);
      const fit = () => { for (const cut of cuts) { where.textContent = cut; if (where.scrollWidth <= where.clientWidth) return; } };
      fitFolder?.disconnect(); fitFolder = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : undefined; fitFolder?.observe(folder);
      body = div("rbody", div("runbox", folder, div("commands", ...shown.map(argv => h("div", { class: "command selectable" }, commandLine(argv))),
        hidden > 0 ? h("button", { class: "more", type: "button", onclick: () => { limit = Infinity; build(); } }, t.moreCommands(hidden)) : null)), ...lines.length ? [div("lines", ...lines)] : []);
    } else if (key) body = h("p", { class: "rtext" }, t.keyNote(name));
    else if (!unlock) body = h("p", { class: "rtext" }, t.permissionNote);
    const canAnswer = () => !expired && (!run || limit >= run.commands.length);
    answer = button(run ? t.approve : unlock ? t.unlock : t.allow, { primary: true, large: true, type: "submit", disabled: !canAnswer(), glyph: hello && !unlock ? "fingerprint" : undefined });
    const failure = (code: string) => reason(t, code, { locked: hello ? t.helloFailed : t.passwordWrong, expired: t.requestExpired, not_pending: t.requestAnswered, not_found: t.requestAnswered, unavailable: hello ? t.helloUnavailable : t.unavailable });
    const refuse = button(run ? t.reject : unlock ? t.cancel : t.deny, { large: true, onclick: async () => {
      const result = await busy(dialog, () => bridge.dismissPrompt({ id: prompt.id }));
      tick();
      if (!result.ok) slot.replaceChildren(notice("circleAlert", failure(result.code), "error")); await view.sync();
    } });
    const askHello = async () => {
      tick(); if (expired || dialog.hasAttribute("aria-busy")) return;
      slot.replaceChildren(); waiting.replaceChildren(notice("info", t.helloBody));
      const result = await busy(dialog, () => bridge.unlockWithHello({ id: prompt.id }));
      waiting.replaceChildren(); tick();
      if (!result.ok) { const missing = result.code === "unavailable" || result.code === "not_found"; if (missing) flow.helloOff = true; build(missing ? t.helloUnavailable : t.helloFailed); }
      await view.sync();
    };
    // The other way to confirm: for a run, a permission or a key, Windows Hello or the master password; for an unlock, Windows Hello and the recovery key.
    helloAnswer = unlock && canHello ? h("button", { class: "link", type: "button", disabled: expired, onclick: () => { void askHello(); } }, t.hello) : undefined;
    other = unlock
      ? div("rlinks", helloAnswer, link(t.useRecovery, () => { flow.unlock = "recovery"; flow.note = undefined; void bridge.openVault().then(() => view.sync()); }))
      : canHello ? link(hello ? t.usePassword : t.useHello, () => { hello = !hello; build(); }) : null;
    footer = div("rfoot", queue, other ? div("rlinks", other) : null); footer.hidden = queue.hidden && !other;
    const parts: (Node | null | undefined)[] = [head, body, password?.root, late, waiting, slot, div("answers", refuse, answer), footer];
    dialog.replaceChildren(...parts.filter((part): part is Node => !!part));
    dialog.onsubmit = async event => {
      event.preventDefault(); tick();
      if (!canAnswer() || dialog.hasAttribute("aria-busy")) return;
      slot.replaceChildren(); password?.error();
      if (unlock) { if (password) await attemptUnlock(dialog, t, password, slot, prompt.id); tick(); return; }
      const typed = password?.input.value;
      if (password && !typed) { password.input.focus(); return; }
      if (hello) waiting.replaceChildren(notice("info", t.helloBody));
      const result = await busy(dialog, () => run
        ? hello ? bridge.approveRunWithHello({ id: prompt.id }) : bridge.approveRun({ id: prompt.id, password: typed! })
        : key ? hello ? bridge.keyApproveWithHello({ id: prompt.id }) : bridge.keyApprove({ id: prompt.id, password: typed! })
        : hello ? bridge.allowImportWithHello({ id: prompt.id }) : bridge.allowImport({ id: prompt.id, password: typed! }));
      waiting.replaceChildren(); tick();
      if (!result.ok) {
        // Windows Hello that cannot be used is not offered again; the card goes on with the master password.
        if (result.code === "unavailable" && hello) { flow.helloOff = true; hello = false; build(t.helloUnavailable); await view.sync(); return; }
        const text = failure(result.code);
        if (password && result.code === "locked") password.error(text); else slot.replaceChildren(notice("circleAlert", text, "error"));
        password?.input.focus();
      }
      await view.sync();
    };
    queueMicrotask(() => { (password ? password.input : dialog).focus(); report(); });
  }
  build();
  return { root, updateWaiting, dispose() { clearInterval(timer); observer?.disconnect(); fitFolder?.disconnect(); } };
}
