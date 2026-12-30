import type { AppState } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { house } from "./house-words.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { session } from "./session.ts";
import { openSettings } from "./settings.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

export type Section = "entries" | "generator" | "settings";
const ORDER: Section[] = ["entries", "generator", "settings"];
/** Where the marker was drawn last, so that it slides from there in the dock of the next screen. */
let marked = 0;

/** What says that every request is being approved, or nothing when it is not. */
export function allowedText(state: AppState): string | undefined {
  if (!state.approveAll) return undefined;
  const words = house(state.language), until = state.approveAll.until;
  return until ? words.allowUntil(new Date(until).toLocaleTimeString(state.language, { hour: "numeric", minute: "2-digit" })) : words.allowUntilRestart;
}
/** The same in the strip of the left column, in words short enough for one line; the narrow column shows only until when. */
export function allowedShort(state: AppState): { lead: string; until: string } {
  const words = house(state.language), until = state.approveAll?.until;
  return { lead: words.allowedLead, until: until ? words.allowedUntil(new Date(until).toLocaleTimeString(state.language, { hour: "numeric", minute: "2-digit" })) : words.allowedRestart };
}
/** The foot of the left column: the three sections and Lock. A form with unsaved changes is asked about before the section changes; Lock locks at once. */
export function dock({ state, t }: Context, section: Section): HTMLElement {
  const words = house(state.language);
  const item = (to: Section, glyph: IconName, label: string) => {
    const button = h("button", { class: "v-dk", type: "button", "aria-label": label, title: label, "aria-current": to === section ? "page" : undefined, onclick: () => {
      if (to === section) return;
      view.guard(() => {
        if (to === "settings") { openSettings(); return; }
        session.page = to === "entries" ? "list" : "generator"; view.redraw();
      });
    } }, icon(glyph, 18), h("span", {}, label));
    if (to === "settings" && state.update !== null) button.append(h("i", { class: "v-dot", "aria-hidden": "true" }));
    return button;
  };
  const marker = h("i", { class: "v-mark", "aria-hidden": "true" }), at = ORDER.indexOf(section);
  marker.style.transform = `translateX(${at * 100}%)`;
  // From where the last one stands now: a section pressed while it still slides goes on from there.
  const old = typeof document.querySelector === "function" ? document.querySelector<HTMLElement>(".v-mark") : null;
  const from = old?.offsetWidth && typeof DOMMatrixReadOnly === "function" ? new DOMMatrixReadOnly(getComputedStyle(old).transform).m41 / old.offsetWidth : marked;
  if (from !== at && typeof marker.animate === "function") marker.animate([{ transform: `translateX(${from * 100}%)` }, { transform: `translateX(${at * 100}%)` }], { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200, easing: "cubic-bezier(.23,1,.32,1)" });
  marked = at;
  const allowed = allowedText(state), lockName = allowed ? `${t.lock}. ${allowed}` : `${t.lock} (Ctrl L)`;
  return div("v-dock",
    h("nav", { class: "v-dockin", "aria-label": words.sections }, marker, item("entries", "layers", words.dockEntries), item("generator", "wandSparkles", words.dockGenerator), item("settings", "settings2", words.dockSettings)),
    h("button", { class: `v-dlock${allowed ? " allowing" : ""}`, type: "button", "aria-label": t.lock, title: lockName, onclick: () => { void bridge.lock(); } }, icon("lock", 18)));
}
