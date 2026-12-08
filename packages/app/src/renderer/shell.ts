import { div, h } from "./dom.ts";
import { appIcon, icon, mark } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { copyPanel } from "./generator-panel.ts";
import { closePopovers, openMenu, openPopover, opened } from "./menu.ts";
import type { MenuItem } from "./menu.ts";
import { button, heading } from "./parts.ts";
import { openImport } from "./import.ts";
import { openSync } from "./sync.ts";
import { session } from "./session.ts";
import { withoutBuild } from "./text.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/**
 * The menu of the board: Generator, Sync, Import and Settings, then Updates and Lock. While a downloaded update waits, Update comes first in brass and Updates is not shown; Updates checks
 * for one and answers in its own row, with the menu still open. A vault that is not open has only the Update row, and only while an update waits.
 */
function mainMenu({ state, t }: Context, open: boolean, generator: () => void): MenuItem[] {
  const waiting = state.update !== null;
  const install: MenuItem = { label: t.menuUpdate, glyph: "circleArrowUp", brass: true, hint: withoutBuild(state.update ?? "") || undefined, run: () => { void bridge.installUpdate(); } };
  if (!open) return [install];
  let checking = false;
  const check: MenuItem = { label: t.menuUpdates, glyph: "circleArrowUp", hint: withoutBuild(state.version) || undefined, stay: true, run: answer => {
    if (checking) return;
    checking = true; answer(t.updateChecking);
    void bridge.checkUpdate().then(result => result.ok ? (result.found ? t.updateDownloading : t.updateCurrent) : t.updateNone, () => t.updateNone).then(text => { checking = false; answer(text); });
  } };
  return [
    ...waiting ? [install, "rule" as const] : [],
    { label: t.menuGenerator, glyph: "wandSparkles", run: generator },
    { label: t.syncTitle, glyph: "refreshCw", run: () => { openSync(); } },
    { label: t.menuImport, glyph: "download", run: () => { openImport(); } },
    { label: t.menuSettings, glyph: "settings2", run: () => { session.page = "settings"; session.mode = "view"; view.redraw(); } },
    "rule",
    ...waiting ? [] : [check],
    { label: t.lock, glyph: "lock", run: () => { void bridge.lock(); } },
  ];
}
/** The title bar: the app mark and name, the menu button while the vault is open (or while a downloaded update waits), with a dot on it while one does, then minimise, maximise and close. */
export function titleBar(context: Context, open: boolean): HTMLElement {
  const { state, t } = context, waiting = state.update !== null;
  const control = (glyph: IconName, size: number, label: string, action: () => Promise<void>, className = "") => h("button", { class: `wc ${className}`, type: "button", "aria-label": label, title: label, onclick: () => { void action(); } }, icon(glyph, size));
  const name = waiting ? t.menuUpdateReady : t.menu;
  const menuButton = h("button", { class: `tool icon-only${waiting ? " has-update" : ""}`, type: "button", "aria-label": name, title: name, "aria-haspopup": "menu", "aria-expanded": "false" }, icon("ellipsis", 16));
  // The generator opens under the same button, which gets the focus back when it closes.
  const generator = () => {
    const panel = copyPanel(t);
    openPopover(menuButton, panel.root, { width: 340, align: "right", label: t.generate, onclose: panel.dispose }); panel.focus();
  };
  menuButton.addEventListener("click", () => { if (opened(menuButton)) { closePopovers(); return; } openMenu(menuButton, mainMenu(context, open, generator), { width: 264, align: "right", label: t.menu, flush: true }); });
  return h("header", { class: "titlebar" },
    appIcon(20), h("span", { class: "name" }, "Vault"), div("fill"),
    (open || waiting) && div("tools", menuButton),
    div("controls", control("minus", 14, t.minimize, bridge.minimize), !state.requestWindow && control("square", 12, state.maximized ? t.restore : t.maximize, bridge.toggleMaximize), control("x", 14, t.close, bridge.close, "close")));
}

/** Before the first answer of the service: only the mark. */
export const starting = (): HTMLElement => div("view", mark(40, "soft"));

/** Vault cannot be reached: the service did not start, or Vault is not installed. */
export function outOfReach({ state, t }: Context, retry: () => void): HTMLElement {
  return div("view", div("card w360 center", div("heads center", heading(t.outTitle, 20), h("p", { class: "ui14" }, state.problem === "not_installed" ? t.notInstalledBody : t.outBody)), button(t.tryAgain, { primary: true, onclick: retry })));
}
