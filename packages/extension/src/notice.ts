// The notice at the top right of the page: drawings 2. Save, update and saved with Undo, one at a time.
import { h, div } from "../../app/src/renderer/dom.ts";
import { icon } from "../../app/src/renderer/icons.ts";
import type { IconName } from "../../app/src/renderer/icons.ts";
import { openMenu, opened, closePopovers } from "../../app/src/renderer/menu.ts";
import { enter } from "../../app/src/renderer/motion.ts";
import { ask, browserLanguage, guard, speak, t } from "./page.ts";

const SAVED_MS = 6000, SHUT = 48;
const token = location.hash.slice(1), root = document.getElementById("notice")!, seen = guard(root);
speak(browserLanguage());

type View = { view: "new" | "changed" | "locked" | "saved"; updated?: boolean; site: string; username: string; title?: string; language: "en" | "es" };
let view: View | undefined, username = "", editing = false, password: string | undefined, problem = "", done = "", working = false, timer: ReturnType<typeof setTimeout> | undefined, held = 0;

const iconButton = (glyph: IconName, label: string, run: (button: HTMLButtonElement) => void, size = 16) => {
  const button: HTMLButtonElement = h("button", { class: "ib2", type: "button", "aria-label": label, title: label, onclick: seen.press(() => run(button)) }, icon(glyph, size));
  return button;
};
const close = () => { void ask("notice-close", { token }); };
async function save(edit = false) {
  if (working) return;
  working = true; password = undefined; problem = ""; draw();
  const answer = await ask("notice-save", { token, ...editing || username !== view!.username ? { username } : {}, ...edit ? { edit: true } : {} });
  working = false;
  if (answer.error) { problem = t("failed"); draw(); return; }
  if (answer.done === "saved" || answer.done === "updated") view = { ...view!, view: "saved", updated: answer.done === "updated" };
  else if (answer.done === "same") { done = t("already"); }
  draw();
}
function options(anchor: HTMLElement) {
  if (opened(anchor)) { closePopovers(); return; }
  // The menu lies over the card, so it is watched itself: its rows count only while the menu is fully seen.
  let inMenu: ReturnType<typeof guard> | undefined;
  const menu = openMenu(anchor, [
    { label: t("never"), glyph: "eyeOff", run: () => { void ask("notice-never", { token }); } },
    { label: t("editInVault"), glyph: "externalLink", run: () => { void save(true); } },
  ], { width: 196, align: "right", label: t("options"), flush: true, onclose: () => inMenu?.disconnect() });
  inMenu = guard(menu.root);
  menu.root.addEventListener("click", event => { if (!event.isTrusted || !inMenu?.ok()) event.stopImmediatePropagation(); }, true);
}

function toast(text: string, undo: boolean) {
  const bar = div("tst", icon(text === t("failed") ? "circleAlert" : "check", 16), h("b", {}, text), undo ? h("button", { type: "button", onclick: seen.press(() => { clearTimeout(timer); void ask("notice-undo", { token }).then(answer => { if (answer.error) { done = t("failed"); draw(); } }); }) }, t("undo")) : null);
  // It goes after six seconds, and waits while the pointer or the focus is on it.
  const hold = (by: number) => { held += by; clearTimeout(timer); if (held <= 0) { held = 0; timer = setTimeout(close, SAVED_MS); } };
  bar.addEventListener("pointerenter", () => hold(1)); bar.addEventListener("pointerleave", () => hold(-1));
  bar.addEventListener("focusin", () => hold(1)); bar.addEventListener("focusout", () => hold(-1));
  clearTimeout(timer); held = 0; timer = setTimeout(close, SAVED_MS);
  return bar;
}
const field = (label: string, value: Node, action?: Node) => div("fr", div("tx", h("span", {}, label), value), action ?? null);

function card(): HTMLElement {
  const item = view!, changed = item.view === "changed";
  const title = changed ? t("updateLogin") : t("saveLogin"), subtitle = changed ? item.title ?? item.site : item.site;
  const head = div("dh", div("dhi", icon(changed ? "refreshCw" : "key", 18)), div("dht", h("h2", { title }, title), h("p", { title: subtitle }, subtitle)));
  const dots = item.view === "locked" ? null : iconButton("ellipsis", t("options"), options);
  head.append(...dots ? [dots] : [], iconButton("x", t("close"), close));
  const name = editing
    ? h("input", { type: "text", class: "name", "aria-label": t("username"), value: username, spellcheck: "false", autocomplete: "off", oninput: (event: Event) => { username = (event.target as HTMLInputElement).value; } })
    : h("b", { title: username }, username || " ");
  const secret = password === undefined ? h("b", { class: "masked" }, "•".repeat(12)) : h("b", { class: "mono" }, password);
  const eye = iconButton(password === undefined ? "eye" : "eyeOff", t(password === undefined ? "reveal" : "hide"), () => {
    if (password !== undefined) { password = undefined; draw(); return; }
    void ask("notice-reveal", { token }).then(answer => { if (!working && view?.view !== "saved" && typeof answer.password === "string") { password = answer.password; draw(); } });
  });
  const facts = div("cd", field(t("username"), name, item.view === "new" && !editing ? iconButton("pencil", t("edit"), () => { editing = true; draw(); root.querySelector<HTMLInputElement>("input.name")?.focus(); }) : undefined),
    field(t(changed ? "newPassword" : "password"), secret, eye));
  const answer = (className: string, text: string, run: () => void) => h("button", { class: `b ${className}`, type: "button", disabled: working, onclick: seen.press(run) }, h("span", {}, text));
  const main = t(working && item.view === "locked" ? "waiting" : item.view === "locked" ? "unlockSave" : changed ? "update" : "save");
  return div("nt", head, facts, problem ? div("problem", problem) : null, div("ft", answer("sec", t("notNow"), close), answer("pri", main, () => { void save(); })));
}
let shown = "";
function draw() {
  if (!view) return;
  closePopovers();
  const next = done ? toast(done, false) : view.view === "saved" ? toast(t(view.updated ? "updated" : "saved"), true) : card();
  root.replaceChildren(next);
  const screen = done || view.view; if (screen !== shown) { if (shown) enter(next); shown = screen; }
  report();
}
function report() {
  const bar = root.querySelector<HTMLElement>(".tst"), box = (bar ?? root).getBoundingClientRect();
  // A menu reaches past the card while it is open.
  const menu = document.querySelector<HTMLElement>(".popover");
  const height = Math.ceil(Math.max(box.height, menu ? menu.offsetTop + menu.offsetHeight + 8 : 0));
  void ask("notice-size", { token, height: bar ? SHUT : height, width: bar ? Math.ceil(box.width) : 360 });
}
new ResizeObserver(() => { if (view) report(); }).observe(root);
setInterval(() => { void ask("alive", { token }); }, 20000);
void ask("notice", { token }).then(answer => { if (answer.error) return; view = answer as View; speak(view.language); username = view.username; draw(); });
