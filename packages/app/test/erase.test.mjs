import assert from "node:assert/strict";
import { browserPage } from "../dist/main/sync.js";
import { createLink, DEFAULTS } from "../dist/main/link.js";
import { accepts } from "../dist/main/validate.js";
import { en, es } from "../dist/renderer/i18n.js";
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
import { eraseActions, eraseEnd, eraseKey, eraseRows, eraseSteps, eraseWordMatches } from "../dist/renderer/erase-state.js";

export const counts = { checks: 0 };
const check = Object.fromEntries(["equal", "deepEqual", "throws"].map(name => [name, (...args) => { counts.checks++; assert[name](...args); }]));
const id = "00000000-0000-4000-8000-000000000045", path = "\\\\example\\share\\" + "a".repeat(185);
const email = "a".repeat(64) + "@" + ("b".repeat(62) + ".").repeat(3), now = Date.now();
const preview = {
  challenge: id, expiresAt: now + 300000, word: "DELETE", entries: null, hello: false, apps: [],
  cosmic: { sync: false, signedIn: false, email: null, syncEmail: null },
  local: { path, isDefault: true, reachable: true, shared: false },
};
const complete = { folder: "default", cosmic: "not_requested", signOut: "not_signed_in" };
const actions = (phase, irreversible, allowed, problem) => ({ id, state: "blocked", phase, irreversible, actions: allowed, problem });

for (const [t, own, other] of [[en, "DELETE", "BORRAR"], [es, "BORRAR", "DELETE"]]) {
  for (const entries of [null, 0, 1, 200, 4096]) for (const hello of [false, true]) for (const apps of [0, 1, 200])
    for (const folder of ["default", "external", "missing"]) for (const sync of [false, true]) for (const signedIn of [false, true]) {
      const facts = { ...preview, entries, hello, apps: Array.from({ length: apps }, () => ({ id: "synthetic", name: "Synthetic" })),
        local: { ...preview.local, isDefault: folder === "default", reachable: folder !== "missing" },
        cosmic: { ...preview.cosmic, sync, signedIn, email: signedIn ? email : null } };
      const expected = [[t.eraseVault, entries === null ? t.eraseLocked : t.eraseEntries(entries)]];
      if (folder !== "default") expected.push([t.local, path]);
      if (hello) expected.push([t.hello, t.eraseEnabled]);
      if (apps) expected.push([t.eraseApps, t.eraseAuthorized(apps)]);
      if (sync) expected.push([t.eraseSync, t.cloud]);
      if (signedIn) expected.push([t.eraseSession, email]);
      const rows = eraseRows(t, facts);
      check.deepEqual(rows.map(({ label, value }) => [label, value]), expected);
      check.deepEqual(rows.filter(row => row.full).map(row => row.value), [folder !== "default" && path, signedIn && email].filter(Boolean));
    }
  const facts = { ...preview, word: own };
  for (const value of ["", other, own.toLowerCase(), ` ${own}`, `${own} `, `${own}\n`, own.slice(0, -1)]) check.equal(eraseWordMatches(facts, value, true, now), false);
  check.equal(eraseWordMatches(facts, own, true, now), true);
  check.equal(eraseWordMatches(facts, own, false, now), false);
  check.equal(eraseWordMatches(facts, own, true, facts.expiresAt), false);
  check.equal(eraseWordMatches(undefined, own, true, now), false);
  check.equal(eraseKey("Enter", false), undefined);
  check.equal(eraseKey("Enter", true), "ignore");
  check.equal(eraseKey("Escape", false), "cancel");
  check.equal(eraseKey("Escape", true), "cancel");
  check.equal(eraseKey("Tab", false), undefined);
  const phases = ["prepared", "quiescing", "folder_check", "copies", "session", "sync", "hello", "apps", "local", "vault", "activity"];
  for (const [index, phase] of phases.entries()) {
    const running = { id, state: "running", phase, irreversible: index >= 4, actions: [] };
    const groups = [[3], [4], [5], [6], [7], [2, 8], [9, 10]], labels = [t.eraseCopies, t.eraseSession, t.eraseSync, t.hello, t.eraseApps, t.local, t.eraseVault];
    const marks = groups.map(group => group.includes(index) ? "running" : group.every(i => i < index) ? "done" : "waiting");
    check.deepEqual(eraseSteps(t, running).map(step => [step.label, step.mark]), labels.map((label, i) => [label, marks[i]]));
    for (const outcome of [{ folder: "default", cosmic: "not_requested" }, { folder: "left_untouched", cosmic: "left_behind" }])
      check.deepEqual(eraseSteps(t, { ...running, outcome }).map(step => step.label), labels.filter((_, i) => ![0, 5].includes(i) || groups[i].includes(index)));
    check.deepEqual(eraseActions(running, false), []);
    const blocked = actions(phase, index >= 4, ["retry", "cancel"], "erase_incomplete");
    check.deepEqual(eraseSteps(t, blocked).filter(step => step.mark === "blocked").map(step => step.active), groups.some(group => group.includes(index)) ? [true] : []);
    check.deepEqual(eraseActions(blocked, false), index >= 4 ? ["retry"] : ["cancel", "retry"]);
    check.deepEqual(eraseActions(blocked, true), []);
  }
  const approval = { id, state: "approval", phase: "copies", irreversible: false, actions: ["cancel"] };
  check.equal(eraseSteps(t, approval)[0].mark, "waiting");
  check.deepEqual(eraseActions(approval, false), ["cancel"]);
  check.deepEqual(eraseActions(actions("folder_check", false, ["retry", "cancel", "erase_here"], "folder"), false), ["cancel", "erase_here", "retry"]);
  check.deepEqual(eraseActions(actions("copies", false, ["retry", "skip", "cancel"], "cosmic"), false), ["cancel", "skip", "retry"]);
  check.deepEqual(eraseActions({ state: "complete", actions: [] }, false), []);
  check.deepEqual(eraseActions({ state: "cancelled", actions: [] }, false), []);
  check.equal(eraseEnd(t, complete), "");
  check.equal(eraseEnd(t, { ...complete, folder: "erased", cosmic: "erased", signOut: "confirmed" }), "");
  check.equal(eraseEnd(t, { ...complete, cosmic: "empty" }), "");
  check.equal(eraseEnd(t, { ...complete, folder: "left_untouched", cosmic: "pending", signOut: "unconfirmed" }), [t.eraseFolderKept, t.eraseCloudPending, t.eraseSignOutUnknown].join(" "));
  check.equal(eraseEnd(t, { ...complete, folder: "files_remain", cosmic: "left_behind" }), [t.eraseFilesRemain, t.eraseCloudKept].join(" "));
  check.equal(eraseEnd(t, { ...complete, cosmic: "unconfirmed" }), t.eraseCloudUnknown);
  check.equal(eraseEnd(t, { ...complete, cosmic: "this_device_only" }), t.eraseCloudLegacy);
}

const input = { challenge: id, word: "DELETE", removeCopies: false };
check.equal(accepts("eraseStart", input), true);
for (const change of [{ word: "delete" }, { word: " DELETE" }, { challenge: "other" }, { removeCopies: "false" }, { url: "https://invalid.example" }]) {
  check.equal(accepts("eraseStart", { ...input, ...change }), false);
}
check.equal(accepts("eraseOpen", { id }), true);
check.equal(accepts("eraseOpen", { id, url: "https://invalid.example" }), false);
check.equal(accepts("eraseControl", { id, action: "retry" }), true);
check.equal(accepts("eraseControl", { id, action: "erase" }), false);
const site = "https://cosmic.example";
check.equal(browserPage(`${site}/approve`, site), `${site}/approve`);
for (const target of ["file:///approve", "https://cosmic.example.invalid/approve", "https://other.example/approve", "https://user@cosmic.example/approve", "http://cosmic.example/approve", "https://cosmic.example:444/approve"]) {
  check.throws(() => browserPage(target, site));
}

let operation, starts = 0, releaseStart, serviceUp = true, created = true, unlocked = true, failProgress = false, announced = 0;
const client = {
  present: async () => { announced++; return { ok: true }; },
  erase: {
    progress: async () => {
      if (!serviceUp || failProgress) throw { code: "unavailable" };
      if (!operation) throw { code: "operation_missing" };
      return operation;
    },
    preview: async () => preview,
    start: async () => {
      starts++; unlocked = false;
      await new Promise(resolve => { releaseStart = resolve; });
      throw { code: "unavailable" };
    },
    control: async (_id, action) => {
      assert.equal(action, "retry");
      // A service that restarted refuses an app that has not announced itself.
      if (!announced) throw { code: "not_present" };
      created = false; operation = { id, state: "complete", actions: [], result: complete };
      return operation;
    },
  },
  status: async () => {
    if (!serviceUp) throw { code: "unavailable" };
    if (operation && "phase" in operation) throw { code: "erase_in_progress" };
    return { created, unlocked };
  },
  settings: { get: async () => DEFAULTS },
  prompts: { list: async () => [] },
  close: async () => {},
};
const open = () => createLink({ connect: async () => client, handle: () => "1" });
function until(link, condition) {
  if (condition(link.snapshot())) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Erase link did not reach the expected state")), 5000);
    link.onChange(state => { if (condition(state)) { clearTimeout(timer); resolve(); } });
  });
}
const link = open();
try {
  link.start(); await until(link, state => state.phase === "ready");
  check.equal((await link.eraseStart(input)).code, "erase_changed");
  await link.erasePreview();
  check.equal((await link.eraseStart({ ...input, word: "BORRAR" })).code, "erase_changed");
  await link.erasePreview();
  const request = link.eraseStart(input);
  check.equal((await link.eraseStart(input)).code, "erase_in_progress");
  check.equal(starts, 1);
  operation = { id, state: "approval", phase: "copies", irreversible: false, actions: ["cancel"], approveUrl: `${site}/approve`, expiresAt: now + 300000 };
  failProgress = true;
  releaseStart();
  check.equal((await request).code, "unavailable");
  check.equal(link.snapshot().erase.checking, true);
  failProgress = false; await link.refresh();
  check.equal(link.snapshot().erase.operation.state, "approval");
  check.equal("approveUrl" in link.snapshot().erase.operation, false);
  check.equal(link.snapshot().unlocked, false);
  check.equal((await link.eraseControl(id, "skip")).code, "invalid");
  serviceUp = false; await link.refresh();
  check.equal(link.snapshot().erase.checking, true);
  check.equal(link.snapshot().erase.operation.id, id);
} finally { await link.stop(); }

serviceUp = true;
operation = actions("vault", true, ["retry"], "erase_incomplete");
const resumed = open();
try {
  resumed.start(); await until(resumed, state => state.erase?.operation?.state === "blocked");
  check.equal(resumed.snapshot().erase.operation.id, id);
  check.equal((await resumed.eraseControl(id, "cancel")).code, "invalid");
  check.equal((await resumed.eraseControl(id, "retry")).ok, true);
  check.equal(resumed.snapshot().created, false);
  check.deepEqual(resumed.snapshot().erase.operation.result, complete);
  check.equal(starts, 1);
} finally { await resumed.stop(); }

class Element extends EventTarget {
  attributes = new Map();
  children = [];
  constructor(tag) {
    super();
    this.tag = tag;
    const classes = new Set();
    this.classList = {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
    };
  }
  get id() { return this.getAttribute("id"); }
  get textContent() { return this.children.map(child => child instanceof Element ? child.textContent : child).join(""); }
  set textContent(text) { this.replaceChildren(text); }
  get isConnected() { return true; }
  closest() { return null; }
  focus() {}
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
}

const descendants = node => node.children.filter(child => child instanceof Element).flatMap(child => [child, ...descendants(child)]);
const find = (root, name, value) => descendants(root).find(node => node.getAttribute(name) === value);
const settle = () => new Promise(resolve => setImmediate(resolve));
const previousDocument = globalThis.document, previousWindow = globalThis.window;
const bridge = {};
try {
  globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) };
  globalThis.window = { vault: bridge };
  const { eraseConfirmation } = await import("../dist/renderer/erase.js");
  const { flow } = await import("../dist/renderer/ui.js");

  for (const [t, word, from] of [[en, "DELETE", "settings"], [es, "BORRAR", "locked"]]) {
    let sync = true;
    const calls = [], refusal = Promise.withResolvers();
    bridge.erasePreview = async () => ({ ok: true, preview: { ...preview, word, cosmic: { ...preview.cosmic, sync } } });
    bridge.eraseStart = input => { calls.push(input); return refusal.promise; };
    flow.eraseNote = "saved";
    const root = eraseConfirmation({ t }, from);
    await settle();

    const form = descendants(root).find(node => node.tag === "form");
    const options = find(form, "class", "erase-options");
    const [exportRow, copiesRow] = options.children;
    check.equal(find(exportRow, "role", "status").textContent, t.exportSaved);
    check.equal(form.children[1].textContent, "");
    const control = find(copiesRow, "role", "switch");
    const detail = find(copiesRow, "id", control.getAttribute("aria-describedby"));
    check.deepEqual(descendants(form).filter(node => ["button", "input"].includes(node.tag))
      .map(node => node.getAttribute("aria-label") ?? node.textContent), [t.exportAction, t.removeCopies, t.eraseConfirm, t.cancel, t.erase]);
    check.deepEqual([control.tag, control.getAttribute("type"), control.getAttribute("aria-label")], ["button", "button", t.removeCopies]);
    check.deepEqual([control.getAttribute("aria-checked"), detail.textContent], ["false", t.eraseRetainCopies]);
    control.dispatchEvent(new Event("click"));
    check.deepEqual([control.getAttribute("aria-checked"), detail.textContent], ["true", t.eraseLegacy]);
    check.equal(calls.length, 0);

    const field = find(form, "name", "erase-word");
    field.value = word;
    field.dispatchEvent(new Event("input"));
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    check.deepEqual(calls, [{ challenge: id, word, removeCopies: true }]);
    check.equal(control.disabled, true);
    refusal.resolve({ ok: false, code: "erase_changed" });
    await settle();
    check.deepEqual([control.getAttribute("aria-checked"), detail.textContent, control.disabled], ["false", t.eraseRetainCopies, false]);
    check.equal(form.children[1].textContent, t.eraseChanged);
    check.equal(field.value, "");

    sync = false;
    const noSync = eraseConfirmation({ t }, from);
    await settle();
    check.equal(find(noSync, "role", "switch"), undefined);
  }
} finally {
  if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
}
