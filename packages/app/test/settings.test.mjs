import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { en, es } from "../src/renderer/i18n.ts";
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.attributes = new Map();
    this.children = [];
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle: (name, on = !classes.has(name)) => on ? classes.add(name) : classes.delete(name),
    };
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.top = 0;
    this.scrollTop = 0;
    this.offsetHeight = 120;
    this.offsetWidth = 264;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "class") this.classList.add(...String(value).split(/\s+/));
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  get disabled() { return this.hasAttribute("disabled"); }
  set disabled(value) { if (value) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  get textContent() { return this.children.map(node => typeof node === "string" ? node : node.textContent).join(""); }
  set textContent(text) { this.children = [text]; }
  contains(element) { return element === this || descendants(this).includes(element); }
  querySelector(tag) { return descendants(this).find(node => tag.startsWith(".") ? node.classList.contains(tag.slice(1)) : node.tag === tag) ?? null; }
  get isConnected() { return body.contains(this); }
  closest(selector) {
    const name = selector.match(/^\[([\w-]+)\]$/)?.[1];
    if (!name) throw new Error("Unsupported test selector");
    return [body, ...descendants(body)].findLast(node => node.contains(this) && node.hasAttribute(name)) ?? null;
  }
  remove() {
    const parent = [body, ...descendants(body)].find(node => node.children.includes(this));
    if (parent) parent.children = parent.children.filter(node => node !== this);
  }
  focus() { document.activeElement = this; }
  getBoundingClientRect() { return { top: this.top, left: 120, right: 260, bottom: this.top + 32 }; }
  scrollIntoView(options) { this.scrolled = options; }
}

const descendants = root => root.children.flatMap(child => child instanceof Element ? [child, ...descendants(child)] : []);
const find = (root, key, value) => descendants(root).find(node => node.getAttribute(key) === value);
const withClass = (root, name) => descendants(root).find(node => node.classList.contains(name));
const byTag = (root, tag) => descendants(root).filter(node => node.tag === tag);
const allWithClass = (root, name) => descendants(root).filter(node => node.classList.contains(name));
const click = node => node.dispatchEvent(new Event("click", { cancelable: true }));
const key = (node, value, repeat = false) => node.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: value, repeat }));
const label = node => node.getAttribute("aria-label") ?? node.textContent;
const settle = () => new Promise(resolve => setImmediate(resolve));
const body = new Element("body");
const api = {
  accountStatus: async () => ({ ok: true, account: { signedIn: true, email: "ana.ruiz@example.com", displayName: "Ana Ruiz", sync: true, managedSync: true, storage: { used: 1.8e9, pool: 5e9 }, storageStale: false, lastSynced: null, computers: 1, pending: 0, conflicts: 0, problem: null } }),
  localStatus: async () => ({ ok: true, local: { state: "ready", path: "C:\\Example\\Vault", isDefault: true, revision: 0, problem: null } }),
  entries: async () => ({ ok: true, entries: [] }),
};

const priorDocument = globalThis.document, priorWindow = globalThis.window;
globalThis.document = Object.assign(new EventTarget(), { body, activeElement: null, createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) });
globalThis.window = Object.assign(new EventTarget(), { vault: api, innerWidth: 360, innerHeight: 336 });
let stage = "load";
try {
  const { settingsScreen } = await import("../src/renderer/settings.ts");
  const { titleBar } = await import("../src/renderer/shell.ts");
  const { recoveryUnlock } = await import("../src/renderer/recovery.ts");
  const { house } = await import("../src/renderer/house-words.ts");
  const { importScreen } = await import("../src/renderer/import.ts");
  const { eraseConfirmation } = await import("../src/renderer/erase.ts");
  const { closePopovers } = await import("../src/renderer/menu.ts");
  const { SHORT_TOAST, showToast } = await import("../src/renderer/overlays.ts");
  const { session, resetSession } = await import("../src/renderer/session.ts");
  const { bridge, flow, view } = await import("../src/renderer/ui.ts");
  const previousView = { ...view }, cleanups = [];
  const bridgeKeys = [...Object.keys(api), "saveSettings", "erasePreview", "eraseStart"];
  const originals = Object.getOwnPropertyDescriptors(bridge);
  Object.assign(bridge, api);
  const state = { hello: false, helloAvailable: true, update: null, version: "1.2.0 beta", settings: { idleMinutes: 15, lockWithLastApp: false, language: "system", theme: "dark" } };
  view.leave = cleanup => cleanups.push(cleanup);
  function mount(build, t, language) {
    closePopovers();
    for (const leave of cleanups.splice(0)) leave();
    const root = build({ state: { ...state, language }, t });
    body.replaceChildren(root);
    return root;
  }
  try {
    for (const [language, t] of [["en", en], ["es", es]]) {
      stage = `${language} Settings anchors`;
      resetSession(); session.page = "settings";
      const page = mount(settingsScreen, t, language);
      await settle();
      const words = house(language), nav = root => allWithClass(root, "v-nav"), current = root => nav(root).find(node => node.getAttribute("aria-current") === "page");
      const shownPanes = root => allWithClass(root, "settings-section").filter(node => !node.hidden).map(node => node.getAttribute("id"));
      assert.deepEqual(nav(page).map(node => byTag(node, "strong")[0].textContent), [t.accountTitle, t.securityTitle, words.devicesTitle, t.appsTitle, t.dataTitle, t.generalTitle]);
      // One category at a time: the one that is current is the only one shown, and its title takes the focus.
      assert.equal(current(page).getAttribute("data-anchor"), "account"); assert.deepEqual(shownPanes(page), ["settings-account"]);
      click(find(page, "data-anchor", "general"));
      assert.equal(current(page).getAttribute("data-anchor"), "general"); assert.deepEqual(shownPanes(page), ["settings-general"]);
      assert.equal(document.activeElement, byTag(find(page, "id", "settings-general"), "h2")[0]);
      const retranslated = mount(settingsScreen, language === "en" ? es : en, language === "en" ? "es" : "en");
      await settle();
      assert.deepEqual(shownPanes(retranslated), ["settings-general"]);
      const rebuilt = mount(settingsScreen, t, language);
      await settle();
      click(find(rebuilt, "data-anchor", "data"));
      const data = find(rebuilt, "id", "settings-data");
      const eraseRow = find(data, "data-erase", "true") ?? descendants(data).find(node => node.classList.contains("danger"));
      assert.equal(find(eraseRow, "role", "status").textContent, t.eraseEntries(0));
      click(descendants(data).find(node => node.tag === "button" && node.getAttribute("aria-label") === words.importRow));
      assert.equal(session.page, "import"); assert.equal(session.settingsAnchor, "data");
      click(find(mount(importScreen, t, language), "aria-label", t.backToList));
      assert.equal(session.page, "settings"); assert.equal(session.settingsAnchor, "data");

      stage = `${language} phone times`;
      state.settings.phoneMinutes = "computer"; state.settings.approveMinutes = 15;
      const watch = view.watch, modal = view.modal;
      let update, neverDialog;
      view.watch = listener => { update = listener; }; view.modal = root => { neverDialog = root; };
      const times = mount(settingsScreen, t, language);
      click(descendants(times).find(node => label(node).startsWith(words.phonesConfirm + ": ")));
      assert.equal(descendants(body).filter(node => node.getAttribute("role") === "menuitemradio").length, 5);
      closePopovers();
      const devices = computers => update({ ...state, language, hello: true, settings: { ...state.settings, phoneMinutes: 15, computers } });
      devices([{ id: "desk", name: "Studio", approveMinutes: null }]);
      assert.ok(times.textContent.includes(words.onDevice("Studio")));
      click(descendants(times).find(node => label(node).startsWith(words.phonesConfirm + ": ")));
      click(descendants(body).find(node => node.getAttribute("role") === "menuitemradio" && node.textContent.includes(words.asDevice)));
      assert.ok(neverDialog.textContent.includes(words.neverWarning)); assert.equal(neverDialog.querySelector(".v-hello"), null);
      devices([]); assert.ok(!times.textContent.includes(words.onDevice("Studio")));
      view.watch = watch; view.modal = modal;
      closePopovers(); delete state.settings.phoneMinutes; delete state.settings.approveMinutes;
      stage = `${language} Settings failed save`;
      const saves = [], answer = Promise.withResolvers();
      bridge.saveSettings = next => { saves.push(next); return answer.promise; };
      const settings = mount(settingsScreen, t, language);
      await settle();
      const toggle = find(settings, "aria-label", house(language).lastAppRow);
      click(toggle);
      assert.equal(toggle.getAttribute("aria-checked"), "true");
      click(toggle);
      assert.deepEqual(saves, [{ ...state.settings, lockWithLastApp: true }]);
      answer.resolve({ ok: false, code: "unavailable" });
      await settle();
      assert.equal(toggle.getAttribute("aria-checked"), "false");
      // The error is the floating notice of the page, not a line of it: it stays until it is closed, replaced or the next choice.
      const notices = () => allWithClass(settings, "toast");
      assert.equal(notices().length, 1);
      const warning = notices()[0];
      assert.ok(withClass(settings, "v-settings").children.includes(warning));
      assert.equal(warning.getAttribute("role"), "alert");
      assert.ok(warning.classList.contains("error"));
      assert.equal(withClass(warning, "text").textContent, t.unavailable);
      assert.equal(withClass(settings, "settings-column").children.every(node => node.tag === "section"), true);
      assert.equal(document.activeElement === warning, false);
      click(find(warning, "aria-label", t.close));
      assert.equal(notices().length, 0);
      bridge.saveSettings = async next => { saves.push(next); throw new Error("unavailable"); };
      const idle = find(settings, "aria-label", `${house(language).idleRow}: ${t.idleChoice(15)}`);
      click(idle);
      const choices = find(body, "role", "menu");
      assert.equal(label(document.activeElement), t.idleChoice(15));
      key(choices, "ArrowDown"); click(document.activeElement);
      assert.equal(label(idle), `${house(language).idleRow}: ${t.idleChoice(30)}`);
      await settle();
      assert.deepEqual(saves.at(-1), { ...state.settings, idleMinutes: 30 });
      assert.equal(label(idle), `${house(language).idleRow}: ${t.idleChoice(15)}`);
      assert.equal(notices().length, 1);
      assert.equal(withClass(notices()[0], "text").textContent, t.unavailable);
      // Two errors in a row leave one notice; the next choice takes it away before its own answer comes.
      const held = Promise.withResolvers();
      bridge.saveSettings = () => held.promise;
      click(toggle);
      assert.equal(notices().length, 0);
      held.resolve({ ok: false, code: "unavailable" });
      await settle();
      assert.equal(notices().length, 1);

      stage = `${language} notice: an error stays, a success goes by itself`;
      const host = document.createElement("div"), timers = [], closed = [], priorTimeout = window.setTimeout;
      body.append(host);
      window.setTimeout = (run, ms) => { timers.push({ run, ms }); return timers.length; };
      try {
        const say = (text, tone) => showToast(host, { text, tone, closeLabel: t.close, ms: SHORT_TOAST, closed: () => closed.push(text) });
        say("one", "error"); say("two", "error");
        assert.equal(timers.length, 0);
        assert.deepEqual(allWithClass(host, "text").map(node => node.textContent), ["two"]);
        assert.equal(withClass(host, "toast").getAttribute("role"), "alert");
        say(t.passwordChanged);
        const done = withClass(host, "toast");
        assert.equal(done.getAttribute("role"), "status"); assert.equal(done.classList.contains("error"), false);
        assert.equal(allWithClass(host, "toast").length, 1);
        assert.deepEqual(timers.map(timer => timer.ms), [5000]);
        assert.deepEqual(closed, []);
        timers[0].run();
        assert.equal(allWithClass(host, "toast").length, 0);
        assert.deepEqual(closed, [t.passwordChanged]);
      } finally { window.setTimeout = priorTimeout; }
      // Leaving Settings takes the notice with it.
      mount(settingsScreen, t, language);
      assert.equal(allWithClass(settings, "toast").length, 0);

      stage = `${language} Settings choice during a save`;
      const first = Promise.withResolvers(); saves.length = 0;
      bridge.saveSettings = next => { saves.push(next); return saves.length === 1 ? first.promise : Promise.resolve({ ok: true }); };
      const priorSync = view.sync; view.sync = async () => {};
      const hurried = mount(settingsScreen, t, language); await settle();
      click(find(hurried, "aria-label", `${house(language).idleRow}: ${t.idleChoice(15)}`));
      key(find(body, "role", "menu"), "ArrowDown"); click(document.activeElement);
      click(find(hurried, "aria-label", house(language).lastAppRow));
      assert.equal(find(hurried, "aria-label", house(language).lastAppRow).getAttribute("aria-checked"), "true");
      assert.deepEqual(saves, [{ ...state.settings, idleMinutes: 30 }]);
      first.resolve({ ok: true }); await settle(); await settle();
      assert.deepEqual(saves.at(-1), { ...state.settings, idleMinutes: 30, lockWithLastApp: true }); assert.equal(saves.length, 2);
      assert.equal(find(hurried, "aria-label", house(language).lastAppRow).getAttribute("aria-checked"), "true");
      view.sync = priorSync;

      stage = `${language} title bar: no menu, and the update button`;
      const installs = []; const priorInstall = bridge.installUpdate; bridge.installUpdate = async () => { installs.push(1); return { ok: true }; };
      const bar = mount(context => titleBar(context, "open"), t, language);
      assert.equal(descendants(bar).some(node => node.getAttribute("aria-haspopup") === "menu"), false);
      assert.equal(allWithClass(bar, "v-update").length, 0);
      for (const mode of ["open", "none", "locked"]) {
        const ready = mount(context => titleBar({ ...context, state: { ...context.state, update: "1.2.0 beta (build 2)" } }, mode), t, language);
        click(withClass(ready, "v-update"));
      }
      assert.equal(installs.length, 3); bridge.installUpdate = priorInstall;

      stage = `${language} the recovery screen: back, and erasing without the key`;
      flow.unlock = "recovery";
      const recovery = mount(recoveryUnlock, t, language);
      await settle();
      assert.equal(document.activeElement, find(recovery, "name", "recovery"));
      const forget = descendants(recovery).find(node => node.tag === "button" && node.textContent === house(language).eraseWithout);
      assert.ok(forget.classList.contains("danger"));
      click(descendants(recovery).find(node => node.tag === "button" && label(node) === t.back));
      assert.equal(flow.unlock, "locked");

      stage = `${language} erase confirmation input and navigation`;
      const confirm = language === "en" ? "DELETE" : "BORRAR", other = language === "en" ? "BORRAR" : "DELETE";
      const challenge = "00000000-0000-4000-8000-000000000020";
      bridge.erasePreview = async () => ({ ok: true, preview: { challenge, word: confirm, expiresAt: Date.now() + 10000,
        entries: null, hello: false, apps: [], cosmic: { sync: false, signedIn: false }, local: { isDefault: true } } });
      const calls = [], answerErase = Promise.withResolvers();
      bridge.eraseStart = input => { calls.push(input); return answerErase.promise; };
      const buildErase = context => eraseConfirmation(context, "locked");
      const openLockedErase = () => {
        const screen = mount(recoveryUnlock, t, language);
        click(descendants(screen).find(node => node.tag === "button" && node.textContent === house(language).eraseWithout));
        assert.equal(flow.erase, "locked");
        return mount(buildErase, t, language);
      };
      const firstErase = openLockedErase();
      await settle();
      const edit = (root, value, inputType) => {
        const field = find(root, "name", "erase-word");
        field.value = value;
        field.dispatchEvent(Object.assign(new Event("input"), { inputType }));
      };
      const post = root => descendants(root).find(node => node.tag === "form").dispatchEvent(new Event("submit", { cancelable: true }));
      const eraseButton = root => find(root, "type", "submit");
      for (const wrong of [other, confirm.toLowerCase(), ` ${confirm}`, `${confirm} `]) {
        edit(firstErase, wrong, "insertText");
        assert.equal(eraseButton(firstErase).disabled, true);
        post(firstErase);
      }
      assert.equal(calls.length, 0);
      edit(firstErase, confirm, "insertFromPaste");
      assert.equal(eraseButton(firstErase).disabled, false);
      assert.equal(key(firstErase, "Enter", true), false);
      assert.equal(key(firstErase, "Escape"), false);
      assert.equal(flow.erase, undefined);
      const currentErase = openLockedErase();
      await settle();
      assert.equal(find(currentErase, "name", "erase-word").value, "");
      assert.equal(eraseButton(currentErase).disabled, true);
      post(firstErase);
      assert.equal(calls.length, 0);
      edit(currentErase, confirm, "insertFromPaste");
      assert.equal(key(currentErase, "Enter"), true);
      post(currentErase);
      post(currentErase);
      assert.deepEqual(calls, [{ challenge, word: confirm, removeCopies: false }]);
      assert.equal(eraseButton(currentErase).disabled, true);
      assert.equal(find(currentErase, "name", "erase-word").value, "");
      mount(settingsScreen, t, language);
      answerErase.resolve({ ok: false, code: "erase_changed" });
      await settle();
    }
  } finally {
    closePopovers();
    for (const leave of cleanups.splice(0)) leave();
    flow.erase = undefined;
    flow.unlock = "locked";
    resetSession(); Object.assign(view, previousView);
    for (const name of bridgeKeys) {
      if (Object.hasOwn(originals, name)) Object.defineProperty(bridge, name, originals[name]);
      else delete bridge[name];
    }
  }
} catch (error) {
  console.error(`Vault app Settings failed at ${stage}.`);
  if (error?.stack) console.error(String(error.stack).split("\n").slice(0, 8).join("\n"));
  throw new Error("Settings acceptance check failed");
} finally {
  if (priorDocument === undefined) delete globalThis.document; else globalThis.document = priorDocument;
  if (priorWindow === undefined) delete globalThis.window; else globalThis.window = priorWindow;
}
