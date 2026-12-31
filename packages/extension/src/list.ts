// The list under a field: drawings 1. It is a page of the extension inside a frame, so the site never reads it, and it acts only while it is fully seen.
import { h, div } from "../../app/src/renderer/dom.ts";
import { icon } from "../../app/src/renderer/icons.ts";
import { codeGroups } from "../../app/src/renderer/text.ts";
import { generate, DEFAULT_GENERATOR } from "../../app/src/renderer/generator.ts";
import { enter } from "../../app/src/renderer/motion.ts";
import { ask, browserLanguage, glyphBox, guard, pictures, ring, savedHost, speak, t, texts, tick, watchPictures } from "./page.ts";
import type { Login } from "./page.ts";

const SHOWN = 3;
const token = location.hash.slice(1), root = document.getElementById("pop")!, seen = guard(root);
const tileOf = watchPictures();
speak(browserLanguage());

type Info = { state: string; language: "en" | "es"; field: "username" | "password" | "new" | "code"; site: string; here: Login[]; all: Login[]; error?: string };
let info: Info | undefined, expanded = false, searching = false, query = "", other: Login | undefined, note = "", made = "", codes = new Map<string, { code: string; until: number }>();
let rows: { element: HTMLElement; run(): void }[] = [], at = 0, shown = "";

function row(run: () => void, ...children: (Node | null)[]): HTMLElement {
  // A press on a row keeps the field in the page in use.
  const element = h("button", { class: "er", type: "button", role: "option", onmousedown: (event: Event) => event.preventDefault(), onclick: seen.press(run) }, ...children);
  rows.push({ element, run });
  return element;
}
const mark = () => rows.forEach((item, index) => { item.element.classList.toggle("on", index === at); item.element.setAttribute("aria-selected", String(index === at)); });
const action = (glyph: Parameters<typeof glyphBox>[0], title: string, line: string | undefined, run: () => void) => row(run, glyphBox(glyph), texts(title, line));

let revision = 0, waiting = false;
function forget(state: string) {
  revision++; other = undefined; query = note = made = ""; searching = expanded = false; codes.clear(); pictures.clear();
  info = { ...info!, state, here: [], all: [] }; draw();
}
async function load() {
  const request = ++revision, answer = await ask("list", { token });
  if (request !== revision) return;
  if (answer.error) return forget(answer.error === "locked" ? "locked" : "error");
  info = answer as Info;
  if (answer.language) speak(answer.language);
  if (info.field === "code" && info.state === "ready") await Promise.all(codeLogins().map(login => readCode(login.id)));
  if (request === revision) draw();
}
const codeLogins = () => info!.here.filter(login => login.hasCode && login.match !== "related").slice(0, 5);
const withCode = () => codeLogins().filter(login => codes.has(login.id));
const leftOf = (login: Login) => Math.max(1, Math.ceil((codes.get(login.id)!.until - Date.now()) / 1000));
async function readCode(entry: string) {
  const request = revision, answer = await ask("code", { token, entry });
  if (request !== revision) return;
  if (answer.code) codes.set(entry, { code: answer.code, until: Date.now() + answer.left * 1000 }); else codes.delete(entry);
}
/** Fills, after the warning when the login belongs to another site. */
async function choose(login: Login, confirmed = false) {
  if (login.match !== "same" && login.match !== "under" && !confirmed) { other = login; at = 0; draw(); return; }
  const request = revision, answer = await ask("fill", { token, entry: login.id, ...confirmed ? { other: true } : {} });
  if (request !== revision) return;
  if (answer.error === "other_site") { other = { ...login, match: undefined, website: answer.site || login.website }; draw(); return; }
  if (answer.error) { note = answer.error === "no_field" ? t("noField") : t("failed"); draw(); return; }
  void ask("dismiss", { token });
}
/** Asks Vault to show its card or its unlock screen, then draws what follows. */
async function wait(what: "connect" | "unlock") {
  if (waiting) return;
  waiting = true; draw();
  await ask(what); waiting = false; await load();
}
const goes = (what: "download" | "open") => { void ask(what).then(() => ask("dismiss", { token })); };
const stateRow = (): HTMLElement | undefined => {
  if (waiting) return div("er still", glyphBox("lock"), texts(t("waiting")));
  switch (info!.state) {
    case "ready": return undefined;
    case "locked": return action("lock", t("unlockVault"), t("opensApp"), () => { void wait("unlock"); });
    case "ask": return action("keyRound", t("connectVault"), t("asksOnce"), () => { void wait("connect"); });
    case "denied": return action("circleAlert", t("denied"), t("deniedLine"), () => goes("open"));
    case "none": return action("download", t("missingVault"), t("download"), () => goes("download"));
    case "old": return action("download", t("oldVault"), t("oldLine"), () => goes("download"));
    default: return action("circleAlert", t("unreachable"), t("tryAgain"), () => { void load(); });
  }
};
const loginRow = (login: Login) => row(() => { void choose(login); }, tileOf(login), texts(login.title, login.match === "related" ? savedHost(login.website) : login.username));

function confirmation(login: Login): Node[] {
  const answer = (text: string, run: () => void) => h("button", { class: "b sec", type: "button", onclick: seen.press(run) }, text);
  return [
    div("wn", icon("triangleAlert", 18), texts(t("otherSite"), t("savedFor", { site: savedHost(login.website) }))),
    div("er still", tileOf(login), texts(login.title, login.username)),
    div("ft", answer(t("cancel"), () => { other = undefined; draw(); }), answer(t("useHere"), () => { void choose(login, true); })),
  ];
}
function newPassword(): Node[] {
  made ||= generate(options);
  const value = made;
  const main = row(() => { void ask("use", { token, password: value }).then(answer => { if (!answer.error) void ask("dismiss", { token }); else { note = t("noField"); draw(); } }); }, glyphBox("wandSparkles"), texts(value, t("useStrong"), true));
  const again = h("button", { class: "qa", type: "button", "aria-label": t("another"), title: t("another"), onmousedown: (event: Event) => event.preventDefault(), onclick: seen.press(() => { made = generate(options); draw(); }) }, icon("refreshCw", 16));
  return [div("with", main, again)];
}
let options = DEFAULT_GENERATOR;

function search(): Node[] {
  const input = h("input", { type: "text", "aria-label": t("searchVault"), placeholder: t("searchVault"), value: query, spellcheck: "false", autocomplete: "off" });
  const results = div("results");
  const paint = () => {
    rows = []; at = 0;
    const words = query.trim().toLowerCase();
    const found = info!.all.filter(login => !words || `${login.title} ${login.username} ${login.website}`.toLowerCase().includes(words));
    // The host says which belong to this page; the rest ask before filling.
    results.replaceChildren(...found.slice(0, 50).map(login => loginRow(info!.here.find(item => item.id === login.id) ?? login)), ...found.length ? [] : [div("empty", t("noResults"))]);
    mark(); report();
  };
  input.addEventListener("input", () => { query = input.value; paint(); });
  queueMicrotask(() => { paint(); input.focus(); });
  return [div("find", icon("search", 16), input), results];
}

function body(): Node[] {
  const state = stateRow(); if (state) return [state];
  if (other) return confirmation(other);
  if (info!.field === "new") return newPassword();
  if (info!.field === "code") {
    const items = withCode().map(login => {
      const held = codes.get(login.id)!, left = leftOf(login);
      return row(() => { void choose(login); }, glyphBox("shield"), texts(codeGroups(held.code), login.title, true), ring(left));
    });
    return items.length ? items : [action("search", t("searchVault"), t("noCode"), () => goes("open"))];
  }
  if (searching) return search();
  // "No login for this site" only when nothing of the site, its parents or its owner is saved.
  if (!info!.here.length) return [
    action("search", t("searchVault"), t("noneHere"), () => { searching = true; draw(); }),
    action("plus", t("addLogin"), undefined, () => { void ask("add", { token }).then(() => ask("dismiss", { token })); }),
  ];
  const here = info!.here, few = !expanded && here.length > SHOWN, items: Node[] = [div(expanded ? "results" : "few", ...here.slice(0, few ? SHOWN : here.length).map(loginRow))];
  if (few) items.push(h("button", { class: "more", type: "button", onmousedown: (event: Event) => event.preventDefault(), onclick: seen.press(() => { expanded = true; draw(); }) }, h("span", {}, t("seeAll", { n: here.length })), icon("chevronRight", 14)));
  return items;
}
function report() {
  const height = Math.ceil(root.getBoundingClientRect().height);
  void ask("size", { token, height, active: rows.length > 0 && !other });
}
function draw() {
  if (!info) return;
  rows = [];
  const next = body();
  root.replaceChildren(...next, ...note ? [div("empty", note)] : []);
  at = Math.min(at, Math.max(0, rows.length - 1)); mark();
  // What takes the place of another screen comes in; the same one drawn again does not move.
  const screen = `${info.state} ${!!other} ${searching} ${expanded}`; if (screen !== shown) { if (shown) enter(...next); shown = screen; }
  report();
}

document.addEventListener("keydown", event => {
  if (!event.isTrusted) return;
  if (event.key === "Escape") { event.preventDefault(); void ask("dismiss", { token }); }
  else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); step(event.key); }
  else if (event.key === "Enter" && document.activeElement instanceof HTMLInputElement && seen.ok()) rows[at]?.run();
});
const step = (key: string) => { if (!rows.length) return; at = (at + (key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length; mark(); rows[at].element.scrollIntoView({ block: "nearest" }); };
chrome.runtime.onMessage.addListener((message: any, sender: any) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return false;
  if (message.type === "key" && message.token === token) {
    if (message.key === "Enter") { if (seen.ok()) rows[at]?.run(); } else if (message.key !== "Escape") step(message.key);
  } else if (message.type === "state" && info && message.state !== info.state) {
    if (message.state === "ready") void load(); else forget(message.state);
  }
  return false;
});
setInterval(() => {
  if (info?.field !== "code" || info.state !== "ready" || other) return;
  const spent = codeLogins().filter(login => (codes.get(login.id)?.until ?? 0) <= Date.now());
  const before = withCode().length;
  void Promise.all(spent.map(login => readCode(login.id))).then(() => {
    if (info?.state !== "ready" || info.field !== "code" || other) return;
    const now = withCode();
    if (now.length !== before || rows.length !== now.length) return draw();
    now.forEach((login, index) => tick(rows[index].element, codeGroups(codes.get(login.id)!.code), leftOf(login)));
  });
}, 1000);
setInterval(() => { void ask("alive", { token }); }, 20000);
new ResizeObserver(() => { if (info) report(); }).observe(root);
void chrome.storage.local.get({ generator: null }).then((stored: any) => { if (stored.generator) options = { ...DEFAULT_GENERATOR, ...stored.generator }; void load(); });
