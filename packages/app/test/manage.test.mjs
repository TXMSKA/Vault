import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { en, es } from "../src/renderer/i18n.ts";
import { SHAPES, accepts } from "../src/main/validate.ts";

// Conflicts, apps, restoring a backup into the open vault, the phone address and the motion of phone rows, in both languages, over a headless DOM and a stubbed bridge.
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
  querySelectorAll(selector) { return descendants(this).filter(node => selector.split(",").map(item => item.trim()).includes(node.tag)); }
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
const body = new Element("body");
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Date.now();
const iso = minutesAgo => new Date(now - minutesAgo * 60000).toISOString();
const phone = (n, name = `Phone ${n}`) => ({ id: uuid(n), name, pairedAt: iso(60 * 24 * n), lastSeen: iso(n) });

const priorDocument = globalThis.document, priorWindow = globalThis.window;
globalThis.document = Object.assign(new EventTarget(), { body, activeElement: null, createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) });
globalThis.window = Object.assign(new EventTarget(), { vault: {}, innerWidth: 900, innerHeight: 700 });
let stage = "load";
const submit = dialog => descendants(dialog).find(node => node.tag === "form").dispatchEvent(new Event("submit", { cancelable: true }));
const buttonWith = (root, text) => byTag(root, "button").find(node => node.textContent === text);
try {
  const { conflictsOf } = await import("../src/renderer/conflicts.ts");
  const { appsSection } = await import("../src/renderer/apps.ts");
  const { openRestoreInto } = await import("../src/renderer/restore.ts");
  const { phonesSection, openPairing, addressOf } = await import("../src/renderer/phones.ts");
  const { bridge, view } = await import("../src/renderer/ui.ts");
  const originals = Object.getOwnPropertyDescriptors(bridge), previousView = { ...view };
  const names = ["syncConflicts", "syncConflictRestore", "syncConflictDismiss", "apps", "appAllow", "appRevoke", "chooseBackup", "restoreInto", "remotePhones", "remotePhoneRemove", "remotePairStart", "remotePairWait", "remotePairCancel"];
  const modals = [], cleanups = [];
  view.modal = dialog => { modals.push(dialog); body.replaceChildren(...dialog ? [dialog] : []); };
  view.leave = cleanup => cleanups.push(cleanup);
  view.sync = async () => undefined;
  const lastModal = () => modals.at(-1);
  try {
    for (const [language, t] of [["en", en], ["es", es]]) {
      const context = { state: { language }, t };

      stage = `${language} conflicts: shown only when there are some`;
      const kept = [
        { id: uuid(1), kind: "login", title: "GitHub", deviceId: "a1b2c3d4-0000-4000-8000-000000000001", time: iso(5), deleted: false },
        { id: uuid(2), kind: null, title: "", deviceId: "ffeeddcc-0000-4000-8000-000000000002", time: iso(9), deleted: true },
      ];
      let served = kept; const restored = [], dismissed = [];
      bridge.syncConflicts = async () => ({ ok: true, conflicts: served });
      bridge.syncConflictRestore = async input => { restored.push(input.id); served = served.filter(row => row.id !== input.id); return { ok: true }; };
      bridge.syncConflictDismiss = async input => { dismissed.push(input.id); served = served.filter(row => row.id !== input.id); return { ok: true }; };
      let changes = 0;
      const list = conflictsOf(context, { changed: () => { changes++; } });
      check.equal(list.row(), null); check.equal(list.count(), 0);
      await list.load(); check.equal(list.count(), 2); check.ok(changes >= 1);
      let row = list.row();
      check.equal(withClass(row, "account-row") ?? row, row); check.ok(row.classList.contains("account-row"));
      check.equal(byTag(row, "strong")[0].textContent, t.conflictsRow(2));
      check.equal(language === "en" ? en.conflictsRow(3) : es.conflictsRow(3), language === "en" ? "Conflicts (3)" : "Conflictos (3)");

      stage = `${language} conflicts: the list restores and dismisses`;
      click(buttonWith(row, t.conflictsReview)); await settle();
      let dialog = lastModal();
      check.equal(withClass(dialog, "h").textContent, t.conflictsTitle); check.ok(dialog.textContent.includes(t.conflictsBody));
      let rows = allWithClass(dialog, "conflict-row");
      check.equal(rows.length, 2);
      check.ok(rows[0].textContent.includes("GitHub")); check.equal(allWithClass(rows[0], "badge").length, 0);
      check.equal(withClass(rows[1], "badge").textContent, t.conflictDeleted); check.ok(rows[1].textContent.includes(t.conflictVault));
      check.equal(buttonWith(rows[0], t.conflictRestore).getAttribute("aria-label"), t.conflictRestoreOf("GitHub"));
      click(buttonWith(rows[0], t.conflictRestore)); await settle(); await settle();
      check.deepEqual(restored, [uuid(1)]); check.deepEqual(dismissed, []);
      check.ok(dialog.textContent.includes(t.conflictRestored)); check.equal(allWithClass(dialog, "conflict-row").length, 1); check.equal(list.count(), 1);
      click(buttonWith(allWithClass(dialog, "conflict-row")[0], t.conflictDismiss)); await settle(); await settle();
      check.deepEqual(dismissed, [uuid(2)]); check.ok(dialog.textContent.includes(t.conflictDismissed)); check.ok(dialog.textContent.includes(t.conflictsNone));
      check.equal(list.count(), 0); check.equal(list.row(), null);
      click(buttonWith(dialog, t.close)); await settle(); check.equal(lastModal(), undefined);

      stage = `${language} conflicts: a refusal says so and keeps the row`;
      served = kept; await list.load(); row = list.row();
      bridge.syncConflictRestore = async () => ({ ok: false, code: "unavailable" });
      click(buttonWith(row, t.conflictsReview)); await settle(); dialog = lastModal();
      click(buttonWith(allWithClass(dialog, "conflict-row")[0], t.conflictRestore)); await settle(); await settle();
      check.equal(allWithClass(dialog, "conflict-row").length, 2); check.ok(dialog.textContent.includes(t.unavailable)); check.equal(list.count(), 2);
      lastModal().dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" })); await settle(); check.equal(lastModal(), undefined);

      stage = `${language} conflicts: no sync, or a service that cannot answer, shows none`;
      bridge.syncConflicts = async () => ({ ok: false, code: "sync_unconfigured" }); await list.load(); check.equal(list.count(), 0); check.equal(list.row(), null);
      bridge.syncConflicts = async () => { throw new Error("gone"); }; await list.load(); check.equal(list.row(), null);
      list.dispose();

      stage = `${language} apps: rows, statuses and actions`;
      const app = (id, name, status, kinds = [], kind = "app") => ({ id, name, kind, status, kinds, permissions: [] });
      let apps = [app("vault-app", "Vault", "granted", ["login", "env"], "cosmic"), app("horizon", "Horizon", "pending", ["login"], "cosmic"), app("build-agent", "Build agent", "granted", [], "agent"), app("old-tool", "Old tool", "revoked", ["env"])];
      const allowed = [], revoked = [], failures = [];
      bridge.apps = async () => ({ ok: true, apps });
      bridge.appAllow = async input => { allowed.push(input.id); apps = apps.map(item => item.id === input.id ? { ...item, status: "granted" } : item); return { ok: true }; };
      bridge.appRevoke = async input => { revoked.push(input.id); if (revoked.length === 2) return { ok: false, code: "unavailable" }; apps = apps.map(item => item.id === input.id ? { ...item, status: "revoked" } : item); return { ok: true }; };
      for (const leave of cleanups.splice(0)) leave();
      bridge.apps = async () => new Promise(() => {});
      const waiting = appsSection(context, { failed() {} }); check.equal(waiting.hidden, true);
      for (const leave of cleanups.splice(0)) leave();
      bridge.apps = async () => ({ ok: false, code: "unavailable" });
      const refused = appsSection(context, { failed() {} }); await settle(); check.equal(refused.hidden, true);
      for (const leave of cleanups.splice(0)) leave();
      bridge.apps = async () => ({ ok: true, apps });
      const card = appsSection(context, { failed: code => failures.push(code) }); body.replaceChildren(card); await settle();
      check.equal(card.hidden, false); check.ok(card.classList.contains("settings-card"));
      check.equal(withClass(card, "strong").textContent, t.appsTitle); check.equal(withClass(card, "badge").textContent, "4");
      // Closed at first; its head opens and closes it, and what is inside is out of reach while closed.
      const head = withClass(card, "fold"), folded = () => [head.getAttribute("aria-expanded"), withClass(card, "fold-list").classList.contains("open"), withClass(card, "fold-list").inert];
      check.deepEqual(folded(), ["false", false, true]); click(head); check.deepEqual(folded(), ["true", true, false]); click(head); check.deepEqual(folded(), ["false", false, true]); click(head);
      rows = allWithClass(card, "app-row");
      check.equal(rows.length, 4);
      check.equal(byTag(rows[0], "button").length, 0);
      check.ok(withClass(rows[0], "line").textContent.startsWith("vault-app · " + t.appStatus("granted")));
      check.ok(withClass(rows[1], "line").textContent.includes(t.appStatus("pending"))); check.ok(withClass(rows[1], "line").textContent.includes("horizon"));
      check.equal(buttonWith(rows[1], t.appAllow).getAttribute("aria-label"), t.appAllowFor("Horizon")); check.equal(allWithClass(rows[1], "revoke").length, 0);
      check.equal(withClass(rows[2], "revoke").textContent, t.appRevoke); check.equal(withClass(rows[2], "revoke").getAttribute("aria-label"), t.appRevokeFrom("Build agent")); check.equal(byTag(rows[2], "button").length, 1);
      check.ok(withClass(rows[3], "line").textContent.includes(t.appStatus("revoked"))); check.ok(buttonWith(rows[3], t.appAllow));
      check.deepEqual(["granted", "pending", "revoked"].map(en.appStatus), ["allowed", "pending", "revoked"]);
      check.deepEqual(["granted", "pending", "revoked"].map(es.appStatus), ["autorizada", "pendiente", "revocada"]);

      click(buttonWith(rows[1], t.appAllow)); await settle(); await settle();
      check.deepEqual(allowed, ["horizon"]); check.deepEqual(folded(), ["true", true, false]);
      rows = allWithClass(card, "app-row"); check.equal(withClass(rows[1], "revoke").textContent, t.appRevoke);

      stage = `${language} apps: revoking asks first, in the danger dialog`;
      click(withClass(rows[2], "revoke")); await settle(); dialog = lastModal();
      check.equal(revoked.length, 0);
      check.equal(withClass(dialog, "h").textContent, t.appRevokeTitle); check.ok(dialog.textContent.includes(t.appRevokeBody("Build agent")));
      check.ok(withClass(dialog, "rtile").classList.contains("danger"));
      const yes = buttonWith(dialog, t.appRevoke); check.ok(["btn", "danger", "solid", "action"].every(name => yes.classList.contains(name)));
      click(buttonWith(dialog, t.cancel)); await settle(); check.equal(revoked.length, 0); check.equal(lastModal(), undefined);
      click(withClass(allWithClass(card, "app-row")[2], "revoke")); await settle(); submit(lastModal()); await settle(); await settle();
      check.deepEqual(revoked, ["build-agent"]); check.equal(allWithClass(card, "revoke").length, 1);
      click(withClass(allWithClass(card, "app-row")[1], "revoke")); await settle(); submit(lastModal()); await settle(); await settle();
      check.deepEqual(revoked, ["build-agent", "horizon"]); check.deepEqual(failures, ["unavailable"]);

      stage = `${language} restore into the open vault`;
      for (const leave of cleanups.splice(0)) leave();
      const asked = []; let outcome = { ok: false, code: "wrong_backup_password" };
      bridge.chooseBackup = async () => ({ ok: true, name: "copy.vault" });
      bridge.restoreInto = async input => { asked.push(input.password); return outcome; };
      openRestoreInto(context); await settle(); dialog = lastModal();
      check.equal(withClass(dialog, "h").textContent, t.restoreIntoTitle); check.ok(dialog.textContent.includes(t.restoreIntoNotice));
      const typed = find(dialog, "name", "backup-password"), shown = find(dialog, "name", "file");
      typed.value = "x".repeat(20); submit(dialog); await settle();
      check.equal(asked.length, 0); check.ok(dialog.textContent.includes(t.backupFirst));
      click(buttonWith(dialog, t.choose)); await settle(); check.equal(shown.value, "copy.vault");
      typed.value = "short"; submit(dialog); await settle(); check.equal(asked.length, 0); check.ok(dialog.textContent.includes(t.backupWrong));
      typed.value = "x".repeat(20); submit(dialog); await settle(); await settle();
      check.deepEqual(asked, ["x".repeat(20)]); check.ok(dialog.textContent.includes(t.backupWrong));
      outcome = { ok: true, counts: { imported: 5, duplicates: 2, skipped: 0 } };
      submit(dialog); await settle(); await settle();
      check.equal(asked.length, 2); check.ok(dialog.textContent.includes(t.restoreIntoDone(5, 2))); check.equal(typed.value, "");
      check.equal(language === "en" ? en.restoreIntoDone(5, 2) : es.restoreIntoDone(5, 2), language === "en" ? "Restored: 5; duplicates: 2." : "Restaurados: 5; duplicados: 2.");
      submit(dialog); await settle(); check.equal(lastModal(), undefined); check.equal(asked.length, 2);

      stage = `${language} pairing: the phone's address, and the body comes in`;
      check.equal(addressOf("https://vault.example:8443/#p=abc.def"), "https://vault.example:8443/"); check.equal(addressOf("http://192.168.1.4:7000/"), "http://192.168.1.4:7000/");
      const link = "https://192-168-1-4.example:8443/#p=00000000-0000-4000-8000-000000000077.secretpart";
      let paired = false;
      bridge.remotePairStart = async () => ({ ok: true, id: uuid(77), link, code: "ABCD - 2345", computer: "PC", expiresAt: new Date(now + 300000).toISOString() });
      bridge.remotePairWait = async () => paired ? { ok: true, state: "paired", phone: "Pixel" } : { ok: true, state: "pending" };
      bridge.remotePairCancel = async () => ({ ok: true });
      openPairing(context, { interval: 5 }); await settle(20); dialog = lastModal();
      const addr = withClass(dialog, "addr");
      check.equal(addr.textContent, "https://192-168-1-4.example:8443/"); check.equal(addr.getAttribute("title"), addr.textContent); check.ok(addr.classList.contains("mono"));
      check.doesNotMatch(dialog.textContent, /secretpart|#p=/); check.ok(dialog.textContent.includes(t.pairAddress));
      const pairBody = withClass(dialog, "pairbody");
      check.ok(pairBody.children.length > 3 && pairBody.children.every(node => node.classList.contains("enter")));
      paired = true; await settle(30);
      check.ok(pairBody.children.length === 1 && pairBody.children[0].classList.contains("enter")); check.ok(dialog.textContent.includes(t.pairDone("Pixel")));
      click(buttonWith(dialog, t.close)); await settle();

      stage = `${language} phones: a new row comes in, the others stay still`;
      for (const leave of cleanups.splice(0)) leave();
      let phonesNow = [phone(1), phone(2)];
      bridge.remotePhones = async () => ({ ok: true, phones: phonesNow });
      bridge.remotePhoneRemove = async () => ({ ok: true });
      paired = false;
      const section = phonesSection(context, { failed() {} }); body.replaceChildren(section); await settle();
      check.equal(allWithClass(section, "phone-row").length, 2); check.equal(allWithClass(section, "enter").length, 0);
      click(buttonWith(section, t.phonesPair)); await settle(); phonesNow = [phone(1), phone(2), phone(3)]; paired = true; await settle(1100);
      const painted = allWithClass(section, "phone-row");
      check.equal(painted.length, 3); check.deepEqual(painted.map(node => node.classList.contains("enter")), [false, false, true]);
      click(buttonWith(lastModal(), t.close)); await settle();
      phonesNow = [phone(1), phone(3)];
      click(find(section, "aria-label", t.phoneUnpairFrom("Phone 2"))); await settle(); submit(lastModal()); await settle(); await settle();
      check.deepEqual(allWithClass(section, "phone-row").map(node => node.classList.contains("enter")), [false, false]);
    }

    stage = "the words, in both languages";
    const { enManage, esManage } = await import("../src/renderer/i18n-manage.ts");
    check.deepEqual(Object.keys(enManage).sort(), Object.keys(esManage).sort());
    check.equal(es.conflictRestored, "Se restauró como un cambio nuevo."); check.equal(es.conflictDismissed, "Se descartó."); check.equal(es.conflictsNone, "No hay conflictos.");
    check.equal(en.conflictRestored, "Restored as a new change."); check.equal(en.conflictDismissed, "Dismissed."); check.equal(en.conflictsNone, "No conflicts.");
    check.deepEqual([es.appsTitle, es.appAllow, es.appRevoke], ["Apps", "Permitir", "Revocar"]); check.deepEqual([en.appsTitle, en.appAllow, en.appRevoke], ["Apps", "Allow", "Revoke"]);
    check.equal(en.importEnvTitle("web"), "Saved in web"); check.equal(es.importEnvTitle("web"), "Guardado en web");
    check.deepEqual([en.importEnvAdded(3), en.importEnvReplaced(2), en.importEnvUnchanged(1), en.importEnvKept(4), en.importEnvSkipped(5)], ["3 new", "2 changed", "1 the same", "4 kept from before", "5 lines skipped"]);
    check.deepEqual([es.importEnvAdded(3), es.importEnvReplaced(2), es.importEnvUnchanged(1), es.importEnvKept(4), es.importEnvSkipped(5)], ["3 nuevas", "2 cambiadas", "1 iguales", "4 que ya estaban", "5 líneas omitidas"]);
    check.equal(en.importSourceName("dotenv"), ".env file"); check.equal(es.importSourceName("dotenv"), "Archivo .env"); check.ok(en.importSourceLine("dotenv").length > 10); check.ok(es.importSourceLine("dotenv").length > 10);
    for (const [name, dictionary] of [["en", enManage], ["es", esManage]]) for (const [key, value] of Object.entries(dictionary)) {
      const text = typeof value === "function" ? value("x", "y") : value;
      check.ok(typeof text === "string" && text.length > 0, `${name}.${key}`); check.doesNotMatch(text, /—/, `${name}.${key}`);
    }
    for (const key of ["idleDetail", "lastAppDetail", "helloDetail"]) { check.ok(en[key].length > 10 && es[key].length > 10 && en[key] !== es[key], key); }

    stage = "bridge validation";
    for (const name of ["syncConflicts", "apps"]) { check.equal(SHAPES[name], null); check.equal(accepts(name, undefined), true); check.equal(accepts(name, {}), false); }
    for (const name of ["syncConflictRestore", "syncConflictDismiss"]) {
      check.equal(accepts(name, { id: uuid(5) }), true); check.equal(accepts(name, { id: "nope" }), false); check.equal(accepts(name, {}), false); check.equal(accepts(name, { id: uuid(5), extra: 1 }), false);
    }
    for (const name of ["appAllow", "appRevoke"]) {
      check.equal(accepts(name, { id: "horizon" }), true); check.equal(accepts(name, { id: "Bad Id" }), false); check.equal(accepts(name, { id: "x" }), false); check.equal(accepts(name, {}), false); check.equal(accepts(name, { id: "horizon", extra: 1 }), false);
    }
    check.equal(accepts("restoreInto", { password: "x".repeat(15) }), true); check.equal(accepts("restoreInto", { password: "short" }), false); check.equal(accepts("restoreInto", { password: "x".repeat(129) }), false); check.equal(accepts("restoreInto", {}), false);
    check.equal(accepts("importEnv", { project: "web" }), true); check.equal(accepts("importEnv", { project: "" }), false); check.equal(accepts("importEnv", { project: "x".repeat(501) }), false); check.equal(accepts("importEnv", { project: "web", path: "C:\\x" }), false);
  } finally {
    for (const leave of cleanups.splice(0)) leave();
    Object.assign(view, previousView);
    for (const name of names) { if (Object.hasOwn(originals, name)) Object.defineProperty(bridge, name, originals[name]); else delete bridge[name]; }
  }
} catch (error) {
  console.error(`Vault app Manage failed at ${stage}.`);
  if (error?.stack) console.error(error.stack.split("\n").slice(0, 4).join("\n"));
  throw new Error("Manage acceptance check failed");
} finally {
  if (priorDocument === undefined) delete globalThis.document; else globalThis.document = priorDocument;
  if (priorWindow === undefined) delete globalThis.window; else globalThis.window = priorWindow;
}
export { counts };
