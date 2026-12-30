import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { en, es } from "../src/renderer/i18n.ts";
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
import { house } from "../src/renderer/house-words.ts";
import { createExport } from "../dist/main/export.js";
import { SHAPES, accepts } from "../dist/main/validate.js";

// The encrypted copy: what the main process does with the save dialog, the proof, the path and an abort (against a stand-in service), and the page that asks for it, in both
// languages and both modes (against a stand-in page). Every value is synthetic.
export const counts = { checks: 0 };
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "ok"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const settle = async () => { for (let turn = 0; turn < 6; turn++) await new Promise(resolve => setImmediate(resolve)); };
const good = "synthetic-long-password-1", other = "synthetic-long-password-2", master = "synthetic-master-password";

// ---- the main process: the dialog, the proof, the abort ----------------------------------------------------------------------------------------
{
  const calls = [], waiting = [];
  const service = { exportToFile: (password, path, options) => new Promise((resolve, reject) => {
    calls.push({ password, path, options });
    options.signal.addEventListener("abort", () => reject({ code: "cancelled" }), { once: true });
    waiting.push({ resolve, reject });
  }) };
  let unlocked = true, live = true, answer = "C:\\Users\\Synthetic\\Documents\\Vault backup.vault", dialogs = 0, hold;
  const exporter = createExport({ service: () => live ? service : undefined, unlocked: () => unlocked, handle: () => "4242", choose: async () => { dialogs++; if (hold) await hold.promise; return answer; } });
  const finish = (value = { entries: 3, chunks: 0, bytes: 10 }) => waiting.shift().resolve(value);
  const fail = code => waiting.shift().reject({ code });
  const next = async () => { await settle(); };
  // An open vault: the dialog first, then the service with the chosen path, a signal and the proof, since every copy needs the person.
  let run = exporter.run({ password: good, proof: { masterPassword: master } }); await next();
  check.equal(dialogs, 1); check.equal(calls.length, 1); check.equal(calls[0].password, good); check.equal(calls[0].path, answer);
  check.deepEqual(Object.keys(calls[0].options).sort(), ["proof", "signal"]); check.deepEqual(calls[0].options.proof, { masterPassword: master }); check.equal(exporter.running(), true);
  // A second one while one runs is refused and opens no dialog.
  check.deepEqual(await exporter.run({ password: other }), { ok: false, code: "busy" }); check.equal(dialogs, 1);
  finish(); check.deepEqual(await run, { ok: true }); check.equal(exporter.running(), false);
  // An open vault with no proof is refused before the dialog; Windows Hello gets the window handle as on a locked one.
  const opened = dialogs; check.deepEqual(await exporter.run({ password: good }), { ok: false, code: "locked" }); check.equal(dialogs, opened);
  run = exporter.run({ password: good, proof: { hello: true } }); await next(); check.deepEqual(calls.at(-1).options.proof, { hwnd: "4242" }); finish(); await run;
  // The dialog closed: nothing is written and the answer is "cancelled".
  answer = undefined; const before = calls.length;
  check.deepEqual(await exporter.run({ password: good, proof: { masterPassword: master } }), { ok: false, code: "cancelled" }); check.equal(calls.length, before); check.equal(exporter.running(), false);
  answer = "D:\\Backups\\copy.vault";
  // A locked vault: no proof is refused before the dialog; Windows Hello's proof is built here with the window's handle; the master password is passed as given.
  unlocked = false; const asked = dialogs;
  check.deepEqual(await exporter.run({ password: good }), { ok: false, code: "locked" }); check.equal(dialogs, asked);
  run = exporter.run({ password: good, proof: { hello: true } }); await next(); check.deepEqual(calls.at(-1).options.proof, { hwnd: "4242" }); check.equal(calls.at(-1).path, "D:\\Backups\\copy.vault"); finish(); await run;
  run = exporter.run({ password: good, proof: { masterPassword: master } }); await next(); check.deepEqual(calls.at(-1).options.proof, { masterPassword: master }); finish(); check.deepEqual(await run, { ok: true });
  // The service's refusals reach the window as their codes; anything that is not a plain code is "unavailable".
  for (const code of ["backup_exists", "local_inside_home", "local_full", "local_permission", "backup_verify", "limited", "locked", "local_missing", "local_locked"]) {
    unlocked = true; run = exporter.run({ password: good, proof: { masterPassword: master } }); await next(); fail(code); check.deepEqual(await run, { ok: false, code }); check.equal(exporter.running(), false);
  }
  run = exporter.run({ password: good, proof: { masterPassword: master } }); await next(); waiting.shift().reject(new Error("synthetic C:\\secret path")); check.deepEqual(await run, { ok: false, code: "unavailable" });
  live = false; check.deepEqual(await exporter.run({ password: good, proof: { masterPassword: master } }), { ok: false, code: "unavailable" }); live = true; check.equal(exporter.running(), false);
  // Cancelling stops the write at once and the answer says it was cancelled, not that something failed.
  run = exporter.run({ password: good, proof: { masterPassword: master } }); await next(); check.equal(calls.at(-1).options.signal.aborted, false);
  check.deepEqual(exporter.cancel(), { ok: true }); check.equal(calls.at(-1).options.signal.aborted, true); check.deepEqual(await run, { ok: false, code: "aborted" }); waiting.length = 0;
  check.deepEqual(exporter.cancel(), { ok: true });
  // Cancelling while the save dialog is open writes nothing when it closes.
  hold = Promise.withResolvers(); const writes = calls.length; run = exporter.run({ password: good, proof: { masterPassword: master } }); await next(); exporter.cancel(); hold.resolve(); hold = undefined;
  check.deepEqual(await run, { ok: false, code: "aborted" }); check.equal(calls.length, writes);
  // Locking stops an export that began on an open vault, with its own code; one for a locked vault is not touched by the vault being locked.
  unlocked = true; run = exporter.run({ password: good, proof: { masterPassword: master } }); await next(); exporter.locked(); check.equal(calls.at(-1).options.signal.aborted, true); check.deepEqual(await run, { ok: false, code: "locked" }); waiting.length = 0;
  unlocked = false; run = exporter.run({ password: good, proof: { hello: true } }); await next(); exporter.locked(); check.equal(calls.at(-1).options.signal.aborted, false); finish(); check.deepEqual(await run, { ok: true });
  // A finished export leaves nothing to stop or to hold.
  check.equal(exporter.running(), false); exporter.locked(); exporter.cancel();
  unlocked = true; run = exporter.run({ password: good, proof: { masterPassword: master } }); await next(); finish(); check.deepEqual(await run, { ok: true });
}

// ---- what the bridge accepts: 14, 15, 128 and 129 characters, a proof only in its two forms, never a path or a handle ----------------------------------
{
  for (const length of [15, 16, 128]) check.equal(accepts("exportBackup", { password: "x".repeat(length) }), true, `${length}`);
  for (const length of [0, 1, 14, 129, 1000]) check.equal(accepts("exportBackup", { password: "x".repeat(length) }), false, `${length}`);
  check.equal(accepts("exportBackup", { password: good, proof: { masterPassword: master } }), true);
  check.equal(accepts("exportBackup", { password: good, proof: { masterPassword: "x".repeat(128) } }), true);
  check.equal(accepts("exportBackup", { password: good, proof: { hello: true } }), true);
  for (const proof of [{ masterPassword: "" }, { masterPassword: "x".repeat(129) }, { hello: false }, { hello: "yes" }, { hwnd: "1" }, { masterPassword: master, hello: true }, {}, null, "x", []])
    check.equal(accepts("exportBackup", { password: good, proof }), false, JSON.stringify(proof));
  for (const extra of [{ path: "C:\\x.vault" }, { hwnd: "4242" }, { dataset: "d" }]) check.equal(accepts("exportBackup", { password: good, ...extra }), false);
  check.equal(accepts("exportBackup", { password: good, proof: undefined }), false);
  for (const value of [undefined, null, "x", good, 5, [good]]) check.equal(accepts("exportBackup", value), false);
  check.equal(accepts("exportCancel", undefined), true); check.equal(accepts("exportCancel", {}), false); check.equal(SHAPES.exportCancel, null);
}

// ---- the page --------------------------------------------------------------------------------------------------------------------------------------
class Element extends EventTarget {
  constructor(tag) {
    super(); this.tag = tag; this.attributes = new Map(); this.children = []; this.value = ""; this.disabled = false;
    const classes = new Set();
    this.classList = { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)), contains: name => classes.has(name), toggle: (name, on = !classes.has(name)) => on ? classes.add(name) : classes.delete(name) };
    this.style = { setProperty(name, value) { this[name] = value; } };
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); if (name === "class") this.classList.add(...String(value).split(/\s+/)); if (name === "value") this.value = String(value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  get textContent() { return this.children.map(node => typeof node === "string" ? node : node.textContent).join(""); }
  set textContent(text) { this.children = [text]; }
  querySelector() { return null; }
  focus() { document.activeElement = this; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 10, bottom: 10 }; }
  scrollIntoView() {}
}
const descendants = root => root.children.flatMap(child => child instanceof Element ? [child, ...descendants(child)] : []);
const find = (root, key, value) => descendants(root).find(node => node.getAttribute(key) === value);
const inputs = root => descendants(root).filter(node => node.tag === "input");
const buttons = root => descendants(root).filter(node => node.tag === "button");
const named = (root, name) => inputs(root).find(node => node.getAttribute("name") === name);
const withText = (root, text) => buttons(root).find(node => node.textContent === text);
const alerts = root => descendants(root).filter(node => node.getAttribute("role") === "alert").map(node => node.textContent);
const click = node => node.dispatchEvent(new Event("click", { cancelable: true }));
const submit = root => descendants(root).find(node => node.tag === "form").dispatchEvent(new Event("submit", { cancelable: true }));
const key = (node, value) => { const event = Object.assign(new Event("keydown", { cancelable: true, bubbles: true }), { key: value }); node.dispatchEvent(event); return event; };
const type = (node, value) => { node.value = value; node.dispatchEvent(new Event("input")); };
const body = new Element("body");
const priorDocument = globalThis.document, priorWindow = globalThis.window;
const api = {};
globalThis.document = Object.assign(new EventTarget(), { body, activeElement: null, createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) });
globalThis.window = Object.assign(new EventTarget(), { vault: api, innerWidth: 360, innerHeight: 336 });
let stage = "load";
try {
  const { exportScreen, exportPage, lockedExportPage, openExport, openLockedExport, exportFailure, PASSWORD_MIN, PASSWORD_MAX } = await import("../src/renderer/export.ts");
  const { settingsScreen } = await import("../src/renderer/settings.ts");
  const { session, resetSession } = await import("../src/renderer/session.ts");
  const { bridge, flow, view } = await import("../src/renderer/ui.ts");
  const originals = Object.getOwnPropertyDescriptors(bridge), bridged = ["exportBackup", "exportCancel", "accountStatus", "localStatus", "entries"];
  const previousView = { ...view }, cleanups = [];
  view.leave = cleanup => cleanups.push(cleanup);
  let redraws = 0; view.redraw = () => { redraws++; };
  const leave = () => { for (const cleanup of cleanups.splice(0)) cleanup(); };
  check.deepEqual([PASSWORD_MIN, PASSWORD_MAX], [15, 128]);
  const state = (hello = false) => ({ hello, helloAvailable: hello, update: null, version: "1.2.0 beta", settings: { idleMinutes: 15, lockWithLastApp: false, language: "system", theme: "dark" } });
  const mount = (t, mode, extra = {}, hello = false) => {
    leave(); const log = { back: 0, saved: 0 };
    const root = exportScreen({ state: state(hello), t }, { mode, back: () => { log.back++; }, saved: () => { log.saved++; }, ...extra });
    body.replaceChildren(root); return { root, log };
  };
  // The open page asks first for the master password too; this passes that step.
  const confirmed = async (t, extra = {}, hello = false) => { const page = mount(t, "open", extra, hello); type(named(page.root, "export-master"), master); submit(page.root); await settle(); return page; };
  const exports = [], cancels = [];
  let reply = async () => ({ ok: true });
  bridge.exportBackup = input => { exports.push(input); return reply(input); };
  bridge.exportCancel = async () => { cancels.push(1); return { ok: true }; };
  bridge.accountStatus = async () => ({ ok: false, code: "unavailable" }); bridge.localStatus = async () => ({ ok: false, code: "unavailable" });
  bridge.entries = async () => ({ ok: true, entries: [] });
  const clear = () => { exports.length = 0; cancels.length = 0; reply = async () => ({ ok: true }); };
  const text = root => root.textContent;
  const fill = (root, first, second = first) => { type(named(root, "export-password"), first); type(named(root, "export-repeat"), second); };
  const nothingKept = root => { for (const input of inputs(root)) check.equal(input.value, "", input.getAttribute("name")); };

  for (const [language, t] of [["en", en], ["es", es]]) {
    stage = `${language} the failures have words`;
    const lines = { backup_exists: t.sheetExists, local_inside_home: t.localPrivate, local_full: t.localFull, local_permission: t.localPermission, backup_verify: t.localVerify, limited: t.limited, locked: t.exportLocked, aborted: t.exportCancelled, local_locked: t.localLocked, local_missing: t.localMissing, unavailable: t.unavailable, something_new: t.unavailable };
    for (const [code, line] of Object.entries(lines)) { check.equal(exportFailure(t, code), line, code); check.ok(line.length > 0, code); }
    check.equal(new Set(Object.values(lines)).size >= 10, true);

    stage = `${language} open: the page`;
    clear();
    let page = mount(t, "open");
    check.equal(descendants(page.root).find(node => node.tag === "h1").textContent, t.exportAction);
    check.ok(find(page.root, "aria-label", t.back));
    check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]); check.ok(text(page.root).includes(t.exportConfirmNote)); check.ok(text(page.root).includes(t.masterPassword));
    check.equal(text(page.root).includes(t.exportLockedNote), false); check.equal(withText(page.root, t.continue).getAttribute("type"), "submit");
    submit(page.root); await settle(); check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]); check.equal(exports.length, 0);
    type(named(page.root, "export-master"), master); submit(page.root); await settle();
    check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-password", "export-repeat"]);
    check.equal(named(page.root, "export-password").getAttribute("type"), "password"); check.equal(named(page.root, "export-repeat").getAttribute("type"), "password");
    check.ok(find(page.root, "aria-label", t.reveal)); check.ok(text(page.root).includes(t.passwordRange)); check.ok(text(page.root).includes(t.exportNote));
    const main = buttons(page.root).find(node => node.getAttribute("type") === "submit"); check.equal(main.textContent, t.exportAction); check.ok(main.classList.contains("primary"));
    check.equal(withText(page.root, t.cancel).getAttribute("type"), "button");
    check.equal(text(page.root).includes(t.masterPassword), false);

    stage = `${language} open: the length limits and the mismatch`;
    for (const [length, accepted] of [[14, false], [15, true], [128, true], [129, false]]) {
      clear(); page = await confirmed(t); await settle(); fill(page.root, "p".repeat(length)); submit(page.root); await settle();
      check.equal(exports.length, accepted ? 1 : 0, `${length}`);
      if (accepted) { check.deepEqual(exports[0], { password: "p".repeat(length), proof: { masterPassword: master } }); check.equal(page.log.saved, 1); }
      else { check.deepEqual(alerts(page.root), [t.passwordShort]); check.equal(document.activeElement, named(page.root, "export-password")); check.equal(named(page.root, "export-password").value.length, length); }
    }
    clear(); page = await confirmed(t); await settle(); fill(page.root, good, other); submit(page.root); await settle();
    check.equal(exports.length, 0); check.deepEqual(alerts(page.root), [t.passwordMismatch]); check.equal(document.activeElement, named(page.root, "export-repeat"));
    type(named(page.root, "export-repeat"), good); check.deepEqual(alerts(page.root), []); submit(page.root); await settle(); check.equal(exports.length, 1);
    clear(); page = await confirmed(t); submit(page.root); await settle(); check.equal(exports.length, 0); check.deepEqual(alerts(page.root), [t.passwordShort]);

    stage = `${language} open: saved, and nothing kept`;
    clear(); page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(exports, [{ password: good, proof: { masterPassword: master } }]); check.deepEqual(Object.keys(exports[0]).sort(), ["password", "proof"]);
    check.deepEqual([page.log.saved, page.log.back], [1, 0]); nothingKept(page.root);

    stage = `${language} open: the dialog closed keeps what was typed`;
    clear(); reply = async () => ({ ok: false, code: "cancelled" }); page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    check.deepEqual([page.log.saved, page.log.back], [0, 0]); check.deepEqual(alerts(page.root), []); check.equal(text(page.root).includes(t.exportWorking), false);
    check.equal(named(page.root, "export-password").value, good); check.equal(named(page.root, "export-repeat").value, good);
    for (const control of [...inputs(page.root), ...buttons(page.root)]) check.equal(control.disabled, false);
    reply = async () => ({ ok: true }); submit(page.root); await settle(); check.equal(page.log.saved, 1); nothingKept(page.root);

    stage = `${language} open: every failure has its line and can be tried again`;
    for (const code of ["backup_exists", "local_inside_home", "local_full", "local_permission", "backup_verify", "aborted", "local_locked", "local_missing", "unavailable", "weird"]) {
      clear(); reply = async () => ({ ok: false, code }); page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
      check.deepEqual(alerts(page.root), [exportFailure(t, code)], code); check.equal(text(page.root).includes(t.exportWorking), false);
      check.deepEqual([page.log.saved, page.log.back], [0, 0], code); check.equal(named(page.root, "export-password").value, good);
      for (const control of [...inputs(page.root), ...buttons(page.root)]) check.equal(control.disabled, false, code);
      reply = async () => ({ ok: true }); submit(page.root); await settle(); check.deepEqual(alerts(page.root), []); check.equal(page.log.saved, 1, code);
    }
    clear(); reply = async () => { throw new Error("gone"); }; page = await confirmed(t); fill(page.root, good); submit(page.root); await settle(); check.deepEqual(alerts(page.root), [t.unavailable]);

    stage = `${language} open: double click, Enter and the work in progress`;
    clear(); const gate = Promise.withResolvers(); reply = () => gate.promise; page = await confirmed(t); fill(page.root, good);
    submit(page.root); submit(page.root); click(buttons(page.root).find(node => node.getAttribute("type") === "submit")); await settle();
    check.equal(exports.length, 1); check.ok(text(page.root).includes(t.exportWorking)); check.equal(page.root.getAttribute("aria-busy"), "true");
    for (const input of inputs(page.root)) check.equal(input.disabled, true); check.equal(buttons(page.root).find(node => node.getAttribute("type") === "submit").disabled, true);
    check.equal(withText(page.root, t.cancel).disabled, false);
    gate.resolve({ ok: true }); await settle(); check.equal(exports.length, 1); check.equal(page.log.saved, 1); nothingKept(page.root); check.equal(page.root.getAttribute("aria-busy"), null);

    stage = `${language} open: Escape`;
    clear(); page = await confirmed(t); fill(page.root, good); key(page.root, "Escape");
    check.deepEqual([page.log.back, page.log.saved, cancels.length], [1, 0, 0]); nothingKept(page.root);
    clear(); const hold = Promise.withResolvers(); reply = () => hold.promise; page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    key(page.root, "Escape"); await settle(); check.deepEqual([page.log.back, cancels.length], [0, 1]);
    hold.resolve({ ok: false, code: "aborted" }); await settle(); check.deepEqual(alerts(page.root), [t.exportCancelled]); check.equal(named(page.root, "export-password").value, good);
    check.equal(named(page.root, "export-password").disabled, false);
    clear(); page = await confirmed(t); check.equal(key(page.root, "a").defaultPrevented, false); check.equal(page.log.back, 0);

    stage = `${language} open: cancel, the arrow, leaving and locking while it runs`;
    clear(); let wait = Promise.withResolvers(); reply = () => wait.promise; page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    click(withText(page.root, t.cancel)); check.deepEqual([cancels.length, page.log.back], [1, 0]);
    wait.resolve({ ok: false, code: "aborted" }); await settle();
    clear(); wait = Promise.withResolvers(); reply = () => wait.promise; page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    click(find(page.root, "aria-label", t.back)); check.deepEqual([cancels.length, page.log.back], [1, 1]); nothingKept(page.root); wait.resolve({ ok: false, code: "aborted" }); await settle();
    check.equal(page.log.saved, 0);
    clear(); wait = Promise.withResolvers(); reply = () => wait.promise; page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    leave(); check.equal(cancels.length, 1); nothingKept(page.root); wait.resolve({ ok: true }); await settle(); check.deepEqual([page.log.saved, page.log.back], [0, 0]);
    clear(); page = await confirmed(t); fill(page.root, good); leave(); check.equal(cancels.length, 0); nothingKept(page.root);
    // The vault locked while it ran: the main process says so, and the page says it, and leaves nothing typed behind once it leaves.
    // A wrong master password, or the vault locked while it ran, goes back to the first step and leaves nothing typed behind once it leaves.
    clear(); reply = async () => ({ ok: false, code: "locked" }); page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]); check.deepEqual(alerts(page.root), [t.passwordWrong]); leave(); nothingKept(page.root);
    clear(); reply = async () => ({ ok: false, code: "limited" }); page = await confirmed(t); fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]); check.deepEqual(alerts(page.root), [t.limited]);

    stage = `${language} locked: opens for this only`;
    clear(); page = mount(t, "locked");
    check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]); check.ok(text(page.root).includes(t.exportLockedNote)); check.ok(text(page.root).includes(t.masterPassword));
    check.equal(withText(page.root, t.hello), undefined); check.equal(withText(page.root, t.continue).getAttribute("type"), "submit");
    submit(page.root); await settle(); check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]); check.equal(exports.length, 0);
    const masterInput = named(page.root, "export-master"); type(masterInput, master); submit(page.root); await settle();
    check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-password", "export-repeat"]);
    fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(exports, [{ password: good, proof: { masterPassword: master } }]); check.deepEqual(Object.keys(exports[0]).sort(), ["password", "proof"]);
    check.deepEqual([page.log.saved, page.log.back], [1, 0]); nothingKept(page.root); check.equal(masterInput.value, "");

    stage = `${language} locked: the wrong master password, and the wait after several`;
    clear(); reply = async () => ({ ok: false, code: "locked" }); page = mount(t, "locked");
    type(named(page.root, "export-master"), master); submit(page.root); await settle(); fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]); check.deepEqual(alerts(page.root), [t.passwordWrong]);
    await settle(); check.equal(named(page.root, "export-master").value, ""); check.equal(document.activeElement, named(page.root, "export-master"));
    reply = async () => ({ ok: true }); type(named(page.root, "export-master"), master); submit(page.root); await settle();
    check.equal(named(page.root, "export-password").value, good); check.equal(named(page.root, "export-repeat").value, good);
    submit(page.root); await settle(); check.equal(page.log.saved, 1); check.deepEqual(exports.at(-1).proof, { masterPassword: master }); nothingKept(page.root);
    clear(); reply = async () => ({ ok: false, code: "limited" }); page = mount(t, "locked");
    type(named(page.root, "export-master"), master); submit(page.root); await settle(); fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(alerts(page.root), [t.limited]); check.equal(inputs(page.root).length, 1);
    reply = async () => ({ ok: true }); submit(page.root); await settle(); submit(page.root); await settle(); check.equal(page.log.saved, 1);

    stage = `${language} locked: Windows Hello`;
    clear(); flow.helloOff = false; page = mount(t, "locked", {}, true);
    const hello = withText(page.root, t.hello); check.ok(hello); check.equal(hello.getAttribute("type"), "button");
    click(hello); await settle(); check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-password", "export-repeat"]);
    fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(exports, [{ password: good, proof: { hello: true } }]); check.deepEqual(Object.keys(exports[0].proof), ["hello"]); check.equal(page.log.saved, 1); nothingKept(page.root);
    // Cancelled in Windows Hello: back to the first step with the line, the typed copy password kept, and Windows Hello offered again.
    clear(); reply = async () => ({ ok: false, code: "locked" }); page = mount(t, "locked", {}, true); click(withText(page.root, t.hello)); await settle(); fill(page.root, good); const kept = named(page.root, "export-password"); submit(page.root); await settle();
    check.deepEqual(alerts(page.root), [t.helloFailed]); check.ok(withText(page.root, t.hello)); check.equal(kept.value, good);
    reply = async () => ({ ok: false, code: "unavailable" }); click(withText(page.root, t.hello)); await settle(); submit(page.root); await settle();
    check.deepEqual(alerts(page.root), [t.helloUnavailable]); check.equal(withText(page.root, t.hello), undefined); check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-master"]);
    reply = async () => ({ ok: true }); type(named(page.root, "export-master"), master); submit(page.root); await settle(); submit(page.root); await settle();
    check.deepEqual(exports.at(-1), { password: good, proof: { masterPassword: master } }); check.equal(page.log.saved, 1);
    flow.helloOff = false;

    stage = `${language} locked: other failures, the dialog, Escape`;
    clear(); reply = async () => ({ ok: false, code: "backup_exists" }); page = mount(t, "locked");
    type(named(page.root, "export-master"), master); submit(page.root); await settle(); fill(page.root, good); submit(page.root); await settle();
    check.deepEqual(alerts(page.root), [t.sheetExists]); check.deepEqual(inputs(page.root).map(node => node.getAttribute("name")), ["export-password", "export-repeat"]);
    reply = async () => ({ ok: false, code: "cancelled" }); submit(page.root); await settle(); check.deepEqual(alerts(page.root), []); check.equal(named(page.root, "export-password").value, good);
    reply = async () => ({ ok: true }); submit(page.root); await settle(); check.equal(page.log.saved, 1); check.deepEqual(exports.at(-1).proof, { masterPassword: master });
    clear(); page = mount(t, "locked"); type(named(page.root, "export-master"), master); key(page.root, "Escape"); check.equal(page.log.back, 1); nothingKept(page.root);
    clear(); let slow = Promise.withResolvers(); reply = () => slow.promise; page = mount(t, "locked"); type(named(page.root, "export-master"), master); submit(page.root); await settle(); fill(page.root, good); submit(page.root); submit(page.root); await settle();
    check.equal(exports.length, 1); leave(); check.equal(cancels.length, 1); nothingKept(page.root); slow.resolve({ ok: true }); await settle();

    stage = `${language} the ways in: Settings, the page that opened it, the locked screen`;
    clear(); resetSession(); leave(); redraws = 0;
    session.page = "settings"; session.settingsAnchor = "account";
    const settings = settingsScreen({ state: state(), t }); body.replaceChildren(settings); await settle();
    const data = find(settings, "id", "settings-data"), row = descendants(data).filter(node => node.classList.contains("v-go")), words = house(state().language);
    check.deepEqual(row.map(node => node.textContent), [words.importRow + words.importLine, words.exportCopy + words.exportLine, words.restoreCopy + words.restoreLine, words.eraseRow + t.eraseEntries(0)]);
    // Each way is the whole row, and none of them is the gold button.
    const exportButton = row[1]; check.deepEqual(row.map(node => node.tag), ["button", "button", "button", "button"]); check.equal(row.some(node => node.classList.contains("primary")), false);
    const savedLine = root => descendants(find(root, "id", "settings-data")).find(node => node.classList.contains("slot") && node.getAttribute("role") === "status");
    check.equal(savedLine(settings), undefined);
    click(exportButton); check.equal(session.page, "export"); check.equal(redraws, 1);
    let opened = exportPage({ state: state(), t }); body.replaceChildren(opened);
    click(find(opened, "aria-label", t.back)); check.deepEqual([session.page, session.settingsAnchor, session.saved, session.export], ["settings", "data", false, undefined]);
    click(exportButton); opened = exportPage({ state: state(), t }); body.replaceChildren(opened); type(named(opened, "export-master"), master); submit(opened); await settle(); fill(opened, good); submit(opened); await settle();
    check.deepEqual([session.page, session.settingsAnchor, session.saved, session.export], ["settings", "data", true, undefined]);
    leave(); const again = settingsScreen({ state: state(), t }); body.replaceChildren(again); await settle();
    const saved = savedLine(again);
    check.equal(saved.textContent, t.exportSaved); check.equal(session.saved, false);
    leave(); const third = settingsScreen({ state: state(), t }); check.equal(savedLine(third), undefined); leave();
    // The page that opens it gives the way back and what happens once it is saved; the page clears itself.
    const ways = { back: 0, saved: 0 }; openExport({ back: () => { ways.back++; }, saved: () => { ways.saved++; } }); check.equal(session.page, "export");
    opened = exportPage({ state: state(), t }); click(find(opened, "aria-label", t.back)); check.deepEqual([ways.back, ways.saved, session.export], [1, 0, undefined]);
    openExport({ back: () => { ways.back++; }, saved: () => { ways.saved++; } }); opened = exportPage({ state: state(), t }); type(named(opened, "export-master"), master); submit(opened); await settle(); fill(opened, good); submit(opened); await settle(); check.deepEqual([ways.back, ways.saved], [1, 1]);
    // From the locked screen: the vault is locked, the page asks for the proof, and the way back clears the request.
    redraws = 0; const lockedWays = { back: 0, saved: 0 }; openLockedExport({ back: () => { lockedWays.back++; }, saved: () => { lockedWays.saved++; } });
    check.ok(flow.exportLocked); check.equal(redraws, 1);
    opened = lockedExportPage({ state: state(), t }); check.deepEqual(inputs(opened).map(node => node.getAttribute("name")), ["export-master"]);
    click(withText(opened, t.cancel)); check.deepEqual([lockedWays.back, flow.exportLocked], [1, undefined]);
    openLockedExport({ back: () => { lockedWays.back++; }, saved: () => { lockedWays.saved++; } }); opened = lockedExportPage({ state: state(), t });
    type(named(opened, "export-master"), master); submit(opened); await settle(); fill(opened, good); submit(opened); await settle();
    check.deepEqual([lockedWays.saved, flow.exportLocked], [1, undefined]); leave();
    resetSession();
  }
  Object.assign(view, previousView);
  for (const name of bridged) { if (Object.hasOwn(originals, name)) Object.defineProperty(bridge, name, originals[name]); else delete bridge[name]; }
} catch (error) {
  console.error(`Vault app export failed at ${stage}.`);
  if (error?.stack) console.error(error.stack.split("\n").find(line => /\s+at .*export\.test\.mjs:\d+:\d+/.test(line)));
  console.error(String(error?.message ?? error).slice(0, 900));
  throw new Error("Export check failed");
} finally {
  if (priorDocument === undefined) delete globalThis.document; else globalThis.document = priorDocument;
  if (priorWindow === undefined) delete globalThis.window; else globalThis.window = priorWindow;
}
