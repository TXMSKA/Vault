import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { en, es } from "../src/renderer/i18n.ts";
import { house } from "../src/renderer/house-words.ts";
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
import { SHAPES, accepts } from "../src/main/validate.ts";

// Phones in Settings and the window that pairs one, in both languages, over a headless DOM and a stubbed bridge.
const counts = { checks: 0 };
const check = Object.fromEntries(["equal", "deepEqual", "ok", "match", "doesNotMatch"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));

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
  querySelectorAll(selector) { const tags = selector.split(",").map(tag => tag.trim()); return descendants(this).filter(node => tags.includes(node.tag)); }
  querySelector(tag) { return descendants(this).find(node => node.tag === tag) ?? null; }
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
  select() { this.selected = true; }
  get value() { return this.typed ?? this.getAttribute("value") ?? ""; }
  set value(text) { this.typed = String(text); }
  getBoundingClientRect() { return { top: this.top, left: 120, right: 260, bottom: this.top + 32 }; }
  scrollIntoView(options) { this.scrolled = options; }
}
const descendants = root => root.children.flatMap(child => child instanceof Element ? [child, ...descendants(child)] : []);
const find = (root, key, value) => descendants(root).find(node => node.getAttribute(key) === value);
const withClass = (root, name) => descendants(root).find(node => node.classList.contains(name));
const allWithClass = (root, name) => descendants(root).filter(node => node.classList.contains(name));
const byTag = (root, tag) => descendants(root).filter(node => node.tag === tag);
const click = node => node.dispatchEvent(new Event("click", { cancelable: true }));
const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
// A busy computer runs a short timer late: wait for the state itself. The checks after it still decide.
const until = async ready => { for (let n = 0; n < 500 && !ready(); n++) await settle(10); };
const body = new Element("body");
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Date.now();
const iso = minutesAgo => new Date(now - minutesAgo * 60000).toISOString();
const phone = (n, name = `Phone ${n}`, unlock = "off") => ({ id: uuid(n), name, pairedAt: iso(60 * 24 * n), lastSeen: iso(n), unlock });

const priorDocument = globalThis.document, priorWindow = globalThis.window;
globalThis.document = Object.assign(new EventTarget(), { body, activeElement: null, createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) });
globalThis.window = Object.assign(new EventTarget(), { vault: {}, innerWidth: 900, innerHeight: 700 });
let stage = "load";
try {
  const { phonesSection, openPairing, PHONES_MAX } = await import("../src/renderer/phones.ts");
  const { bridge, view } = await import("../src/renderer/ui.ts");
  const originals = Object.getOwnPropertyDescriptors(bridge), previousView = { ...view };
  const names = ["remotePhones", "remotePhoneRemove", "remotePhoneRename", "remotePairStart", "remotePairWait", "remotePairCancel", "remotePhoneUnlock", "entryCopySelection"];
  const modals = [], cleanups = [];
  view.modal = dialog => { modals.push(dialog); body.replaceChildren(...dialog ? [dialog] : []); };
  view.leave = cleanup => cleanups.push(cleanup);
  const lastModal = () => modals.at(-1);
  const says = text => () => !!lastModal()?.textContent.includes(text);
  try {
    for (const [language, t] of [["en", en], ["es", es]]) {
      const context = { state: { language }, t };
      const mountRow = async phones => {
        for (const leave of cleanups.splice(0)) leave();
        bridge.remotePhones = async () => ({ ok: true, phones });
        const failures = [], root = phonesSection(context, { failed: code => failures.push(code) });
        body.replaceChildren(root); await settle();
        return { root, failures };
      };
      const words = house(language), name = row => byTag(row, "strong")[0], lineOf = row => allWithClass(row, "v-line")[0]?.textContent;
      const listed = [];
      stage = `${language} phones row: none`;
      let { root } = await mountRow([]);
      check.equal(root.hidden, false);
      check.ok(descendants(root).some(node => node.tag === "button" && node.textContent === words.linkFirst));
      check.equal(descendants(root).some(node => node.classList.contains("phone-row")), false);

      stage = `${language} phones row: one`;
      ({ root } = await mountRow([phone(1)]));
      let rows = allWithClass(root, "phone-row");
      check.equal(rows.length, 1);
      check.equal(name(rows[0]).textContent, "Phone 1");
      check.ok(rows[0].textContent.includes(words.lastUse(words.inMinutes(1))), rows[0].textContent);
      check.equal(lineOf(rows[0]), words.unlockOnPhone);
      const dots = withClass(rows[0], "v-dots");
      check.equal(dots.getAttribute("aria-label"), words.optionsOf("Phone 1")); check.equal(dots.getAttribute("aria-haspopup"), "menu");
      for (const leave of cleanups.splice(0)) leave();
      bridge.remotePhones = async () => ({ ok: true, phones: [phone(1), phone(2)] });
      phonesSection(context, { failed() {}, listed: count => listed.push(count) }); await settle(); check.deepEqual(listed, [2], "the category says how many are linked");

      stage = `${language} phones row: unlocking, by state`;
      check.equal(allWithClass(rows[0], "allow").length, 0);
      const form = () => descendants(lastModal()).find(node => node.tag === "form"), send = async () => { form().dispatchEvent(new Event("submit", { cancelable: true })); await settle(); await settle(); };
      const unlocks = []; let reply = { ok: true };
      bridge.remotePhoneUnlock = async input => { unlocks.push(input); return reply; };
      ({ root } = await mountRow([phone(1, "Phone 1", "ready"), phone(2, "Phone 2", "on")]));
      rows = allWithClass(root, "phone-row");
      check.equal(lineOf(rows[0]), words.unlockMissing);
      const allow = withClass(rows[0], "allow"), remove = find(rows[1], "aria-label", t.phoneDisallowFrom("Phone 2"));
      check.equal(allow.textContent, t.allow); check.equal(allow.getAttribute("aria-label"), t.phoneAllowFrom("Phone 1"));
      check.equal(remove.getAttribute("role"), "switch"); check.equal(remove.getAttribute("aria-checked"), "true");
      modals.length = 0; click(remove); await settle();
      check.deepEqual(unlocks.splice(0), [{ id: uuid(2) }]); check.equal(modals.length, 0, "taking it away asks nothing");
      click(allow); await settle();
      check.equal(withClass(lastModal(), "h").textContent, t.allowTitle); check.equal(withClass(lastModal(), "rwho").textContent, "Phone 1"); check.equal(withClass(lastModal(), "rwho").getAttribute("title"), "Phone 1");
      check.ok(lastModal().textContent.includes(t.allowBody));
      check.deepEqual(byTag(withClass(lastModal(), "actions"), "button").map(node => node.textContent), [t.cancel, t.allowYes]);
      await send(); check.equal(unlocks.length, 0, "nothing is sent without a password");
      const secret = byTag(lastModal(), "input")[0]; check.equal(secret.getAttribute("type"), "password");
      reply = { ok: false, code: "wrong_password" }; secret.value = "Synthetic master password"; await send();
      check.deepEqual(unlocks.splice(0), [{ id: uuid(1), password: "Synthetic master password" }]); check.equal(secret.value, ""); check.ok(lastModal().textContent.includes(t.passwordWrong));
      reply = { ok: false, code: "not_ready" }; secret.value = "Synthetic master password"; await send(); check.ok(lastModal().textContent.includes(t.allowNotReady));
      reply = { ok: true }; secret.value = "Synthetic master password"; await send(); check.equal(lastModal(), undefined);
      unlocks.length = 0;

      stage = `${language} phones row: few, five and the limit`;
      ({ root } = await mountRow([phone(1), phone(2), phone(3)]));
      check.equal(allWithClass(root, "phone-row").length, 3);
      ({ root } = await mountRow(Array.from({ length: PHONES_MAX }, (_, i) => phone(i + 1))));
      check.equal(allWithClass(root, "phone-row").length, 5);
      const pairButton = descendants(root).find(node => node.tag === "button" && node.textContent === words.linkOther);
      check.equal(pairButton.disabled, true); check.ok(root.textContent.includes(t.phonesFull));

      stage = `${language} phones row: a long name stays one line with its full text`;
      const long = "Alex's very long phone name ".repeat(8).trim();
      ({ root } = await mountRow([phone(1, long)]));
      const strong = name(allWithClass(root, "phone-row")[0]);
      check.equal(strong.textContent, long); check.equal(strong.getAttribute("title"), long);

      stage = `${language} phones row: the service cannot be asked`;
      for (const leave of cleanups.splice(0)) leave();
      bridge.remotePhones = async () => ({ ok: false, code: "unavailable" });
      const hidden = phonesSection(context, { failed() {} }); await settle();
      check.equal(hidden.hidden, true);
      bridge.remotePhones = async () => { throw new Error("gone"); };
      const gone = phonesSection(context, { failed() {} }); await settle();
      check.equal(gone.hidden, true);

      stage = `${language} unpair asks first`;
      let list = [phone(1), phone(2)]; const removed = [];
      // Unpair sits behind the phone's "..." button.
      const unpairOf = async who => { click(find(root, "aria-label", words.optionsOf(who))); await settle(); click(allWithClass(body, "menu-item").find(node => node.textContent === t.phoneUnpair)); await settle(); };
      for (const leave of cleanups.splice(0)) leave();
      bridge.remotePhones = async () => ({ ok: true, phones: list });
      bridge.remotePhoneRemove = async input => { removed.push(input.id); return removed.length === 1 ? { ok: true } : { ok: false, code: "unavailable" }; };
      const failures = []; root = phonesSection(context, { failed: code => failures.push(code) }); body.replaceChildren(root); await settle();
      await unpairOf("Phone 1");
      let dialog = lastModal();
      check.equal(removed.length, 0);
      check.equal(withClass(dialog, "h").textContent, t.phoneUnpairTitle); check.ok(dialog.textContent.includes(t.phoneUnpairBody("Phone 1")));
      // The danger question: a red phone tile beside the title, and Unpair drawn filled.
      check.ok(withClass(dialog, "rtile").classList.contains("danger"));
      const unpairYes = byTag(dialog, "button").find(node => node.textContent === t.phoneUnpair);
      check.ok(["btn", "danger", "solid", "action"].every(name => unpairYes.classList.contains(name)));
      const no = byTag(dialog, "button").find(node => node.textContent === t.cancel); click(no); await settle();
      check.equal(removed.length, 0); check.equal(lastModal(), undefined);
      await unpairOf("Phone 1");
      list = [phone(2)];
      descendants(lastModal()).find(node => node.tag === "form").dispatchEvent(new Event("submit", { cancelable: true })); await settle(); await settle();
      check.deepEqual(removed, [uuid(1)]);
      check.equal(allWithClass(root, "phone-row").length, 1);
      await unpairOf("Phone 2");
      descendants(lastModal()).find(node => node.tag === "form").dispatchEvent(new Event("submit", { cancelable: true })); await settle(); await settle();
      check.deepEqual(failures, ["unavailable"]);

      stage = `${language} rename a device`;
      for (const leave of cleanups.splice(0)) leave();
      let devices = [{ ...phone(1, "iPad"), family: "tablet" }]; const renames = []; let answered = { ok: false, code: "unavailable" };
      bridge.remotePhones = async () => ({ ok: true, phones: devices });
      bridge.remotePhoneRename = async input => { renames.push(input); if (answered.ok) devices = [{ ...devices[0], name: input.name }]; return answered; };
      modals.length = 0; root = phonesSection(context, { failed() {} }); body.replaceChildren(root); await settle();
      click(find(root, "aria-label", words.optionsOf("iPad"))); await settle();
      const items = allWithClass(body, "menu-item").map(node => node.textContent); check.deepEqual(items.slice(-2), [t.phoneRename, t.phoneUnpair]);
      click(allWithClass(body, "menu-item").find(node => node.textContent === t.phoneRename)); await settle();
      dialog = lastModal();
      check.equal(withClass(dialog, "h").textContent, t.phoneRename); check.equal(withClass(dialog, "rwho").textContent, "iPad");
      const nameInput = byTag(dialog, "input")[0], saveName = byTag(dialog, "button").find(node => node.textContent === t.save);
      check.equal(document.activeElement, nameInput); check.equal(nameInput.selected, true);
      check.equal(nameInput.value, "iPad"); check.equal(saveName.disabled, true);
      const typed = async value => { nameInput.value = value; nameInput.dispatchEvent(new Event("input")); await settle(); };
      const enter = async () => { descendants(dialog).find(node => node.tag === "form").dispatchEvent(new Event("submit", { cancelable: true })); await settle(); await settle(); };
      await typed("   "); check.equal(saveName.disabled, true); await enter(); check.equal(renames.length, 0);
      await typed(" Studio "); check.equal(saveName.disabled, false); await enter();
      check.deepEqual(renames.splice(0), [{ id: uuid(1), name: "Studio" }]); check.ok(lastModal(), "a failure keeps the dialog");
      answered = { ok: false, code: "invalid" }; await enter(); check.ok(dialog.textContent.includes(t.phoneNameInvalid));
      const saving = Promise.withResolvers();
      bridge.remotePhoneRename = async input => { await saving.promise; devices = [{ ...devices[0], name: input.name }]; return { ok: true }; };
      await enter();
      dialog.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }));
      check.equal(lastModal(), dialog);
      saving.resolve(); await settle(); await settle();
      check.equal(lastModal(), undefined); check.equal(document.activeElement, find(root, "aria-label", words.optionsOf("Studio")));

      stage = `${language} any other question keeps the plain header and the outlined button`;
      const { confirm } = await import("../src/renderer/overlays.ts");
      const answer = confirm(t, { title: "Question", body: "Body", yes: "Yes", danger: true }); await settle();
      dialog = lastModal();
      check.equal(allWithClass(dialog, "rtile").length, 0); check.equal(withClass(dialog, "h").textContent, "Question");
      const plainYes = byTag(dialog, "button").find(node => node.textContent === "Yes");
      check.ok(plainYes.classList.contains("danger")); check.equal(plainYes.classList.contains("solid"), false);
      click(byTag(dialog, "button").find(node => node.textContent === t.cancel)); check.equal(await answer, false);

      // ---- the pairing window ------------------------------------------------------------------------------------------------------
      const pairing = (expiresInMs = 5 * 60000) => ({ ok: true, id: uuid(77), link: "https://vault.txmska.com/#p=AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", code: "ABCD-EFGH-JKMN", computer: "Alex's computer", expiresAt: new Date(Date.now() + expiresInMs).toISOString() });
      const stub = (waits, start = pairing()) => {
        const calls = { start: 0, wait: 0, cancel: [], copied: [] };
        bridge.remotePairStart = async () => { calls.start++; return typeof start === "function" ? start(calls.start) : start; };
        bridge.remotePairWait = async () => { const next = waits[Math.min(calls.wait++, waits.length - 1)]; return next; };
        bridge.remotePairCancel = async input => { calls.cancel.push(input.id); return { ok: true }; };
        bridge.entryCopySelection = async input => { calls.copied.push(input.text); return { ok: true }; };
        return calls;
      };

      stage = `${language} pairing: waiting`;
      modals.length = 0;
      let calls = stub([{ ok: true, state: "pending" }]);
      let events = { done: 0 }, handle = openPairing(context, { interval: 5, done: () => events.done++ });
      await until(says("ABCD-EFGH-JKMN"));
      dialog = lastModal();
      check.equal(withClass(dialog, "h").textContent, words.pairHeading); check.ok(withClass(dialog, "rwho").textContent.startsWith(words.pairExpiresIn("")), withClass(dialog, "rwho").textContent);
      check.ok(withClass(dialog, "rtile"));
      const svg = descendants(dialog).find(node => node.tag === "svg" && node.getAttribute("role") === "img"); check.ok(svg);
      check.equal(svg.getAttribute("width"), "192"); check.equal(svg.getAttribute("role"), "img"); check.equal(svg.getAttribute("aria-label"), t.pairQr);
      check.equal(withClass(dialog, "code").textContent, "ABCD-EFGH-JKMN");
      check.ok(dialog.textContent.includes(t.pairOn("Alex's computer")));
      check.ok(dialog.textContent.includes(t.pairWaiting)); check.ok(withClass(dialog, "spin"));
      check.deepEqual(byTag(withClass(dialog, "actions"), "button").map(node => node.textContent), [t.cancel]);
      click(byTag(dialog, "button").find(node => node.textContent === t.pairCodeCopy)); await settle();
      check.deepEqual(calls.copied, ["ABCD-EFGH-JKMN"]); check.ok(dialog.textContent.includes(t.pairCodeCopied));
      for (let waited = 0; waited < 100 && calls.wait < 2; waited++) await settle(10); check.ok(calls.wait >= 2);
      click(byTag(withClass(dialog, "actions"), "button")[0]); await settle();
      check.deepEqual(calls.cancel, [uuid(77)]); check.equal(lastModal(), undefined);
      const asked = calls.wait; await settle(150); check.equal(calls.wait, asked, "polling stops when the window closes");

      stage = `${language} pairing: paired`;
      calls = stub([{ ok: true, state: "pending" }, { ok: true, state: "paired", phone: "Alex's iPhone" }]); events = { done: 0 };
      openPairing(context, { interval: 5, done: () => events.done++ }); await until(says(t.pairDone("Alex's iPhone")));
      dialog = lastModal();
      check.ok(dialog.textContent.includes(t.pairDone("Alex's iPhone"))); check.equal(events.done, 1); check.equal(withClass(dialog, "rwho").textContent, words.pairedSubtitle);
      check.equal(descendants(dialog).some(node => node.tag === "svg" && node.getAttribute("role") === "img"), false);
      check.deepEqual(byTag(withClass(dialog, "actions"), "button").map(node => node.textContent), [t.close]);
      click(byTag(withClass(dialog, "actions"), "button")[0]); await settle();
      check.deepEqual(calls.cancel, [], "a finished pairing is not cancelled"); check.equal(lastModal(), undefined);

      stage = `${language} pairing: the phone sets up unlocking while the window is open`;
      for (const [choice, expected] of [[t.allowNot, 0], [t.allowYes, 1]]) {
        let list = [phone(1)];
        bridge.remotePhones = async () => ({ ok: true, phones: list });
        calls = stub([{ ok: true, state: "paired", phone: "Phone 2" }]); events = { done: 0 }; unlocks.length = 0;
        openPairing(context, { interval: 5, done: () => events.done++ }); await until(says(t.pairDone("Phone 2")));
        await settle(30); check.equal(byTag(lastModal(), "input").length, 0, "nothing is offered before the phone is ready");
        // Another phone that was already there and ready is not the one this window paired.
        list = [phone(1, "Phone 1", "ready"), phone(2, "Phone 2", "off")]; await settle(30); check.equal(byTag(lastModal(), "input").length, 0);
        list = [phone(1), phone(2, "Phone 2", "ready")]; await until(() => byTag(lastModal(), "input").length === 1);
        dialog = lastModal();
        check.equal(withClass(dialog, "h").textContent, t.allowTitle); check.equal(withClass(dialog, "rwho").textContent, "Phone 2"); check.ok(dialog.textContent.includes(t.allowBody));
        check.deepEqual(byTag(withClass(dialog, "actions"), "button").map(node => node.textContent), [t.allowNot, t.allowYes]);
        if (expected) {
          byTag(dialog, "input")[0].value = "Synthetic master password"; await send();
          check.deepEqual(unlocks, [{ id: uuid(2), password: "Synthetic master password" }]); check.ok(dialog.textContent.includes(t.phoneAllowed("Phone 2"))); check.equal(events.done, 2);
          check.deepEqual(byTag(withClass(dialog, "actions"), "button").map(node => node.textContent), [t.close]);
        }
        click(byTag(withClass(dialog, "actions"), "button").find(node => node.textContent === (expected ? t.close : choice))); await settle();
        check.equal(lastModal(), undefined); check.equal(unlocks.length, expected); check.deepEqual(calls.cancel, []);
      }
      bridge.remotePhones = async () => ({ ok: true, phones: [] });

      stage = `${language} pairing: failed, then a new code`;
      calls = stub([{ ok: true, state: "failed" }], n => ({ ...pairing(), id: uuid(70 + n) }));
      openPairing(context, { interval: 5 }); await until(says(t.pairFailed));
      dialog = lastModal();
      check.ok(dialog.textContent.includes(t.pairFailed)); check.equal(withClass(dialog, "rwho").textContent, t.pairSubtitleFailed);
      check.deepEqual(byTag(withClass(dialog, "actions"), "button").map(node => node.textContent), [t.close, t.pairNew]);
      calls.wait = 0; bridge.remotePairWait = async () => ({ ok: true, state: "pending" });
      const retry = byTag(withClass(dialog, "actions"), "button")[1]; retry.focus();
      click(retry); await until(says("ABCD-EFGH-JKMN"));
      // The Retry button that had the keyboard is gone: the window holds the focus, so Escape and Tab still reach it.
      check.equal(document.activeElement?.tag, "form");
      check.equal(calls.start, 2); check.equal(withClass(lastModal(), "code").textContent, "ABCD-EFGH-JKMN"); check.ok(withClass(lastModal(), "rwho").textContent.startsWith(words.pairExpiresIn("")));
      click(byTag(withClass(lastModal(), "actions"), "button")[0]); await settle();
      check.deepEqual(calls.cancel, [uuid(72)]);

      stage = `${language} pairing: expired, by the service and by the clock`;
      calls = stub([{ ok: true, state: "expired" }]);
      openPairing(context, { interval: 5 }); await until(says(t.pairExpired));
      dialog = lastModal(); check.ok(dialog.textContent.includes(t.pairExpired)); check.equal(withClass(dialog, "rwho").textContent, t.pairSubtitleExpired);
      check.deepEqual(byTag(withClass(dialog, "actions"), "button").map(node => node.textContent), [t.close, t.pairNew]);
      click(byTag(withClass(dialog, "actions"), "button")[0]); await settle();
      calls = stub([{ ok: true, state: "pending" }], pairing(20));
      openPairing(context, { interval: 5 }); await until(says(t.pairExpired));
      dialog = lastModal(); check.ok(dialog.textContent.includes(t.pairExpired)); check.equal(withClass(dialog, "rwho").textContent, t.pairSubtitleExpired);
      click(byTag(withClass(dialog, "actions"), "button")[0]); await settle();

      stage = `${language} pairing: the service refuses`;
      calls = stub([{ ok: true, state: "pending" }], { ok: false, code: "locked" });
      events = { done: 0, failed: [] };
      openPairing(context, { interval: 5 }); await until(says(t.pairSubtitleFailed));
      dialog = lastModal(); check.ok(withClass(dialog, "notice")); check.equal(withClass(dialog, "rwho").textContent, t.pairSubtitleFailed); check.equal(descendants(dialog).some(node => node.tag === "svg" && node.getAttribute("role") === "img"), false);
      click(byTag(withClass(dialog, "actions"), "button")[0]); await settle();

      stage = `${language} pairing: the pairing server out of reach`;
      const offline = language === "en" ? "Couldn't reach vault.txmska.com. Check the connection and try again." : "No se pudo llegar a vault.txmska.com. Revisar la conexión y volver a intentar.";
      check.equal(t.pairOffline, offline);
      for (const break_ of ["start answers", "start throws", "wait answers", "wait throws"]) {
        calls = stub([{ ok: true, state: "pending" }]);
        const gone = async () => { throw new Error("gone"); }, refused = async () => ({ ok: false, code: "unavailable" });
        if (break_.startsWith("start")) bridge.remotePairStart = break_.endsWith("throws") ? gone : refused;
        else bridge.remotePairWait = break_.endsWith("throws") ? gone : refused;
        // The window says it; its caller is told nothing to repeat behind it.
        const section = phonesSection(context, { failed: code => check.fail(`the page was told ${code}`) }); body.replaceChildren(section); await settle();
        click(descendants(section).find(node => node.tag === "button" && [words.linkFirst, words.linkOther].includes(node.textContent))); await until(says(offline));
        dialog = lastModal(); check.ok(dialog.textContent.includes(offline), break_); check.equal(dialog.textContent.includes(t.unavailable), false);
        check.deepEqual(byTag(withClass(dialog, "actions"), "button").map(node => node.textContent), [t.close, t.pairNew]);
        click(byTag(withClass(dialog, "actions"), "button")[0]); await settle();
      }

      stage = `${language} pairing: Escape closes and cancels`;
      calls = stub([{ ok: true, state: "pending" }]); openPairing(context, { interval: 5 }); await until(says("ABCD-EFGH-JKMN"));
      lastModal().dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" })); await settle();
      check.equal(lastModal(), undefined); check.deepEqual(calls.cancel, [uuid(77)]);
    }
    stage = "bridge validation";
    for (const name of ["remotePairStart", "remotePhones"]) { check.equal(SHAPES[name], null); check.equal(accepts(name, undefined), true); check.equal(accepts(name, {}), false); check.equal(accepts(name, null), false); }
    for (const name of ["remotePairWait", "remotePairCancel", "remotePhoneRemove"]) {
      const id = uuid(5);
      check.equal(accepts(name, { id }), true); check.equal(accepts(name, { id: id.toUpperCase() }), true);
      check.equal(accepts(name, { id: "nope" }), false); check.equal(accepts(name, {}), false); check.equal(accepts(name, undefined), false);
      check.equal(accepts(name, { id, extra: 1 }), false); check.equal(accepts(name, { id: 5 }), false); check.equal(accepts(name, [id]), false);
    }
    stage = "bridge validation of unlocking";
    { const id = uuid(5);
      check.equal(accepts("remotePhoneUnlock", { id }), true); check.equal(accepts("remotePhoneUnlock", { id, password: "x" }), true);
      for (const bad of [undefined, {}, { password: "x" }, { id, password: "" }, { id, password: 5 }, { id, password: "x".repeat(129) }, { id: "nope" }, { id, extra: 1 }]) check.equal(accepts("remotePhoneUnlock", bad), false); }
  } finally {
    for (const leave of cleanups.splice(0)) leave();
    Object.assign(view, previousView);
    for (const name of names) { if (Object.hasOwn(originals, name)) Object.defineProperty(bridge, name, originals[name]); else delete bridge[name]; }
  }
} catch (error) {
  console.error(`Vault app Phones failed at ${stage}.`);
  if (error?.stack) console.error(error.stack.split("\n").slice(0, 4).join("\n"));
  throw new Error("Phones acceptance check failed");
} finally {
  if (priorDocument === undefined) delete globalThis.document; else globalThis.document = priorDocument;
  if (priorWindow === undefined) delete globalThis.window; else globalThis.window = priorWindow;
}
export { counts };
