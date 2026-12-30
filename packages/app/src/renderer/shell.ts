import { div, h } from "./dom.ts";
import { house } from "./house-words.ts";
import { appIcon, icon, mark } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { button, heading } from "./parts.ts";
import { withoutBuild } from "./text.ts";
import { bridge } from "./ui.ts";
import type { Context } from "./ui.ts";

/** Puts the back arrow where the app's icon is, while one column shows only an open entry, form or category; with nothing to go back to the icon returns. */
export function setBack(bar: ParentNode, label: string, go?: () => void): void {
  const slot = bar.querySelector(".v-appslot"); if (!slot) return;
  slot.replaceChildren(go ? h("button", { class: "v-back", type: "button", "aria-label": label, title: label, onclick: () => { go(); } }, icon("arrowLeft", 18)) : appIcon(20));
}
/** The title bar: the icon or the way back, the name, the update that waits and the window's buttons. */
export function titleBar({ state, t }: Context): HTMLElement {
  const words = house(state.language);
  const control = (glyph: IconName, size: number, label: string, action: () => Promise<void>, className = "") => h("button", { class: `wc ${className}`, type: "button", "aria-label": label, title: label, onclick: () => { void action(); } }, icon(glyph, size));
  const version = withoutBuild(state.update ?? ""), update = version ? `${t.menuUpdate} ${version}` : t.menuUpdate;
  return h("header", { class: "titlebar" },
    h("span", { class: "v-appslot" }, appIcon(20)), h("span", { class: "name" }, "Vault"), div("fill"),
    state.update !== null && div("tools", h("button", { class: "v-update", type: "button", "aria-label": update, title: `${update}. ${words.updateReady(version)}`, onclick: () => { void bridge.installUpdate(); } }, icon("circleArrowUp", 16))),
    div("controls", control("minus", 14, t.minimize, bridge.minimize), !state.requestWindow && control("square", 12, state.maximized ? t.restore : t.maximize, bridge.toggleMaximize), control("x", 14, t.close, bridge.close, "close")));
}

/** Before the first answer of the service: only the mark. */
export const starting = (): HTMLElement => div("view", mark(40, "soft"));

/** Vault cannot be reached: the service did not start, or Vault is not installed. */
export function outOfReach({ state, t }: Context, retry: () => void): HTMLElement {
  return div("view", div("card w360 center", div("heads center", heading(t.outTitle, 20), h("p", { class: "ui14" }, state.problem === "not_installed" ? t.notInstalledBody : t.outBody)), button(t.tryAgain, { primary: true, onclick: retry })));
}
