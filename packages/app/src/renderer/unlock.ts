import type { AppState } from "../shared/api.js";
import { createDial, keyhole } from "./dial.ts";
import type { Dial } from "./dial.ts";
import { div, h } from "./dom.ts";
import type { Child } from "./dom.ts";
import { icon } from "./icons.ts";
import { busy, button, field, heading, notice, reason } from "./parts.ts";
import type { Field } from "./parts.ts";
import { house } from "./house-words.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";
import { visible } from "./text.ts";

/** What the locked screen says under its field when it is drawn again after a wait that ended without opening Vault. */
let said: "no_answer" | "unlock_wait" | undefined;
/** The wait on screen was asked by the window itself, as the person last unlocked: it offers the password by name. */
let asked = false;

/** Waits for Windows Hello over this window. The answer of one the person left is ignored. */
async function askHello(alone = false) {
  const turn = ++flow.hello; asked = alone; said = undefined;
  go(() => { flow.unlock = "hello"; flow.note = undefined; });
  const result = await bridge.unlockWithHello();
  if (turn !== flow.hello) return;
  // An open vault leaves this screen as it is, to play its opening; one that stayed locked goes back to the field.
  if (result.ok) { await view.sync(); if (flow.unlock === "hello") go(() => { flow.unlock = "locked"; }); return; }
  const missing = result.code === "unavailable" || result.code === "not_found";
  go(() => {
    flow.unlock = "locked";
    if (result.code === "no_answer" || result.code === "unlock_wait") said = result.code;
    else if (result.code !== "cancelled" && result.code !== "locked") flow.note = missing ? "hello_unavailable" : "hello_failed";
    if (missing) flow.helloOff = true;
  });
  await view.sync();
}

/** Types the master password against the service. A wrong one is said under the field; the window follows what the service answers. */
export async function attemptUnlock(root: HTMLElement, t: Context["t"], password: Field, slot: HTMLElement, id?: string, refused?: () => void) {
  const typed = password.input.value; password.error(); slot.replaceChildren(); flow.note = undefined;
  if (!typed) { password.input.focus(); return; }
  const result = await busy(root, () => bridge.unlock({ password: typed, ...id ? { id } : {} }));
  if (result.ok) { password.input.value = ""; await view.sync(); return; }
  password.error(result.code === "locked" ? t.lockedError : reason(t, result.code, { unlock_wait: t.unlockInProgress })); password.input.focus(); password.input.select(); if (result.code === "locked") refused?.(); await view.sync();
}

/** The locked screen and the wait for Windows Hello are one screen going on: the dial, its pointer and the keyhole, and what is asked in the middle. */
function dialView(dial: Dial, ...children: Child[]): HTMLElement {
  return div("view dialview", ...dial.nodes as HTMLElement[], div("dialscroll", h("form", { class: "dialcard", novalidate: true, onsubmit: (event: Event) => event.preventDefault() }, keyhole() as unknown as HTMLElement, ...children)));
}
const quiet = (control: HTMLButtonElement) => { control.classList.add("quiet"); return control; };

/** The locked screen: the field, the other ways in side by side, and the recovery key under them. A program that waits is named above the field. */
export function locked({ state, t }: Context): HTMLElement {
  const unlock = h("button", { class: "dialgo", type: "submit", "aria-label": t.unlock, title: t.unlock }, icon("arrowRight", 18));
  const password = field({ name: "password", placeholder: t.masterPassword, mono: true, secret: true, reveal: true, autocomplete: "current-password", t, trail: [unlock] });
  password.input.setAttribute("aria-label", t.masterPassword);
  // The line under the field is there empty too, so that what is said in it moves nothing below.
  const slot = div("slot lerr");
  const say = (text: string) => slot.replaceChildren(notice("circleAlert", text, "error"));
  if (flow.note) say(flow.note === "hello_unavailable" ? t.helloUnavailable : t.helloFailed);
  else if (said) say(said === "no_answer" ? t.helloNoAnswer : t.unlockInProgress);
  said = undefined;
  const dial = createDial(), title = heading(t.lockedTitle, 22), typing = div("fg", password.root, slot), ways = div("lkb");
  title.classList.add("sr");
  // The recovery key is offered after a wrong password, and whenever the password is the only other way in; at rest it is not on screen.
  const recover = h("button", { class: "recover", type: "button", onclick: () => go(() => { flow.unlock = "recovery"; flow.note = undefined; }) }, t.recoveryKeyUse);
  let failed = false, others = false;
  const offerRecovery = () => { recover.hidden = !failed && others; recover.classList.toggle("gold", failed); };
  // The way out of a program's ask is the quiet last line, under every way in.
  const last = div("asklast");
  // Closed to view: what is being approved in advance is said with its way to stop it, and Vault can be locked for good.
  const standing = div("standing");
  const root = dialView(dial, title, typing, ways, recover, standing, last);
  let held: string | undefined;
  function paintStanding(next: AppState) {
    const all = next.approveAll, key = `${all?.until}|${!!next.serving}`;
    if (key === held) return;
    held = key;
    const words = house(next.language);
    const until = all && (all.until === null ? words.allowUntilRestart : words.allowUntil(new Date(all.until).toLocaleTimeString(next.language, { hour: "2-digit", minute: "2-digit" })));
    standing.replaceChildren(...until ? [div("allowing", h("span", {}, until), h("button", { class: "link", type: "button", onclick: () => { void bridge.stopAllowAll().then(() => view.sync()); } }, words.stopAllow))] : [],
      ...next.serving ? [quiet(button(t.lockForGood, { glyph: "lock", onclick: () => { void bridge.lock().then(() => view.sync()); } }))] : []);
    standing.hidden = !all && !next.serving;
  }
  let drawn: string | undefined;
  /** Windows Hello and the phone, each only when it can be used; while the phones are asked, the wait and its way out take their place. */
  function paintWays(next: AppState) {
    const hello = next.hello && !flow.helloOff, phone = !!next.phoneUnlock, waiting = !!next.phoneWait, key = `${hello}|${phone}|${waiting}`;
    others = hello || phone || waiting; offerRecovery();
    if (key === drawn) return;
    const held = ways.contains(document.activeElement); drawn = key;
    const stop = waiting ? button(t.cancel, { onclick: () => { void bridge.stopPhoneUnlock().then(() => view.sync()); } }) : undefined;
    ways.replaceChildren(...stop ? [div("tel", h("span", { class: "spin", "aria-hidden": "true" }), h("span", { role: "status" }, t.phoneWaiting)), stop] : [
      ...hello ? [button(t.hello, { glyph: "fingerprint", onclick: () => { void askHello(); } })] : [],
      ...phone ? [button(t.phone, { glyph: "smartphone", onclick: () => { void askPhone(); } })] : [],
    ]);
    ways.hidden = !waiting && !hello && !phone;
    if (held) (stop ?? password.input).focus();
  }
  async function askPhone() {
    slot.replaceChildren(); dial.typed(password.input.value.length);
    // The wait is on screen at once; the state that says so follows and draws the same.
    ways.querySelector<HTMLElement>(":scope > .btn:last-child")?.setAttribute("aria-busy", "true");
    const result = await bridge.unlockWithPhone();
    if (result.ok) { await view.sync(); return; }
    if (result.code !== "cancelled") say(result.code === "phone_rejected" ? t.phoneRejected : result.code === "phone_expired" ? t.phoneExpired : reason(t, result.code));
    await view.sync();
  }
  /** The app that asks comes and goes in place: what is being typed, its focus and a refusal are the same person's at the same field, and stay. */
  let shown: string | undefined, block: HTMLElement | undefined;
  function ask(next: AppState) {
    const asking = next.prompt?.kind === "unlock" ? next.prompt : undefined, key = asking ? `${asking.id}|${!!next.phoneUnlock}` : undefined; if (key === shown) return;
    const held = !!block && (block.contains(document.activeElement) || last.contains(document.activeElement));
    block?.remove(); block = undefined; shown = key; last.replaceChildren(); last.hidden = !asking;
    if (asking) {
      const cancel = quiet(button(t.cancel, { onclick: () => { void bridge.dismissPrompt({ id: asking.id }).then(() => view.sync()); } }));
      // Who and what, without the id: the whole line with it is one hover away.
      const name = visible(asking.app.name);
      block = div("asking", h("p", { class: "selectable", title: t.lockedAsks(name, visible(asking.app.id)) }, t.programAsks(name)), asking.reason !== null && h("p", { class: "reason selectable" }, t.lockedReason(visible(asking.reason))),
        asking.wants ? h("p", { class: "reason selectable" }, `${t.apiKey}: ${visible(asking.wants)}`) : null, next.phoneUnlock ? h("p", { class: "also" }, t.alsoPhone) : null);
      typing.before(block); last.replaceChildren(cancel);
    }
    if (held) password.input.focus();
  }
  paintWays(state); ask(state); paintStanding(state);
  let auto = false;
  const alone = (next: AppState) => { if (next.askHello && !auto && next.hello && !flow.helloOff) { auto = true; queueMicrotask(() => { void askHello(true); }); } };
  view.watch(next => { paintWays(next); ask(next); paintStanding(next); alone(next); });
  // Only the length leaves the field.
  password.input.addEventListener("input", () => { dial.typed(password.input.value.length); });
  root.querySelector("form")!.addEventListener("submit", () => { void attemptUnlock(root, t, password, slot, undefined, () => { dial.refused(); failed = true; offerRecovery(); }); });
  queueMicrotask(() => password.input.focus());
  alone(state);
  return root;
}

/** Windows Hello draws its own Security window over this one. What arrives meanwhile waits behind, and is said here without taking the screen. */
export function helloWaiting({ state, t }: Context): HTMLElement {
  const cancel = quiet(button(asked ? t.usePassword : t.cancel, { onclick: () => { flow.hello++; void bridge.stopHello(); go(() => { flow.unlock = "locked"; }); } }));
  const behind = h("p", { class: "dialnote behind", role: "status" });
  const paint = (next: AppState) => { const held = next.helloWait?.held ?? 0; behind.textContent = held ? t.heldRequests(held) : ""; };
  paint(state); view.watch(paint);
  queueMicrotask(() => cancel.focus());
  return dialView(createDial(), heading(t.helloTitle, 20), h("p", { class: "dialnote" }, t.helloBody), cancel, behind);
}
