"use strict";
// Drives the real Vault app, window and all, against a real service from this checkout: first run, the tips, the warning before the window closes over an
// unsaved recovery key, lock, unlock, an unlock prompt, Windows Hello, an agent's run request, a permission request and the recovery key, then an entry of
// every kind (added, searched, filtered, opened, revealed, copied, edited, deleted and put back), the menu and the settings, asserting the screens and the
// service state and saving a screenshot of each screen in the dark theme under build/screens.
//
// Run it with the Electron binary, after `npm run build` (set VAULT_SMOKE=join for the second scenario: joining from the welcome screen, moving sync to an account, its banners):
//   $env:ELECTRON_OVERRIDE_DIST_PATH = "<folder of Electron 44.9.3>"; & "$env:ELECTRON_OVERRIDE_DIST_PATH\electron.exe" packages\app\test\smoke.cjs
//
// Everything is synthetic and lives in one temporary folder: the vault home (the browser's data is inside it) and the files the app saves. The home is created
// here, whatever VAULT_HOME says, and the test guard refuses any access to the default Cosmic folders. Windows Hello is a stand-in for the native helper
// (nobody is there to touch a sensor), the system dialogs, the clipboard and the browser are replaced by stand-ins that answer in memory, and the 30 seconds
// a copied value stays on the clipboard are shortened through the main process's test-only option, so that no test touches the person's own clipboard.
const { app, BrowserWindow } = require("electron");
// MOTHERSHIP runs unattended with its display off at times; a window Windows reports as hidden or occluded then stops painting, and every frame wait hangs.
// These switches keep this test window painting; the app itself sets neither.
app.commandLine.appendSwitch("disable-renderer-backgrounding"); app.commandLine.appendSwitch("disable-backgrounding-occluded-windows"); app.commandLine.appendSwitch("disable-background-timer-throttling");
// The window opens on a second display when there is one (below), and that display may be scaled: at 175 % no window is exactly 920 by 640. One pixel per
// point everywhere keeps the sizes and the screens the same on every display and in CI.
// VAULT_SCALE (such as 1.25 or 1.5) runs the same screens as Windows display scaling does, to look at them at 125 and 150 %.
app.commandLine.appendSwitch("force-device-scale-factor", process.env.VAULT_SCALE || "1");
const scaled = (process.env.VAULT_SCALE || "1") !== "1"; let lastSize = null;
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { tmpdir } = require("node:os");
const { PassThrough, Writable } = require("node:stream");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..", "..", "..");
delete process.env.ELECTRON_RUN_AS_NODE;
require(path.join(root, "test", "guard.mjs"));
for (const old of (() => { try { return fs.readdirSync(path.resolve(tmpdir())); } catch { return []; } })()) if (old.startsWith("app-smoke-")) { const full = path.join(path.resolve(tmpdir()), old); try { if (Date.now() - fs.statSync(full).mtimeMs > 3600000) fs.rmSync(full, { recursive: true, force: true }); } catch {} }
const scratch = fs.mkdtempSync(path.join(path.resolve(tmpdir()), "app-smoke-")), screens = path.join(root, "build", "screens");
const responsiveChild = process.send && ["responsive", "responsive-relaunch", "polish-run", "reqwin-run"].includes(process.env.VAULT_SMOKE);
const profile = process.env.VAULT_SMOKE_PROFILE;
if (responsiveChild) assert.match(profile, /^app-smoke-[a-z0-9]{6}$/i);
const home = responsiveChild ? path.join(tmpdir(), profile, process.env.VAULT_SMOKE === "polish-run" ? `polish-home-${process.env.VAULT_SMOKE_LANG}` : process.env.VAULT_SMOKE === "reqwin-run" ? `reqwin-home-${process.env.VAULT_SMOKE_LANG}` : "responsive-home") : path.join(scratch, "home");
process.env.VAULT_HOME = home;
fs.mkdirSync(screens, { recursive: true });
const wait = ms => new Promise(done => setTimeout(done, ms));
let checks = 0, shots = 0, step = "start"; const phases = [], started = Date.now();
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "doesNotMatch", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
// For values that are never secret (sizes, names), so that a failure says what it found.
const plain = (label, actual, expected) => { checks++; if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label} is ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`); };
const say = text => { step = text; console.log(`  ${text}`); };
// How long this process's event loop was held up at the worst, for a failure to be told apart from a busy machine.
let lag = { worst: 0, at: "" }, tick = Date.now();
setInterval(() => { const now = Date.now(), late = now - tick - 250; tick = now; if (late > lag.worst) lag = { worst: late, at: step }; }, 250).unref();

// ---- the native helper, as a stand-in: ACLs always fine, Windows Hello available and verified after a delay -----------------------------------------------
const hello = { delay: 0, verified: 0 };
const answers = {
  "protect-folder": async () => '{"ok":true}\n', "check-file": async () => '{"ok":true}\n', "hello-available": async () => '{"available":true}\n',
  "hello-verify": async () => { await wait(hello.delay); hello.verified++; return '{"result":"Verified"}\n'; },
  "dpapi-protect": async request => `${JSON.stringify({ data: request.data })}\n`, "dpapi-unprotect": async request => `${JSON.stringify({ data: request.data })}\n`,
};
const isHelper = file => path.basename(String(file)).toLowerCase() === "vault-helper.exe";
const spawn = childProcess.spawn, spawnSync = childProcess.spawnSync;
childProcess.spawn = (file, args = [], options = {}) => {
  if (!isHelper(file)) return spawn(file, args, options);
  const child = new EventEmitter(), stdout = new PassThrough(); let input = "";
  child.stdin = new Writable({ write(chunk, _encoding, done) { input += chunk; done(); }, final(done) { done(); void respond(); } });
  child.stdout = stdout; child.kill = () => true;
  async function respond() {
    try { const output = await answers[args[0]](JSON.parse(input)); stdout.end(output); setImmediate(() => child.emit("close", 0)); }
    catch { child.emit("error", new Error("The stand-in helper has no answer for this call.")); }
  }
  return child;
};
childProcess.spawnSync = (file, args = [], options = {}) => {
  if (!isHelper(file) || !["protect-folder", "check-file"].includes(args[0])) return spawnSync(file, args, options);
  const stdout = Buffer.from('{"ok":true}\n');
  return { pid: 0, status: 0, signal: null, output: [null, stdout, null], stdout, stderr: Buffer.alloc(0) };
};
require("node:module").syncBuiltinESMExports();
// The window is shown but fully transparent, out of the way of the mouse and the taskbar, and it never takes the keyboard while it is looked at. When the
// machine has a second display it opens there, so that nothing appears on the main one where the person works.
const aside = window => {
  const { screen } = require("electron"), primary = screen.getPrimaryDisplay(), other = screen.getAllDisplays().find(display => display.id !== primary.id);
  if (!other) return;
  const [width, height] = window.getSize(), [inner, tall] = window.getContentSize(), area = other.workArea;
  window.setPosition(area.x + Math.max(0, Math.floor((area.width - width) / 2)), area.y + Math.max(0, Math.floor((area.height - height) / 2)));
  // Moving to a display with another scale factor rescales the window; it is given back the size it had.
  window.setContentSize(inner, tall);
};
BrowserWindow.prototype.show = function show() { aside(this); this.setOpacity(0); this.setIgnoreMouseEvents(true); this.setSkipTaskbar(true); this.showInactive(); };
BrowserWindow.prototype.focus = function focus() {};
// The title bar's controls are checked by what they ask of the window, not by moving the user's screen.
const controls = [];
for (const name of ["minimize", "maximize", "unmaximize"]) BrowserWindow.prototype[name] = function control() { controls.push(name); };
// Closing asks the window's own guard first, as Electron does, and then only notes that it would have closed.
BrowserWindow.prototype.close = function close() {
  const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  this.emit("close", event); controls.push(event.defaultPrevented ? "close-asked" : "close");
};

const saved = { importFile: "", kit: path.join(scratch, "kit.txt"), backup: path.join(scratch, "backup.vault"), attachment: path.join(scratch, "synthetic.keystore"), download: path.join(scratch, "download.keystore"), folder: path.join(scratch, "sync-folder"), printed: 0 };
const { prepare } = require(path.join(root, "packages", "app", "dist", "main", "app.js"));
// The clipboard and the browser are in memory here: what was copied, how often it was cleared, and which addresses were asked for.
const board = { text: "", writes: 0, clears: 0, at: 0 }, opened = [], CLIPBOARD_MS = 1200;
// Started the way the service starts it when a prompt waits and nobody is there.
// The service lets one app make 240 calls a minute; the opening minute of this run sits at that limit (the app polls on its own too), so the reveal section waits for the next minute.
const launchedAt = Date.now();
// The updater is in memory too: nothing is checked or downloaded; the run says when an update has been downloaded and what a check answers (null, as electron-updater does when it is inactive, unless the run says otherwise), and records what was asked and installed.
const updateEvents = {}, updateAsks = [], updateInstalls = [], updateCheck = { calls: 0, answer: () => null };
const fakeUpdater = { autoDownload: false, autoInstallOnAppQuit: true, allowPrerelease: false, allowDowngrade: true, setFeedURL() {}, on(event, listener) { updateEvents[event] = listener; }, async checkForUpdates() { updateCheck.calls++; return updateCheck.answer(); }, quitAndInstall(...args) { updateInstalls.push(args); } };
const launch = prepare({ env: process.env, argv: ["--prompts"], clipboardMs: CLIPBOARD_MS, updater: async () => fakeUpdater, platform: {
  saveFile: async () => saved.kit, openFile: async () => saved.backup, chooseFolder: async () => saved.folder,
  chooseAttachment: async () => saved.attachment, saveAttachment: async () => saved.download, chooseImport: async () => saved.importFile,
  print: async () => { saved.printed++; return { ok: true }; },
  clipboard: { readText: async () => board.text, writeText: async text => { board.text = text; board.writes++; board.at = performance.now(); }, clear: () => { board.text = ""; board.clears++; } },
  openUrl: async url => { opened.push(url); },
  askUpdate: async (_window, text) => { updateAsks.push(text); return "later"; },
} });
if (!launch) { console.error("Another Vault app already runs on this home."); app.exit(1); }

const password = randomBytes(24).toString("base64"), changed = randomBytes(24).toString("base64"), wrong = randomBytes(24).toString("base64"), canary = randomBytes(24).toString("base64");
const backupPassword = randomBytes(24).toString("base64");
let running, service, manager, settings = { idleMinutes: 15, lockWithLastApp: false, language: "en", theme: "dark" };

// ---- driving the page --------------------------------------------------------------------------------------------------------------------------------------
const page = () => running.window.webContents;
// A page that stops answering is a failure with a name, not a wait for ever.
const evaluate = code => Promise.race([page().executeJavaScript(code, true), new Promise((_, fail) => setTimeout(() => fail(new Error(`The page did not answer: ${String(code).slice(0, 80)}`)), 60000).unref())]);
// On a machine that is busy with other work, the service in this process can miss a second, and the window then says Vault is out of reach until its next try;
// waiting presses Try again for the person, as a person would.
const poll = async (what, work, ms = 60000, gap = 40) => {
  const end = Date.now() + ms;
  for (;;) {
    let value; try { value = await work(); } catch { value = undefined; } if (value) return value; if (Date.now() > end) throw new Error(`Timed out waiting for ${what} (${step})`);
    if (running && running.link.snapshot().phase === "unavailable") running.link.retry();
    await wait(gap);
  }
};
// Waiting on the service itself is gentle: it answers each app 240 calls a minute and all of them 600, and a wait that asked every 40 ms would use them up.
const settle = (what, work, ms) => poll(what, work, ms, 400);
const text = () => evaluate("document.body.innerText");
const showing = (...parts) => poll(`the screen with "${parts[0]}"`, async () => { const now = await text(); return parts.every(part => now.includes(part)); });
const gone = part => poll(`"${part}" to go`, async () => !(await text()).includes(part));
const click = (label, scope = "document") => poll(`the button "${label}"`, () => evaluate(`(() => {
  const buttons = [...${scope}.querySelectorAll("button")].filter(item => item.textContent.trim() === ${JSON.stringify(label)} || item.getAttribute("aria-label") === ${JSON.stringify(label)});
  const button = buttons.find(item => !item.disabled); if (!button) return false; button.click(); return true; })()`));
// A field row is itself the copy target (no copy button): it is found by its role and name and clicked on its label, away from its buttons.
const copyRow = label => poll(`the row "${label}"`, () => evaluate(`(() => {
  const row = [...document.querySelectorAll('.frow[role="button"]')].find(item => item.getAttribute("aria-label") === ${JSON.stringify(label)});
  if (!row) return false; row.querySelector(".label").click(); return true; })()`));
const type = (name, value, scope = "document") => poll(`the field ${name}`, () => evaluate(`(() => {
  const input = ${scope}.querySelector('input[name="${name}"]'); if (!input) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`));
const dialog = 'document.querySelector(".dialog")';
const frame = () => evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
const capture = async name => {
  await frame(); await wait(120);
  const image = await page().capturePage(); fs.writeFileSync(path.join(screens, `${name}.png`), image.toPNG()); shots++;
  const [width, height] = running.window.getContentSize();
  if (!scaled) plain(`${name}: screenshot dimensions`, image.getSize(), { width, height });
};
const theme = value => evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(value)}`);
const sizeWindow = async (width, height) => {
  const win = running.window, { screen } = require("electron"), primary = screen.getPrimaryDisplay();
  const other = screen.getAllDisplays().find(display => display.id !== primary.id);
  if (other) {
    const area = other.bounds;
    win.setPosition(area.x + Math.max(0, Math.floor((area.width - width) / 2)), area.y + Math.max(0, Math.floor((area.height - height) / 2)));
  }
  win.setContentSize(width, height);
  // At a VAULT_SCALE other than 1 Windows rounds the window to whole device pixels, so a size can land up to four points off.
  await poll(`the viewport at ${width}x${height}`, async () => { const [w, h] = await evaluate("[innerWidth, innerHeight]"); return scaled ? Math.abs(w - width) <= 4 && Math.abs(h - height) <= 4 : w === width && h === height; });
  if (other) plain("the secondary display", screen.getDisplayMatching(win.getBounds()).id, other.id);
  await frame();
};
// Scroll each control into reach, including the last row of a long list. Restore the scrollers before taking the picture.
const faultsAt = () => evaluate(`(() => {
    const failures = [], saved = [];
    const parts = ${LAYER}, elements = parts.flatMap(part => [part, ...part.querySelectorAll("*")]);
    for (const node of elements) {
      if (!node.getClientRects().length || node.closest("[inert]") || !(node instanceof HTMLElement)) continue;
      if (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) saved.push([node, node.scrollLeft, node.scrollTop]);
      const horizontal = getComputedStyle(node).overflowX;
      if ((node === document.body || ["auto", "scroll"].includes(horizontal)) && !node.matches("input, textarea") && node.scrollWidth > node.clientWidth + 1)
        failures.push((node.className || node.id || node.tagName) + " scrolls sideways " + (node.scrollWidth - node.clientWidth) + (${process.env.VAULT_DEBUG_WIDE ? "true" : "false"} ? " <- " + [...node.querySelectorAll("*")].filter(c => c.getBoundingClientRect().right > node.getBoundingClientRect().right + 1).slice(0, 4).map(c => c.tagName + "." + c.className + ":" + Math.round(c.getBoundingClientRect().right)).join(",") : ""));
    }
    if (document.documentElement.scrollWidth > innerWidth) failures.push("document wider than window");
    const controls = elements.filter(node => node.matches('button,input,select,textarea,[role="button"],[role="separator"],a[href]') && node.getClientRects().length && !node.closest("[inert]") && getComputedStyle(node).visibility !== "hidden");
    for (const control of controls) {
      const node = control.matches(".sr") ? control.closest("label") ?? control : control;
      node.scrollIntoView({block:"nearest", inline:"nearest", behavior:"instant"});
      const box = node.getBoundingClientRect();
      let left = 0, right = innerWidth, top = 0, bottom = innerHeight;
      for (let outer = node.parentElement; outer; outer = outer.parentElement) {
        const rect = outer.getBoundingClientRect(), style = getComputedStyle(outer);
        if (style.overflowX !== "visible") { left = Math.max(left, rect.left + outer.clientLeft); right = Math.min(right, rect.left + outer.clientLeft + outer.clientWidth); }
        if (style.overflowY !== "visible") { top = Math.max(top, rect.top + outer.clientTop); bottom = Math.min(bottom, rect.top + outer.clientTop + outer.clientHeight); }
      }
      if (box.left < left - 1 || box.right > right + 1 || box.top < top - 1 || box.bottom > bottom + 1)
        failures.push((node.getAttribute("aria-label") || node.textContent.trim() || node.name || node.className).slice(0, 36) + " clipped " + [box.x,box.y,box.width,box.height,left,top,right,bottom].map(Math.round));
    }
    for (const [node, x, y] of saved) { node.scrollTop = y; node.scrollLeft = x; }
    return failures;
  })()`);
const fits = async name => plain(`${name}: overflowing containers and clipped controls`, await faultsAt(), []);
const minimumScreens = new Map([["welcome", "welcome"], ["settings", "settings"], ["edit", "edit"], ["close-warning", "dialog"], ["sync-choose", "sync"], ["import-start", "import"]]);
async function minimumScreen(name) {
  const [width, height] = running.window.getContentSize();
  await sizeWindow(360, 336);
  try {
    await fits(name);
    const shot = minimumScreens.get(name);
    if (shot) await capture(`resp-360x336-en-dark-${shot}`);
  } finally { await sizeWindow(width, height); }
}
const setting = async patch => {
  settings = { ...settings, ...patch }; await manager.settings.set(settings); await running.link.refresh(true);
  if (patch.theme) await poll(`theme ${patch.theme}`, async () => (await evaluate("document.documentElement.dataset.theme")) === patch.theme);
  if (patch.language) await poll(`language ${patch.language}`, async () => (await evaluate("document.documentElement.lang")) === patch.language);
};
/**
 * The screen as it is, in Vault's one theme, the dark one. `quiet` is kept for the callers; the theme is set in the page alone, so no call reaches the service.
 */
const shoot = async (name, quiet = true) => {
  if (/^(welcome|create|restore|locked|recovery-key|close-warning|hello-password|edit|settings|import-|sync-|join-)/.test(name)) await minimumScreen(name);
  await theme("dark"); await capture(`${name}-dark`);
};
const keyOnScreen = () => evaluate('[...document.querySelectorAll(".keybox .line")].map(line => line.textContent).join("-")');
const unlocked = async () => (await manager.status()).unlocked;
const listShown = () => poll("the list", () => evaluate("!!document.querySelector('.main .search input')"));
const exists = selector => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
const count = selector => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const read = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const set = (selector, value, index = 0) => poll(`the control ${selector}`, () => evaluate(`(() => { const node = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!node) return false; node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`));
const pickNow = label => evaluate(`(() => { const item = [...document.querySelectorAll(".popover .menu-item")].find(node => node.querySelector(".name")?.textContent === ${JSON.stringify(label)}); if (!item || item.getAttribute("aria-disabled") === "true") return false; item.click(); return true; })()`);
const pick = label => poll(`the menu item ${label}`, () => pickNow(label));
// A menu closes when the window draws again, as after a language change; one that closed before its item was chosen is opened again from its button.
const pickFrom = (button, label) => poll(`the menu item ${label}`, async () => {
  if (await evaluate(`!document.querySelector(".popover .menu-item")`)) { await click(button); await wait(500); return false; }
  return pickNow(label);
});
// Vault is locked the way a person does it, through the three dots, whatever the button is called at that moment (an update waiting changes its name).
const lockVault = label => poll(`Lock "${label}" in the menu`, () => evaluate(`(() => {
  const open = document.querySelector(".popover .menu-item") !== null, button = document.querySelector(".titlebar .tools .tool");
  if (!open) { button?.click(); return false; }
  const item = [...document.querySelectorAll(".popover .menu-item")].find(node => node.querySelector(".name")?.textContent === ${JSON.stringify(label)});
  if (!item) return false; item.click(); return true; })()`));
const press = (selector, label) => poll(`${selector} "${label}"`, () => evaluate(`(() => { const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent.trim() === ${JSON.stringify(label)}); if (!node) return false; node.click(); return true; })()`));
const rowsText = () => evaluate(`[...document.querySelectorAll(".erow")].map(row => [row.querySelector(".rname").textContent, row.querySelector(".rsub").textContent])`);
const entryNow = () => evaluate(`document.querySelector(".entry .titles .h")?.textContent ?? null`);
const rowOf = async title => (await manager.entries.list()).find(row => row.entry.title === title);
const choose = async title => {
  await poll(`the row ${title}`, () => evaluate(`(() => { const row = [...document.querySelectorAll(".erow")].find(item => item.querySelector(".rname").textContent === ${JSON.stringify(title)}); if (!row) return false; row.click(); return true; })()`));
  await poll(`${title} open`, async () => (await entryNow()) === title);
};
const addKind = async kind => { await click("Add an entry"); await pick(kind); };
// The list's top row as the page lays it out, in CSS pixels: the search field's gutter from the sidebar's left edge, the Add button's gutter from the divider on
// its right, the gap between them and whatever spills out of the sidebar.
const rowBounds = () => evaluate(`(() => {
  const round = value => Math.round(value * 100) / 100, box = node => node.getBoundingClientRect();
  const list = document.querySelector(".list"), side = box(list), divider = side.right - parseFloat(getComputedStyle(list).borderRightWidth);
  const search = box(document.querySelector(".search")), input = box(document.querySelector(".search input")), add = document.querySelector(".add"), button = box(add), clear = document.querySelector(".search .clear");
  const style = getComputedStyle(add), keyboard = document.activeElement === add && add.matches(":focus-visible");
  return {
    left: round(search.left - side.left), gap: round(button.left - search.right), right: round(divider - button.right), add: [round(button.width), round(button.height)],
    search: [round(search.width), round(search.height)], input: round(input.width), aligned: round(button.top - search.top), spill: round(list.scrollWidth - list.clientWidth),
    clear: clear.hidden ? null : { inside: round(search.right - box(clear).right), apart: round(box(clear).left - input.right) },
    ring: keyboard && style.outlineStyle !== "none" ? round(parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)) : 0,
    focus: document.activeElement === add ? "add" : document.activeElement?.classList.contains("clear") ? "clear" : document.activeElement?.name === "search" ? "search" : "other",
    hover: add.matches(":hover"), shade: style.backgroundColor, open: add.getAttribute("aria-expanded"),
    reach: add.contains(document.elementFromPoint((button.left + button.right) / 2, (button.top + button.bottom) / 2)),
  };
})()`);
// The same row must keep the board's gutters, 14 px on both sides with 8 px between the field and the 36 px button, however it is used.
const expectRow = async (state, extra = {}) => {
  const now = await rowBounds();
  plain(`${state}: the row`, { left: now.left, gap: now.gap, right: now.right, add: now.add, height: now.search[1], aligned: now.aligned, spill: now.spill, reach: now.reach }, { left: 16, gap: 8, right: 16, add: [36, 36], height: 36, aligned: 0, spill: 0, reach: true });
  check.ok(now.input >= 120, `${state}: the field keeps ${now.input} px to type in`);
  if (now.clear) check.ok(now.clear.inside >= 0 && now.clear.apart >= 0, `${state}: Clear sits inside the field (${JSON.stringify(now.clear)})`);
  for (const [name, value] of Object.entries(extra)) plain(`${state}: ${name}`, now[name], value);
  return now;
};

// The words of the window in each language, from the built page, so that a pass in Spanish presses what a person reads there; and the English that must not
// be left in Spanish (the words both languages share, such as Apps, are not counted).
let words, english = [];
const learn = async () => {
  const { dictionary } = await import(pathToFileURL(path.join(root, "packages", "app", "dist", "renderer", "i18n.js")).href);
  words = { en: dictionary("en"), es: dictionary("es") }; const spanish = new Set(Object.values(words.es).filter(value => typeof value === "string"));
  english = Object.entries(words.en).filter(([key, value]) => typeof value === "string" && value.length >= 5 && value !== words.es[key] && !spanish.has(value)).map(([, value]) => value);
};
// English words standing on their own, so that Cancel is not found inside Cancelar.
const alone = value => new RegExp(`(?<!\\p{L})${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "u");
// The window is never given the keyboard, so the page is told to act as if it had the focus while `work` runs: a focus ring only shows on a page that does.
const focused = async work => {
  const inspector = page().debugger; inspector.attach("1.3");
  try { await inspector.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }); return await work(); } finally { inspector.detach(); }
};
// The layer a person can reach: an open dialog alone, a request with the title bar, or the whole window.
const LAYER = `(() => { const modal = document.getElementById("modal"), overlay = document.getElementById("overlay");
  return modal.childElementCount ? [modal] : overlay.childElementCount ? [overlay, document.getElementById("bar")] : [document.body]; })()`;
/**
 * A sync or API-key screen as a person meets it at the smallest window, by keyboard and in either language: Tab alone reaches every control of the layer in
 * front, each with its ring and inside the window, and never leaves an open dialog; no text runs out of the window or is cut without its ellipsis; and in
 * Spanish no English is left. Run inside `focused`.
 */
const passes = async (name, language) => {
  const tag = `${name} (${language})`;
  plain(`${tag}: the window`, await evaluate("innerWidth + 'x' + innerHeight"), "920x640");
  // Controls are known by what they say, not by their node: the list draws its rows again while the keys are pressed. A group of radio buttons is one stop,
  // whichever of them Tab lands on. How each looks at rest is taken with nothing focused.
  await evaluate("document.activeElement?.blur()");
  const labels = await evaluate(`(() => {
    const parts = ${LAYER};
    const known = node => node.type === "radio" ? "radio:" + node.name : (node.getAttribute("aria-label") || node.closest("label")?.textContent.trim() || node.textContent.trim() || node.name || node.tagName).slice(0, 40);
    const look = node => [node, node.nextElementSibling, node.closest(".choice, .input, .search")].map(part => { if (!part) return ""; const style = getComputedStyle(part); return style.outlineStyle + style.outlineWidth + style.boxShadow; }).join("|")
      + (node.matches('[role="separator"]') ? getComputedStyle(node, "::after").backgroundColor : "");
    const controls = parts.flatMap(part => [...part.querySelectorAll("button, input, select, textarea, a[href], [tabindex]")]).filter(node =>
      !node.disabled && node.tabIndex >= 0 && node.type !== "hidden" && !node.closest("[inert]") && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
    window.__pass = { known, look, rest: new Map(controls.map(node => [known(node), look(node)])) };
    return [...new Set(controls.map(known))];
  })()`);
  const stops = [];
  for (let press = 0; press < labels.length + 3; press++) {
    for (const type of ["keyDown", "keyUp"]) page().sendInputEvent({ type, keyCode: "Tab" }); await frame();
    // Going round from the last control to the first passes through the browser itself, which takes longer on a busy machine.
    for (let more = 0; more < 10 && await evaluate("!document.activeElement || document.activeElement === document.body"); more++) await wait(30);
    stops.push(await evaluate(`(() => {
      const { known, look, rest } = window.__pass, parts = ${LAYER}, node = document.activeElement; if (!node || node === document.body) return null;
      // The ring is drawn on the control, the box beside it or the field around it, and the whole of it has to be inside the window, outline and offset included.
      const drawn = [node, node.nextElementSibling, node.closest(".choice, .input, .search")].find(part => { if (!part) return false; const style = getComputedStyle(part); return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 || style.boxShadow !== "none"; });
      const style = drawn ? getComputedStyle(drawn) : null, spread = style && style.outlineStyle !== "none" ? Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)) : 0;
      const separatorLine = node.matches('[role="separator"]') && getComputedStyle(node, "::after").backgroundColor !== "rgba(0, 0, 0, 0)";
      const box = (drawn ?? node.closest(".checkbox, .choice") ?? node).getBoundingClientRect(), ring = (Boolean(drawn) || separatorLine) && look(node) !== rest.get(known(node));
      const seen = { left: box.left - spread, top: box.top - spread, right: box.right + spread, bottom: box.bottom + spread };
      return { label: known(node), held: parts.some(part => part.contains(node)),
        ring, seen: [seen.left, seen.top, seen.right, seen.bottom].map(Math.round).join(","), inside: seen.left >= 0 && seen.top >= 0 && seen.right <= innerWidth && seen.bottom <= innerHeight };
    })()`));
  }
  const real = stops.filter(Boolean), reached = new Set(real.map(stop => stop.label));
  plain(`${tag}: controls Tab does not reach (after ${stops.map(stop => stop?.label ?? "-").join(" > ")})`, labels.filter(label => !reached.has(label)), []);
  plain(`${tag}: focus out of the layer or on no control`, real.filter(stop => !stop.held || !labels.includes(stop.label)).map(stop => stop.label), []);
  plain(`${tag}: focus without its ring or out of the window`, real.filter(stop => !stop.ring || !stop.inside).map(stop => `${stop.label}${stop.ring ? "" : " (no ring)"}${stop.inside ? "" : ` (cut ${stop.seen})`}`), []);
  await evaluate("document.activeElement?.blur()");
  plain(`${tag}: text cut or out of the window`, await evaluate(`(() => {
    const out = [];
    for (const part of ${LAYER}) for (const node of part.querySelectorAll("*")) {
      if (!node.getClientRects().length || node.closest("[inert]") || ![...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())) continue;
      const style = getComputedStyle(node), box = node.getBoundingClientRect();
      if (node.scrollWidth > node.clientWidth + 1 && style.overflowX !== "visible" && style.textOverflow !== "ellipsis" || box.right > innerWidth + 0.5 || box.left < -0.5) out.push(node.textContent.trim().slice(0, 40));
    }
    return out;
  })()`), []);
  if (language === "es") { const now = await evaluate(`${LAYER}.map(part => part.innerText).join("\\n")`); plain(`${tag}: English left`, english.filter(value => alone(value).test(now)), []); }
};
// The checks above, then the screen in both themes; the Spanish screens are kept beside the English ones.
const look = async (name, language) => { await passes(name, language); await shoot(language === "en" ? name : `${name}-es`, true); };

/**
 * The second scenario (VAULT_SMOKE=join): a new computer joins a vault another computer already syncs through a folder, from the welcome screen, after a wrong
 * password and a wrong recovery key; then it moves sync to a Cosmic account, shows the plan and sign-in banners, and meets an account that holds another vault.
 */
async function joinScenario({ connect, startService, core, tokens, as }) {
  const { fakeQuantum } = await import(pathToFileURL(path.join(root, "packages", "service", "test", "fake-quantum.mjs")).href), cosmic = await fakeQuantum();
  process.env.VAULT_QUANTUM_API = cosmic.api; process.env.VAULT_QUANTUM_SITE = cosmic.api;
  const signInFor = async email => { await poll("the sign-in page", async () => opened.some(url => url.startsWith(`${cosmic.api}/authorize`))); const url = opened.findLast(item => item.startsWith(`${cosmic.api}/authorize`)); opened.length = 0; check.equal((await fetch(cosmic.issue(url, email).callback)).ok, true); };
  try {
    say("join: another computer made a vault and syncs it through a folder");
    const peerHome = path.join(scratch, "peer"), peerService = await startService({ home: peerHome });
    const peer = await connect({ home: peerHome, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" }, tokens: tokens(), heartbeatMs: 2000 });
    const peerPassword = randomBytes(24).toString("base64"); await peer.create(peerPassword);
    const note = core.newEntry("note"); note.title = "Peer note"; note.note = `peer-${randomBytes(6).toString("hex")}`; await peer.entries.save(note, 0);
    fs.mkdirSync(saved.folder, { recursive: true }); await peer.sync.setup(saved.folder);
    service = await startService({ home }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.settings.set(settings);
    running = await launch(); running.window.show(); await wait(500); for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x: 100, y: 400, button: "left", clickCount: 1 });
    await showing("Welcome to Vault", "Join a synced vault");

    say("join from the welcome screen: the folder, a wrong password, a wrong recovery key, then the master password");
    await poll("the join choice", () => evaluate("(() => { const radio = document.querySelector('input[type=radio][value=join]'); if (!radio) return false; radio.click(); return true; })()"));
    await click("Continue"); await showing("Join a synced vault", "Cosmic account", "Folder");
    await poll("the folder choice", () => evaluate("(() => { const radio = document.querySelector('input[type=radio][value=folder]'); if (!radio) return false; radio.click(); return true; })()"));
    await click("Choose"); await poll("the folder in the field", async () => (await evaluate("document.querySelector('input[name=folder]').value")) === saved.folder); await shoot("join-folder", true);
    await click("Continue"); await showing("The master password of the vault in this folder opens it here.");
    await type("password", wrong); await click("Join"); await showing("That is not the master password of that vault."); await shoot("join-wrong", true);
    await wait(1500); await click("Use the recovery key instead"); await type("recovery", "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH"); await click("Join"); await showing("That recovery key does not open that vault.");
    await wait(2500); await click("Use the master password instead"); await type("password", peerPassword); await click("Join");
    await poll("the joined list", async () => JSON.stringify(await rowsText()).includes("Peer note")); plain("joined", [(await manager.status()).created, (await manager.status()).unlocked, (await manager.sync.status()).origin], [true, true, "folder"]);

    say("move the folder sync to a Cosmic account");
    await click("Menu"); await pick("Settings"); await showing("Sync", "On, folder"); await click("Manage"); await showing("Folder", "Move to Cosmic account");
    await click("Move to Cosmic account"); await showing("Move sync to the Cosmic account?"); await click("Sign in and move", "document.querySelector('#modal')");
    await signInFor("first@cosmic.invalid"); await showing("Cosmic account", "first@cosmic.invalid", "Storage"); plain("moved", (await manager.sync.status()).origin, "quantum"); await shoot("sync-moved", true);

    say("acceptance opens the account page, waits only while the window is in front, and keeps a local edit");
    const owner = cosmic.account("first@cosmic.invalid");
    const kept = core.newEntry("note"); kept.title = "Kept during acceptance"; kept.note = "synthetic-acceptance-edit"; await manager.entries.save(kept, 0);
    owner.missingPolicies = [{ id: "terms", version: "2026-10-09", path: "/terms" }]; cosmic.wake();
    await click("Sync now"); await showing("The current account policies require acceptance", "Accept in the browser");
    check.equal(/Review the Terms|Review the Privacy|Beta agreement/.test(await text()), false); await shoot("sync-acceptance-banner", true);
    const pageOf = item => { try { return new URL(item).pathname; } catch { return ""; } };
    const before = opened.length; running.window.emit("focus"); await click("Accept in the browser");
    await showing("Continue in the browser", "Your Cosmic account page opened in your browser. Vault continues in this window once you accept.", "Cancel", "Open the page again");
    await poll("the account root", async () => opened.slice(before).some(item => pageOf(item) === "/"));
    const root = opened.slice(before).find(item => pageOf(item) === "/"); check.equal(new URL(root).origin, new URL(cosmic.api).origin);
    check.equal(opened.slice(before).some(item => /\/terms|\/privacy|\/authorize/.test(pageOf(item))), false);
    await click("Open the page again"); await poll("the same page", async () => opened.filter(item => item === root).length >= 2);
    await poll("a requirements read", async () => cosmic.counters.legal >= 1);
    running.window.emit("blur"); await wait(400); const paused = cosmic.counters.legal; await wait(3000); check.equal(cosmic.counters.legal, paused);
    owner.missingPolicies = []; cosmic.wake(); running.window.emit("focus"); await gone("The current account policies require acceptance"); await gone("Continue in the browser");
    check.equal((await manager.entries.list()).find(row => row.entry.title === "Kept during acceptance").entry.note, "synthetic-acceptance-edit"); await shoot("sync-acceptance-done", true);

    say("the Beta agreement, which Vault does not need, is not asked for");
    owner.missingPolicies = [{ id: "beta", version: "2026-10-26", path: "/beta" }]; cosmic.wake();
    await click("Sync now"); await gone("The current account policies require acceptance"); await wait(300); check.equal((await text()).includes("Beta agreement"), false); await shoot("sync-beta-policy", true);
    owner.missingPolicies = [];

    say("Spanish acceptance opens /es/ and cancel returns to the banner");
    await setting({ language: "es" });
    owner.missingPolicies = [{ id: "privacy", version: "2026-11-06", path: "/privacy" }, { id: "terms", version: "2026-10-09", path: "/terms" }]; cosmic.wake();
    await click("Sincronizar ahora"); await showing("Se requiere aceptar las políticas vigentes", "Aceptar en el navegador");
    check.equal(/Revisar los Términos|Revisar la Política/.test(await text()), false); await shoot("sync-acceptance-banner-es", true);
    const beforeEs = opened.length; running.window.emit("focus"); await click("Aceptar en el navegador");
    await showing("Continuar en el navegador", "La página de tu cuenta de Cosmic se abrió en el navegador. Vault continúa en esta ventana cuando aceptes.", "Cancelar", "Abrir la página otra vez"); await shoot("sync-acceptance-wait-es", true);
    await poll("the Spanish page", async () => opened.slice(beforeEs).some(item => pageOf(item) === "/es/"));
    await click("Cancelar"); await showing("Aceptar en el navegador");
    await wait(400); const afterCancel = cosmic.counters.legal; await wait(3000); check.equal(cosmic.counters.legal, afterCancel);
    running.window.emit("focus");
    await poll("the Spanish page again", async () => {
      if (opened.slice(beforeEs).filter(item => pageOf(item) === "/es/").length >= 2) return true;
      await evaluate(`(() => { const button = [...document.querySelectorAll("button")].find(item => item.textContent.trim() === "Aceptar en el navegador" && !item.disabled); if (!button) return false; button.click(); return true; })()`);
      return false;
    });
    owner.missingPolicies = []; cosmic.wake(); await gone("Se requiere aceptar las políticas vigentes"); await gone("Continuar en el navegador"); await setting({ language: "en" });

    say("the plan and sign-in banners");
    cosmic.account("first@cosmic.invalid").plan = false; const queued = core.newEntry("note"); queued.title = "Pending plan renewal"; await manager.entries.save(queued, 0); await click("Sync now"); await showing("This Cosmic account does not include Vault sync."); await wait(300); check.equal((await text()).includes("could not be reached"), false); await shoot("sync-plan-banner", true);
    cosmic.account("first@cosmic.invalid").plan = true; cosmic.account("first@cosmic.invalid").refuseRefresh = true; cosmic.expire("first@cosmic.invalid");
    await click("Sync now"); await showing("Sign in to the Cosmic account again to continue sync."); await shoot("sync-signin-banner", true);
    cosmic.account("first@cosmic.invalid").refuseRefresh = false; await click("Sign in"); await signInFor("first@cosmic.invalid"); await gone("Sign in to the Cosmic account again to continue sync.");

    say("a revoked device requires sign-in and keeps local data");
    const beforeRevocation = await manager.entries.list(); owner.deviceRevoked = true; cosmic.wake(); await click("Sync now"); await showing("Sign in to the Cosmic account again to continue sync."); check.equal((await manager.entries.list()).length, beforeRevocation.length); await shoot("sync-revoked-banner", true);
    owner.deviceRevoked = false; await click("Sign in"); await signInFor("first@cosmic.invalid"); await gone("Sign in to the Cosmic account again to continue sync.");

    say("turn off with sign-out, then an account that holds another vault is refused plainly");
    await click("Turn off sync"); await showing("Sign out of the Cosmic account on this computer"); await click("Turn off", "document.querySelector('#modal')"); await showing("Cosmic account", "Folder");
    const otherHome = path.join(scratch, "other"), otherService = await startService({ home: otherHome });
    const other = await connect({ home: otherHome, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" }, tokens: tokens(), heartbeatMs: 2000 }); await other.create(randomBytes(24).toString("base64"));
    const started = await other.sync.quantum.signIn(cosmic.api, cosmic.api); await fetch(cosmic.issue(started.url, "taken@cosmic.invalid").callback); await other.sync.quantum.wait(started.id); await other.sync.setupQuantum();
    await click("Sign in"); await signInFor("taken@cosmic.invalid"); await showing("This account already holds a vault from another computer", "Sign out"); await shoot("sync-taken", true);
    check.equal((await manager.sync.status()).configured, false); await click("Sign out"); await showing("Cosmic account", "Folder");
    for (const client of [peer, other]) await client.close(); await peerService.shutdown(); await otherService.shutdown();
    console.log(`Vault app join smoke: ${checks} checks passed, ${shots} screenshots in build\\screens.`);
    await service.shutdown();
  } finally { delete process.env.VAULT_QUANTUM_API; delete process.env.VAULT_QUANTUM_SITE; await cosmic.close(); }
}

/** Importing from another manager, in both languages, by keyboard alone at the smallest window; starts and ends on the settings page. */
async function importSection(core) {
  // ---- importing from another manager, in both languages, by keyboard alone at the smallest window ------------------------------------------------------------
  const fixtures = await import(pathToFileURL(path.join(root, "packages", "service", "test", "import-fixtures.mjs")).href);
  const KEYS = { Tab: [9, "Tab"], Enter: [13, "Enter", "\r"], Space: [32, "Space", " "], ArrowDown: [40, "ArrowDown"], ArrowUp: [38, "ArrowUp"] };
  // A key as the keyboard sends it, through the page's own input path. Run inside `focused`.
  const strike = async name => {
    const [code, id, typed] = KEYS[name], base = { key: typed ?? id, code: id, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
    await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: typed ? "keyDown" : "rawKeyDown", ...base, ...typed ? { text: typed } : {} }); await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...base }); await frame();
  };
  const here = () => evaluate(`(() => { const node = document.activeElement; return !node || node === document.body ? null : (node.getAttribute("aria-label") || node.closest("label")?.textContent.trim() || node.textContent.trim() || node.name || node.tagName); })()`);
  const reach = async (label, limit = 60) => { for (let n = 0; n < limit; n++) { const now = await here(); if (now?.startsWith(label)) return; await strike("Tab"); } throw new Error(`Tab did not reach "${label}"`); };
  const activate = async label => { await reach(label); await strike("Enter"); };
  const vaultLogin = (title, site, user, secret) => { const next = core.newEntry("login"); next.title = title; next.fields.find(item => item.id === "website").value = site; next.fields.find(item => item.id === "username").value = user; next.fields.find(item => item.id === "password").value = secret; return next; };
  const sheet = rows => "name,url,username,password\r\n" + rows.map(row => row.join(",")).join("\r\n") + "\r\n";
  const importTitles = ["Zafiro A", "Zafiro B", "Zafiro C", "Zafiro D", "Zafiro E"];
  const importRows = async () => (await manager.entries.list()).filter(row => importTitles.includes(row.entry.title));
  const passwordOf = async title => (await importRows()).find(row => row.entry.title === title)?.entry.fields.find(item => item.id === "password").value;
  const packed = ["Ejemplo Ñandú 日本語", "Tarjeta Ñ", "Nota segura", "Identidad", "Contrato", "Licencia", "Credencial API", "Solo contraseña", "Con adjunto", "Adjunto perdido", "Archivado", "Compartido", "e.import.example"];
  await focused(async () => { for (const language of ["en", "es"]) {
    const w = words[language], spoken = language === "en" ? "English" : "Spanish", file = name => path.basename(name);
    say(`import in ${spoken}, by keyboard at the smallest window: source, file, summary, two conflicts, result`);
    for (const row of await importRows()) await manager.entries.remove(row.entry.id, row.version);
    for (const [title, site, user, secret] of [["Zafiro A", "https://a.import.example", "ua", "pa-old"], ["Zafiro B", "https://b.import.example", "ub", "pb-old"], ["Zafiro C", "https://c.import.example", "uc", "pc"]]) await manager.entries.save(vaultLogin(title, site, user, secret), 0);
    saved.importFile = path.join(scratch, `import-${language}.csv`);
    fs.writeFileSync(saved.importFile, sheet([["Zafiro A", "https://a.import.example", "ua", "pa-new"], ["Zafiro B", "https://b.import.example", "ub", "pb-new"], ["Zafiro C", "https://c.import.example", "uc", "pc"], ["Zafiro D", "https://d.import.example", "ud", "pd"]]));
    await setting({ language }); await showing(w.idleTitle, w.importTitle, w.import);
    await click(w.import); await showing(w.importTitle, w.importIntro, w.importSourceLabel, w.importDrop); await look("import-start", language);
    // The source is chosen from its list with the arrow keys, and the file through the drop zone's button.
    await activate(`${w.importSourceLabel}: ${w.importSourceName("auto")}`); await poll("the source list", () => exists(".popover .menu-item"));
    for (let n = 0; n < 3; n++) await strike("ArrowDown");
    await strike("Enter"); await poll("the source chosen", async () => (await evaluate("document.querySelector('.select.wide').getAttribute('aria-label')")) === `${w.importSourceLabel}: ${w.importSourceName("chrome")}`);
    await showing(w.importSourceLine("chrome"));
    await activate(`${w.importFileLabel}: ${w.importDrop}`); await showing(file(saved.importFile)); await look("import-file", language);
    await activate(w.continue); await showing(w.importSummaryTitle, w.importRead(file(saved.importFile)), w.filterName("login"), w.importSame(1), w.importConflicts(2)); check.equal((await text()).includes(w.importDetected(w.importSourceName("chrome"))), false);
    await look("import-summary", language);
    await activate(w.importReview); await showing(w.importConflictOf(1, 2), "Zafiro A", w.importInVault, w.importInFile, w.importKeepVault, w.importKeepBoth, w.importUseFile, w.importApplyRest(1));
    check.equal((await text()).includes("pa-new") || (await text()).includes("pa-old"), false); await look("import-conflict", language);
    await reach(w.importShow); await strike("Space"); await showing("pa-old", "pa-new", w.importDiffers); check.equal((await text()).includes("pb-new"), false); await look("import-conflict-shown", language);
    await reach(w.importKeepVault); await strike("ArrowDown"); await strike("ArrowDown");
    check.equal(await evaluate("document.querySelector('input[name=conflict]:checked').value"), "replace");
    await activate(w.importNext); await showing(w.importConflictOf(2, 2), "Zafiro B", w.importPrevious); check.equal((await text()).includes("pb-new"), false); check.equal(await evaluate("document.querySelector('input[name=conflict]:checked').value"), "keep"); await look("import-conflict-last", language);
    await activate(w.importStart); await showing(w.importDoneTitle, w.importAdded(1), w.importReplaced(1), w.importKept(1), w.importSkipped(1)); await look("import-done", language);
    plain("replaced", [await passwordOf("Zafiro A"), await passwordOf("Zafiro B"), await passwordOf("Zafiro C"), await passwordOf("Zafiro D")], ["pa-new", "pb-old", "pc", "pd"]); plain("entries added", (await importRows()).length, 4);
    check.equal((await text()).includes("pa-new"), false);
    // A generic CSV whose columns are not known asks to have them matched; a file of another kind than the source says so.
    saved.importFile = path.join(scratch, `import-generic-${language}.csv`); fs.writeFileSync(saved.importFile, "Sitio,Cuenta,Clave,Comentario\r\nhttps://e.import.example,ue,pe,\"uno, dos\"\r\n");
    await click(w.importAgain); await showing(w.importIntro); await click(`${w.importSourceLabel}: ${w.importSourceName("auto")}`); await pick(w.importSourceName("csv"));
    await click(`${w.importFileLabel}: ${w.importDrop}`); await showing(file(saved.importFile)); await click(w.continue); await showing(w.importMapTitle, w.importMapBody, w.importMapPart("password")); await look("import-map", language);
    await click(w.continue); await showing(w.importMapNeed); await look("import-map-error", language);
    await evaluate(`(() => { const values = { "${w.importMapPart("website")}": 0, "${w.importMapPart("username")}": 1, "${w.importMapPart("password")}": 2, "${w.importMapPart("notes")}": 3 }; for (const [label, index] of Object.entries(values)) { const select = document.querySelector('select[aria-label="' + label + '"]'); select.value = String(index); select.dispatchEvent(new Event("change", { bubbles: true })); } })()`);
    await click(w.continue); await showing(w.importSummaryTitle, w.filterName("login")); await click(w.importStart); await showing(w.importDoneTitle, w.importAdded(1));
    plain("mapped", (await manager.entries.list()).some(row => row.entry.title === "e.import.example" && row.entry.note === "uno, dos"), true);
    saved.importFile = path.join(scratch, `import-wrong-${language}.json`); fs.writeFileSync(saved.importFile, fixtures.bitwardenJson());
    await click(w.importAgain); await click(`${w.importSourceLabel}: ${w.importSourceName("auto")}`); await pick(w.importSourceName("chrome")); await click(`${w.importFileLabel}: ${w.importDrop}`); await showing(file(saved.importFile)); await click(w.continue);
    await showing(w.importWrongFormat); await look("import-error", language);
    saved.importFile = path.join(scratch, `import-packed-${language}.1pux`); fs.writeFileSync(saved.importFile, fixtures.onePux());
    await click(`${w.importSourceLabel}: ${w.importSourceName("chrome")}`); await pick(w.importSourceName("1password")); await click(`${w.importFileLabel}: import-wrong-${language}.json`); await showing(file(saved.importFile)); await click(w.continue);
    await showing(w.importSummaryTitle, w.importUnmappedTitle(3), w.importWhy("state"), w.importWhy("attachment_missing")); await look("import-unmapped", language);
    await click(w.importStart); await showing(w.importDoneTitle, w.importAdded(12), w.importFiles(2)); await look("import-done-packed", language);
    plain("the packed attachment", (await manager.entries.list()).find(row => row.entry.title === "Contrato")?.entry.files.map(item => item.name), ["contract.pdf"]);
    await click(w.importDone); await showing(w.idleTitle, w.import);
    for (const row of await manager.entries.list()) if (importTitles.includes(row.entry.title) || packed.includes(row.entry.title)) await manager.entries.remove(row.entry.id, row.version);
  } });
  await setting({ language: "en" }); await showing("Lock after idle", "Set up");
  say("the import page also opens from the menu, and leaves no entry behind");
  await click("Menu"); await pick("Import"); await showing("Import passwords", "Drop the file here or choose one"); await click("Back to the list"); await showing("Lock after idle", "Set up");
  check.equal((await manager.entries.list()).filter(row => importTitles.includes(row.entry.title) || packed.includes(row.entry.title)).length, 0);
}

const separator = '.main [role="separator"]';
const listWidth = () => evaluate('document.querySelector(".list").getBoundingClientRect().width');
const widthIs = value => poll(`a ${value}px list and separator value`, () => evaluate(`document.querySelector(".list").offsetWidth === ${value} && Number(document.querySelector('${separator}').getAttribute("aria-valuenow")) === ${value}`));
const displayed = selector => evaluate(`!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`);

async function resizeList(width, language) {
  const inspector = page().debugger, maximum = width - 320;
  await focused(async () => {
    const mouse = (type, x, y, count = 1) => inspector.sendCommand("Input.dispatchMouseEvent", {
      type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: count,
    });
    const center = () => evaluate(`(() => { const r = document.querySelector('${separator}').getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + 40)]; })()`);
    const drag = async x => {
      const [start, y] = await center();
      await mouse("mouseMoved", start, y); await mouse("mousePressed", start, y);
      await inspector.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
      await mouse("mouseReleased", x, y); await frame();
    };
    const key = async (keyCode, expected) => {
      for (const type of ["keyDown", "keyUp"]) page().sendInputEvent({ type, keyCode });
      await widthIs(expected);
    };
    plain("separator accessibility", await evaluate(`(() => { const n = document.querySelector('${separator}'); return [n.getAttribute("aria-label"), n.getAttribute("aria-orientation"), n.tabIndex, ...["min","max","now"].map(k => Number(n.getAttribute("aria-value"+k)))]; })()`),
      [language === "en" ? "Resize list" : "Cambiar el ancho de la lista", "vertical", 0, 240, maximum, 300]);
    await drag(12); await widthIs(240);
    await drag(width - 3); await widthIs(maximum);
    await evaluate(`document.querySelector('${separator}').focus()`);
    await key("Home", 240); await key("Left", 240); await key("Right", 256); await key("Left", 240); await key("End", maximum); await key("Right", maximum);
    plain("detail at maximum", await evaluate('document.querySelector(".detail").getBoundingClientRect().width'), 320);
    const [x, y] = await center();
    for (const count of [1, 2]) { await mouse("mousePressed", x, y, count); await mouse("mouseReleased", x, y, count); }
    await widthIs(300); await inspector.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: width - 10, y: 45 });
    await evaluate("document.activeElement.blur()");
  });
}

async function responsiveMatrix(core) {
  const title = "Northwind Mail", login = core.newEntry("login"); login.title = title;
  for (const field of login.fields) field.value = ({ username: "alex.rivera", password: "synthetic-secret", website: "https://northwind.example" })[field.id] ?? "";
  login.note = "Synthetic note for layout checks.";
  let seeded = 1;
  const samples = [["card", "Atlas Card"], ["note", "Home Wi-Fi"], ["custom", "Studio inventory"], ["key", "Build server"], ["doc", "Lease contract"], ["login", "Office account"], ["apikey", "Team archive"], ["note", "Travel notes"]];
  for (const [quantity, total] of [["few", 3], ["many", 48]]) {
    for (; seeded < total; seeded++) {
      const index = seeded - 1, [kind, name] = samples[index % samples.length], record = core.newEntry(kind);
      record.title = name + (index < samples.length ? "" : " " + (1 + Math.floor(index / samples.length)));
      record.note = "A synthetic note."; await manager.entries.save(record, 0); await wait(300);
    }
    // Keep the open entry visible at the top in both data sets.
    login.updatedAt = new Date().toISOString();
    await manager.entries.save(login, quantity === "few" ? 0 : 1);
    await evaluate("window.dispatchEvent(new Event('focus'))"); await poll(`${total} entries`, async () => (await count(".erow")) === total);
    for (const language of ["en", "es"]) {
      const w = words[language];
      await setting({ language }); await poll("list redrawn", async () => (await count(".erow")) === total);
      for (const [width, height] of [[480,640], [920,640], [1280,800], [1920,1080]]) {
        await sizeWindow(width, height);
        plain("unattended capture window", [running.window.getOpacity(), running.window.isFocused()], [0, false]);
        if (width > 480) {
          await choose(title);
          plain("both panes visible", [await displayed(".list"), await displayed(".detail"), await displayed(separator), await displayed(".detail .back")], [true, true, true, false]);
          await resizeList(width, language);
        }
        for (const mode of ["dark"]) {
          await theme(mode);
          plain("capture language and theme", await evaluate("[document.documentElement.lang, document.documentElement.dataset.theme]"), [language, mode]);
          const prefix = `resp-${width}x${height}-${language}-${mode}-${quantity}`;
          if (width === 480) {
            if (await displayed(".detail .back")) await click(w.back, 'document.querySelector(".detail")');
            plain("full-width list", [await listWidth(), await displayed(".detail"), await displayed(separator)], [480, false, false]);
            await fits(prefix + "-list"); await capture(prefix + "-list"); await choose(title);
            plain("full-width entry", [await displayed(".list"), await displayed(".detail .back"), await evaluate('document.querySelector(".detail").offsetWidth')], [false, true, 480]);
          }
          plain("entry content fits", await evaluate('[...document.querySelectorAll(".entry .head, .entry .group, .entry .clip")].map(n => n.getBoundingClientRect().width <= 760)'), [true, true, true]);
          const shot = width === 480 ? prefix + "-entry" : prefix;
          await fits(shot); await capture(shot);
          const writes = board.writes;
          await copyRow(w.copyField(w.fieldLabel("username")));
          await poll("one field row copy", () => board.writes > writes);
          plain("the copied username", [board.writes - writes, board.text], [1, "alex.rivera"]);
          await showing(w.copied(w.fieldLabel("username"))); await click(w.close, 'document.querySelector(".toast")');
          if (width === 480) { await click(w.back, 'document.querySelector(".detail")'); plain("Back shows the list", await displayed(".list"), true); }
        }
      }
    }
  }
  // This preference must survive a full Electron process exit. The second launch checks it before touching the splitter.
  await sizeWindow(559, 640); plain("single column below the breakpoint", await displayed(separator), false);
  await click(words.es.back, 'document.querySelector(".detail")');
  const focusedRow = await evaluate(`(() => {
    const row = document.querySelector(".erow"); row.focus({ focusVisible: true });
    return row.dataset.id;
  })()`);
  plain("first row focus ring stays inside the scroller", await evaluate('getComputedStyle(document.activeElement).outlineOffset'), "-2px");
  await sizeWindow(560, 640); plain("split at the breakpoint", await displayed(separator), true);
  plain("the row keeps focus across the breakpoint", await evaluate('document.activeElement.dataset.id'), focusedRow);
  await sizeWindow(920, 640);
  await focused(async () => {
    await evaluate(`document.querySelector('${separator}').focus()`);
    for (const type of ["keyDown", "keyUp"]) page().sendInputEvent({ type, keyCode: "Right" });
    await widthIs(316);
  });
}

async function responsiveScenario({ core, startService, as }) {
  service = await startService({ home }); manager = await as("vault-cli", "Vault CLI", "cosmic");
  const first = process.env.VAULT_SMOKE === "responsive";
  if (first) {
    await manager.create(process.env.VAULT_SMOKE_PASSWORD); await manager.settings.set(settings);
    const { createTour } = await import(pathToFileURL(path.join(root, "packages/app/dist/main/tour.js")).href);
    await createTour(app.getPath("userData")).dismiss();
  } else await manager.unlock(process.env.VAULT_SMOKE_PASSWORD);
  running = await launch(); running.window.show(); await listShown();
  // The prompt-only app stays alive after a person interacts with it.
  for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x: 90, y: 80, button: "left", clickCount: 1 });
  if (first) await responsiveMatrix(core);
  else { await widthIs(316); plain("persisted width on relaunch", Number(await evaluate(`document.querySelector('${separator}').getAttribute('aria-valuenow')`)), 316); }
  await running.stop(); await manager.close(); await service.shutdown();
  await new Promise(resolve => process.send({ checks, shots }, resolve));
}

// ---- the polish pass (VAULT_SMOKE=polish): every screen and dialog at six window sizes, in both themes, with none, three and forty-eight entries ----------------
// One process for each language, each on a vault of its own. Every state is looked at the same way: the window's own checks (overflow, clipped controls),
// a text audit (contrast, names, untranslated or informal words, tab order), and a screenshot named polish-<language>-<state>-<size>-<theme>.
// VAULT_POLISH_ONLY keeps the states whose name matches it and VAULT_POLISH_SIZES the sizes named (such as 480x640,920x640); both are for looking at one thing.
const POLISH_SIZES = [[360, 336], [480, 640], [564, 640], [920, 640], [1280, 800], [1920, 1080]], polishFindings = [];
let polishLang = "en";
const polishAudit = tag => evaluate(`(() => {
  const found = [], parts = ${LAYER}, nodes = parts.flatMap(part => [part, ...part.querySelectorAll("*")]).filter(node => node instanceof HTMLElement && node.getClientRects().length && !node.closest("[inert]"));
  const number = value => (value.match(/[\\d.]+/g) ?? []).map(Number), light = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const mix = (top, under) => { const alpha = top.length > 3 ? top[3] : 1; return [0, 1, 2].map(i => top[i] * alpha + under[i] * (1 - alpha)); };
  const behind = node => { const stack = []; for (let up = node; up; up = up.parentElement) { const c = number(getComputedStyle(up).backgroundColor); if (c.length === 3 || c[3] > 0) stack.push(c); if (c.length === 3 || c[3] === 1) break; } return stack.reduceRight((under, top) => mix(top, under), number(getComputedStyle(document.body).backgroundColor).slice(0, 3)); };
  const dimmed = node => { for (let up = node; up; up = up.parentElement) if (Number(getComputedStyle(up).opacity) < 1 || up.disabled || up.getAttribute("aria-disabled") === "true") return true; return false; };
  for (const node of nodes) {
    const own = [...node.childNodes].filter(child => child.nodeType === 3 && child.textContent.trim()).map(child => child.textContent.trim()).join(" ");
    if (own && !dimmed(node)) {
      const style = getComputedStyle(node), under = behind(node), front = mix(number(style.color), under), a = light(front), b = light(under), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const large = parseFloat(style.fontSize) >= 24 || parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700;
      if (ratio < (large ? 3 : 4.5)) found.push("contrast " + ratio.toFixed(2) + ": " + own.slice(0, 40));
    }
    if (/[\\u2014\\u2013]/.test(own)) found.push("dash: " + own.slice(0, 40));
    if (/computadora|ordenador/i.test(own)) found.push("word: " + own.slice(0, 40));
    if (node.matches('button, input, select, textarea, [role="button"], [role="switch"], [role="radio"], [role="separator"], a[href]') && getComputedStyle(node).visibility !== "hidden") {
      const labelled = (node.getAttribute("aria-labelledby") ?? "").split(" ").map(id => document.getElementById(id)?.textContent ?? "").join("");
      const name = (node.getAttribute("aria-label") || labelled || node.labels?.[0]?.textContent || node.textContent || node.getAttribute("title") || node.getAttribute("placeholder") || "").trim();
      if (!name && !node.closest("label")?.textContent.trim()) found.push("no name: " + (node.className || node.tagName));
    }
  }
  const stops = nodes.filter(node => node.matches('button, input, select, textarea, a[href], [tabindex]') && node.tabIndex >= 0 && !node.disabled && node.type !== "hidden" && !node.closest("[hidden]"));
  // Order is judged inside one part of the layer (a menu, a dialog or the title bar is another part) and one column of it (the list, then the open entry); the list's splitter spans the whole height.
  let before = null, inPart = null;
  for (const node of stops) { if (node.matches('[role="separator"]')) continue; const box = node.getBoundingClientRect(), part = node.closest(".popover, #modal, #overlay, #bar, #screen"); if (part !== inPart) { before = null; inPart = part; } if (before && box.top < before.top - 6 && box.bottom <= before.top && Math.abs(box.left - before.left) < 100) found.push("tab order goes up at: " + (node.getAttribute("aria-label") || node.textContent.trim() || node.name || node.className).slice(0, 30)); before = box; }
  return found;
})()`).then(found => { for (const item of found) polishFindings.push(`${polishLang} ${tag}: ${item}`); });
// ---- the spacing audit (house rule of 2026-11-30): VAULT_SPACING=1 counts, per state and size, every computed gap, padding and margin of the dark theme --------
// Scale 4, 8, 12, 16, 24, 32, 48, 64, 96; fixed dimensions are multiples of 4 (hairlines of 1 or 2 px and sizes that follow their content are exempt). Values are read
// from the computed style map, so an automatic margin or a width that follows its content is not mistaken for a number. The raw counts go to VAULT_SPACING_OUT.
const SPACING_SIZES = ["920x640", "360x336", "1920x1080"], spacingResults = {};
const spacingAudit = (tag, size) => evaluate(`(() => {
  const SCALE = [0, 4, 8, 12, 16, 24, 32, 48, 64, 96], parts = ${LAYER};
  const nodes = parts.flatMap(part => [part, ...part.querySelectorAll("*")]).filter(node => node instanceof HTMLElement && node.getClientRects().length && !node.closest("[inert]") && !node.matches(".sr"));
  const gaps = {}, paddings = {}, margins = {}, off = {}, fixed = {};
  const name = node => { const parent = node.parentElement, own = node.tagName.toLowerCase() + (node.id ? "#" + node.id : "") + ([...node.classList].length ? "." + [...node.classList].join(".") : ""); return parent && parent.className ? (parent.tagName.toLowerCase() + "." + [...parent.classList].join(".") + " > " + own) : own; };
  const note = (bucket, key, node) => { const slot = bucket[key] ?? (bucket[key] = { count: 0, on: [] }); slot.count++; const label = name(node); if (slot.on.length < 4 && !slot.on.includes(label)) slot.on.push(label); };
  const count = (bucket, value) => { const key = value + "px"; bucket[key] = (bucket[key] ?? 0) + 1; };
  for (const node of nodes) {
    const map = node.computedStyleMap(), px = property => { const value = map.get(property); return value instanceof CSSUnitValue && value.unit === "px" ? value.value : null; };
    const rowGap = px("row-gap"), columnGap = px("column-gap");
    for (const [property, value] of rowGap === columnGap ? [["gap", rowGap]] : [["row-gap", rowGap], ["column-gap", columnGap]]) if (value) { count(gaps, value); if (!SCALE.includes(value)) note(off, property + " " + value + "px", node); }
    for (const property of ["padding-top", "padding-right", "padding-bottom", "padding-left"]) { const value = px(property); if (value) { count(paddings, value); if (!SCALE.includes(value)) note(off, property + " " + value + "px", node); } }
    for (const property of ["margin-top", "margin-right", "margin-bottom", "margin-left"]) { const value = px(property); if (value) { count(margins, value); if (!SCALE.includes(Math.abs(value))) note(off, property + " " + value + "px", node); } }
    for (const property of ["width", "height", "min-width", "min-height", "max-width", "max-height"]) { const value = px(property); if (value && value > 2 && value % 4) note(fixed, property + " " + value + "px", node); }
  }
  const total = bucket => Object.values(bucket).reduce((sum, item) => sum + (item.count ?? 0), 0);
  const distinct = Object.keys(gaps).length;
  return { elements: nodes.length, gaps, paddings, margins, distinctGaps: distinct, moreThanThreeGaps: distinct > 3, offScale: off, offScaleCount: total(off), fixedNotMultipleOf4: fixed, fixedCount: total(fixed) };
})()`).then(result => { (spacingResults[tag] ?? (spacingResults[tag] = {}))[size] = result; });
/** One state, as it stands: audited once, then at each size and theme checked for what overflows and photographed. The window is left at 920 by 640 and dark. */
async function polishShoot(tag, { again, after } = {}) {
  if (process.env.VAULT_POLISH_ONLY && !new RegExp(process.env.VAULT_POLISH_ONLY).test(tag)) return;
  const wanted = process.env.VAULT_POLISH_SIZES ? process.env.VAULT_POLISH_SIZES.split(",") : null;
  await polishAudit(tag);
  for (const [width, height] of POLISH_SIZES) {
    if (wanted && !wanted.includes(`${width}x${height}`)) continue;
    await sizeWindow(width, height); if (again) await again();
    for (const mode of ["dark"]) {
      await theme(mode); const name = `polish-${polishLang}-${tag}-${width}x${height}-${mode}`;
      if (process.env.VAULT_SPACING && mode === "dark" && SPACING_SIZES.includes(`${width}x${height}`)) await spacingAudit(tag, `${width}x${height}`);
      for (const fault of await faultsAt()) polishFindings.push(`${polishLang} ${tag} ${width}x${height} ${mode}: ${fault}`);
      await capture(name);
    }
    if (after) await after();
  }
  await theme("dark"); await sizeWindow(920, 640);
}
const reopen = open => async () => { if (!(await exists(".popover .menu-item"))) { await open(); await poll("the menu", () => exists(".popover .menu-item")); } };
// Icons as people choose them: most entries wear one, some keep the letter, one has a picture of its own.
const PICTURE = "image:UklGRpoCAABXRUJQVlA4II4CAADwEgCdASpgAGAAPm0ylEckIyIhK5O5uIANiUAaVUAv4DX1/AcaRvGRO50W2A8wH6Z+v/6K/PA6gD0AOlu8kDNQMa9LsTNjkBRQHgDHRv77/s+RGhA9aP7Aexn+wBDwCc4UfUuGtGVZbgEd31mL+g6kdhfTeodUR7mQh8WC68xYSdoRQipu0/B24LGt7G8eWgmLYRe6P3duKK9lSOUeCH8gAP70GLDdCwG1U/pNPcxAbxeprzXPbyD9mx7dyO18HT43dMglelIjbrYjulUQrTZerbO5dU2mWv8aH7YjwPmTvXswvOkgjGi61SYUYzvf/bCHELYzJzPz8B4YsueV1HOpkB8aHAsKJLICrKTsJc3lNv+zfHhlom1CRX0prKFdupmgQ4koEKv+sFPAqBpdRYxofW7zLaLlkpoKf5KevcGCfdVchbOzGS4/eE/wK1s3J/zXWEXW2ReWQ/vYDkMEL6Ib8Hc20Q4F6WP347XeBvEWTuCjGc70lpozb4snie72DaB0HgfGQAh1BnfB/40C1PzHLJAWJ8KKTQGeD90knfGHr/UWmU8gbk78nrYY4AdKCs1z4Mx5Xj49L6ZC63dvb8tfrVeORCkyUyH1t8bu8zyDXIFAneONlZLNQ9J1obmg0hkVHUuTV7BCOmX2Va0924kopC2WhzIO7hZ8/5wXOOK42gFqcQ4zjkDWQn0EIrN/x8FKlPHSdMHcA1hwmN4m+KlSQ8+f77bxjnwkMP7u/FGQf8IULvjH+YOB/35ihWyOIkyG05v1H7qT1EdML8rtvL7vHHi9tOaFFw3ijB9JPnmqaZkA0uV2UI1DZK2U98WrB/xoytD111ChsWfa5KVCqQc4ppWINx61tTeV4AAAAAA=";
const polishIcon = index => [undefined, "glyph:globe:#83aee6", "glyph:creditCard:#86c290", "glyph:wifi:#72bfbd", "glyph:bot:#e5a06a", PICTURE, "glyph:server:#b39ae0", "glyph:letter:#e88a80", "glyph:codeXml:#d6b46e", "glyph:house:#31409a"][index % 10];
const polishKinds = ["login", "card", "doc", "note", "key", "apikey", "env", "custom"];
// Synthetic entries of every kind: fields filled, names that differ, a mix of short and long.
function polishEntry(core, kind, title, index) {
  const entry = core.newEntry(kind); entry.title = title; if (polishIcon(index)) entry.icon = polishIcon(index); entry.note = kind === "note" || kind === "doc" ? "Synthetic note for the layout checks. It runs over more than one line so that the wrapping can be seen." : "";
  for (const field of entry.fields) field.value = field.secret ? "synthetic-secret-" + index : ({ username: "alex.rivera", website: "https://northwind.example", holder: "A. Rivera", expiry: "09/29", bank: "Atlas Bank", apps: "" })[field.id] ?? "Synthetic value";
  if (kind === "env") entry.fields = ["DATABASE_URL", "API_TOKEN", "DEBUG"].map(name => ({ id: name, name, secret: true, value: name === "DEBUG" ? "1" : "synthetic-" + name.toLowerCase() }));
  if (kind === "custom") entry.fields = [{ id: "gate", name: "Gate code", secret: true, value: "1234" }, { id: "alarm", name: "Alarm room", secret: false, value: "Back hall, second door" }];
  return entry;
}
// The pinned frames show the list at every size: in one column the open entry covers it, so it is closed there and opened again when the window is wide.
const listView = w => async () => {
  if (await evaluate("innerWidth < 560")) { if (await exists(".main.entry-open")) { await click(w.back); await poll("the list", async () => !(await exists(".main.entry-open"))); } }
  else if (!(await exists(".entry"))) { await evaluate("document.querySelector('.erow').click()"); await poll("an entry open", () => exists(".entry")); }
  await evaluate("document.querySelector('.rows').scrollTop = 0");
};
// Marks or unmarks entries as favourites through the service, the way another app would, and waits for the list to show it.
async function pin(titles, on) {
  for (const title of titles) { const row = await rowOf(title); await manager.entries.save({ ...row.entry, favorite: on }, row.version); }
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await poll("the favourites", () => evaluate(`${JSON.stringify(titles)}.every(title => { const row = [...document.querySelectorAll(".erow")].find(item => item.querySelector(".rname").textContent === title); return !!row && !!row.querySelector(".pin") === ${on}; })`), 20000);
}
const POLISH_NAMES = { login: ["Northwind Mail", "Office account", "Streaming", "Bank portal", "Forum", "Travel desk"], card: ["Atlas Card", "Travel card", "Fuel card", "Team card", "Backup card", "Studio card"], doc: ["Lease contract", "Passport scan", "Insurance", "Tax return", "Warranty", "Receipts"],
  note: ["Home Wi-Fi", "Travel notes", "Garage code", "Recipes", "Reading list", "Meeting notes"], key: ["Build server", "Staging host", "Backup disk", "Licence key", "Deploy key", "Mail server"], apikey: ["Archive (Alternative)", "Maps service", "Payments", "Search", "Analytics", "Chat bot"],
  env: ["sprout", "forge", "harbor", "orchard", "meadow", "lantern"], custom: ["Studio inventory", "Gate code", "Locker", "Router", "Pet records", "Spare keys"] };
async function polishScenario({ core, startService, as }) {
  polishLang = process.env.VAULT_SMOKE_LANG; const w = words[polishLang], T = polishLang === "es" ? "es" : "en";
  settings = { ...settings, language: polishLang, theme: "dark" };
  service = await startService({ home, prompts: { waitMs: 4000 } }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.settings.set(settings);
  const made = await core.createEnvelope(backupPassword);
  fs.writeFileSync(saved.backup, JSON.stringify({ format: "vault-backup", version: 1, envelope: made.state, sealed: await core.encryptJson(made.key, { entries: [], chunks: [] }, "backup") }));
  running = await launch(); running.window.show();
  // A start for prompts closes itself when idle; a touch keeps it open for good.
  for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x: 90, y: 80, button: "left", clickCount: 1 });
  await showing(w.welcomeTitle, w.createChoice, w.restoreChoice);
  const radio = value => evaluate(`document.querySelector('input[type=radio][value=${value}]').click()`);
  say(`polish ${polishLang}: welcome, join, restore and create`);
  await polishShoot("welcome");
  await radio("join"); await click(w.continue); await frame(); await polishShoot("join"); await click(w.back); await showing(w.welcomeTitle);
  await radio("restore"); await click(w.continue); await showing(w.restoreTitle); await polishShoot("restore");
  await click(w.restoreButton); await showing(w.backupFirst); await polishShoot("restore-error");
  await click(w.back); await showing(w.welcomeTitle);
  await radio("create"); await click(w.continue); await showing(w.createTitle); await polishShoot("create");
  await type("password", password); await type("repeat", `${password}x`); await click(w.createButton); await showing(w.passwordMismatch); await polishShoot("create-mismatch");
  await type("password", password); await type("repeat", password); await click(w.createButton); await showing(w.recoveryTitle, w.saveSheet); await polishShoot("recovery-key");
  await evaluate("document.querySelector('.checkbox input').click()"); await click(w.openVault); await showing(w.emptyTitle);

  say(`polish ${polishLang}: the tips, an empty vault, the Add menu and a new entry of every kind`);
  await showing(w.tipsWelcome); await polishShoot("tour"); await click(w.more); await showing(w.tipsMore); await polishShoot("tour-more"); await click(w.done); await gone(w.tipsMore);
  await polishShoot("list-0");
  await click(w.addEntry); await poll("the Add menu", () => exists(".popover .menu-item")); await polishShoot("add-menu", { again: reopen(() => click(w.addEntry)) });
  for (const kind of polishKinds) {
    if (!(await exists(".popover .menu-item"))) await click(w.addEntry);
    await pick(w.kindName(kind)); await showing(w.newTitle(kind)); await polishShoot(`new-${kind}`);
    if (kind === "login") {
      await click(w.save); await showing(w.needName); await polishShoot("new-login-error");
      await click(w.generate); await poll("the generator", () => exists(".generator")); await polishShoot("generator", { again: async () => { if (!(await exists(".generator"))) { await click(w.generate); await poll("the generator", () => exists(".generator")); } } }); if (!(await exists(".generator"))) { await click(w.generate); await poll("the generator", () => exists(".generator")); } await click(w.useGenerated);
    }
    await click(w.cancel); await poll("the form closed", async () => !(await exists("form.formpane")));
  }
  await polishShoot("list-0-after");

  say(`polish ${polishLang}: three entries`);
  let index = 0; const saveEntry = async (kind, title) => { try { await manager.entries.save(polishEntry(core, kind, title, ++index), 0); } catch (error) { throw new Error(`${kind} ${title}: ${error?.code ?? error?.message}`); } await wait(300); };
  for (const [kind, name] of [["login", "Northwind Mail"], ["card", "Atlas Card"], ["note", "Home Wi-Fi"]]) await saveEntry(kind, name);
  await evaluate("window.dispatchEvent(new Event('focus'))"); await poll("3 entries", async () => (await count(".erow")) === 3);
  await polishShoot("list-3");
  await pin(["Atlas Card"], true); plain("the pinned row first, then one line", [(await rowsText()).map(row => row[0]), await count(".pinline")], [["Atlas Card", "Home Wi-Fi", "Northwind Mail"], 1]); await polishShoot("list-3-pinned", { again: listView(w) }); await pin(["Atlas Card"], false);
  await choose("Northwind Mail"); await polishShoot("entry-3");
  await set('input[name="search"]', "zzz"); await showing(w.noMatches); await polishShoot("search-none"); await set('input[name="search"]', "");
  await click(`${w.showLabel(w.filterName("all"))}`); await poll("the filter menu", () => exists(".popover .menu-item")); await polishShoot("filter-menu", { again: reopen(() => click(`${w.showLabel(w.filterName("all"))}`)) });
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await poll("the menu closed", async () => !(await exists(".popover")));

  say(`polish ${polishLang}: forty-eight entries, each kind open and in its form`);
  const made48 = new Set(["Northwind Mail", "Atlas Card", "Home Wi-Fi", "Passport scan"]);
  {
    const bytes = randomBytes(40), chunk = crypto.randomUUID(), { key: dataKey } = service.vault.key();
    await service.vault.store.putChunk(chunk, await core.encrypt(dataKey, Uint8Array.from(bytes), `chunk:${chunk}`));
    const filed = polishEntry(core, "doc", "Passport scan", ++index); filed.files = [{ id: crypto.randomUUID(), name: "passport.pdf", type: "application/pdf", size: 40, chunks: [chunk] }]; await manager.entries.save(filed, 0); await wait(300);
  }
  for (let round = 0; round < 6; round++) for (const kind of polishKinds) {
    const title = POLISH_NAMES[kind][round]; if (made48.has(title) || index >= 48) continue;
    made48.add(title); await saveEntry(kind, title);
  }
  await evaluate("window.dispatchEvent(new Event('focus'))"); await poll("48 entries", async () => (await count(".erow")) === 48, 120000);
  await polishShoot("list-48");
  {
    const filterTo = async (from, to) => { await click(w.showLabel(w.filterName(from))); await poll("the filter menu", () => exists(".popover .menu-item")); await pick(w.filterName(to)); await poll("the filter", async () => (await read(".filter span")) === w.filterName(to)); };
    await pin(["Home Wi-Fi", "Atlas Card", "Build server"], true);
    plain("three pinned rows lead, then one line", [(await rowsText()).slice(0, 3).map(row => row[0]).sort(), await evaluate("[...document.querySelectorAll('.rows > *')].map(node => node.className).slice(0, 5).join('|')")], [["Atlas Card", "Build server", "Home Wi-Fi"], "erow|erow|erow|pinline|erow"]);
    await polishShoot("list-48-pinned", { again: listView(w) });
    await pin(["Office account"], true); await filterTo("all", "login");
    plain("the Logins filter leads with its favourite", [(await rowsText())[0][0], await count(".pinline")], ["Office account", 1]); await polishShoot("filter-login-pinned", { again: listView(w) });
    await filterTo("login", "favourites");
    plain("the Favourites filter has stars and no line", [await count(".erow"), await count(".erow .pin"), await count(".pinline")], [4, 4, 0]); await polishShoot("filter-favourites", { again: listView(w) });
    await filterTo("favourites", "all"); await pin(["Home Wi-Fi", "Atlas Card", "Build server", "Office account"], false); await poll("48 rows", async () => (await count(".erow")) === 48);
  }
  for (const kind of polishKinds) {
    const title = POLISH_NAMES[kind][0]; await choose(title); await polishShoot(`entry-${kind}`);
    await click(w.edit); await poll("the form", () => exists("form.formpane")); await polishShoot(`edit-${kind}`);
    if (kind === "apikey") { const reach = async () => { if (!(await exists(".iconpanel"))) { await click(w.iconLabel); await poll("the icon panel", () => exists(".iconpanel")); } }; await reach(); await polishShoot("edit-icon", { again: reach }); await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await poll("the panel closed", async () => !(await exists(".iconpanel"))); }
    if (kind === "login") { await set('input[name="title"]', `${title} 2`); await evaluate("[...document.querySelectorAll('.erow')].find(row => row.querySelector('.rname').textContent === 'Atlas Card').click()"); await showing(w.discardTitle); await polishShoot("discard"); await click(w.keepEditing, "document.querySelector('#modal')"); await gone(w.discardTitle); }
    await click(w.cancel); await poll("the form closed", async () => !(await exists("form.formpane")));
  }
  await choose("Passport scan"); await click(w.edit); await click(w.deleteEntry); await showing(w.deleteFilesTitle("Passport scan")); await polishShoot("delete-doc");
  await click(w.cancel, "document.querySelector('#modal')"); await gone(w.deleteFilesTitle("Passport scan")); await click(w.cancel);
  await polishShoot("deleted-toast", { again: async () => { await choose("Receipts"); await click(w.edit); await click(w.deleteEntry); await showing(w.deleted("Receipts"), w.undo); }, after: async () => { await click(w.undo); await poll("the row back", async () => (await count(".erow")) === 48); } }); await poll("the row back", async () => (await count(".erow")) === 48);
  await choose("Northwind Mail"); const writes = board.writes; await copyRow(w.copyField(w.fieldLabel("username"))); await poll("the copy", () => board.writes > writes); await showing(w.copied(w.fieldLabel("username"))); await polishShoot("copied-toast", { again: async () => { await choose("Northwind Mail"); const before = board.writes; await copyRow(w.copyField(w.fieldLabel("username"))); await poll("the copy", () => board.writes > before); await showing(w.copied(w.fieldLabel("username"))); } });
  await click(w.close, 'document.querySelector(".toast")');
  await choose("sprout"); await showing("DEBUG");
  // The open environment entry marks the value under 8 characters after its name, with a tooltip and an accessible name; the other rows have no mark.
  plain("the mark on DEBUG only", await evaluate(`[...document.querySelectorAll(".frow .label")].map(label => [label.textContent, !!label.querySelector(".short-mark")])`), [["DATABASE_URL", false], ["API_TOKEN", false], ["DEBUG", true]]);
  plain("the mark's name and tooltip", await evaluate(`[document.querySelector(".short-mark").getAttribute("aria-label"), document.querySelector(".short-mark").title, document.querySelector(".short-mark svg").getAttribute("width")]`), [w.shortMark, w.shortMark, "12"]);
  await polishShoot("entry-env-hidden");
  say(`polish ${polishLang}: saving an environment entry with values under 8 characters asks first`);
  const typeValue = (index, value) => evaluate(`(() => { const input = document.querySelectorAll('input[name="field-value"]')[${index}]; input.focus(); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const modalScope = "document.querySelector('#modal')";
  await click(w.edit); await poll("the form", () => exists("form.formpane"));
  await typeValue(2, "12"); await click(w.save); await showing(w.shortTitle(1), w.shortBody(["DEBUG"])); await polishShoot("short-value-one");
  await click(w.cancel, modalScope); await gone(w.shortTitle(1)); check.equal(await exists("form.formpane"), true);
  const stored = async id => (await rowOf("sprout")).entry.fields.find(field => field.id === id).value;
  plain("nothing saved after Cancel", await stored("DEBUG"), "1");
  await typeValue(1, "80"); await click(w.save); await showing(w.shortTitle(2), w.shortBody(["API_TOKEN", "DEBUG"])); await polishShoot("short-value-two");
  await click(w.cancel, modalScope); await gone(w.shortTitle(2)); check.equal(await exists("form.formpane"), true);
  // Save saves; the box ticked keeps the dialog away from then on, on this device.
  check.equal((await running.compose()).shortNotice, true);
  await click(w.save); await showing(w.shortTitle(2)); await evaluate("document.querySelector('#modal .checkbox input').click()"); await click(w.save, modalScope);
  await gone(w.shortTitle(2)); await poll("the entry saved", async () => !(await exists("form.formpane")));
  plain("Save saved both values", [await stored("API_TOKEN"), await stored("DEBUG")], ["80", "12"]);
  await poll("the choice kept", async () => (await running.compose()).shortNotice === false);
  await click(w.edit); await poll("the form", () => exists("form.formpane")); await typeValue(0, "7"); await click(w.save); await poll("saved without asking", async () => !(await exists("form.formpane")));
  check.equal(await exists("#modal .dialog"), false);
  await choose("sprout"); await showing("DATABASE_URL");
  await choose("Gate code"); await polishShoot("entry-custom-hidden");

  say(`polish ${polishLang}: the menu, settings, import and sync`);
  await click(w.menu); await poll("the menu", () => exists(".popover .menu-item")); await polishShoot("menu", { again: reopen(() => click(w.menu)) });
  // The generator of the menu, as it opens and after Copy; the window changing size closes it, so each size opens it again.
  const showGenerator = async () => { if (await exists(".popover .generator")) return; await reopen(() => click(w.menu))(); await pick(w.menuGenerator); await poll("the menu generator", () => exists(".popover .generator")); };
  await showGenerator(); await polishShoot("menu-generator", { again: showGenerator });
  await polishShoot("menu-generator-copied", { again: async () => { await showGenerator(); if (!(await text()).includes(w.clearsIn)) await click(w.copyHint, "document.querySelector('.popover')"); await showing(w.copiedShort, w.clearsIn); } });
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await poll("the generator closed", async () => !(await exists(".popover")));
  await reopen(() => click(w.menu))(); await pick(w.menuSettings); await showing(w.settingsTitle); await polishShoot("settings");
  await click(`${w.idleTitle}: ${w.idleChoice(15)}`); await poll("the idle menu", () => exists(".popover .menu-item")); await polishShoot("settings-select", { again: reopen(() => click(`${w.idleTitle}: ${w.idleChoice(15)}`)) });
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await poll("the menu closed", async () => !(await exists(".popover")));
  await click(w.hello); await showing(w.helloOnTitle); await polishShoot("hello-dialog");
  await click(w.cancel, "document.querySelector('#modal')"); await gone(w.helloOnTitle);
  await click(w.setUp); await showing(w.syncPageTitle, w.viaAccount); await polishShoot("sync-choose");
  await poll("the folder choice", () => evaluate("(() => { const radio = document.querySelector('input[type=radio][value=folder]'); if (!radio) return false; radio.click(); return true; })()")); await showing(w.folderLabel); await polishShoot("sync-folder");
  await click(w.startSync); await showing(w.folderFirst); await polishShoot("sync-folder-error");
  saved.folder = path.join(scratch, "polish-folder"); fs.mkdirSync(saved.folder, { recursive: true });
  await click(w.choose); await poll("the folder", async () => (await evaluate("document.querySelector('input[name=folder]').value")) === saved.folder); await click(w.startSync); await showing(w.lastSynced, w.turnOff); await polishShoot("sync-on");
  await click(w.turnOff); await showing(w.turnOffTitle); await polishShoot("sync-off"); await click(w.cancel, "document.querySelector('#modal')"); await gone(w.turnOffTitle);
  await click(w.backToList); await showing(w.idleTitle);
  await click(w.import); await showing(w.importTitle); await polishShoot("import");
  await click(w.backToList); await poll("settings or the list", async () => (await exists(".main .search input")) || (await text()).includes(w.idleTitle));
  if (!(await exists(".main .search input"))) await click(w.backToList);
  await listShown();

  say(`polish ${polishLang}: locked, an unlock request, a run request and a permission request`);
  await lockVault(w.lock); await showing(w.lockedTitle); await polishShoot("locked");
  await type("password", wrong); await click(w.unlock); await showing(w.lockedError); await polishShoot("locked-error");
  await click(w.useRecovery); await showing(w.recoveryUnlockTitle); await polishShoot("recovery-unlock"); await click(w.back); await showing(w.lockedTitle);
  const asker = await as("field-notes", "Field Notes"); await manager.apps.allow("field-notes"); await asker.present();
  const ticket = await asker.prompts.unlock("Open the notes"); await showing("Field Notes (field-notes)"); await polishShoot("locked-prompt");
  await click(w.cancel); await asker.prompts.wait(ticket.id);
  await wait(1100); await type("password", password); await click(w.unlock); await listShown();
  const agent = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code");
  const environment = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD", SystemRoot: process.env.SystemRoot };
  await agent.runs.submit({ project: "sprout", cwd: "C:\\Users\\alex\\code\\sprout", commands: [["npx", "prisma", "migrate", "deploy"], ["npm", "run", "db:seed"]], env: environment });
  await showing("Claude Code"); await polishShoot("run-request"); await click(w.reject); await gone("Claude Code");
  const permit = await asker.permissions.request(); await showing("Field Notes"); await polishShoot("permission-request"); await click(w.deny); await asker.prompts.wait(permit.id);
  say(`polish ${polishLang}: an API key request, eight commands, three waiting, a missing project and a long app name`);
  const lyra = await as("lyra", "Lyra", "cosmic"), apiEntry = core.newEntry("apikey"); apiEntry.title = "Synthetic service";
  apiEntry.fields = [{ id: "key", name: "Key", secret: true, value: `synthetic-${randomBytes(12).toString("hex")}` }, { id: "apps", name: "", secret: false, value: "lyra" }];
  await manager.entries.save(apiEntry, 0);
  const apiKeyId = (await lyra.keys.list()).find(row => row.label === "Synthetic service").id;
  try { await lyra.keys.read(apiKeyId); } catch {}
  await showing(w.keyAsk, "Lyra · Synthetic service"); await polishShoot("key-request"); await click(w.deny); await gone("Lyra · Synthetic service");
  const eight = Array.from({ length: 8 }, (_, i) => ["npm", "run", `task-${i + 1}`]);
  await agent.runs.submit({ project: "sprout", cwd: "C:\\Users\\alex\\code\\sprout", commands: eight, env: environment });
  await showing(w.runAsk(8), w.moreCommands(5)); await polishShoot("run-request-8");
  await click(w.moreCommands(5)); await showing("task-8"); await polishShoot("run-request-8-open"); await click(w.reject); await gone(w.runAsk(8));
  for (let n = 0; n < 3; n++) await agent.runs.submit({ project: "sprout", cwd: `C:\\Users\\alex\\code\\sprout${n}`, commands: [["npm", "run", `build-${n}`]], env: environment });
  await showing(w.queueOf(1, 3)); await polishShoot("run-request-queue");
  for (let left = 3; left > 0; left--) { await click(w.reject); await poll("a request answered", async () => running.link.snapshot().pending === left - 1); }
  await agent.runs.submit({ project: "absent", cwd: "C:\\Users\\alex\\code\\sprout", commands: [["npm", "test"]], env: environment });
  await showing(w.runMissing("absent")); await polishShoot("run-request-missing"); await click(w.reject); await gone(w.runMissing("absent"));
  const longApp = await as("northwind-sync", "Northwind Customer Records Synchronisation Service Beta"); await manager.apps.allow("northwind-sync"); await longApp.present();
  const longPermit = await longApp.permissions.request(); await showing("Northwind Customer Records Synchronisation Service Beta (northwind-sync)"); await polishShoot("permission-request-long"); await click(w.deny); await longApp.prompts.wait(longPermit.id);
  await lyra.close(); await longApp.close();
  // Last, because an update that waits cannot be undone in this run: the menu with the update row, at every size.
  await poll("the updater started", () => typeof updateEvents["update-downloaded"] === "function");
  updateEvents["update-downloaded"]({ version: "1.2.0-beta.3" }); await poll("the update dot", () => exists(".titlebar .tool.has-update"));
  await click(w.menuUpdateReady); await poll("the menu", () => exists(".popover .menu-item")); await polishShoot("menu-update", { again: reopen(() => click(w.menuUpdateReady)) });
  fs.mkdirSync(path.join(root, "build"), { recursive: true }); fs.writeFileSync(path.join(root, "build", `polish-findings-${polishLang}.json`), JSON.stringify([...new Set(polishFindings)], null, 1));
  if (process.env.VAULT_SPACING) fs.writeFileSync(path.join(root, "build", `spacing-${polishLang}.json`), JSON.stringify(spacingResults, null, 1));
  await running.stop(); await manager.close(); await service.shutdown();
  await new Promise(resolve => process.send({ checks, shots, findings: [...new Set(polishFindings)] }, resolve));
}
// ---- the request window (VAULT_SMOKE=reqwin-run, one process per language): a start for requests that nobody opens shows only the request card ------------------
// Hidden until a request arrives, then 440 wide and as tall as the card, fixed, with no screen behind it. Every state is photographed at its own size in both themes.
async function reqwinScenario({ core, startService, as }) {
  polishLang = process.env.VAULT_SMOKE_LANG; const w = words[polishLang];
  settings = { ...settings, language: polishLang, theme: "dark" };
  service = await startService({ home, prompts: { waitMs: 4000 } }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.settings.set(settings);
  await manager.create(password);
  const { createTour } = await import(pathToFileURL(path.join(root, "packages/app/dist/main/tour.js")).href); await createTour(app.getPath("userData")).dismiss();
  const asker = await as("field-notes", "Field Notes"); await manager.apps.allow("field-notes"); await asker.present();
  const agent = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code");
  const project = core.newEntry("env"); project.title = "sprout";
  project.fields = [{ id: "DATABASE_URL", name: "DATABASE_URL", secret: true, value: canary }, { id: "API_TOKEN", name: "API_TOKEN", secret: true, value: `${canary}-token` }, { id: "DEBUG", name: "DEBUG", secret: true, value: "1" }];
  await manager.entries.save(project, 0);
  const environment = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD", SystemRoot: process.env.SystemRoot };
  const folder = path.join(scratch, "sprout"); fs.mkdirSync(folder, { recursive: true });
  const submit = (commands, name = "sprout", cwd = "C:\\Users\\alex\\code\\sprout") => agent.runs.submit({ project: name, cwd, commands, env: environment });
  const pair = [["npx", "prisma", "migrate", "deploy"], ["npm", "run", "db:seed"]];
  await manager.lock();
  running = await launch(); const win = running.window;
  await poll("the page", async () => (await evaluate("document.readyState")) === "complete");
  const sized = async state => {
    await poll(`${state}: the window at the card's height`, async () => { const [width, height] = win.getContentSize(), card = await evaluate("Math.ceil(document.querySelector('.dialog.request').getBoundingClientRect().height)"); if (scaled) lastSize = [width, height, card]; return scaled ? Math.abs(width - 440) <= 4 && Math.abs(height - card - 36) <= 4 : width === 440 && height === card + 36; }).catch(error => { if (scaled) console.log("scaled size", JSON.stringify(lastSize)); throw error; });
    plain(`${state}: fixed size`, [win.isResizable(), win.isMaximizable()], [false, false]);
    plain(`${state}: only the title bar and the card`, await evaluate("[document.getElementById('screen').textContent, document.querySelectorAll('.titlebar .tool').length, document.querySelectorAll('.titlebar .wc').length]"), ["", 0, 2]);
  };
  const reqshoot = async tag => {
    await sized(tag); await frame(); await polishAudit(`reqwin-${tag}`);
    for (const mode of ["dark"]) {
      await theme(mode);
      if (process.env.VAULT_SPACING && mode === "dark") { const [width, height] = win.getContentSize(); await spacingAudit(`reqwin-${tag}`, `${width}x${height}`); }
      for (const fault of await faultsAt()) polishFindings.push(`${polishLang} reqwin-${tag} ${mode}: ${fault}`);
      await capture(`reqwin-${polishLang}-${tag}-${mode}`);
    }
    await theme("dark");
  };
  const answered = async (label, scope = "document") => { controls.length = 0; await click(label, scope); await poll("the window closes", async () => controls.includes("close")); controls.length = 0; };

  say(`request window ${polishLang}: hidden until an unlock request arrives, then 440 wide and fixed`);
  await wait(1500); plain("the window before any request", win.isVisible(), false);
  const ticket = await asker.prompts.unlock("Open the notes");
  await poll("the window to come forward", async () => win.isVisible()); await showing(w.unlockAsk, "Field Notes (field-notes) · Open the notes");
  check.equal((await running.compose()).requestWindow, true); await reqshoot("unlock");
  await answered(w.cancel); plain("the asking app is told", await asker.prompts.wait(ticket.id), { state: "cancelled" });
  await wait(1100); await manager.unlock(password); await manager.hello.enable(password); await running.link.refresh(true);

  say(`request window ${polishLang}: a run with Windows Hello, the password, waiting, expired`);
  await submit(pair); await showing(w.runAsk(2), "Claude Code · sprout"); const asked = await text();
  // The folder the commands run in heads their box, whole when it fits, and is in the tooltip.
  check.equal(asked.includes(canary), false);
  plain("the folder above the commands", await evaluate(`[document.querySelector(".runbox > .rfolder > span")?.textContent, document.querySelector(".rfolder")?.title, document.querySelector(".runbox > .rfolder + .commands") !== null]`), ["C:\\Users\\alex\\code\\sprout", "C:\\Users\\alex\\code\\sprout", true]);
  if (!scaled) plain("Reject and Approve", await evaluate(`[...document.querySelectorAll(".answers .btn")].map(node => [node.textContent.trim(), node.offsetWidth, node.offsetHeight])`), [[w.reject, 192, 56], [w.approve, 192, 56]]);
  await reqshoot("run");
  await click(w.usePassword); await showing(w.useHello); check.equal(await exists(".dialog.request input[name=password]"), true); await reqshoot("run-password"); await click(w.useHello); await showing(w.usePassword);
  await answered(w.reject);
  // A folder too long for the card loses its first folders to "…"; the last folder stays whole and nothing is cut at the edge.
  const deep = "C:\\Users\\alex\\Documents\\Projects\\clients\\northwind\\services\\billing-api";
  await submit([["npm", "test"]], "sprout", deep); await showing(w.runAsk(1), "billing-api");
  const [shownPath, fullPath, fits] = await evaluate(`(() => { const span = document.querySelector(".rfolder > span"); return [span.textContent, span.parentElement.title, span.scrollWidth <= span.clientWidth]; })()`);
  check.equal(fullPath, deep); check.equal(fits, true); check.ok(shownPath.endsWith("\\billing-api"), shownPath); check.ok(shownPath === deep || shownPath.includes("\u2026"), shownPath);
  await reqshoot("run-long-folder"); await answered(w.reject);
  await submit([["cmd.exe", "/c", "echo", "synthetic output"]], "sprout", folder); await showing(w.runAsk(1));
  hello.delay = 4000; const verified = hello.verified; await click(w.approve); await showing(w.helloBody); await reqshoot("run-hello-waiting");
  await poll("Windows Hello answered", async () => hello.verified === verified + 1, 30000); hello.delay = 0; await poll("the window closes", async () => controls.includes("close")); controls.length = 0;
  await submit(pair); await showing(w.runAsk(2));
  await evaluate(`(() => { window.__realNow = Date.now; Date.now = () => window.__realNow() + 11 * 60000; })()`);
  await setting({ language: polishLang === "en" ? "es" : "en" }); await setting({ language: polishLang }); await showing(w.expires(0)); await reqshoot("run-expired");
  await evaluate(`(() => { Date.now = window.__realNow; })()`);
  await answered(w.reject);

  say(`request window ${polishLang}: three waiting, counted and answered oldest first`);
  for (let n = 0; n < 3; n++) await submit([["npm", "run", `build-${n}`]], "sprout", `C:\\Users\\alex\\code\\sprout${n}`);
  await showing(w.queueOf(1, 3));
  // The time left is the only chip in the head; the count of waiting requests is said at the left of the footer.
  plain("the time chip alone in the head, the count in the footer", await evaluate(`[document.querySelectorAll(".rhead .rcount").length, !!document.querySelector(".rhead .rtime"), document.querySelector(".rfoot .rqueue")?.textContent]`), [1, true, w.queueOf(1, 3)]);
  await reqshoot("run-queue");
  await click(w.reject); await showing(w.queueOf(1, 2)); await click(w.reject); await poll("one waiting", async () => !(await text()).includes(w.queueOf(1, 2)) && running.link.snapshot().pending === 1);
  await answered(w.reject);

  say(`request window ${polishLang}: import, an API key, a long app name, eight commands and a missing project`);
  const permit = await asker.permissions.request(); await showing(w.permissionAsk, "Field Notes (field-notes)"); check.ok((await text()).includes(w.permissionNote)); await reqshoot("import");
  await answered(w.deny); await asker.prompts.wait(permit.id);
  const lyra = await as("lyra", "Lyra", "cosmic"), apiEntry = core.newEntry("apikey"); apiEntry.title = "Team archive";
  apiEntry.fields = [{ id: "key", name: "Key", secret: true, value: `synthetic-${randomBytes(12).toString("hex")}` }, { id: "apps", name: "", secret: false, value: "lyra" }];
  await manager.entries.save(apiEntry, 0);
  const keyId = (await lyra.keys.list()).find(row => row.label === "Team archive").id; try { await lyra.keys.read(keyId); } catch {}
  await showing(w.keyAsk, "Lyra · Team archive"); check.ok((await text()).includes(w.keyNote("Lyra"))); await reqshoot("key"); await answered(w.deny);
  const longName = "Northwind Customer Records Synchronisation Service Beta", longApp = await as("northwind-sync", longName); await manager.apps.allow("northwind-sync"); await longApp.present();
  const longPermit = await longApp.permissions.request(); await showing(`${longName} (northwind-sync)`); await reqshoot("import-long"); await answered(w.deny); await longApp.prompts.wait(longPermit.id);
  await submit(Array.from({ length: 8 }, (_, i) => ["npm", "run", `task-${i + 1}`])); await showing(w.runAsk(8), w.moreCommands(5)); plain("three commands shown", await count(".command"), 3); await reqshoot("run-8");
  await click(w.moreCommands(5)); await showing("task-8"); plain("all eight shown", await count(".command"), 8); await reqshoot("run-8-open"); await answered(w.reject);
  await submit([["npm", "test"]], "absent"); await showing(w.runMissing("absent")); await reqshoot("run-missing"); await answered(w.reject);

  say(`request window ${polishLang}: opening Vault by hand turns it into the full window with the card over it`);
  await submit(pair); await showing(w.runAsk(2));
  app.emit("second-instance", {}, [], "");
  await poll("the full window", async () => { const [width, height] = win.getContentSize(); return scaled ? Math.abs(width - 920) <= 4 && Math.abs(height - 640) <= 4 : width === 920 && height === 640; });
  plain("resizable again", [win.isResizable(), win.isMaximizable(), win.getMinimumSize()], [true, true, [360, 336]]);
  await showing(w.runAsk(2)); check.equal((await running.compose()).requestWindow, false); await poll("the list behind the card", () => exists(".main .search input"));
  check.equal(await evaluate("document.querySelector('#screen').hasAttribute('inert')"), true);
  fs.mkdirSync(path.join(root, "build"), { recursive: true });
  if (process.env.VAULT_SPACING) fs.writeFileSync(path.join(root, "build", `spacing-reqwin-${polishLang}.json`), JSON.stringify(spacingResults, null, 1));
  await lyra.close(); await longApp.close(); await agent.close(); await asker.close();
  await running.stop(); await manager.close(); await service.shutdown();
  await new Promise(resolve => process.send({ checks, shots, findings: [...new Set(polishFindings)] }, resolve));
}
async function reqwinProcesses() {
  const all = [];
  for (const language of ["en", "es"]) {
    say(`request window ${language}`);
    const result = await new Promise((resolve, reject) => {
      const child = childProcess.spawn(process.execPath, [__filename], { windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"],
        env: { ...process.env, VAULT_SMOKE: "reqwin-run", VAULT_SMOKE_LANG: language, VAULT_SMOKE_PROFILE: path.basename(scratch), VAULT_SMOKE_PASSWORD: password } });
      let report;
      child.on("message", message => { report = message; });
      child.once("error", reject);
      child.once("exit", code => code === 0 && report ? resolve(report) : reject(new Error(`request window ${language} exited with ${code}`)));
    });
    checks += result.checks; shots += result.shots; all.push(...result.findings);
  }
  console.log(`  request window findings: ${all.length}`); for (const finding of all.slice(0, 60)) console.log(`    ${finding}`);
  if (all.length) throw new Error(`The request window pass found ${all.length} faults.`);
}
// Merges the two languages' counts (the screens are the same; the Spanish text only lengthens them) into one file with a summary on top.
function spacingReport(out) {
  const languages = {}; for (const language of ["en", "es"]) for (const file of [`spacing-${language}.json`, `spacing-reqwin-${language}.json`]) { try { languages[language] = { ...languages[language], ...JSON.parse(fs.readFileSync(path.join(root, "build", file), "utf8")) }; } catch {} }
  const summary = { screens: 0, states: 0, offScaleElements: 0, fixedElements: 0, statesOffScale: 0, statesWithMoreThanThreeGaps: 0, distinctOffScaleValues: new Set(), distinctFixed: new Set() };
  for (const [language, tags] of Object.entries(languages)) for (const [tag, sizes] of Object.entries(tags)) for (const [size, result] of Object.entries(sizes)) {
    summary.states++; if (language === "en") summary.screens++;
    summary.offScaleElements += result.offScaleCount; summary.fixedElements += result.fixedCount;
    if (result.offScaleCount) summary.statesOffScale++; if (result.moreThanThreeGaps) summary.statesWithMoreThanThreeGaps++;
    for (const key of Object.keys(result.offScale)) summary.distinctOffScaleValues.add(key); for (const key of Object.keys(result.fixedNotMultipleOf4)) summary.distinctFixed.add(key);
  }
  summary.distinctOffScaleValues = [...summary.distinctOffScaleValues].sort(); summary.distinctFixed = [...summary.distinctFixed].sort();
  fs.writeFileSync(out, JSON.stringify({ rule: "2026-11-30 spacing", scale: [4, 8, 12, 16, 24, 32, 48, 64, 96], theme: "dark", sizes: SPACING_SIZES, summary, languages }, null, 1));
}
async function polishProcesses() {
  const all = [];
  for (const language of ["en", "es"]) {
    say(`polish ${language}`);
    const result = await new Promise((resolve, reject) => {
      const child = childProcess.spawn(process.execPath, [__filename], { windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"],
        env: { ...process.env, VAULT_SMOKE: "polish-run", VAULT_SMOKE_LANG: language, VAULT_SMOKE_PROFILE: path.basename(scratch), VAULT_SMOKE_PASSWORD: password } });
      let report;
      child.on("message", message => { report = message; });
      child.once("error", reject);
      child.once("exit", code => code === 0 && report ? resolve(report) : reject(new Error(`polish ${language} exited with ${code}`)));
    });
    checks += result.checks; shots += result.shots; all.push(...result.findings);
  }
  if (process.env.VAULT_SPACING && process.env.VAULT_SPACING_OUT) spacingReport(process.env.VAULT_SPACING_OUT);
  console.log(`  polish findings: ${all.length}`); for (const finding of all.slice(0, 60)) console.log(`    ${finding}`);
  if (all.length && process.env.VAULT_POLISH_SOFT !== "1") throw new Error(`The polish pass found ${all.length} faults.`);
}

async function responsiveProcesses() {
  for (const scenario of ["responsive", "responsive-relaunch"]) {
    say(scenario);
    const result = await new Promise((resolve, reject) => {
      const child = childProcess.spawn(process.execPath, [__filename], { windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"],
        env: { ...process.env, VAULT_SMOKE: scenario, VAULT_SMOKE_PROFILE: path.basename(scratch), VAULT_SMOKE_PASSWORD: password } });
      let report;
      child.on("message", message => { report = message; });
      child.once("error", reject);
      child.once("exit", code => code === 0 && report ? resolve(report) : reject(new Error(`${scenario} exited with ${code}`)));
    });
    checks += result.checks; shots += result.shots;
  }
}

/** The rows of the open menu: each one's name and its hint. */
const menuRows = () => evaluate("[...document.querySelectorAll('.popover .menu-item')].map(node => [node.querySelector('.name').textContent, node.querySelector('.hint')?.textContent ?? ''])");
/**
 * The three dots menu in one language: its rows in order, their shape, and the Updates row answering in place with the menu still open, a press while it checks doing
 * nothing, and an answer that comes after the menu closed being ignored. The hint and the name never wrap or touch.
 */
async function menuScenario(w, language) {
  const version = (await running.compose()).version.replace(/ \(build \d+\)$/, ""), escape = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))";
  check.match(version, /^\d+\.\d+\.\d+/);
  const open = async () => { await click(w.menu); await poll("the menu", () => exists(".popover .menu-item")); };
  const row = `[...document.querySelectorAll('.popover .menu-item')].find(node => node.querySelector('.name').textContent === ${JSON.stringify(w.menuUpdates)})`;
  const hint = () => evaluate(`${row}.querySelector('.hint').textContent`);
  const fits = async what => plain(`${language}: ${what} fits its row`, await evaluate(`(() => { const item = ${row}, name = item.querySelector('.name'), note = item.querySelector('.hint'), range = document.createRange(); range.selectNodeContents(name); const text = range.getBoundingClientRect(), place = note.getBoundingClientRect(), box = item.getBoundingClientRect(); return [text.right <= place.left, place.right <= box.right - 12 + 0.5, place.height < 20, name.getBoundingClientRect().height < 24, Math.round(box.height)]; })()`), [true, true, true, true, 36]);
  await open();
  plain(`${language}: the menu rows`, await menuRows(), [[w.menuGenerator, ""], [w.syncTitle, ""], [w.menuImport, ""], [w.menuSettings, ""], [w.menuUpdates, version], [w.lock, ""]]);
  plain(`${language}: the menu's shape`, await evaluate(`(() => { const items = [...document.querySelectorAll(".popover .menu-item")].map(node => node.getBoundingClientRect()); return [Math.round(document.querySelector(".popover").getBoundingClientRect().width), items.map(item => Math.round(item.height)), items.slice(1).map((item, at) => Math.round(item.top - items[at].bottom)), document.querySelectorAll(".popover .rule").length, document.querySelectorAll(".popover .line").length, document.querySelector(".popover .menu").classList.contains("flush")]; })()`),
    [264, [36, 36, 36, 36, 36, 36], [0, 0, 0, 17, 0], 1, 0, true]);
  check.equal(await evaluate(`${row}.querySelector('.hint').getAttribute('aria-live')`), "polite");
  await fits(version);
  let release; const calls = updateCheck.calls;
  updateCheck.answer = () => new Promise(done => { release = done; });
  await evaluate(`${row}.click()`); check.equal(await hint(), w.updateChecking); await fits(w.updateChecking);
  check.equal(await exists(".popover .menu-item"), true); // the menu stays open
  await evaluate(`${row}.click()`); check.equal(updateCheck.calls, calls + 1); // a press while a check runs does nothing
  release({ isUpdateAvailable: false, downloadPromise: null }); await poll("up to date", async () => (await hint()) === w.updateCurrent); await fits(w.updateCurrent);
  updateCheck.answer = () => ({ isUpdateAvailable: true, downloadPromise: Promise.resolve([]) });
  await evaluate(`${row}.click()`); await poll("downloading", async () => (await hint()) === w.updateDownloading); await fits(w.updateDownloading);
  updateCheck.answer = () => null; // the updater is inactive
  await evaluate(`${row}.click()`); await poll("no answer", async () => (await hint()) === w.updateNone); await fits(w.updateNone);
  updateCheck.answer = () => { throw new Error("offline"); };
  await evaluate(`${row}.click()`); await poll("no answer after a failure", async () => (await hint()) === w.updateNone);
  check.equal(await exists(".popover .menu-item"), true);
  // An answer that comes after the menu closed is ignored: the next menu starts from the version again.
  updateCheck.answer = () => new Promise(done => { release = done; });
  await evaluate(`${row}.click()`); check.equal(await hint(), w.updateChecking); await evaluate(escape); await poll("the menu closed", async () => !(await exists(".popover")));
  release({ isUpdateAvailable: false, downloadPromise: null }); await wait(300);
  await open(); check.equal(await hint(), version);
  updateCheck.answer = () => null;
  await evaluate(escape); await poll("the menu closed", async () => !(await exists(".popover")));
}
async function main() {
  const { connect } = await import(pathToFileURL(path.join(root, "packages", "client", "dist", "index.js")).href);
  const { startService } = await import(pathToFileURL(path.join(root, "packages", "service", "dist", "service", "src", "server.js")).href);
  const core = await import(pathToFileURL(path.join(root, "packages", "core", "dist", "index.js")).href);
  const { recoveryKit } = await import(pathToFileURL(path.join(root, "packages", "client", "dist", "index.js")).href);
  const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
  // The service runs in this process, beside the page being driven, so on a busy machine its health check can miss its second; connecting asks again.
  const as = async (id, name, kind = "app") => {
    for (let attempt = 0; ; attempt++) {
      try { return await connect({ home, app: { id, name, kind }, tokens: tokens(), heartbeatMs: 2000 }); }
      catch (error) { if (attempt >= 4) throw error; await wait(750); }
    }
  };
  fs.mkdirSync(scratch, { recursive: true });
  await learn();
  if (responsiveChild) return process.env.VAULT_SMOKE === "polish-run" ? polishScenario({ core, startService, as }) : process.env.VAULT_SMOKE === "reqwin-run" ? reqwinScenario({ core, startService, as }) : responsiveScenario({ core, startService, as });
  if (process.env.VAULT_SMOKE === "polish") {
    await polishProcesses();
    console.log(`Vault polish smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`); return;
  }
  if (process.env.VAULT_SMOKE === "responsive") {
    await responsiveProcesses();
    console.log(`Vault responsive smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`); return;
  }
  if (process.env.VAULT_SMOKE === "reqwin") {
    await reqwinProcesses();
    console.log(`Vault request window smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`); return;
  }
  if (process.env.VAULT_SMOKE === "join") return joinScenario({ connect, startService, core, tokens, as });
  if (process.env.VAULT_SMOKE === "import") {
    service = await startService({ home }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.settings.set(settings); await manager.create(password);
    running = await launch(); running.window.show(); await wait(500); for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x: 100, y: 400, button: "left", clickCount: 1 });
    await listShown(); await click("Menu"); await pick("Settings"); await showing("Lock after idle", "Set up"); await importSection(core);
    console.log(`Vault app import smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`); await running.stop(); await service.shutdown(); return;
  }

  say("starting the service and the app");
  service = await startService({ home, prompts: { waitMs: 4000 } });
  manager = await as("vault-cli", "Vault CLI", "cosmic");
  await manager.settings.set(settings);
  const entry = core.newEntry("login"); entry.title = "Northwind Mail"; entry.fields = [{ id: "username", name: "Username", secret: false, value: "alex.rivera" }, { id: "password", name: "Password", secret: true, value: canary }, { id: "website", name: "Website", secret: false, value: "https://northwind.example" }];
  const made = await core.createEnvelope(backupPassword);
  fs.writeFileSync(saved.backup, JSON.stringify({ format: "vault-backup", version: 1, envelope: made.state, sealed: await core.encryptJson(made.key, { entries: [entry], chunks: [] }, "backup") }));
  running = await launch();
  running.link.onChange(snapshot => { if (snapshot.phase !== phases.at(-1)?.[1]) phases.push([Date.now() - started, snapshot.phase, step]); });
  const problems = [];
  page().on("console-message", event => { if (event.level === "error" || event.level === "warning") problems.push(event.message); });
  page().on("render-process-gone", () => problems.push("The page process is gone."));
  page().on("did-fail-load", () => problems.push("The page failed to load."));
  await showing("Welcome to Vault", "Create a new vault", "Restore a backup");
  const asker = await as("field-notes", "Field Notes"); await manager.apps.allow("field-notes"); await asker.present();

  say("started for prompts only: hidden until a prompt arrives, then forward and kept open by a touch");
  await wait(1500); plain("the window before any prompt", running.window.isVisible(), false);
  const first = await asker.prompts.unlock("First start");
  await poll("the window to come forward", async () => running.window.isVisible());
  check.equal((await text()).includes("asks to unlock"), false);
  // A person touching the window is what keeps a start for prompts open past its 30 seconds; the idle close itself is tested in units.
  for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x: 100, y: 400, button: "left", clickCount: 1 });

  say("the window and the page are locked down");
  const win = running.window, wc = page();
  plain("the content size", win.getContentSize(), [920, 640]); plain("the minimum size", win.getMinimumSize(), [360, 336]); plain("the menu bar", win.isMenuBarVisible(), false);
  { const { screen } = require("electron"), displays = screen.getAllDisplays(); plain("the display the window is on", displays.length > 1 && screen.getDisplayMatching(win.getBounds()).id === screen.getPrimaryDisplay().id, false); }
  check.equal(wc.getURL(), "app://vault/"); check.equal(win.getTitle(), "Vault");
  check.deepEqual(await evaluate("[typeof require, typeof process, typeof module, typeof Buffer, typeof ipcRenderer, typeof window.electron]"), ["undefined", "undefined", "undefined", "undefined", "undefined", "undefined"]);
  check.deepEqual(await evaluate("Object.keys(window.vault).sort()"), ["allowImport", "allowImportWithHello", "approveRun", "approveRunWithHello", "cancelClose", "checkUpdate", "chooseBackup", "close", "confirmClose", "create", "disableHello", "dismissPrompt", "dismissTour", "enableHello", "entries", "entryAttach", "entryAttachDropped", "entryCode", "entryCopy", "entryCopyCode", "entryCopySelection", "entryDiscard", "entryDownload", "entryFavorite", "entryOpen", "entryOpenSite", "entryRemove", "entryReveal", "entrySave", "entryUndo", "finishSetup", "fitRequest", "importCancel", "importChoose", "importCommit", "importDetail", "importDropped", "importPreview", "installUpdate", "interact", "keyApprove", "keyApproveWithHello", "keyRevoke", "keyUsage", "lock", "minimize", "onState", "openVault", "printRecoverySheet", "recover", "restoreBackup", "retry", "saveRecoverySheet", "saveSettings", "setListWidth", "state", "syncAcceptance", "syncAcceptanceOpen", "syncAcceptanceWait", "syncCancel", "syncChooseFolder", "syncJoin", "syncLeave", "syncMove", "syncNow", "syncSetup", "syncSignIn", "syncSignOut", "syncStatus", "syncWait", "toggleMaximize", "unlock", "unlockWithHello"]);
  check.equal(await evaluate("Object.isFrozen(window.vault)"), true);
  check.equal(await evaluate("(() => { try { window.vault.create = () => 0; } catch {} return typeof window.vault.create; })()"), "function");
  check.equal(await evaluate("typeof window.vault.invoke"), "undefined");
  check.deepEqual(await evaluate("window.vault.create({ password: 'short' })"), { ok: false, code: "invalid" });
  check.deepEqual(await evaluate("window.vault.unlock({ password: 'x', extra: 1 })"), { ok: false, code: "invalid" });
  check.deepEqual(await evaluate("window.vault.dismissPrompt({ id: '../..' })"), { ok: false, code: "invalid" });
  check.deepEqual(await evaluate("window.vault.create(null)"), { ok: false, code: "invalid" });
  check.equal(await evaluate("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]') !== null"), true);
  check.equal(await evaluate("window.open('https://example.com') === null"), true);
  check.equal(await evaluate("fetch('https://example.com').then(() => 'reached', () => 'refused')"), "refused");
  check.equal(await evaluate("fetch('app://vault/index.html').then(() => 'reached', () => 'refused')"), "refused");
  check.equal(await evaluate("new Promise(done => { const script = document.createElement('script'); script.textContent = 'window.injected = true'; script.onerror = () => done('refused'); document.head.append(script); setTimeout(() => done(String(window.injected === true)), 100); })"), "false");
  await evaluate("location.href = 'https://example.com/'"); await wait(400);
  check.equal(wc.getURL(), "app://vault/");
  await evaluate("location.href = 'app://vault/../../package.json'"); await wait(400);
  check.equal(wc.getURL(), "app://vault/");
  check.equal(await evaluate("Promise.all([...document.fonts].map(face => face.load().then(() => face.status))).then(list => list.sort().join())"), "loaded,loaded,loaded");
  check.equal(await evaluate("document.fonts.check('600 24px \"Vault Space Grotesk\"') && document.fonts.check('14px \"Vault Inter\"') && document.fonts.check('14px \"Vault Mono\"')"), true);
  const permissionAnswer = await new Promise(done => { const timer = setTimeout(() => done("no answer"), 1500); evaluate("navigator.permissions.query({ name: 'geolocation' }).then(status => status.state)").then(state => { clearTimeout(timer); done(state); }, () => done("refused")); });
  check.ok(["denied", "refused", "no answer"].includes(permissionAnswer), permissionAnswer);
  problems.length = 0;

  say("the browser's own files are inside the vault home, in a folder of their own");
  check.equal(app.getPath("userData").toLowerCase(), path.join(home, "app").toLowerCase());
  await poll("the browser's folder", async () => fs.existsSync(path.join(home, "app")));
  check.equal(fs.existsSync(`${home}-app`), false); check.equal(fs.existsSync(path.join(scratch, "home-app")), false);

  say("welcome, in both themes and in Spanish");
  check.equal(await evaluate("window.getComputedStyle(document.body).backgroundColor"), "rgb(22, 26, 32)");
  plain("the starting choices carry no line", await count(".choice .line"), 0); await shoot("welcome");
  await setting({ language: "es" }); await showing("Bienvenido a Vault", "Crear una bóveda nueva", "Continuar"); await capture("welcome-es-dark"); await setting({ language: "en" }); await showing("Welcome to Vault");

  say("restore a backup: the screen, a wrong password, and back");
  await evaluate("document.querySelector('input[type=radio][value=restore]').click()");
  check.equal(await evaluate("document.querySelector('.choice.on .strong').textContent"), "Restore a backup");
  await click("Continue"); await showing("Choose a Vault backup and type the password it was made with.");
  await click("Restore"); await showing("Choose a backup file first.");
  await click("Choose"); await poll("the chosen file", async () => (await evaluate("document.querySelector('input[name=file]').value")) === "backup.vault");
  await type("backup-password", backupPassword); await shoot("restore");
  await type("backup-password", wrong); await click("Restore"); await showing("That backup password is not right.");
  check.equal((await manager.status()).created, false);
  await shoot("restore-error");
  await click("Back"); await showing("Welcome to Vault");

  say("create a vault: not the same, then the same");
  await evaluate("document.querySelector('input[type=radio][value=create]').click()");
  await click("Continue"); await showing("Choose a master password", "15 to 128 characters.");
  await type("password", password); await type("repeat", `${password}x`); await click("Create vault"); await showing("The two passwords are not the same.");
  check.equal((await manager.status()).created, false);
  await shoot("create-mismatch");
  await click("Back"); await click("Continue"); await type("password", "short"); await type("repeat", "short"); await click("Create vault"); await showing("Use 15 to 128 characters.");
  await type("password", password); await type("repeat", password); await shoot("create");
  await click("Create vault");
  await showing("Your recovery key", "Save recovery sheet");
  const key = await keyOnScreen();
  check.match(key, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  check.equal((await manager.status()).created, true); check.equal(await unlocked(), true);
  check.deepEqual(await asker.prompts.wait(first.id), { state: "done" });
  check.equal(await evaluate("document.querySelectorAll('.titlebar .tool').length"), 0);
  await shoot("recovery-key");

  say("closing the window over a recovery key that was not saved asks first: Go back, Escape and Close anyway");
  controls.length = 0;
  await click("Close"); await showing("Close without saving the recovery key?", "The recovery key is shown only once. Without it, a forgotten master password cannot be recovered.", "Go back", "Close anyway");
  plain("the window calls", controls, ["close-asked"]); check.equal(running.window.isDestroyed(), false); check.equal(await evaluate("document.getElementById('screen').hasAttribute('inert')"), true);
  check.equal(await evaluate("document.querySelector('#modal .dialog').getAttribute('role') + document.querySelector('#modal .dialog').getAttribute('aria-modal')"), "dialogtrue");
  check.equal((await running.compose()).closing, true);
  await shoot("close-warning", true);
  await click("Go back", "document.querySelector('#modal')"); await gone("Close without saving the recovery key?"); check.equal((await running.compose()).closing, false); check.equal(await evaluate("document.getElementById('screen').hasAttribute('inert')"), false);
  await click("Close"); await showing("Close without saving the recovery key?");
  await evaluate("document.querySelector('#modal .scrim').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await gone("Close without saving the recovery key?");
  plain("the window calls", controls, ["close-asked", "close-asked"]);
  controls.length = 0; await click("Close"); await showing("Close without saving the recovery key?"); await click("Close anyway", "document.querySelector('#modal')"); await gone("Close without saving the recovery key?");
  await poll("the close the person confirmed", async () => controls.join() === "close-asked,close");
  check.equal(await evaluate("!!document.querySelector('.keybox')"), true);

  say("the recovery sheet: saved once, never over a file, printed, and the checkbox gates Open Vault");
  await click("Save recovery sheet"); await showing("Recovery sheet saved.");
  // Saved, so the window closes without asking.
  controls.length = 0; await click("Close"); await poll("the close", async () => controls.join() === "close"); check.equal(await exists("#modal .dialog"), false); controls.length = 0;
  check.equal(fs.readFileSync(saved.kit, "utf8"), recoveryKit(key.replace(/-/g, "").match(/.{4}/g).join(" - ")));
  check.match(fs.readFileSync(saved.kit, "utf8"), /Recovery key \/ Clave de recuperación:\n[A-HJ-NP-Z2-9]{4}( - [A-HJ-NP-Z2-9]{4}){5}\n/);
  const before = fs.readFileSync(saved.kit, "utf8");
  await click("Save recovery sheet"); await showing("That file already exists. Choose another name."); check.equal(fs.readFileSync(saved.kit, "utf8"), before);
  await click("Print"); await poll("the print call", async () => saved.printed === 1);
  const pdf = await page().printToPDF({ pageSize: "A4", printBackground: true, preferCSSPageSize: true });
  fs.writeFileSync(path.join(screens, "recovery-sheet.pdf"), pdf);
  // The same page as paper shows it, for a look: the print media on screen, the A4 page clipped.
  const inspector = page().debugger; inspector.attach("1.3");
  try {
    await inspector.sendCommand("Emulation.setEmulatedMedia", { media: "print" });
    const sheet = await inspector.sendCommand("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 794, height: 1123, scale: 1 } });
    fs.writeFileSync(path.join(screens, "recovery-sheet.png"), Buffer.from(sheet.data, "base64")); shots++;
    await inspector.sendCommand("Emulation.setEmulatedMedia", { media: "" });
  } finally { inspector.detach(); }
  check.equal(pdf.subarray(0, 5).toString(), "%PDF-"); check.equal((pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length, 1);
  // The board keeps Open Vault available; the checkbox only reminds.
  check.equal(await evaluate("[...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Open Vault').disabled"), false);
  check.equal(await evaluate("!!document.querySelector('.keybox')"), true);
  await evaluate("document.querySelector('.checkbox input').click()");
  check.equal(await evaluate("[...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Open Vault').disabled"), false);
  await click("Open Vault"); await showing("Your vault is empty", "Import", "Add an entry");
  check.equal(await evaluate("!!document.querySelector('.sheet, .page')"), false);
  check.equal(await evaluate("document.querySelectorAll('.titlebar .tool').length"), 1);
  check.equal(await exists(".empty button[disabled]"), false);

  say("the tips show once after the first open, two cards, and the dismissal is kept in the app's own folder");
  await showing("Welcome to Vault", "1 of 2", "Add or import", "Add an entry with +, or bring passwords from a browser or another manager with Import.", "Copy, then it clears", "One unlock for every app", "Got it", "More");
  check.equal((await running.compose()).tour, true); check.equal(fs.existsSync(path.join(home, "app", "tour.json")), false);
  await shoot("tour", true);
  await click("More"); await showing("A few more things", "2 of 2", "Lock, in the menu, closes Vault for every app. It also locks itself when idle.", "Recovery key", "Done"); await shoot("tour-more", true);
  await click("Done"); await gone("A few more things");
  await poll("the dismissal kept", async () => fs.existsSync(path.join(home, "app", "tour.json"))); plain("the file", JSON.parse(fs.readFileSync(path.join(home, "app", "tour.json"), "utf8")), { dismissed: true });
  check.equal((await running.compose()).tour, false);
  await shoot("empty");

  say("an empty vault fills when an entry arrives from outside, and a form being typed stays");
  {
    // An entry added through the manager reaches the window only with the next refresh or a focus, which does not draw the open entry again by itself.
    const arrive = async title => { const note = core.newEntry("note"); note.title = title; note.note = "synthetic"; await manager.entries.save(note, 0); await evaluate("window.dispatchEvent(new Event('focus'))"); };
    const leave = async title => { const row = await rowOf(title); await manager.entries.remove(row.entry.id, row.version); await evaluate("window.dispatchEvent(new Event('focus'))"); };
    check.equal(await exists(".detail .empty"), true, "the empty message stands in the right pane");
    await arrive("Arrived outside"); await poll("the arrived row", async () => (await count(".erow")) === 1);
    await poll("the empty message gone from the right pane", async () => !(await exists(".detail .empty")));
    await leave("Arrived outside"); await poll("the list empty again", async () => (await count(".erow")) === 0);
    await poll("the empty message back in the right pane", () => exists(".detail .empty"));
    await addKind("Note"); await poll("the new note's form", () => exists("form.formpane")); await set('input[name="title"]', "Half typed");
    await arrive("Arrived while typing"); await poll("the row beside the form", async () => (await count(".erow")) === 1); await wait(300);
    plain("the form stays with its text", [await exists("form.formpane"), await evaluate("document.querySelector('input[name=title]')?.value")], [true, "Half typed"]);
    await click("Cancel"); await poll("the form closed", async () => !(await exists("form.formpane")));
    await leave("Arrived while typing"); await poll("the list empty once more", async () => (await count(".erow")) === 0); await poll("the empty message at the end", () => exists(".detail .empty"));
  }

  say("lock from the menu, a wrong password, the right one");
  await lockVault("Lock"); await showing("Vault is locked", "Use recovery key");
  check.equal(await unlocked(), false);
  check.equal(await evaluate("document.querySelectorAll('.titlebar .tool').length"), 0);
  check.equal(await evaluate("[...document.querySelectorAll('button')].some(item => item.textContent.trim() === 'Windows Hello')"), false);
  await shoot("locked");
  await type("password", wrong); await click("Unlock"); await showing("That password is not right. Try again or use the recovery key.");
  check.equal(await evaluate("document.querySelector('.input.error') !== null"), true); check.equal(await unlocked(), false);
  await shoot("locked-error");
  await wait(1100);
  await type("password", password); await click("Unlock"); await showing("Your vault is empty"); check.equal(await unlocked(), true);

  say("an app asks for an unlock: its name and id, its reason, Cancel, then the password");
  await manager.lock(); await running.link.refresh(); await showing("Vault is locked");
  const ticket = await asker.prompts.unlock("Open the notes");
  await showing("Field Notes (field-notes) asks to unlock Vault.", "Reason given: Open the notes");
  check.equal(await evaluate("[...document.querySelectorAll('button')].some(item => item.textContent.trim() === 'Cancel')"), true);
  await shoot("locked-prompt");
  await click("Cancel"); await gone("asks to unlock Vault"); check.deepEqual(await asker.prompts.wait(ticket.id), { state: "cancelled" });
  const again = await asker.prompts.unlock("Open the notes"); await showing("Field Notes (field-notes) asks to unlock Vault.");
  await wait(1100); await type("password", password); await click("Unlock"); await showing("Your vault is empty");
  check.deepEqual(await asker.prompts.wait(again.id), { state: "done" }); check.equal(await unlocked(), true);

  say("Windows Hello: waiting, then unlocked");
  await manager.hello.enable(password); await running.link.refresh();
  await manager.lock(); await running.link.refresh(); await showing("Vault is locked", "Windows Hello");
  await shoot("locked-hello");
  hello.delay = 6000; const verified = hello.verified;
  await click("Windows Hello"); await showing("Waiting for Windows Hello", "Confirm it is you in the Windows Security window.");
  await shoot("hello", true);
  await showing("Your vault is empty"); check.equal(hello.verified, verified + 1); check.equal(await unlocked(), true); hello.delay = 0;
  // Cancel stops waiting; the late answer of the helper still opens the vault, and the window follows it.
  await manager.lock(); await running.link.refresh(); await showing("Windows Hello");
  hello.delay = 1500; await click("Windows Hello"); await showing("Waiting for Windows Hello"); await click("Cancel"); await showing("Vault is locked");
  await showing("Your vault is empty"); hello.delay = 0;

  say("an agent asks to run commands: the request, Reject, then Approve with Windows Hello and with the password");
  const project = core.newEntry("env"); project.title = "sprout";
  project.fields = [{ id: "DATABASE_URL", name: "DATABASE_URL", secret: true, value: canary }, { id: "API_TOKEN", name: "API_TOKEN", secret: true, value: `${canary}-token` }, { id: "DEBUG", name: "DEBUG", secret: true, value: "1" }];
  await manager.entries.save(project, 0);
  const agent = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code");
  const environment = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD", SystemRoot: process.env.SystemRoot };
  const folder = path.join(scratch, "sprout"); fs.mkdirSync(folder);
  const submit = async (cwd, commands, name = "sprout") => (await agent.runs.submit({ project: name, cwd, commands, env: environment })).id;
  let id = await submit("C:\\Users\\alex\\code\\sprout", [["npx", "prisma", "migrate", "deploy"], ["npm", "run", "db:seed"]]);
  await showing("Run 2 commands", "Claude Code · sprout", "npx prisma migrate deploy", "npm run db:seed");
  const asked = await text();
  check.equal(asked.includes("under 4 characters"), false);
  check.match(asked, /(09|10):\d\d/); check.equal(asked.includes("C:\\Users\\alex\\code\\sprout"), true);
  plain("the card is 440 wide", await evaluate(`${dialog}.getBoundingClientRect().width`), 440);
  plain("Reject and Approve are 192 by 56", await evaluate(`[...${dialog}.querySelectorAll(".answers .btn")].map(node => [node.offsetWidth, node.offsetHeight])`), [[192, 56], [192, 56]]);
  check.equal(await evaluate(`!!${dialog}.querySelector("button .icon")`), true);
  check.equal(await evaluate(`${dialog}.getAttribute("role") + ${dialog}.getAttribute("aria-modal")`), "dialogtrue");
  check.equal(await evaluate("document.getElementById('screen').hasAttribute('inert')"), true);
  check.equal(asked.includes(canary), false);
  await shoot("run-request");
  await click("Use master password", dialog); await showing("Use Windows Hello"); check.equal(await exists(".dialog.request input[name=password]"), true);
  await type("password", "", dialog); await shoot("run-password");
  await click("Use Windows Hello"); await showing("Use master password");
  await click("Reject"); await gone("Claude Code ·"); check.equal((await agent.runs.get(id)).status, "rejected");
  check.equal(await evaluate("document.getElementById('screen').hasAttribute('inert')"), false);
  // Approve with Windows Hello: the commands run with the project's values and print them masked.
  id = await submit(folder, [["cmd.exe", "/c", "echo", "synthetic output"], ["cmd.exe", "/c", "echo %DATABASE_URL%"]]);
  await showing("Run 2 commands", "synthetic output"); const verifiedRun = hello.verified;
  await click("Approve", dialog);
  let progress = await poll("the run to finish", async () => { const now = await agent.runs.get(id); return ["done", "failed"].includes(now.status) ? now : undefined; });
  check.equal(progress.status, "done"); check.equal(hello.verified, verifiedRun + 1);
  const printed = progress.chunks.map(chunk => chunk.text).join("");
  check.ok(printed.includes("synthetic output")); check.equal(printed.includes(canary), false); check.ok(printed.includes("*"));
  await gone("Claude Code ·");
  // Approve with the master password.
  id = await submit(folder, [["cmd.exe", "/c", "echo", "second output"]]);
  await showing("Run 1 command"); check.deepEqual(await evaluate(`${dialog}.querySelector(".rwho").textContent`), "Claude Code · sprout");
  await click("Use master password", dialog); await type("password", wrong, dialog); await click("Approve", dialog); await showing("That password is not right.");
  check.equal((await agent.runs.get(id)).status, "pending");
  await wait(1100); await type("password", password, dialog); await click("Approve", dialog);
  progress = await poll("the second run to finish", async () => { const now = await agent.runs.get(id); return ["done", "failed"].includes(now.status) ? now : undefined; });
  check.equal(progress.status, "done"); check.ok(progress.chunks.map(chunk => chunk.text).join("").includes("second output"));
  await gone("Claude Code ·");
  // A project that is not in Vault is said so before anything is approved.
  id = await submit(folder, [["cmd.exe", "/c", "echo", "x"]], "absent");
  await showing('"absent" is not in Vault, so approving fails.'); await click("Reject"); await gone("Claude Code ·");

  say("an app asks to import passwords: Deny, then Allow with Windows Hello and with the password");
  const permit = await asker.permissions.request();
  await showing("Import passwords", "Field Notes (field-notes)");
  check.ok((await text()).includes("It can add passwords until its access is revoked."));
  await shoot("permission-request");
  await click("Use master password", dialog); await showing("Use Windows Hello"); await shoot("permission-password");
  await click("Deny"); await gone("Field Notes (field-notes)"); check.deepEqual(await asker.prompts.wait(permit.id), { state: "cancelled" }); check.deepEqual((await asker.apps.self()).permissions, []);
  const second = await asker.permissions.request(); await showing("Import passwords", "Field Notes (field-notes)");
  const verifiedPermit = hello.verified; await click("Allow", dialog);
  await gone("Field Notes (field-notes)"); check.deepEqual((await asker.apps.self()).permissions, ["import"]); check.equal(hello.verified, verifiedPermit + 1); check.deepEqual(await asker.prompts.wait(second.id), { state: "done" });
  const other = await as("other-app", "Other App"); await manager.apps.allow("other-app"); await other.present();
  await other.permissions.request(); await showing("Import passwords", "Other App (other-app)");
  await click("Use master password", dialog); await type("password", wrong, dialog); await click("Allow", dialog); await showing("That password is not right.");
  check.deepEqual((await other.apps.self()).permissions, []);
  await wait(1100); await type("password", password, dialog); await click("Allow", dialog); await gone("Other App (other-app)"); check.deepEqual((await other.apps.self()).permissions, ["import"]);

  say("the recovery key replaces the master password, then the new key is shown");
  await manager.lock(); await running.link.refresh(); await showing("Vault is locked");
  await click("Use recovery key"); await showing("Use the recovery key", "New master password", "Windows Hello turns off and a new recovery key replaces this one.");
  await type("recovery", key); await type("new-password", changed); await type("repeat", changed); await shoot("recovery-unlock");
  await type("repeat", `${changed}x`); await click("Unlock"); await showing("The two passwords are not the same.");
  await type("repeat", changed);
  await type("recovery", "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF"); await click("Unlock"); await showing("That recovery key is not right.");
  await wait(1100); await type("recovery", key); await click("Unlock");
  await showing("Your recovery key"); const renewed = await keyOnScreen(); check.notEqual(renewed, key); check.equal(await unlocked(), true);
  say("a recovery key that was only printed counts as safe: closing asks until then");
  controls.length = 0; await click("Close"); await showing("Close without saving the recovery key?"); plain("the window calls", controls, ["close-asked"]);
  await click("Go back", "document.querySelector('#modal')"); await gone("Close without saving the recovery key?");
  const printsBefore = saved.printed; await click("Print"); await poll("the second print call", async () => saved.printed === printsBefore + 1);
  controls.length = 0; await click("Close"); await poll("the close", async () => controls.join() === "close"); check.equal(await exists("#modal .dialog"), false); controls.length = 0;
  await evaluate("document.querySelector('.checkbox input').click()"); await click("Open Vault"); await listShown();
  check.equal(fs.existsSync(path.join(home, "secrets", "hello.json")), false);
  await manager.lock(); await running.link.refresh(); await showing("Vault is locked");
  check.equal(await evaluate("[...document.querySelectorAll('button')].some(item => item.textContent.trim() === 'Windows Hello')"), false);
  await wait(1100); await type("password", password, undefined); await click("Unlock"); await showing("That password is not right.");
  await wait(1100); await type("password", changed); await click("Unlock"); await listShown();

  say("the vault is open on its list: the agent's project is there, and nothing a window is sent holds a secret value");
  const { totp } = await import(pathToFileURL(path.join(root, "packages", "app", "dist", "main", "totp.js")).href);
  const ids = () => evaluate("[...document.querySelectorAll('.erow')].map(row => row.dataset.id)");
  await poll("the project in the list", async () => (await count(".erow")) === 1);
  plain("the first row", await rowsText(), [["sprout", "Environment, 3 values"]]);
  check.equal(await entryNow(), "sprout"); check.equal((await text()).includes(canary), false);
  {
    const wire = await evaluate("Promise.all([window.vault.entries(), window.vault.entryOpen({ id: document.querySelector('.erow').dataset.id })]).then(JSON.stringify)");
    check.equal(wire.includes(canary), false); check.equal(wire.includes(`${canary}-token`), false); check.equal(wire.includes("DATABASE_URL"), true);
  }
  // Every value below is synthetic; none may ever reach a list or an open entry.
  const loginName = "alex.rivera", cardNumber = `4111-${randomBytes(6).toString("hex")}`, cardCode = `cvc${randomBytes(3).toString("hex")}`, keyText = `-----BEGIN SYNTHETIC KEY-----\n${randomBytes(24).toString("hex")}\n-----END SYNTHETIC KEY-----`;
  const passphrase = `phrase-${randomBytes(8).toString("hex")}`, envValue = `env-${randomBytes(9).toString("hex")}`, spare = `spare-${randomBytes(6).toString("hex")}`, gate = `gate-${randomBytes(4).toString("hex")}`;
  const leaseNote = `lease-note-${randomBytes(6).toString("hex")}`, wifiText = `wifi-${randomBytes(8).toString("hex")}`, totpKey = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

  say("the kinds menu offers the eight kinds, each with what it is for");
  await click("Add an entry");
  await showing("Login", "Card", "Document", "Note", "Key", "API key", "Environment", "Custom");
  // An option is its name alone: the Add menu carries no line under any kind.
  check.equal(await count(".popover .menu-item .line"), 0);
  check.equal(await count(".popover .menu-item"), 8); await shoot("add-open", true);

  say("a login: the generator's length and switches, then Save");
  await pick("Login"); await showing("New login", "Name", "Username", "Password", "Website", "One-time code key");
  check.equal(await exists(".popover"), false);
  await set('input[name="title"]', "Northwind Mail"); await set('input[name="username"]', loginName);
  await shoot("add-login", true);
  await click("Generate a password"); await poll("the generator", () => exists(".generator"));
  const previewNow = () => read(".generator .preview");
  check.match(await previewNow(), /^[A-Za-z0-9!@#$%^&*\-_=+?]{20}$/); check.equal(await read(".generator .strong:not(.label)") !== null, true);
  await shoot("generator", true);
  await press(".generator .checkbox", "Symbols"); check.match(await previewNow(), /^[A-Za-z0-9]{20}$/);
  await press(".generator .checkbox", "Numbers"); check.match(await previewNow(), /^[A-Za-z]{20}$/);
  await press(".generator .checkbox", "Uppercase"); check.match(await previewNow(), /^[a-z]{20}$/);
  await set(".generator .slider", "12"); check.match(await previewNow(), /^[a-z]{12}$/); check.equal(await evaluate("[...document.querySelectorAll('.generator .strong')].some(node => node.textContent === '12')"), true);
  await press(".generator .checkbox", "Symbols"); await press(".generator .checkbox", "Numbers"); await press(".generator .checkbox", "Uppercase"); await set(".generator .slider", "30");
  const previous = await previewNow(); check.match(previous, /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$%^&*\-_=+?])[A-Za-z0-9!@#$%^&*\-_=+?]{30}$/);
  await click("Make another"); check.notEqual(await previewNow(), previous);
  const generated = await previewNow(); await click("Use this password"); await poll("the generator to close", async () => !(await exists(".generator")));
  check.equal(await evaluate("document.querySelector('input[name=password]').value"), generated); check.equal(await evaluate("document.querySelector('input[name=password]').type"), "text");
  await set('input[name="website"]', "https://northwind.example"); await set('input[name="totp"]', totpKey);
  await click("Save"); await poll("the new login", async () => (await entryNow()) === "Northwind Mail");
  {
    const row = await rowOf("Northwind Mail");
    plain("the login's fields", row.entry.fields.map(field => [field.id, field.secret, field.value]), [["username", false, loginName], ["password", true, generated], ["website", false, "https://northwind.example"]]);
    plain("the login's key", [row.entry.totp, row.entry.kind, row.version, row.entry.favorite], [totpKey, "login", 1, false]);
  }

  say("a card, a document, a note, a key, an environment and a custom entry");
  await addKind("Card"); await showing("New card", "Cardholder", "Number", "Expires", "Security code");
  await set('input[name="title"]', "Atlas Card"); await set('input[name="holder"]', "A. Rivera"); await set('input[name="number"]', cardNumber); await set('input[name="expiry"]', "09/29"); await set('input[name="securityCode"]', cardCode);
  await shoot("add-card", true); await click("Save"); await poll("the card", async () => (await entryNow()) === "Atlas Card");
  plain("the card's fields", (await rowOf("Atlas Card")).entry.fields.map(field => [field.id, field.secret, field.value]), [["holder", false, "A. Rivera"], ["number", true, cardNumber], ["expiry", false, "09/29"], ["securityCode", true, cardCode]]);

  say("an entry's own icon: a glyph, a colour, any colour, a picture and the letter again");
  {
    const stored = async () => (await rowOf("Atlas Card")).entry.icon, look = selector => evaluate(`(() => { const node = document.querySelector('${selector} .tile'); return [getComputedStyle(node).color, !!node.querySelector("svg"), !!node.querySelector("canvas"), node.textContent]; })()`);
    const saveIcon = async () => { await click("Save"); await poll("the form closed", async () => !(await exists("form.formpane"))); }, openIcons = async () => { await click("Edit"); await poll("the form", () => exists("form.formpane")); await click("Icon"); await poll("the icon panel", () => exists(".iconpanel")); };
    plain("the letter at first", [await stored(), (await look(".erow.on")).slice(1)], [undefined, [false, false, "A"]]);
    await openIcons(); plain("the panel", [await count(".glyphs .ib"), await count(".dots .dot"), await evaluate("document.activeElement.getAttribute('aria-label')"), await evaluate("document.querySelector('.dots').lastElementChild.type")], [24, 9, "Globe", "color"]);
    await focused(async () => { for (const keyCode of ["Right", "Down"]) for (const type of ["keyDown", "keyUp"]) page().sendInputEvent({ type, keyCode }); await poll("the arrow keys in the grid", async () => (await evaluate("document.activeElement.getAttribute('aria-label')")) === "Code"); });
    // Giving the focus back closes the panel, as leaving the window does.
    await wait(300); if (!(await exists(".iconpanel"))) { await click("Icon"); await poll("the icon panel again", () => exists(".iconpanel")); }
    await click("Card", "document.querySelector('.glyphs')"); await click("Green"); plain("the choice shows before it is saved", [await look(".pickicon"), await stored()], [["rgb(134, 194, 144)", true, false, ""], undefined]);
    await shoot("icon-panel", true); await click("Cancel"); await poll("the form closed", async () => !(await exists("form.formpane"))); check.equal(await stored(), undefined);
    await openIcons(); await click("Card", "document.querySelector('.glyphs')"); await click("Green"); await saveIcon();
    await poll("the saved icon in the list", async () => (await look(".erow.on"))[1]); plain("the saved icon", [await stored(), await look(".erow.on"), await look(".entry .head")], ["glyph:creditCard:#86c290", ["rgb(134, 194, 144)", true, false, ""], ["rgb(134, 194, 144)", true, false, ""]]);
    // The last colour is any colour; a window that loses the focus to the colour picker keeps the panel, and loses it otherwise.
    await openIcons(); await evaluate("(() => { const own = document.querySelector('.dot.own'); own.focus(); window.dispatchEvent(new Event('blur')); own.value = '#3366cc'; own.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    plain("the panel stays for its colour picker", [await exists(".iconpanel"), await evaluate("document.querySelector('.dot.own').classList.contains('on')")], [true, true]); await shoot("icon-own-colour", true);
    await evaluate("(() => { document.querySelector('.glyphs [tabindex=\"0\"]').focus(); window.dispatchEvent(new Event('blur')); return true; })()"); check.equal(await exists(".iconpanel"), false); await saveIcon(); check.equal(await stored(), "glyph:creditCard:#3366cc");
    // A picture is read in the window: a wide one keeps its middle, and a file that is no picture is refused and changes nothing.
    const give = make => evaluate(`(async () => { const input = document.querySelector('input[name="icon-file"]'), file = await (${make})(), data = new DataTransfer(); data.items.add(file); input.files = data.files; input.dispatchEvent(new Event("change")); return true; })()`);
    await click("Edit"); await poll("the form", () => exists("form.formpane")); await give("async () => new File(['not a picture'], 'a.png', { type: 'image/png' })"); await showing("That image cannot be used."); plain("the icon is as it was", (await look(".pickicon")).slice(1), [true, false, ""]);
    await give("async () => { const c = document.createElement('canvas'); c.width = 900; c.height = 300; const x = c.getContext('2d'); x.fillStyle = '#ff0000'; x.fillRect(0, 0, 900, 300); x.fillStyle = '#00ff00'; x.fillRect(300, 0, 300, 300); return new File([await new Promise(done => c.toBlob(done))], 'a.png', { type: 'image/png' }); }");
    await poll("the picture", async () => (await look(".pickicon"))[2]); check.equal(await exists("form.formpane .notice.error"), false); await saveIcon(); check.match(await stored(), /^image:UklGR/);
    const pixels = selector => evaluate(`(() => { const canvas = document.querySelector('${selector} canvas'); if (!canvas) return null; const copy = Object.assign(document.createElement("canvas"), { width: 96, height: 96 }).getContext("2d", { willReadFrequently: true }); copy.drawImage(canvas, 0, 0); const at = (x, y) => [...copy.getImageData(x, y, 1, 1).data].map(value => value > 127 ? 1 : 0).join(""); return [at(6, 48), at(48, 48), at(90, 48)]; })()`);
    await poll("the picture's middle in the list", async () => String(await pixels(".erow.on")) === "0101,0101,0101"); await lockVault("Lock"); await showing("Vault is locked"); await type("password", changed); await click("Unlock"); await listShown(); await choose("Atlas Card"); await poll("the picture after a lock", async () => String(await pixels(".entry .head")) === "0101,0101,0101");
    await openIcons(); await click("Letter"); await saveIcon(); plain("the letter again", [await stored(), (await look(".erow.on")).slice(1)], [undefined, [false, false, "A"]]);
    // These steps use up most of the minute's calls; the ones that follow start in the next minute.
    await wait(61000);
  }

  await addKind("Document"); await showing("New document", "Note"); await set('input[name="title"]', "Lease contract"); await set('textarea[name="note"]', leaseNote);
  await showing("Drop a file here or choose one", "Kept encrypted inside Vault");
  plain("the file zone", await evaluate("(() => { const zone = document.querySelector('.dropzone'); return [zone.tagName, getComputedStyle(zone).height, getComputedStyle(zone).cursor]; })()"), ["BUTTON", "120px", "pointer"]);
  const attachmentBytes = randomBytes(4097); fs.writeFileSync(saved.attachment, attachmentBytes);
  await evaluate("document.querySelector('.dropzone').click()"); await showing("synthetic.keystore", "4 KB");
  await shoot("add-document", true); await click("Save"); await poll("the document", async () => (await entryNow()) === "Lease contract");
  check.equal((await rowOf("Lease contract")).entry.files.length, 1); await showing("synthetic.keystore", "4 KB");
  await lockVault("Lock"); await showing("Vault is locked"); await type("password", changed); await click("Unlock"); await listShown(); await choose("Lease contract");
  await click("Save synthetic.keystore"); await poll("the downloaded file", () => fs.existsSync(saved.download)); await showing("File saved");
  const downloadedFile = fs.readFileSync(saved.download); check.equal(createHash("sha256").update(downloadedFile).digest("hex") === createHash("sha256").update(attachmentBytes).digest("hex"), true); attachmentBytes.fill(0); downloadedFile.fill(0);
  await click("Edit"); await click("Remove synthetic.keystore"); check.equal(await count(".filelist .frow"), 0); await click("Save"); await poll("the document without files", async () => (await entryNow()) === "Lease contract" && (await rowOf("Lease contract")).entry.files.length === 0);
  plain("the document", [(await rowOf("Lease contract")).entry.kind, (await rowOf("Lease contract")).entry.note, (await rowOf("Lease contract")).entry.fields, (await rowOf("Lease contract")).entry.files], ["doc", leaseNote, [], []]);

  say("attachments dropped for real: disk-backed files at chunk boundaries and the 20 MB limit, saved back unchanged");
  // A drop carries files from disk; DOM.setFileInputFiles gives the page such files, and the drop goes through the preload's path lookup like a real one.
  const dropFile = async file => {
    await evaluate("(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'smoke-drop'; input.style.display = 'none'; document.body.append(input); return true; })()");
    const inspector = page().debugger; inspector.attach("1.3");
    try { const { root } = await inspector.sendCommand("DOM.getDocument", {}); const { nodeId } = await inspector.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "#smoke-drop" }); await inspector.sendCommand("DOM.setFileInputFiles", { nodeId, files: [file] }); }
    finally { inspector.detach(); }
    await evaluate("(() => { const input = document.getElementById('smoke-drop'), data = new DataTransfer(); data.items.add(input.files[0]); const zone = document.querySelector('.dropzone'); zone.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true })); zone.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })); input.remove(); return true; })()");
  };
  const limit = 20 * 1024 * 1024, drops = [[32768, "32 KB"], [32769, "32 KB"], [limit, "20.0 MB"]].map(([size, shown]) => ({ size, shown, name: `drop-${size}.bin`, bytes: randomBytes(size) }));
  await click("Edit");
  for (const drop of drops) { const file = path.join(scratch, drop.name); fs.writeFileSync(file, drop.bytes); await dropFile(file); await showing(drop.name, drop.shown); }
  { const tooLarge = path.join(scratch, "drop-too-large.bin"); fs.writeFileSync(tooLarge, Buffer.alloc(limit + 1)); await dropFile(tooLarge); await showing("The file is larger than 20 MB"); fs.rmSync(tooLarge); }
  check.equal(await count(".filelist .frow"), 3); await click("Save");
  await poll("the three dropped files", async () => (await rowOf("Lease contract")).entry.files.length === 3, 90000);
  plain("the stored sizes", (await rowOf("Lease contract")).entry.files.map(file => [file.name, file.size, file.chunks.length]), drops.map(drop => [drop.name, drop.size, Math.ceil(drop.size / 32768)]));
  await choose("Lease contract");
  for (const drop of drops) {
    fs.rmSync(saved.download, { force: true }); await click(`Save ${drop.name}`); await poll(`${drop.name} saved`, () => fs.existsSync(saved.download));
    const back = fs.readFileSync(saved.download); check.equal(createHash("sha256").update(back).digest("hex") === createHash("sha256").update(drop.bytes).digest("hex"), true); back.fill(0); drop.bytes.fill(0);
  }
  await click("Edit"); for (const drop of drops) await click(`Remove ${drop.name}`); await click("Save");
  await poll("the document emptied again", async () => (await rowOf("Lease contract")).entry.files.length === 0); await gone("Kept encrypted inside Vault");

  await addKind("Note"); await showing("New note", "Text"); await set('input[name="title"]', "Home Wi-Fi"); await set('textarea[name="note"]', wifiText);
  await shoot("add-note", true); await click("Save"); await poll("the note", async () => (await entryNow()) === "Home Wi-Fi");
  plain("the note", [(await rowOf("Home Wi-Fi")).entry.kind, (await rowOf("Home Wi-Fi")).entry.note], ["note", wifiText]);

  await addKind("Key"); await showing("New key", "Key", "Passphrase"); await set('input[name="title"]', "Build server"); await set('textarea[name="key"]', keyText); await set('input[name="passphrase"]', passphrase);
  await shoot("add-key", true); await click("Save"); await poll("the key", async () => (await entryNow()) === "Build server");
  plain("the key's fields", (await rowOf("Build server")).entry.fields.map(field => [field.id, field.secret, field.value]), [["key", true, keyText], ["passphrase", true, passphrase]]);

  // A project name that is taken is said under its field, and a variable's name must be one.
  await addKind("Environment"); await showing("New environment", "The name a run asks for: vault run --project sprout.", "Values");
  await set('input[name="title"]', "sprout"); await set('input[name="field-name"]', "API_URL", 0); await set('input[name="field-value"]', envValue, 0); await click("Save");
  await showing("There is already an environment named sprout."); check.equal(await evaluate("document.querySelector('.input.error') !== null"), true);
  await set('input[name="title"]', "forge"); await press(".small", "Add value"); await poll("the second value", async () => (await count('input[name="field-name"]')) === 2);
  await set('input[name="field-name"]', "bad-name", 1); await set('input[name="field-value"]', envValue, 1); await shoot("add-env", true); await click("Save"); await showing("bad-name is not a valid name.");
  await set('input[name="field-name"]', "API_URL", 1); await click("Save"); await showing("API_URL appears twice.");
  await set('input[name="field-name"]', "API_TOKEN", 1); await click("Save"); await poll("the environment", async () => (await entryNow()) === "forge");
  plain("the environment's fields", (await rowOf("forge")).entry.fields.map(field => [field.id, field.secret, field.value]), [["API_URL", true, envValue], ["API_TOKEN", true, envValue]]);

  await addKind("Custom"); await showing("New custom entry", "Fields"); await set('input[name="title"]', "Gate code");
  await set('input[name="field-name"]', "Code", 0); await set('input[name="field-value"]', gate, 0); await click("Hidden"); await poll("the field shown", async () => (await evaluate("document.querySelector('input[name=field-value]').type")) === "text");
  await press(".small", "Add field"); await poll("the second field", async () => (await count('input[name="field-name"]')) === 2);
  await set('input[name="field-name"]', "Spare", 1); await set('input[name="field-value"]', spare, 1); await shoot("add-custom", true); await click("Save"); await poll("the custom entry", async () => (await entryNow()) === "Gate code");
  plain("the custom fields", (await rowOf("Gate code")).entry.fields.map(field => [field.name, field.secret, field.value]), [["Code", false, gate], ["Spare", true, spare]]);

  say("the list has one row for each, newest first, and no secret value has crossed to the window");
  plain("the rows", await rowsText(), [["Gate code", "Custom, 2 fields"], ["forge", "Environment, 2 values"], ["Build server", "Key"], ["Home Wi-Fi", "Note"], ["Lease contract", "Document"], ["Atlas Card", "Card, A. Rivera"], ["Northwind Mail", loginName], ["sprout", "Environment, 3 values"]]);
  {
    const wire = await evaluate(`(async () => { const list = await window.vault.entries(); if (!list.ok) throw new Error("entries " + list.code); const opened = await Promise.all(list.entries.map(item => window.vault.entryOpen({ id: item.id }))); return JSON.stringify([list, opened]); })()`);
    for (const hidden of [generated, cardNumber, cardCode, keyText, passphrase, envValue, spare, leaseNote, wifiText, totpKey, canary, `${canary}-token`]) check.equal(wire.includes(hidden), false);
    for (const shown of [loginName, gate, "A. Rivera", "https://northwind.example"]) check.equal(wire.includes(shown), true);
    const page = await evaluate("document.documentElement.outerHTML + document.body.innerText"); for (const hidden of [generated, cardNumber, keyText, envValue, spare]) check.equal(page.includes(hidden), false);
  }

  say("search shows results as they are typed, over names, usernames and websites");
  await set('input[name="search"]', "northwind"); plain("the results", await rowsText(), [["Northwind Mail", loginName]]);
  check.equal(await read(".filter span"), "Results"); check.equal(await read(".filterrow .count"), "1"); check.equal(await evaluate("document.querySelector('.search .clear').hidden"), false);
  await shoot("search", true);
  await set('input[name="search"]', "ALEX.rivera"); check.equal(await count(".erow"), 1); await set('input[name="search"]', "northwind.example"); check.equal(await count(".erow"), 1);
  await set('input[name="search"]', "a. riv"); check.equal(await count(".erow"), 1); await set('input[name="search"]', "zzz"); check.equal(await count(".erow"), 0); await showing("No entries match.");
  await click("Clear the search"); check.equal(await evaluate("document.querySelector('input[name=search]').value"), ""); check.equal(await count(".erow"), 8); check.equal(await read(".filter span"), "All entries");

  say("the search and Add row keeps its gutters, at the smallest and a larger window, in both languages, with Clear, focus, hover and the Add menu");
  {
    const win = running.window, wc = page(), field = 'input[name="search"]';
    // The window is never given the keyboard or the mouse here, so the page is told to act as if it had the focus: a ring and a hover shade only show on a page that does.
    const inspector = wc.debugger, move = async (x, y) => { await inspector.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); await frame(); };
    const tab = async () => { for (const type of ["keyDown", "keyUp"]) wc.sendInputEvent({ type, keyCode: "Tab" }); await frame(); };
    const middle = selector => evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`);
    // The list follows the window through a resize observer, one frame after the page is told its new size, so a measurement waits for that frame.
    const sized = async (width, height) => { win.setContentSize(width, height); await poll(`the window at ${width} by ${height}`, async () => (await evaluate("innerWidth + 'x' + innerHeight")) === `${width}x${height}`); await frame(); };
    // A list drawn again for a language reads its entries once more and closes any menu while it paints, so a menu is opened only after that. The call below is answered after the one the list made.
    const settled = async () => { await evaluate("window.vault.entries().then(() => true)"); await frame(); };
    win.setContentSize(300, 300); await wait(300); plain("the smallest size", win.getContentSize(), [360, 336]);
    inspector.attach("1.3");
    try {
      await inspector.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
      for (const language of ["en", "es"]) {
        if (language === "es") { await setting({ language: "es" }); await settled(); }
        for (const [width, height] of [[920, 640], [1280, 800]]) {
          const tag = `${language} ${width} by ${height}`, name = `searchrow-${language}-${width}`, smallest = width === 920;
          await sized(width, height); await set(field, "");
          await expectRow(`${tag}, empty search`, { open: "false" }); await capture(`${name}-empty`);
          await set(field, "north"); await expectRow(`${tag}, typed text with Clear`); await capture(`${name}-typed`);
          if (smallest) { await set(field, "northwind ".repeat(9)); await expectRow(`${tag}, long text with Clear`); await capture(`${name}-long`); }
          // Keyboard: the field, then Clear, then Add with its ring, which has to fit inside the right gutter.
          await evaluate(`document.querySelector(${JSON.stringify(field)}).focus()`); await expectRow(`${tag}, field focus`, { focus: "search" });
          await tab(); await expectRow(`${tag}, Clear focus`, { focus: "clear" });
          await tab(); { const now = await expectRow(`${tag}, Add focus`, { focus: "add" }); check.ok(now.ring > 0 && now.ring < now.right, `${tag}: the focus ring (${now.ring} px) fits the ${now.right} px gutter`); }
          if (smallest) await capture(`${name}-focus`);
          await set(field, ""); await evaluate(`document.querySelector(${JSON.stringify(field)}).focus()`); await tab();
          { const now = await expectRow(`${tag}, Add focus without Clear`, { focus: "add" }); check.ok(now.ring > 0 && now.ring < now.right, `${tag}: the focus ring fits the gutter`); }
          await evaluate("document.activeElement.blur()");
          // Mouse: the button takes its hover shade and keeps its place.
          const resting = (await rowBounds()).shade; await set(field, "north");
          await move(...await middle(".add")); await poll("the hover", () => evaluate("document.querySelector('.add').matches(':hover')")); { const now = await expectRow(`${tag}, hover`, { hover: true }); check.notEqual(now.shade, resting); }
          if (smallest) await capture(`${name}-hover`);
          await move(width - 20, height - 20); await poll("the hover to end", async () => !(await evaluate("document.querySelector('.add').matches(':hover')")));
          // The Add menu opens under the button, the seven kinds inside the window, with and without Clear, and Escape gives the focus back.
          for (const typed of ["north", ""]) {
            await set(field, typed); await evaluate("document.querySelector('.add').click()"); await poll("the Add menu", () => exists(".popover .menu-item"));
            await expectRow(`${tag}, Add menu open${typed ? " with Clear" : ""}`, { open: "true" });
            plain(`${tag}: the Add menu`, await evaluate(`(() => { const box = document.querySelector(".popover").getBoundingClientRect(), add = document.querySelector(".add").getBoundingClientRect(); return { left: Math.round((box.left - add.left) * 100) / 100, below: Math.round((box.top - add.bottom) * 100) / 100, width: box.width, inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, items: document.querySelectorAll(".popover .menu-item").length }; })()`),
              { left: 0, below: 8, width: 220, inside: true, items: 8 });
            if (typed || !smallest) await capture(`${name}-menu${typed ? "" : "-empty"}`);
            await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await poll("the Add menu to close", async () => !(await exists(".popover")));
            await expectRow(`${tag}, Add menu closed`, { open: "false", focus: "add" });
          }
          await evaluate("document.activeElement.blur()");
        }
        await set(field, "");
      }
    } finally { inspector.detach(); }
    await sized(920, 640); await setting({ language: "en" }); await showing("All entries"); await settled();
  }

  say("the kind filter shows its counts, favourites first");
  await click("Show: All entries"); await poll("the filter menu", () => exists(".popover .menu-item"));
  plain("the filter lines", await evaluate("[...document.querySelectorAll('.popover .menu-item')].map(node => [node.querySelector('.name').textContent, node.querySelector('.hint').textContent, node.getAttribute('aria-checked')])"),
    [["All entries", "8", "true"], ["Favourites", "0", "false"], ["Logins", "1", "false"], ["Cards", "1", "false"], ["Documents", "1", "false"], ["Notes", "1", "false"], ["Keys", "1", "false"], ["API keys", "0", "false"], ["Environment", "2", "false"], ["Custom", "1", "false"]]);
  await shoot("filter-open", true); await pick("Environment"); plain("the environments", (await rowsText()).map(row => row[0]), ["forge", "sprout"]); check.equal(await read(".filter span"), "Environment"); check.equal(await read(".filterrow .count"), "2");
  await click("Show: Environment"); await pick("Logins"); plain("the logins", (await rowsText()).map(row => row[0]), ["Northwind Mail"]);
  await choose("Northwind Mail"); await click("Add to favourites"); await settle("the favourite", async () => (await rowOf("Northwind Mail")).entry.favorite === true);
  // The service saves the favourite before the open entry is drawn again, so the button is waited for.
  await poll("the favourite button", async () => (await evaluate("document.querySelector('.entry .head .ib').getAttribute('aria-pressed')")) === "true"); check.equal(await evaluate("document.querySelector('.entry .head .ib').getAttribute('aria-label')"), "Remove from favourites");
  await click("Show: Logins"); check.equal(await evaluate("[...document.querySelectorAll('.popover .menu-item')].find(node => node.querySelector('.name').textContent === 'Favourites').querySelector('.hint').textContent"), "1");
  await pick("Favourites"); plain("the favourites", (await rowsText()).map(row => row[0]), ["Northwind Mail"]);
  await click("Show: Favourites"); await pick("All entries"); check.equal(await count(".erow"), 8);
  // The starred entry leads the list with its star and one line after it, stays in view, and goes back to its place by date when the star is removed.
  plain("the starred row first, its star, then the line", [(await rowsText())[0][0], await count(".erow .pin"), await evaluate("document.querySelector('.rows > .erow:first-child + .pinline') !== null")], ["Northwind Mail", 1, true]);
  plain("the star's name", await evaluate("document.querySelector('.erow .pin').getAttribute('aria-label')"), "Favourite");
  plain("the open row is in view", await evaluate("(() => { const row = document.querySelector('.erow.on').getBoundingClientRect(), box = document.querySelector('.rows').getBoundingClientRect(); return row.top >= box.top - 1 && row.bottom <= box.bottom + 1; })()"), true);
  await click("Remove from favourites"); await poll("the star gone", async () => (await count(".erow .pin")) === 0);
  plain("no line without a favourite", await count(".pinline"), 0);
  plain("back in place by date", (await rowsText()).map(row => row[0]), (await evaluate("window.vault.entries()")).entries.map(entry => entry.title));
  await click("Add to favourites"); await poll("the star back", async () => (await count(".erow .pin")) === 1);

  say("an open entry shows its fields hidden; its one-time code counts down");
  await choose("Northwind Mail"); {
    const shown = await text();
    for (const part of ["Username", loginName, "Password", "••••••••••••••", "One-time code", "Website", "https://northwind.example", "Edit", "Copied values clear from the clipboard after 30 seconds."]) check.equal(shown.includes(part), true, part);
    check.equal(shown.includes(generated), false);
  }
  await poll("the code", async () => /^\d{3} \d{3}$/.test(await read(".value.accent") ?? ""));
  {
    const key = Buffer.from("12345678901234567890"), shownCode = (await read(".value.accent")).replace(" ", ""), moment = Date.now();
    check.ok([totp(key, moment).code, totp(key, moment - 30000).code, totp(key, moment + 30000).code].includes(shownCode), "the code is the key's current one");
    const seconds = Number((await read(".seconds")).replace(" s", "")); check.ok(seconds >= 0 && seconds <= 30, `seconds ${seconds}`);
    await poll("the seconds to move", async () => Number((await read(".seconds")).replace(" s", "")) !== seconds, 8000);
  }
  await shoot("list", true);

  say("a one-time code that cannot be asked for goes back to its dots and is asked for again; only a key that is not valid says so and stops");
  {
    // The window's call is answered here, not by the app: the ipcMain handler of vault:entryCode is swapped for a stand-in (the original is read from ipcMain's own table
    // and put back at the end of this block, also when a check fails).
    const { ipcMain } = require("electron"), channel = "vault:entryCode", original = ipcMain._invokeHandlers.get(channel);
    check.equal(typeof original, "function", "the entryCode handler is registered");
    let answer = "unavailable", calls = 0, active = 0, mostActive = 0;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, payload) => {
      if (answer === "real") return original(event, payload);
      calls++; active++; mostActive = Math.max(mostActive, active); await wait(1200); active--;
      return { ok: false, code: answer };
    });
    const codeRow = () => evaluate(`(() => { const row = [...document.querySelectorAll(".entry .frow")].find(item => item.querySelector(".seconds")); return [row.querySelector(".value").textContent, row.querySelector(".seconds").textContent]; })()`);
    const answered = async (total, what) => { await poll(what, async () => calls === total && active === 0, 20000); await frame(); await wait(100); };
    const reopen = async () => { await choose("Atlas Card"); await choose("Northwind Mail"); };
    try {
      await reopen(); await answered(1, "the first failed answer");
      plain("a failed answer goes back to the dots, no seconds, nothing said", [await codeRow(), (await text()).includes("The one-time code key is not valid.")], [["••• •••", ""], false]);
      await answered(2, "the second asking, five seconds later"); plain("still the dots after the second failure", await codeRow(), ["••• •••", ""]);
      plain("one request in flight at most", mostActive, 1);
      answer = "real"; await poll("the code by itself", async () => /^\d{3} \d{3}$/.test((await codeRow())[0]), 20000);
      check.match((await codeRow())[1], /^\d+ s$/);
      answer = "invalid_code_key"; calls = 0; await reopen(); await poll("the key not valid", async () => (await text()).includes("The one-time code key is not valid."), 20000);
      plain("not valid has no seconds", (await codeRow())[1], "");
      await wait(7500); plain("a key that is not valid is not asked again", calls, 1); check.equal((await text()).includes("The one-time code key is not valid."), true);
    } finally { ipcMain.removeHandler(channel); ipcMain.handle(channel, original); }
    await reopen(); await poll("the code again", async () => /^\d{3} \d{3}$/.test(await read(".value.accent") ?? ""));
  }

  await wait(Math.max(0, 65000 - (Date.now() - launchedAt)));
  say("reveal shows one value until the entry closes; copy puts it on the clipboard and clears it when the time is up, only if it is still there");
  check.equal(await evaluate("[...document.querySelectorAll('.entry .frow button')].some(node => (node.getAttribute('aria-label') || '').startsWith('Copy '))"), false);
  check.equal(await evaluate("[...document.querySelectorAll('.entry .frow.copyable')].every(node => node.tabIndex === 0 && getComputedStyle(node).cursor === 'pointer')"), true);
  // Values in the box cannot be selected; each copyable row carries a "Copy" hint, and its buttons sit in segments, both hidden until the pointer or focus is on it.
  check.equal(await evaluate("[...document.querySelectorAll('.entry .frow .value')].every(node => getComputedStyle(node).userSelect === 'none')"), true, "values are not selectable");
  check.equal(await evaluate("[...document.querySelectorAll('.entry .frow.copyable')].every(node => node.querySelector('.hint-copy')?.textContent === 'Copy')"), true, "every copy row has its hint");
  check.equal(await evaluate("[...document.querySelectorAll('.entry .frow.copyable')].filter(node => !node.matches(':hover')).every(node => getComputedStyle(node.querySelector('.hint-copy')).opacity === '0' && [...node.querySelectorAll('.seg')].every(seg => getComputedStyle(seg).opacity === '0'))"), true, "hint and segments wait for the pointer");
  check.equal(await evaluate("document.querySelector('.entry button[aria-label=\"Reveal\"]')?.classList.contains('seg')"), true, "the eye is a segment");
  // With the pointer on the row, "Copy" and the eye show; with it on the eye, the eye's segment lights.
  const pointAt = async selector => { const [x, y] = await evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`); page().sendInputEvent({ type: "mouseMove", x, y }); await frame(); await wait(150); };
  await pointAt('.entry .frow:nth-child(2) .label');
  check.equal(await evaluate("(() => { const row = document.querySelector('.entry .frow:nth-child(2)'); return [getComputedStyle(row.querySelector('.hint-copy')).opacity, getComputedStyle(row.querySelector('.seg')).opacity]; })()").then(String), "1,1", "hover shows the hint and the eye");
  await shoot("row-hover", true);
  await pointAt('.entry .frow:nth-child(2) .seg'); await shoot("eye-hover", true);
  await pointAt('.entry .head .titles');
  const beforeReveal = board.writes;
  await click("Reveal"); await poll("the revealed password", async () => (await evaluate("document.querySelector('.entry .frow:nth-child(2) .value').textContent")) === generated);
  check.equal(await evaluate("[...document.querySelectorAll('.entry button')].some(node => node.getAttribute('aria-label') === 'Hide' && node.getAttribute('aria-pressed') === 'true')"), true);
  check.equal(await evaluate("(() => { const hide = document.querySelector('.entry button[aria-label=\"Hide\"]'); return hide.closest('.frow').classList.contains('shown') && getComputedStyle(hide).opacity === '1'; })()"), true, "Hide stays in view while the value is shown");
  check.equal(board.writes, beforeReveal);
  const written = board.writes; await copyRow("Copy password");
  await showing("Password copied. It clears in 30 seconds."); check.equal(board.text, generated); check.equal(board.writes, written + 1);
  await shoot("revealed", true);
  await poll("the clipboard to clear", async () => board.text === "", 10000); check.ok(board.clears >= 1);
  const cleared = board.clears; await copyRow("Copy username"); await poll("the username copied", async () => board.text === loginName); board.text = "something the person copied";
  await wait(CLIPBOARD_MS + 700); check.equal(board.text, "something the person copied"); check.equal(board.clears, cleared);
  await copyRow("Copy one-time code"); await poll("the code copied", async () => /^\d{6}$/.test(board.text)); await poll("the code to clear", async () => board.text === "", 10000);
  const beforeHide = board.writes;
  await evaluate(`document.querySelector('.entry button[aria-label="Hide"] svg').dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }))`);
  await poll("the value hidden again", async () => (await evaluate("document.querySelector('.entry .frow:nth-child(2) .value').textContent")) === "••••••••••••••");
  await wait(250); check.equal(board.writes, beforeHide, "hiding through the icon does not copy the password");
  // A real press on the row copies and leaves the eye hidden once the pointer moves away: the row's focus does not light it.
  { const beforeCopy = board.writes; await pointAt('.entry .frow:nth-child(2) .label');
    for (const type of ["mouseDown", "mouseUp"]) { const [x, y] = await evaluate("(() => { const box = document.querySelector('.entry .frow:nth-child(2) .label').getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()"); page().sendInputEvent({ type, x, y, button: "left", clickCount: 1 }); }
    const pressed = performance.now();
    await poll("the password copied by a press", async () => board.writes > beforeCopy);
    // A click copies at once: it used to wait out the double-click time of Windows, half a second or more.
    const took = Math.round(board.at - pressed); console.log(`  a press reaches the clipboard in ${took} ms`); check.ok(took < 400, `a press took ${took} ms to copy`);
    await wait(700); const beforeDouble = board.writes, at = await evaluate("(() => { const box = document.querySelector('.entry .frow:nth-child(2) .label').getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()");
    for (const clickCount of [1, 2]) for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x: at[0], y: at[1], button: "left", clickCount });
    await poll("the copy of a double press", async () => board.writes > beforeDouble); await wait(300); check.equal(board.writes, beforeDouble + 1, "a double press copies once");
    await pointAt('.entry .head .titles');
    check.equal(await evaluate("getComputedStyle(document.querySelector('.entry .frow:nth-child(2) .seg')).opacity"), "0", "after a press and the pointer gone, the eye is hidden"); }
  await click("Open website"); await poll("the website", async () => opened.length === 1); plain("the opened address", opened, ["https://northwind.example/"]);
  await choose("Build server"); await click("Reveal"); await poll("the key", async () => (await evaluate("document.querySelector('.value.block')?.textContent")) === keyText); await copyRow("Copy key"); await poll("the key copied", async () => board.text === keyText);
  // Task 031: the whole row is the copy target. At a larger window, in both languages, on an entry with few fields and one with many: the row under the
  // pointer, the row with keyboard focus, and the confirmation after Enter copies it.
  await focused(async () => {
    const win = running.window, wc = page();
    win.setContentSize(1400, 900); await poll("the window at 1400 by 900", async () => (await evaluate("innerWidth + 'x' + innerHeight")) === "1400x900");
    for (const language of ["en", "es"]) {
      await setting({ language });
      for (const [title, tag] of [["Northwind Mail", "few"], ["Atlas Card", "many"]]) {
        await choose(title); await poll("the rows", async () => (await count(".entry .frow.copyable")) > 0);
        const box = await evaluate("(() => { const r = document.querySelectorAll('.entry .frow.copyable')[0].getBoundingClientRect(); return [Math.round(r.left + r.width / 3), Math.round(r.top + r.height / 2)]; })()");
        wc.sendInputEvent({ type: "mouseMove", x: box[0], y: box[1] }); await poll("the row under the pointer", () => evaluate("document.querySelectorAll('.entry .frow.copyable')[0].matches(':hover')"));
        await shoot(`031-hover-${tag}-${language}`, true);
        wc.sendInputEvent({ type: "mouseMove", x: 5, y: 5 });
        const rows = await count(".entry .frow.copyable");
        await evaluate(`document.querySelectorAll('.entry .frow.copyable')[${rows - 1}].focus({ focusVisible: true })`);
        const before = board.writes;
        for (const type of ["keyDown", "char", "keyUp"]) wc.sendInputEvent({ type, keyCode: "Enter" });
        await poll("the keyboard copy", async () => board.writes === before + 1);
        await poll("the focus ring", () => evaluate("document.activeElement.matches('.frow.copyable:focus-visible')"));
        await poll("the confirmation", () => evaluate("!!document.querySelector('[class*=toast]')"));
        await evaluate("(() => { const live = document.querySelector('.toast'); window.__toastCopy = [live.cloneNode(true), live.parentElement]; return true; })()");
        check.equal(await evaluate("(() => { const t = document.querySelector('.toast .text'); return t.scrollWidth <= t.clientWidth && t.scrollHeight <= t.clientHeight + 1; })()"), true, "the whole confirmation shows");
        check.equal(await evaluate("(() => { const r = document.activeElement, g = r.closest('.group'); return getComputedStyle(r).borderBottomLeftRadius === '9px' && getComputedStyle(g).borderBottomLeftRadius === '10px'; })()"), true, "the last row's ring follows the card");
        await shoot(`031-keyboard-${tag}-${language}`, true);
        if (language === "es" && tag === "many") {
          // The longest field label the app has, in the confirmation at this size and at the smallest window: a copy of the toast held while it is measured.
          const longest = "Copiado: clave del código de un solo uso. Se borra en 30 segundos.";
          const fits = `(() => { const t = document.getElementById("031-long").querySelector(".text"); return t.textContent === ${JSON.stringify(longest)} && t.scrollWidth <= t.clientWidth && t.scrollHeight <= t.clientHeight + 1; })()`;
          await evaluate(`(() => { document.getElementById("031-long")?.remove(); const [copy, host] = window.__toastCopy; host.querySelectorAll(".toast").forEach(n => n.remove()); copy.id = "031-long"; copy.querySelector(".text").textContent = ${JSON.stringify(longest)}; host.append(copy); })()`);
          check.equal(await evaluate(fits), true, "the longest confirmation shows whole at 1400 by 900");
          await shoot("031-toast-longest-es-1400", true);
          win.setContentSize(920, 640); await poll("the window at 920 by 640", async () => (await evaluate("innerWidth + 'x' + innerHeight")) === "920x640");
          check.equal(await evaluate(fits), true, "the longest confirmation shows whole at 920 by 640");
          await shoot("031-toast-longest-es-920", true);
          await evaluate(`document.getElementById("031-long")?.remove()`);
          win.setContentSize(1400, 900); await poll("the window at 1400 by 900", async () => (await evaluate("innerWidth + 'x' + innerHeight")) === "1400x900");
        }
      }
    }
    await setting({ language: "en" }); board.text = ""; win.setContentSize(920, 640); await poll("the window at 920 by 640", async () => (await evaluate("innerWidth + 'x' + innerHeight")) === "920x640");
  });
  // The block above spends much of the service's 240 calls a minute; the next steps wait for a fresh minute.
  await wait(61000);
  await choose("Home Wi-Fi"); await click("Reveal"); await poll("the text", async () => (await evaluate("document.querySelector('.value.block')?.textContent")) === wifiText);
  await choose("Gate code"); check.equal((await text()).includes(gate), true); check.equal((await text()).includes(spare), false);
  await choose("forge"); {
    const shown = await text(); check.equal(shown.includes("API_URL") && shown.includes("API_TOKEN"), true); check.equal(shown.includes(envValue), false);
    // One value is shown at a time: showing the second hides the first, so only one eye is lit.
    const eyes = "[...document.querySelectorAll('.entry .frow .seg')].filter(node => ['Reveal', 'Hide'].includes(node.getAttribute('aria-label')))";
    check.equal(await evaluate(`${eyes}.length`) >= 2, true, "forge has two values to show");
    await evaluate(`${eyes}[0].click()`); await poll("the first value shown", async () => (await evaluate("document.querySelectorAll('.entry .frow.shown').length")) === 1);
    await evaluate(`${eyes}[1].click()`); await poll("the second value shown", async () => (await evaluate(`${eyes}[1].getAttribute('aria-pressed')`)) === "true");
    check.deepEqual(await evaluate(`[document.querySelectorAll('.entry .frow.shown').length, ${eyes}[0].getAttribute('aria-pressed'), ${eyes}[0].getAttribute('aria-label')]`), [1, "false", "Reveal"], "showing a second value hides the first");
    await evaluate(`${eyes}[1].click()`); await poll("nothing shown", async () => (await evaluate("document.querySelectorAll('.entry .frow.shown').length")) === 0);
  }
  await wait(CLIPBOARD_MS + 300);

  say("in a narrow pane the Copy hint leaves the row's line, so a long web address has the width up to the segment");
  {
    const long = core.newEntry("login"); long.title = "Long address";
    for (const field of long.fields) field.value = ({ username: "alex.rivera", password: "synthetic-secret", website: "https://accounts.northwind-internal.example.com/organizations/engineering/projects/billing-platform/settings/security/credentials" })[field.id] ?? "";
    await manager.entries.save(long, 0); await evaluate("window.dispatchEvent(new Event('focus'))"); await choose("Long address");
    // The website row as the page lays it out: the gap from the value to the segment, whether the focused row shows its hint, where the hint sits, and whether it touches
    // the text of the label, the text of the value or the segment.
    const websiteRow = `[...document.querySelectorAll(".entry .frow.copyable")].find(item => item.querySelector(".label").textContent === "Website")`;
    const measure = () => evaluate(`(() => {
      const row = ${websiteRow}, hintNode = row.querySelector(".hint-copy");
      const box = node => node.getBoundingClientRect(), lines = node => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()]; };
      const touches = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const value = box(row.querySelector(".value")), segment = box(row.querySelector(".seg")), hint = box(hintNode);
      return { gap: Math.round(segment.left - value.right), opacity: getComputedStyle(hintNode).opacity, position: getComputedStyle(hintNode).position,
        touches: [...lines(row.querySelector(".label")), ...lines(row.querySelector(".value")), segment].some(rect => touches(rect, hint)) };
    })()`);
    for (const [width, height] of [[480, 640], [360, 336]]) {
      await sizeWindow(width, height);
      await focused(async () => {
        await evaluate(`${websiteRow}.focus({ focusVisible: true })`);
        await poll("the website row focused", () => evaluate(`${websiteRow}.matches(":focus-visible")`));
        const found = await measure();
        plain(`the website row at ${width} by ${height}: the hint is out of the line, shown, and touches nothing`, [found.position, found.opacity, found.touches], ["absolute", "1", false]);
        check.ok(found.gap >= 0 && found.gap <= 12, `the value reaches within 12px of the segment at ${width} (gap ${found.gap})`);
      });
    }
    await sizeWindow(920, 640); plain("a wide pane keeps the hint in the line", (await measure()).position, "static");
    const stored = await rowOf("Long address"); await manager.entries.remove(stored.entry.id, stored.version); await evaluate("window.dispatchEvent(new Event('focus'))");
    await poll("the long address gone", async () => !(await rowsText()).some(row => row[0] === "Long address"));
  }

  say("editing keeps every secret that was not typed again, and saves against the version that was seen");
  await choose("Northwind Mail"); const original = await rowOf("Northwind Mail");
  // Two panes at their narrowest: Edit and Delete entry are icons with a name, and a form's buttons share one row. At the usual size both show their words.
  const folded = selector => evaluate(`(() => { const node = document.querySelector('${selector}'); return [getComputedStyle(node.querySelector("span")).display === "none", node.getAttribute("aria-label"), node.title]; })()`);
  const footRows = () => evaluate("new Set([...document.querySelectorAll('.formpane > .actions > button')].map(node => Math.round(node.getBoundingClientRect().top))).size");
  plain("Edit with its word", await folded(".entry .folds"), [false, "Edit", "Edit"]);
  await sizeWindow(564, 640); plain("Edit as an icon", await folded(".entry .folds"), [true, "Edit", "Edit"]); await fits("a narrow entry"); await sizeWindow(920, 640);
  await click("Edit"); await showing("Unchanged. Type to replace it.", "Delete entry", "Cancel", "Save");
  plain("Delete entry with its word", [await folded(".formpane .folds"), await footRows()], [[false, "Delete entry", "Delete entry"], 1]);
  for (const [width, height] of [[564, 640], [480, 640], [360, 336]]) { await sizeWindow(width, height); plain(`the form's buttons on one row at ${width}`, await footRows(), 1); await fits(`a form at ${width}`); }
  await sizeWindow(564, 640); plain("Delete entry as an icon", await folded(".formpane .folds"), [true, "Delete entry", "Delete entry"]); await sizeWindow(920, 640);
  check.deepEqual(await evaluate("[document.querySelector('input[name=password]').value, document.querySelector('input[name=password]').placeholder, document.querySelector('input[name=username]').value, document.querySelector('input[name=totp]').value]"), ["", "••••••••", loginName, ""]);
  await shoot("edit", true);
  await click("Reveal"); await poll("the stored password", async () => (await evaluate("document.querySelector('input[name=password]').value")) === generated);
  await set('input[name="username"]', "alex.r"); await click("Save"); await poll("the saved edit", async () => (await text()).includes("alex.r") && !(await exists("form.formpane")));
  {
    const row = await rowOf("Northwind Mail");
    plain("the edited login", [row.entry.fields[0].value, row.entry.fields[1].value, row.entry.totp, row.version, row.entry.favorite], ["alex.r", generated, totpKey, original.version + 1, true]);
    check.ok(row.entry.updatedAt > original.entry.updatedAt);
  }
  // Another app changes the entry while the form is open: saving says so, and nothing is overwritten.
  await click("Edit"); await set('input[name="username"]', "must not be saved");
  { const now = await rowOf("Northwind Mail"); await manager.entries.save({ ...now.entry, note: "changed elsewhere" }, now.version); }
  await click("Save"); await showing("This entry was changed somewhere else. Reload it to see the latest version.", "Reload"); await shoot("edit-conflict", true);
  check.equal((await rowOf("Northwind Mail")).entry.fields[0].value, "alex.r");
  await click("Reload"); await poll("the entry again", async () => (await text()).includes("alex.r") && !(await exists("form.formpane")));
  check.equal((await rowOf("Northwind Mail")).entry.note, "changed elsewhere");

  say("leaving a form with changes asks first");
  await choose("Build server"); await click("Edit"); await set('input[name="title"]', "Build server 2");
  await evaluate("[...document.querySelectorAll('.erow')].find(row => row.querySelector('.rname').textContent === 'Home Wi-Fi').click()");
  await showing("Discard the changes?", "Nothing has been saved yet."); await shoot("discard", true);
  await click("Keep editing", "document.querySelector('#modal')"); await gone("Discard the changes?"); check.equal(await exists("form.formpane"), true);
  await evaluate("[...document.querySelectorAll('.erow')].find(row => row.querySelector('.rname').textContent === 'Home Wi-Fi').click()");
  await showing("Discard the changes?"); await click("Discard", "document.querySelector('#modal')"); await poll("the note", async () => (await entryNow()) === "Home Wi-Fi");
  check.equal((await rowOf("Build server")).entry.title, "Build server");

  say("deleting removes the entry at once and offers Undo while the toast is up");
  await choose("Atlas Card"); const atlas = await rowOf("Atlas Card");
  await click("Edit"); await click("Delete entry"); await showing("Atlas Card deleted.", "Undo"); await settle("the card gone", async () => !(await rowOf("Atlas Card")));
  check.equal(await count(".erow"), 7); await showing("Choose an entry to see it."); await shoot("deleted", true);
  await click("Undo"); await settle("the card back", async () => !!(await rowOf("Atlas Card"))); await settle("the row back", async () => (await count(".erow")) === 8);
  { const back = await rowOf("Atlas Card"); plain("the restored card", [back.entry.id, back.entry.fields.map(field => field.value), back.version], [atlas.entry.id, atlas.entry.fields.map(field => field.value), 1]); }
  check.equal(await exists(".toast"), false);
  // A document's files go when it does and cannot come back, so that is asked first and no Undo is offered.
  {
    const bytes = randomBytes(40), chunk = crypto.randomUUID(), { key: dataKey } = service.vault.key();
    await service.vault.store.putChunk(chunk, await core.encrypt(dataKey, Uint8Array.from(bytes), `chunk:${chunk}`));
    const filed = core.newEntry("doc"); filed.title = "Passport scan"; filed.files = [{ id: crypto.randomUUID(), name: "passport.pdf", type: "application/pdf", size: 40, chunks: [chunk] }]; await manager.entries.save(filed, 0);
    await evaluate("window.dispatchEvent(new Event('focus'))"); await poll("the new row", async () => (await count(".erow")) === 9);
    await choose("Passport scan"); await showing("passport.pdf", "40 B"); check.deepEqual(await rowsText().then(rows => rows.find(row => row[0] === "Passport scan")), ["Passport scan", "Document, PDF"]);
    await shoot("doc-files", true);
    await click("Edit"); await click("Delete entry"); await showing("Delete Passport scan?", "Its files are deleted with it and cannot be restored."); await shoot("delete-files", true);
    await click("Cancel", "document.querySelector('#modal')"); await gone("Delete Passport scan?"); check.equal(!!(await rowOf("Passport scan")), true);
    await click("Delete entry"); await click("Delete", "document.querySelector('#modal')"); await settle("the document gone", async () => !(await rowOf("Passport scan")));
    await showing("Passport scan deleted."); check.equal(await exists(".toast-action"), false);
    await assert.rejects(() => service.vault.store.getChunk(chunk)); checks++;
  }
  await poll("the list again", async () => (await count(".erow")) === 8);

  say("the menu: Generator, Sync, Import, Settings, Updates and Lock, in both languages; Updates answers in its own row");
  await menuScenario(words.en, "en"); await setting({ language: "es" }); await listShown(); await menuScenario(words.es, "es"); await setting({ language: "en" }); await listShown();

  say("the generator of the menu: a password, Copy puts exactly it on the clipboard and the panel stays open, nothing else is touched");
  {
    const entriesBefore = (await manager.entries.list()).length, previewNow = () => read(".popover .generator .preview"), button = `[...document.querySelectorAll('.popover .generator .foot .btn')][0]`, escape = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))";
    await click("Menu"); await pick("Generator"); await poll("the generator", () => exists(".popover .generator"));
    plain("the panel", await evaluate(`(() => { const box = document.querySelector(".popover").getBoundingClientRect(), anchor = document.querySelector(".titlebar .tool").getBoundingClientRect(); return [document.querySelector(".popover").getAttribute("aria-label"), Math.round(box.width), Math.round(box.right) === Math.round(anchor.right), document.activeElement === ${button}, ${button}.textContent, document.querySelector(".popover .generator .foot [role=status]").textContent]; })()`), ["Generate a password", 340, true, true, "Copy", ""]);
    await set(".popover .generator .slider", "20");
    const first = await previewNow(); check.match(first, /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$%^&*\-_=+?])[A-Za-z0-9!@#$%^&*\-_=+?]{20}$/);
    const width = await evaluate(`${button}.getBoundingClientRect().width`);
    const writes = board.writes; await click("Copy", "document.querySelector('.popover')");
    await poll("the copy", async () => board.writes === writes + 1 && board.text === first);
    await showing("Copied", "Clears in 30 seconds"); check.equal(await exists(".popover .generator"), true);
    plain("the button after Copy", await evaluate(`[${button}.textContent, ${button}.getBoundingClientRect().width === ${width}, !!${button}.querySelector("svg"), document.querySelector(".popover .generator .foot [role=status]").textContent]`), ["Copied", true, true, "Clears in 30 seconds"]);
    await capture("generator-menu-copied");
    await poll("the clipboard cleared", async () => board.text === ""); // the protected path clears it by itself
    await click("Make another"); await poll("the button back", async () => (await evaluate(`${button}.textContent`)) === "Copy");
    // Another password, the slider and a switch each put the button back.
    for (const change of [() => click("Make another"), () => set(".popover .generator .slider", "24"), () => press(".popover .generator .checkbox", "Symbols")]) {
      await click("Copy", "document.querySelector('.popover')"); await showing("Copied");
      await change(); await poll("the button back", async () => (await evaluate(`[${button}.textContent, document.querySelector(".popover .generator .foot [role=status]").textContent, ${button}.getBoundingClientRect().width === ${width}]`)).join("|") === "Copy||true");
    }
    check.match(await previewNow(), /^[A-Za-z0-9]{24}$/);
    await press(".popover .generator .checkbox", "Symbols"); await set(".popover .generator .slider", "20"); // the choices of the next panel are the defaults again
    // A selection of the preview copied with Ctrl+C goes the same protected way.
    const chosen = await previewNow(), writes2 = board.writes;
    check.equal(await evaluate(`(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector(".popover .generator .preview")); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return document.dispatchEvent(new ClipboardEvent("copy", { cancelable: true, bubbles: true })); })()`), false);
    await poll("the selection copied", async () => board.writes === writes2 + 1 && board.text === chosen);
    // The three dots close it, and Escape closes it and gives the focus back to them.
    await click("Menu"); await poll("the panel closed", async () => !(await exists(".popover")));
    await click("Menu"); await pick("Generator"); await poll("the generator", () => exists(".popover .generator"));
    await evaluate(escape); await poll("the panel closed", async () => !(await exists(".popover")));
    check.equal(await evaluate("document.activeElement?.getAttribute('aria-label')"), "Menu");
    // With the panel closed a copy of a selection is the browser's own again.
    check.equal(await evaluate(`(() => { const probe = document.createElement("span"); probe.textContent = "x"; document.body.append(probe); const range = document.createRange(); range.selectNodeContents(probe); getSelection().removeAllRanges(); getSelection().addRange(range); const result = document.dispatchEvent(new ClipboardEvent("copy", { cancelable: true, bubbles: true })); probe.remove(); return result; })()`), true);
    // Nothing was created, and a form with text in it is not touched.
    check.equal((await manager.entries.list()).length, entriesBefore);
    await click("Add an entry"); await pick("Login"); await set('input[name="title"]', "Half typed"); await set('input[name="username"]', "half.typed");
    await click("Menu"); await pick("Generator"); await poll("the generator", () => exists(".popover .generator")); await click("Copy", "document.querySelector('.popover')"); await showing("Copied");
    await evaluate(escape); await poll("the panel closed", async () => !(await exists(".popover")));
    plain("the form as it was", await evaluate("[document.querySelector('form.formpane') !== null, document.querySelector('input[name=title]').value, document.querySelector('input[name=username]').value, document.querySelector('input[name=password]').value]"), [true, "Half typed", "half.typed", ""]);
    check.equal((await manager.entries.list()).length, entriesBefore);
    await click("Cancel"); await poll("the form closed", async () => !(await exists("form.formpane")));
  }

  say("Sync and Import from the menu open their page, and Back returns to the page they were opened from");
  {
    const w = words.en;
    await click("Menu"); await pick("Sync"); await showing(w.syncPageTitle, w.viaAccount);
    await click("Menu"); await pick("Sync"); await showing(w.syncPageTitle, w.viaAccount); // already there: nothing breaks
    await click(w.backToList); await listShown();
    await click("Menu"); await pick("Settings"); await showing(w.idleTitle);
    await click("Menu"); await pick("Sync"); await showing(w.syncPageTitle, w.viaAccount);
    await click("Menu"); await pick("Sync"); await showing(w.syncPageTitle);
    await click(w.backToList); await showing(w.idleTitle); check.equal(await exists(".main"), false); // back goes to the settings, not the list
    await click("Menu"); await pick("Import"); await showing(w.importTitle);
    await click("Menu"); await pick("Import"); await showing(w.importTitle);
    await click(w.backToList); await showing(w.idleTitle); check.equal(await exists(".main"), false);
    await click("Menu"); await pick("Sync"); await showing(w.syncPageTitle); await click("Menu"); await pick("Import"); await showing(w.importTitle); // from one page to the other
    await click(w.backToList); await showing(w.idleTitle);
    await click(w.backToList); await listShown();
  }

  say("the settings: each choice is saved when it is made and applied at once");
  await click("Menu"); await pick("Settings"); await showing("Settings", "Lock after idle", "Lock when the last app closes", "Windows Hello", "Language", "Sync", "Keep this vault the same on every computer, encrypted before it leaves.", "Set up");
  check.equal(await exists(".main"), false);
  plain("the controls", await evaluate("[...document.querySelectorAll('.select, .toggle')].map(node => node.getAttribute('aria-label') + '|' + (node.getAttribute('aria-checked') ?? ''))"),
    ["Lock after idle: 15 minutes|", "Lock when the last app closes|false", "Windows Hello|false", "Language: English|"]);
  // The tips are shown again from here: Show goes to the list with the first card on it.
  await showing("Tips", "Show"); await click("Show"); await showing("Welcome to Vault", "1 of 2", "Add or import"); check.equal(await exists(".main"), true); await click("Got it"); await gone("Welcome to Vault");
  await click("Menu"); await pick("Settings"); await showing("Lock after idle", "Set up");
  const resync = async () => { settings = await manager.settings.get(); };
  await shoot("settings", true);
  await click("Lock after idle: 15 minutes"); await showing("1 minute", "5 minutes", "30 minutes", "1 hour", "4 hours"); check.equal(await count(".popover .menu-item"), 6); await shoot("idle-open", true);
  await pick("30 minutes"); await settle("the idle time", async () => (await manager.settings.get()).idleMinutes === 30); check.equal(service.vault.memory.idle, 30 * 60000); await resync();
  check.equal(await evaluate("document.querySelector('.select').getAttribute('aria-label')"), "Lock after idle: 30 minutes");
  await click("Lock when the last app closes"); await settle("the last-app rule", async () => (await manager.settings.get()).lockWithLastApp === true); check.equal(service.lifecycle.lockWithLastApp, true); await resync();
  await click("Language: English"); await showing("System", "English", "Español"); await shoot("language-open", true); await pick("Español");
  await poll("Spanish", async () => (await evaluate("document.documentElement.lang")) === "es"); await showing("Ajustes", "Bloquear por inactividad", "Idioma", "Configurar"); check.equal(/Tema/.test(await text()), false);
  check.equal((await manager.settings.get()).language, "es"); await resync(); await capture("settings-es-dark");
  await click("Idioma: Español"); await showing("Sistema"); await pick("English"); await poll("English", async () => (await evaluate("document.documentElement.lang")) === "en"); await showing("Lock after idle"); await resync();
  // Vault has one theme: Settings offers no theme and the page stays dark.
  check.equal(/Theme/.test(await text()), false); plain("dark theme", await evaluate("document.documentElement.dataset.theme"), "dark"); await resync();
  plain("the settings kept", await manager.settings.get(), { idleMinutes: 30, lockWithLastApp: true, language: "en", theme: "dark" });
  await click("Lock when the last app closes"); await settle("the last-app rule off", async () => (await manager.settings.get()).lockWithLastApp === false); await resync();

  const { fakeQuantum } = await import(pathToFileURL(path.join(root, "packages", "service", "test", "fake-quantum.mjs")).href), modalScope = "document.querySelector('#modal')";
  await focused(async () => { for (const language of ["en", "es"]) {
    const w = words[language], spoken = language === "en" ? "English" : "Spanish";
    say(`sync in ${spoken}, by keyboard at the smallest window: a folder starts sync, shows it on and turns it off; no storage provider is named`);
    await setting({ language }); await showing(w.idleTitle, w.setUp); saved.folder = path.join(scratch, `sync-folder-${language}`); fs.mkdirSync(saved.folder, { recursive: true });
    await click(w.setUp); await showing(w.syncPageTitle, w.viaAccount, w.viaFolder, w.signIn); check.equal(/OneDrive|cloud folder|nube|Nebula\+ Dawn/i.test(await text()), false); await look("sync-choose", language);
    await poll("the folder choice", () => evaluate("(() => { const radio = document.querySelector('input[type=radio][value=folder]'); if (!radio) return false; radio.click(); return true; })()")); await showing(w.folderLabel, w.choose, w.startSync); await click(w.startSync); await showing(w.folderFirst);
    await click(w.choose); await poll("the folder in the field", async () => (await evaluate("document.querySelector('input[name=folder]').value")) === saved.folder); await look("sync-folder", language);
    await click(w.startSync); await showing(w.lastSynced, w.computers, w.thisComputer, w.moveToAccount, w.turnOff);
    plain("folder sync", [(await manager.sync.status()).configured, (await manager.sync.status()).origin], [true, "folder"]); await look("sync-on-folder", language);
    await click(w.syncNow); await showing(w.ago(0));
    await click(w.turnOff); await showing(w.turnOffTitle, w.removeCopies("folder")); check.equal(await count("#modal .checkbox"), 1); await look("sync-off-folder", language);
    await click(w.turnOffYes, modalScope); await gone(w.lastSynced); await showing(w.viaAccount, w.viaFolder); check.equal((await manager.sync.status()).configured, false);

    say(`sync through the Cosmic account in ${spoken}: the browser signs in, an empty account takes this vault, and turning off signs out`);
    const cosmic = await fakeQuantum(); process.env.VAULT_QUANTUM_API = cosmic.api; process.env.VAULT_QUANTUM_SITE = cosmic.api;
    try {
      await poll("the quantum choice", () => evaluate("(() => { const radio = document.querySelector('input[type=radio][value=quantum]'); if (!radio) return false; radio.click(); return true; })()")); await click(w.signIn);
      await showing(w.signingTitle, w.openAgain); await look("sync-signing", language);
      await poll("the sign-in page", async () => opened.some(url => url.startsWith(`${cosmic.api}/authorize`)));
      const issued = cosmic.issue(opened.findLast(url => url.startsWith(`${cosmic.api}/authorize`)), "synthetic@cosmic.invalid"); check.equal((await fetch(issued.callback)).ok, true);
      await showing(w.signedIn, "synthetic@cosmic.invalid", w.otherAccount, w.startSync); await look("sync-signed", language);
      await click(w.startSync); await showing(w.viaAccount, "synthetic@cosmic.invalid", w.storage, w.lastSynced, w.turnOff);
      plain("account sync", [(await manager.sync.status()).configured, (await manager.sync.status()).origin], [true, "quantum"]); await look("sync-on-account", language);
      await click(w.turnOff); await showing(w.signOutToo); check.equal(await count("#modal .checkbox"), 2); await look("sync-off-account", language);
      await click(w.turnOffYes, modalScope); await gone(w.lastSynced); await showing(w.viaAccount, w.viaFolder); check.equal((await manager.sync.status()).configured, false);
      await poll("the account signed out", async () => !fs.existsSync(path.join(home, "secrets", "quantum.json")));
    } finally { delete process.env.VAULT_QUANTUM_API; delete process.env.VAULT_QUANTUM_SITE; await cosmic.close(); }
    await click(w.backToList); await showing(w.idleTitle, w.setUp);
  } });
  await setting({ language: "en" }); await showing("Lock after idle", "Set up");

  await importSection(core);

  say("Windows Hello is turned on with the master password, in the board's dialog, and off with one press");
  await poll("Hello to be available", async () => evaluate("window.vault.state().then(state => state.helloAvailable)"));
  await poll("the switch to be usable", async () => (await evaluate("document.querySelector('[aria-label=\"Windows Hello\"]').disabled")) === false); check.equal(fs.existsSync(path.join(home, "secrets", "hello.json")), false);
  await click("Windows Hello"); await showing("Turn on Windows Hello", "Type the master password once. After that, Windows Hello can unlock Vault.");
  check.equal(await evaluate("document.getElementById('screen').hasAttribute('inert')"), true);
  await click("Cancel", "document.querySelector('#modal')"); await gone("Turn on Windows Hello"); check.equal(await evaluate("document.querySelector('[aria-label=\"Windows Hello\"]').getAttribute('aria-checked')"), "false");
  await click("Windows Hello"); await showing("Turn on Windows Hello"); await type("password", wrong, "document.querySelector('#modal')"); await click("Turn on", "document.querySelector('#modal')"); await showing("That password is not right.");
  check.equal(fs.existsSync(path.join(home, "secrets", "hello.json")), false); await shoot("hello-password", true);
  await wait(1100); await type("password", changed, "document.querySelector('#modal')"); await click("Turn on", "document.querySelector('#modal')");
  await gone("Turn on Windows Hello"); await poll("Hello on", async () => fs.existsSync(path.join(home, "secrets", "hello.json")));
  await poll("the switch on", async () => (await evaluate("document.querySelector('[aria-label=\"Windows Hello\"]').getAttribute('aria-checked')")) === "true");
  await click("Windows Hello"); await poll("Hello off", async () => !fs.existsSync(path.join(home, "secrets", "hello.json")));
  await poll("the switch off", async () => (await evaluate("document.querySelector('[aria-label=\"Windows Hello\"]').getAttribute('aria-checked')")) === "false");

  await focused(async () => { for (const language of ["en", "es"]) {
    const w = words[language], title = language === "en" ? "Synthetic service" : "Servicio sintético", overlayScope = "document.querySelector('#overlay')";
    say(`API keys in ${language === "en" ? "English" : "Spanish"}, by keyboard at the smallest window: a name and the key, Lyra off until the person allows it, asks once, is approved with the master password, reads the key by entry, and is stopped`);
    await setting({ language }); await showing(w.idleTitle);
    await click(w.backToList); await listShown(); await pickFrom(w.addEntry, w.kindName("apikey"));
    await showing(w.newTitle("apikey"), w.formName, w.fieldLabel("key"), w.lyraCanUse, w.onem1ndCanUse); await wait(800); await showing(w.newTitle("apikey"));
    check.equal(/Provider|Base URL|Proveedor|URL base/.test(await text()), false); plain("Lyra and ONEM1ND off by default", await evaluate("[...document.querySelectorAll('label.checkbox input')].map(box => box.checked).join()"), "false,false");
    const apiKey = `synthetic-${randomBytes(12).toString("hex")}`; await set('input[name="title"]', title); await set('input[name="key"]', apiKey);
    await evaluate("document.querySelectorAll('label.checkbox').forEach(box => box.click())"); plain("Lyra and ONEM1ND allowed", await evaluate("[...document.querySelectorAll('label.checkbox input')].map(box => box.checked).join()"), "true,true"); await look("add-apikey", language);
    await click(w.save); await showing(w.appsTitle, "Lyra", "ONEM1ND", w.notReadYet);
    const lyra = await as("lyra", "Lyra", "cosmic"), listed = await lyra.keys.list(); check.deepEqual(listed.map(row => row.label), [title]); const keyId = listed[0].id;
    let keyAsked; try { await lyra.keys.read(keyId); } catch (error) { keyAsked = error?.code; } check.equal(keyAsked, "key_approval_required");
    await showing(w.keyAsk, `Lyra · ${title}`); await look("key-request", language);
    await type("password", changed, overlayScope); await click(w.allow, overlayScope); await gone(`Lyra · ${title}`);
    check.equal((await lyra.keys.read(keyId)).key, apiKey);
    // ONEM1ND asks for the same key on its own; Lyra's approval does not stand in for it.
    const host = await as("hivem1nd", "ONEM1ND", "cosmic"); check.deepEqual((await host.keys.list()).map(row => row.id), [keyId]);
    let hostAsked; try { await host.keys.read(keyId); } catch (error) { hostAsked = error?.code; } check.equal(hostAsked, "key_approval_required");
    await showing(w.keyAsk, `ONEM1ND · ${title}`); await type("password", changed, overlayScope); await click(w.allow, overlayScope); await gone(`ONEM1ND · ${title}`);
    check.equal((await host.keys.read(keyId)).key, apiKey);
    await choose(title); await showing(w.lastRead(w.ago(0)), w.stop("Lyra"), w.stop("ONEM1ND")); await look("apikey-open", language);
    await click(w.stop("ONEM1ND")); await gone(w.stop("ONEM1ND")); await showing(w.stop("Lyra")); let hostStopped; try { await host.keys.read(keyId); } catch (error) { hostStopped = error?.code; } check.equal(hostStopped, "not_found"); await host.close();
    await click(w.stop("Lyra")); await showing(w.noApps); let keyStopped; try { await lyra.keys.read(keyId); } catch (error) { keyStopped = error?.code; } check.equal(keyStopped, "not_found");
    await lyra.close(); { const row = (await manager.entries.list()).find(item => item.entry.kind === "apikey"); await manager.entries.remove(row.entry.id, row.version); }
    await click(w.menu); await pick(w.menuSettings); await showing(w.idleTitle);
  } });
  await setting({ language: "en" }); await showing("Lock after idle");
  await click("Back to the list"); await listShown(); await showing("Choose an entry to see it.");
  await wait(CLIPBOARD_MS + 300);

  // The stages above used most of the calls the service takes in a minute; this one locks and unlocks, so it starts on a new minute.
  await wait(61000);
  say("a downloaded update puts a dot on the three dots and Update first in the menu; locked, the menu has that row alone");
  const titleTools = () => evaluate("[...document.querySelectorAll('.titlebar .tools button')].map(node => [node.getAttribute('aria-label'), node.textContent, !!node.querySelector('svg')])");
  const probe = property => evaluate(`(() => { const node = document.createElement("i"); node.style.color = "var(${property})"; document.body.append(node); const value = getComputedStyle(node).color; node.remove(); return value; })()`);
  const escapeKey = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))";
  plain("the title bar without an update", await titleTools(), [["Menu", "", true]]); check.equal(await exists(".titlebar .tool.has-update"), false); check.equal(updateAsks.length, 0);
  await poll("the updater started", () => typeof updateEvents["update-downloaded"] === "function");
  // A menu anchored in the title bar closes when the bar is drawn again for the update.
  await click("Menu"); await poll("the menu", () => exists(".popover .menu-item"));
  updateEvents["update-downloaded"]({ version: "1.1.0-beta.2" });
  await poll("the update dot", () => exists(".titlebar .tool.has-update")); check.equal(await exists(".popover"), false);
  plain("the title bar with an update", await titleTools(), [["Menu, update available", "", true]]);
  await poll("the first question", () => updateAsks.length === 1); check.equal(updateAsks[0].message, "A new version of Vault is ready: 1.1.0 beta (build 2)");
  const dot = await evaluate(`(() => { const style = getComputedStyle(document.querySelector(".titlebar .tool.has-update"), "::after"); return [style.position, style.width, style.height, style.top, style.right, style.borderRadius, style.backgroundColor, style.boxShadow]; })()`);
  const primary = await probe("--primary"), chrome = await probe("--chrome");
  plain("the dot", dot, ["absolute", "8px", "8px", "3px", "3px", "50%", primary, `${chrome} 0px 0px 0px 2px`]);
  // A popover anchored elsewhere stays when a newer update draws the bar again.
  await click("Add an entry"); await poll("the Add menu", () => exists(".popover .menu-item"));
  updateEvents["update-downloaded"]({ version: "1.2.0-beta.1" });
  await poll("the second question", () => updateAsks.length === 2); check.equal(updateAsks[1].message, "A new version of Vault is ready: 1.2.0 beta (build 1)");
  await poll("the state with the newer update", async () => (await evaluate("window.vault.state().then(state => state.update)")) === "1.2.0 beta (build 1)"); await wait(300);
  check.equal(await count(".popover .menu-item"), 8); await evaluate(escapeKey); await poll("the Add menu closed", async () => !(await exists(".popover")));
  await click("Menu, update available"); await poll("the menu", () => exists(".popover .menu-item"));
  plain("the menu with an update", await menuRows(), [["Update", "1.2.0 beta"], ["Generator", ""], ["Sync", ""], ["Import", ""], ["Settings", ""], ["Lock", ""]]);
  plain("the menu with an update, rules and brass", await evaluate(`(() => { const rows = [...document.querySelectorAll(".popover .menu-item")], colour = node => getComputedStyle(node).color; return [document.querySelectorAll(".popover .rule").length, colour(rows[0].querySelector(".name")), colour(rows[0].querySelector("svg")), colour(rows[1].querySelector(".name")) !== colour(rows[0].querySelector(".name"))]; })()`), [2, primary, primary, true]);
  await capture("update-menu-en");
  await evaluate(escapeKey); await poll("the menu closed", async () => !(await exists(".popover")));
  await setting({ language: "es" });
  plain("the title bar with an update, in Spanish", await titleTools(), [["Menú, actualización disponible", "", true]]);
  await click("Menú, actualización disponible"); await poll("the menu", () => exists(".popover .menu-item"));
  plain("the menu with an update, in Spanish", await menuRows(), [["Actualizar", "1.2.0 beta"], ["Generador", ""], ["Sincronización", ""], ["Importar", ""], ["Ajustes", ""], ["Bloquear", ""]]);
  await capture("update-menu-es");
  await evaluate(escapeKey); await poll("the menu closed", async () => !(await exists(".popover")));
  await setting({ language: "en" });
  // Locked, the button stays while an update waits, with that one row; Update asks again and never installs by itself.
  await lockVault("Lock"); await showing("Vault is locked");
  plain("the title bar locked with an update", await titleTools(), [["Menu, update available", "", true]]);
  await click("Menu, update available"); await poll("the menu", () => exists(".popover .menu-item"));
  plain("the locked menu", await menuRows(), [["Update", "1.2.0 beta"]]);
  await pick("Update"); await poll("the question asked again", () => updateAsks.length === 3);
  check.deepEqual(updateInstalls, []); check.equal(await exists(".titlebar .tool.has-update"), true); // later: nothing installs and the dot stays
  await type("password", changed); await click("Unlock"); await listShown();

  say("the window controls ask the window, and the page raised no errors");
  controls.length = 0; await click("Minimize"); await click("Maximize"); await click("Close"); await poll("the window calls", async () => controls.join() === "minimize,maximize,close");
  const ignorable = /Failed to load resource|ERR_BLOCKED_BY_CLIENT/;
  plain("errors and warnings of the page", problems.filter(message => !ignorable.test(message)), []);

  say("quitting leaves the service, and keeps the size the person gave the window for the next start");
  running.window.setSize(800, 600); await wait(700);
  await running.stop(); await manager.close().catch(() => undefined);
  plain("the size kept for the next start", JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "window-size.json"), "utf8")), { width: 800, height: 600, maximized: false });
  for (const api of [asker, other, agent]) await api.close().catch(() => undefined);
  await service.shutdown();
  await responsiveProcesses();
  await reqwinProcesses();
  await polishProcesses();
  console.log(`Vault app smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
}

const watchdog = setTimeout(() => { console.error(`Vault app smoke timed out at "${step}".`); finish(2); }, 3600000);
// Anything that closes the app before this check is done is a failure, even a quiet one.
let finished = false; const exit = app.exit.bind(app);
app.exit = code => { if (finished) exit(code); else { console.error(`The app closed before the check finished (${step}).`); exit(3); } };
function finish(code) {
  finished = true; clearTimeout(watchdog);
  // The browser's files are held until the process ends, so a detached command removes the folder a moment after it.
  try { fs.rmSync(path.join(scratch, "home"), { recursive: true, force: true }); } catch {}
  // No console program here: a detached cmd opens its own window on the user's screen. Leftovers are swept by the next run.
  try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  app.exit(code);
}
if (launch) main().then(() => finish(0), async error => {
  console.error(`Vault app smoke failed at "${step}": ${error && error.generatedMessage === false ? error.message : error && error.name === "AssertionError" ? (process.env.VAULT_SMOKE_VERBOSE ? error.message.slice(0, 400) : "assertion") : String(error && error.message || error).replace(/[A-Za-z0-9+/=_-]{30,}/g, "[value]")}`);
  if (error && error.stack) console.error(error.stack.split("\n").filter(line => /smoke\.cjs:\d+:\d+/.test(line)).slice(0, 4).join("\n"));
  try { if (running) fs.writeFileSync(path.join(screens, "failure.png"), (await page().capturePage()).toPNG()); } catch {}
  try { if (running) console.error((await text()).slice(0, 600)); } catch {}
  // What the service logged last says why a call was refused; the log holds codes and ids, never values.
  try {
    const rows = fs.readFileSync(path.join(home, "logs", "events.jsonl"), "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line)), tally = {};
    for (const row of rows) { const key = `${row.fields?.actor}:${row.fields?.outcome}`; tally[key] = (tally[key] ?? 0) + 1; }
    console.error(JSON.stringify(tally));
  } catch {}
  try { if (running) console.error(JSON.stringify({ ...running.link.snapshot(), prompt: null })); } catch {}
  try { if (running) console.error(await evaluate("JSON.stringify({ inputs: [...document.querySelectorAll('input')].map(item => [item.name, item.type, item.value.length, item.disabled]), busy: document.querySelectorAll('[aria-busy]').length, inert: [...document.querySelectorAll('[inert]')].map(node => node.id) })")); } catch {}
  console.error(`Phases of the link: ${JSON.stringify(phases)}`);
  console.error(`Worst hold-up of the event loop: ${lag.worst} ms during "${lag.at}".`);
  finish(1);
});
