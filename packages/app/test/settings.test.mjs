import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { en, es } from "../src/renderer/i18n.ts";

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
  const { locked, recoveryUnlock } = await import("../src/renderer/unlock.ts");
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
      const wide = withClass(page, "settings-nav-wide"), narrow = withClass(page, "settings-nav-narrow");
      assert.deepEqual(wide.children.map(link => link.textContent), [t.accountTitle, t.securityTitle, t.dataTitle, t.generalTitle]);
      assert.deepEqual(narrow.children.map(link => link.textContent), wide.children.map(link => link.textContent));
      assert.equal(find(wide, "aria-current", "location").textContent, t.accountTitle);
      click(find(narrow, "href", "#settings-general"));
      assert.equal(find(wide, "aria-current", "location").textContent, t.generalTitle);
      assert.deepEqual(find(page, "id", "settings-general").scrolled, { block: "start" });
      const retranslated = mount(settingsScreen, language === "en" ? es : en, language === "en" ? "es" : "en");
      await settle();
      assert.deepEqual(find(retranslated, "id", "settings-general").scrolled, { block: "start" });
      const rebuilt = mount(settingsScreen, t, language), scroll = withClass(rebuilt, "settings-scroll");
      await settle();
      scroll.top = 36;
      for (const [anchor, top] of [["account", -200], ["security", 130], ["data", 157], ["general", 270]]) find(rebuilt, "id", `settings-${anchor}`).top = top;
      scroll.dispatchEvent(new Event("scroll"));
      assert.equal(session.settingsAnchor, "security");
      find(rebuilt, "id", "settings-data").top = 156;
      scroll.dispatchEvent(new Event("scroll"));
      assert.equal(session.settingsAnchor, "data");
      const data = find(rebuilt, "id", "settings-data");
      const eraseCard = descendants(data).find(node => node.classList.contains("settings-card") && node.classList.contains("danger"));
      assert.equal(find(eraseCard, "role", "status").textContent, t.eraseEntries(0));
      click(descendants(data).find(node => node.tag === "button" && node.textContent === t.import));
      assert.equal(session.page, "import");
      const entry = mount(importScreen, t, language);
      click(find(entry, "aria-label", t.backToList));
      assert.equal(session.page, "settings");
      assert.equal(session.settingsAnchor, "data");

      stage = `${language} Settings failed save`;
      const saves = [], answer = Promise.withResolvers();
      bridge.saveSettings = next => { saves.push(next); return answer.promise; };
      const settings = mount(settingsScreen, t, language);
      await settle();
      const toggle = find(settings, "aria-label", t.lastAppTitle);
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
      assert.ok(settings.children.includes(warning));
      assert.equal(warning.getAttribute("role"), "alert");
      assert.ok(warning.classList.contains("error"));
      assert.equal(withClass(warning, "text").textContent, t.unavailable);
      assert.equal(withClass(settings, "settings-column").children.every(node => node.tag === "section"), true);
      assert.equal(document.activeElement === warning, false);
      click(find(warning, "aria-label", t.close));
      assert.equal(notices().length, 0);
      bridge.saveSettings = async next => { saves.push(next); throw new Error("unavailable"); };
      const idle = find(settings, "aria-label", `${t.idleTitle}: ${t.idleChoice(15)}`);
      click(idle);
      const choices = find(body, "role", "menu");
      assert.equal(label(document.activeElement), t.idleChoice(15));
      key(choices, "ArrowDown"); click(document.activeElement);
      assert.equal(label(idle), `${t.idleTitle}: ${t.idleChoice(30)}`);
      await settle();
      assert.deepEqual(saves.at(-1), { ...state.settings, idleMinutes: 30 });
      assert.equal(label(idle), `${t.idleTitle}: ${t.idleChoice(15)}`);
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
      click(find(hurried, "aria-label", `${t.idleTitle}: ${t.idleChoice(15)}`));
      key(find(body, "role", "menu"), "ArrowDown"); click(document.activeElement);
      click(find(hurried, "aria-label", t.lastAppTitle));
      assert.equal(find(hurried, "aria-label", t.lastAppTitle).getAttribute("aria-checked"), "true");
      assert.deepEqual(saves, [{ ...state.settings, idleMinutes: 30 }]);
      first.resolve({ ok: true }); await settle(); await settle();
      assert.deepEqual(saves.at(-1), { ...state.settings, idleMinutes: 30, lockWithLastApp: true }); assert.equal(saves.length, 2);
      assert.equal(find(hurried, "aria-label", t.lastAppTitle).getAttribute("aria-checked"), "true");
      view.sync = priorSync;

      stage = `${language} title menu keyboard and routing`;
      const bar = mount(context => titleBar(context, "open"), t, language);
      const trigger = find(bar, "aria-label", t.menu);
      click(trigger);
      await settle();
      const menu = find(body, "role", "menu");
      const items = menu.children.filter(node => node.getAttribute("role") === "menuitem");
      assert.deepEqual(items.map(label), [t.accountTitle, t.menuGenerator, t.menuImport, t.menuSettings, `${t.menuUpdates}${state.version}`, t.lock]);
      assert.equal(items[0].textContent.includes("Ana Ruiz"), true);
      assert.equal(document.activeElement, items[0]);
      key(menu, "ArrowDown"); assert.equal(document.activeElement, items[1]);
      key(menu, "Home"); assert.equal(document.activeElement, items[0]);
      key(menu, "ArrowUp"); assert.equal(document.activeElement, items[5]);
      key(menu, "Home"); key(menu, "End"); assert.equal(document.activeElement, items[5]);
      key(document, "Escape");
      assert.equal(document.activeElement, trigger);
      assert.equal(trigger.getAttribute("aria-expanded"), "false");
      assert.equal(menu.isConnected, false);
      session.page = "list"; session.settingsAnchor = "general";
      click(trigger); click(find(body, "aria-label", t.accountTitle));
      assert.equal(session.page, "settings");
      assert.equal(session.settingsAnchor, "account");
      assert.equal(document.activeElement, trigger);
      await settle();

      stage = `${language} account menu unavailable`;
      const healthyAccount = bridge.accountStatus;
      bridge.accountStatus = async () => ({ ok: false, code: "unavailable" });
      click(trigger);
      await settle();
      const unavailable = find(body, "aria-label", t.accountTitle);
      assert.equal(unavailable.textContent.includes(t.accountUnavailable), true);
      assert.ok(find(unavailable, "aria-label", t.accountWarning));
      assert.equal(document.activeElement, unavailable);
      key(document, "Escape");
      bridge.accountStatus = healthyAccount;

      stage = `${language} downloaded update`;
      const ready = mode => context => titleBar({ ...context, state: { ...context.state, update: "1.2.0 beta (build 2)" } }, mode);
      const readyBar = mount(ready("open"), t, language);
      click(find(readyBar, "aria-label", t.menuUpdateReady));
      const readyItems = find(body, "role", "menu").children.filter(node => node.getAttribute("role") === "menuitem");
      assert.equal(label(readyItems[0]), t.accountTitle);
      assert.equal(label(readyItems[4]), `${t.menuUpdate}${state.version}`);
      assert.equal(readyItems[4].classList.contains("brass"), true);
      const lockedBar = mount(ready("none"), t, language);
      click(find(lockedBar, "aria-label", t.menuUpdateReady));
      const lockedItems = find(body, "role", "menu").children;
      assert.deepEqual(lockedItems.map(label), [`${t.menuUpdate}${state.version}`]);
      assert.equal(document.activeElement, lockedItems[0]);
      await settle();

      stage = `${language} locked screen and title menu`;
      const buildLockedBar = context => titleBar(context, "locked");
      const lockedScreen = mount(context => locked({ ...context, state: { ...context.state, hello: true } }), t, language);
      await settle();
      const password = find(lockedScreen, "name", "password");
      assert.equal(document.activeElement, password);
      assert.deepEqual(descendants(lockedScreen).filter(node => node.tag === "p"), []);
      assert.deepEqual(descendants(lockedScreen).filter(node => node.tag === "button").map(label), [t.reveal, t.unlock, t.hello]);
      // The button that unlocks is inside the field, named; the title is kept for screen readers only; Windows Hello is the quiet button under the field.
      const unlock = find(lockedScreen, "type", "submit"), hello = descendants(lockedScreen).find(node => node.textContent === t.hello && node.tag === "button");
      assert.equal(label(unlock), t.unlock);
      assert.ok(withClass(lockedScreen, "input").children.includes(unlock));
      assert.equal(hello.classList.contains("quiet"), true);
      assert.equal(lockedScreen.querySelector("form").children.at(-1), hello);
      const title = withClass(lockedScreen, "h");
      assert.equal(title.textContent, t.lockedTitle); assert.equal(title.classList.contains("sr"), true);
      assert.equal(withClass(lockedScreen, "dial").getAttribute("aria-hidden"), "true");
      const actionsBar = buildLockedBar({ state: { ...state, language }, t });
      body.append(actionsBar);
      const dots = find(actionsBar, "aria-label", t.menu);
      password.value = "half typed";
      click(dots);
      const actionsMenu = find(body, "role", "menu"), [recover, erase] = actionsMenu.children;
      assert.deepEqual(actionsMenu.children.map(label), [t.useRecovery, t.erase]);
      assert.equal(withClass(body, "popover").style.width, "180px");
      assert.equal(recover.classList.contains("danger"), false);
      assert.equal(erase.classList.contains("danger"), true);
      assert.equal(document.activeElement, recover);
      key(document, "Escape");
      assert.equal(document.activeElement, dots);
      assert.equal(password.value, "half typed");
      click(dots); click(find(body, "role", "menu").children[0]);
      assert.equal(flow.unlock, "recovery");
      const recovery = mount(recoveryUnlock, t, language);
      await settle();
      assert.equal(document.activeElement, find(recovery, "name", "recovery"));
      click(descendants(recovery).find(node => node.tag === "button" && label(node) === t.back));
      assert.equal(flow.unlock, "locked");
      const updated = mount(ready("locked"), t, language), updatedDots = find(updated, "aria-label", t.menuUpdateReady);
      assert.equal(updatedDots.classList.contains("has-update"), true);
      click(updatedDots);
      const withUpdate = find(body, "role", "menu").children;
      assert.deepEqual(withUpdate.map(node => node.classList.contains("rule") ? "rule" : label(node)), [`${t.menuUpdate}${state.version}`, "rule", t.useRecovery, t.erase]);
      assert.equal(withClass(body, "popover").style.width, "264px");
      assert.equal(document.activeElement, withUpdate[0]);

      stage = `${language} erase confirmation input and navigation`;
      const confirm = language === "en" ? "DELETE" : "BORRAR", other = language === "en" ? "BORRAR" : "DELETE";
      const challenge = "00000000-0000-4000-8000-000000000020";
      bridge.erasePreview = async () => ({ ok: true, preview: { challenge, word: confirm, expiresAt: Date.now() + 10000,
        entries: null, hello: false, apps: [], cosmic: { sync: false, signedIn: false }, local: { isDefault: true } } });
      const calls = [], answerErase = Promise.withResolvers();
      bridge.eraseStart = input => { calls.push(input); return answerErase.promise; };
      const buildErase = context => eraseConfirmation(context, "locked");
      const openLockedErase = () => {
        const bar = mount(buildLockedBar, t, language);
        click(find(bar, "aria-label", t.menu));
        click(find(body, "role", "menu").children[1]);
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
  if (error?.stack) console.error(error.stack.split("\n").find(line => /\s+at .*settings\.test\.mjs:\d+:\d+/.test(line)));
  throw new Error("Settings acceptance check failed");
} finally {
  if (priorDocument === undefined) delete globalThis.document; else globalThis.document = priorDocument;
  if (priorWindow === undefined) delete globalThis.window; else globalThis.window = priorWindow;
}
