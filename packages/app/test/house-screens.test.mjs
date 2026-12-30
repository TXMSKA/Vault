import "../../../test/guard.mjs";
import "./dom.mjs";
import assert from "node:assert/strict";

// The new screens without a window: the dock, the keyboard, a copy and its count, a password made for a new entry, the ways past the recovery key, an import.
export const counts = { checks: 0 };
const check = (ok, message) => { counts.checks++; assert.ok(Boolean(ok), message); };
const wait = ms => new Promise(done => setTimeout(done, ms));
const prior = { matchMedia: globalThis.matchMedia, ResizeObserver: globalThis.ResizeObserver, now: Date.now };
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.assign(window, { innerWidth: 960, innerHeight: 720, addEventListener() {}, removeEventListener() {}, setInterval: () => 1, clearInterval() {} });
Object.defineProperty(document.body.constructor.prototype, "isConnected", { configurable: true, get: () => true });
const proto = document.body.constructor.prototype;
for (const [name, pick] of [["firstElementChild", list => list[0]], ["lastElementChild", list => list.at(-1)]]) Object.defineProperty(proto, name, { configurable: true, get() { return pick(this.children.filter(child => typeof child !== "string")); } });
Object.defineProperty(proto, "childElementCount", { configurable: true, get() { return this.children.filter(child => typeof child !== "string").length; } });
const text = node => [node.textContent, ...node.children.map(child => typeof child === "string" ? child : text(child))].filter(Boolean).join(" ");

const { bridge, view, flow } = await import("../src/renderer/ui.ts");
const { es } = await import("../src/renderer/i18n.ts");
const { house } = await import("../src/renderer/house-words.ts");
const words = house("es");
const state = { language: "es", update: null, computer: "PC", listWidth: 300, unlocked: true };
const context = { state, t: es };
const calls = [];
Object.assign(view, { redraw: () => calls.push("redraw"), guard: next => { calls.push("guard"); next(); }, leave() {}, watch() {}, sheet() {}, back() {}, modal() {}, sync: async () => {}, state: () => state, commands: {} });
try {
  // The dock: three sections with the one that shows marked, Lock beside them, and a dot when an update waits.
  const { dock } = await import("../src/renderer/dock.ts");
  const { session } = await import("../src/renderer/session.ts");
  bridge.lock = async () => { calls.push("lock"); };
  const foot = dock(context, "entries"), items = foot.querySelectorAll(".v-dk");
  check(items.length === 3 && items[0].attrs["aria-current"] === "page" && !items[1].attrs["aria-current"], "three sections, Entries marked");
  check(!foot.querySelectorAll(".v-dot").length, "no dot without an update");
  await foot.querySelector(".v-dlock").fire("click");
  check(calls.includes("lock"), "Lock locks");
  calls.length = 0; session.page = "list"; await items[0].fire("click");
  check(!calls.length, "the section that shows does nothing");
  await items[1].fire("click");
  check(calls.join() === "guard,redraw" && session.page === "generator", "another section asks the form first, then draws");
  check(dock({ state: { ...state, update: "2.0.0" }, t: es }, "entries").querySelectorAll(".v-dot").length === 1, "a waiting update leaves a dot");

  // The keyboard.
  const { shortcut } = await import("../src/renderer/shortcuts.ts");
  let did = [], covered = false, open = true, page = "list", back;
  const keys = { covered: () => covered, back: () => back, open: () => open, page: () => page, lock: () => did.push("lock"), settings: () => did.push("settings"), list: what => did.push(what) };
  const press = (key, ctrlKey = true, more = {}) => { let stopped = false; shortcut({ key, ctrlKey, preventDefault: () => { stopped = true; }, ...more }, keys); return stopped; };
  for (const [key, name] of [["f", "search"], ["N", "add"], ["l", "lock"], [",", "settings"]]) { did = []; check(press(key) && did.join() === name, `Ctrl ${key}`); }
  did = []; check(!press("f", false) && !press("f", true, { shiftKey: true }) && !press("f", true, { altKey: true }) && !did.length, "only with Ctrl alone");
  covered = true; check(!press("l") && !press("Escape", false) && !did.length, "nothing answers under a dialog, a request or a menu"); covered = false;
  open = false; check(!press("l") && !did.length, "nothing on a locked or first-run screen"); open = true;
  page = "export"; check(press("n") && !did.length, "no add over an export"); page = "settings"; check(press(",") && !did.length, "settings already shows"); page = "list";
  back = () => did.push("back"); check(press("Escape", false) && did.join() === "back", "Escape goes back");

  // A copy says how long it stays, counts the real seconds and hands the count to the next copy.
  const { copyButton, clearCopied, COPIED_MS } = await import("../src/renderer/copied.ts");
  let now = 1_000_000; Date.now = () => now;
  const said = { copiedIn: seconds => `copied ${seconds}`, copiedLive: "copied" };
  let works = false;
  const one = copyButton({ key: "a", label: "Copy one", text: true, words: said, run: async () => works }), two = copyButton({ key: "b", label: "Copy two", text: true, words: said, run: async () => true });
  const label = button => button.querySelector(".v-label-text").textContent || button.attrs["aria-label"];
  await one.fire("click"); await wait(10);
  check(!one.classList.contains("copied"), "a copy that failed counts nothing");
  const starts = [];
  one.querySelector(".v-line-time").animate = () => { starts.push(now); return { cancel() {} }; };
  works = true; await one.fire("click"); await wait(10);
  check(one.classList.contains("copied") && label(one) === `copied ${COPIED_MS / 1000}`, "the count starts at the clipboard's time");
  now += 6000; await wait(300);
  check(label(one) === "copied 24", "it counts the real seconds");
  await one.fire("click"); await wait(10);
  check(starts.length === 2 && label(one) === "copied 30", "copying again restarts both the line and the seconds");
  await two.fire("click"); await wait(10);
  check(two.classList.contains("copied") && !one.classList.contains("copied") && label(one) === "Copy one", "another copy takes the count");
  now += COPIED_MS; await wait(300);
  check(!two.classList.contains("copied") && label(two) === "Copy two", "it ends with the clipboard's time");
  const { generatorPage } = await import("../src/renderer/generator-page.ts");
  bridge.entryCopySelection = async () => ({ ok: true });
  const first = generatorPage(context, () => {});
  await first.root.querySelector(".v-copy").fire("click"); await wait(10);
  check(first.root.querySelector(".v-copy").classList.contains("copied"), "the password was copied"); first.dispose();
  const another = generatorPage(context, () => {}); await wait(10);
  check(!another.root.querySelector(".v-copy").classList.contains("copied"), "a new password has not been copied"); another.dispose();
  clearCopied(); Date.now = prior.now;

  // A closed QR must release its listener, even while the same entry stays open.
  const { openCodeQr } = await import("../src/renderer/qr-dialog.ts");
  let watching = 0;
  view.watch = () => { watching++; return () => { watching--; }; };
  bridge.entryCodeUri = async () => ({ ok: false, code: "too_long" });
  const closeQr = await openCodeQr(context, { id: "test", title: "Test" }, one, () => {}, () => false);
  check(watching === 1, "the QR follows locks"); closeQr(); closeQr();
  check(watching === 0, "closing the QR stops following locks");
  view.watch = () => {};

  // A new entry starts with a password of its own and is not yet a change to lose.
  const { formPane } = await import("../src/renderer/form.ts");
  bridge.entryDiscard = async () => ({ ok: true });
  const hooks = new Proxy({}, { get: () => () => {} });
  const form = formPane({ t: es, state }, { kind: "key", hooks });
  const password = form.root.all().find(node => node.tag === "input" && node.value.length === 20);
  check(password, "a new entry comes with a password of 20 characters");
  check(!form.dirty(), "which alone is nothing to lose");
  form.dispose();

  // Past the recovery key: only a sheet saved or printed, or saying it was written down.
  const { recoveryKey } = await import("../src/renderer/setup.ts");
  const answers = { save: { ok: false, code: "cancelled" }, print: { ok: false, code: "failed" } };
  bridge.saveRecoverySheet = async () => answers.save; bridge.printRecoverySheet = async () => answers.print;
  const draw = () => { flow.setup = { recovery: "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ", restored: false }; const root = recoveryKey(context); return { root, open: root.all().find(node => node.tag === "button" && text(node).includes(es.openVault)), ways: root.querySelector(".v-sheetways").children, byHand: root.querySelector(".v-byhand") }; };
  let screen = draw();
  check(screen.open.disabled && screen.root.querySelectorAll(".line").length >= 2, "Open Vault waits, the key shows");
  await screen.ways[1].fire("click"); await wait(10); check(screen.open.disabled, "a cancelled save opens nothing");
  answers.save = { ok: false, code: "exists" }; await screen.ways[1].fire("click"); await wait(10); check(screen.open.disabled, "a failed save opens nothing");
  await screen.ways[0].fire("click"); await wait(10); check(screen.open.disabled, "a failed print opens nothing");
  answers.print = { ok: true }; await screen.ways[0].fire("click"); await wait(10); check(!screen.open.disabled, "a print opens");
  screen = draw(); await screen.byHand.fire("click"); check(!screen.open.disabled, "writing it down opens");
  await screen.byHand.fire("click"); check(screen.open.disabled, "and taking that back closes again");
  screen = draw(); answers.save = { ok: true, name: "sheet.txt" }; await screen.ways[1].fire("click"); await wait(10);
  check(!screen.open.disabled && screen.byHand.hidden && text(screen.root).includes("sheet.txt"), "a saved sheet opens and is named");
  flow.setup = undefined;

  // Import goes straight from the chosen file to what it holds; kinds are told apart only when there are several.
  const { importScreen } = await import("../src/renderer/import.ts");
  let kinds = { login: 42 };
  bridge.importChoose = async () => ({ ok: true, name: "passwords.csv" }); bridge.importCancel = async () => ({ ok: true });
  bridge.importPreview = async () => ({ ok: true, preview: { session: "s", source: "chrome", detected: true, file: "passwords.csv", columns: null, mapping: null, kinds, fresh: 42, same: 6, files: 0, conflicts: [], unmapped: [], unmappedTotal: 0 } });
  for (const many of [false, true]) {
    kinds = many ? { login: 40, card: 2 } : { login: 42 };
    const root = importScreen({ t: es, state });
    await root.querySelector(".dropzone").fire("click"); await wait(20);
    const cells = root.querySelectorAll(".v-cell").map(text);
    check(root.querySelector(".v-source") && !root.querySelector(".dropzone"), "straight to what the file holds");
    check(cells.length === (many ? 4 : 2) && cells[0].includes("42") && cells[0].includes(many ? words.newEntries(42) : words.newKeys(42)), "value over its label");
    await root.querySelector(".v-importfoot").children.at(-2).fire("click");
  }

  // The tile of a kind, and the letter a login keeps.
  const { tile } = await import("../src/renderer/tile.ts");
  const worn = (kind, more = {}) => { const node = tile({ title: "Name", icon: null, kind, ...more }, 32); return [[...node.classList].join(" "), !node.querySelector("span")]; };
  for (const [kind, tint] of [["card", "green"], ["env", "orange"], ["ssh", "violet"], ["note", "teal"], ["signing", "rose"]]) check(worn(kind)[0].includes(tint) && worn(kind)[1], `${kind} is ${tint} with its glyph`);
  check(worn("key", { copy: "password" })[0].includes("blue") && !worn("key", { copy: "password" })[1], "a login keeps its letter on blue");
  check(worn("key", { main: "key" })[0].includes("amber") && worn("key", { main: "key" })[1], "an API key is gold with a key");
} finally {
  Date.now = prior.now; globalThis.matchMedia = prior.matchMedia; globalThis.ResizeObserver = prior.ResizeObserver;
}
