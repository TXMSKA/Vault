import type { AppState } from "../shared/api.js";
import { createDial, keyhole } from "./dial.ts";
import type { Dial } from "./dial.ts";
import { div, h } from "./dom.ts";
import type { Child } from "./dom.ts";
import { icon } from "./icons.ts";
import { busy, button, centred, field, heading, lead, notice, reason } from "./parts.ts";
import type { Field } from "./parts.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";
import { visible } from "./text.ts";

/** Waits for Windows Hello over this window. The answer of one the person cancelled is ignored. */
async function askHello() {
  const turn = ++flow.hello;
  go(() => { flow.unlock = "hello"; flow.note = undefined; });
  const result = await bridge.unlockWithHello();
  if (turn !== flow.hello) return;
  // An open vault leaves this screen as it is, to play its opening; one that stayed locked goes back to the field.
  if (result.ok) { await view.sync(); if (flow.unlock === "hello") go(() => { flow.unlock = "locked"; }); return; }
  const missing = result.code === "unavailable" || result.code === "not_found";
  go(() => { flow.unlock = "locked"; flow.note = missing ? "hello_unavailable" : "hello_failed"; if (missing) flow.helloOff = true; });
  await view.sync();
}

/** Types the master password against the service. A wrong one is said under the field; the window follows what the service answers. */
export async function attemptUnlock(root: HTMLElement, t: Context["t"], password: Field, slot: HTMLElement, id?: string, refused?: () => void) {
  const typed = password.input.value; password.error(); slot.replaceChildren(); flow.note = undefined;
  if (!typed) { password.input.focus(); return; }
  const result = await busy(root, () => bridge.unlock({ password: typed, ...id ? { id } : {} }));
  if (result.ok) { password.input.value = ""; await view.sync(); return; }
  password.error(result.code === "locked" ? t.lockedError : reason(t, result.code)); password.input.focus(); password.input.select(); if (result.code === "locked") refused?.(); await view.sync();
}

/** The locked screen and the wait for Windows Hello are one screen going on: the dial, its pointer and the keyhole, and what is asked in the middle. */
function dialView(dial: Dial, ...children: Child[]): HTMLElement {
  return div("view dialview", ...dial.nodes as HTMLElement[], div("dialscroll", h("form", { class: "dialcard", novalidate: true, onsubmit: (event: Event) => event.preventDefault() }, keyhole() as unknown as HTMLElement, ...children)));
}
const quiet = (control: HTMLButtonElement) => { control.classList.add("quiet"); return control; };

/** An unlock prompt names the app that asks, by its registered name and id. */
export function locked({ state, t }: Context): HTMLElement {
  const unlock = h("button", { class: "dialgo", type: "submit", "aria-label": t.unlock, title: t.unlock }, icon("arrowRight", 18));
  const password = field({ name: "password", placeholder: t.masterPassword, mono: true, secret: true, reveal: true, autocomplete: "current-password", t, trail: [unlock] });
  password.input.setAttribute("aria-label", t.masterPassword);
  const slot = div("slot");
  if (flow.note) slot.replaceChildren(notice("circleAlert", flow.note === "hello_unavailable" ? t.helloUnavailable : t.helloFailed, "error"));
  const hello = state.hello && !flow.helloOff ? quiet(button(t.hello, { glyph: "fingerprint", onclick: () => { void askHello(); } })) : undefined;
  const dial = createDial(), title = heading(t.lockedTitle, 22), typing = div("fg", password.root, slot);
  title.classList.add("sr");
  const root = dialView(dial, title, typing, hello);
  /** The app that asks comes and goes in place: what is being typed, its focus and a refusal are the same person's at the same field, and stay. */
  let shown: string | undefined, asked: HTMLElement | undefined, cancel: HTMLElement | undefined;
  function ask(prompt: AppState["prompt"]) {
    const asking = prompt?.kind === "unlock" ? prompt : undefined; if (asking?.id === shown) return;
    const held = !!cancel && document.activeElement === cancel;
    asked?.remove(); cancel?.remove(); shown = asking?.id;
    if (asking) {
      asked = div("asking", h("p", { class: "selectable" }, t.lockedAsks(visible(asking.app.name), visible(asking.app.id))), asking.reason !== null && h("p", { class: "reason selectable" }, t.lockedReason(visible(asking.reason))));
      cancel = quiet(button(t.cancel, { onclick: () => { void bridge.dismissPrompt({ id: asking.id }).then(() => view.sync()); } }));
      typing.after(asked); (hello ?? asked).after(cancel);
    }
    if (held) password.input.focus();
  }
  ask(state.prompt); view.watch(next => ask(next.prompt));
  // Only the length leaves the field.
  password.input.addEventListener("input", () => { dial.typed(password.input.value.length); });
  root.querySelector("form")!.addEventListener("submit", () => { void attemptUnlock(root, t, password, slot, undefined, () => dial.refused()); });
  queueMicrotask(() => password.input.focus());
  return root;
}

/** Windows Hello draws its own Security window over this one. */
export function helloWaiting({ t }: Context): HTMLElement {
  const cancel = quiet(button(t.cancel, { onclick: () => { flow.hello++; go(() => { flow.unlock = "locked"; }); } }));
  queueMicrotask(() => cancel.focus());
  return dialView(createDial(), heading(t.helloTitle, 20), h("p", { class: "dialnote" }, t.helloBody), cancel);
}

/** The recovery key and a new master password; a new recovery key follows. */
export function recoveryUnlock({ t }: Context): HTMLElement {
  const key = field({ label: t.recoveryKey, name: "recovery", mono: true, autocomplete: "off", t });
  const password = field({ label: t.newPassword, name: "new-password", mono: true, secret: true, reveal: true, hint: t.passwordRange, autocomplete: "new-password", t });
  const repeat = field({ label: t.repeatIt, name: "repeat", mono: true, secret: true, autocomplete: "new-password", t });
  const failure = div("slot");
  const root = centred(420, div("heads", heading(t.recoveryUnlockTitle, 22), lead(t.recoveryUnlockBody)), key.root, password.root, repeat.root, notice("info", t.recoveryUnlockNotice), failure,
    div("actions", button(t.back, { onclick: () => go(() => { flow.unlock = "locked"; }) }), div("fill"), button(t.unlock, { primary: true, type: "submit" })));
  root.querySelector("form")!.addEventListener("submit", async () => {
    const typed = key.input.value.trim(), first = password.input.value;
    key.error(); password.error(); repeat.error(); failure.replaceChildren();
    if (!typed) { key.input.focus(); return; }
    if (first.length < 15 || first.length > 128) { password.error(t.passwordShort); password.input.focus(); return; }
    if (first !== repeat.input.value) { repeat.error(t.passwordMismatch); repeat.input.focus(); return; }
    const result = await busy(root, () => bridge.recover({ recovery: typed, password: first }));
    if (!result.ok) {
      if (result.code === "locked") key.error(t.recoveryWrong); else failure.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
      key.input.focus(); await view.sync(); return;
    }
    key.input.value = ""; password.input.value = ""; repeat.input.value = "";
    go(() => { flow.setup = { recovery: result.recovery, restored: true }; flow.unlock = "locked"; }); await view.sync();
  });
  queueMicrotask(() => key.input.focus());
  return root;
}
