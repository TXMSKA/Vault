import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { en, es } from "../src/renderer/i18n.ts";
import { house } from "../src/renderer/house-words.ts";
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
import { createSync } from "../src/main/sync.ts";

class ClassList {
  constructor(el) { this.el = el; }
  add(...names) { for (const name of names) if (name && !this.el.classes.includes(name)) this.el.classes.push(name); this.el.syncClass(); }
  remove(...names) { this.el.classes = this.el.classes.filter(name => !names.includes(name)); this.el.syncClass(); }
  toggle(name, on = !this.contains(name)) { if (on) this.add(name); else this.remove(name); }
  contains(name) { return this.el.classes.includes(name); }
}
class El {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.classes = []; this.classList = new ClassList(this); this.disabled = false; this.checked = false; this._value = ""; this.style = {}; }
  syncClass() { this.attrs.class = this.classes.join(" "); }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === "class") this.classes = String(value).split(/\s+/).filter(Boolean); if (name === "value") this._value = String(value); if (name === "disabled") this.disabled = true; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(item => item !== fn); }
  dispatch(type) { if (type === "click" && this.disabled) return; const event = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }; for (const fn of [...(this.listeners[type] ?? [])]) fn(event); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelectorAll(selector) {
    const match = selector.split(",").map(item => item.trim()).map(item => {
      if (item.startsWith(".")) return node => node.classList.contains(item.slice(1));
      const attr = item.match(/^(\w*)\[([\w-]+)="([^"]+)"\]$/);
      return attr ? node => (!attr[1] || attr[1] === node.tag) && node.attrs[attr[2]] === attr[3] : node => node.tag === item;
    });
    const out = [];
    const visit = node => { for (const child of node.children ?? []) { if (!child || typeof child === "string") continue; if (match.some(test => test(child))) out.push(child); visit(child); } };
    visit(this); return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  contains(node) { return node === this || this.children.some(child => child instanceof El && child.contains(node)); }
  get value() { return this._value; }
  set value(value) { this._value = String(value); }
  get type() { return this.attrs.type ?? ""; }
  set type(value) { this.attrs.type = value; }
  get childElementCount() { return this.children.filter(child => child instanceof El).length; }
  set textContent(text) { this.children = [text]; }
  focus() { document.activeElement = this; }
}
const textOf = node => node == null || node === false ? "" : typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");
// The Approve all bar on screen: drawn for the kinds that can use it, and hidden until two requests can be answered together.
const shownAll = root => { let count = 0; const visit = node => { if (!node || typeof node === "string") return; if (node.classList?.contains("rall") && !node.hidden) count++; for (const child of node.children ?? []) visit(child); }; visit(root); return count; };
const buttons = (root, label) => {
  const found = [];
  const visit = node => { if (!node || typeof node === "string") return; if (node.tag === "button" && textOf(node).trim() === label) found.push(node); for (const child of node.children ?? []) visit(child); };
  visit(root); return found;
};
const has = (root, name) => { try { field(root, name); return true; } catch { return false; } };
const click = (root, label) => { const found = buttons(root, label); if (found.length !== 1) throw new Error(`missing ${label}`); found[0].dispatch("click"); };
const field = (root, name) => {
  let found;
  const visit = node => { if (found || !node || typeof node === "string") return; if (node.tag === "input" && node.attrs.name === name) found = node; for (const child of node.children ?? []) visit(child); };
  visit(root); if (!found) throw new Error("missing field"); return found;
};
const formOf = root => {
  let found;
  const visit = node => { if (found || !node || typeof node === "string") return; if (node.tag === "form") found = node; for (const child of node.children ?? []) visit(child); };
  visit(root); if (!found) throw new Error("missing form"); return found;
};
const until = async (step, predicate) => { for (let i = 0; i < 20 && !predicate(); i++) await new Promise(resolve => { setTimeout(resolve, 0); }); if (!predicate()) throw new Error(step); };

const calls = [], signedOut = { signedIn: false, sync: false, email: null, displayName: null, storage: null, storageStale: false, managedSync: null, lastSynced: null, computers: 0, pending: 0, conflicts: 0, problem: null };
const person = { ...signedOut, signedIn: true, email: "ana.ruiz@example.com", displayName: "Ana Ruiz", storage: { used: 1.8e9, pool: 5e9 } };
const home = { path: "C:\\Users\\Ana\\AppData\\Local\\Cosmic\\apps\\Vault", isDefault: true, state: "ready", revision: 1, problem: null };
let accountState = signedOut, localState = home, datasets = 0, releaseWait = () => {};
const bridge = {
  accountStatus: async () => ({ ok: true, account: accountState }),
  localStatus: async () => ({ ok: true, local: localState }),
  syncSignIn: async () => ({ ok: true }),
  syncSignInOpen: async () => { calls.push("reopen"); return { ok: true }; },
  syncWait: async () => { accountState = person; return { ok: true, account: person.email, datasets }; },
  syncEnable: async () => { calls.push("setup"); return { ok: false, code: "sync_acceptance_required" }; },
  syncJoin: async () => { calls.push("join"); return { ok: false, code: "sync_acceptance_required" }; },
  syncAcceptance: async () => { calls.push("acceptance"); return { ok: true }; },
  syncAcceptanceOpen: async () => ({ ok: true }),
  syncAcceptanceWait: () => new Promise(resolve => { releaseWait = resolve; }),
  syncCancel: async () => { calls.push("cancel"); releaseWait({ ok: false, code: "cancelled" }); return { ok: true }; },
  localChooseJoin: async () => ({ ok: false, code: "cancelled" }),
  localCancelJoin: async () => { calls.push("clear"); return { ok: true }; },
  localChange: async () => ({ ok: false, code: "cancelled" }),
  localRetry: async () => ({ ok: true, local: localState }),
  localDefault: async () => ({ ok: true, local: home }),
  syncNow: async () => ({ ok: false, code: "cancelled" }),
  accountDisconnect: async options => { calls.push(options); accountState = options.signOut ? signedOut : person; return { ok: true, account: accountState }; },
};
globalThis.document = { createElement: tag => new El(tag), createElementNS: (_namespace, tag) => new El(tag), addEventListener() {}, removeEventListener() {} };
globalThis.window = { vault: bridge };
const { cosmic, existing } = await import("../src/renderer/sync.ts");
const { welcome, create, restore, recoveryKey } = await import("../src/renderer/setup.ts");
const { accountSection } = await import("../src/renderer/account.ts");
const { session, resetSession } = await import("../src/renderer/session.ts");
const { request } = await import("../src/renderer/requests.ts");
const { shortValues } = await import("../src/renderer/overlays.ts");
const { view, flow } = await import("../src/renderer/ui.ts");

let leave = [];
view.leave = cleanup => leave.push(cleanup);
const disposeScreen = () => { for (const cleanup of leave.splice(0)) cleanup(); };
const screen = (builder, dictionary) => { disposeScreen(); return builder({ t: dictionary, state: { language: dictionary === es ? "es" : "en" } }); };
const problem = (root, code) => root.querySelector(".account-notice")?.attrs["data-state"] === code;
let stage = "setup";
try {
  stage = "command review and queue updates";
  const prompt = { id: "example-id", kind: "run", app: { id: "sample", name: "Sample" }, project: "Example", cwd: "C:\\work\\example", commands: [["example-a"], ["example-b"], ["example-c"], ["example-d"]], expiresAt: new Date(Date.now() + 60000).toISOString() };
  const card = request({ t: en, state: { hello: false, waiting: 1 } }, prompt);
  try {
    assert.equal(buttons(card.root, en.approve)[0].disabled, true);
    click(card.root, en.moreCommands(1));
    assert.equal(textOf(card.root).includes("example-d"), true);
    assert.equal(buttons(card.root, en.approve)[0].disabled, false);
    const password = field(card.root, "password");
    const reject = buttons(card.root, en.reject)[0];
    card.updateWaiting(2);
    assert.equal(field(card.root, "password"), password);
    assert.equal(buttons(card.root, en.reject)[0], reject);
    assert.equal(textOf(card.root).includes("example-d"), true);
    assert.equal(textOf(card.root).includes(en.queueOf(1, 2)), true);
  } finally { card.dispose(); }

  stage = "expired run cannot be approved";
  const expired = request({ t: en, state: { hello: true, waiting: 1 } }, { ...prompt, commands: [["example"]], expiresAt: new Date(Date.now() - 1000).toISOString() });
  try { assert.equal(buttons(expired.root, en.approve)[0].disabled, true); }
  finally { expired.dispose(); }

  stage = "expired unlock request cannot be answered";
  const expiredUnlock = request({ t: en, state: { hello: true, waiting: 1 } }, { ...prompt, kind: "unlock", reason: null, expiresAt: new Date(Date.now() - 1000).toISOString() });
  try {
    // With Windows Hello set up, Hello is the answer of the unlock card (its button), and the master password is behind a link.
    assert.equal(buttons(expiredUnlock.root, en.unlock)[0].disabled, true);
    assert.equal(textOf(expiredUnlock.root).includes(en.usePassword), true); assert.equal(has(expiredUnlock.root, "password"), false);
    assert.equal(textOf(expiredUnlock.root).includes(en.expires(0)), true);
  } finally { expiredUnlock.dispose(); }

  stage = "the unlock card answers with Windows Hello, and with the master password when it is not set up";
  {
    const asked = { ...prompt, kind: "unlock", reason: null, expiresAt: new Date(Date.now() + 60000).toISOString() }; const seen = [];
    bridge.unlockWithHello = async input => { seen.push(["hello", input.id]); return { ok: true }; }; bridge.unlock = async input => { seen.push(["password", input.id]); return { ok: true }; };
    const card = request({ t: en, state: { hello: true, waiting: 1 } }, asked);
    try {
      assert.equal(has(card.root, "password"), false);
      await formOf(card.root).onsubmit({ preventDefault() {} }); assert.deepEqual(seen, [["hello", asked.id]]);
      click(card.root, en.usePassword); assert.equal(has(card.root, "password"), true); assert.equal(textOf(card.root).includes(en.useHello), true);
      field(card.root, "password").value = "synthetic"; await formOf(card.root).onsubmit({ preventDefault() {} }); assert.deepEqual(seen.at(-1), ["password", asked.id]);
    } finally { card.dispose(); }
    const plain = request({ t: en, state: { hello: false, waiting: 1 } }, asked);
    try { assert.equal(has(plain.root, "password"), true); assert.equal(textOf(plain.root).includes(en.useHello), false); } finally { plain.dispose(); }
  }

  stage = "a request is answered with one click while the proof of the sitting stands";
  {
    const sent = [];
    bridge.approveHeld = async input => { sent.push(["held", input.id]); return { ok: true }; }; bridge.pickApproveHeld = async input => { sent.push(["pick", input.id, input.entry]); return { ok: true }; };
    bridge.approveRunWithHello = async input => { sent.push(["hello", input.id]); return { ok: true }; }; bridge.approveRun = async input => { sent.push(["password", input.id]); return { ok: true }; };
    for (const hello of [true, false]) {
      const card = request({ t: en, state: { hello, proofValid: true, waiting: 1 } }, { ...prompt, commands: [["example"]] });
      try {
        // No password, no Windows Hello line and no way to change the answer: the card is the request and one primary answer.
        assert.equal(has(card.root, "password"), false); assert.equal(textOf(card.root).includes(en.usePassword), false); assert.equal(textOf(card.root).includes(en.useHello), false);
        assert.equal(buttons(card.root, en.approve)[0].disabled, false);
        await formOf(card.root).onsubmit({ preventDefault() {} }); assert.deepEqual(sent.at(-1), ["held", prompt.id]);
      } finally { card.dispose(); }
    }
    // A key, a permission and an ssh request are the same.
    for (const kind of ["key", "ssh", "permission"]) {
      const card = request({ t: en, state: { hello: true, proofValid: true, waiting: 1 } }, { ...prompt, id: `held-${kind}`, kind, entry: "e", label: "Synthetic" });
      try { assert.equal(has(card.root, "password"), false); await formOf(card.root).onsubmit({ preventDefault() {} }); assert.deepEqual(sent.at(-1), ["held", `held-${kind}`]); } finally { card.dispose(); }
    }
    const picking = request({ t: en, state: { hello: true, proofValid: true, waiting: 1 } }, { id: "held-pick", kind: "pick", app: { id: "sample", name: "Sample" }, expiresAt: new Date(Date.now() + 60000).toISOString(), options: [{ id: "alpha", label: "alpha", allowed: false }] });
    try {
      const radio = picking.root.querySelectorAll("input").find(input => input.attrs.type === "radio" && input.attrs.value === "alpha"); radio.checked = true; radio.dispatch("change");
      await formOf(picking.root).onsubmit({ preventDefault() {} }); assert.deepEqual(sent.at(-1), ["pick", "held-pick", "alpha"]);
    } finally { picking.dispose(); }
    // The proof lapsed before the click: the service says so, and the card asks the usual way (Windows Hello here) with a line that says why.
    bridge.approveHeld = async () => ({ ok: false, code: "proof_required" });
    const lapsing = request({ t: en, state: { hello: true, proofValid: true, waiting: 1 } }, { ...prompt, id: "lapsed", commands: [["example"]] });
    try {
      await formOf(lapsing.root).onsubmit({ preventDefault() {} });
      assert.equal(textOf(lapsing.root).includes(en.proofLapsed), true); assert.equal(textOf(lapsing.root).includes(en.usePassword), true);
      await formOf(lapsing.root).onsubmit({ preventDefault() {} }); assert.deepEqual(sent.at(-1), ["hello", "lapsed"]);
    } finally { lapsing.dispose(); }
    const connecting = request({ t: en, state: { hello: false, unlocked: false, waiting: 1 } }, { ...prompt, kind: "ssh", entry: "", label: "" });
    try { assert.equal(connecting.root.querySelectorAll(".allowsel").length, 0); } finally { connecting.dispose(); }
    // The unlock card never takes the held answer: an unlock is the proof itself.
    const unlockCard = request({ t: en, state: { hello: false, proofValid: true, waiting: 1 } }, { ...prompt, kind: "unlock", reason: null });
    try { assert.equal(has(unlockCard.root, "password"), true); } finally { unlockCard.dispose(); }
  }

  stage = "Approve all answers the requests of one kind with one proof";
  {
    const sent = [], ids = [], again = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => { setTimeout(resolve, 0); }); };
    bridge.approveAll = async input => { sent.push(["password", input.password]); ids.push(input.ids); return { ok: true, failed: 0 }; }; bridge.approveAllWithHello = async input => { ids.push(input.ids); sent.push(["hello"]); return { ok: true, failed: 0 }; };
    bridge.approveAllHeld = async input => { ids.push(input.ids); sent.push(["held"]); return { ok: true, failed: 0 }; }; bridge.rejectAll = async input => { sent.push(["reject", input.ids]); return { ok: true, failed: 0 }; };
    const run = { ...prompt, id: "batch-run", commands: [["example"]], expiresAt: new Date(Date.now() + 60000).toISOString() };
    const all = () => en.viewAll;
    const backOf = root => root.querySelectorAll("button").find(node => node.attrs["aria-label"] === en.back);
    const boxes = root => root.querySelectorAll("input").filter(node => node.attrs.type === "checkbox");
    let batchSize = 3;
    const listed = n => [run, ...Array.from({ length: n - 1 }, (_, i) => ({ ...run, id: `batch-${i}`, app: { id: `app-${i}`, name: `Agent ${i}` }, kind: i % 2 ? "key" : "permission", entry: "e", label: `Key ${i}` }))];
    bridge.batchPrompts = async () => ({ ok: true, prompts: listed(batchSize) });
    const approving = async (card, n) => { batchSize = n; click(card.root, all(n)); await again(); };
    // Offered only from two requests that can be answered together, and beside the existing answers.
    for (const batch of [0, 1]) { const one = request({ t: en, state: { hello: false, waiting: batch, batch } }, run); try { assert.equal(shownAll(one.root), 0); } finally { one.dispose(); await again(); } }
    // A request that arrives while the card is open brings the bar in, with the new count; one answered elsewhere takes it away again.
    { const live = request({ t: en, state: { hello: false, waiting: 1, batch: 0 } }, run);
      try { assert.equal(shownAll(live.root), 0); live.updateWaiting(3, 3); assert.equal(shownAll(live.root), 1); assert.equal(buttons(live.root, all(3)).length, 1); live.updateWaiting(1, 0); assert.equal(shownAll(live.root), 0); } finally { live.dispose(); await again(); } }
    // The kinds that need a choice or typing never offer it, whatever the state says.
    for (const asked of [{ ...run, kind: "pick", options: [] }, { ...run, kind: "unlock", reason: null }, { ...run, kind: "passkeyget", site: "example.com", accounts: [{ id: "a", user: "u", title: "t" }] }, { ...run, kind: "entryask", secret: "env", name: "N", note: "", fields: ["A"], exists: false }]) {
      const card = request({ t: en, state: { hello: false, waiting: 3, batch: 3 } }, asked);
      try { assert.equal(buttons(card.root, all(3)).length, 0); assert.equal(shownAll(card.root), 0); } finally { card.dispose(); await again(); }
    }
    // The password the card asks for is the proof; without it nothing is sent.
    const typed = request({ t: en, state: { hello: false, waiting: 3, batch: 3 } }, run);
    try {
      assert.equal(buttons(typed.root, all(3)).length, 1);
      // The link only opens the list: a row per request, all ticked, nothing sent, the card's own answers replaced by Reject all and Approve 3.
      await approving(typed, 3); assert.deepEqual(sent, []);
      assert.equal(typed.root.querySelectorAll(".ritem").length, 3); assert.equal(textOf(typed.root).includes(en.requestsTitle(3)), true); assert.equal(buttons(typed.root, en.viewAll).length, 0); assert.equal(buttons(typed.root, en.rejectEvery).length, 1);
      assert.equal(boxes(typed.root).every(box => box.checked), true);
      assert.equal(typed.root.querySelectorAll(".rrow").every(row => !row.classList.contains("one")), true);
      await formOf(typed.root).onsubmit({ preventDefault() {} }); await again(); assert.deepEqual(sent, []);
      field(typed.root, "password").value = "synthetic"; await formOf(typed.root).onsubmit({ preventDefault() {} }); await again(); assert.deepEqual(sent.at(-1), ["password", "synthetic"]); assert.deepEqual(ids.at(-1), listed(3).map(one => one.id));
      // An unticked request is left out of the answer and stays waiting; the arrow goes back to the card; Reject all turns down the list, ticked or not.
      const second = boxes(typed.root)[1]; second.checked = false; second.dispatch("change");
      assert.equal(buttons(typed.root, en.approveCount(2)).length, 1);
      field(typed.root, "password").value = "synthetic"; await formOf(typed.root).onsubmit({ preventDefault() {} }); await again(); assert.deepEqual(ids.at(-1), listed(3).map(one => one.id).filter((_, i) => i !== 1));
      backOf(typed.root).dispatch("click"); assert.equal(typed.root.querySelectorAll(".ritem").length, 0); assert.equal(buttons(typed.root, all(3)).length, 1);
      click(typed.root, all(3)); await again(); click(typed.root, en.rejectEvery); await again(); assert.deepEqual(sent.at(-1), ["reject", listed(3).map(one => one.id)]);
    } finally { typed.dispose(); await again(); }
    const hello = request({ t: en, state: { hello: true, waiting: 2, batch: 2 } }, run);
    try { await approving(hello, 2); await formOf(hello.root).onsubmit({ preventDefault() {} }); await again(); assert.deepEqual(sent.at(-1), ["hello"]); assert.deepEqual(ids.at(-1), listed(2).map(one => one.id)); } finally { hello.dispose(); await again(); }
    // While the proof of the sitting stands one click is enough; a lapsed proof puts the usual way back.
    const held = request({ t: en, state: { hello: true, proofValid: true, waiting: 2, batch: 2 } }, run);
    try { await approving(held, 2); await formOf(held.root).onsubmit({ preventDefault() {} }); await again(); assert.deepEqual(sent.at(-1), ["held"]); assert.deepEqual(ids.at(-1), listed(2).map(one => one.id)); } finally { held.dispose(); await again(); }
    bridge.approveAllHeld = async () => ({ ok: false, code: "proof_required" });
    const lapsing = request({ t: en, state: { hello: true, proofValid: true, waiting: 2, batch: 2 } }, run);
    try { await approving(lapsing, 2); await formOf(lapsing.root).onsubmit({ preventDefault() {} }); await again(); assert.equal(textOf(lapsing.root).includes(en.proofLapsed), true); assert.equal(textOf(lapsing.root).includes(en.usePassword), true); } finally { lapsing.dispose(); await again(); }
    // A card of the batch that failed is said on the card that takes the place of the batch, once.
    bridge.approveAllWithHello = async () => ({ ok: true, failed: 2 });
    const failing = request({ t: en, state: { hello: true, waiting: 3, batch: 3 } }, run);
    try { await approving(failing, 3); await formOf(failing.root).onsubmit({ preventDefault() {} }); await again(); } finally { failing.dispose(); await again(); }
    const next = request({ t: en, state: { hello: true, waiting: 1 } }, { ...run, id: "batch-next" });
    try { assert.equal(textOf(next.root).includes(en.batchFailed(2)), true); } finally { next.dispose(); await again(); }
    const after = request({ t: en, state: { hello: true, waiting: 1 } }, { ...run, id: "batch-after" });
    try { assert.equal(textOf(after.root).includes(en.batchFailed(2)), false); } finally { after.dispose(); await again(); }
    // A run whose commands are folded on its card (four of them) is reviewed with every command shown, so the review answers where the single card first asks to expand.
    const four = { ...run, commands: [["a"], ["b"], ["c"], ["d"]] };
    const many = request({ t: en, state: { hello: false, waiting: 3, batch: 3 } }, four);
    try {
      assert.equal(many.root.querySelectorAll(".command").length, 3);
      bridge.batchPrompts = async () => ({ ok: true, prompts: [four, { ...four, id: "batch-more" }, { ...run, id: "batch-key", kind: "key", entry: "e", label: "L" }] });
      click(many.root, all(3)); await again();
      assert.equal(many.root.querySelectorAll(".command").length, 8); const before = sent.length;
      field(many.root, "password").value = "synthetic"; await formOf(many.root).onsubmit({ preventDefault() {} }); await again(); assert.equal(sent.length, before + 1);
    } finally { many.dispose(); await again(); }
    // The list that changed under the review is read again before anything is approved.
    bridge.batchPrompts = async () => ({ ok: true, prompts: listed(3) });
    const moving = request({ t: en, state: { hello: false, waiting: 3, batch: 3 } }, run);
    try {
      click(moving.root, all(3)); await again(); assert.equal(moving.root.querySelectorAll(".ritem").length, 3);
      bridge.batchPrompts = async () => ({ ok: true, prompts: listed(4) }); moving.updateWaiting(4, 4); await again();
      // What arrived is at the end and unticked, so the answer is still the three the person had ticked.
      assert.equal(moving.root.querySelectorAll(".ritem").length, 4); assert.deepEqual(boxes(moving.root).map(box => box.checked), [true, true, true, false]); assert.equal(buttons(moving.root, en.approveCount(3)).length, 1);
      bridge.batchPrompts = async () => ({ ok: true, prompts: listed(1) }); moving.updateWaiting(1, 0); await again();
      assert.equal(moving.root.querySelectorAll(".ritem").length, 0); assert.equal(shownAll(moving.root), 0);
    } finally { moving.dispose(); await again(); }
    // Another request in the place of one reviewed, with the count unchanged, is read again; a refused answer is too.
    bridge.batchPrompts = async () => ({ ok: true, prompts: listed(3) });
    const swapped = request({ t: en, state: { hello: false, waiting: 3, batch: 3, batchKey: "a" } }, run);
    try {
      click(swapped.root, all(3)); await again(); assert.equal(textOf(swapped.root).includes(en.reviewGone), false);
      const replies = [];
      bridge.batchPrompts = () => new Promise(resolve => replies.push(resolve));
      swapped.updateWaiting(3, 3, "b"); swapped.updateWaiting(3, 3, "c");
      replies[0]({ ok: true, prompts: listed(3) }); await again();
      replies[1]({ ok: true, prompts: [...listed(2), { ...run, id: "batch-new" }] }); await again();
      assert.deepEqual(boxes(swapped.root).map(box => [box.attrs.value, box.checked]), [["batch-run", true], ["batch-0", true], ["batch-new", false]]);
    } finally { swapped.dispose(); await again(); }
    bridge.batchPrompts = async () => ({ ok: true, prompts: listed(3) }); const answered = bridge.approveAll; bridge.approveAll = async () => ({ ok: false, code: "review_changed" });
    const refused = request({ t: en, state: { hello: false, waiting: 3, batch: 3 } }, run);
    try {
      click(refused.root, all(3)); await again(); field(refused.root, "password").value = "synthetic"; await formOf(refused.root).onsubmit({ preventDefault() {} }); await again();
      assert.equal(textOf(refused.root).includes(en.reviewGone), true); assert.equal(refused.root.querySelectorAll(".ritem").length, 3);
    } finally { refused.dispose(); await again(); bridge.approveAll = answered; }
    // The review shows what the single card shows, and a list that does not fit is approved only once scrolled to its end.
    const full = { ...run, commands: [["example", "--with", "a-long-argument"], ["second"]], cwd: "C:\\synthetic\\project", project: "synthetic", problem: "missing" }, digest = "ab".repeat(32);
    bridge.batchPrompts = async () => ({ ok: true, prompts: [full, { ...run, id: "batch-sign", kind: "sign", name: "Release key", label: "synthetic.exe", digest }] });
    const sizes = { scrollHeight: 500, clientHeight: 100, scrollTop: 0 }, proto = Object.getPrototypeOf(document.createElement("div"));
    for (const name of Object.keys(sizes)) Object.defineProperty(proto, name, { configurable: true, get: () => sizes[name], set() {} });
    const long = request({ t: en, state: { hello: false, waiting: 2, batch: 2 } }, run);
    try {
      click(long.root, all(2)); await again();
      assert.equal(long.root.querySelectorAll(".rfolder").length, 1); assert.equal(long.root.querySelectorAll(".command").length, 2); assert.equal(textOf(long.root).includes(en.runMissing("synthetic")), true); assert.equal(textOf(long.root).includes("SHA-256"), true); assert.equal(textOf(long.root).includes("synthetic.exe"), true);
      const approve = () => buttons(long.root, en.approveCount(2))[0], before = sent.length;
      field(long.root, "password").value = "synthetic"; assert.equal(approve().disabled, true); await formOf(long.root).onsubmit({ preventDefault() {} }); await again(); assert.equal(sent.length, before);
      sizes.scrollTop = 400; long.root.querySelectorAll(".rreview")[0].dispatch("scroll"); assert.equal(approve().disabled, false);
      await formOf(long.root).onsubmit({ preventDefault() {} }); await again(); assert.equal(sent.length, before + 1);
    } finally { long.dispose(); await again(); for (const name of Object.keys(sizes)) delete proto[name]; }
    // An expired card, or a review that has too few left, does not start.
    const late = request({ t: en, state: { hello: false, waiting: 3, batch: 3 } }, { ...run, expiresAt: new Date(Date.now() - 1000).toISOString() });
    try { field(late.root, "password").value = "synthetic"; const before = sent.length; click(late.root, all(3)); await again(); assert.equal(sent.length, before); assert.equal(late.root.querySelectorAll(".ritem").length, 0); } finally { late.dispose(); await again(); }
    bridge.batchPrompts = async () => ({ ok: true, prompts: listed(1) });
    const lone = request({ t: en, state: { hello: false, waiting: 3, batch: 3 } }, run);
    try { click(lone.root, all(3)); await again(); assert.equal(lone.root.querySelectorAll(".ritem").length, 0); assert.equal(textOf(lone.root).includes(en.reviewGone), true); } finally { lone.dispose(); await again(); }
    bridge.batchPrompts = async () => ({ ok: true, prompts: listed(3) });
    // Spanish names it too.
    const spanish = request({ t: es, state: { hello: false, waiting: 3, batch: 3 } }, run);
    try { assert.equal(buttons(spanish.root, es.viewAll).length, 1); click(spanish.root, es.viewAll); await again(); assert.equal(buttons(spanish.root, es.approveCount(3)).length, 1); assert.equal(buttons(spanish.root, es.rejectEvery).length, 1); assert.equal(textOf(spanish.root).includes(es.requestsTitle(3)), true); } finally { spanish.dispose(); await again(); }
  }

  stage = "cancelling the short value dialog discards the checked preference";
  let modal;
  const previousModal = view.modal;
  view.modal = page => { modal = page; };
  try {
    const pending = shortValues(en, ["EXAMPLE"]);
    const checkbox = modal.querySelectorAll("input")[0]; checkbox.checked = true; checkbox.dispatch("change");
    click(modal, en.cancel);
    assert.deepEqual(await pending, { save: false, hide: false });
    assert.equal(modal, undefined);
  } finally { view.modal = previousModal; }

  stage = "a pick refused after its card was drawn again";
  {
    let release; bridge.pickApprove = () => new Promise(done => { release = done; });
    const asked = (id, keys) => ({ id, kind: "pick", app: { id: "sample", name: "Sample" }, expiresAt: new Date(Date.now() + 60000).toISOString(), options: keys.map(key => ({ id: key, label: key, allowed: false })) });
    const old = request({ t: en, state: { hello: false, waiting: 1 } }, asked("pick-one", ["alpha", "beta"]));
    let fresh, later;
    try {
      const radio = old.root.querySelectorAll("input").find(input => input.attrs.type === "radio" && input.attrs.value === "alpha"); radio.checked = true; radio.dispatch("change");
      field(old.root, "password").value = "synthetic";
      const form = formOf(old.root); const answered = form.onsubmit({ preventDefault() {} }); await until("the answer is sent", () => release !== undefined);
      // The main process sent the keys again, without the deleted one, before the refusal arrived: the window draws the card of the same pick again.
      old.dispose(); fresh = request({ t: en, state: { hello: false, waiting: 1 } }, asked("pick-one", ["beta"]));
      assert.equal(textOf(fresh.root).includes(en.requestAnswered), false);
      release({ ok: false, code: "not_found" }); await answered;
      assert.equal(textOf(fresh.root).includes(en.requestAnswered), true);
      assert.equal(textOf(fresh.root).includes("alpha"), false);
      // Another pick, drawn later, never takes the notice.
      fresh.dispose(); later = request({ t: en, state: { hello: false, waiting: 1 } }, asked("pick-two", ["beta"]));
      assert.equal(textOf(later.root).includes(en.requestAnswered), false);
    } finally { old.dispose(); fresh?.dispose(); later?.dispose(); }
  }

  stage = "a pick refused while no card is mounted";
  {
    let release; bridge.pickApprove = () => new Promise(done => { release = done; });
    const asked = (id, keys) => ({ id, kind: "pick", app: { id: "sample", name: "Sample" }, expiresAt: new Date(Date.now() + 60000).toISOString(), options: keys.map(key => ({ id: key, label: key, allowed: false })) });
    const old = request({ t: en, state: { hello: false, waiting: 1 } }, asked("pick-one", ["alpha", "beta"]));
    let fresh, other;
    try {
      const radio = old.root.querySelectorAll("input").find(input => input.attrs.type === "radio" && input.attrs.value === "alpha"); radio.checked = true; radio.dispatch("change");
      field(old.root, "password").value = "synthetic";
      const answered = formOf(old.root).onsubmit({ preventDefault() {} }); await until("the answer is sent", () => release !== undefined);
      // The overlay disappeared: no card is mounted when the refusal arrives, and the disposed card must not take it.
      old.dispose(); release({ ok: false, code: "not_found" }); await answered;
      // Another pick never takes the held refusal; the same pick, drawn again, shows it.
      other = request({ t: en, state: { hello: false, waiting: 1 } }, asked("pick-two", ["beta"])); assert.equal(textOf(other.root).includes(en.requestAnswered), false); other.dispose();
      fresh = request({ t: en, state: { hello: false, waiting: 1 } }, asked("pick-one", ["beta"]));
      assert.equal(textOf(fresh.root).includes(en.requestAnswered), true);
    } finally { old.dispose(); fresh?.dispose(); other?.dispose(); }
  }

  stage = "a Windows Hello pick approval answered with the lock's code";
  {
    // The final outcome line failed after the approval: the vault locked and the answer is `locked`, which is not Hello being off.
    bridge.pickApproveWithHello = async () => ({ ok: false, code: "locked" });
    const asked = { id: "pick-hello", kind: "pick", app: { id: "sample", name: "Sample" }, expiresAt: new Date(Date.now() + 60000).toISOString(), options: [{ id: "alpha", label: "alpha", allowed: false }] };
    const card = request({ t: en, state: { hello: true, waiting: 1 } }, asked); let again;
    try {
      assert.equal(textOf(card.root).includes(en.usePassword), true);
      const radio = card.root.querySelectorAll("input").find(input => input.attrs.type === "radio" && input.attrs.value === "alpha"); radio.checked = true; radio.dispatch("change");
      await formOf(card.root).onsubmit({ preventDefault() {} });
      assert.equal(textOf(card.root).includes(en.helloUnavailable), false); assert.equal(textOf(card.root).includes(en.usePassword), true);
      // Hello is still offered to the next card.
      again = request({ t: en, state: { hello: true, waiting: 1 } }, { ...asked, id: "pick-hello-two" }); assert.equal(textOf(again.root).includes(en.usePassword), true);
    } finally { card.dispose(); again?.dispose(); }
  }

  for (const t of [en, es]) {
    stage = "account loading and signed out";
    accountState = signedOut; localState = home;
    let account = screen(accountSection, t);
    assert.ok(textOf(account).includes(t.loadingAccount));
    assert.equal(account.querySelector(".account-notice"), null);
    assert.ok(account.querySelector(".account-local"));
    await until("signed out", () => textOf(account).includes(t.connectCosmic));
    assert.equal(account.querySelector(".account-sync"), null);
    assert.equal(account.querySelector(".account-path").attrs.title, home.path);
    click(account, t.change);
    await until("cancelled picker", () => !buttons(account, t.change)[0].disabled);
    assert.equal(account.querySelector(".account-path").attrs.title, home.path);

    stage = "account waiting and first sync acceptance";
    calls.length = 0;
    const restoreWait = bridge.syncWait;
    let signInDone;
    bridge.syncWait = () => new Promise(resolve => { signInDone = resolve; });
    click(account, t.connect);
    await until("browser wait", () => signInDone && problem(account, "signing"));
    assert.equal(account.querySelector(".account-path").attrs.title, home.path);
    click(account, t.openAgain);
    assert.ok(calls.includes("reopen"));
    accountState = person;
    signInDone({ ok: true, account: person.email, datasets: 0 }); bridge.syncWait = restoreWait;
    await until("signed in", () => account.querySelector(".account-sync"));
    assert.equal(account.querySelector(".account-name").children[0], person.displayName);
    const switchFor = root => root.querySelector('[role="switch"]');
    const keepModal = view.modal;
    let asked;
    view.modal = page => { asked = page; };
    assert.equal(switchFor(account).attrs["aria-checked"], "false");
    switchFor(account).dispatch("click");
    assert.ok(textOf(asked).includes(t.startTitle) && textOf(asked).includes(t.startBody) && textOf(asked).includes(t.startKeep));
    assert.equal(account.querySelector(".account-notice"), null);
    click(asked, t.cancel);
    assert.equal(asked, undefined); assert.equal(calls.filter(item => item === "setup").length, 0);
    switchFor(account).dispatch("click"); formOf(asked).dispatch("submit");
    await until("acceptance offer", () => !asked && problem(account, "sync_acceptance_required"));
    assert.equal(calls.filter(item => item === "acceptance").length, 0);
    click(account, t.acceptInBrowser);
    await until("acceptance wait", () => problem(account, "accepting") && !buttons(account, t.openAgain)[0].disabled);
    assert.equal(buttons(account, t.cancel).length, 1);
    assert.equal(account.querySelector(".account-path").attrs.title, home.path);
    releaseWait({ ok: true });
    await until("setup resumes after acceptance", () => calls.filter(item => item === "setup").length === 2);
    assert.equal(asked, undefined);
    view.modal = keepModal;

    stage = "account notice priorities and Local states";
    const notices = [
      [{ problem: "sync_acceptance_required" }, {}, "sync_acceptance_required", t.problemAcceptance, t.acceptInBrowser],
      [{ problem: "sync_plan_required" }, {}, "sync_plan_required", t.problemPlan, t.retryAccount],
      [{ signedIn: false, problem: "sync_signin_required" }, {}, "sync_signin_required", t.problemSignIn, t.turnOffYes],
      [{ problem: "sync_storage_full", pending: 4 }, {}, "sync_storage_full", t.problemFull, t.retryAccount],
      [{ problem: "unavailable", storageStale: true }, {}, "unavailable", t.storageStale, t.retryAccount],
      [{ problem: "sync_dataset_exists" }, {}, "sync_dataset_exists", t.takenAlert, t.otherAccount],
      [{ problem: "sync_resume_unverified" }, {}, "sync_resume_unverified", t.resumeUnverified, t.retryAccount],
      [{}, { state: "moving" }, "moving", t.movingLocal],
      [{}, { state: "checking" }, "checking", t.loadingLocal],
      [{ problem: "sync_plan_required" }, { state: "missing", isDefault: false }, "local_missing", t.localMissing, t.useDefault],
      [{}, { state: "offline", isDefault: false }, "local_offline", t.localMissing, t.useDefault],
      [{}, { state: "permission" }, "local_permission", t.localPermission, t.retryAccount],
      [{}, { state: "changed" }, "local_changed", t.localChanged, t.change],
      [{}, { state: "incomplete" }, "local_incomplete", t.localIncomplete, t.retryAccount],
      [{}, { state: "error", problem: "local_cleanup" }, "local_cleanup", t.localCleanup, t.retryAccount],
    ];
    for (const [cloud, local, code, body, action] of notices) {
      accountState = { ...person, sync: true, ...cloud }; localState = { ...home, ...local };
      account = screen(accountSection, t);
      await until("account notice", () => problem(account, code));
      const cards = account.querySelectorAll(".account-notice");
      assert.equal(cards.length, 1);
      assert.ok(textOf(cards[0]).includes(body));
      assert.ok(cards[0].querySelectorAll("button").length <= 2);
      if (action) assert.equal(buttons(cards[0], action).length, 1);
      if (code !== "local_missing" && code !== "local_offline") assert.equal(buttons(account, t.useDefault).length, 0);
      assert.equal(account.querySelector(".account-path").attrs["aria-label"], home.path);
    }

    stage = "one notice at a time with both sides on, in a fixed order";
    const outside = { path: "D:\\Shared\\Vault", isDefault: false };
    // Both on: an external folder and Cosmic sync together. Each side shows only its own problem; the first row of the order wins.
    const order = [
      ["none", {}, {}, undefined],
      ["Cosmic only: sign-in", { signedIn: false, problem: "sync_signin_required" }, {}, "sync_signin_required"],
      ["Cosmic only: taken account", { problem: "sync_dataset_exists" }, {}, "sync_dataset_exists"],
      ["Cosmic only: plan", { problem: "sync_plan_required" }, {}, "sync_plan_required"],
      ["Cosmic only: full", { problem: "sync_storage_full" }, {}, "sync_storage_full"],
      ["Cosmic only: offline", { problem: "unavailable" }, {}, "unavailable"],
      ["folder only: lost", {}, { state: "missing" }, "local_missing"],
      ["folder only: offline", {}, { state: "offline" }, "local_offline"],
      ["folder only: permission", {}, { state: "permission" }, "local_permission"],
      ["folder only: full", {}, { problem: "local_full" }, "local_full"],
      ["folder only: clean-up", {}, { problem: "local_cleanup" }, "local_cleanup"],
      ["lost folder before sign-in", { signedIn: false, problem: "sync_signin_required" }, { state: "missing" }, "local_missing"],
      ["lost folder before taken account", { problem: "sync_dataset_exists" }, { state: "offline" }, "local_offline"],
      ["lost folder before full storage", { problem: "sync_storage_full" }, { state: "missing" }, "local_missing"],
      ["other folder problem before sign-in", { signedIn: false, problem: "sync_signin_required" }, { state: "permission" }, "local_permission"],
      ["other folder problem before taken account", { problem: "sync_dataset_exists" }, { problem: "local_full" }, "local_full"],
      ["other folder problem before plan", { problem: "sync_plan_required" }, { state: "changed" }, "local_changed"],
      ["other folder problem before offline", { problem: "unavailable" }, { state: "incomplete" }, "local_incomplete"],
      ["sign-in before clean-up", { signedIn: false, problem: "sync_signin_required" }, { problem: "local_cleanup" }, "sync_signin_required"],
      ["taken account before clean-up", { problem: "sync_dataset_exists" }, { problem: "local_cleanup" }, "sync_dataset_exists"],
      ["Cosmic problem before clean-up", { problem: "sync_storage_full" }, { problem: "local_cleanup" }, "sync_storage_full"],
      ["lost folder, stale storage and a Cosmic problem", { problem: "sync_storage_full", storageStale: true }, { state: "missing" }, "local_missing"],
    ];
    for (const [name, cloud, local, code] of order) {
      accountState = { ...person, sync: true, ...cloud }; localState = { ...home, ...outside, ...local };
      account = screen(accountSection, t);
      await until(`order: ${name}`, () => account.querySelector(".account-path")?.attrs.title === outside.path && (code ? problem(account, code) : account.querySelector(".account-usage")));
      assert.equal(account.querySelectorAll(".account-notice").length, code ? 1 : 0, `order: ${name}`);
    }

    stage = "long account text and narrow usage labels";
    const email = "a".repeat(64) + "@" + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(57) + ".com";
    assert.equal(email.length, 254);
    for (const [displayName, path] of [[null, "C:\\" + "x".repeat(197)], ["Ana Ruiz ".repeat(80).trim(), "\\\\SERVER\\Share\\" + "x".repeat(185)]]) {
      accountState = { ...person, email, displayName, sync: true }; localState = { ...home, path };
      account = screen(accountSection, t);
      await until("long account", () => account.querySelector(".account-email"));
      assert.equal(account.querySelector(".account-email").attrs.title, email);
      assert.equal(account.querySelector(".account-email").attrs["aria-label"], email);
      assert.equal(account.querySelector(".account-name")?.children[0] ?? null, displayName);
      assert.equal(account.querySelector(".account-path").attrs.title, path);
      assert.equal(account.querySelector(".account-path").attrs["aria-label"], path);
      assert.equal(textOf(account.querySelector(".account-usage-full")), t.storageFree(t === es ? "3,2 GB" : "3.2 GB", "5 GB"));
    }

    stage = "disconnect checkbox defaults";
    for (const viaSignOut of [false, true]) {
      accountState = { ...person, sync: true }; localState = home;
      account = screen(accountSection, t);
      await until("ready for disconnect", () => switchFor(account));
      const previousModal = view.modal;
      let modal; view.modal = node => { modal = node; }; calls.length = 0;
      try {
        if (viaSignOut) click(account, t.signOut); else switchFor(account).dispatch("click");
        const options = modal.querySelectorAll("input");
        assert.deepEqual(options.map(option => option.checked), [false, viaSignOut]);
        formOf(modal).dispatch("submit");
        await until("disconnected", () => !modal);
        assert.deepEqual(calls.pop(), { removeCopies: false, signOut: viaSignOut });
      } finally { view.modal = previousModal; }
    }


    const bridgeBefore = { ...bridge };
    resetSession();
    let first, built;
    const firstScreens = { welcome, create, existing, restore, cosmic };
    view.redraw = () => {
      const builder = flow.setup ? recoveryKey : session.page === "settings" ? accountSection : firstScreens[flow.first];
      if (builder !== built) { built = builder; first = screen(builder, t); }
    };
    const startAt = name => { built = undefined; flow.first = name; view.redraw(); return first; };
    const turn = () => new Promise(resolve => { setTimeout(resolve, 0); });
    const passwordInput = 'input[name="password"]';
    const sample = "Synthetic master password";
    const words = house(t === es ? "es" : "en");
    const signIn = () => first.querySelector(".wcosmic").dispatch("click");
    const showFirst = text => until(text, () => textOf(first).includes(text));
    const send = (name, value) => { field(first, name).value = value; formOf(first).dispatch("submit"); };

    stage = "first-screen routes, focus and erase notice";
    for (const [route, action, expected] of [
      ["create", () => click(first, words.createVault), words.createHeading],
      ["existing", () => click(first, words.haveOne), t.vaultLocation],
      ["cosmic", signIn, t.joinEmpty],
    ]) {
      datasets = 0;
      flow.eraseResult = { folder: "left_untouched", cosmic: "not_requested" };
      const welcomeRoot = startAt("welcome");
      await turn();
      assert.equal(document.activeElement, buttons(welcomeRoot, words.createVault)[0]);
      assert.deepEqual(welcomeRoot.querySelectorAll("button").map(node => node.attrs["aria-label"] ?? textOf(node)), [words.createVault, words.haveOne, words.withCosmic]);
      assert.equal(welcomeRoot.querySelectorAll("input").length, 0);
      assert.ok(textOf(welcomeRoot).includes(t.eraseDone));
      assert.ok(textOf(welcomeRoot).includes(t.eraseFolderKept));
      action();
      assert.equal(flow.first, route);
      assert.equal(flow.eraseResult, undefined);
      await showFirst(expected);
      assert.equal(textOf(first).includes(t.eraseDone), false);
      click(first, t.back);
      await showFirst(words.welcomeLead);
    }
    click(first, words.haveOne);
    click(first, t.backupChoice);
    assert.equal(flow.first, "restore");
    await showFirst(t.restoreTitle);
    await turn();
    assert.equal(document.activeElement, buttons(first, t.choose)[0]);
    click(first, t.back);
    await showFirst(t.vaultLocation);
    click(first, t.back);
    await showFirst(words.welcomeLead);

    stage = "Cloud join waits for acceptance, then returns to cleared credentials";
    datasets = 1; calls.length = 0;
    startAt("cosmic");
    await until("password", () => first.querySelector(passwordInput));
    const secret = field(first, "password"); secret.value = "synthetic";
    formOf(first).dispatch("submit");
    await until("join acceptance offer", () => buttons(first, t.acceptInBrowser).length === 1);
    assert.equal(secret.value, "");
    assert.equal(calls.includes("acceptance"), false);
    click(first, t.acceptInBrowser);
    await showFirst(t.acceptingBody);
    assert.equal(buttons(first, t.openAgain).length, 1);
    click(first, t.cancel);
    await until("join return", () => first.querySelector(passwordInput));
    assert.equal(field(first, "password").value, "");
    assert.equal(calls.filter(item => item === "join").length, 1);
    assert.equal(calls.includes("cancel"), true);

    stage = "join sign-in requires policies before loading credentials";
    bridge.syncWait = async () => ({ ok: false, code: "sync_acceptance_required" });
    startAt("cosmic");
    await until("signin offer", () => buttons(first, t.acceptInBrowser).length === 1);
    assert.equal(textOf(first).includes(t.joinEmpty), false);
    click(first, t.acceptInBrowser);
    await until("signin wait", () => textOf(first).includes(t.acceptingBody) && !buttons(first, t.openAgain)[0].disabled);
    releaseWait({ ok: true, account: person.email, datasets: 1 });
    await until("signin password", () => textOf(first).includes(person.email) && first.querySelector(passwordInput));
    bridge.syncWait = restoreWait;

    stage = "Local join validates, changes and clears its selection";
    startAt("existing");
    bridge.localChooseJoin = async () => ({ ok: false, code: "cancelled" });
    click(first, t.vaultLocation);
    await turn();
    assert.equal(document.activeElement, buttons(first, t.vaultLocation)[0]);
    assert.equal(first.querySelector(passwordInput), null);
    for (const [code, body] of [["local_empty", t.localEmpty], ["local_incomplete", t.localIncomplete], ["local_multiple", t.localMultiple], ["local_unsupported_format", t.localUnsupported]]) {
      bridge.localChooseJoin = async () => ({ ok: false, code });
      click(first, t.vaultLocation);
      await showFirst(body);
      assert.equal(first.querySelector(passwordInput), null);
    }
    const longFolder = "Shared\\" + "Folder".repeat(36);
    bridge.localChooseJoin = async () => ({ ok: true, name: longFolder });
    click(first, t.vaultLocation);
    await until("Local credential", () => first.querySelector(passwordInput));
    assert.equal(first.querySelector(".joinname").attrs.title, longFolder);
    assert.equal(textOf(first.querySelector(".joinname")), longFolder);
    assert.equal(document.activeElement, field(first, "password"));
    bridge.localChooseJoin = async () => ({ ok: false, code: "cancelled" });
    field(first, "password").value = sample;
    click(first, t.change);
    await turn();
    assert.equal(first.querySelector(".joinname").attrs.title, longFolder);
    assert.equal(field(first, "password").value, "");
    bridge.localChooseJoin = async () => ({ ok: true, name: "OneDrive\\Vault" });
    click(first, t.change);
    await until("changed folder", () => first.querySelector(".joinname")?.attrs.title === "OneDrive\\Vault");

    bridge.localJoin = async () => ({ ok: false, code: "locked" });
    send("password", sample);
    await showFirst(t.joinWrong);
    assert.equal(field(first, "password").value, "");
    bridge.localJoin = async () => ({ ok: false, code: "no_folder" });
    send("password", sample);
    await until("the folder is asked for again", () => !first.querySelector(passwordInput));
    click(first, t.vaultLocation);
    await until("Local reselect", () => first.querySelector(passwordInput));
    field(first, "password").value = sample;
    calls.length = 0;
    click(first, t.back);
    assert.equal(first.querySelector(passwordInput), null);
    assert.ok(calls.includes("clear"));
    assert.equal(flow.first, "existing");
    click(first, t.back);
    await showFirst(words.welcomeLead);

    stage = "credential retry for each source and credential";
    for (const [route, method] of [["existing", "localJoin"], ["cosmic", "syncJoin"]]) {
      for (const [name, swap, message] of [["password", null, t.joinWrong], ["recovery", t.recoveryKey, t.joinWrongRecovery]]) {
        const old = bridge[method], attempts = [];
        const response = Promise.withResolvers();
        bridge[method] = async input => {
          attempts.push(input);
          return attempts.length === 1 ? response.promise : { ok: true };
        };
        startAt(route);
        if (route === "existing") click(first, t.vaultLocation);
        await until("credential", () => first.querySelector(passwordInput));
        if (swap) {
          field(first, "password").value = sample;
          click(first, swap);
          assert.equal(field(first, name).value, "");
          click(first, t.masterPassword);
          assert.equal(field(first, "password").value, "");
          click(first, swap);
        }
        send(name, "synthetic wrong");
        const blocked = first.querySelectorAll("button").every(control => control.disabled);
        formOf(first).dispatch("submit");
        assert.ok(blocked);
        assert.deepEqual(attempts, [{ [name]: "synthetic wrong" }]);
        response.resolve({ ok: false, code: "locked" });
        await showFirst(message);
        assert.equal(field(first, name).value, "");
        send(name, sample);
        await until("successful credential", () => flow.first === "welcome");
        assert.deepEqual(attempts, [{ [name]: "synthetic wrong" }, { [name]: sample }]);
        bridge[method] = old;
      }
    }

    stage = "a successful Cloud join resets Welcome even if the app opens before the reply";
    bridge.syncJoin = async () => { disposeScreen(); return { ok: true }; };
    startAt("cosmic");
    await until("Cloud credential", () => first.querySelector(passwordInput));
    send("password", sample);
    await until("Welcome reset", () => flow.first === "welcome");
    bridge.syncJoin = bridgeBefore.syncJoin;

    stage = "Cosmic immediately signs in, cancels, fails, and retries";
    let signIns = 0, waitSignIn;
    bridge.syncSignIn = async () => { signIns++; return { ok: true }; };
    bridge.syncWait = () => { waitSignIn = Promise.withResolvers(); return waitSignIn.promise; };
    startAt("welcome"); signIn();
    await until("waiting in browser", () => waitSignIn && !buttons(first, t.openAgain)[0].disabled);
    assert.ok(textOf(first).includes(t.signingBody));
    click(first, t.openAgain);
    await until("reopened", () => calls.includes("reopen"));
    assert.equal(signIns, 1);
    click(first, t.cancel);
    await showFirst(words.welcomeLead);
    waitSignIn.resolve({ ok: true, account: person.email, datasets: 1 });
    await turn();
    assert.ok(textOf(first).includes(words.welcomeLead));
    signIn();
    await turn();
    waitSignIn.resolve({ ok: false, code: "sync_signin_failed" });
    await showFirst(t.signInFailed);
    click(first, t.tryAgain);
    await turn();
    assert.equal(signIns, 3);
    const longAccount = "a".repeat(64) + "@" + "b".repeat(63) + ".example.invalid";
    waitSignIn.resolve({ ok: true, account: longAccount, datasets: 1 });
    await until("long account", () => first.querySelector(".joinname")?.attrs.title === longAccount);
    assert.equal(textOf(first.querySelector(".joinname")), longAccount);

    stage = "Cosmic Change rechecks the service before restoring the previous account";
    for (const retained of [true, false]) {
      accountState = retained ? { ...person, email: longAccount } : signedOut;
      field(first, "password").value = sample;
      click(first, t.change);
      await turn();
      click(first, t.cancel);
      if (retained) {
        await until("retained account", () => first.querySelector(".joinname")?.attrs.title === longAccount);
        assert.equal(field(first, "password").value, "");
      } else {
        await until("sign-in prompt", () => buttons(first, t.connect).length === 1);
        assert.equal(first.querySelector(".joinname"), null);
        assert.equal(first.querySelector(passwordInput), null);
      }
      waitSignIn.resolve({ ok: true, account: person.email, datasets: 0 });
      await turn();
      assert.equal(textOf(first).includes(t.joinEmpty), false);
    }
    const openingReplacement = Promise.withResolvers();
    bridge.syncWait = restoreWait;
    startAt("cosmic");
    await until("account before replacing it", () => first.querySelector(passwordInput));
    bridge.syncSignIn = () => openingReplacement.promise;
    click(first, t.change);
    click(first, t.cancel);
    await turn();
    assert.equal(first.querySelector(".joinname"), null);
    assert.ok(buttons(first, t.cancel)[0].disabled);
    accountState = signedOut;
    openingReplacement.resolve({ ok: false, code: "cancelled" });
    await until("connect after the replacement cleared the account", () => buttons(first, t.connect).length === 1);
    bridge.syncSignIn = async () => { signIns++; return { ok: true }; };

    stage = "account Back disconnects and goes to Welcome even on failure";
    bridge.syncWait = restoreWait;
    for (const count of [0, 1]) {
      datasets = count;
      for (const failed of [false, true]) {
        const disconnect = Promise.withResolvers(), before = calls.length;
        bridge.accountDisconnect = input => { calls.push(input); return disconnect.promise; };
        startAt("cosmic");
        await until("signed in", () => first.querySelector(".joinname"));
        click(first, t.back);
        click(first, t.back);
        assert.equal(calls.length, before + 1);
        assert.deepEqual(calls.at(-1), { removeCopies: false, signOut: true });
        assert.ok(first.querySelectorAll("button").every(control => control.disabled));
        disconnect.resolve(failed ? { ok: false, code: "unavailable" } : { ok: true, account: signedOut });
        await showFirst(words.welcomeLead);
      }
    }

    stage = "create with an empty Cosmic account enables sync only after opening";
    datasets = 0;
    for (const failed of [false, true]) {
      resetSession();
      let unlocked = false;
      const finish = Promise.withResolvers(), enable = Promise.withResolvers(), sequence = [];
      view.state = () => ({ unlocked });
      view.sync = async () => { sequence.push(unlocked ? "vault open" : "state read"); };
      bridge.create = async () => { sequence.push("create"); return { ok: true, recovery: "ABCD-EFGH" }; };
      bridge.finishSetup = async () => { sequence.push("finish"); return finish.promise; };
      bridge.syncEnable = async () => { sequence.push("enable"); assert.ok(unlocked); return enable.promise; };
      startAt("cosmic");
      await showFirst(t.joinEmpty);
      click(first, t.createNew);
      const started = signIns;
      click(first, t.back);
      await showFirst(t.joinEmpty);
      assert.equal(signIns, started);
      assert.equal(first.querySelector(".joinname").attrs.title, person.email);
      click(first, t.createNew);
      field(first, "repeat").value = sample;
      send("password", sample);
      await until("recovery key screen", () => buttons(first, t.openVault).length === 1);
      assert.ok(buttons(first, t.openVault)[0].disabled);
      click(first, t.openVault);
      assert.deepEqual(sequence, ["create", "state read"]);
      const saved = first.querySelector(".v-byhand");
      // "I wrote it down" is a button that stays pressed; pressing it again takes it back.
      saved.dispatch("click"); saved.dispatch("click");
      click(first, t.openVault);
      assert.deepEqual(sequence, ["create", "state read"]);
      saved.dispatch("click");
      click(first, t.openVault);
      click(first, t.openVault);
      assert.deepEqual(sequence, ["create", "state read", "finish"]);
      unlocked = true;
      finish.resolve({ ok: true });
      await until("enable after opening", () => sequence.includes("enable"));
      assert.equal(flow.setup, undefined);
      assert.deepEqual(sequence, ["create", "state read", "finish", "vault open", "enable"]);
      enable.resolve(failed ? { ok: false, code: "sync_acceptance_required" } : { ok: true, account: person });
      await turn();
      assert.equal(session.page, failed ? "settings" : "list");
      if (failed) {
        assert.ok(unlocked);
        await until("Account shows the failure and action", () => problem(first, "sync_acceptance_required") && buttons(first, t.acceptInBrowser).length === 1);
      }
    }

    stage = "late folder dialog, credentials, sign-in and acceptance answers";
    resetSession();
    view.sync = async () => { throw new Error("a departed screen refreshed"); };
    for (const waitAt of ["dialog", "credentials", "opening", "signing", "accepting"]) {
      const pending = Promise.withResolvers();
      Object.assign(bridge, bridgeBefore);
      calls.length = 0;
      datasets = 1;
      if (waitAt === "dialog" || waitAt === "credentials") {
        bridge.localChooseJoin = async () => waitAt === "dialog" ? pending.promise : { ok: true, name: longFolder };
        bridge.localJoin = () => pending.promise;
        startAt("existing");
        click(first, t.vaultLocation);
        if (waitAt === "credentials") { await until("password", () => first.querySelector(passwordInput)); send("password", sample); }
      } else {
        if (waitAt === "opening") bridge.syncSignIn = () => pending.promise;
        if (waitAt === "signing") bridge.syncWait = () => pending.promise;
        if (waitAt === "accepting") {
          bridge.syncWait = async () => ({ ok: false, code: "sync_acceptance_required" });
          bridge.syncAcceptanceWait = () => pending.promise;
        }
        startAt("cosmic");
        if (waitAt === "accepting") { await showFirst(t.problemAcceptance); click(first, t.acceptInBrowser); await showFirst(t.acceptingBody); }
      }
      await turn();
      const left = first, before = textOf(first);
      startAt("welcome");
      pending.resolve({ ok: true, name: longFolder, account: longAccount, datasets: 1 });
      await turn();
      assert.equal(textOf(left), before);
      assert.ok(textOf(first).includes(words.welcomeLead));
      assert.ok(calls.includes(waitAt === "dialog" || waitAt === "credentials" ? "clear" : "cancel"), waitAt);
    }

    disposeScreen();
    Object.assign(bridge, bridgeBefore);
    view.redraw = () => {};
    view.sync = async () => {};
    resetSession();

  }
  disposeScreen();

  stage = "join-count";
  let reads = 0;
  const quantum = {
    signIn: async () => ({ url: "https://accounts.example.invalid/authorize/", id: "sign-join" }),
    wait: async () => ({ account: "ana.ruiz@example.com" }),
    account: async () => { reads += 1; if (reads === 1) throw { code: "sync_acceptance_required" }; return { account: "ana.ruiz@example.com", datasets: 1 }; },
    acceptance: async () => ({ url: "https://accounts.example.invalid/", id: "flow-join" }),
    poll: async () => ({ account: "ana.ruiz@example.com" }),
    cancelAcceptance: async () => ({ ok: true }),
  };
  const make = (quantum, openUrl = async () => {}) => {
    const client = { sync: { quantum } };
    return createSync({ allowed: () => true, service: () => client, quantum: () => ({ api: "https://api.example.invalid", site: "https://accounts.example.invalid" }), openUrl, chooseFolder: async () => undefined, refresh: async () => {} });
  };
  const main = make(quantum);
  assert.equal((await main.signIn()).ok, true);
  const blocked = await main.wait();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "sync_acceptance_required");
  assert.equal(Object.hasOwn(blocked, "datasets"), false);
  assert.equal((await main.acceptance()).ok, true);
  assert.equal((await main.cancel()).ok, true);
  assert.equal((await main.acceptance()).ok, true);
  const counted = await main.acceptanceWait();
  assert.equal(counted.ok, true);
  assert.equal(counted.datasets, 1);
  assert.equal(counted.account, "ana.ruiz@example.com");
  assert.equal(reads, 2);

  stage = "join-count-lifecycle";
  for (const mode of ["blur", "refocus", "cancel"]) {
    const releases = []; let loads = 0, polls = 0;
    const held2 = {
      ...quantum,
      account: () => new Promise((resolve, reject) => { loads += 1; const n = loads; releases.push(() => n === 1 ? reject({ code: "sync_acceptance_required" }) : resolve({ account: "ana.ruiz@example.com", datasets: 1 })); }),
      poll: async () => { polls += 1; return { account: "ana.ruiz@example.com" }; },
    };
    const m = make(held2);
    assert.equal((await m.signIn()).ok, true);
    const first = m.wait(); await new Promise(r => setTimeout(r, 5)); releases[0](); assert.equal((await first).code, "sync_acceptance_required");
    assert.equal((await m.acceptance()).ok, true);
    let settled; const pending = m.acceptanceWait().then(value => { settled = value; return value; });
    await new Promise(r => setTimeout(r, 5)); assert.equal(releases.length, 2);
    if (mode === "cancel") await m.cancel();
    else { m.foreground(false); if (mode === "refocus") m.foreground(true); }
    releases[1](); await new Promise(r => setTimeout(r, 10));
    if (mode === "cancel") { assert.equal(settled?.ok, false); assert.equal(settled.code, "cancelled"); continue; }
    assert.equal(settled, undefined);
    m.foreground(true); await new Promise(r => setTimeout(r, 5)); releases[2]?.();
    const done = await pending; assert.equal(done.ok, true); assert.equal(done.datasets, 1); assert.equal(polls, 2);
  }

  stage = "sign-in account cancelled during reload";
  {
    const accountRead = Promise.withResolvers(), entered = Promise.withResolvers();
    const delayed = { ...quantum, account: () => { entered.resolve(); return accountRead.promise; }, signOut: async () => ({ ok: true }) };
    const m = make(delayed);
    assert.equal((await m.signIn()).ok, true);
    const waiting = m.wait();
    await entered.promise;
    assert.equal((await m.cancel()).ok, true);
    accountRead.resolve({ account: "ana.ruiz@example.com", datasets: 1 });
    assert.equal((await waiting).code, "cancelled");
  }

  stage = "sign-in cancelled while the browser completes it";
  {
    const later = () => new Promise(done => setTimeout(done, 15));
    // The browser finishes after Cancel: the session is revoked, once, and the wait answers cancelled.
    {
      const browser = Promise.withResolvers(), revoked = []; let account = 0;
      const q = { ...quantum, wait: () => browser.promise, account: async () => { account++; return { account: "ana.ruiz@example.com", datasets: 1 }; }, signOut: async () => { revoked.push("out"); return { ok: true }; } };
      const m = make(q); assert.equal((await m.signIn()).ok, true);
      const waiting = m.wait(); await later(); assert.equal((await m.cancel()).ok, true); assert.deepEqual(revoked, []);
      browser.resolve({ account: "ana.ruiz@example.com" }); assert.equal((await waiting).code, "cancelled"); await later();
      assert.deepEqual(revoked, ["out"]); assert.equal(account, 0);
    }
    // The browser had finished and Vault was reading the account when Cancel came.
    {
      const read = Promise.withResolvers(), entered = Promise.withResolvers(), revoked = [];
      const q = { ...quantum, wait: async () => ({ account: "ana.ruiz@example.com" }), account: () => { entered.resolve(); return read.promise; }, signOut: async () => { revoked.push("out"); return { ok: true }; } };
      const m = make(q); assert.equal((await m.signIn()).ok, true);
      const waiting = m.wait(); await entered.promise; assert.equal((await m.cancel()).ok, true);
      read.resolve({ account: "ana.ruiz@example.com", datasets: 1 }); assert.equal((await waiting).code, "cancelled"); await later();
      assert.deepEqual(revoked, ["out"]);
    }
    // A sign-in that completed before Cancel, and a Cancel with no sign-in, revoke nothing; a replaced sign-in does not revoke the new one.
    {
      const revoked = [], q = { ...quantum, wait: async () => ({ account: "ana.ruiz@example.com" }), account: async () => ({ account: "ana.ruiz@example.com", datasets: 1 }), signOut: async () => { revoked.push("out"); return { ok: true }; } };
      const m = make(q); assert.equal((await m.signIn()).ok, true); assert.equal((await m.wait()).ok, true); assert.equal((await m.cancel()).ok, true); await later();
      const n = make(q); assert.equal((await n.cancel()).ok, true); await later();
      const browser = Promise.withResolvers(), r = make({ ...q, wait: () => browser.promise });
      assert.equal((await r.signIn()).ok, true); const old = r.wait(); await later(); assert.equal((await r.signIn()).ok, true); browser.resolve({ account: "ana.ruiz@example.com" }); assert.equal((await old).code, "cancelled"); await later();
      assert.deepEqual(revoked, []);
    }
  }

  stage = "sign-in cancelled during start";
  {
    const start = Promise.withResolvers(), entered = Promise.withResolvers(), browser = Promise.withResolvers(), revoked = Promise.withResolvers();
    let openings = 0;
    const delayed = { ...quantum, signIn: () => { entered.resolve(); return start.promise; }, wait: () => browser.promise, signOut: async () => { revoked.resolve(); } };
    const m = make(delayed, async () => { openings++; });
    const opening = m.signIn();
    await entered.promise;
    assert.equal((await m.cancel()).ok, true);
    assert.equal((await m.cancel()).ok, true);
    start.resolve({ url: "https://accounts.example.invalid/authorize/", id: "sign-cancelled" });
    assert.equal((await opening).code, "cancelled");
    assert.equal(openings, 0);
    browser.resolve({ account: "ana.ruiz@example.com" });
    await revoked.promise;
  }

  stage = "acceptance cancelled during start";
  {
    const start = Promise.withResolvers(), entered = Promise.withResolvers(), cancelled = [];
    let openings = 0;
    const delayed = { ...quantum, acceptance: () => { entered.resolve(); return start.promise; }, cancelAcceptance: async id => { cancelled.push(id); } };
    const m = make(delayed, async () => { openings++; });
    const opening = m.acceptance();
    await entered.promise;
    assert.equal((await m.cancel()).ok, true);
    start.resolve({ url: "https://accounts.example.invalid/", id: "flow-cancelled" });
    assert.equal((await opening).code, "cancelled");
    assert.equal(openings, 0);
    assert.equal(cancelled.includes("flow-cancelled"), true);
  }
} catch (error) {
  console.error(`Vault app acceptance failed at ${stage}: assertion.`);
  if (process.env.VAULT_TEST_WHY) console.error(error?.message?.slice(0, 600));
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*acceptance\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  throw new Error("app acceptance check failed");
}
