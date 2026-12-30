import { h, div } from "./dom.ts";
import { house } from "./house-words.ts";
import { icon } from "./icons.ts";
import { openMenu } from "./menu.ts";
import { customTime } from "./times.ts";
import { view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** What the row says for a choice: "once" sends none. */
function words({ t, state }: Context, allow: string | undefined): string {
  if (!allow) return t.allowOnce;
  if (allow === "always") return t.allowAlways;
  if (allow === "all:restart") return t.allowRestart;
  return t.allowFor(house(state.language).timeOf(Number(allow.slice(4))));
}
/**
 * How long the answer to the request on screen lasts, over its buttons: once, this same request from now on, or everything for a while. Anything but once takes a
 * proof given with the answer, which the card asks for again.
 */
export function allowRow(context: Context, allow: string | undefined, minutes: number, pick: (allow: string | undefined) => void): HTMLElement {
  const { t, state } = context, value = h("span", {}, words(context, allow));
  const select = h("button", { class: "allowsel", type: "button", "aria-haspopup": "menu", "aria-label": `${t.allowLabel}: ${words(context, allow)}` }, value, icon("chevronDown", 14));
  select.addEventListener("click", () => {
    const item = (next: string | undefined, label = words(context, next)) => ({ label, on: allow === next, run: () => pick(next) });
    const offered = `all:${minutes}`, custom = !!allow && allow.startsWith("all:") && allow !== offered && allow !== "all:restart";
    openMenu(select, [item(undefined), item("always"), item(offered), item("all:restart"),
      { label: t.allowCustom, on: custom, run: () => { void customTime({ t, state: view.state?.() ?? state }, t.allowCustom, house(state.language).during, custom ? Number(allow!.slice(4)) : minutes).then(next => { if (next !== undefined) pick(`all:${next}`); }); } }],
      { width: 232, align: "right", label: t.allowLabel, choose: true });
  });
  return div("allowrow", h("b", {}, t.allowLabel), select);
}
