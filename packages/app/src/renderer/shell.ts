import type { AccountView, LocalView } from "../shared/api.js";
import { accountMenuContent } from "./account.ts";
import { div, h } from "./dom.ts";
import { openErase } from "./erase.ts";
import { appIcon, icon, mark } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { copyPanel } from "./generator-panel.ts";
import { closePopovers, openMenu, openPopover, opened } from "./menu.ts";
import type { MenuItem } from "./menu.ts";
import { button, heading } from "./parts.ts";
import { openImport } from "./import.ts";
import { openSettings } from "./settings.ts";
import { withoutBuild } from "./text.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";

type MenuMode = "open" | "locked" | "none";

/**
 * Updates checks in place. A downloaded update takes its slot and remains reachable from the locked vault.
 */
function mainMenu({ state, t }: Context, mode: MenuMode, generator: () => void): MenuItem[] {
  const waiting = state.update !== null;
  const install: MenuItem = { label: t.menuUpdate, glyph: "circleArrowUp", brass: true, hint: withoutBuild(state.update ?? "") || undefined, run: () => { void bridge.installUpdate(); } };
  if (mode === "none") return [install];
  if (mode === "locked") {
    return [
      ...waiting ? [install, "rule" as const] : [],
      { label: t.useRecovery, glyph: "keyRound", run: () => go(() => { flow.unlock = "recovery"; flow.note = undefined; }) },
      { label: t.erase, glyph: "trash2", danger: true, run: () => openErase("locked") },
    ];
  }
  let checking = false;
  const check: MenuItem = { label: t.menuUpdates, glyph: "circleArrowUp", hint: withoutBuild(state.version) || undefined, stay: true, run: answer => {
    if (checking) return;
    checking = true; answer(t.updateChecking);
    void bridge.checkUpdate().then(result => result.ok ? (result.found ? t.updateDownloading : t.updateCurrent) : t.updateNone, () => t.updateNone).then(text => { checking = false; answer(text); });
  } };
  const identity = div("account-menu-slot", accountMenuContent(t, undefined, undefined, state.language));
  let account: AccountView | undefined, local: LocalView | undefined, failed = false;
  const draw = () => { if (identity.isConnected) identity.replaceChildren(accountMenuContent(t, account, local, state.language, failed)); };
  void bridge.accountStatus().catch(() => ({ ok: false as const })).then(result => {
    failed = !result.ok;
    if (result.ok) account = result.account;
    draw();
  });
  void bridge.localStatus().then(result => { if (result.ok) { local = result.local; draw(); } }, () => undefined);
  return [
    { label: t.accountTitle, content: identity, className: "account-menu-item", run: openSettings },
    "rule",
    { label: t.menuGenerator, glyph: "wandSparkles", run: generator },
    { label: t.menuImport, glyph: "download", run: () => { openImport(); } },
    { label: t.menuSettings, glyph: "settings2", run: openSettings },
    "rule",
    waiting ? install : check,
    { label: t.lock, glyph: "lock", run: () => { void bridge.lock(); } },
  ];
}
/** The title bar shows the actions for the current screen and marks a downloaded update with a dot. */
export function titleBar(context: Context, mode: MenuMode): HTMLElement {
  const { state, t } = context, waiting = state.update !== null;
  const control = (glyph: IconName, size: number, label: string, action: () => Promise<void>, className = "") => h("button", { class: `wc ${className}`, type: "button", "aria-label": label, title: label, onclick: () => { void action(); } }, icon(glyph, size));
  const name = waiting ? t.menuUpdateReady : t.menu;
  const menuButton = h("button", { class: `tool icon-only${waiting ? " has-update" : ""}`, type: "button", "aria-label": name, title: name, "aria-haspopup": "menu", "aria-expanded": "false" }, icon("ellipsis", 16));
  // The generator opens under the same button, which gets the focus back when it closes.
  const generator = () => {
    const panel = copyPanel(t);
    openPopover(menuButton, panel.root, { width: 340, align: "right", label: t.generate, onclose: panel.dispose }); panel.focus();
  };
  menuButton.addEventListener("click", () => {
    if (opened(menuButton)) { closePopovers(); return; }
    openMenu(menuButton, mainMenu(context, mode, generator), { width: mode === "locked" && !waiting ? 180 : 264, align: "right", label: t.menu, flush: true });
  });
  return h("header", { class: "titlebar" },
    appIcon(20), h("span", { class: "name" }, "Vault"), div("fill"),
    (mode !== "none" || waiting) && div("tools", menuButton),
    div("controls", control("minus", 14, t.minimize, bridge.minimize), !state.requestWindow && control("square", 12, state.maximized ? t.restore : t.maximize, bridge.toggleMaximize), control("x", 14, t.close, bridge.close, "close")));
}

/** Before the first answer of the service: only the mark. */
export const starting = (): HTMLElement => div("view", mark(40, "soft"));

/** Vault cannot be reached: the service did not start, or Vault is not installed. */
export function outOfReach({ state, t }: Context, retry: () => void): HTMLElement {
  return div("view", div("card w360 center", div("heads center", heading(t.outTitle, 20), h("p", { class: "ui14" }, state.problem === "not_installed" ? t.notInstalledBody : t.outBody)), button(t.tryAgain, { primary: true, onclick: retry })));
}
