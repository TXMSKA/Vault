import type { AppState, Result, SettingsProof } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { house } from "./house-words.ts";
import { icon } from "./icons.ts";
import { closePopovers, openMenu, opened } from "./menu.ts";
import { dialogBox } from "./overlays.ts";
import { busy, button, field, notice, reason } from "./parts.ts";
import { view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** A time a select offers: minutes, "computer" (the same as the device) or null (never). */
export type Time = number | "computer" | null;
/** The longest time the service takes, a day. */
export const LONGEST = 1440;

/** The words of a time in a select. */
export function timeWords(state: AppState, value: Time): string {
  const words = house(state.language);
  return value === null ? words.never : value === "computer" ? words.asDevice : value === 0 ? words.everyTime : words.every(words.timeOf(value));
}
/** A number and its unit, from one minute to a day; `minutes` answers nothing while the number is not in that range. */
function span({ state }: Context, initial: number) {
  const words = house(state.language), hours = initial >= 60 && initial % 60 === 0;
  const number = h("input", { type: "text", inputmode: "numeric", name: "amount", autocomplete: "off", "aria-label": words.customTitle, value: String(hours ? initial / 60 : initial) });
  const unit = h("select", { class: "v-unit", name: "unit", "aria-label": words.unitMinutes }, h("option", { value: "1" }, words.unitMinutes), h("option", { value: "60" }, words.unitHours));
  unit.value = hours ? "60" : "1";
  return { root: div("v-span", div("input", number), unit), number, minutes(): number | undefined { const total = Number(number.value.trim()) * Number(unit.value); return /^\d+$/.test(number.value.trim()) && total >= 1 && total <= LONGEST ? total : undefined; } };
}
/**
 * The dialog that asks for the proof of a looser setting: the master password, or Windows Hello where it can be used. `send` is told the proof and answers what the
 * service says; the field is wiped as soon as it has been sent. Answers true when the service took it.
 */
export function proofDialog(context: Context, options: { title: string; subtitle?: string; warning?: string; yes: string; hello?: boolean; extra?: HTMLElement; valid?(): boolean; send(proof: SettingsProof): Promise<Result> }): Promise<boolean> {
  const { t, state } = context, words = house(state.language);
  return new Promise(done => {
    const password = field({ label: t.masterPassword, name: "password", mono: true, secret: true, reveal: true, autocomplete: "current-password", t }), slot = div("slot");
    let working = false;
    const finish = (answer: boolean) => { password.input.value = ""; view.modal(undefined); done(answer); };
    const send = async (proof: SettingsProof) => {
      if (working) return; working = true; password.error(); slot.replaceChildren();
      const result = await busy(dialog, () => options.send(proof).catch(() => ({ ok: false as const, code: "unavailable" })));
      working = false; password.input.value = "";
      if (result.ok) { finish(true); await view.sync().catch(() => undefined); return; }
      password.input.focus();
      if (result.code === "wrong_password" || result.code === "locked") password.error(t.passwordWrong);
      else if (result.code !== "cancelled") slot.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
    };
    const hello = options.hello !== false && state.hello ? button(words.withHello, { glyph: "fingerprint", label: words.withHello, onclick: () => { if (!options.valid || options.valid()) void send({ hello: true }); } }) : null;
    const { root, dialog } = dialogBox({ title: options.title, subtitle: options.subtitle, glyph: "shield", closeLabel: t.close, onescape: () => { if (!working) finish(false); }, onsubmit: () => {
      if (options.valid && !options.valid()) return;
      if (!password.input.value) { password.input.focus(); return; }
      void send({ password: password.input.value });
    } }, [options.extra, options.warning ? div("v-warning", icon("triangleAlert", 16), h("span", { title: options.warning }, options.warning)) : null, password.root, slot],
    [hello, button(t.cancel, { onclick: () => finish(false) }), button(options.yes, { primary: true, type: "submit" })]);
    hello?.classList.add("v-hello");
    // The title and the warning stay in view in the smallest window: what is agreed to is read before the field.
    view.modal(root); queueMicrotask(() => password.input.focus({ preventScroll: true }));
  });
}
/** The dialog of a time of one's own: a number and its unit. Answers the minutes, or nothing when it was closed. */
export function customTime(context: Context, subtitle: string, label: string, initial: number): Promise<number | undefined> {
  const { t, state } = context, words = house(state.language);
  return new Promise(done => {
    const chosen = span(context, initial), slot = div("slot");
    const finish = (answer?: number) => { view.modal(undefined); done(answer); };
    const { root, dialog } = dialogBox({ title: words.customTitle, subtitle, glyph: "clock", closeLabel: t.close, onescape: () => finish(), onsubmit: () => {
      const minutes = chosen.minutes();
      if (minutes === undefined) { slot.replaceChildren(notice("circleAlert", words.customRange, "error")); chosen.number.focus(); return; }
      finish(minutes);
    } }, [h("p", { class: "v-label" }, label), chosen.root, h("p", { class: "hint" }, words.customRange), slot], [button(t.cancel, { onclick: () => finish() }), button(t.save, { primary: true, type: "submit" })]);
    view.modal(root); queueMicrotask(() => { chosen.number.focus(); chosen.number.select(); });
  });
}
/** "Everything" approved in advance: how long, the warning and a proof given now. */
export function allowEverything(context: Context, initial: number, send: (minutes: number, proof: SettingsProof) => Promise<Result>): Promise<boolean> {
  const words = house(context.state.language), chosen = span(context, initial), problem = div("slot");
  return proofDialog(context, { title: words.allowEverything, subtitle: words.onThisDevice, warning: words.allowWarning, yes: words.allowEverything,
    extra: div("v-stack", h("p", { class: "v-label" }, words.during), chosen.root, problem),
    valid: () => { const ok = chosen.minutes() !== undefined; problem.replaceChildren(...ok ? [] : [notice("circleAlert", words.customRange, "error")]); if (!ok) chosen.number.focus(); return ok; },
    send: proof => send(chosen.minutes()!, proof) });
}
/** A select of times: the choices given, "Custom" and, where `never` is given, Never in gold. `set` draws the value it has now. */
export function timeSelect(context: Context, options: { label: string; choices: Time[]; never?: boolean; value(): Time; custom: number; pick(value: Time): void; words?(value: Time): string }) {
  const { state } = context, words = house(state.language), name = options.words ?? ((value: Time) => timeWords(state, value));
  const text = h("span", { class: "grow" }), control = h("button", { class: "select", type: "button", "aria-haspopup": "menu", "aria-expanded": "false" }, text, icon("chevronDown", 16));
  const set = () => { text.textContent = name(options.value()); control.setAttribute("aria-label", `${options.label}: ${text.textContent}`); control.title = text.textContent; };
  control.addEventListener("click", () => {
    if (opened(control)) { closePopovers(); return; }
    const now = options.value();
    openMenu(control, [
      ...options.choices.map(choice => ({ label: name(choice), on: choice === now, run: () => options.pick(choice) })),
      { label: words.custom, on: typeof now === "number" && !options.choices.includes(now), run: () => { void customTime(context, options.label, words.customEvery, typeof now === "number" && now > 0 ? now : options.custom).then(minutes => { if (minutes !== undefined) options.pick(minutes); }); } },
      ...options.never ? [{ label: words.never, brass: true, on: now === null, run: () => options.pick(null) }] : [],
    ], { width: 192, align: "right", choose: true, label: options.label });
  });
  set();
  return { control, set };
}
