// The popup of the toolbar button, 360 by 560: drawings 3 and 4. Enter fills, the arrows move and typing searches from anywhere.
import { h, div } from "../../app/src/renderer/dom.ts";
import { appIcon, icon } from "../../app/src/renderer/icons.ts";
import type { IconName } from "../../app/src/renderer/icons.ts";
import { button } from "../../app/src/renderer/parts.ts";
import { openMenu, opened, closePopovers } from "../../app/src/renderer/menu.ts";
import { enter } from "../../app/src/renderer/motion.ts";
import { fadeEdges } from "../../app/src/renderer/fade.ts";
import { codeGroups } from "../../app/src/renderer/text.ts";
import { generate } from "../../app/src/renderer/generator.ts";
import { chosen, generatorChoices } from "../../app/src/renderer/generator-panel.ts";
import type { Dictionary } from "../../app/src/renderer/i18n.ts";
import { ask, browserLanguage, pictures, ring, savedHost, speak, t, texts, tick, watchPictures } from "./page.ts";
import type { Login } from "./page.ts";

const root = document.getElementById("pp")!, tileOf = watchPictures();
speak(browserLanguage());

type Screen = "home" | "generator" | "entry" | "add";
let state = "", screen: Screen = "home", tab: number | undefined, site: { documentId?: string; url?: string; host?: string; paused?: boolean } = {};
let here: Login[] = [], all: Login[] = [], query = "", filter: "all" | "code" = "all", at = -1, entry: Login | undefined, warning: Login | undefined;
let secret = "", made = "", codes = new Map<string, { code: string; until: number }>(), said = "", sayTimer: ReturnType<typeof setTimeout> | undefined, shown = "";
let draft = { title: "", username: "", password: "", website: "" }, hidden = false, problem = "";

const iconButton = (glyph: IconName, label: string, run: (button: HTMLButtonElement) => void, size = 16, className = "ib2") => {
  const control: HTMLButtonElement = h("button", { class: className, type: "button", "aria-label": label, title: label, onclick: (event: Event) => { event.stopPropagation(); run(control); } }, icon(glyph, size));
  return control;
};
function say(text: string) { said = text; clearTimeout(sayTimer); draw(); sayTimer = setTimeout(() => { said = ""; root.querySelector(".said")?.remove(); }, 2400); }
const match = (login: Login) => here.find(item => item.id === login.id) ?? login;
const same = (login: Login) => login.match === "same" || login.match === "under";

let revision = 0, saving = false, waiting = false;
function forget(next: string) {
  revision++; state = next; at = -1; screen = "home"; here = []; all = []; entry = warning = undefined;
  secret = made = query = said = ""; draft = { title: "", username: "", password: "", website: "" };
  codes.clear(); pictures.clear(); fades = () => {}; draw();
}
async function load() {
  const request = ++revision, answer = await ask("state");
  if (request !== revision) return;
  if (answer.language) speak(answer.language);
  state = answer.state ?? "error";
  if (tab !== undefined) { const found = await ask("site", { tab }); if (request !== revision) return; site = found.url ? found : {}; }
  if (state === "ready") {
    const rows = await ask("logins", site.url ? { url: site.url } : {});
    if (request !== revision) return;
    if (rows.error) return forget(rows.error === "locked" ? "locked" : "error");
    here = rows.here; all = rows.all;
    await Promise.all(withCode().map(login => readCode(login)));
  } else return forget(state);
  if (request === revision) draw();
}
const withCode = () => [here[0] && !site.paused && same(here[0]) ? here[0] : undefined, screen === "entry" ? entry : undefined].filter((login): login is Login => !!login?.hasCode);
async function readCode(login: Login) {
  // A code of another site is only worked out where its entry is opened.
  const request = revision, answer = await ask("code", { entry: login.id, url: site.url ?? login.website, ...same(match(login)) ? {} : { other: true } });
  if (request !== revision || state !== "ready") return;
  if (answer.code) codes.set(login.id, { code: answer.code, until: Date.now() + answer.left * 1000 }); else codes.delete(login.id);
}
async function copy(login: Login, field: "username" | "password" | "code") { const answer = await ask("copy", { entry: login.id, field }); say(answer.error ? t("failed") : t("copied")); }
async function fill(login: Login, other = false) {
  if (tab === undefined || !site.documentId) return say(t("noField"));
  if (!same(match(login)) && !other) { warning = login; draw(); return; }
  const request = revision, answer = await ask("complete", { tab, documentId: site.documentId, entry: login.id, ...other ? { other: true } : {} });
  if (request !== revision) return;
  if (answer.filled) { window.close(); return; }
  warning = undefined;
  if (answer.error === "other_site") { warning = { ...login, website: answer.site || login.website, match: undefined }; draw(); return; }
  say(t(answer.error === "no_field" ? "noField" : "failed"));
}
function go(next: Screen) { closePopovers(); screen = next; secret = ""; problem = ""; warning = undefined; at = -1; draw(); }
function open(login: Login) { entry = login; go("entry"); if (login.hasCode) void readCode(login).then(draw); }
function add() {
  const host = site.url ? new URL(site.url).host : "", first = host.replace(/^www\./, "").split(".")[0];
  draft = { title: first ? first[0].toUpperCase() + first.slice(1) : t("newName"), username: "", password: generate(chosen), website: host };
  hidden = false; go("add");
}
async function save() {
  if (saving) return;
  if (!draft.password) { problem = t("needPassword"); return draw(); }
  const typed = draft.website.trim(); if (!typed) { problem = t("needSite"); return draw(); }
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : site.url && savedHost(typed) === savedHost(site.url) ? new URL(site.url).origin : `https://${typed}`;
  saving = true;
  const form = draft, answer = await ask("save", { title: draft.title, username: draft.username, password: draft.password, url });
  saving = false;
  if (draft !== form || screen !== "add") return;
  if (answer.error) { problem = t("failed"); return draw(); }
  draft = { title: "", username: "", password: "", website: "" };
  screen = "home"; await load(); say(t("addedDone"));
}

function options(anchor: HTMLElement) {
  if (opened(anchor)) return closePopovers();
  openMenu(anchor, [
    { label: t("openVault"), glyph: "externalLink", run: () => { void ask("open"); } },
    ...site.host ? [{ label: t(site.paused ? "resume" : "pause"), glyph: "eyeOff" as IconName, run: () => { void pause(!site.paused); } }] : [],
    { label: t("settings"), glyph: "settings2", run: () => { void ask("options"); } },
  ], { width: 196, align: "right", label: t("options"), flush: true });
}
async function pause(on: boolean) {
  const { paused } = await chrome.storage.local.get({ paused: [] });
  await chrome.storage.local.set({ paused: on ? [...new Set([...paused, site.host])] : paused.filter((item: string) => item !== site.host) });
  site = { ...site, paused: on }; draw();
}
const header = (dots = true) => h("header", { class: "ph2" }, appIcon(24), h("b", {}, "Vault"), h("i", { class: "fill" }), dots ? iconButton("ellipsis", t("options"), options, 18) : null);
const backHeader = (title: string) => h("header", { class: "ph2 bkh" }, iconButton("arrowLeft", t("entries"), () => go("home"), 18), h("b", {}, title), h("i", { class: "fill" }), iconButton("ellipsis", t("options"), options, 18));

function dock(on: "home" | "generator") {
  const item = (to: "home" | "generator", glyph: IconName, label: string) => h("button", { class: "v-dk", type: "button", "aria-current": to === on ? "page" : undefined, onclick: () => { if (screen !== to) go(to); } }, icon(glyph, 18), h("span", {}, label));
  const marker = h("i", { class: "v-mark", "aria-hidden": "true" }), place = on === "home" ? 0 : 1;
  marker.style.transform = `translateX(${place * 100}%)`;
  if (marked !== place && typeof marker.animate === "function") marker.animate([{ transform: `translateX(${marked * 100}%)` }, { transform: `translateX(${place * 100}%)` }], { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200, easing: "cubic-bezier(.23,1,.32,1)" });
  marked = place;
  return div("v-dock", h("nav", { class: "v-dockin" }, marker, item("home", "layers", t("entries")), item("generator", "wandSparkles", t("generator"))),
    h("button", { class: "v-dlock", type: "button", "aria-label": t("lock"), title: t("lock"), onclick: () => { void ask("lock").then(load); } }, icon("lock", 18)));
}
let marked = 0;

function row(login: Login): HTMLElement {
  const sub = login.match === "related" ? savedHost(login.website) : login.username;
  return div("line", h("button", { class: "er", type: "button", "data-id": login.id, onclick: () => open(login) }, tileOf(login), texts(login.title, sub)),
    iconButton("copy", t("copyPassword"), () => { void copy(login, "password"); }, 16, "qa"));
}
const label = (text: string, trail?: Node, extra?: Node) => div("fl", extra ?? h("b", {}, text), h("i", { class: "fill" }), trail ?? null);
const secondary = (text: string, glyph: IconName, run: () => void) => button(text, { glyph, onclick: () => run() });
function codeLine(login: Login, value: string): HTMLElement | null {
  const held = codes.get(login.id); if (!held) return null;
  const left = Math.max(1, Math.ceil((held.until - Date.now()) / 1000));
  return div(value, div("tx", h("span", {}, t("code")), h("b", { class: "mono gold" }, codeGroups(held.code))), ring(left), iconButton("copy", t("copy"), () => { void copy(login, "code"); }, 16, "qa"));
}
function card(login: Login) {
  return div("cd hr",
    h("button", { class: "hh", type: "button", onclick: () => open(login) }, tileOf(login, 40), texts(login.title, login.match === "related" ? savedHost(login.website) : login.username)),
    div("ha", button(t("fill"), { primary: true, glyph: "keyRound", onclick: () => { void fill(login); } })),
    div("ha two2", secondary(t("username"), "copy", () => { void copy(login, "username"); }), secondary(t("password"), "copy", () => { void copy(login, "password"); })),
    codeLine(login, "fr"));
}
function siteCard(line: string, action: string, run: () => void) {
  return div("cd hr", div("hh", div("gi g40", icon("globe", 20)), texts(site.host!, line), h("button", { class: "b sec sm", type: "button", onclick: run }, action)));
}
function list(): Node[] {
  const words = query.trim().toLowerCase();
  if (words) {
    const found = all.filter(login => `${login.title} ${login.username} ${login.website}`.toLowerCase().includes(words));
    at = Math.min(Math.max(at, 0), found.length - 1);
    return [label(t("results"), h("span", {}, String(found.length))), ...found.length ? found.slice(0, 100).map(login => row(match(login))) : [div("empty", t("noResults"))]];
  }
  const items: Node[] = [];
  if (site.host) {
    items.push(label(t("onSite")));
    if (site.paused) items.push(siteCard(t("paused"), t("resumeShort"), () => { void pause(false); }));
    else if (!here.length) items.push(siteCard(t("noSaved"), t("add"), add));
    else items.push(card(here[0]), ...here.slice(1).map(row));
  }
  // What is already shown above is not listed twice.
  const onCard = new Set(site.host && !site.paused ? here.map(login => login.id) : []);
  const rows = filter === "code" ? all.filter(login => login.hasCode) : all;
  const choice: HTMLButtonElement = h("button", { class: "filter2", type: "button", "aria-haspopup": "menu", onclick: () => {
    if (opened(choice)) return closePopovers();
    openMenu(choice, (["all", "code"] as const).map(value => ({ label: t(value === "all" ? "all" : "withCode"), on: filter === value, run: () => { filter = value; at = -1; draw(); } })), { width: 196, label: t("all"), choose: true, flush: true });
  } }, h("b", {}, t(filter === "all" ? "all" : "withCode")), icon("chevronDown", 14));
  items.push(label("", h("span", {}, String(rows.length)), choice), ...rows.length ? rows.filter(login => !onCard.has(login.id)).slice(0, 200).map(login => row(match(login))) : [div("empty", t("noLogins"))]);
  return items;
}
let fades = () => {};
function results(area: HTMLElement) { area.replaceChildren(...list()); select(); fades(); }
function select() {
  const rows = [...root.querySelectorAll<HTMLElement>(".er")];
  rows.forEach((item, index) => item.parentElement!.classList.toggle("on", index === at));
  if (at >= 0) rows[at]?.scrollIntoView({ block: "nearest" });
}
function home(): Node[] {
  const area = div("rows area"), input = h("input", { type: "text", "aria-label": t("search"), placeholder: t("search"), value: query, spellcheck: "false", autocomplete: "off" });
  const clear = iconButton("x", t("clear"), () => { query = ""; input.value = ""; at = -1; clear.hidden = true; results(area); input.focus(); }, 14, "ib");
  clear.hidden = !query;
  input.addEventListener("input", () => { query = input.value; at = query ? 0 : -1; clear.hidden = !query; results(area); });
  area.append(...list());
  fades = fadeEdges(area);
  queueMicrotask(() => { select(); fades(); });
  return [header(), div("top", div("search", icon("search", 16), input, clear), h("button", { class: "add", type: "button", "aria-label": t("addTitle"), title: t("addTitle"), onclick: add }, icon("plus", 18, 2.4))), area, dock("home")];
}

function entryScreen(login: Login): Node[] {
  const fact = (name: string, value: string, mono: boolean, ...actions: Node[]) => div("frow", div("fcopy", h("span", { class: "label" }, name), h("span", { class: mono ? "value mono" : "value", title: mono ? "" : value }, value)), ...actions);
  const copied = (field: "username" | "password") => iconButton("copy", t(field === "username" ? "copyUser" : "copyPassword"), () => { void copy(login, field); }, 16, "ib");
  const eye = iconButton(secret ? "eyeOff" : "eye", t(secret ? "hide" : "reveal"), () => {
    if (secret) { secret = ""; draw(); return; }
    void ask("reveal", { entry: login.id, field: "password" }).then(answer => { if (state !== "ready" || entry !== login || screen !== "entry") return; if (typeof answer.value === "string") { secret = answer.value; draw(); } else say(t("failed")); });
  }, 16, "ib");
  const code = codeLine(login, "frow code");
  const website = login.website ? fact(t("website"), login.website.replace(/^https?:\/\//, "").replace(/\/$/, ""), false, iconButton("copy", t("copy"), () => { void navigator.clipboard.writeText(login.website).then(() => say(t("copied")), () => say(t("failed"))); }, 16, "ib")) : null;
  return [backHeader(t("entries")),
    div("area rows entry2", div("hh h0", tileOf(login, 40), div("tx", h("b", { class: "big", title: login.title }, login.title), h("span", {}, t("login")))),
      login.website ? button(t("openSite"), { primary: true, large: true, block: true, glyph: "externalLink", onclick: () => { void ask("visit", { url: login.website }).then(() => window.close()); } }) : null,
      div("entry", div("group", fact(t("username"), login.username, false, copied("username")), fact(t("password"), secret || "•".repeat(12), !!secret, eye, copied("password")), ...code ? [code] : [], ...website ? [website] : []))),
    dock("home")];
}
function addScreen(): Node[] {
  const field = (name: string, key: keyof typeof draft, mono = false, ...trail: Node[]) => {
    const input = h("input", { type: key === "password" && hidden ? "password" : "text", class: mono ? "mono" : undefined, name: key, spellcheck: "false", autocomplete: "off", autocapitalize: "off", oninput: (event: Event) => { draft[key] = (event.target as HTMLInputElement).value; } });
    input.value = draft[key];
    return h("label", { class: "fd" }, h("span", {}, name), div("in", input, ...trail));
  };
  return [backHeader(t("addTitle")),
    h("form", { class: "add-form", novalidate: true, onsubmit: (event: Event) => { event.preventDefault(); void save(); } },
      div("fs", field(t("name"), "title"), field(t("username"), "username"),
        field(t("password"), "password", true, iconButton("refreshCw", t("another"), () => { draft.password = generate(chosen); draw(); }, 16, "qa"), iconButton(hidden ? "eye" : "eyeOff", t(hidden ? "reveal" : "hide"), () => { hidden = !hidden; draw(); }, 16, "qa")),
        field(t("website"), "website")),
      problem ? div("problem", problem) : null, h("i", { class: "fill" }),
      div("ft", button(t("cancel"), { onclick: () => go("home") }), button(t("save"), { primary: true, type: "submit" })))];
}
function generatorScreen(): Node[] {
  made ||= generate(chosen);
  const preview = h("code", {}, made), again = () => { made = generate(chosen); preview.textContent = made; void chrome.storage.local.set({ generator: { ...chosen } }); };
  const names = { lengthLabel: t("length"), symbolsLabel: t("symbols"), numbersLabel: t("numbers"), uppercaseLabel: t("uppercase") } as unknown as Dictionary;
  return [header(),
    h("h1", { class: "ph" }, t("generator")),
    div("cd gp", div("gn", preview, iconButton("refreshCw", t("another"), again, 18, "qa gold")), ...generatorChoices(names, again)),
    div("ha", button(t("fill"), { primary: true, glyph: "keyRound", disabled: !site.url, onclick: () => { if (tab !== undefined) void ask("suggest", { tab, documentId: site.documentId, password: made }).then(answer => { if (answer.filled) window.close(); else say(t("noField")); }); } }),
      button(t("copy"), { glyph: "copy", onclick: () => { void ask("copy-made", { text: made }).then(answer => say(answer.error ? t("failed") : t("copied"))); } })),
    h("i", { class: "fill" }), dock("generator")];
}
function middle(art: Node, title: string, line: string, action: string, run: () => void): Node[] {
  return [header(false), div("md", art, h("h1", {}, title), h("p", {}, line), button(waiting ? t("waiting") : action, { primary: true, large: true, block: true, disabled: waiting, onclick: () => run() }))];
}
function states(): Node[] | undefined {
  const mark = () => appIcon(72), box = (name: IconName) => div("gi g72", icon(name, 28));
  const wait = (what: "unlock" | "connect") => () => {
    if (waiting) return;
    waiting = true; draw();
    void ask(what).then(() => { waiting = false; void load(); });
  };
  switch (state) {
    case "": return [header(false)];
    case "ready": return undefined;
    case "locked": return middle(mark(), t("locked"), t("unlockLine"), t("unlock"), wait("unlock"));
    case "ask": return middle(mark(), t("connectVault"), t("asksOnce"), t("connect"), wait("connect"));
    case "denied": return middle(box("lock"), t("denied"), t("deniedLine"), t("openVault"), () => { void ask("open"); });
    case "none": return middle(box("download"), t("missingVault"), t("usesApp"), t("download"), () => { void ask("download"); });
    case "old": return middle(box("download"), t("oldVault"), t("oldLine"), t("download"), () => { void ask("download"); });
    default: return middle(box("circleAlert"), t("unreachable"), t("notConnected"), t("tryAgain"), () => { void load(); });
  }
}
function confirmation(login: Login): HTMLElement {
  return div("sheet", div("cd", div("wn", icon("triangleAlert", 18), texts(t("otherSite"), t("savedFor", { site: savedHost(login.website) }))), div("er still", tileOf(login), texts(login.title, login.username)),
    div("ft", button(t("cancel"), { onclick: () => { warning = undefined; draw(); } }), button(t("useHere"), { onclick: () => { void fill(login, true); } }))));
}
function draw() {
  closePopovers();
  const scrolled = root.querySelector(".area")?.scrollTop ?? 0, focused = document.activeElement instanceof HTMLInputElement ? document.activeElement : undefined;
  const name = focused?.getAttribute("name") ?? focused?.getAttribute("aria-label"), caret = focused?.selectionStart ?? null;
  const fixed = states();
  const parts = fixed ?? (screen === "generator" ? generatorScreen() : screen === "add" ? addScreen() : screen === "entry" && entry ? entryScreen(entry) : home());
  const sheet = !fixed && warning ? confirmation(warning) : undefined;
  if (sheet) for (const part of parts) if (part instanceof HTMLElement) part.inert = true;
  root.replaceChildren(...parts, ...sheet ? [sheet] : [], ...said ? [h("div", { class: "said", role: "status" }, said)] : []);
  document.body.classList.toggle("short", !!fixed && state !== "");
  const key = `${state} ${screen} ${entry?.id ?? ""}`;
  if (key !== shown) { if (shown) enter(...parts.filter(part => !(part as Element).classList.contains("v-dock"))); shown = key; }
  else { const area = root.querySelector(".area"); if (area) area.scrollTop = scrolled; }
  if (sheet) sheet.querySelector("button")?.focus();
  else if (name) { const input = root.querySelector<HTMLInputElement>(`input[name="${name}"], input[aria-label="${name}"]`); input?.focus(); if (input && caret !== null) try { input.setSelectionRange(caret, caret); } catch { /* a range has none */ } }
}

document.addEventListener("keydown", event => {
  if (document.querySelector(".popover") || state !== "ready" || warning) { if (event.key === "Escape" && warning) { event.preventDefault(); warning = undefined; draw(); } return; }
  if (event.key === "Escape" && screen !== "home") { event.preventDefault(); go("home"); return; }
  if (screen !== "home" || event.ctrlKey || event.metaKey || event.altKey) return;
  const rows = [...root.querySelectorAll<HTMLElement>(".er")], input = root.querySelector<HTMLInputElement>(".search input")!;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); at = rows.length ? (at + (event.key === "ArrowDown" ? 1 : at < 0 ? 0 : rows.length - 1) + rows.length) % rows.length : -1; select(); }
  else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault();
    const chosenRow = rows[at]?.dataset.id, login = chosenRow ? all.find(item => item.id === chosenRow) : query ? undefined : here[0];
    if (login) void fill(match(login));
  } else if (event.key === "Escape" && query) { event.preventDefault(); query = ""; at = -1; draw(); }
  else if (event.key.length === 1 && event.key !== " " && document.activeElement !== input) input.focus();
});
chrome.runtime.onMessage.addListener((message: any, sender: any) => {
  if (sender.id === chrome.runtime.id && !sender.tab && message.type === "state" && state && message.state !== state) {
    if (message.state === "ready") void load(); else forget(message.state);
  }
  return false;
});
setInterval(() => {
  if (state !== "ready" || warning || !root.querySelector(".ring")) return;
  // The one login whose code is on this screen.
  const login = screen === "entry" ? entry : here[0]; if (!login?.hasCode) return;
  void ((codes.get(login.id)?.until ?? 0) <= Date.now() ? readCode(login) : Promise.resolve()).then(() => {
    if ((screen === "entry" ? entry : here[0]) !== login) return;
    const held = codes.get(login.id), line = root.querySelector(screen === "entry" ? ".frow.code" : ".cd.hr > .fr");
    if (held) tick(line, codeGroups(held.code), Math.max(1, Math.ceil((held.until - Date.now()) / 1000))); else line?.remove();
  });
}, 1000);
setInterval(() => { void ask("alive"); }, 20000);

async function begin() {
  const stored = await chrome.storage.local.get({ generator: null }); if (stored.generator) Object.assign(chosen, stored.generator);
  const added = /^#add=(\d+)$/.exec(location.hash);
  if (added) tab = Number(added[1]); else tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  draw(); await load();
  if (added && state === "ready") add();
}
void begin();
