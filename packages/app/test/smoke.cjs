"use strict";
// Drives the real Vault app, window and all, against a real service from this checkout: first run, the tips, the warning before the window closes over an
// unsaved recovery key, lock, unlock, an unlock prompt, Windows Hello, an agent's run request, a permission request and the recovery key, then an entry of
// every kind (added, searched, filtered, opened, revealed, copied, edited, deleted and put back), the menu and the settings, asserting the screens and the
// service state and saving a screenshot of each screen in the dark theme under build/screens.
//
// Run with the Electron binary after building the service and app. VAULT_SMOKE=account runs the Account and Settings matrix by itself. VAULT_SMOKE=heights checks that showing a secret changes no height, anywhere. VAULT_SMOKE=unlock runs the locked screen by itself. VAULT_SMOKE=erase runs erase and its export paths in both languages. VAULT_SMOKE=phones runs Settings, Phones and the pairing window in both languages. VAULT_SMOKE=export runs the encrypted copy from Settings. VAULT_SMOKE=join and join-cloud cover Welcome joins. VAULT_SMOKE=main is the full run without the parts it takes in processes of their own (PARTS, at the end), for CI to run each by itself. VAULT_SMOKE=join-cloud-create and join-cloud-create-failure cover creating from an empty Cosmic account.
//   $env:ELECTRON_OVERRIDE_DIST_PATH = "<folder of Electron 44.9.3>"; & "$env:ELECTRON_OVERRIDE_DIST_PATH\electron.exe" packages\app\test\smoke.cjs
//
// Everything is synthetic and lives in one temporary folder: the vault home (the browser's data is inside it) and the files the app saves. The home is created
// here, whatever VAULT_HOME says, and the test guard refuses any access to the default Cosmic folders. Windows Hello is a stand-in for the native helper
// (nobody is there to touch a sensor), the system dialogs, the clipboard and the browser are replaced by stand-ins that answer in memory, and the 30 seconds
// a copied value stays on the clipboard are shortened through the main process's test-only option, so that no test touches the person's own clipboard.
const { app, BrowserWindow } = require("electron");
// A computer that runs unattended has its display off at times; a window Windows reports as hidden or occluded then stops painting, and every frame wait hangs.
// These switches keep this test window painting; the app itself sets neither.
app.commandLine.appendSwitch("disable-renderer-backgrounding"); app.commandLine.appendSwitch("disable-backgrounding-occluded-windows"); app.commandLine.appendSwitch("disable-background-timer-throttling");
// Windows with its animations off, as on a build server, asks for less motion: the run always starts with motion, and the parts that need less ask for it.
app.commandLine.appendSwitch("force-prefers-no-reduced-motion");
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
const { createHash, createPublicKey, randomBytes, randomUUID, verify: verifySignature } = require("node:crypto");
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
// The SSH config the app would write for a server stays in the throwaway home too.
process.env.VAULT_SSH_CONFIG_HOME = home;
fs.mkdirSync(screens, { recursive: true });
const wait = ms => new Promise(done => setTimeout(done, ms));
// Windows refuses to rename a folder while a sync round still holds one of its files: the move is retried for a few seconds, as a person would.
const moveAway = async (from, to) => { for (let tries = 0; ; tries++) { try { fs.renameSync(from, to); return; } catch (error) { if (!["EPERM", "EBUSY", "EACCES"].includes(error.code) || tries >= 50) throw error; await wait(200); } } };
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
BrowserWindow.prototype.show = function show() { aside(this); this.setOpacity(0); this.setIgnoreMouseEvents(true); this.setSkipTaskbar(true); this.showInactive(); front.push("show"); };
BrowserWindow.prototype.focus = function focus() { front.push("focus"); };
// The title bar's controls are checked by what they ask of the window, not by moving the user's screen.
const controls = [];
// Being above the others is only written down too: a test window that stayed above them would cover the person's screen. A minimized window is one the run says is.
const front = [], onTop = new WeakMap(), minimized = new WeakSet();
BrowserWindow.prototype.setAlwaysOnTop = function setAlwaysOnTop(value) { onTop.set(this, value); front.push(value ? "above" : "not above"); };
BrowserWindow.prototype.isAlwaysOnTop = function isAlwaysOnTop() { return onTop.get(this) === true; };
BrowserWindow.prototype.isMinimized = function isMinimized() { return minimized.has(this); };
BrowserWindow.prototype.restore = function restore() { minimized.delete(this); front.push("restore"); };
for (const name of ["minimize", "maximize", "unmaximize"]) BrowserWindow.prototype[name] = function control() { controls.push(name); };
// Closing asks the window's own guard first, as Electron does, and then only notes that it would have closed.
BrowserWindow.prototype.close = function close() {
  const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  const before = controls.length; this.emit("close", event); if (controls.length === before) controls.push(event.defaultPrevented ? "close-asked" : "close");
};
BrowserWindow.prototype.destroy = function destroy() { controls.push("close"); };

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
// The system save dialog of the encrypted copy: what it answers, and how often it was opened. A scenario sets `answer` (a path, nothing for a closed dialog, or a promise it holds).
const backupDialog = { calls: 0, answer: async () => undefined };
const systemLock = { listener: undefined };
let agentStops = 0;
const launch = prepare({ env: process.env, argv: ["--prompts"], clipboardMs: process.env.VAULT_SMOKE === "erase" ? 30 * 60 * 1000 : CLIPBOARD_MS, updater: async () => fakeUpdater, platform: {
  saveFile: async () => saved.kit, saveBackup: async () => { backupDialog.calls++; return backupDialog.answer(); }, openFile: async () => saved.backup, chooseFolder: async () => saved.folder,
  chooseAttachment: async () => { saved.dialogs = (saved.dialogs ?? 0) + 1; return saved.attachment; }, saveAttachment: async () => saved.download, chooseImport: async () => saved.importFile,
  print: async () => { saved.printed++; return { ok: true }; },
  clipboard: { readText: async () => board.text, writeText: async text => { board.text = text; board.writes++; board.at = performance.now(); }, clear: () => { board.text = ""; board.clears++; } }, pasteText: async () => board.text,
  openUrl: async url => { opened.push(url); }, systemLocks: listener => { systemLock.listener = listener; return () => { systemLock.listener = undefined; }; },
  askUpdate: async (_window, text) => { updateAsks.push(text); return "later"; },
  stopAgent: () => { agentStops++; },
} });
if (!launch) { console.error("Another Vault app already runs on this home."); app.exit(1); }

const password = randomBytes(24).toString("base64"), changed = randomBytes(24).toString("base64"), wrong = randomBytes(24).toString("base64"), canary = randomBytes(24).toString("base64");
const backupPassword = randomBytes(24).toString("base64");
let running, service, manager, settings = { idleMinutes: 15, lockWithLastApp: false, language: "en", theme: "dark" };

// ---- driving the page --------------------------------------------------------------------------------------------------------------------------------------
const page = () => running.window.webContents;
// A page that stops answering is a failure with a name, not a wait for ever.
// Code that measures the page first lets what is moving end, so a menu or dialog is measured where it stays, not while it grows.
const measured = code => /getBoundingClientRect|getClientRects/.test(code) ? `(async () => { await Promise.all(document.getAnimations().filter(run => run.playState === "running" && run.effect?.getTiming().iterations !== Infinity).map(run => run.finished.catch(() => {}))); return (${code}); })()` : code;
const evaluate = code => Promise.race([page().executeJavaScript(measured(code), true), new Promise((_, fail) => setTimeout(() => fail(new Error(`The page did not answer: ${String(code).slice(0, 80)}`)), 60000).unref())]);
// On a machine that is busy with other work, the service in this process can miss a second, and the window then says Vault is out of reach until its next try;
// waiting presses Try again for the person, as a person would.
let retried = 0;
const poll = async (what, work, ms = 60000, gap = 40) => {
  const end = Date.now() + ms;
  for (;;) {
    let value; try { value = await work(); } catch { value = undefined; } if (value) return value; if (Date.now() > end) throw new Error(`Timed out waiting for ${what} (${step})`);
    // One press a second: more would use up the requests the service allows, and Vault would stay out of reach for ever.
    if (running && Date.now() - retried > 1000 && running.link.snapshot().phase === "unavailable") { retried = Date.now(); running.link.retry(); }
    await wait(gap);
  }
};
// Waiting on the service itself is gentle: it answers each app 240 calls a minute and all of them 600, and a wait that asked every 40 ms would use them up.
const settle = (what, work, ms) => poll(what, work, ms, 400);
const text = () => evaluate("document.body.innerText");
// A screen is taken as shown once its words are there and what came in with it has stopped moving, so what is measured next is where it stays.
const showing = async (...parts) => { await poll(`the screen with "${parts[0]}"`, async () => { const now = await text(); return parts.every(part => now.includes(part)); }); await settleMotion(); };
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
// A screenshot waits for whatever is moving to end: an entrance, and the still copy an exit plays on.
// A turning ring never ends, so motion is over once everything else has finished.
const settleMotion = () => poll("the motion over", () => evaluate(`document.getAnimations().every(run => run.playState !== "running" || run.effect?.getTiming().iterations === Infinity) && !document.querySelector(".leaving")`), 5000);
const capture = async (name, settlePaint = true) => {
  await frame(); if (settlePaint) { await settleMotion(); await wait(120); }
  const image = await page().capturePage(); fs.writeFileSync(path.join(screens, `${name}.png`), image.toPNG()); shots++;
  // VAULT_DUMP_HTML, a regular expression: a capture whose name matches also leaves the page's HTML next to its picture.
  if (process.env.VAULT_DUMP_HTML && new RegExp(process.env.VAULT_DUMP_HTML).test(name)) fs.writeFileSync(path.join(screens, `${name}.html`), await evaluate("document.documentElement.outerHTML"));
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
async function columnHeadFits(tag) {
  if (!(await exists(".columnhead"))) return;
  plain(`${tag}: arrow and separator align with the form`, await evaluate(`(() => {
    const head = document.querySelector(".columnhead"), box = head.getBoundingClientRect();
    const line = getComputedStyle(head, "::after"), form = document.querySelector(".column > .colform").getBoundingClientRect();
    const arrow = head.querySelector(".ib svg"), svg = arrow.getBoundingClientRect();
    const stroke = parseFloat(getComputedStyle(arrow).strokeWidth);
    const arrowLeft = svg.left + (arrow.getBBox().x - stroke / 2) * svg.width / arrow.viewBox.baseVal.width;
    return [arrowLeft, box.left + parseFloat(line.left), box.right - parseFloat(line.right)]
      .map((edge, index) => Math.abs(edge - (index === 2 ? form.right : form.left)) <= 1 || ["differs by", Math.round((edge - (index === 2 ? form.right : form.left)) * 10) / 10, "window", innerWidth, "form", form.left, form.right]);
  })()`), [true, true, true]);
}
const minimumScreens = new Map([["welcome", "welcome"], ["settings", "settings"], ["edit", "edit"], ["close-warning", "dialog"], ["import-start", "import"]]);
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
  if (/^(welcome|create|restore|locked|recovery-key|close-warning|hello-password|edit|settings|import-|join-)/.test(name)) await minimumScreen(name);
  await theme("dark"); await capture(`${name}-dark`);
};
const keyOnScreen = () => evaluate('[...document.querySelectorAll(".keybox .line")].map(line => line.textContent).join("-")');
const unlocked = async () => (await manager.status()).unlocked;
const listShown = () => poll("the list", () => evaluate("!!document.querySelector('.main .search input')"));
const labelled = label => evaluate(`!!document.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)})`);
const exists = selector => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
const count = selector => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const read = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
/** A synthetic card number of 16 digits that passes the Luhn check, as the form asks of a card number. */
const luhnNumber = () => {
  const body = "4" + [...randomBytes(14)].map(byte => String(byte % 10)).join(""); let sum = 0;
  for (let i = 0; i < body.length; i++) { let n = Number(body[body.length - 1 - i]); if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; } sum += n; }
  return body + String((10 - sum % 10) % 10);
};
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
// A row of the one form is found by the label above its value; a row of an own field by the order of its name boxes.
const fill = (label, value) => poll(`the row ${label}`, () => evaluate(`(() => { const node = [...document.querySelectorAll("form.formpane label.nlabel")].find(item => item.textContent.trim() === ${JSON.stringify(label)}); const input = node && document.getElementById(node.htmlFor); if (!input) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`));
// The form has no visible title: its name is its aria-label.
const formNamed = title => poll(`the form ${title}`, () => evaluate(`document.querySelector("form.formpane")?.getAttribute("aria-label") === ${JSON.stringify(title)}`));
const labelsNow = () => evaluate(`[...document.querySelectorAll("form.formpane .nlabel")].map(node => node.textContent.trim())`);
// Input as the browser itself receives it (DevTools protocol), so the events are trusted ones: a click at an element, a key on the focused control and files dragged
// from disk. The system file dialog is not one of them: the platform stand-in answers for it.
const devtools = (method, params) => { if (!page().debugger.isAttached()) page().debugger.attach("1.3"); return page().debugger.sendCommand(method, params); };
const centreOf = selector => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({ block: "nearest" }); const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
const mouseAt = async selector => { const at = await centreOf(selector); for (const type of ["mousePressed", "mouseReleased"]) await devtools("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }); await frame(); };
const keyOn = async name => {
  const [key, code, windowsVirtualKeyCode, text] = { Tab: ["Tab", "Tab", 9], Enter: ["Enter", "Enter", 13, "\r"], Space: [" ", "Space", 32, " "] }[name];
  await devtools("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode, ...text ? { text, unmodifiedText: text } : {} });
  await devtools("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode }); await frame();
};
const dragFiles = async (selector, files, types = ["dragEnter", "dragOver", "drop"]) => { const at = await centreOf(selector); for (const type of types) await devtools("Input.dispatchDragEvent", { type, ...at, data: { items: [], files, dragOperationsMask: 1 } }); await frame(); };
const focusedControl = () => evaluate(`document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.getAttribute("name") ?? document.activeElement?.tagName ?? null`);
const pasteInto = (selector, value) => evaluate(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!input) return false; input.focus(); const data = new DataTransfer(); data.setData("text", ${JSON.stringify(value)}); input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); return true; })()`);
const chipsNow = () => evaluate(`[...document.querySelectorAll("form.formpane .nchip")].filter(node => !node.hidden).map(node => node.textContent.trim())`);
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
  // "Vault" is also the name of the product, which stays the same in Spanish.
  english = Object.entries(words.en).filter(([key, value]) => typeof value === "string" && value.length >= 5 && value !== "Vault" && value !== words.es[key] && !spanish.has(value)).map(([, value]) => value);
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
 * An API-key screen as a person meets it by keyboard in either language: Tab alone reaches every control of the layer in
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
    const look = node => [node, node.nextElementSibling, node.closest(".choice, .input, .search, .nrow")].map(part => { if (!part) return ""; const style = getComputedStyle(part); return style.outlineStyle + style.outlineWidth + style.boxShadow; }).join("|")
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
      const drawn = [node, node.nextElementSibling, node.closest(".choice, .input, .search, .nrow")].find(part => { if (!part) return false; const style = getComputedStyle(part); return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 || style.boxShadow !== "none"; });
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

const SAMPLE_EMAIL = "ana.ruiz@example.com";
const SAMPLE_NAME = "Ana Ruiz";
const MODAL = "document.querySelector('#modal')";
/**
 * Phones (VAULT_SMOKE=phones, run on its own, in both languages, dark): Settings, Security with none, one, three and five phones (the service pairs at most five, so the
 * sixth is the Pair button turned off and its line), and a long name; Unpair, under the pointer and under the keyboard, with its
 * question; and the pairing window waiting, paired, failed and expired, each captured,
 * with the dialog-header protocol (user/protocols/dialog-header.md) measured on the window at 920 by 640 and at the 360 by 336 minimum.
 *
 * Everything goes through the real service and the relay mock of remote/relay in this process (VAULT_REMOTE_ORIGIN points at it). A phone is played here: a software
 * authenticator (node:crypto P-256, a CBOR "none" attestation) that opens the QR link and registers under its secret, and, for the failed state, a phone that types the
 * code with one character wrong, so that the SPAKE2 confirmation fails and the code is burned. The expired state moves the service's clock past the code's end, because
 * the five minutes cannot be waited out: the service says expired, not the page. The relay mock's hourly allowance of slot opens is raised for the two languages' pairings.
 */
async function phonesScenario({ connect, startService, tokens }) {
  const { startRelay } = await import(pathToFileURL(path.join(root, "remote", "relay", "mock.mjs")).href);
  // Each pairing opens two slots and each language pairs seven times: the PHP relay's 20 opens an hour would run out.
  const relay = await startRelay({ port: 0, limits: { rateMax: 1000 } });
  process.env.VAULT_REMOTE_ORIGIN = relay.url;
  // The service's clock, moved forward for the expired state; presence and idle are not what this scenario tests.
  let skew = 0;
  const load = file => import(pathToFileURL(path.join(root, "remote", "protocol", file)).href);
  const { b64u, unb64u, sha256: digest } = await load("b64u.js"), { deriveKeys, seal } = await load("envelope.js"), { slotIdentity, splitCode, normalizeCode } = await load("code.js"), spake = await load("spake2.js");
  const { PAIR_CHALLENGE_PREFIX } = await load("labels.js");
  service = await startService({ home, now: () => Date.now() + skew, presenceMs: 1e12, idleMs: 1e12 }); manager = await connect({ home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" }, tokens: tokens(), heartbeatMs: 2000 });
  await manager.create(password); await manager.settings.set(settings, { masterPassword: password });
  running = await launch(); app.emit("second-instance", {}, [], "");
  await listShown();
  // What the window asked the service for last: the link behind the QR is not in the page as text.
  let lastPairing; const startPairing = running.link.remotePairStart;
  running.link.remotePairStart = async () => { const result = await startPairing.call(running.link); if (result.ok) lastPairing = result; return result; };

  const cbor = value => {
    const head = (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]);
    if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
    if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
    if (typeof value === "string") { const bytes = Buffer.from(value); return Buffer.concat([head(3, bytes.length), bytes]); }
    return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  };
  const relayCall = async (op, token, { method = "POST", query = "", body } = {}) => (await fetch(`${relay.url}/api/relay.php?op=${op}${query}`, { method, headers: { "content-type": "application/json", "X-Relay-Token": token }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
  /** A phone that scans the QR: it registers a passkey under the pairing secret in the link, and the pairing completes. */
  async function pairByLink(link, name) {
    const [, pairId, secret] = /#p=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(link) ?? []; check.ok(pairId, "the QR link");
    const keys = await deriveKeys(new Uint8Array(unb64u(secret))), rpId = new URL(relay.url).hostname;
    const { publicKey } = require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" }), jwk = publicKey.export({ format: "jwk" }), credential = randomBytes(16);
    const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
    const authData = Buffer.concat([Buffer.from(await digest(Buffer.from(rpId))), Buffer.from([0x45, 0, 0, 0, 0]), Buffer.alloc(16), Buffer.from([0, credential.length]), credential, cose]);
    const clientData = { type: "webauthn.create", challenge: b64u(await digest(Buffer.from(PAIR_CHALLENGE_PREFIX + pairId))), origin: relay.url, crossOrigin: false };
    const message = { type: "register", credentialId: b64u(credential), attestationObject: b64u(cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))), clientDataJSON: b64u(Buffer.from(JSON.stringify(clientData))), name };
    const say = async body => check.equal((await relayCall("send", keys.accessToken, { body: { pairId, to: "vault", body: await seal({ pairId, encKey: keys.encKey }, "vault", body) } })).ok, true);
    await say(message);
    return say;
  }
  /** A phone that types the code, one character wrong: the first message is sent, the confirmation cannot match, and the code is burned. */
  async function typeWrongCode(code) {
    const { slot, password: secret } = splitCode(normalizeCode(code)), id = await slotIdentity(slot);
    const wrong = secret.slice(0, -1) + (secret.endsWith("0") ? "1" : "0"), session = await spake.start("phone", wrong);
    await relayCall("send", id.accessToken, { body: { pairId: id.pairId, to: "vault", body: { type: "pake", msg: b64u(session.share) } } });
    const reply = await poll("the Vault's first message", async () => { const got = await relayCall("recv", id.accessToken, { method: "GET", query: `&pairId=${id.pairId}&to=phone` }); return got.messages?.map(item => item.body).find(body => body?.type === "pake"); }, 30000, 500);
    const finished = await spake.finish(session, new Uint8Array(unb64u(reply.msg)));
    await relayCall("send", id.accessToken, { body: { pairId: id.pairId, to: "vault", body: { type: "confirm", mac: b64u(finished.confirm) } } });
  }
  const phones = async () => { const result = await running.link.remotePhones(); check.equal(result.ok, true); return result.phones; };
  const clearPhones = async () => { for (const item of await phones()) check.equal((await running.link.remotePhoneRemove(item.id)).ok, true); };
  /** Pairs one more phone through the service, without the window. */
  const addPhone = async name => { const before = (await phones()).length, started = await running.link.remotePairStart(); check.equal(started.ok, true); await pairByLink(started.link, name); await poll(`phone ${name}`, async () => (await phones()).length === before + 1, 60000, 500); };
  const rows = () => count(".settings-phones .phone-row");
  const security = async w => { await reopenSettings(w); await openSettingsAnchor("security"); await poll("the phones row", () => exists(".settings-phones:not([hidden])")); await settleMotion(); };
  // The dialog-header protocol: the title's ink starts at or below the icon's top edge, the subtitle's ink ends at or above its bottom edge, one line each.
  const INK = `function ink(el){ const cs=getComputedStyle(el), r=el.getBoundingClientRect(), c=document.createElement('canvas').getContext('2d');
    c.font=cs.fontStyle+' '+cs.fontWeight+' '+cs.fontSize+' '+cs.fontFamily; const m=c.measureText(el.textContent), lh=parseFloat(cs.lineHeight), fa=m.fontBoundingBoxAscent, fd=m.fontBoundingBoxDescent;
    const base=r.top+(lh-(fa+fd))/2+fa; return { top: base-m.actualBoundingBoxAscent, bottom: base+m.actualBoundingBoxDescent, lines: Math.round(r.height/lh) }; }`;
  const header = async (tag, box = ".dialog.pairing") => {
    const measure = await evaluate(`(async () => { await document.fonts.ready; ${INK}
      const icon = document.querySelector("${box} .rtile").getBoundingClientRect(), t = ink(document.querySelector("${box} .rtitles .h")), s = ink(document.querySelector("${box} .rwho"));
      return { iconTop: icon.top, iconBottom: icon.bottom, titleInkTop: t.top, subInkBottom: s.bottom, titleLines: t.lines, subLines: s.lines }; })()`);
    const pass = measure.titleInkTop >= measure.iconTop - 0.01 && measure.subInkBottom <= measure.iconBottom + 0.01 && measure.titleLines === 1 && measure.subLines === 1;
    console.log(`    header ${tag}: icon ${measure.iconTop.toFixed(2)}-${measure.iconBottom.toFixed(2)}, title ink top ${measure.titleInkTop.toFixed(2)}, subtitle ink bottom ${measure.subInkBottom.toFixed(2)}, ${pass ? "pass" : "FAIL"}`);
    check.ok(pass, `the dialog header ${tag}: ${JSON.stringify(measure)}`);
  };
  // The window is also drawn at the smallest size Vault allows, where the dialog scrolls.
  const headerEverywhere = async tag => { await header(`${tag} 920x640`); await sizeWindow(360, 336); try { await header(`${tag} 360x336`); await capture(`phones-${tag.replace(" ", "-")}-360x336`); } finally { await sizeWindow(920, 640); } };
  const modalClosed = () => poll("the window closed", async () => !(await exists(".dialog.pairing")));

  for (const language of ["en", "es"]) {
    say(`phones, ${language}`);
    await setting({ language, theme: "dark" }); const w = words[language];
    await clearPhones();

    say("none"); await security(w);
    check.equal(await exists(".settings-phones .badge"), false); check.equal(await rows(), 0);
    check.ok((await read(".settings-phones .strong")) === w.phonesTitle);
    await capture(`phones-${language}-none`);

    say("pairing window, waiting");
    await click(w.phonesPair, `document.querySelector(".settings-phones")`); await poll("the QR", () => exists(".dialog.pairing .pairqr svg[role=img]")); await settleMotion();
    const code = await read(".dialog.pairing .code"); check.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    plain("the QR is 200 px", await evaluate(`(() => { const box = document.querySelector(".dialog.pairing .pairqr svg").getBoundingClientRect(); return [box.width, box.height]; })()`), [200, 200]);
    check.equal(await read(".dialog.pairing .h"), w.pairTitle); check.equal(await read(".dialog.pairing .rwho"), w.pairSubtitle);
    check.ok((await text()).includes(w.pairWaiting)); check.match(await read(".dialog.pairing .pairmeta"), language === "en" ? /Valid until/ : /Válido hasta/);
    // Under the code, the address of the phone page, from the pair link without its fragment: mono, one line, an ellipsis, and nothing of the secret part.
    plain("the phone page's address", await read(".dialog.pairing .addr"), lastPairing.link.split("#")[0]); check.ok(!(await text()).includes("#p=")); check.ok((await text()).includes(w.pairAddress));
    plain("the address is one mono line with an ellipsis", await evaluate(`(() => { const style = getComputedStyle(document.querySelector(".dialog.pairing .addr")); return [style.whiteSpace, style.textOverflow, document.querySelector(".dialog.pairing .addr").classList.contains("mono")]; })()`), ["nowrap", "ellipsis", true]);
    plain("the body came in with the fade", await evaluate(`[...document.querySelector(".dialog.pairing .pairbody").children].every(node => node.classList.contains("enter"))`), true);
    await capture(`phones-${language}-pair-waiting`); await headerEverywhere(`${language} waiting`);
    await sizeWindow(480, 640); try { await settleMotion(); await capture(`phones-${language}-pair-waiting-480x640`); } finally { await sizeWindow(920, 640); }
    await click(w.pairCodeCopy, `document.querySelector(".dialog.pairing")`); await poll("the code on the clipboard", async () => board.text === code, 5000);

    say("pairing window, paired");
    const named = language === "en" ? "Alex's phone" : "Teléfono de Alex";
    const phone = await pairByLink(lastPairing.link, named);
    // The copied-code line is a primary notice too, so the paired line is the one that replaced the QR.
    await poll("the paired line", () => evaluate(`!document.querySelector(".dialog.pairing .pairqr") && !!document.querySelector(".dialog.pairing .pairbody .notice.primary")`), 60000);
    check.equal(await exists(".dialog.pairing .pairqr"), false); check.deepEqual(await evaluate(`[...document.querySelectorAll(".dialog.pairing .actions button")].map(item => item.textContent.trim())`), [w.close]);
    check.equal(await read(".dialog.pairing .rwho"), w.pairSubtitlePaired);
    await capture(`phones-${language}-pair-paired`); await headerEverywhere(`${language} paired`);

    say("the phone sets up unlocking: the window offers to allow it, and Settings does");
    /** A dialog at the usual size and at the two narrow ones, its header measured at each. */
    const everySize = async (name, box) => {
      for (const [width, height] of [[920, 640], [480, 640], [360, 336]]) {
        await sizeWindow(width, height);
        try { await settleMotion(); await capture(width === 920 ? name : `${name}-${width}x${height}`); await header(`${name} ${width}x${height}`, box); } finally { await sizeWindow(920, 640); }
      }
    };
    await phone({ type: "unlock-key", share: b64u(randomBytes(32)) });
    await poll("the offer", () => exists(`.dialog.pairing input[type="password"]`), 60000);
    check.equal(await read(".dialog.pairing .h"), w.allowTitle); check.equal(await read(".dialog.pairing .rwho"), named);
    plain("its two answers", await evaluate(`[...document.querySelectorAll(".dialog.pairing .actions button")].map(item => item.textContent.trim())`), [w.allowNot, w.allowYes]);
    await everySize(`phones-${language}-pair-offer`, ".dialog.pairing");
    await click(w.allowNot, `document.querySelector(".dialog.pairing")`); await modalClosed();
    plain("one phone is paired", (await phones()).length, 1);

    const allowButton = `document.querySelector(".settings-phones .phone-row .revoke.allow")`, hoverRow = async name => {
      await evaluate(`document.querySelector(".settings-phones").scrollIntoView({ block: "center" })`); await settleMotion();
      const [x, y] = await evaluate(`(() => { const box = document.querySelector(".settings-phones .phone-row").getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`);
      page().sendInputEvent({ type: "mouseMove", x, y }); await wait(250); await capture(name); page().sendInputEvent({ type: "mouseMove", x: 2, y: 2 }); await wait(250);
    };
    await security(w);
    check.equal(await evaluate(`${allowButton}?.textContent`), w.phoneAllow); check.ok((await text()).includes(w.phoneUnlockReady));
    await hoverRow(`phones-${language}-unlock-ready`);
    // What the row says is read whole at every width: no part is cut, none touches a button, and the row stays in its card.
    const wholeRow = `(() => { const row = document.querySelector(".settings-phones .phone-row"), text = row.querySelector(".sigtext").getBoundingClientRect(), actions = row.querySelector(".phone-actions").getBoundingClientRect();
      const parts = [...row.querySelectorAll(".line > span")].filter(part => getComputedStyle(part).display !== "none").map(part => part.getBoundingClientRect());
      const whole = parts.length > 1 && parts.every(part => part.left >= text.left - 0.5 && part.right <= text.right + 0.5 && part.top >= text.top - 0.5 && part.bottom <= text.bottom + 0.5) && (text.right <= actions.left || text.bottom <= actions.top) && actions.right <= row.getBoundingClientRect().right && row.scrollWidth <= row.clientWidth;
      return whole ? "whole" : JSON.stringify({ text, actions, parts, row: [row.scrollWidth, row.clientWidth] }); })()`;
    for (const [width, height] of [[360, 336], [420, 640], [480, 640], [481, 640], [560, 640], [600, 640], [759, 640], [760, 640], [840, 640], [920, 640], [1280, 800]]) {
      await sizeWindow(width, height);
      try { await settleMotion(); plain(`the row is whole at ${width}`, await evaluate(wholeRow), "whole"); if ([360, 480, 600, 760].includes(width)) await hoverRow(`phones-${language}-unlock-ready-${width}x${height}`); }
      finally { await sizeWindow(920, 640); }
    }
    await evaluate(`${allowButton}.click()`); await poll("the dialog", () => exists(`.dialog input[type="password"]`));
    check.equal(await read(".dialog .h"), w.allowTitle); check.equal(await read(".dialog .rwho"), named); check.ok((await text()).includes(w.allowBody));
    await everySize(`phones-${language}-allow`, ".dialog");
    await sizeWindow(360, 336);
    try { await settleMotion(); plain("both buttons are in reach in the smallest window", await evaluate(`(() => { const box = document.querySelector(".dialog").getBoundingClientRect(); return [...document.querySelectorAll(".dialog .actions button")].filter(item => { const at = item.getBoundingClientRect(); return at.top >= box.top && at.bottom <= box.bottom - 16; }).length; })()`), 2);
      plain("and so is the field being typed in", await evaluate(`(() => { const body = document.querySelector(".dialog .pairbody").getBoundingClientRect(), field = document.querySelector(".dialog .pairbody input").getBoundingClientRect(); return field.top >= body.top && field.bottom <= body.bottom; })()`), true); }
    finally { await sizeWindow(920, 640); }
    // The header with the shortest subtitle, accented capitals with descenders, and a name longer than the line.
    for (const [kind, sample] of [["short", "A"], ["accents", "Árbol Ñandú gypqj"], ["long", "Ágil gypqj ".repeat(12)]]) {
      await evaluate(`document.querySelector(".dialog .rwho").textContent = ${JSON.stringify(sample)}`);
      await header(`allow ${language} ${kind}`, ".dialog");
    }
    await evaluate(`document.querySelector(".dialog .rwho").textContent = ${JSON.stringify(named)}`);
    await evaluate(`(() => { const input = document.querySelector('.dialog input[type="password"]'); input.value = ${JSON.stringify(password)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await click(w.allowYes, dialog); await poll("the dialog gone", async () => !(await exists(".dialog")), 60000);
    await poll("the phone unlocks", () => evaluate(`${allowButton}?.textContent === ${JSON.stringify(w.phoneDisallow)}`), 15000);
    plain("the service has it on", (await phones())[0].unlock, "on"); check.ok((await text()).includes(w.phoneUnlocks));
    await hoverRow(`phones-${language}-unlock-on`);
    await evaluate(`${allowButton}.click()`); await poll("taken away", async () => (await phones())[0].unlock === "ready", 15000);
    // Back to a phone with no unlock set up, as the rows below expect.
    await phone({ type: "unlock-off" }); await poll("no unlock", async () => (await phones())[0].unlock === "off", 30000, 500);
    await poll("no button for it", () => evaluate(`!${allowButton}`), 15000);

    say("pairing window, failed");
    await click(w.phonesPair, `document.querySelector(".settings-phones")`); await poll("the QR", () => exists(".dialog.pairing .pairqr svg[role=img]"));
    await typeWrongCode(await read(".dialog.pairing .code"));
    await poll("the failed line", () => evaluate(`!!document.querySelector(".dialog.pairing .pairbody .notice.error")`), 60000);
    check.equal(await read(".dialog.pairing .rwho"), w.pairSubtitleFailed); check.ok((await text()).includes(w.pairFailed)); check.deepEqual(await evaluate(`[...document.querySelectorAll(".dialog.pairing .actions button")].map(item => item.textContent.trim())`), [w.close, w.pairNew]);
    await capture(`phones-${language}-pair-failed`); await headerEverywhere(`${language} failed`);

    say("pairing window, expired, then a new code");
    await click(w.pairNew, `document.querySelector(".dialog.pairing")`); await poll("the new QR", () => exists(".dialog.pairing .pairqr svg[role=img]"));
    skew += 6 * 60 * 1000;
    await poll("the expired line", () => evaluate(`!!document.querySelector(".dialog.pairing .pairbody .notice.error")`), 10000);
    check.equal(await read(".dialog.pairing .rwho"), w.pairSubtitleExpired); check.ok((await text()).includes(w.pairExpired)); check.deepEqual(await evaluate(`[...document.querySelectorAll(".dialog.pairing .actions button")].map(item => item.textContent.trim())`), [w.close, w.pairNew]);
    await capture(`phones-${language}-pair-expired`); await headerEverywhere(`${language} expired`);
    await click(w.close, `document.querySelector(".dialog.pairing")`); await modalClosed();

    say("one, three and five phones, and a long name");
    await security(w); check.equal(await rows(), 1); await capture(`phones-${language}-one`);
    await addPhone("Ana's Pixel"); await addPhone("Office iPad"); await security(w); check.equal(await rows(), 3); await capture(`phones-${language}-three`);
    // Unpair shows under the pointer (the second row) and under the keyboard (the first row's button), and nowhere else.
    await evaluate(`document.querySelector(".settings-phones").scrollIntoView({ block: "center" })`); await settleMotion();
    const centre = await evaluate(`(() => { const box = document.querySelectorAll(".settings-phones .phone-row")[1].getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`);
    page().sendInputEvent({ type: "mouseMove", x: centre[0], y: centre[1] }); await wait(250);
    plain("Unpair under the pointer", await evaluate(`[...document.querySelectorAll(".settings-phones .phone-row .revoke")].map(item => getComputedStyle(item).opacity)`), ["0", "1", "0"]);
    await capture(`phones-${language}-three-hover`);
    page().sendInputEvent({ type: "mouseMove", x: 2, y: 2 }); await wait(250);
    // Focused as the keyboard focuses it, with the page acting as focused, so the focus ring shows in the capture.
    await focused(async () => {
    await evaluate(`document.querySelector(".settings-phones .settings-row button").focus()`); page().sendInputEvent({ type: "keyDown", keyCode: "Tab" }); page().sendInputEvent({ type: "keyUp", keyCode: "Tab" }); await wait(250);
    plain("the keyboard focus ring shows", await evaluate(`(() => { const s = getComputedStyle(document.querySelector(".settings-phones .phone-row .revoke")); return s.outlineStyle + " " + s.outlineWidth; })()`), "solid 2px");
    plain("Unpair under the keyboard", await evaluate(`[...document.querySelectorAll(".settings-phones .phone-row .revoke")].map(item => getComputedStyle(item).opacity)`), ["1", "0", "0"]);
    await capture(`phones-${language}-three-focus`);
    });
    await evaluate(`document.activeElement.blur()`);
    for (const [width, height] of [[480, 640], [360, 336]]) {
      await sizeWindow(width, height);
      try {
        await evaluate(`document.querySelector(".settings-phones").scrollIntoView({ block: "start" })`); await settleMotion();
        // At 480 px and under a row's meta is the paired date only, so the name has the row's width.
        plain(`only the paired date at ${width}`, await evaluate(`[...document.querySelectorAll(".settings-phones .phone-row .seen")].every(item => getComputedStyle(item).display === "none")`), true);
        await capture(`phones-${language}-three-${width}x${height}`);
      } finally { await sizeWindow(920, 640); }
    }
    await addPhone("Spare phone"); await addPhone("x".repeat(60) + " very long phone name"); await security(w);
    check.equal(await rows(), 5); check.ok((await text()).includes(w.phonesFull)); check.equal(await evaluate(`[...document.querySelectorAll(".settings-phones .btn")].find(item => item.textContent.trim() === ${JSON.stringify(w.phonesPair)}).disabled`), true);
    check.equal(await evaluate(`[...document.querySelectorAll(".settings-phones .sigtext .strong")].every(item => item.scrollWidth <= item.clientWidth || item.getAttribute("title") === item.textContent)`), true);
    check.equal(await evaluate(`document.querySelector(".settings-phones").scrollWidth <= document.querySelector(".settings-phones").clientWidth`), true);
    // Unpair's box ends where Pair's box ends (both rows pad 24 at the right).
    const edges = await evaluate(`(() => { const pair = [...document.querySelectorAll(".settings-phones .btn")].find(item => item.textContent.trim() === ${JSON.stringify(w.phonesPair)}).getBoundingClientRect(), unpair = document.querySelector(".settings-phones .phone-row .revoke").getBoundingClientRect(); return { pair: pair.right, unpair: unpair.right, height: unpair.height }; })()`);
    check.ok(Math.abs(edges.unpair - edges.pair) <= 1, `Unpair right ${edges.unpair} against Pair right ${edges.pair}`); check.equal(edges.height, 32);
    await capture(`phones-${language}-five-long`);
    for (const [width, height] of [[360, 336], [1920, 1080]]) {
      await sizeWindow(width, height);
      try {
        await settleMotion();
        if (width === 360) {
          // The section heading is brought under the tab bar, fully visible: its top is at or below the bar's bottom.
          await evaluate(`document.querySelector("#settings-security-title").scrollIntoView({ block: "start" })`); await settleMotion();
          const box = await evaluate(`(() => ({ heading: document.querySelector("#settings-security-title").getBoundingClientRect().top, bar: document.querySelector(".settings-nav-narrow").getBoundingClientRect().bottom }))()`);
          check.ok(box.heading >= box.bar - 0.5, `the heading's top ${box.heading} is under the tab bar's bottom ${box.bar}`);
        } else {
          // At wide windows the nav's first item and the first section's heading share their vertical centre.
          const centres = await evaluate(`(() => { const scroll = document.querySelector(".settings-scroll"), before = scroll.scrollTop; scroll.scrollTop = 0; const middle = node => { const box = node.getBoundingClientRect(); return box.top + box.height / 2; }; const result = { nav: middle(document.querySelector(".settings-nav-wide a")), heading: middle(document.querySelector(".settings-section > h2")) }; scroll.scrollTop = before; return result; })()`);
          check.ok(Math.abs(centres.nav - centres.heading) <= 1, `nav centre ${centres.nav} against heading centre ${centres.heading}`);
        }
        await capture(`phones-${language}-five-long-${width}x${height}`);
      } finally { await sizeWindow(920, 640); }
    }

    say("unpair asks first");
    await security(w); check.equal(await rows(), 5);
    // Unpair fades in over 120 ms once the keyboard is on its row, so its full opacity is waited for, not read one frame in.
    await evaluate(`document.querySelector(".settings-phones .phone-row .revoke").focus()`);
    await poll("Unpair shown on keyboard focus", async () => (await evaluate(`getComputedStyle(document.querySelector(".settings-phones .phone-row .revoke")).opacity`)) === "1", 3000); checks++;
    await evaluate(`document.querySelector(".settings-phones .phone-row .revoke").click()`); await poll("the question", () => exists(".dialog"));
    const first = await read(".settings-phones .phone-row .strong");
    check.equal(await read(".dialog .h"), w.phoneUnpairTitle); check.ok((await text()).includes(w.phoneUnpairBody(first))); await capture(`phones-${language}-unpair-question`);
    await click(w.cancel, dialog); await poll("the question gone", async () => !(await exists(".dialog"))); plain("nothing was removed", (await phones()).length, 5);
    await evaluate(`document.querySelector(".settings-phones .phone-row .revoke").click()`); await poll("the question", () => exists(".dialog"));
    await click(w.phoneUnpair, dialog); await poll("one phone fewer", async () => (await rows()) === 4);
    plain("the service removed it", (await phones()).length, 4);
    await clearPhones();
  }
  // The page is still there for a moment when Vault leaves, and Settings asks for the phones every 3 seconds: it is refused, and finds no call missing.
  await running.stop(); plain("a call while Vault leaves", await evaluate(`vault.remotePhones().catch(error => String(error))`), { ok: false, code: "invalid" });
  await manager.close(); await service.shutdown(); await relay.close();
  console.log(`Vault phones smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
}

/**
 * What the command line also does, in the window (VAULT_SMOKE=manage, run on its own, in both languages, dark): the lines under Inactivity, Last app and Windows Hello; the Apps card
 * (a pending app, Allow, then Revoke, which asks first, then the revoked app); Restore backup in Settings, Data, merged into the open vault with the counts the command line prints;
 * the Conflicts row of the Account area and its list, restored and dismissed (the sync of the service is not set up here, so the main process answers the three calls with kept
 * versions); and a .env file imported into an environment entry, twice, so the second says the values are the same. Each screen is captured at the normal size and at 480 by 640.
 */
/** The console's client with the person's proof added where the service asks for it: a setting or an entry the service wants proven is sent again with the master password of this run. */
/** The master password the vault has now: a step that changes it (the recovery key) says so here. */
let vaultPassword;
// The calls the service always wants proven from the console (a setting only when it lengthens the idle time, so it is not here).
const ALWAYS = new Set(["entries.save", "entries.remove", "apps.allow", "import"]);
const proving = (api, secret) => {
  const proof = () => ({ masterPassword: secret ?? vaultPassword ?? password }), asking = new Set();
  // Any call the service wants proven is sent again with the proof as its last parameter (the one the client method declares), unless the call already carried one;
  // a call that always asks for it carries it from then on, so the service's count of requests is not doubled.
  const withProof = (parent, key, call, args) => {
    if (key.endsWith("exportToFile")) return call.call(parent, args[0], args[1], { ...args[2], proof: proof() });
    const index = call.length - 1; if (index < 0 || args[index] !== undefined) return undefined;
    const again = [...args]; while (again.length < index) again.push(undefined); again[index] = proof(); return call.apply(parent, again);
  };
  const wrap = (parent, key, call) => async (...args) => {
    if (asking.has(key)) { const sent = withProof(parent, key, call, args); if (sent) return sent; }
    try { return await call.apply(parent, args); } catch (error) {
      if (error?.code !== "proof_required") throw error;
      const sent = withProof(parent, key, call, args); if (!sent) throw error;
      if (ALWAYS.has(key)) asking.add(key); return sent;
    }
  };
  const cover = (target, path) => Object.fromEntries(Object.entries(target).map(([name, value]) => [name, typeof value === "function" ? wrap(target, path + name, value) : value && typeof value === "object" ? cover(value, path + name + ".") : value]));
  return cover(api, "");
};
async function manageScenario({ core, startService, as }) {
  service = await startService({ home });
  // On a machine that other work keeps at full load, the service in this process can stay silent for tens of seconds while it starts: connecting is tried again.
  for (let attempt = 0; !manager; attempt++) { try { manager = await as("vault-cli", "Vault CLI", "cosmic"); } catch (error) { if (attempt >= 8) throw error; await wait(5000); } }
  for (let attempt = 0; ; attempt++) { try { if (!(await manager.status()).created) await manager.create(password); break; } catch (error) { if (attempt >= 8) throw error; await wait(5000); } }
  await manager.settings.set(settings);
  const entry = core.newEntry("login"); entry.title = "Northwind Mail"; entry.fields = [{ id: "username", name: "Username", secret: false, value: "alex.rivera" }, { id: "password", name: "Password", secret: true, value: canary }, { id: "website", name: "Website", secret: false, value: "https://mail.northwind.example" }];
  const made = await core.createEnvelope(backupPassword);
  running = await launch(); app.emit("second-instance", {}, [], "");
  await listShown();
  const both = async (name, region) => {
    if (region) await evaluate(`document.querySelector(${JSON.stringify(region)})?.scrollIntoView({ block: "center" })`);
    await capture(name);
    await sizeWindow(480, 640);
    try { if (region) await evaluate(`document.querySelector(${JSON.stringify(region)})?.scrollIntoView({ block: "center" })`); await settleMotion(); await capture(`${name}-480x640`); } finally { await sizeWindow(920, 640); }
  };
  const appRow = id => `[...document.querySelectorAll(".settings-apps .app-row")].find(row => row.querySelector(".line").textContent.startsWith(${JSON.stringify(id + " ")}))`;
  const appsOpen = open => evaluate(`(() => { const head = document.querySelector(".settings-apps .fold"); if (head && head.getAttribute("aria-expanded") !== "${open}") head.click(); })()`).then(() => settleMotion());
  const inRow = (id, label) => poll(`${label} in the row of ${id}`, () => evaluate(`(() => { const row = ${appRow(id)}; const button = row && [...row.querySelectorAll("button")].find(item => !item.disabled && (item.textContent.trim() === ${JSON.stringify(label)})); if (!button) return false; button.click(); return true; })()`));
  const statusOf = async id => (await running.link.apps()).apps.find(item => item.id === id)?.status;
  const dialogClosed = () => poll("the dialog closed", async () => !(await exists(".dialog")));
  // A busy machine can make the service miss a second and the window start over at the list: the step then opens Settings again.
  const inSettings = async (w, anchor, ready) => { if (!(await exists(".settings-scroll"))) await reopenSettings(w); await openSettingsAnchor(anchor); if (ready) await poll(`${anchor} ready`, () => exists(ready)); await settleMotion(); };
  // A step that goes to the service can run past what the client waits on a machine kept at full load: the window then says so and the step is pressed again.
  const retrying = (w, again, title, expected, alsoOk) => poll(`the result for ${title}`, async () => {
    const now = await text(); if (now.includes(title) && (expected.every(part => now.includes(part)) || alsoOk.every(part => now.includes(part)))) return true;
    if (now.includes(w.unavailable)) await again();
    return false;
  }, 240000).then(() => settleMotion());
  const { randomUUID } = require("node:crypto");
  const kept = [{ id: randomUUID(), kind: "login", title: "Northwind Mail", deviceId: randomUUID(), time: new Date().toISOString(), deleted: false }, { id: randomUUID(), kind: null, title: "", deviceId: randomUUID(), time: new Date(Date.now() - 36e5).toISOString(), deleted: true }];
  let served = kept; const resolved = [];
  running.link.syncConflicts = async () => ({ ok: true, conflicts: served });
  running.link.syncConflictRestore = async id => { resolved.push(["restore", id]); served = served.filter(item => item.id !== id); return { ok: true }; };
  running.link.syncConflictDismiss = async id => { resolved.push(["dismiss", id]); served = served.filter(item => item.id !== id); return { ok: true }; };
  const tools = [];

  for (const language of ["en", "es"]) {
    say(`manage, ${language}`);
    await setting({ language, theme: "dark" }); const w = words[language];
    const tool = await as(`manage-tool-${language}`, `Manage tool ${language}`, "app"); tools.push(tool);
    plain("a new app is pending", await statusOf(`manage-tool-${language}`), "pending");

    say("Security: the lines under three rows, and the Apps card");
    await reopenSettings(w); await openSettingsAnchor("security"); await poll("the apps card", () => exists(".settings-apps:not([hidden]) .app-row")); await settleMotion();
    const lines = await evaluate(`[...document.querySelectorAll("#settings-security .settings-row")].map(row => [row.querySelector(".strong")?.textContent, row.querySelector(".line")?.textContent ?? null])`);
    for (const [title, line] of [[w.idleTitle, w.idleDetail], [w.lastAppTitle, w.lastAppDetail], [w.hello, w.helloDetail]]) plain(`the line under ${title}`, lines.find(row => row[0] === title)?.[1], line);
    check.equal(await evaluate(`document.querySelector("#settings-security .settings-row .line").scrollWidth <= document.querySelector("#settings-security .settings-row .scopy").clientWidth + 1`), true);
    plain("the Apps card title", await read(".settings-apps .strong"), w.appsTitle);
    const rowText = await evaluate(`${appRow(`manage-tool-${language}`)}.querySelector(".line").textContent`);
    check.ok(rowText.includes(w.appStatus("pending")), rowText);
    check.equal(await evaluate(`${appRow("vault-app")}.querySelectorAll("button").length`), 0);
    await both(`manage-${language}-security`, "#settings-security");
    plain("the Apps list is closed at first, with its count", await evaluate(`(() => { const card = document.querySelector(".settings-apps"), list = card.querySelector(".fold-list"); return [card.querySelector(".fold").getAttribute("aria-expanded"), Math.round(list.getBoundingClientRect().height), list.inert, Number(card.querySelector(".badge").textContent) === card.querySelectorAll(".app-row").length]; })()`), ["false", 0, true, true]);
    await both(`manage-${language}-apps-closed`, ".settings-apps");
    await appsOpen(true);
    plain("and opens whole", await evaluate(`(() => { const list = document.querySelector(".settings-apps .fold-list"), rows = list.querySelector(".fold-rows"); return [list.inert, Math.round(list.getBoundingClientRect().height) >= rows.scrollHeight - 1]; })()`), [false, true]);
    await both(`manage-${language}-apps-pending`, ".settings-apps");
    plain("the buttons of Data are one size", await evaluate(`new Set([...document.querySelectorAll("#settings-data .settings-row > .btn")].map(item => { const box = item.getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height)].join("x"); })).size`), 1);
    await both(`manage-${language}-data-rows`, "#settings-data");
    plain("every row is one height and every control one size", await evaluate(`(() => { const size = node => { const box = node.getBoundingClientRect(); return [box.width, box.height].map(Math.round); }, rows = [...document.querySelectorAll(".settings-row, .account-row")].filter(row => size(row)[1] && !row.closest("[inert]")); return [[...new Set(rows.map(row => Math.round(row.clientHeight)))], [...new Set(rows.flatMap(row => [...row.querySelectorAll(":scope > .btn, :scope > .select")]).filter(node => !node.closest(".phone-row")).map(node => size(node).join("x")))]]; })()`), [[64], ["144x36"]]);
    // One measure in the whole page: what is under a title starts at the same distance in every section, and every card starts and ends its content at the same place.
    for (const [width, height] of [[920, 640], [480, 640], [360, 336]]) {
      await sizeWindow(width, height); await settleMotion();
      const spaces = await evaluate(`(() => { const box = node => node.getBoundingClientRect(), near = value => Math.round(value), narrow = innerWidth < 760;
        const under = [...document.querySelectorAll(".settings-section")].map((section, i) => { const title = narrow && i === 0 ? document.querySelector(".settings-wrap .sectionhead h1") : section.querySelector("h2"); return near(box(section.children[1]).top - box(title).bottom); });
        const rows = [...document.querySelectorAll(".settings-row, .account-row, .account-banner")].filter(row => box(row).height > 0 && !row.closest("[inert]")).map(row => { const style = getComputedStyle(row); return [near(box(row).left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)), near(box(row).right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight))].join(); });
        const cards = [...document.querySelectorAll(".settings-section > .fg, .account-section")].flatMap(group => [...group.children].filter(node => box(node).height > 0).map((node, i, all) => i ? near(box(node).top - box(all[i - 1]).bottom) : 12));
        return [[...new Set(under)], new Set(rows).size, [...new Set(cards)]]; })()`);
      plain(`one spacing at ${width}`, spaces, [[12], 1, [12]]);
    }
    await sizeWindow(920, 640);

    say("Allow, then Revoke asks first");
    await inSettings(w, "security", ".settings-apps:not([hidden]) .app-row"); await appsOpen(true);
    await inRow(`manage-tool-${language}`, w.appAllow); await poll("the app allowed", async () => (await statusOf(`manage-tool-${language}`)) === "granted"); await poll("the row says allowed", async () => (await evaluate(`${appRow(`manage-tool-${language}`)}.querySelector(".line").textContent`)).includes(w.appStatus("granted")));
    await settleMotion(); await both(`manage-${language}-apps-allowed`, ".settings-apps");
    // Revoke shows on the row under the pointer, in the error colour.
    await evaluate(`${appRow(`manage-tool-${language}`)}.scrollIntoView({ block: "center" })`); await settleMotion();
    const centre = await evaluate(`(() => { const box = ${appRow(`manage-tool-${language}`)}.getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`);
    page().sendInputEvent({ type: "mouseMove", x: centre[0], y: centre[1] }); await wait(250);
    plain("Revoke under the pointer", await evaluate(`getComputedStyle(${appRow(`manage-tool-${language}`)}.querySelector(".revoke")).opacity`), "1");
    await capture(`manage-${language}-apps-hover`);
    page().sendInputEvent({ type: "mouseMove", x: 2, y: 2 }); await wait(250);
    await evaluate(`${appRow(`manage-tool-${language}`)}.querySelector(".revoke").click()`); await poll("the question", () => exists(".dialog"));
    plain("the question", await read(".dialog .h"), w.appRevokeTitle); check.ok((await text()).includes(w.appRevokeBody(`Manage tool ${language}`)));
    await both(`manage-${language}-apps-revoke-question`);
    await click(w.cancel, dialog); await dialogClosed(); plain("nothing was revoked", await statusOf(`manage-tool-${language}`), "granted");
    await evaluate(`${appRow(`manage-tool-${language}`)}.querySelector(".revoke").click()`); await poll("the question", () => exists(".dialog"));
    await click(w.appRevoke, dialog); await dialogClosed(); await poll("the app revoked", async () => (await statusOf(`manage-tool-${language}`)) === "revoked");
    await poll("the row says revoked", async () => (await evaluate(`${appRow(`manage-tool-${language}`)}.querySelector(".line").textContent`)).includes(w.appStatus("revoked")));
    await settleMotion(); await both(`manage-${language}-apps-revoked`, ".settings-apps");

    say("Change master password");
    await inSettings(w, "security", ".settings-apps:not([hidden]) .app-row");
    const passwordRow = await evaluate(`(() => { const row = [...document.querySelectorAll("#settings-security .settings-row")].find(item => item.querySelector(".strong")?.textContent === ${JSON.stringify(w.passwordChangeTitle)}); return row ? [row.querySelector(".line")?.textContent, [...row.querySelectorAll("button")].map(item => item.textContent.trim())] : null; })()`);
    check.deepEqual(passwordRow, [w.passwordChangeDetail, [w.passwordChangeAction]]);
    await both(`manage-${language}-password-row`, "#settings-security");
    await click(w.passwordChangeAction, `document.querySelector("#settings-security")`); await poll("the password dialog", () => exists(".dialog input[name=current]"));
    plain("the password dialog", await read(".dialog .h"), w.passwordChangeTitle);
    check.equal(await evaluate(`document.querySelectorAll(".dialog input[type=password]").length`), 3);
    await both(`manage-${language}-password-empty`);
    // Two different copies and a short password are said under their own field, before anything is sent.
    await type("current", password, dialog); await type("next", "short", dialog); await type("again", "short", dialog); await click(w.passwordChangeSubmit, dialog);
    await poll("the short one said", async () => (await text()).includes(w.passwordShort));
    await type("next", changed, dialog); await type("again", wrong, dialog); await click(w.passwordChangeSubmit, dialog); await poll("the mismatch said", async () => (await text()).includes(w.passwordMismatch));
    await both(`manage-${language}-password-mismatch`);
    // A wrong current password is named, and the field is emptied.
    await type("again", changed, dialog); await type("current", wrong, dialog); await click(w.passwordChangeSubmit, dialog); await poll("the wrong one said", async () => (await text()).includes(w.passwordWrong));
    plain("the wrong password is wiped", await evaluate(`document.querySelector('.dialog input[name="current"]').value`), "");
    await both(`manage-${language}-password-wrong`);
    // The right one (after the pause that follows a mistake) changes it: the dialog closes and the window says so.
    for (let attempt = 0; attempt < 8 && await exists(".dialog input[name=current]"); attempt++) {
      await wait(2200); if (!await exists(".dialog input[name=current]")) break;
      await type("current", password, dialog); await type("next", changed, dialog); await type("again", changed, dialog); await click(w.passwordChangeSubmit, dialog); await wait(300);
      // The next try, if any, starts only once this one was answered.
      await poll("the change answered", () => evaluate("!document.querySelector('.dialog[aria-busy]')"), 30000); await wait(1200);
    }
    await dialogClosed(); await poll("the change said", async () => (await text()).includes(w.passwordChanged)); plain("the change is a notice over the page", await evaluate(`[document.querySelector(".settings-page > .toast")?.getAttribute("role"), document.querySelector(".settings-page > .toast")?.classList.contains("error")]`), ["status", false]);
    await both(`manage-${language}-password-changed`, ".settings-page > .toast");
    // It really changed: the new one is the current one, and the old one is put back through the same bridge.
    check.deepEqual(await running.link.changePassword(changed, password, password), { ok: true });
    say("Restore backup into the open vault");
    fs.writeFileSync(saved.backup, JSON.stringify({ format: "vault-backup", version: 1, envelope: made.state, sealed: await core.encryptJson(made.key, { entries: [entry], chunks: [] }, "backup") }));
    await inSettings(w, "data");
    check.ok((await read("#settings-data .settings-card")).includes(w.restoreIntoTitle));
    await both(`manage-${language}-data`, "#settings-data");
    await click(w.restoreIntoAction, `document.querySelector("#settings-data")`); await poll("the restore window", () => exists(".dialog input[name=backup-password]"));
    plain("the restore window", await read(".dialog .h"), w.restoreIntoTitle);
    await both(`manage-${language}-restore-empty`);
    await click(w.restoreIntoAction, dialog); await poll("the file asked for", async () => (await text()).includes(w.backupFirst));
    await click(w.choose, dialog); await poll("the file chosen", () => evaluate(`document.querySelector('.dialog input[name="file"]').value === "backup.vault"`));
    await type("backup-password", wrong, dialog); await click(w.restoreIntoAction, dialog); await poll("the wrong password said", async () => (await text()).includes(w.backupWrong));
    await both(`manage-${language}-restore-wrong`);
    await type("backup-password", backupPassword, dialog); await click(w.restoreIntoAction, dialog);
    // The first language adds the entry; the second finds it already there, so its counts are the duplicates.
    const counts = language === "en" ? [1, 0] : [0, 1];
    // On a machine kept at full load the service can take longer than the client waits: the window says so, and pressing Restore again finds the entry already there.
    await poll("the counts", async () => {
      const now = await text(); if (now.includes(w.restoreIntoDone(...counts)) || now.includes(w.restoreIntoDone(0, 1))) return true;
      if (now.includes(w.unavailable)) { await type("backup-password", backupPassword, dialog); await click(w.restoreIntoAction, dialog); }
      return false;
    }, 240000);
    await both(`manage-${language}-restore-done`);
    await click(w.importDone, dialog); await dialogClosed();

    say("Account: the conflicts row and its list");
    served = kept; await reopenSettings(w); await poll("the conflicts row", () => exists("#settings-account .account-conflicts"));
    plain("the conflicts row", await read("#settings-account .account-conflicts strong"), w.conflictsRow(2));
    await both(`manage-${language}-conflicts-row`, "#settings-account .account-rows");
    await click(`${w.conflictsRow(2)}: ${w.conflictsReview}`, `document.querySelector("#settings-account")`); await poll("the conflicts list", () => exists(".dialog .conflict-row"));
    plain("two conflicts", await count(".dialog .conflict-row"), 2); plain("the title", await read(".dialog .h"), w.conflictsTitle);
    check.ok((await text()).includes(w.conflictDeleted)); check.ok((await text()).includes(w.conflictsBody));
    await both(`manage-${language}-conflicts-list`);
    await click(w.conflictRestoreOf("Northwind Mail"), dialog); await poll("restored", async () => (await text()).includes(w.conflictRestored));
    plain("restored one", resolved.at(-1)[0], "restore"); plain("one conflict left", await count(".dialog .conflict-row"), 1);
    await click(w.conflictDismiss, dialog); await poll("dismissed", async () => (await text()).includes(w.conflictsNone));
    plain("dismissed one", resolved.at(-1)[0], "dismiss"); plain("both were resolved", resolved.length, 2);
    await both(`manage-${language}-conflicts-none`);
    await click(w.close, dialog); await dialogClosed(); await poll("the row gone", async () => !(await exists("#settings-account .account-conflicts")));
    resolved.length = 0; served = kept;

    say(".env import");
    saved.importFile = path.join(scratch, `${language}.env`); fs.writeFileSync(saved.importFile, "API_TOKEN=aaaa1111bbbb\nDB_URL=postgres://db.example/app\n");
    await reopenSettings(w); await openSettingsAnchor("data"); await click(w.import, `document.querySelector("#settings-data")`); await showing(w.importTitle);
    await click(`${w.importSourceLabel}: ${w.importSourceName("auto")}`); await pick(w.importSourceName("dotenv"));
    await poll("the environment name", () => exists('input[name="project"]'));
    check.ok((await text()).includes(w.importSourceLine("dotenv"))); await both(`manage-${language}-env-start`);
    await click(w.importStart); await poll("the file asked for", async () => (await text()).includes(w.importFirst));
    await click(`${w.importFileLabel}: ${w.importDrop}`); await showing(`${language}.env`);
    await click(w.importStart); await poll("the name asked for", async () => (await text()).includes(w.importEnvProjectFirst));
    await type("project", `web-${language}`); await click(w.importStart);
    await retrying(w, () => click(w.importStart), w.importEnvTitle(`web-${language}`), [w.importEnvAdded(2), w.importEnvUnchanged(0), w.importEnvKept(0)], [w.importEnvUnchanged(2)]); check.ok((await text()).includes(w.importEnvFile(`${language}.env`)));
    await both(`manage-${language}-env-done`);
    await click(w.importAgain); await click(`${w.importSourceLabel}: ${w.importSourceName("auto")}`); await pick(w.importSourceName("dotenv"));
    await click(`${w.importFileLabel}: ${w.importDrop}`); await showing(`${language}.env`); await type("project", `web-${language}`); await click(w.importStart);
    await retrying(w, () => click(w.importStart), w.importEnvTitle(`web-${language}`), [w.importEnvAdded(0), w.importEnvUnchanged(2)], [w.importEnvAdded(0), w.importEnvUnchanged(2)]);
    await click(w.importDone); await listShown().catch(() => undefined);
    await poll("back in Settings", () => exists(".settings-scroll"));
  }
  for (const tool of tools) await tool.close().catch(() => undefined);
  console.log(`Vault manage smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
  await running.stop(); await manager.close(); await service.shutdown();
}
const ACCOUNT = "document.querySelector('#settings-account')";
const MENU = "document.querySelector('.popover')";
const menuEscape = () => evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
const SETTINGS_ANCHORS = ["account", "security", "data", "general"];
const ACCOUNT_SIZES = [[360, 336], [480, 640], [920, 640], [1920, 1080]];
const activeSettingsAnchor = name => exists(`.settings-nav a[href='#settings-${name}'][aria-current='location']`);

async function openSettingsAnchor(name) {
  await poll(`the ${name} anchor`, () => evaluate(`(() => {
    const link = [...document.querySelectorAll(".settings-nav a[href='#settings-${name}']")].find(item => item.getClientRects().length);
    if (!link) return false; link.click(); return true;
  })()`));
  await frame(); await poll(`${name} selected`, () => activeSettingsAnchor(name));
}

// Intentional overlap inside the brand stack is outside these groups. The compared boxes are sibling rows, controls or labels.
const accountOverlaps = () => evaluate(`(() => {
  const found = [], selectors = [".account-banner", ".account-rows", ".account-rows > div", ".settings-card > div", ".settings-nav", ".popover .menu"];
  for (const group of document.querySelectorAll(selectors.join(","))) {
    const children = [...group.children].filter(child => child.getClientRects().length);
    for (let i = 0; i < children.length; i++) for (const other of children.slice(i + 1)) {
      const a = children[i].getBoundingClientRect(), b = other.getBoundingClientRect();
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)
        found.push([group.className, children[i].className.toString(), other.className.toString()]);
    }
  }
  return found;
})()`);

async function accountMatrixShot(language, state, prepare = async () => {}) {
  for (const [width, height] of ACCOUNT_SIZES) {
    const tag = `r2-${language}-${state}-${width}x${height}`;
    await sizeWindow(width, height); await prepare(width);
    // A menu that grew when the account arrived moves back inside the window on the next frame.
    await frame();
    await fits(tag); plain(`${tag}: overlapping rows and controls`, await accountOverlaps(), []);
    await capture(tag);
  }
  await sizeWindow(920, 640);
}

const accountNotice = state => poll(`the ${state} Account notice`, async () => {
  const visible = await evaluate("[...document.querySelectorAll('#settings-account .account-notice')].filter(node => node.getClientRects().length).map(node => node.dataset.state)");
  return visible.length === 1 && visible[0] === state;
});
const accountNoticeScope = "document.querySelector('#settings-account .account-notice')";
const syncSwitch = checked => poll(`the sync switch ${checked ? "on" : "off"}`, () => exists(`#settings-account [role='switch'][aria-checked='${checked}']`));

async function accountStateShot(language, tag, state, verify = async () => {}) {
  if (state) await accountNotice(state);
  await accountMatrixShot(language, `account-${tag}`, async () => {
    await openSettingsAnchor("account");
    if (state) await evaluate("document.querySelector('#settings-account .account-notice')?.scrollIntoView({ block: 'nearest' })");
    check.equal(await count("#settings-account .account-path"), 1);
    check.equal(await count("#settings-account .account-local button"), 1);
    check.equal(await count("#settings-account .account-notice"), state ? 1 : 0);
    await verify();
  });
}

/** Fixtures change the service answers at the request boundary. The renderer, IPC and Local row still run normally. */
async function accountStateMatrix(language, w) {
  const signedOut = { signedIn: false, email: null, displayName: null, sync: false, managedSync: null, storage: null, storageStale: false, lastSynced: null, computers: 0, pending: 0, conflicts: 0, problem: null };
  const healthy = { ...signedOut, signedIn: true, email: SAMPLE_EMAIL, displayName: SAMPLE_NAME, sync: true, managedSync: true, storage: { used: 1.8e9, pool: 5e9 } };
  const ready = { path: "C:\\Users\\Ana\\AppData\\Local\\Cosmic\\apps\\Vault", isDefault: true, revision: 4, state: "ready", problem: null };
  const localFailure = (state, problem) => ({ ...ready, isDefault: false, state, problem });
  const c = (patch = {}) => ({ ...healthy, ...patch });
  const longPath = "C:\\Users\\Ana\\".padEnd(200, "x");
  const unc = "\\\\SERVER\\Vault\\Department\\Team\\Archive\\2026\\Vault";
  const longEmail = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;
  check.equal(longEmail.length, 254);
  let account = signedOut, local = ready, accountRead = 0, localRead = 0, release;
  const gate = new Promise(done => { release = done; });
  const realAccount = service.sync.accountStatus, realLocal = service.sync.localStatus;
  service.sync.accountStatus = async () => { accountRead++; await gate; return account; };
  service.sync.localStatus = async () => { localRead++; return local; };
  const load = async (next, folder = ready) => {
    const before = [accountRead, localRead]; account = next; local = folder;
    // This matrix opens Settings faster than a person can, and the service's per-app limit can then answer "slow down": Vault shows it is out of reach and comes
    // back on the list, so a load that did not land is opened again (three tries), not waited on for ever.
    const fresh = async () => accountRead > before[0] && localRead > before[1] &&
      await read(".account-path") === folder.path && (next.signedIn ? (await read(".account-banner")).includes(next.email) : (await read(".account-banner")).includes(w.connectCosmic));
    for (let attempt = 1; ; attempt++) {
      await poll("Vault in reach", async () => running.link.snapshot().phase === "ready", 90000); await reopenSettings(w);
      try { await poll("fresh Account and Local status", fresh, 45000); break; } catch (error) { if (attempt === 3) throw error; }
    }
    await frame();
  };
  try {
    await reopenSettings(w); await poll("the Local path during Account loading", async () => await read(".account-path") === ready.path);
    await accountStateShot(language, "loading"); release();
    await showing(w.connectCosmic); await accountStateShot(language, "signed-out");
    await click(w.backToList); await listShown();
    await accountMatrixShot(language, "menu-signed-out", async () => {
      await click(w.menu); await poll("signed-out menu", async () => (await read(".account-menu-item"))?.includes(w.signedOut));
    }); await menuEscape();

    const cases = [
      ["signed-in-off", c({ sync: false })], ["on", healthy],
      ["no-name", c({ displayName: null })],
      ["long-name", c({ displayName: "Ana Ruiz de la Fuente del Departamento de Administración Internacional" })],
      ["long-email", c({ email: longEmail })],
      ["long-path", healthy, { ...ready, path: longPath }], ["unc", healthy, { ...ready, path: unc }],
      ["acceptance", c({ problem: "sync_acceptance_required" }), ready, "sync_acceptance_required", w.problemAcceptance, w.acceptInBrowser],
      ["plan-missing", c({ managedSync: false, problem: "sync_plan_required" }), ready, "sync_plan_required", w.problemPlan, w.retryAccount],
      ["expired", c({ problem: "sync_signin_required" }), ready, "sync_signin_required", w.problemSignIn, w.connect],
      ["expired-signed-out", { ...signedOut, sync: true, problem: "sync_signin_required" }, ready, "sync_signin_required", w.problemSignIn],
      ["storage-full", c({ problem: "sync_storage_full", storage: { used: 4.9e9, pool: 5e9 } }), ready, "sync_storage_full", w.problemFull, w.retryAccount],
      ["unreachable", c({ problem: "unavailable", storageStale: true }), ready, "unavailable", w.problemOther, w.retryAccount],
      ["account-taken", c({ sync: false, problem: "sync_dataset_exists" }), ready, "sync_dataset_exists", w.takenAlert, w.signOut],
      ["pending", c({ pending: 2 })],
      ["local-checking", healthy, localFailure("checking", null), "checking", w.loadingLocal],
      ["local-moving", healthy, localFailure("moving", null), "moving", w.movingLocal],
      ["local-missing", signedOut, localFailure("missing", "local_missing"), "local_missing", w.localMissing, w.useDefault],
      ["local-offline", signedOut, localFailure("offline", "local_offline"), "local_offline", w.localMissing, w.useDefault],
      ["local-permission", healthy, localFailure("permission", "local_permission"), "local_permission", w.localPermission, w.retryAccount],
      ["local-changed", healthy, localFailure("changed", "local_changed"), "local_changed", w.localChanged, w.retryAccount],
      ["local-incomplete", healthy, localFailure("incomplete", "local_incomplete"), "local_incomplete", w.localIncomplete, w.retryAccount],
      ["local-cleanup", healthy, localFailure("ready", "local_cleanup"), "local_cleanup", w.localCleanup, w.retryAccount],
      ["priority", c({ pending: 2, problem: "sync_storage_full" }), localFailure("missing", "local_missing"), "local_missing", w.localMissing, w.useDefault],
    ];
    for (const [tag, next, folder, state, sentence, action] of cases) {
      await load(next, folder);
      if (sentence) await showing(sentence);
      if (state) {
        await accountNotice(state);
        const actions = await evaluate(`[...${accountNoticeScope}.querySelectorAll('button')].map(node => node.textContent.trim() || node.getAttribute('aria-label'))`);
        check.ok(actions.length <= 2, `${tag} has at most two notice actions`);
        if (action) check.ok(actions.includes(action), `${tag} offers ${action}`);
        if (!["local_missing", "local_offline"].includes(state)) check.equal(actions.includes(w.useDefault), false);
      }
      if (next.signedIn) await syncSwitch(next.sync);
      else check.equal(await count("#settings-account [role=switch]"), 0);
      if (tag === "no-name") check.equal(await evaluate(`document.querySelector('.account-banner').textContent.split(${JSON.stringify(SAMPLE_EMAIL)}).length - 1`), 1);
      if (tag === "long-path" || tag === "unc") {
        const details = await evaluate(`(() => { const node = document.querySelector('.account-path'); return [node.title, node.getAttribute('aria-label') ?? node.textContent]; })()`);
        plain(`${tag}: full path in tooltip and accessible text`, details, [folder.path, folder.path]);
      }
      await accountStateShot(language, tag, state, async () => {
        if (tag === "on") {
          const narrow = await evaluate("innerWidth < 540"), free = language === "es" ? "3,2" : "3.2";
          const presentation = await evaluate(`(() => {
            const visible = selector => document.querySelector(selector).getClientRects().length > 0;
            const banner = document.querySelector('.account-banner');
            return [visible('.account-usage .account-meter'), visible('.account-usage-short'),
              document.querySelector('.account-usage').getAttribute('aria-label'), banner.getBoundingClientRect().height >= 70,
              visible('.account-mark'), visible('.account-brand'),
              [...banner.querySelectorAll('img')].every(image => image.naturalWidth > 0 && new URL(image.src).protocol === 'app:')];
          })()`);
          const bannerWidth = await evaluate("document.querySelector('.account-banner').clientWidth");
          plain("approved Account layout", presentation, [!narrow, narrow, w.storageFree(`${free} GB`, "5 GB"), true, bannerWidth >= 370, bannerWidth >= 460, true]);
        }
        if (tag === "long-path" || tag === "long-email") {
          const selector = tag === "long-path" ? ".account-path" : ".account-banner .account-email";
          const el = `document.querySelector('${selector}')`;
          plain(`${tag}: only the visible value is shortened`, await evaluate(`(() => { const node = ${el}; return [node.scrollWidth > node.clientWidth, getComputedStyle(node).textOverflow, node.title === node.getAttribute('aria-label')]; })()`), [true, "ellipsis", true]);
        }
        if (tag === "long-name") {
          const layout = await evaluate(`(() => {
            const name = document.querySelector('.account-name'), box = name.parentElement;
            return [name.getBoundingClientRect().right <= box.getBoundingClientRect().right && getComputedStyle(name).textOverflow === 'ellipsis', box.getAttribute('aria-label').includes(name.textContent)];
          })()`);
          plain("long name does not collide with other controls", layout, [true, true]);
        }
      });
    }

    await requestWindow();
    for (const [tag, percentage, tone] of [["0", 0, "normal"], ["50", 50, "normal"], ["75", 75, "normal"], ["over75", 75.01, "high"], ["89-9", 89.9, "high"], ["90", 90, "full"], ["100", 100, "full"], ["over-quota", 125, "full"]]) {
      await load(c({ storage: { used: Math.round(5e9 * percentage / 100), pool: 5e9 } }));
      await poll(`the ${tag} meter`, () => exists(".account-usage [role=meter]"));
      const usage = await evaluate(`(() => { const room = document.querySelector('.account-usage'), meter = room.querySelector('[role=meter]'); return [room.dataset.tone, Number.parseFloat(meter.querySelector('span').style.width), getComputedStyle(room.querySelector('.account-usage-full')).color, getComputedStyle(meter.querySelector('span')).backgroundColor]; })()`);
      plain(`${tag}: unrounded threshold and bounded meter`, [usage[0], Math.round(usage[1] * 100) / 100], [tone, Math.min(100, percentage)]);
      if (tone !== "normal") plain(`${tag}: meter and text share the warning colour`, usage[2], usage[3]);
      await accountStateShot(language, `quota-${tag}`);
    }
    for (const [tag, storage, phrase] of [["zero", { used: 1.8e9, pool: 0 }, w.storageNone], ["unknown", { used: 1.8e9, pool: null }, w.storageUsed(language === "es" ? "1,8 GB" : "1.8 GB")], ["unavailable", null, w.storageUnavailable]]) {
      await load(c({ storage })); await showing(phrase);
      check.equal(await count(".account-usage [role=meter]"), 0);
      check.equal(/NaN|Infinity/.test(await read(".account-usage")), false);
      await accountStateShot(language, `quota-${tag}`, storage ? undefined : "storage_unknown");
    }

    await requestWindow(); await load(healthy);
    for (const anchor of SETTINGS_ANCHORS) await accountMatrixShot(language, `settings-${anchor}`, async width => {
      await openSettingsAnchor(anchor);
      const nav = await evaluate("[...document.querySelectorAll('.settings-nav')].filter(node => node.getClientRects().length).map(node => node.className)");
      check.equal(nav.length, 1); check.match(nav[0], width < 760 ? /settings-nav-narrow/ : /settings-nav-wide/);
      check.equal(await count(".settings-column > section"), 4);
    });
    await click(w.backToList); await listShown();
    await accountMatrixShot(language, "menu-signed-in", async () => {
      await click(w.menu); await poll("signed-in menu", async () => (await read(".account-menu-item"))?.includes(SAMPLE_EMAIL));
    }); await menuEscape();
  } finally {
    release(); service.sync.accountStatus = realAccount; service.sync.localStatus = realLocal;
  }
}

/** The service allows each app a number of requests a minute, and the matrices use most of one. A new minute starts before the real flows. */
const requestWindow = () => wait(61000);
/** Drive pickers, sign-in, foreground acceptance, first sync and disconnect against the real service and a synthetic Cosmic account. */
async function accountScenario() {
  const { fakeQuantum } = await import(pathToFileURL(path.join(root, "packages", "service", "test", "fake-quantum.mjs")).href);
  for (const language of ["en", "es"]) {
    const w = words[language];
    say(`Account and Settings at four sizes (${language})`);
    await setting({ language });
    await openSettings(w, w.menuSettings);
    const before = (await manager.settings.get()).lockWithLastApp, save = service.settings.save;
    try {
      service.settings.save = async () => { throw new Error("Synthetic settings write failure"); };
      const firstRow = () => evaluate(`(() => { const r = document.querySelector("#settings-security .settings-row").getBoundingClientRect(); return [r.left, r.top, r.width]; })()`), still = await firstRow();
      await click(w.lastAppTitle);
      await poll("the error notice at the foot of Settings", () => exists(".settings-page > .toast.error[role=alert]"));
      await settleMotion();
      plain("the notice moves nothing in the page", await firstRow(), still);
      for (const [width, height] of [[360, 336], [564, 640], [768, 640], [920, 640], [1920, 1080]]) {
        await sizeWindow(width, height); await settleMotion();
        const placed = await evaluate(`(() => { const page = document.querySelector(".settings-page").getBoundingClientRect(), column = document.querySelector(".settings-column").getBoundingClientRect(), r = document.querySelector(".settings-page > .toast").getBoundingClientRect(); return { inside: r.left >= column.left - 0.5 && r.right <= column.right + 0.5, foot: Math.round(page.bottom - r.bottom), centred: Math.abs((r.left - column.left) - (column.right - r.right)) <= 1, focused: !!document.activeElement.closest(".toast") }; })()`);
        plain(`${width}x${height}: at the foot and centred on the column of the choices, and the keyboard stays where it was`, placed, { inside: true, foot: 24, centred: true, focused: false });
      }
      await sizeWindow(920, 640);
      // At the end of the page the last row stands clear of the notice.
      await evaluate(`document.querySelector(".settings-scroll").scrollTop = 1e6`);
      plain("the page scrolls past the notice", await evaluate(`[...document.querySelectorAll(".settings-column .settings-row")].at(-1).getBoundingClientRect().bottom <= document.querySelector(".settings-page > .toast").getBoundingClientRect().top`), true);
      await evaluate(`document.querySelector(".settings-scroll").scrollTop = 0`);
      await wait(6000);
      plain("an error stays", await exists(".settings-page > .toast.error"), true);
      await evaluate(`document.querySelector(".settings-page > .toast button").click()`);
      await poll("the notice closed", async () => !(await exists(".settings-page > .toast")));
      plain("nothing moves when it goes", await firstRow(), still);
      check.equal(await evaluate(`document.querySelector('#settings-security [aria-label="${w.lastAppTitle}"]').getAttribute('aria-checked')`), String(before));
      check.equal((await manager.settings.get()).lockWithLastApp, before);
    } finally { service.settings.save = save; }
    await requestWindow(); await accountStateMatrix(language, w); await requestWindow();

    const cosmic = await fakeQuantum(), owner = cosmic.account(SAMPLE_EMAIL);
    owner.displayName = SAMPLE_NAME; owner.poolBytes = 5e9;
    owner.missingPolicies = [{ id: "terms", version: "2026-10-09", path: "/terms" }];
    process.env.VAULT_QUANTUM_API = cosmic.api; process.env.VAULT_QUANTUM_SITE = cosmic.api;
    try {
      await openSettings(w); await showing(w.connectCosmic);
      const original = await manager.local.status();
      saved.folder = undefined;
      plain("cancelled picker", await evaluate("window.vault.localChange()"), { ok: false, code: "cancelled" });
      plain("cancelled picker preserves Local", await manager.local.status(), original);
      const external = path.join(scratch, `external-${language}`);
      saved.folder = external; fs.mkdirSync(external);
      await click(w.change, ACCOUNT);
      await poll("Local moved", async () => (await read(".account-path")) === external);
      check.equal((await manager.local.status()).path, external);
      await moveAway(external, `${external}-offline`);
      await reopenSettings(w); await accountNotice("local_missing");
      check.equal(await read(".account-path"), external);
      await click(w.useDefault, accountNoticeScope);
      await poll("the vault returned to the default Local path", async () => (await read(".account-path")) === home);
      check.equal((await manager.status()).unlocked, true);
      fs.mkdirSync(external); await click(w.change, ACCOUNT);
      await poll("Local moved again", async () => (await read(".account-path")) === external);

      opened.length = 0;
      await click(w.connect, ACCOUNT); await accountNotice("signing");
      const signin = await poll("Cosmic sign-in URL", () => opened.find(url => new URL(url).pathname === "/authorize/"));
      await accountStateShot(language, "signing", "signing");
      await click(w.openAgain, accountNoticeScope); await poll("the same sign-in page", () => opened.filter(url => url === signin).length === 2);
      await click(w.cancel, accountNoticeScope); await gone(w.signingBody);
      opened.length = 0; await click(w.connect, ACCOUNT);
      await signInFor(cosmic);
      await accountNotice("sync_acceptance_required"); await showing(SAMPLE_NAME, SAMPLE_EMAIL);

      const browserPath = language === "es" ? "/es/" : "/";
      const before = opened.length;
      running.window.emit("focus"); await click(w.acceptInBrowser, accountNoticeScope);
      await accountStateShot(language, "accepting", "accepting");
      const openedPage = await poll("the localized account page", () => opened.slice(before).find(url => new URL(url).pathname === browserPath));
      check.equal(new URL(openedPage).origin, new URL(cosmic.api).origin);
      check.ok(opened.slice(before).every(url => new URL(url).pathname === browserPath));
      await click(w.openAgain, accountNoticeScope); await poll("the acceptance page reopened", () => opened.filter(url => url === openedPage).length === 2);
      await poll("policy read while active", () => cosmic.counters.legal >= 1);
      running.window.emit("blur"); await wait(400); const paused = cosmic.counters.legal; await wait(2500); check.equal(cosmic.counters.legal, paused);
      await click(w.cancel, accountNoticeScope); await accountNotice("sync_acceptance_required");
      check.equal((await manager.account.status()).signedIn, true);
      await click(w.acceptInBrowser, accountNoticeScope); await accountNotice("accepting");
      owner.missingPolicies = []; cosmic.wake(); running.window.emit("focus");
      await gone(w.acceptingBody); await gone(w.problemAcceptance); await syncSwitch(false);

      await click(w.syncTitle, ACCOUNT); await showing(w.startTitle, w.startBody, w.startKeep);
      await accountMatrixShot(language, "account-first");
      await click(w.cancel, MODAL); await gone(w.startTitle); await syncSwitch(false);
      // Local keeps the external folder and Cosmic is off. Nothing here is refused any more: each step is read back from the service and from the row the person sees.
      const bothState = async () => {
        const [account, folder] = [await manager.account.status(), await manager.local.status()];
        return { sync: account.sync, cosmic: account.problem, path: folder.path, isDefault: folder.isDefault, folder: folder.problem };
      };
      const matches = (found, expected) => Object.entries(expected).every(([key, want]) => typeof want === "function" ? want(found[key]) : found[key] === want);
      // Reads the service every second at most (it allows 240 calls a minute) until it reports what is expected, then states the finding.
      const reaches = async (what, expected, act, ms = 120000) => {
        const end = Date.now() + ms;
        for (;;) {
          if (act) await act();
          const found = await bothState();
          if (matches(found, expected)) { checks++; return found; }
          if (Date.now() > end) plain(what, found, expected);
          await wait(act ? 3000 : 1000);
        }
      };
      const none = value => value === null, some = value => typeof value === "string" && value.length > 0;
      const rowPath = async expected => { await poll("the Local row", async () => (await read(".account-path")) === expected); };
      const row = "document.querySelector('#settings-account .account-local')";
      // The one visible notice that carries this text, and its state, whichever code the service gave.
      const noticeWith = text => poll(`the notice with "${text}"`, async () => {
        const visible = await evaluate("[...document.querySelectorAll('#settings-account .account-notice')].filter(node => node.getClientRects().length).map(node => [node.dataset.state, node.textContent])");
        return visible.length === 1 && visible[0][1].includes(text) ? visible[0][0] : false;
      });
      const core = await import(pathToFileURL(path.join(root, "packages", "core", "dist", "index.js")).href);
      const made = [];
      const edit = async title => { const note = core.newEntry("note"); note.title = title; note.note = "Synthetic sync fixture"; await manager.entries.save(note, 0); made.push(note.id); };
      const syncNow = () => manager.sync.now().then(() => true, () => false);
      // The window shows what the service reports now, with no notice, before a capture of a healthy state.
      const settled = async (checked = true) => {
        await reopenSettings(w); await syncSwitch(checked);
        await poll("no notice on the Account section", async () => (await count("#settings-account .account-notice")) === 0);
      };
      const folderPublished = folder => fs.existsSync(path.join(folder, "Vault Sync"));

      // 1. External folder, then Cosmic on.
      await click(w.syncTitle, ACCOUNT); await click(w.startSync, MODAL); await syncSwitch(true);
      await reaches("external folder, then Cosmic on", { sync: true, cosmic: none, path: external, isDefault: false, folder: none });
      check.equal(folderPublished(external), true); check.equal(owner.datasets.size, 1);
      // 2. Both on and healthy: the folder row, the sync row with its usage and no notice.
      await rowPath(external); check.equal(await exists("#settings-account .account-usage"), true);
      await settled(); await accountStateShot(language, "both-on");
      const dataset = [...owner.datasets.keys()];

      // 3. The folder is lost while Cosmic is healthy, then "Use default".
      await moveAway(external, `${external}-away`);
      await reopenSettings(w); await accountNotice("local_missing"); await syncSwitch(true);
      await reaches("folder lost, Cosmic healthy", { sync: true, cosmic: none, path: external, isDefault: false, folder: some });
      await rowPath(external); check.equal(await exists("#settings-account .account-usage"), true);
      await accountStateShot(language, "both-folder-lost", "local_missing");
      await click(w.useDefault, accountNoticeScope);
      await poll("the default Local path with sync on", async () => (await read(".account-path")) === home);
      await reaches("default folder with Cosmic on", { sync: true, cosmic: none, path: home, isDefault: true, folder: none });
      plain("returning to the default keeps the Cosmic vault", [...owner.datasets.keys()], dataset);
      await settled(); await accountStateShot(language, "both-default-folder");

      // 4. Choosing an external folder with Cosmic on.
      const second = `${external}-b`; fs.mkdirSync(second); saved.folder = second;
      await click(w.change, row); await rowPath(second);
      await reaches("folder chosen with Cosmic on", { sync: true, cosmic: none, path: second, isDefault: false, folder: none });
      check.equal(folderPublished(second), true); plain("choosing a folder keeps the Cosmic vault", [...owner.datasets.keys()], dataset);
      await settled(); await accountStateShot(language, "both-folder-chosen");

      // 5. Cosmic offline with the folder healthy.
      cosmic.controls.unavailable = true;
      try {
        await edit(`Offline edit ${language}`); await syncNow();
        await reaches("Cosmic offline, folder healthy", { sync: true, cosmic: some, path: second, isDefault: false, folder: none }, undefined, 30000);
        await reopenSettings(w); const code = await noticeWith(w.problemOther); await syncSwitch(true);
        await rowPath(second); await accountStateShot(language, "both-cosmic-offline", code);
        check.equal((await bothState()).folder, null);
      } finally { cosmic.controls.unavailable = false; }
      await reaches("Cosmic back online", { sync: true, cosmic: none, path: second, isDefault: false, folder: none }, syncNow);
      await settled(); await accountStateShot(language, "both-cosmic-back");

      // 6. Cosmic storage full with the folder healthy.
      owner.full = true;
      try {
        await edit(`Full edit ${language}`); await syncNow();
        await reaches("Cosmic full, folder healthy", { sync: true, cosmic: some, path: second, isDefault: false, folder: none }, undefined, 30000);
        await reopenSettings(w); const code = await noticeWith(w.problemFull); await syncSwitch(true);
        await rowPath(second); await accountStateShot(language, "both-cosmic-full", code);
        check.equal((await bothState()).folder, null);
      } finally { owner.full = false; }
      await reaches("Cosmic has room again", { sync: true, cosmic: none, path: second, isDefault: false, folder: none }, syncNow);
      await reopenSettings(w); await gone(w.problemFull);

      // 7. The folder changed while Cosmic is on: another external folder, and one with a very long path.
      const third = path.join(scratch, `external-${language}-c`); fs.mkdirSync(third); saved.folder = third;
      await click(w.change, row); await rowPath(third);
      await reaches("folder changed while Cosmic is on", { sync: true, cosmic: none, path: third, isDefault: false, folder: none });
      plain("changing the folder keeps the Cosmic vault", [...owner.datasets.keys()], dataset);
      const long = path.join(scratch, `external-${language}-long-${"folder-".repeat(17)}`); fs.mkdirSync(long); saved.folder = long;
      await click(w.change, row); await rowPath(long);
      await reaches("a very long folder path with Cosmic on", { sync: true, cosmic: none, path: long, isDefault: false, folder: none });
      check.equal(long.length > 150, true);
      await settled(); await accountStateShot(language, "both-long-path");

      const options = () => evaluate("[...document.querySelectorAll('#modal .checkbox input')].map(input => input.checked)");
      await click(w.syncTitle, ACCOUNT); await showing(w.turnOffTitle);
      plain("switch off leaves both choices unchecked", await options(), [false, false]);
      await accountMatrixShot(language, "account-disconnect-confirmation");
      await click(w.turnOffYes, MODAL); await gone(w.turnOffTitle); await syncSwitch(false);
      plain("switch off keeps the account", [(await manager.account.status()).signedIn, (await manager.account.status()).sync], [true, false]);
      await reaches("sync off with an external folder", { sync: false, cosmic: none, path: long, isDefault: false, folder: none });
      check.equal(folderPublished(long), true); await rowPath(long);
      await settled(false); await accountStateShot(language, "external-sync-off");
      await click(w.syncTitle, ACCOUNT); await click(w.startSync, MODAL); await syncSwitch(true);
      plain("enabling again resumes the same vault", [...owner.datasets.keys()], dataset);
      await reaches("sync on again with the external folder", { sync: true, cosmic: none, path: long, isDefault: false, folder: none });
      const signOut = () => click(w.signOut, "document.querySelector('.account-banner')");
      await signOut(); await showing(w.turnOffTitle, w.removeCopies, w.signOutToo);
      plain("Sign out preselected alone", await options(), [false, true]);
      await accountMatrixShot(language, "account-sign-out-confirmation");
      await click(w.cancel, MODAL); await gone(w.turnOffTitle); await syncSwitch(true);
      await signOut(); await click(w.turnOffYes, MODAL); await showing(w.connectCosmic);
      plain("signing out turns off sync", [(await manager.account.status()).signedIn, (await manager.account.status()).sync], [false, false]);
      plain("signing out leaves the folder", [(await manager.local.status()).path, (await manager.local.status()).isDefault], [long, false]);
      // The rest of the run starts from the default folder and without the entries made here.
      saved.folder = home; await click(w.change, row); await rowPath(home);
      for (const id of made) { const found = await manager.entries.get(id); await manager.entries.remove(id, found.version); }
    } finally {
      delete process.env.VAULT_QUANTUM_API; delete process.env.VAULT_QUANTUM_SITE; await cosmic.close();
    }
  }
  await setting({ language: "en" }); await sizeWindow(920, 640);
}

async function openSettings(w, item = w.accountTitle) {
  if (await exists(".popover")) await menuEscape();
  await click(w.menu);
  await click(item, MENU);
  await poll("Settings", () => exists("#settings-account .account-banner"));
}
async function reopenSettings(w) {
  if (await exists(".settings-scroll")) { await click(w.backToList); await listShown(); }
  await openSettings(w);
}
async function signInFor(cosmic, email = SAMPLE_EMAIL) {
  const url = await poll("the sign-in page", () => opened.findLast(item => item.startsWith(`${cosmic.api}/authorize`)));
  opened.length = 0;
  check.equal((await fetch(cosmic.issue(url, email).callback)).ok, true);
}

/**
 * The encrypted copy from Settings, Data (VAULT_SMOKE=export, run on its own): with 0, 1 and 200 entries in both languages, the length limits, a mismatch, a file that already
 * exists, a destination inside the vault's own folder, the save dialog closed, the work going on (and held while the save dialog is open), leaving the page and locking while it runs,
 * Enter and Escape, and then each copy restored into a second, empty profile with the same entries. The locked screen's export comes with the erase piece.
 */
async function exportScenario({ connect, startService, tokens }) {
  service = await startService({ home }); manager = proving(await connect({ home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" }, tokens: tokens(), heartbeatMs: 2000 }));
  await manager.create(password); await manager.settings.set(settings);
  running = await launch(); app.emit("second-instance", {}, [], "");
  await listShown();
  const sheet = (from, to) => "name,url,username,password\r\n" + Array.from({ length: to - from + 1 }, (_, at) => { const n = from + at; return [`Site ${n}`, `https://site${n}.example.com`, `ana.ruiz+${n}@example.com`, randomBytes(18).toString("base64")].join(","); }).join("\r\n") + "\r\n";
  const retrying = async work => { for (let attempt = 0; ; attempt++) { try { return await work(); } catch (error) { if (error?.code !== "rate_limited" || attempt > 30) throw error; await wait(2000); } } };
  const entriesNow = async () => (await retrying(() => manager.entries.list()));
  const grow = async to => { const have = (await entriesNow()).length; if (have < to) await retrying(() => manager.import("chrome", sheet(have + 1, to))); plain(`the vault holds ${to}`, (await entriesNow()).length, to); };
  const shrink = async to => { for (const row of (await entriesNow()).slice(to)) await retrying(() => manager.entries.remove(row.entry.id, row.version)); plain(`the vault holds ${to}`, (await entriesNow()).length, to); };
  const digest = async api => createHash("sha256").update(JSON.stringify((await api.entries.list()).map(row => [row.entry.title, row.entry.fields.map(field => field.value)]).sort())).digest("hex");
  const alertShows = line => poll(`the alert "${line}"`, () => evaluate(`[...document.querySelectorAll('[role=alert]')].some(node => node.textContent.trim() === ${JSON.stringify(line)})`));
  const noAlert = () => poll("no alert", () => evaluate(`document.querySelectorAll('[role=alert]').length === 0`));
  const typed = name => evaluate(`document.querySelector('input[name="${name}"]')?.value.length ?? -1`);
  const idle = () => poll("the page idle", () => evaluate(`!document.querySelector('[aria-busy]') && !document.querySelector('input[name="export-password"]')?.disabled`));
  const fields = (first, second = first) => type("export-password", first).then(() => type("export-repeat", second));
  const submitButton = (w) => click(w.exportAction);
  const dialogs = () => backupDialog.calls;
  // Each size draws the state again from its start (`trigger`), as a person at that size would meet it; what `trigger` returns runs after the capture.
  const matrix = async (language, state, trigger) => {
    for (const [width, height] of ACCOUNT_SIZES) {
      const tag = `r5a-${language}-${state}-${width}x${height}`;
      await sizeWindow(width, height); const after = trigger ? await trigger() : undefined; await fits(tag); await columnHeadFits(tag); await capture(tag); if (after) await after();
    }
    await sizeWindow(920, 640);
  };
  // The main process is done with an export when another can start: a call made meanwhile answers "busy".
  const finished = async () => {
    backupDialog.answer = async () => undefined;
    await poll("the export to be over", async () => (await evaluate(`window.vault.exportBackup({ password: ${JSON.stringify("x".repeat(15))}, proof: { masterPassword: ${JSON.stringify("x".repeat(15))} } })`)).code !== "busy");
  };
  const key = async (name, selector) => {
    if (selector) await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await focused(async () => { for (const type of name === "Enter" ? ["rawKeyDown", "char", "keyUp"] : ["rawKeyDown", "keyUp"]) page().sendInputEvent({ type, keyCode: type === "char" ? "\r" : name }); await frame(); });
  };
  const header = file => JSON.parse(fs.readFileSync(file, "utf8").split("\n", 1)[0]);
  const settingsData = async w => {
    await openSettings(w, w.menuSettings); await openSettingsAnchor("data");
    plain("the Data rows", await evaluate(`[...document.querySelectorAll('#settings-data .settings-row .strong')].map(node => node.textContent)`), [w.passwordsTitle, w.exportRow, w.restoreIntoTitle, w.eraseVault]);
    const heights = await evaluate(`[...document.querySelectorAll('#settings-data .settings-row .btn')].slice(0, 2).map(node => [Math.round(node.getBoundingClientRect().height), node.classList.contains("primary")])`);
    plain("both controls are the same size and neither is the main one", heights, [[36, false], [36, false]]);
  };
  // Every copy asks for the person first, with Vault open too: the master password here, then the backup password.
  const openPage = async (w, language) => {
    await click(w.exportAction, "document.querySelector('#settings-data')"); await poll("the export page asks for the master password", () => exists("input[name=export-master]"));
    plain("the open page says why it asks", await evaluate(`document.querySelector("#screen").textContent.includes(${JSON.stringify(w.exportConfirmNote)})`), true);
    if (language) await matrix(language, "confirm");
    await type("export-master", password); await click(w.continue); await poll("the export page", () => exists("input[name=export-password]"));
    plain("the backup step no longer shows the master password", await exists("input[name=export-master]"), false);
  };
  const backToSettings = async w => { await click(w.back); await poll("Settings, Data", () => exists("#settings-data")); };
  const toList = async w => { await click(w.backToList); await listShown(); };

  const copies = [];
  for (const language of ["en", "es"]) {
    const w = words[language];
    await setting({ language });
    for (const count of language === "en" ? [0, 1, 200] : [200, 1, 0]) {
      say(`the encrypted copy with ${count} entries (${language})`);
      if (language === "en") await grow(count); else await shrink(count);
      const full = count === 200, secret = count === 0 ? "n".repeat(15) : count === 1 ? randomBytes(30).toString("base64") : "L".repeat(128), target = path.join(scratch, `copy-${language}-${count}.vault`);
      const before = await digest(manager);
      await settingsData(w);
      if (full) await matrix(language, "data");
      await openPage(w, full ? language : undefined);
      check.equal(await exists("[aria-busy]"), false);
      if (full) await matrix(language, "empty");

      // The length limits and the mismatch are said under the field, before any dialog.
      const asked = dialogs();
      for (const length of [14, 129]) {
        await fields("p".repeat(length)); await submitButton(w); await alertShows(w.passwordShort);
        plain(`${length} characters open no dialog`, [dialogs(), await typed("export-password")], [asked, length]);
      }
      if (full) await matrix(language, "short", async () => { await fields("p".repeat(14)); await submitButton(w); await alertShows(w.passwordShort); });
      const differs = secret.slice(0, -1) + (secret.endsWith("z") ? "y" : "z");
      await fields(secret, differs); await submitButton(w); await alertShows(w.passwordMismatch);
      plain("a mismatch opens no dialog", dialogs(), asked);
      if (full) await matrix(language, "mismatch", async () => { await fields(secret, differs); await submitButton(w); await alertShows(w.passwordMismatch); });
      await fields(secret); await noAlert();

      if (full) {
        // A file that already exists is not replaced, and the same page tries again.
        const existing = path.join(scratch, `existing-${language}.vault`); fs.writeFileSync(existing, "synthetic existing file");
        const refused = line => async () => { await fields(secret); await submitButton(w); await alertShows(line); await idle(); };
        backupDialog.answer = async () => existing; await refused(w.sheetExists)();
        plain("the existing file is untouched", fs.readFileSync(existing, "utf8"), "synthetic existing file"); await matrix(language, "exists", refused(w.sheetExists));
        // A destination inside the vault's own folder is refused, and nothing is made there.
        const inside = path.join(home, `inside-${language}.vault`);
        backupDialog.answer = async () => inside; await refused(w.localPrivate)();
        check.equal(fs.existsSync(inside), false); await matrix(language, "inside", refused(w.localPrivate));
        plain("what was typed stays after a failure", [await typed("export-password"), await typed("export-repeat")], [128, 128]);
        // The dialog closed: nothing failed, nothing is said and the passwords stay.
        const closed = dialogs(); backupDialog.answer = async () => undefined; await submitButton(w); await poll("the dialog", async () => dialogs() === closed + 1); await idle(); await noAlert();
        plain("closing the dialog keeps the passwords", [await typed("export-password"), await typed("export-repeat")], [128, 128]);
        // The work in progress, held while the save dialog is open, at every size; closing the dialog then leaves the form as it was.
        await matrix(language, "working", async () => {
          let go; const hold = new Promise(done => { go = done; }), seen = dialogs(); backupDialog.answer = () => hold;
          await fields(secret); await submitButton(w); await showing(w.exportWorking); await poll("the dialog", async () => dialogs() > seen);
          return async () => { backupDialog.answer = async () => undefined; go(undefined); await idle(); await noAlert(); };
        });
        // The double click makes one export, the form is still, and leaving the page does not fail anything.
        let release; const held = new Promise(done => { release = done; }), calls = dialogs();
        backupDialog.answer = () => held;
        await evaluate(`(() => { const button = [...document.querySelectorAll("button")].find(node => node.textContent.trim() === ${JSON.stringify(w.exportAction)}); button.click(); button.click(); })()`);
        await showing(w.exportWorking);
        await poll("the dialog", async () => dialogs() >= calls + 1);
        check.equal(await evaluate(`document.querySelector('input[name="export-password"]').disabled`), true);
        check.equal(await evaluate(`[...document.querySelectorAll("button")].find(node => node.textContent.trim() === ${JSON.stringify(w.exportAction)}).disabled`), true);
        // Leaving the page while it runs cancels it: back on Settings at once, and nothing is written when the dialog closes.
        await backToSettings(w);
        plain("nothing typed stays after leaving", await evaluate(`[...document.querySelectorAll("input")].filter(node => node.name.startsWith("export-")).length`), 0);
        release(target); await finished(); check.equal(fs.existsSync(target), false);
        // The held dialog and the probe of `finished` are the only two the double click and the rest asked for.
        plain("a double click opened one dialog", dialogs() - calls, 2);
        // Locking while it runs cancels it too: the locked screen shows, and nothing is written.
        await openPage(w); await fields(secret);
        let again; const heldAgain = new Promise(done => { again = done; }); backupDialog.answer = () => heldAgain; await submitButton(w); await showing(w.exportWorking);
        await manager.lock(); await running.link.refresh(true); await showing(w.lockedTitle);
        again(target); await finished(); check.equal(fs.existsSync(target), false);
        await manager.unlock(password); await running.link.refresh(true); await listShown();
        await settingsData(w); await openPage(w); await fields(secret);
      }

      // The copy itself: Enter, a click or a double click starts it, and it ends on Settings with the line, nothing typed left, and the file where the dialog said.
      backupDialog.answer = async () => target;
      const started = dialogs();
      if (count === 0) {
        await key("Enter", 'input[name="export-repeat"]');
        const pressed = await poll("Enter to ask for the dialog", async () => dialogs() > started).then(() => true, () => false);
        if (!pressed) await evaluate(`document.querySelector("form").requestSubmit()`);
        say(`Enter ${pressed ? "reached the form from the keyboard" : "was sent to the form by requestSubmit"}`);
      } else await submitButton(w);
      await poll("Settings with the saved line", () => evaluate(`!!document.querySelector('#settings-data [role=status]')?.textContent.includes(${JSON.stringify(w.exportSaved)})`));
      if (full) await matrix(language, "saved");
      plain("nothing typed stays in the page", [await evaluate(`[...document.querySelectorAll("input")].filter(node => node.name.startsWith("export-")).length`), await evaluate(`[...document.querySelectorAll("input")].every(node => node.value === "")`)], [0, true]);
      await poll("the file", () => fs.existsSync(target) && fs.statSync(target).size > 0);
      const info = header(target); plain("the copy's header", [info.format, info.version, info.counts.entries], ["vault-backup", 2, count]);
      check.equal(fs.readFileSync(target, "utf8").includes(secret), false);
      plain("the vault is as it was", [await digest(manager), (await manager.status()).unlocked], [before, true]);
      copies.push({ target, secret, count, before });
      // Escape on a page that waits leaves it and keeps nothing.
      if (count === 1) {
        await openPage(w); await fields(secret); await key("Escape", 'input[name="export-password"]');
        await poll("Settings after Escape", async () => !(await exists("input[name=export-password]")) && await exists("#settings-data"));
      }
      await toList(w);
    }
  }
  // Every copy opens in a second, empty profile with the same entries.
  for (const [index, copy] of copies.entries()) {
    say(`restoring copy ${index + 1} of ${copies.length} in a second profile`);
    const peerPassword = randomBytes(24).toString("base64"), peerHome = path.join(scratch, `peer-${index}`), peerService = await startService({ home: peerHome }), peer = proving(await connect({ home: peerHome, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" }, tokens: tokens(), heartbeatMs: 2000 }), peerPassword);
    try {
      await peer.create(peerPassword);
      const restored = await retrying(() => peer.restoreFromFile(copy.target, copy.secret));
      plain(`copy ${index + 1} restored`, [restored.imported, (await peer.entries.list()).length, await digest(peer)], [copy.count, copy.count, copy.before]);
    } finally { await peer.close().catch(() => undefined); await peerService.shutdown(); }
  }
  await retrying(() => setting({ language: "en" })); await sizeWindow(920, 640);
  console.log(`Vault export smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
  await running.stop(); await retrying(() => manager.close()); await service.shutdown();
}

/** Real service operations in a temporary home, with both generations of the synthetic Cosmic server. */
async function eraseScenario({ connect, startService, core, tokens, as }) {
  const { fakeQuantum } = await import(pathToFileURL(path.join(root, "packages", "service", "test", "fake-quantum.mjs")).href);
  const { createFake } = await import(pathToFileURL(path.join(root, "packages", "service", "test", "fake-app-copy.mjs")).href);
  const legacy = await fakeQuantum();
  let copy, modern, peer, peerService, reader, offset = 0, slice = 0, holdCloud = false;
  const clock = () => Date.now() + offset;
  const boot = () => startService({ home, now: clock, idleMs: 1e12, presenceMs: 1e12 });
  const managerApp = { id: "vault-cli", name: "Vault CLI", kind: "cosmic" };
  const scope = "document.querySelector('#screen')";
  const wordField = "input[name=erase-word]";
  const copiesSwitch = '#screen button[role="switch"]';
  const copiesState = () => evaluate(`document.querySelector(${JSON.stringify(copiesSwitch)})?.getAttribute("aria-checked") ?? null`);
  const fieldValue = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`);
  const operation = () => running.link.service().erase.progress();
  const state = name => settle(`service erase state ${name}`, async () => { const view = await operation(); return view.state === name && view; });
  const waitForm = () => poll("the erase confirmation", () => exists(wordField));
  const order = (w, fromSettings) => fromSettings ? click(w.erase, "document.querySelector('#settings-data')") : pickFrom(w.menu, w.erase);
  const fileHash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const inventory = folder => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(row => row.isFile()).map(row => {
    const file = path.join(row.parentPath, row.name);
    return [path.relative(folder, file), fileHash(file)];
  }).sort();
  const otherFolder = path.join(scratch, "another-folder");
  fs.mkdirSync(otherFolder);
  fs.writeFileSync(path.join(otherFolder, "untouched.txt"), "unrelated folder contents");
  const otherFiles = inventory(otherFolder), unrelated = path.join(home, "store", "unrelated.txt");
  const untouched = () => {
    plain("other folder contents are unchanged", inventory(otherFolder), otherFiles);
    plain("unrelated file in the private store remains", fs.readFileSync(unrelated, "utf8"), "unrelated store contents");
  };
  const key = async (name, selector, modifiers = 0) => {
    if (selector) await evaluate(`document.querySelector(${JSON.stringify(selector)})?.focus()`);
    await focused(async () => {
      const space = name === "Space", enter = name === "Enter";
      const event = { key: space ? " " : name, code: name, windowsVirtualKeyCode: space ? 32 : enter ? 13 : name === "Tab" ? 9 : 27, modifiers }, inspector = page().debugger;
      await inspector.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...(space || enter ? { text: space ? " " : "\r" } : {}) });
      await inspector.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      await frame();
    });
  };
  async function matrix(language, label, prepare) {
    for (const [width, height] of ACCOUNT_SIZES) {
      const tag = `r5-erase-${language}-${label}-${width}x${height}`;
      await evaluate("window.__eraseFocus = document.activeElement");
      await sizeWindow(width, height);
      await prepare?.();
      check.equal(await evaluate(`(() => {
        const focus = window.__eraseFocus; delete window.__eraseFocus;
        return !focus?.isConnected || focus === document.activeElement;
      })()`), true);
      await fits(tag);
      await columnHeadFits(tag);
      plain(`${tag}: one scrollbar at most`, await evaluate(`(() => { const screen = document.querySelector("#screen"), inner = screen.querySelector(".columnscroll"); return !inner || screen.scrollHeight <= screen.clientHeight + 1; })()`), true);
      plain(`${tag}: labels and facts fit side by side`, await evaluate(`[...document.querySelectorAll(".xrow")].every(row => {
        const label = row.querySelector("strong"), fact = row.querySelector(".val");
        return !label || !fact || label.getBoundingClientRect().right <= fact.getBoundingClientRect().left + 1;
      })`), true);
      await capture(tag, false);
    }
    await sizeWindow(920, 640);
  }
  function clockStep(ms = 61000) {
    offset += ms;
    copy.setClock(clock());
  }
  async function note(title) {
    const entry = core.newEntry("note"); entry.title = title; entry.note = "Synthetic erase fixture";
    await manager.entries.save(entry, 0);
  }
  async function make(title) {
    clockStep();
    await manager.create(password); await note(title);
    await running.link.refresh(true); await listShown();
  }
  async function settingsPage(w) {
    await openSettings(w, w.menuSettings); await openSettingsAnchor("data");
  }
  async function confirm(w, fromSettings) {
    if (fromSettings) await settingsPage(w);
    await order(w, fromSettings); await waitForm();
    check.equal(await fieldValue(wordField), "");
    check.equal(await evaluate('document.activeElement === document.querySelector("#screen h1")'), true);
    check.equal(await exists(".titlebar .tool"), false);
  }
  async function removeCopies(w) {
    check.equal(await copiesState(), "false");
    await click(w.removeCopies, scope);
    await showing(w.legacyCopies);
  }
  async function submit(w, method = "click") {
    // A sync commit replaces the whole private store folder, so the file that erase must leave is put there right before it.
    fs.writeFileSync(unrelated, "unrelated store contents");
    if (method === "paste") {
      await evaluate(`document.querySelector(${JSON.stringify(wordField)}).focus()`);
      await focused(() => page().debugger.sendCommand("Input.insertText", { text: w.word }));
      check.equal(await fieldValue(wordField), w.word);
    } else await type("erase-word", w.word);
    if (method === "enter") await key("Enter", wordField);
    else if (method === "double") await evaluate(`(() => {
      const button = document.querySelector("#screen form button[type=submit]"); button.click(); button.click();
    })()`);
    else await click(w.erase, scope);
  }
  async function end(w, expected, tail) {
    const view = await state("complete");
    plain("service erase result", view.result, expected);
    if (tail) await showing(w.erased, tail); else await showing(w.erased, w.welcomeTitle);
    plain("the three ways to start after erase", await evaluate("[...document.querySelectorAll('#screen form button')].map(node => node.getAttribute('aria-label') ?? node.textContent.trim())"), [w.createNew, w.useExisting, `${w.useCosmic} ${w.cloudTag}`]);
    await poll("the focus on Create new", () => evaluate(`document.activeElement?.textContent.trim() === ${JSON.stringify(w.createNew)}`));
    check.equal(await exists(".erow, .popover, .keybox, #overlay > *, #modal > *, #sheet > *"), false);
    const status = await settle("the manager reports an empty vault", async () => { const status = await manager.status(); return !status.created && status; });
    const account = await manager.account.status(), local = await manager.local.status();
    plain("state after erase", [status.created, status.unlocked, status.hello.enabled, account.signedIn, account.sync, local.isDefault], [false, false, false, false, false, true]);
    plain("settings survive erase", await manager.settings.get(), settings);
    await manager.present();
    untouched();
    return view;
  }
  async function signIn(cosmic, address, withSync = true) {
    process.env.VAULT_QUANTUM_API = cosmic.api; process.env.VAULT_QUANTUM_SITE = cosmic.api;
    const flow = await manager.sync.quantum.signIn(cosmic.api, cosmic.api), { callback } = cosmic.issue(flow.url, address);
    check.equal((await fetch(callback)).ok, true);
    await manager.sync.quantum.wait(flow.id);
    if (withSync) await manager.sync.setupQuantum();
    await running.link.refresh(true);
  }
  async function backup(w, language, proof, masterPassword = password, tag = proof) {
    const locked = proof !== "open", target = path.join(scratch, `erase-copy-${language}-${tag}.vault`);
    const alreadyVerified = hello.verified;
    const hadCopies = await copiesState() !== null;
    await click(w.exportAction, scope);
    if (locked) {
      await poll("isolated export proof", () => exists("input[name=export-master]"));
      check.equal(await unlocked(), false);
      await matrix(language, `export-proof-${proof}`);
      if (proof === "hello") await click(w.hello, scope);
      else { await type("export-master", masterPassword); await click(w.continue, scope); }
    } else {
      // An open vault asks for the master password too, and stays open.
      await poll("export proof", () => exists("input[name=export-master]"));
      await type("export-master", masterPassword); await click(w.continue, scope);
    }
    await poll("the backup password", () => exists("input[name=export-password]"));
    check.equal(await unlocked(), !locked);
    await matrix(language, `export-password-${tag}`);
    await type("export-password", backupPassword); await type("export-repeat", backupPassword);
    if (proof === "password") {
      const calls = backupDialog.calls;
      backupDialog.answer = async () => undefined;
      await click(w.exportAction, scope);
      await poll("the save dialog was cancelled", async () => backupDialog.calls === calls + 1 && !await exists("#screen [aria-busy=true]"));
      check.equal(await unlocked(), false);
      check.equal(fs.existsSync(target), false);
      await click(w.cancel, scope); await waitForm();
      check.equal(await fieldValue(wordField), "");
      await click(w.exportAction, scope); await type("export-master", masterPassword); await click(w.continue, scope);
      await type("export-password", backupPassword); await type("export-repeat", backupPassword);
    }
    if (proof === "password") {
      const existsAlready = path.join(scratch, `existing-locked-copy-${language}.vault`);
      fs.writeFileSync(existsAlready, "existing contents");
      backupDialog.answer = async () => existsAlready;
      await click(w.exportAction, scope); await showing(w.sheetExists);
      check.equal(await unlocked(), false);
      plain("a failed locked export leaves the destination untouched", fs.readFileSync(existsAlready, "utf8"), "existing contents");
      await matrix(language, "export-locked-refused");
    }
    backupDialog.answer = async () => target;
    await click(w.exportAction, scope);
    await waitForm(); await showing(w.exportSaved);
    plain("the saved status is inside the row with the Export button", await evaluate(`(() => {
      const row = [...document.querySelectorAll("#screen .erase-option")].find(node => node.querySelector("button")?.textContent === ${JSON.stringify(w.exportAction)});
      return row?.querySelector('[role="status"]')?.textContent;
    })()`), w.exportSaved);
    if (hadCopies) check.equal(await copiesState(), "false");
    check.equal(await fieldValue(wordField), "");
    check.equal(await unlocked(), !locked);
    plain("isolated Windows Hello was invoked only when chosen", hello.verified - alreadyVerified, proof === "hello" ? 1 : 0);
    const info = JSON.parse(fs.readFileSync(target, "utf8").split("\n", 1)[0]);
    plain("the encrypted backup header", [info.format, info.version, info.counts.entries], ["vault-backup", 2, 1]);
    check.equal(fs.readFileSync(target, "utf8").includes(backupPassword), false);
    await matrix(language, `export-saved-${tag}`);
    return target;
  }
  async function cancelled(w, language, approval, reason, email) {
    const result = await state("cancelled");
    plain("service cancelled the same operation", [result.id, result.reason], [approval.id, reason]);
    await waitForm(); await showing(w.intact);
    check.equal((await manager.status()).created, true);
    check.equal(await fieldValue(wordField), "");
    check.equal(await copiesState(), "false");
    await matrix(language, `approval-${reason}`);
    await click(w.cancel, scope); await showing(w.lockedTitle);
    await manager.unlock(password); await running.link.refresh(true); await listShown();
    plain("entries after approval ended", (await manager.entries.list()).map(row => row.entry.title), ["Approval fixture"]);
    plain("the original Cosmic copy is still active", [...copy.inspect(modern.account(email).accountId).account.apps.get("vault").copies.values()].map(item => item.state), ["active"]);
    untouched();
  }
  async function approve(address, url) {
    const browser = new URL(url), session = "synthetic-site";
    check.equal(browser.origin, modern.api);
    copy.grant(session, { accountId: modern.account(address).accountId, kind: "site" });
    return copy.answer("POST", `/v1${browser.pathname}`, { Cookie: `session=${session}`, Origin: modern.api, "X-Quantum-Csrf": "test-csrf" });
  }
  const approvalPage = () => poll("the Cosmic approval page", () => opened.findLast(url => new URL(url).pathname.startsWith("/account/copy-erase/")));
  const actions = async (...given) => plain("the service actions visible in the window", await evaluate(`[...document.querySelectorAll("#screen button:not([aria-label])")].map(button => button.textContent.trim()).filter(Boolean).sort()`), given.sort());
  const defaults = { folder: "default", cosmic: "not_requested", signOut: "not_signed_in" };

  try {
    modern = await fakeQuantum({ copy: ({ method, path: route, headers, bytes, accountId, computer, chain, bearer }) => {
      copy.grant(bearer, { accountId, computer, chain, device: computer });
      return copy.answer(method, route, headers, bytes);
    } });
    copy = createFake({ clock: clock(), site: modern.api, sliceClock: () => holdCloud ? (slice += 2000) : 0 });
    process.env.VAULT_QUANTUM_API = modern.api; process.env.VAULT_QUANTUM_SITE = modern.api;
    service = await boot(); manager = proving(await as("vault-cli", "Vault CLI", "cosmic"));
    await manager.create(password); await manager.settings.set(settings);
    fs.writeFileSync(unrelated, "unrelated store contents");
    running = await launch(); app.emit("second-instance", {}, [], "");
    await listShown();
    for (const language of ["en", "es"]) {
      const spanish = language === "es";
      const wordsHere = words[language];
      const w = { ...wordsHere, word: spanish ? "BORRAR" : "DELETE", erased: wordsHere.eraseDone, waiting: wordsHere.eraseApproval, intact: wordsHere.eraseIntact,
        legacyCopies: wordsHere.eraseLegacy, skip: wordsHere.eraseSkip, retryErase: wordsHere.retryAccount,
        openApproval: wordsHere.eraseOpen, retained: wordsHere.eraseFolderKept, closedCopies: wordsHere.eraseCloudPending };
      clockStep(); await setting({ language });
      if (spanish) await make("Locked fixture"); else await note("Locked fixture");
      say(`locked erase and isolated export (${language})`);
      if (!spanish) await manager.hello.enable(password);
      await manager.lock(); await running.link.refresh(true); await showing(w.lockedTitle);
      plain("the locked screen offers the fixture’s Windows Hello", await evaluate(`[...document.querySelectorAll("#screen button")].some(node => node.textContent.trim() === ${JSON.stringify(w.hello)})`), !spanish);
      plain("the locked screen has only its title and password actions", await evaluate(`[
        document.querySelector("#screen h1").textContent,
        [...document.querySelectorAll("#screen button")].map(button => button.getAttribute("aria-label") || button.textContent.trim()),
        document.querySelectorAll("#screen .link").length]`), [w.lockedTitle, spanish ? [w.reveal, w.unlock] : [w.reveal, w.unlock, w.hello], 0]);
      if (!spanish) plain("Windows Hello sits centred right below the field, as a quiet button", await evaluate(`(() => {
        const field = document.querySelector("#screen .input"), hello = document.querySelector("#screen .dialcard .btn.quiet");
        const a = field.getBoundingClientRect(), b = hello.getBoundingClientRect();
        return [Math.abs((a.left + a.right) - (b.left + b.right)) <= 1, Math.round(b.top - a.bottom), hello.classList.contains("primary")];
      })()`), [true, 16, false]);
      await sizeWindow(360, 336);
      const dots = ".titlebar .tool", master = '#screen input[name="password"]';
      await type("password", "half typed", scope);
      await key("Tab", ".titlebar .wc", 8);
      check.equal(await evaluate(`document.activeElement.matches(${JSON.stringify(dots)})`), true);
      await key("Enter");
      await poll("the locked menu", () => exists(".popover .menu-item"));
      plain("the locked menu rows", await evaluate(`[...document.querySelectorAll(".popover .menu-item")].map(row => [row.innerText.trim(), row.classList.contains("danger")])`), [[w.useRecovery, false], [w.erase, true]]);
      plain("the 180 px menu and both rows fit inside 360x336", await evaluate(`(() => {
        const menu = document.querySelector(".popover"), box = menu.getBoundingClientRect();
        return box.width === 180 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
          && [...menu.querySelectorAll(".menu-item")].every(item => item.getBoundingClientRect().bottom <= box.bottom);
      })()`), true);
      check.equal(await evaluate('document.activeElement === document.querySelector(".popover .menu-item")'), true);
      await key("Escape");
      check.equal(await exists(".popover"), false);
      check.equal(await evaluate(`document.activeElement.matches(${JSON.stringify(dots)})`), true);
      check.equal(await fieldValue(master), "half typed");
      await pickFrom(w.menu, w.useRecovery); await showing(w.recoveryUnlockTitle);
      check.equal(await exists(dots), false);
      check.equal(await evaluate('document.activeElement.matches("input[name=recovery]")'), true);
      await click(w.back, scope); await showing(w.lockedTitle);
      await sizeWindow(920, 640);
      await matrix(language, "locked");
      await confirm(w, false);
      await matrix(language, "confirm-locked");
      const api = running.link.service(), originalStart = api.erase.start;
      let starts = 0;
      api.erase.start = async input => {
        starts++;
        const result = await originalStart(input);
        if (!spanish) throw Object.assign(new Error("synthetic_lost_reply"), { code: "unavailable" });
        return result;
      };
      try {
        const disabled = () => evaluate('document.querySelector("#screen form button[type=submit]").disabled');
        for (const wrongWord of [spanish ? "DELETE" : "BORRAR", w.word.toLowerCase(), ` ${w.word}`, `${w.word} `]) {
          await type("erase-word", wrongWord);
          check.equal(await disabled(), true);
          await key("Enter", wordField);
        }
        check.equal(starts, 0);
        check.equal((await manager.status()).created, true);
        await type("erase-word", w.word);
        await evaluate(`document.querySelector(${JSON.stringify(wordField)}).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }))`);
        await key("Escape", wordField); await showing(w.lockedTitle);
        check.equal(starts, 0);
        await confirm(w, false);
        if (!spanish) await backup(w, language, "hello");
        await backup(w, language, "password");
        await submit(w, "double");
        await end(w, defaults);
        check.equal(starts, 1);
      } finally { api.erase.start = originalStart; }
      await matrix(language, "welcome");

      say(`create, export from Settings erase and remove external files (${language})`);
      await click(w.createNew, scope); await type("password", password); await type("repeat", password);
      await click(w.createButton, scope); await showing(w.recoveryTitle, w.saveSheet); await evaluate("document.querySelector('.checkbox input').click()"); await click(w.openVault, scope); await listShown();
      plain("create right after erase starts empty", (await manager.entries.list()).length, 0);
      await note("External folder fixture");
      await note("Undo fixture");
      const source = await rowOf("External folder fixture"), removed = await rowOf("Undo fixture");
      reader = await as(`erase-reader-${language}`, "Synthetic erase reader", "app");
      await manager.apps.allow(`erase-reader-${language}`);
      plain("the entry was removed with undo available", await evaluate(`window.vault.entryRemove(${JSON.stringify({ id: removed.entry.id, expected: removed.version })})`), { ok: true, undo: true });
      check.equal((await evaluate(`window.vault.entryOpen({ id: ${JSON.stringify(source.entry.id)} })`)).ok, true);
      check.equal((await evaluate(`window.vault.entryCopy({ id: ${JSON.stringify(source.entry.id)}, part: "note" })`)).ok, true);
      if (spanish) board.text = "unrelated clipboard contents";
      await set(".search input", "Old search");
      const folder = path.join(scratch, `external-${language}-${"folder".repeat(28)}`);
      fs.mkdirSync(folder);
      const selected = await manager.local.inspect(folder, "move");
      await manager.local.change(selected.selection, (await manager.local.status()).revision);
      const dataset = service.sync.exportDataset();
      const adjacent = path.join(folder, "Vault Sync", randomUUID()), userFile = path.join(folder, "unrelated.txt");
      fs.mkdirSync(adjacent); fs.writeFileSync(path.join(adjacent, "other.txt"), "different dataset"); fs.writeFileSync(userFile, "outside the dataset");
      const adjacentFiles = inventory(adjacent);
      await settingsPage(w);
      await poll("Settings shows the current entry count", async () => await read("#settings-data .settings-card.danger [role=status]") === w.eraseEntries(1));
      await matrix(language, "settings-data", () => openSettingsAnchor("data"));
      await order(w, true); await waitForm(); await matrix(language, "confirm-settings-external");
      check.equal(await evaluate(`[...document.querySelectorAll("#screen [title]")].some(node => node.title === ${JSON.stringify(folder)} && node.getAttribute("aria-label") === node.title)`), true);
      // Another preview replaces the first challenge without changing the vault. The app must
      // present fresh facts and require the word again, even when the old form has the exact word.
      await running.link.service().erase.preview();
      await submit(w); await showing(w.eraseChanged); await waitForm();
      check.equal(await fieldValue(wordField), "");
      plain("the stale challenge left the vault open and whole", [await unlocked(), (await manager.entries.list()).length], [true, 1]);
      await matrix(language, "confirm-stale");
      const openCopy = await backup(w, language, "open");
      await submit(w, "paste"); await end(w, { ...defaults, folder: "erased" });
      await poll("clipboard ownership respected after erase", () => board.text === (spanish ? "unrelated clipboard contents" : ""));
      const appAfter = (await manager.apps.list()).find(app => app.id === `erase-reader-${language}`);
      plain("the other app was revoked", [appAfter.status, appAfter.permissions], ["revoked", []]);
      await reader.close().catch(() => undefined); reader = undefined;
      check.equal(fs.existsSync(dataset), false);
      plain("the adjacent dataset was not touched", inventory(adjacent), adjacentFiles);
      plain("the file outside the dataset is unchanged", fs.readFileSync(userFile, "utf8"), "outside the dataset");

      say(`join after erase and leave an unreachable folder untouched (${language})`);
      const peerHome = path.join(scratch, `erase-peer-${language}`), joinFolder = path.join(scratch, `erase-join-${language}`);
      fs.mkdirSync(joinFolder);
      peerService = await startService({ home: peerHome });
      peer = proving(await connect({ home: peerHome, app: managerApp, tokens: tokens() }), password);
      await peer.create(password);
      const peerNote = core.newEntry("note"); peerNote.title = "Peer fixture"; await peer.entries.save(peerNote, 0);
      const selection = await peer.local.inspect(joinFolder, "move");
      await peer.local.change(selection.selection, (await peer.local.status()).revision);
      await peer.close(); await peerService.shutdown(); peer = undefined; peerService = undefined;
      saved.folder = joinFolder;
      await click(w.useExisting, scope); await click(w.vaultLocation, scope);
      await type("password", password); await click(w.open, scope); await listShown();
      plain("join after erase opens the peer vault", (await manager.entries.list()).map(row => row.entry.title), ["Peer fixture"]);
      check.equal(await fieldValue(".search input"), "");
      check.equal((await evaluate(`window.vault.entryOpen({ id: ${JSON.stringify(source.entry.id)} })`)).ok, false);
      check.equal((await evaluate(`window.vault.entryUndo({ id: ${JSON.stringify(removed.entry.id)} })`)).ok, false);
      const parked = `${joinFolder}-parked`;
      await moveAway(joinFolder, parked); const parkedFiles = inventory(parked);
      clockStep(); await confirm(w, true);
      await submit(w, "enter");
      const missing = await state("blocked");
      plain("the service detected the missing folder", [missing.phase, missing.problem, missing.code, missing.actions], ["folder_check", "folder", "local_missing", ["retry", "cancel", "erase_here"]]);
      await showing(w.erasing, w.eraseHere); await actions(w.retryErase, w.cancel, w.eraseHere);
      await matrix(language, "folder-missing");
      await click(w.eraseHere, scope); await end(w, { ...defaults, folder: "left_untouched" }, w.retained);
      await matrix(language, "welcome-files-remain");
      plain("the unreachable folder retained its encrypted files", inventory(parked), parkedFiles);

      say(`restore after erase and wait for Cosmic approval (${language})`);
      saved.backup = openCopy;
      await click(w.useExisting, scope); await click(w.backupChoice, scope); await click(w.choose, scope);
      await poll("the chosen backup is on the screen", () => exists("input[name=file].chosen"));
      await type("backup-password", backupPassword); await click(w.restoreButton, scope);
      await showing(w.recoveryTitle, w.saveSheet); await evaluate("document.querySelector('.checkbox input').click()"); await click(w.openVault, scope); await listShown();
      plain("restore after erase matches the backup", (await manager.entries.list()).map(row => row.entry.title), ["External folder fixture"]);
      await manager.lock(); await running.link.refresh(true); await showing(w.lockedTitle);
      await confirm(w, false); await submit(w); await end(w, defaults);
      await make("Approval fixture");
      const address = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;
      check.equal(address.length, 254);
      const email = spanish ? `e${address.slice(1)}` : address;
      await signIn(modern, email, false);
      await confirm(w, true);
      const emailValue = `[...document.querySelectorAll("#screen [title]")].find(node => node.title === ${JSON.stringify(email)})`;
      check.equal(await evaluate(`${emailValue}?.getAttribute("aria-label")`), email);
      check.equal(await exists('#screen [role="switch"]'), false);
      await matrix(language, "confirm-signed-in-sync-off", async () => {
        check.equal(await evaluate(`(() => { const email = ${emailValue}; return email.scrollWidth > email.clientWidth && getComputedStyle(email).textOverflow === "ellipsis"; })()`), true);
      });
      await click(w.cancel, scope); await click(w.backToList); await listShown();
      await manager.sync.setupQuantum();
      fs.writeFileSync(unrelated, "unrelated store contents");
      const beforeApproval = inventory(path.join(home, "store"));
      const beginApproval = async () => {
        opened.length = 0;
        await confirm(w, true); await removeCopies(w); await submit(w);
        const view = await state("approval"), url = await approvalPage();
        await showing(w.waiting);
        check.equal(view.approveUrl, url);
        check.equal(new URL(url).origin, modern.api);
        await actions(w.openApproval, w.cancel);
        plain("no private store file changed while waiting", inventory(path.join(home, "store")), beforeApproval);
        return view;
      };
      const first = await beginApproval();
      await click(w.openApproval, scope);
      await poll("the same Cosmic page reopened", () => opened.filter(url => url === first.approveUrl).length === 2);
      await matrix(language, "approval");
      await click(w.cancel, scope); await cancelled(w, language, first, "cancelled", email);
      const expiry = await beginApproval();
      clockStep(Math.max(1, expiry.expiresAt - clock() + 1));
      await cancelled(w, language, expiry, "approval_expired", email);
      const accepted = await beginApproval();
      holdCloud = true;
      try {
        check.equal((await approve(email, accepted.approveUrl)).status, 200);
        const done = await end(w, { ...defaults, cosmic: "pending", signOut: "confirmed" }, w.closedCopies);
        check.equal(done.id, accepted.id);
        plain("the Cosmic copy is closed while bytes remain", [...copy.inspect(modern.account(email).accountId).account.apps.get("vault").copies.values()].map(item => item.state), ["erasing"]);
        await matrix(language, "welcome-cloud-closed");
      } finally { holdCloud = false; }

      say(`older Cosmic and offline Skip (${language})`);
      await make("Legacy fixture"); await signIn(legacy, `legacy-${language}@example.invalid`);
      const legacyAccount = legacy.account(`legacy-${language}@example.invalid`), [legacyDataset] = legacyAccount.datasets.values();
      check.ok([...legacyDataset.keys()].some(key => key.startsWith("writers/")));
      reader = await as(`erase-layout-${language}`, "Erase layout fixture", "app");
      await manager.apps.allow(`erase-layout-${language}`);
      opened.length = 0; await confirm(w, true);
      await type("erase-word", w.word);
      await evaluate(`(() => {
        const form = document.querySelector("#screen form");
        form.addEventListener("submit", () => { form.dataset.submitted = "true"; });
      })()`);
      await key("Space", copiesSwitch);
      check.equal(await copiesState(), "true");
      await showing(w.legacyCopies);
      await key("Enter", copiesSwitch);
      check.equal(await copiesState(), "false");
      plain("switch keys never submit a valid confirmation", await evaluate(`[
        document.querySelector("#screen form")?.dataset.submitted ?? null,
        document.querySelector(${JSON.stringify(wordField)})?.value
      ]`), [null, w.word]);
      await removeCopies(w);
      await click(w.cancel, scope); await order(w, true); await waitForm();
      check.equal(await copiesState(), "false");
      await removeCopies(w);
      await backup(w, language, "open", password, "legacy");
      await removeCopies(w);
      await sizeWindow(920, 640);
      plain("the four facts and saved legacy confirmation fit at 920x640", await evaluate(`(() => {
        const screen = document.querySelector("#screen"), scroll = screen.querySelector(".columnscroll");
        return [screen.querySelectorAll(".erase-summary .xrow").length, screen.scrollHeight <= screen.clientHeight, scroll.scrollHeight <= scroll.clientHeight];
      })()`), [4, true, true]);
      await matrix(language, "confirm-legacy");
      await submit(w); await end(w, { ...defaults, cosmic: "this_device_only", signOut: "confirmed" }, w.eraseCloudLegacy);
      await reader.close().catch(() => undefined); reader = undefined;
      await matrix(language, "welcome-legacy");
      plain("legacy Cosmic kept the descriptor", [...legacyDataset.keys()], ["dataset.vsync"]);
      check.equal(opened.length, 0);

      await make("Offline fixture"); await signIn(legacy, `offline-${language}@example.invalid`);
      const offlineAccount = legacy.account(`offline-${language}@example.invalid`), [offlineDataset] = offlineAccount.datasets.values();
      const cloudFiles = [...offlineDataset.keys()].sort(), fetchBefore = globalThis.fetch;
      globalThis.fetch = (url, options) => String(url).startsWith(`${legacy.api}/v1/datasets`) ? Promise.reject(new Error("synthetic_offline")) : fetchBefore(url, options);
      try {
        await confirm(w, true); await removeCopies(w); await submit(w);
        const offline = await state("blocked");
        plain("the service offers Skip before committing", [offline.problem, offline.irreversible, offline.actions], ["cosmic", false, ["retry", "skip", "cancel"]]);
        await showing(w.erasing, w.skip); await actions(w.retryErase, w.skip, w.cancel);
        await matrix(language, "cosmic-offline");
        await click(w.skip, scope);
      } finally { globalThis.fetch = fetchBefore; }
      await end(w, { ...defaults, cosmic: "left_behind", signOut: "confirmed" }, w.eraseCloudKept);
      await matrix(language, "welcome-skipped");
      plain("the skipped copy retains its objects", [...offlineDataset.keys()].sort(), cloudFiles);

      say(`retry a file in use after the point of no return (${language})`);
      await make("Reload fixture");
      const lockedFile = path.join(home, "store", "envelope.json"), unlink = fs.promises.unlink;
      let entered = false, release;
      const held = new Promise(done => { release = done; });
      let holdFile = true;
      fs.promises.unlink = async file => {
        if (file !== lockedFile) return unlink(file);
        entered = true;
        if (holdFile) await held;
        throw Object.assign(new Error("synthetic_file_in_use"), { code: "EPERM" });
      };
      require("node:module").syncBuiltinESMExports();
      let blocked;
      try {
        await confirm(w, true); await submit(w);
        await poll("the file is held during erase", () => entered);
        const progress = await state("running");
        plain("running irreversible phase", [progress.phase, progress.irreversible, progress.actions], ["vault", true, []]);
        await showing(w.erasing); await actions();
        await poll("the current service phase is announced", async () => (await read("#screen [aria-live=polite]"))?.includes(`${w.eraseVault}. ${w.eraseStepRunning}.`));
        await matrix(language, "running");
        holdFile = false; release();
        blocked = await state("blocked");
        plain("the service offers only Retry", [blocked.phase, blocked.irreversible, blocked.actions], ["vault", true, ["retry"]]);
        await showing(w.retryErase); await actions(w.retryErase);
        await matrix(language, "file-in-use");
        let reloaded = false;
        page().once("did-finish-load", () => { reloaded = true; });
        page().reload();
        await poll("the renderer reloaded", () => reloaded); await showing(w.erasing, w.retryErase);
        await actions(w.retryErase);
        await service.shutdown();
        service = await boot();
        running.link.retry();
        const resumed = await state("blocked");
        plain("service restart retained the operation", [resumed.id, resumed.phase, resumed.actions], [blocked.id, "vault", ["retry"]]);
        // The window may still hold the last view from before the restart, so the app's own link has to reach the new service first.
        await poll("the app reaches the restarted service", async () => { await running.link.refresh(true); const { erase } = running.link.snapshot(); return erase?.operation?.state === "blocked" && !erase.checking; }, 60000, 500);
        await showing(w.erasing, w.retryErase); await actions(w.retryErase);
      } finally { release(); fs.promises.unlink = unlink; require("node:module").syncBuiltinESMExports(); }
      await click(w.retryErase, scope);
      const done = await end(w, defaults);
      check.equal(done.id, blocked.id);
    }
    console.log(`Vault erase smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
  } finally {
    delete process.env.VAULT_QUANTUM_API; delete process.env.VAULT_QUANTUM_SITE;
    await reader?.close().catch(() => undefined); await peer?.close().catch(() => undefined); await peerService?.shutdown();
    await running?.stop(); await manager?.close().catch(() => undefined); await service?.shutdown();
    await modern?.close(); await legacy.close();
  }
}

/** Join an existing vault from each Welcome source, in each case using a fresh app profile. */
async function joinScenario({ connect, startService, core, tokens, as }, cloud) {
  const { fakeQuantum } = await import(pathToFileURL(path.join(root, "packages", "service", "test", "fake-quantum.mjs")).href), cosmic = await fakeQuantum();
  process.env.VAULT_QUANTUM_API = cosmic.api; process.env.VAULT_QUANTUM_SITE = cosmic.api;
  const language = process.env.VAULT_SMOKE_LANG === "es" ? "es" : "en", w = words[language], peerHome = path.join(scratch, "peer");
  const joinShot = name => shoot(`join-${name}${language === "es" ? "-es" : ""}`);
  const address = `${"a".repeat(64)}@${"b".repeat(63)}.example.invalid`;
  const emptyAddress = `${"c".repeat(64)}@${"d".repeat(63)}.example.invalid`;
  const fieldValue = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`);
  const peerService = await startService({ home: peerHome });
  const peerPassword = randomBytes(24).toString("base64");
  const peer = proving(await connect({ home: peerHome, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" }, tokens: tokens(), heartbeatMs: 2000 }), peerPassword);
  try {
    say(`join: another computer made a vault in ${cloud ? "Cloud" : "Local"}`);
    await peer.create(peerPassword);
    const note = core.newEntry("note"); note.title = "Peer note"; note.note = "Synthetic join fixture"; await peer.entries.save(note, 0);
    if (cloud) {
      cosmic.account(address).displayName = SAMPLE_NAME;
      const signIn = await peer.sync.quantum.signIn(cosmic.api, cosmic.api);
      check.equal((await fetch(cosmic.issue(signIn.url, address).callback)).ok, true);
      await peer.sync.quantum.wait(signIn.id);
      await peer.sync.setupQuantum();
    } else {
      saved.folder = path.join(scratch, "external", "vault-location-".repeat(8));
      fs.mkdirSync(saved.folder, { recursive: true });
      const picked = await peer.local.inspect(saved.folder, "move");
      await peer.local.change(picked.selection, (await peer.local.status()).revision);
    }
    settings = { ...settings, language }; service = await startService({ home, seed: true }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.settings.set({ ...settings, language });
    running = await launch(); app.emit("second-instance", {}, [], "");

    await showing(w.welcomeTitle, w.useExisting, w.useCosmic);
    const focusName = () => evaluate("document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent.trim()");
    const expectFocus = label => poll("focus on " + label, async () => await focusName() === label);
    const key = async name => {
      for (const type of name === "Enter" ? ["rawKeyDown", "char", "keyUp"] : ["rawKeyDown", "keyUp"]) {
        page().sendInputEvent({ type, keyCode: type === "char" ? "\r" : name });
      }
      await frame();
    };
    const pickLocal = async labels => {
      await click(labels.vaultLocation);
      await poll("Local credentials", () => exists("input[name=password]"));
    };
    const cosmicButton = labels => click(labels.useCosmic + " " + labels.cloudTag);
    const signIn = async (labels, email = address) => {
      opened.length = 0;
      await cosmicButton(labels);
      await showing("Cosmic", labels.cloudTag, labels.signingBody);
      await signInFor(cosmic, email);
    };
    const firstShots = async (lang, screen, longName) => {
      for (const [width, height] of [[920, 640], [360, 336]]) {
        await sizeWindow(width, height);
        const tag = ["first", screen, lang, width + "x" + height].join("-");
        await fits(tag);
        if (longName) {
          const identity = await evaluate("(() => { const node = document.querySelector('.joinname'); return [node.title, node.textContent, node.scrollWidth > node.clientWidth, getComputedStyle(node).textOverflow]; })()");
          plain("the full name is in the box and its title", identity, [longName, longName, true, "ellipsis"]);
        }
        await capture(tag);
      }
      await sizeWindow(920, 640);
    };
    const localName = path.join(path.basename(path.dirname(saved.folder)), path.basename(saved.folder));

    for (const lang of ["en", "es"]) {
      const labels = words[lang];
      await setting({ language: lang });
      await showing(labels.welcomeTitle, labels.createNew, labels.useExisting, labels.useCosmic);
      await expectFocus(labels.createNew);
      if (!cloud) {
        await firstShots(lang, "welcome");
        await focused(async () => {
          await key("Tab"); await expectFocus(labels.useExisting);
          await key("Tab"); await expectFocus(labels.useCosmic + " " + labels.cloudTag);
          await evaluate("document.querySelector('#screen .choices .primary').focus()");
          await key("Enter");
        });
        await showing(labels.createTitle);
        await click(labels.back); await showing(labels.welcomeTitle);
        await click(labels.useExisting); await expectFocus(labels.vaultLocation);
        await firstShots(lang, "existing");
        await click(labels.backupChoice); await showing(labels.restoreTitle);
        await click(labels.back); await expectFocus(labels.vaultLocation);
        await pickLocal(labels); await expectFocus(labels.masterPassword);
        await firstShots(lang, "vault-location", localName);
        await click(labels.back); await expectFocus(labels.vaultLocation);
        await click(labels.back); await showing(labels.welcomeTitle);
      } else {
        await signIn(labels, emptyAddress);
        await showing(labels.joinEmpty);
        await expectFocus(labels.createNew);
        await firstShots(lang, "cosmic-empty", emptyAddress);
        await click(labels.createNew); await showing(labels.createTitle);
        const openedBefore = opened.length;
        await click(labels.back); await showing(labels.joinEmpty);
        check.equal(opened.length, openedBefore);
        await click(labels.back); await showing(labels.welcomeTitle);
        check.equal((await manager.account.status()).signedIn, false);

        await signIn(labels);
        await expectFocus(labels.masterPassword);
        await firstShots(lang, "cosmic-vault", address);
        await click(labels.back); await showing(labels.welcomeTitle);
        check.equal((await manager.account.status()).signedIn, false);
      }
    }
    await setting({ language });
    await showing(w.welcomeTitle);
    await click(w.useExisting); await showing(w.vaultLocation, w.backupChoice);
    await joinShot("existing");
    await click(w.back); await showing(w.welcomeTitle);
    if (cloud) {
      opened.length = 0;
      await cosmicButton(w); await showing(w.signingBody);
      await poll("initial sign-in opened", () => opened.length === 1);
      await click(w.openAgain); await poll("same sign-in opened again", () => opened.length === 2);
      check.equal(opened[0], opened[1]);
      await click(w.cancel); await showing(w.welcomeTitle);

      const quantum = running.link.service().sync.quantum, originalSignIn = quantum.signIn;
      try {
        quantum.signIn = async () => { throw { code: "sync_signin_failed" }; };
        await cosmicButton(w); await showing(w.signInFailed);
      } finally { quantum.signIn = originalSignIn; }
      opened.length = 0;
      await click(w.tryAgain); await signInFor(cosmic, address);
      await poll("Cloud credentials", () => exists("input[name=password]"));

      await type("password", wrong);
      opened.length = 0;
      await click(w.change); await showing(w.signingBody);
      await poll("replacement sign-in opened", () => opened.length === 1);
      await click(w.cancel);
      await showing(w.connect);
      check.equal(await exists("input[name=password]"), false);
      check.equal((await manager.account.status()).signedIn, false);
      opened.length = 0;
      await click(w.connect); await signInFor(cosmic, address);
      await poll("Cloud credentials again", () => exists("input[name=password]"));
      check.equal(await fieldValue("input[name=password]"), "");

      await type("password", wrong);
      await click(w.back); await showing(w.welcomeTitle);
      check.equal(await exists("input[name=password]"), false);
      await click(w.useExisting); await showing(w.vaultLocation);
      check.equal(await exists("input[name=password]"), false);
      await click(w.back); await signIn(w);
      await poll("Cloud credentials after leaving", () => exists("input[name=password]"));
    } else {
      const folder = saved.folder;
      await click(w.useExisting);
      saved.folder = undefined;
      await click(w.vaultLocation);
      await expectFocus(w.vaultLocation);
      check.equal(await exists("input[name=password]"), false);
      saved.folder = path.join(scratch, "empty-join"); fs.mkdirSync(saved.folder);
      await click(w.vaultLocation); await showing(w.localEmpty);
      check.equal((await manager.status()).created, false);
      saved.folder = folder; await pickLocal(w);

      await type("password", wrong);
      saved.folder = undefined;
      await click(w.change); await expectFocus(w.change);
      check.equal(await evaluate("document.querySelector('.joinname').title"), localName);
      check.equal(await fieldValue("input[name=password]"), "");
      const alternate = path.join(scratch, "alternate-vault");
      fs.cpSync(folder, alternate, { recursive: true });
      saved.folder = alternate;
      await click(w.change);
      await poll("changed folder label", async () => await evaluate("document.querySelector('.joinname').title") === path.join(path.basename(scratch), path.basename(alternate)));

      await type("password", wrong);
      await click(w.back); await expectFocus(w.vaultLocation);
      check.equal(await exists("input[name=password]"), false);
      await click(w.back); await showing(w.welcomeTitle);
      check.equal(await exists("input[name=password]"), false);
      await click(w.useExisting); saved.folder = folder; await pickLocal(w);
    }
    await joinShot(cloud ? "cloud-credentials" : "local-credentials");
    check.equal(await fieldValue("input[name=password]"), "");

    await type("password", wrong);
    await focused(async () => { await evaluate("document.querySelector('input[name=password]').focus()"); await key("Enter"); });
    await showing(w.joinWrong);
    await joinShot(cloud ? "cloud-wrong" : "local-wrong");
    await wait(1500);
    await click(w.recoveryKey); await type("recovery", "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH"); await click(w.open);
    await showing(w.joinWrongRecovery); await wait(2500);
    await click(w.masterPassword);
    await type("password", peerPassword); await click(w.open);

    await poll("the joined list", async () => (await rowsText()).some(row => row[0] === "Peer note"));
    const status = await manager.status();
    plain("joined", [status.created, status.unlocked, (await manager.sync.status()).origin], [true, true, cloud ? "quantum" : "folder"]);
    const local = await manager.local.status();
    if (!cloud) check.equal(local.path, saved.folder);
    else check.equal(local.isDefault, true);
    await openSettings(w); await showing(w.local);
    await joinShot(cloud ? "cloud-account" : "local-account");
    console.log(`Vault app join smoke: ${checks} checks passed, ${shots} screenshots in build\\screens.`);
    await running.stop(); await manager.close(); await service.shutdown();
  } finally {
    await peer.close(); await peerService.shutdown();
    delete process.env.VAULT_QUANTUM_API; delete process.env.VAULT_QUANTUM_SITE; await cosmic.close();
  }
}

/** Create from Cosmic with an empty account, with sync succeeding or offering the existing Account actions. */
async function cosmicCreateScenario({ startService, as }, fail) {
  const { fakeQuantum } = await import(pathToFileURL(path.join(root, "packages", "service", "test", "fake-quantum.mjs")).href);
  const cosmic = await fakeQuantum(), language = process.env.VAULT_SMOKE_LANG === "es" ? "es" : "en", w = words[language];
  process.env.VAULT_QUANTUM_API = cosmic.api; process.env.VAULT_QUANTUM_SITE = cosmic.api;
  try {
    settings = { ...settings, language }; service = await startService({ home, seed: true }); manager = await as("vault-cli", "Vault CLI", "cosmic");
    await manager.settings.set({ ...settings, language });
    running = await launch(); app.emit("second-instance", {}, [], "");
    await showing(w.welcomeTitle);
    const api = running.link.service(), enable = api.sync.setupQuantum;
    let attempts = 0, finished = false;
    api.sync.setupQuantum = async () => {
      attempts++;
      try {
        if (fail) throw { code: "sync_acceptance_required" };
        return await enable();
      } finally { finished = true; }
    };
    await click(w.useCosmic + " " + w.cloudTag); await signInFor(cosmic);
    await showing(w.joinEmpty);
    await click(w.createNew);
    await type("password", password); await type("repeat", password); await click(w.createButton);
    await showing(w.recoveryTitle, w.saveSheet);
    check.equal(attempts, 0);
    check.equal(await evaluate("document.querySelector('#screen .card .btn.primary').disabled"), true);
    check.equal((await manager.account.status()).sync, false);
    await evaluate("document.querySelector('#screen .checkbox input').click()");
    check.equal(attempts, 0);
    await click(w.openVault);
    await poll("sync enable finished", () => finished);
    if (fail) {
      await showing(w.problemAcceptance, w.acceptInBrowser);
      await poll("Account is open", () => exists("#settings-account .account-notice[data-state=sync_acceptance_required]"));
    } else {
      await listShown();
      check.equal((await manager.account.status()).sync, true);
      check.equal(cosmic.account(SAMPLE_EMAIL).datasets.size, 1);
    }
    check.equal((await manager.status()).unlocked, true);
    check.equal(attempts, 1);
    await shoot(`first-cosmic-create-${fail ? "failed" : "synced"}-${language}`);
    console.log(`Vault app Cosmic create smoke: ${checks} checks passed, ${shots} screenshots in build\\screens.`);
  } finally {
    await running?.stop(); await manager?.close(); await service?.shutdown();
    delete process.env.VAULT_QUANTUM_API; delete process.env.VAULT_QUANTUM_SITE; await cosmic.close();
  }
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
    await setting({ language }); await showing(w.idleTitle, w.passwordsTitle, w.import);
    await click(w.import); await showing(w.importTitle, w.importIntro, w.importSourceLabel, w.importDrop); await look("import-start", language);
    // The source is chosen from its list with the arrow keys, and the file through the drop zone's button.
    await activate(`${w.importSourceLabel}: ${w.importSourceName("auto")}`); await poll("the source list", () => exists(".popover .menu-item"));
    for (let n = 0; n < 3; n++) await strike("ArrowDown");
    await strike("Enter"); await poll("the source chosen", async () => (await evaluate("document.querySelector('.select.wide').getAttribute('aria-label')")) === `${w.importSourceLabel}: ${w.importSourceName("chrome")}`);
    await showing(w.importSourceLine("chrome"));
    await activate(`${w.importFileLabel}: ${w.importDrop}`); await showing(file(saved.importFile)); await look("import-file", language);
    await activate(w.continue); await showing(w.importSummaryTitle, w.importRead(file(saved.importFile)), w.filterName("key"), w.importSame(1), w.importConflicts(2)); check.equal((await text()).includes(w.importDetected(w.importSourceName("chrome"))), false);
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
    await click(w.continue); await showing(w.importSummaryTitle, w.filterName("key")); await click(w.importStart); await showing(w.importDoneTitle, w.importAdded(1));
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
  await setting({ language: "en" }); await showing(words.en.idleTitle, words.en.connectCosmic);
  say("the import page also opens from the menu, and leaves no entry behind");
  await click("Menu"); await pick("Import"); await showing("Import passwords", "Drop the file here or choose one"); await click("Back to the list"); await showing(words.en.idleTitle, words.en.connectCosmic);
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

/**
 * Two columns from 504 px: the list takes what the entry does not need, down to 200 px, and a narrow window never replaces the saved width. The head's two
 * buttons have no frame at any width. Starts with the entry open, the window in Spanish and dark, and 300 px saved; leaves them so, at 920 by 640.
 */
async function columnMatrix(core) {
  const stored = path.join(app.getPath("userData"), "list-width.json"), savedWidth = () => JSON.parse(fs.readFileSync(stored, "utf8"));
  const widths = () => evaluate('[document.querySelector(".list").offsetWidth, document.querySelector(".detail").offsetWidth]');
  const values = () => evaluate(`["min", "max", "now"].map(name => Number(document.querySelector('${separator}').getAttribute("aria-value" + name)))`);
  const key = async keyCode => { for (const type of ["keyDown", "keyUp"]) page().sendInputEvent({ type, keyCode }); await frame(); };
  await sizeWindow(920, 640); await widthIs(300); await poll("the preferred width saved", () => savedWidth() === 300);
  for (const [width, list, detail, min] of [[504, 200, 304, 200], [520, 216, 304, 216], [544, 240, 304, 240], [559, 255, 304, 240], [560, 240, 320, 240]]) {
    await sizeWindow(width, 640); await widthIs(list);
    plain(`two columns at ${width}`, [await displayed(".list"), await displayed(".detail"), await widths(), await values()], [true, true, [list, detail], [min, list, list]]);
    await fits(`two columns at ${width}`);
  }
  for (const [width, list] of [[504, 200], [544, 240]]) {
    await sizeWindow(width, 640); await widthIs(list);
    await focused(async () => {
      const inspector = page().debugger, [x, y] = await evaluate(`(() => { const r = document.querySelector('${separator}').getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + 40)]; })()`);
      const mouse = (type, at, clicks = 1) => inspector.sendCommand("Input.dispatchMouseEvent", { type, x: at, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: clicks });
      for (const clicks of [1, 2]) { await mouse("mousePressed", x, clicks); await mouse("mouseReleased", x, clicks); }
      await mouse("mouseMoved", x); await mouse("mousePressed", x); await inspector.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: width - 3, y, button: "left", buttons: 1 }); await mouse("mouseReleased", width - 3); await frame();
      await evaluate(`document.querySelector('${separator}').focus()`);
      for (const keyCode of ["Left", "Right", "Home", "End"]) { await key(keyCode); await widthIs(list); }
      await evaluate("document.activeElement.blur()");
    });
    await wait(300); plain(`nothing saved by the separator at ${width}`, savedWidth(), 300);
  }
  await sizeWindow(920, 640); await widthIs(300); plain("the preferred width after a narrow window", [await listWidth(), savedWidth()], [300, 300]);

  // The head's buttons: no frame, background or shadow at rest, the pencil on the content's right edge, a ring from the keyboard. Vault has one theme, the dark one.
  // The drags above left the pointer where a button can be, which would shade it.
  await focused(() => page().debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 45 }));
  for (const width of [360, 480, 504, 560, 920, 1920]) {
    await sizeWindow(width, 640);
    plain(`head buttons without a frame at ${width}`, await evaluate('[...document.querySelectorAll(".entry .headtools button")].map(node => { const style = getComputedStyle(node); return [style.borderColor, style.backgroundColor, style.outlineStyle, style.boxShadow]; })'), Array(2).fill(["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", "none", "none"]));
    const off = await evaluate('document.querySelector(".entry .headtools button:last-child svg").getBoundingClientRect().right - document.querySelector(".entry .group").getBoundingClientRect().right');
    plain(`the pencil on the content's right edge at ${width}`, Math.abs(off) <= 1.5 || off, true);
    await focused(async () => {
      await evaluate('document.querySelector(".entry .headtools button").focus({ focusVisible: true })'); await key("Tab");
      plain(`the pencil's focus ring at ${width}`, await evaluate('(() => { const node = document.activeElement, style = getComputedStyle(node); return [node === document.querySelector(".entry .headtools button:last-child"), node.matches(":focus-visible"), style.outlineStyle, style.outlineWidth, style.outlineColor !== "rgba(0, 0, 0, 0)"]; })()'), [true, true, "solid", "2px", true]);
      await evaluate("document.activeElement.blur()");
    });
  }

  // Unsaved text stays in the form while the window crosses the limit both ways.
  await sizeWindow(504, 640); await click(words.es.edit); await poll("the form", () => exists("form.formpane")); await set('input[name="title"]', "Texto sin guardar");
  for (const width of [503, 504]) { await sizeWindow(width, 640); plain(`the unsaved title at ${width}`, [await evaluate(`document.querySelector('input[name="title"]').value`), await displayed(".list")], ["Texto sin guardar", width === 504]); }
  await click(words.es.cancel); await poll("the form closed", async () => !(await exists("form.formpane")));

  // The tips card stays inside the list, with its words and its buttons whole.
  await sizeWindow(920, 640);
  for (const language of ["en", "es"]) {
    const w = words[language]; await setting({ language }); await click(w.menu); await pick(w.menuSettings); await showing(w.settingsTitle); await click(w.tipsShow); await showing(w.tipsWelcome);
    for (const card of [1, 2]) {
      for (const width of [504, 513, 544, 559]) {
        await sizeWindow(width, 640); await fits(`tips ${card} at ${width} ${language}`);
        plain(`tips ${card} inside the list at ${width} ${language}`, await evaluate('(() => { const card = document.querySelector(".tips"), list = document.querySelector(".list"); return [card.getBoundingClientRect().right <= list.getBoundingClientRect().right, card.scrollHeight <= card.clientHeight, card.scrollWidth <= card.clientWidth]; })()'), [true, true, true]);
      }
      await click(card === 1 ? w.more : w.done, 'document.querySelector(".tips")');
    }
    await poll("the tips gone", async () => !(await exists(".tips"))); await sizeWindow(920, 640);
  }

  // The list at its narrowest, 200 px: a long name with its star, the search, the filter and the three menus.
  const long = core.newEntry("login"); long.title = "Administración de cuentas compartidas del estudio"; long.favorite = true;
  const games = core.newEntry("custom"); games.title = "Cuentas de juego"; games.favorite = true;
  games.fields = [["main", "Cuenta principal"], ["second", "Cuenta secundaria"], ["code", "Código de recuperación"]].map(([id, name]) => ({ id, name, secret: true, value: "synthetic-" + id }));
  await manager.entries.save(long, 0); await wait(300); await manager.entries.save(games, 0);
  await evaluate("window.dispatchEvent(new Event('focus'))"); await poll("the two pinned entries", async () => (await count(".erow .pin")) === 2);
  const listFits = async tag => {
    await fits(tag);
    plain(`${tag}: nothing wider than the list`, await evaluate('[".list", ".listtop", ".search", ".filterrow", ".rows"].filter(selector => { const node = document.querySelector(selector); return node.scrollWidth > node.clientWidth; })'), []);
  };
  for (const language of ["en", "es"]) {
    const w = words[language]; await setting({ language }); await poll("the list redrawn", async () => (await count(".erow .pin")) === 2);
    await choose(games.title); await sizeWindow(504, 640); await widthIs(200);
    await evaluate("document.querySelector('.rows').scrollTop = 0");
    await listFits(`list 200 ${language}`); await capture(`list-504-${language}`);
    plain(`the search word is whole at 200 ${language}`, await evaluate('(() => { const input = document.querySelector(".search input"), pen = document.createElement("canvas").getContext("2d"); pen.font = getComputedStyle(input).font; return pen.measureText(input.placeholder).width <= input.clientWidth || [pen.measureText(input.placeholder).width, input.clientWidth]; })()'), true);
    plain(`the filter's name on one line at 200 ${language}`, await evaluate('document.querySelector(".filter").getBoundingClientRect().height'), 28);
    await set(".search input", "cuentas"); await listFits(`list 200 searching ${language}`); await capture(`list-504-search-${language}`); await set(".search input", "");
    for (const [name, open] of [["filter", () => evaluate("document.querySelector('.filter').click()")], ["add", () => click(w.addEntry)], ["row", async () => rightClick(await rowPoint(games.title))]]) {
      await open(); await poll(`the ${name} menu`, () => exists(".popover .menu-item")); await listFits(`${name} menu at 200 ${language}`); await capture(`list-504-${name}-menu-${language}`);
      await focused(async () => { await key("Escape"); }); await poll(`the ${name} menu closed`, async () => !(await exists(".popover")));
    }
  }

  await choose(games.title);
  for (const width of [480, 504, 513, 560, 720, 920]) {
    await sizeWindow(width, 640); plain(`the whole title at ${width}`, await evaluate('(() => { const node = document.querySelector(".entry .titles .h"); return node.scrollWidth <= node.clientWidth; })()'), true);
    await evaluate("document.activeElement?.blur(); document.querySelector('.rows').scrollTop = 0; document.querySelector('.detail').scrollTop = 0");
    await fits(`columnas ${width}`); await capture(`columnas-${width}`);
  }
  await choose("Northwind Mail"); await sizeWindow(920, 640);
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
          plain("entry content fits", await evaluate('[...document.querySelectorAll(".entry .head, .entry .group")].map(n => n.getBoundingClientRect().width <= 760)'), [true, true]);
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
  await columnMatrix(core);
  // This preference must survive a full Electron process exit. The second launch checks it before touching the splitter.
  await sizeWindow(503, 640); plain("single column below the breakpoint", await displayed(separator), false);
  await click(words.es.back, 'document.querySelector(".detail")');
  const focusedRow = await evaluate(`(() => {
    const row = document.querySelector(".erow"); row.focus({ focusVisible: true });
    return row.dataset.id;
  })()`);
  plain("first row focus ring stays inside the scroller", await evaluate('getComputedStyle(document.activeElement).outlineOffset'), "-2px");
  await sizeWindow(504, 640); plain("split at the breakpoint", await displayed(separator), true);
  plain("the row keeps focus across the breakpoint", await evaluate('document.activeElement.dataset.id'), focusedRow);
  await sizeWindow(920, 640);
  await focused(async () => {
    await evaluate(`document.querySelector('${separator}').focus()`);
    for (const type of ["keyDown", "keyUp"]) page().sendInputEvent({ type, keyCode: "Right" });
    await widthIs(316);
  });
}

async function responsiveScenario({ core, startService, as }) {
  vaultPassword = process.env.VAULT_SMOKE_PASSWORD;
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
const POLISH_SIZES = [[360, 336], [480, 640], [504, 640], [564, 640], [920, 640], [1280, 800], [1920, 1080]], polishFindings = [];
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
  // A radio group is one Tab stop: the checked radio, or the first when none is checked (the rest may sit scrolled out of a list).
  const groupStop = node => { if (node.type !== "radio" || !node.name) return true; const group = [...(node.form ?? document).querySelectorAll('input[type="radio"]')].filter(other => other.name === node.name); return node === (group.find(other => other.checked) ?? group[0]); };
  const stops = nodes.filter(node => node.matches('button, input, select, textarea, a[href], [tabindex]') && node.tabIndex >= 0 && !node.disabled && node.type !== "hidden" && !node.closest("[hidden]") && groupStop(node));
  // Order is judged inside one part of the layer (a menu, a dialog or the title bar is another part) and one column of it (the list, then the open entry); the list's splitter spans the whole height.
  let before = null, inPart = null;
  // A stop scrolled out of its own list (a radio group's first radio with the list scrolled down) has no place on screen to judge.
  const scrolledOut = (node, box) => { for (let outer = node.parentElement; outer; outer = outer.parentElement) { if (!["auto", "scroll"].includes(getComputedStyle(outer).overflowY)) continue; const rect = outer.getBoundingClientRect(); return box.bottom <= rect.top || box.top >= rect.bottom; } return false; };
  for (const node of stops) { if (node.matches('[role="separator"]') || scrolledOut(node, node.getBoundingClientRect())) continue; const box = node.getBoundingClientRect(), part = node.closest(".popover, #modal, #overlay, #bar, #screen"); if (part !== inPart) { before = null; inPart = part; } if (before && box.top < before.top - 6 && box.bottom <= before.top && Math.abs(box.left - before.left) < 100) found.push("tab order goes up at: " + (node.getAttribute("aria-label") || node.textContent.trim() || node.name || node.className).slice(0, 30)); before = box; }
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
  if (await evaluate("innerWidth < 504")) { if (await exists(".main.entry-open")) { await click(w.back); await poll("the list", async () => !(await exists(".main.entry-open"))); } }
  else if (!(await exists(".entry"))) { await evaluate("document.querySelector('.erow').click()"); await poll("an entry open", () => exists(".entry")); }
  await evaluate("document.querySelector('.rows').scrollTop = 0");
};
// Pins or unpins entries through the service, the way another app would, and waits for the list to show it.
async function pin(titles, on) {
  for (const title of titles) { const row = await rowOf(title); await manager.entries.save({ ...row.entry, favorite: on }, row.version); }
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await poll("the pins", () => evaluate(`${JSON.stringify(titles)}.every(title => { const row = [...document.querySelectorAll(".erow")].find(item => item.querySelector(".rname").textContent === title); return !!row && !!row.querySelector(".pin") === ${on}; })`), 20000);
}
const POLISH_NAMES = { login: ["Northwind Mail", "Office account", "Streaming", "Bank portal", "Forum", "Travel desk"], card: ["Atlas Card", "Travel card", "Fuel card", "Team card", "Backup card", "Studio card"], doc: ["Lease contract", "Passport scan", "Insurance", "Tax return", "Warranty", "Receipts"],
  note: ["Home Wi-Fi", "Travel notes", "Garage code", "Recipes", "Reading list", "Meeting notes"], key: ["Build server", "Staging host", "Backup disk", "Licence key", "Deploy key", "Mail server"], apikey: ["Archive (Alternative)", "Maps service", "Payments", "Search", "Analytics", "Chat bot"],
  env: ["sprout", "forge", "harbor", "orchard", "meadow", "lantern"], custom: ["Studio inventory", "Gate code", "Locker", "Router", "Pet records", "Spare keys"] };
async function polishScenario({ core, startService, as }) {
  polishLang = process.env.VAULT_SMOKE_LANG; const w = words[polishLang], T = polishLang === "es" ? "es" : "en";
  settings = { ...settings, language: polishLang, theme: "dark" };
  service = await startService({ home, prompts: { waitMs: 4000 }, seed: true }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.settings.set(settings);
  const made = await core.createEnvelope(backupPassword);
  fs.writeFileSync(saved.backup, JSON.stringify({ format: "vault-backup", version: 1, envelope: made.state, sealed: await core.encryptJson(made.key, { entries: [], chunks: [] }, "backup") }));
  running = await launch(); app.emit("second-instance", {}, [], "");
  // A start for prompts closes itself when idle; a touch keeps it open for good.
  for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x: 90, y: 80, button: "left", clickCount: 1 });
  await showing(w.welcomeTitle, w.createNew, w.useExisting, w.useCosmic);
  say(`polish ${polishLang}: welcome, use existing, restore and create`);
  await polishShoot("welcome");
  await click(w.useExisting); await showing(w.vaultLocation, w.backupChoice); await polishShoot("existing"); await click(w.back); await showing(w.welcomeTitle);
  await click(w.useExisting); await click(w.backupChoice); await showing(w.restoreTitle); await polishShoot("restore");
  await click(w.restoreButton); await showing(w.backupFirst); await polishShoot("restore-error");
  await click(w.back); await showing(w.useExisting, w.vaultLocation); await click(w.back); await showing(w.welcomeTitle);
  await click(w.createNew); await showing(w.createTitle); await polishShoot("create");
  await type("password", password); await type("repeat", `${password}x`); await click(w.createButton); await showing(w.passwordMismatch); await polishShoot("create-mismatch");
  await type("password", password); await type("repeat", password); await click(w.createButton); await showing(w.recoveryTitle, w.saveSheet); await polishShoot("recovery-key");
  await evaluate("document.querySelector('.checkbox input').click()"); await click(w.openVault); await showing(w.emptyTitle);

  say(`polish ${polishLang}: the tips, an empty vault, the Add menu and a new entry of every kind`);
  await showing(w.tipsWelcome); await polishShoot("tour"); await click(w.more); await showing(w.tipsMore); await polishShoot("tour-more"); await click(w.done); await gone(w.tipsMore);
  await polishShoot("list-0");
  await click(w.addEntry); await poll("the Add menu", () => exists(".popover .menu-item")); await polishShoot("add-menu", { again: reopen(() => click(w.addEntry)) });
  for (const kind of ["key", "card", "note", "env"]) {
    if (!(await exists(".popover .menu-item"))) await click(w.addEntry);
    await pick(w.kindName(kind)); await formNamed(w.newTitle(kind)); await polishShoot(`new-${kind}`);
    if (kind === "key") {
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
    await pin(["Office account"], true); await filterTo("all", "key");
    plain("the Keys filter leads with its pinned entry", [(await rowsText())[0][0], await count(".pinline")], ["Office account", 1]); await polishShoot("filter-login-pinned", { again: listView(w) });
    await filterTo("key", "pinned");
    plain("the Pinned filter has pins and no line", [await count(".erow"), await count(".erow .pin"), await count(".pinline")], [4, 4, 0]); await polishShoot("filter-pinned", { again: listView(w) });
    await filterTo("pinned", "all"); await pin(["Home Wi-Fi", "Atlas Card", "Build server", "Office account"], false); await poll("48 rows", async () => (await count(".erow")) === 48);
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

  say(`polish ${polishLang}: signing keys with no, three and twelve signatures; pages, rows per page and the search`);
  {
    for (const name of ["Updates", "Catalog", "Widget packages"]) await service.vault.signingCreate(name);
    for (let n = 1; n <= 3; n++) await service.vault.signingSign("Catalog", Buffer.from(`catalog ${n}`), `catalog-1.0.${n}.json`, "Nebula");
    const longLabel = "widgets/northwind-customer-records-synchronisation-dashboard-1.0.0-beta.12.m1w";
    for (let n = 1; n <= 12; n++) await service.vault.signingSign("Widget packages", Buffer.from(`widget ${n}`), n === 12 ? longLabel : `clock-1.0.${n}.m1w`, n % 2 ? "ONEM1ND" : "Lyra");
    await evaluate("window.dispatchEvent(new Event('focus'))"); await poll("the signing keys", async () => (await rowsText()).some(row => row[0] === "Widget packages"), 60000);
    const table = () => evaluate(`[document.querySelectorAll(".sigrow").length, !!document.querySelector(".sigfoot:not([hidden])"), document.querySelector(".sigfoot .range")?.textContent ?? null, !!document.querySelector(".sigtop input[name=signatures]"), document.querySelector(".sigtop .badge")?.textContent]`);
    // Every row by its file, in order: a page or a search that lost or doubled a row fails here, not only one that miscounted.
    const labels = () => evaluate(`[...document.querySelectorAll(".sigrow .strong")].map(node => node.textContent)`), clock = (...ns) => ns.map(n => `clock-1.0.${n}.m1w`);
    await choose("Updates"); await showing(w.signNone);
    plain("no signatures: the message, no search, no pages", await table(), [0, false, null, false, "0"]);
    plain("the kind and the public key on one line", await evaluate(`[document.querySelector(".entry .kind").textContent, /^[A-Za-z0-9+/]+=*$/.test(document.querySelectorAll(".entry .frow .value")[0].textContent)]`), [w.kindName("signing"), true]);
    await polishShoot("entry-signing-none");
    await choose("Catalog"); await showing("catalog-1.0.3.json");
    plain("three signatures, newest first, no pages", [...await table(), await evaluate(`document.querySelector(".sigrow .strong").textContent`)], [3, false, null, false, "3", "catalog-1.0.3.json"]);
    await polishShoot("entry-signing-few");
    // An app signing while the key stays open: the table gains the rows at the next refresh, and its pages once there are six.
    for (let n = 4; n <= 6; n++) await service.vault.signingSign("Catalog", Buffer.from(`catalog ${n}`), `catalog-1.0.${n}.json`, "Nebula");
    await evaluate("window.dispatchEvent(new Event('focus'))"); await poll("the open key drawn again", async () => (await table())[0] === 5 && (await table())[1] === true, 60000);
    plain("six signatures while open: five rows, the pages, newest first", [...await table(), (await labels())[0]], [5, true, `1-5${w.signOf(6)}`, true, "6", "catalog-1.0.6.json"]);
    await choose("Widget packages"); await showing(longLabel);
    plain("twelve signatures: five rows and the pages", await table(), [5, true, `1-5${w.signOf(12)}`, true, "12"]);
    plain("the first page, newest first", await labels(), [longLabel, ...clock(11, 10, 9, 8)]);
    // Each row's name and line fill its icon's height: 20 and 16 over 36.
    plain("rows as tall as their icon", await evaluate(`(() => { const row = document.querySelector(".sigrow"), icon = row.querySelector(".appicon").getBoundingClientRect(), text = row.querySelector(".sigtext").getBoundingClientRect(); return [Math.round(icon.height), Math.round(text.height), Math.round(text.top - icon.top)]; })()`), [36, 36, 0]);
    await polishShoot("entry-signing-many");
    await click(w.signNext); await poll("the second page", async () => (await table())[2] === `6-10${w.signOf(12)}`); plain("the second page, the next five", await labels(), clock(7, 6, 5, 4, 3)); await polishShoot("entry-signing-page-2");
    const sizes = reopen(() => click(`${w.signPerPage}: 5`));
    await sizes(); await polishShoot("entry-signing-sizes", { again: sizes });
    await sizes(); await pick("25"); await poll("twenty-five a page", async () => (await table())[0] === 12); plain("all twelve once, in order", await labels(), [longLabel, ...clock(11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1)]);
    plain("one page of twelve", await evaluate(`[...document.querySelectorAll(".sigfoot .small.square")].map(node => node.disabled)`), [true, true]);
    await set("input[name=signatures]", "lyra"); await poll("six found", async () => (await table())[0] === 6); plain("six found: the six, and the pages", [await labels(), (await table())[1]], [[longLabel, ...clock(10, 8, 6, 4, 2)], true]); await polishShoot("entry-signing-search");
    await set("input[name=signatures]", "northwind"); await poll("one found", async () => (await table())[0] === 1);
    plain("one found: no pages", (await table())[1], false);
    await set("input[name=signatures]", "zzz"); await showing(w.signNoMatch); await polishShoot("entry-signing-no-match");
    await set("input[name=signatures]", "");
    await click(w.edit); await poll("the form", () => exists("form.formpane")); plain("the form: the name and a note chip only", await evaluate(`[document.querySelectorAll("form.formpane .nrow").length, [...document.querySelectorAll("form.formpane .nchip")].map(chip => chip.textContent)]`), [1, [w.fieldLabel("note")]]);
    await polishShoot("edit-signing");
    // Deleting a key asks first, since it cannot come back; cancelling keeps it.
    await click(w.deleteEntry); await showing(w.deleteSigningBody); await polishShoot("delete-signing");
    await click(w.cancel, "document.querySelector('#modal')"); await gone(w.deleteSigningBody);
    await click(w.cancel); await poll("the form closed", async () => !(await exists("form.formpane")));
    // The requests below are found by their program's name, which the signatures on screen also carry.
    await choose("Northwind Mail");
  }

  say(`polish ${polishLang}: the menu, settings, import and Local`);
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
  saved.folder = path.join(scratch, "polish-local"); fs.mkdirSync(saved.folder, { recursive: true });
  await click(w.change, ACCOUNT);
  await poll("the selected Local path", async () => (await read(".account-path")) === saved.folder);
  await polishShoot("settings-local");
  await click(w.import); await showing(w.importTitle); await polishShoot("import");
  await click(w.backToList); await poll("settings or the list", async () => (await exists(".main .search input")) || (await text()).includes(w.idleTitle));
  if (!(await exists(".main .search input"))) await click(w.backToList);
  await listShown();

  say(`polish ${polishLang}: locked, an unlock request, a run request and a permission request`);
  await lockVault(w.lock); await showing(w.lockedTitle); await polishShoot("locked");
  await type("password", wrong); await click(w.unlock); await showing(w.lockedError); await polishShoot("locked-error");
  await pickFrom(w.menu, w.useRecovery); await showing(w.recoveryUnlockTitle); await polishShoot("recovery-unlock"); await click(w.back); await showing(w.lockedTitle);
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
  updateEvents["update-downloaded"]({ version: "1.4.0-beta.3" }); await poll("the update dot", () => exists(".titlebar .tool.has-update"));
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
  service = await startService({ home, prompts: { waitMs: 4000 } }); manager = await as("vault-cli", "Vault CLI", "cosmic");
  await manager.create(password); await manager.settings.set(settings, { masterPassword: password });
  const { createTour } = await import(pathToFileURL(path.join(root, "packages/app/dist/main/tour.js")).href); await createTour(app.getPath("userData")).dismiss();
  const asker = await as("field-notes", "Field Notes"); await manager.apps.allow("field-notes", { masterPassword: password }); await asker.present();
  const agent = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code", { masterPassword: password });
  const project = core.newEntry("env"); project.title = "sprout";
  project.fields = [{ id: "DATABASE_URL", name: "DATABASE_URL", secret: true, value: canary }, { id: "API_TOKEN", name: "API_TOKEN", secret: true, value: `${canary}-token` }, { id: "DEBUG", name: "DEBUG", secret: true, value: "1" }];
  await manager.entries.save(project, 0, { masterPassword: password });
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
    // A request card fits its window: nothing but its own lists scrolls up and down.
    for (const fault of await evaluate(`[document.scrollingElement, ...document.querySelectorAll('body *')].filter(node => node.getClientRects().length && !node.matches('.pickrows, .pickrows *, .askfields, .askfields *, .commands, .commands *, .rreview, .rreview *') && (node === document.scrollingElement || ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) && node.scrollHeight > node.clientHeight + 1).map(node => (node.className || node.id || node.tagName) + ' scrolls ' + (node.scrollHeight - node.clientHeight))`)) polishFindings.push(`${polishLang} reqwin-${tag}: ${fault}`);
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
  plain("the request window is above the others and stays there", [win.isAlwaysOnTop(), front.at(-1), front.includes("not above")], [true, "focus", false]);
  // The person touches the window, as a person answering does: a start for prompts then stays open between requests instead of closing after 30 idle seconds.
  for (const type of ["mouseDown", "mouseUp"]) win.webContents.sendInputEvent({ type, x: 100, y: 60, button: "left", clickCount: 1 }); await evaluate("dispatchEvent(new PointerEvent('pointerdown'))"); await wait(200);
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
  hello.delay = 4000; const verified = hello.verified; await click(w.approve); await showing(w.helloConfirm); await reqshoot("run-hello-waiting");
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

  // "Approve all": from two requests of one kind, beside the answers; one Windows Hello approves every one, and Reject all turns them down with no proof.
  say(`request window ${polishLang}: Approve all and Reject all with three runs`);
  const quick = () => submit([["cmd.exe", "/c", "echo", "synthetic output"]], "sprout", folder);
  {
    // The first card folds its four commands (the single card asks to show them all before it can be approved); the second is one command; the third has one very long line.
    const four = Array.from({ length: 4 }, (_, i) => ["cmd.exe", "/c", "echo", `synthetic step ${i + 1}`]), long = [["cmd.exe", "/c", "echo", `synthetic ${"long-argument-".repeat(14)}`]];
    const first = await submit(four, "sprout", folder), second = await quick(), third = await submit(long, "sprout", folder); await showing(w.queueOf(1, 3));
    plain("Approve all and Reject all, with the count", await evaluate(`[...document.querySelectorAll(".dialog.request .rall .link")].map(node => node.textContent.trim())`), [w.approveAll(3), w.rejectAll(3)]);
    plain("the subtitle stays on one line", await evaluate(`document.querySelector(".rwho").classList.contains("one") && document.querySelector(".rwho").scrollWidth <= document.querySelector(".rwho").clientWidth`), true);
    await reqshoot("run-batch");
    const sizeOf = async () => [await evaluate(`Math.round(document.querySelector(".dialog.request").getBoundingClientRect().height)`), win.getContentSize()[1]];
    const before = await sizeOf();
    // Approve all first lists every request: the link sends nothing, the window keeps its height, each request is one line and the folded run shows all its commands.
    const verifiedAll = hello.verified; await click(w.approveAll(3)); await showing(w.reviewAsk(3), w.approveCount(3));
    plain("the review lists three requests and nothing was approved", [await count(".dialog.request .ritem"), await count(".dialog.request .rall"), (await agent.runs.get(first.id)).status], [3, 0, "pending"]);
    plain("the review shows every command: four, one and one", await evaluate(`[...document.querySelectorAll(".ritem")].map(item => item.querySelectorAll(".command").length)`), [4, 1, 1]);
    plain("nothing in the review is cut: heads and folders are whole", await evaluate(`[...document.querySelectorAll(".ritem .rwho, .ritem .rfolder > span")].every(line => line.scrollWidth <= line.clientWidth + 1 && getComputedStyle(line).whiteSpace !== "nowrap" && !line.textContent.includes("…"))`), true);
    plain("a long command is shown whole, on as many lines as it takes", await evaluate(`(() => { const line = [...document.querySelectorAll(".ritem .command")].find(item => item.textContent.includes("long-argument")); return [line.scrollWidth <= line.clientWidth, line.getBoundingClientRect().height > 20, line.textContent.split("long-argument-").length - 1]; })()`), [true, true, 14]);
    plain("every run is headed by its folder", await count(".dialog.request .ritem .rfolder"), 3);
    plain("the review names the agent and the kind", await evaluate(`document.querySelector(".ritem .rwho").textContent`), `Claude Code · ${w.runAsk(4)} · sprout`);
    await frame(); await settleMotion(); plain("the card and the window keep their height in the review", await sizeOf(), before);
    await reqshoot("run-batch-review");
    // Cancel goes back to the card, which still has the link; the review opens again.
    await click(w.cancel); await showing(w.queueOf(1, 3)); plain("Cancel returns to the card", [await count(".dialog.request .ritem"), await count(".dialog.request .rall .link")], [0, 2]);
    plain("the card keeps its height after Cancel", await sizeOf(), before);
    await click(w.approveAll(3)); await showing(w.reviewAsk(3));
    const reading = () => evaluate(`(() => { const list = document.querySelector(".rreview"); return [list.scrollHeight - list.clientHeight > 2, [...document.querySelectorAll(".dialog.request .answers button")].at(-1).disabled]; })()`);
    plain("a list that does not fit holds Approve back", await reading(), [true, true]);
    await evaluate(`(() => { const list = document.querySelector(".rreview"); list.scrollTop = list.scrollHeight; })()`); await poll("the end is reached", async () => !(await reading())[1]);
    await click(w.approveCount(3));
    await poll("the window closes", async () => controls.includes("close"), 30000); controls.length = 0;
    // The proof of the sitting from the earlier Hello still stands, so the click asks for none; with no sitting proof it would ask exactly once, never once per request.
    check.ok(hello.verified - verifiedAll <= 1, "at most one Windows Hello for the three");
    for (const run of [first, second, third]) await poll("a run approved", async () => ["running", "done"].includes((await agent.runs.get(run.id)).status), 30000);
    const rejected = [await quick(), await quick()]; await showing(w.queueOf(1, 2)); const verifiedReject = hello.verified;
    await click(w.rejectAll(2)); await poll("the window closes", async () => controls.includes("close")); controls.length = 0;
    plain("no proof to reject them all", [hello.verified, ...await Promise.all(rejected.map(async run => (await agent.runs.get(run.id)).status))], [verifiedReject, "rejected", "rejected"]);
    // Seven requests: the list scrolls inside the card and the card and the window do not change height; Reject all clears them.
    // The service holds three waiting runs per app, so three agents ask.
    const others = []; for (const [id, name] of [["codex-cli", "Codex CLI"], ["gemini-cli", "Gemini CLI"]]) { const other = await as(id, name, "agent"); await manager.apps.allow(id, { masterPassword: password }); others.push(other); }
    for (const sender of [agent, agent, agent, ...others.flatMap(other => [other, other, other]).slice(0, 4)]) await sender.runs.submit({ project: "sprout", cwd: folder, commands: [["cmd.exe", "/c", "echo", "synthetic output"]], env: environment });
    await showing(w.queueOf(1, 7)); const tall = await sizeOf();
    await click(w.approveAll(7)); await showing(w.reviewAsk(7));
    plain("seven: the list scrolls inside the card and the height holds", [await evaluate(`(() => { const list = document.querySelector(".rreview"); return list.scrollHeight > list.clientHeight + 1 && getComputedStyle(list).overflowY === "scroll"; })()`), await sizeOf()], [true, tall]);
    await reqshoot("run-batch-review-7");
    await click(w.cancel); await showing(w.queueOf(1, 7)); await click(w.rejectAll(7)); await poll("the window closes", async () => controls.includes("close")); controls.length = 0;
    for (const other of others) await other.close();
    // A key is the same, and a lone request offers nothing.
    await quick(); await showing(w.runAsk(1)); plain("a lone request shows no Approve all", await count(".rall:not([hidden])"), 0); await answered(w.reject);
  }

  say(`request window ${polishLang}: import, an API key, a long app name, eight commands and a missing project`);
  const permit = await asker.permissions.request(); await showing(w.permissionAsk, "Field Notes (field-notes)"); check.ok((await text()).includes(w.permissionNote)); await reqshoot("import");
  await answered(w.deny); await asker.prompts.wait(permit.id);
  const lyra = await as("lyra", "Lyra", "cosmic"), apiEntry = core.newEntry("apikey"); apiEntry.title = "Team archive";
  apiEntry.fields = [{ id: "key", name: "Key", secret: true, value: `synthetic-${randomBytes(12).toString("hex")}` }, { id: "apps", name: "", secret: false, value: "lyra" }];
  await manager.entries.save(apiEntry, 0, { masterPassword: password });
  const keyId = (await lyra.keys.list()).find(row => row.label === "Team archive").id; try { await lyra.keys.read(keyId); } catch {}
  await showing(w.keyAsk, "Lyra · Team archive"); check.ok((await text()).includes(w.keyNote("Lyra"))); await reqshoot("key"); await answered(w.deny);
  // A program that reaches the SSH agent while Vault is shut gets one card that unlocks and connects: its subtitle is the program alone, never the hash that stands for it.
  const sshApp = { id: "ssh-" + randomBytes(16).toString("hex"), name: "ssh" };
  service.prompts.ssh(sshApp, { entry: "", label: "" }); await showing(w.sshUnlockAsk, "ssh");
  plain("the unlock-and-connect card names the program alone", await evaluate(`[document.querySelector(".rwho")?.textContent, document.querySelector(".rwho")?.title, document.querySelector(".rwho")?.classList.contains("one"), document.body.textContent.includes(${JSON.stringify(sshApp.id.slice(4, 16))})]`), ["ssh", "ssh", true, false]);
  await reqshoot("ssh-unlock"); await answered(w.deny);
  // A signing key: a program asks for a new one, then for signatures. The card names the program and the key; a signature's label is one line, cut in its middle.
  const making = await agent.signing.create("Widget packages"); await showing(w.signCreateAsk, "Claude Code · Widget packages"); await reqshoot("sign-create");
  await answered(w.signCreate); const made = await agent.signing.wait(making.id); plain("the new key", [made.state, made.result?.name], ["done", "Widget packages"]);
  const payload = Buffer.from(JSON.stringify({ widget: "clock", version: "1.0.0" })), signRequest = await agent.signing.sign("Widget packages", "clock-1.0.0.m1w", payload.toString("base64"));
  await showing(w.signAsk, "Claude Code · Widget packages"); check.equal(await read(".rfile > span"), "clock-1.0.0.m1w");
  const sum = createHash("sha256").update(payload).digest("hex"); plain("the digest of the bytes", await evaluate(`[document.querySelector(".rdigest").title, document.querySelector(".rdigest span:last-child").textContent]`), [sum, `${sum.slice(0, 16)}\u2026${sum.slice(-16)}`]);
  await reqshoot("sign");
  await answered(w.signAction); const signed = await agent.signing.wait(signRequest.id);
  check.ok(verifySignature(null, payload, createPublicKey(made.result.publicKey), Buffer.from(signed.result, "base64")), "the signature verifies");
  const longLabel = "widgets/northwind-customer-records-synchronisation-dashboard-1.0.0-beta.12.m1w", longSign = await agent.signing.sign("Widget packages", longLabel, payload.toString("base64"));
  await showing(w.signAsk);
  const [cut, whole, fitsLine] = await evaluate(`(() => { const span = document.querySelector(".rfile > span"); return [span.textContent, span.parentElement.title, span.scrollWidth <= span.clientWidth]; })()`);
  check.equal(whole, longLabel); check.equal(fitsLine, true); check.ok(cut.includes("\u2026") && cut.startsWith("widgets/") && cut.endsWith(".m1w"), cut);
  await reqshoot("sign-long-label"); await answered(w.deny); plain("a denied signature", await agent.signing.wait(longSign.id), { state: "cancelled" });
  // Passkeys: Windows asks through the bridge (the console). Saving offers the site's logins and a new entry, says when it replaces one, and with no login of the site says it goes to a new entry;
  // signing in lists the accounts, and with none says so and offers Close alone.
  say(`request window ${polishLang}: passkeys, saved, replaced, new, signed in and none`);
  const site = core.newEntry("login"); site.title = "Discord"; for (const field of site.fields) { if (field.id === "username") field.value = "alex.rivera"; if (field.id === "website") field.value = "https://discord.com"; }
  await manager.entries.save(site, 0, { masterPassword: password });
  const second = core.newEntry("login"); second.title = "Discord"; for (const field of second.fields) { if (field.id === "username") field.value = "alex.trabajo"; if (field.id === "website") field.value = "https://discord.com"; }
  await manager.entries.save(second, 0, { masterPassword: password });
  const passkeyAsk = { rpId: "discord.com", rpName: "Discord", userId: Buffer.from("user-1").toString("base64url"), userName: "alex.rivera", displayName: "Alex", exclude: [] };
  const saving = await manager.passkeys.create(passkeyAsk); await showing(w.passkeySaveAsk, "discord.com · alex.rivera"); check.ok((await text()).includes(w.passkeyNewEntry)); await reqshoot("passkey-save");
  await answered(w.passkeySave); plain("the passkey saved", (await manager.passkeys.wait(saving.id)).state, "done");
  const again = await manager.passkeys.create(passkeyAsk); await showing(w.passkeySaveAsk); check.ok((await text()).includes(w.passkeyReplaces)); await reqshoot("passkey-replace"); await answered(w.cancel);
  plain("a cancelled passkey", (await manager.passkeys.wait(again.id)).state, "cancelled");
  const fresh = await manager.passkeys.create({ ...passkeyAsk, rpId: "github.com", rpName: "GitHub" }); await showing(w.passkeySaveAsk, "github.com · alex.rivera"); check.ok((await text()).includes(w.passkeyGoesNew)); await reqshoot("passkey-new"); await answered(w.cancel);
  plain("a new site's passkey cancelled", (await manager.passkeys.wait(fresh.id)).state, "cancelled");
  const signingIn = await manager.passkeys.get({ rpId: "discord.com", clientDataHash: randomBytes(32).toString("base64"), allow: [] }); await showing(w.passkeySignInAsk, "discord.com"); check.ok((await text()).includes("alex.rivera")); await reqshoot("passkey-signin");
  await answered(w.passkeyContinue); plain("the sign-in", (await manager.passkeys.wait(signingIn.id)).state, "done");
  const nobody = await manager.passkeys.get({ rpId: "example.org", clientDataHash: randomBytes(32).toString("base64"), allow: [] }); await showing(w.passkeyNone("example.org")); await reqshoot("passkey-none"); plain("none: Close alone", await evaluate("[...document.querySelectorAll('.dialog.request button')].map(item => item.textContent.trim())"), [w.close]); await answered(w.close, 'document.querySelector(".dialog.request")');
  plain("no passkey to sign in", (await manager.passkeys.wait(nobody.id)).state, "cancelled");
  const longName = "Northwind Customer Records Synchronisation Service Beta", longApp = await as("northwind-sync", longName); await manager.apps.allow("northwind-sync", { masterPassword: password }); await longApp.present();
  const longPermit = await longApp.permissions.request(); await showing(`${longName} (northwind-sync)`); await reqshoot("import-long"); await answered(w.deny); await longApp.prompts.wait(longPermit.id);
  // A typed-secret request: a panel with one field per label asked; from five fields the list scrolls inside four. Use once hands the values over, Save keeps them as a new entry, Cancel ends the request.
  say(`request window ${polishLang}: typed secrets with one, four, twelve and long labels, and a name already taken`);
  {
    const asked = { name: "Cloudflare notes", note: "Token de Cloudflare con permiso para editar el DNS de northwind.example." };
    const subtitle = name => `Claude Code · ${name}`;
    const panel = () => evaluate(`(() => { const list = document.querySelector(".askfields"), form = document.querySelector(".askform"), who = document.querySelector(".rwho"); return [document.querySelectorAll(".askform input").length, list.classList.contains("scroll"), Math.round(list.getBoundingClientRect().height), list.classList.contains("fade-bottom"), who.scrollWidth <= who.clientWidth, who.title, document.activeElement?.getAttribute("name") ?? null, getComputedStyle(form).paddingTop]; })()`);
    const buttons = () => evaluate(`[...document.querySelectorAll(".dialog.request .answers button, .dialog.request .rfoot button")].map(item => item.textContent.trim())`);
    // One field: Save keeps the token as a new API key and hands it to the program.
    const one = await agent.ask.request({ kind: "apikey", name: asked.name, note: asked.note, fields: ["Token"] });
    await showing(w.askKey, subtitle(asked.name), asked.note);
    plain("one field: the first field is focused, no scroll, the panel's padding is 15 + the border", [(await panel())[0], (await panel())[1], (await panel())[6], (await panel())[7]], [1, false, "Token", "15px"]);
    plain("one field: Use once, Save and Cancel", await buttons(), [w.askOnce, w.save, w.cancel]);
    await reqshoot("entryask-one"); await type("Token", "synthetic-cloudflare-token"); await answered(w.save);
    const kept = await agent.ask.wait(one.id); plain("one field: saved and handed over", [kept.state, kept.saved, kept.values], ["done", true, [{ label: "Token", value: "synthetic-cloudflare-token" }]]);
    check.equal((await manager.entries.get(kept.entry)).entry.title, asked.name);
    // Four variables, two typed: Use once answers without keeping anything, the two left empty come back empty.
    const labels = ["DATABASE_URL", "SESSION_SECRET", "SMTP_USER", "SMTP_PASSWORD"], environment = await agent.ask.request({ kind: "env", name: "Nebula producción", note: "Variables del archivo .env del servidor.", fields: labels });
    await showing(w.askEnv, subtitle("Nebula producción")); await type("DATABASE_URL", "postgres://synthetic"); await type("SESSION_SECRET", "synthetic-session");
    plain("four fields: all four shown without a scroll, mono labels", [(await panel())[0], (await panel())[1], await evaluate(`document.querySelectorAll(".askform .label.mono").length`)], [4, false, 4]);
    await reqshoot("entryask-env"); await answered(w.askOnce);
    const typed = await agent.ask.wait(environment.id); plain("four fields: handed over, nothing kept", [typed.saved, typed.values.map(item => item.value), (await manager.entries.list()).some(row => row.entry.title === "Nebula producción")], [false, ["postgres://synthetic", "synthetic-session", "", ""], false]);
    // A value of several lines keeps them, hidden and in a field of the same height; nothing is copied out of it while it is hidden.
    const pem = "-----BEGIN SYNTHETIC-----\r\nline one\r\nline two\r\n-----END SYNTHETIC-----\r\n", lined = await agent.ask.request({ kind: "env", name: "Quantum server", note: "One value of several lines.", fields: ["PRIVATE_KEY", "PORT"] });
    await showing(w.askEnv, subtitle("Quantum server"));
    const fieldBox = () => evaluate(`(() => { const box = document.querySelector(".askform .input").getBoundingClientRect(); return [box.width, box.height].map(Math.round); })()`), boxBefore = await fieldBox();
    await pasteInto('.askform input[name="PRIVATE_KEY"]', pem); await poll("the value as a text area", () => exists('.askform textarea[name="PRIVATE_KEY"].masked'));
    const copyOut = () => evaluate(`(() => { const area = document.querySelector(".askform textarea"); area.focus(); area.select(); const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }); area.dispatchEvent(event); return event.defaultPrevented; })()`);
    plain("several lines: the field keeps its size and, hidden, gives nothing to copy", [await fieldBox(), await copyOut()], [boxBefore, true]);
    await reqshoot("entryask-lines"); await evaluate(`document.querySelector(".askform .input button").click()`); await poll("the value shown", () => evaluate(`!document.querySelector(".askform textarea").classList.contains("masked")`));
    plain("several lines: shown, the field keeps its size", await fieldBox(), boxBefore); await reqshoot("entryask-lines-shown");
    await type("PORT", "8080"); await answered(w.save);
    const linedAnswer = await agent.ask.wait(lined.id); plain("several lines: they reach the program whole", linedAnswer.values.map(item => item.value), [pem.replace(/\r\n/g, "\n"), "8080"]);
    await manager.entries.remove(linedAnswer.entry, (await manager.entries.get(linedAnswer.entry)).version);
    // Twelve variables: four show, the rest scroll behind a fade; Cancel ends the request.
    const many = await agent.ask.request({ kind: "env", name: "Lyra servidor", note: "Variables del archivo .env del servidor.", fields: ["DATABASE_URL", "REDIS_URL", "SESSION_SECRET", "JWT_SECRET", "SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "STRIPE_KEY", "STRIPE_WEBHOOK_SECRET", "S3_ACCESS_KEY", "S3_SECRET_KEY", "SENTRY_DSN"] });
    await showing(w.askEnv, subtitle("Lyra servidor")); await poll("the list fades below", async () => (await panel())[3]);
    const rowsMany = await panel(); plain("twelve fields: they scroll inside four", [rowsMany[0], rowsMany[1], rowsMany[2] <= 316], [12, true, true]);
    await reqshoot("entryask-many"); await answered(w.cancel); plain("twelve fields: Cancel ends the request", await agent.ask.wait(many.id), { state: "cancelled" });
    // Long name, note and label: the subtitle is one line with the whole text in its tooltip, the label is one line, and the card keeps its width.
    const longName = "Cloudflare token para el certificado de notes.northwind.example en el servidor", longLabel = "Token de la API de Cloudflare con permiso de edición de zona DNS";
    const long = await agent.ask.request({ kind: "apikey", name: longName, note: "Token de Cloudflare con permiso para editar el DNS de northwind.example, usado por certbot para renovar el certificado cada noventa días.", fields: [longLabel] });
    await showing(w.askKey, longName);
    const [, , , , oneLine, title] = await panel(); plain("long names: one line with the whole text in the tooltip", [oneLine === false, title], [true, subtitle(longName)]);
    plain("long label: one line, cut with an ellipsis", await evaluate(`(() => { const label = document.querySelector(".askform .label"); return [getComputedStyle(label).whiteSpace, getComputedStyle(label).textOverflow, label.scrollWidth > label.clientWidth, label.title]; })()`), ["nowrap", "ellipsis", true, longLabel]);
    await reqshoot("entryask-long"); await answered(w.cancel); await agent.ask.wait(long.id);
    // The name is taken now: the card says so and Save would add a second one.
    const taken = await agent.ask.request({ kind: "apikey", name: asked.name, note: asked.note, fields: ["Token"] });
    await showing(w.askKey, w.askExists(asked.name, false)); await reqshoot("entryask-exists"); await answered(w.askOnce);
    plain("a name already taken: Use once keeps nothing", [(await agent.ask.wait(taken.id)).saved, (await manager.entries.list()).filter(row => row.entry.title === asked.name).length], [false, 1]);
    // Any entry: files are rows after the fields, chosen through the window's own file dialog; only Save and Cancel are offered.
    const pickFolder = path.join(scratch, "ask-files"); fs.mkdirSync(pickFolder, { recursive: true });
    const fileAt = (name, bytes) => { const target = path.join(pickFolder, name); fs.writeFileSync(target, bytes); return target; };
    const choose = async (label, target) => { saved.attachment = target; await click(w.askChooseFile(label)); };
    const chosen = () => evaluate(`[...document.querySelectorAll(".askdrop")].map(box => [box.querySelector(".askname")?.textContent ?? null, box.querySelector(".asksize")?.textContent ?? null])`);
    const rowErrors = () => evaluate(`[...document.querySelectorAll(".askerror")].map(line => line.textContent.trim())`);
    const saveDisabled = () => evaluate(`[...document.querySelectorAll(".dialog.request .answers button")].find(item => item.textContent.trim() === ${JSON.stringify(w.save)}).disabled`);
    const notices = () => evaluate(`[...document.querySelectorAll(".dialog.request .notice")].map(item => item.textContent.trim())`);
    const account = fileAt("service-account.json", "synthetic account");
    const three = await agent.ask.request({ kind: "env", name: "Nebula pagos", note: "Claves del servidor de pagos.", fields: ["API_KEY", "API_SECRET", "WEBHOOK_SECRET"], files: ["Service account"] });
    await showing(w.askEnv, subtitle("Nebula pagos")); await type("API_KEY", "synthetic-one"); await type("API_SECRET", "synthetic-two");
    plain("three keys and a file: Save waits for the file and there is no Use once", [await buttons(), await saveDisabled(), await chosen()], [[w.cancel, w.save], true, [[null, null]]]);
    await reqshoot("entryask-files-before");
    await choose("Service account", fileAt("empty.json", "")); await poll("the refusal", async () => (await rowErrors())[0] === w.askFileEmpty); check.equal(await saveDisabled(), true);
    await choose("Service account", account); await poll("the file is shown", async () => (await chosen())[0][0] === "service-account.json");
    plain("three keys and a file: chosen", [(await chosen())[0][1], await saveDisabled(), await notices()], [w.kb(17), false, []]);
    await reqshoot("entryask-files-after");
    await click(w.removeFile("service-account.json")); await poll("the file is taken out", async () => (await chosen())[0][0] === null); check.equal(await saveDisabled(), true);
    await choose("Service account", account); await poll("the file is back", async () => (await chosen())[0][0] !== null);
    // The file row by click, by keyboard and by drop, as the browser receives them.
    const area = ".askdrop", chooseName = w.askChooseFile("Service account"), removeName = name => w.removeFile(name), name = async () => (await chosen())[0][0];
    const shown = value => poll(`the file ${value}`, async () => (await name()) === value && !(await evaluate(`document.querySelector(".dialog.request").hasAttribute("aria-busy")`)));
    const dialogsSince = () => { const before = saved.dialogs; return () => saved.dialogs - before; };
    await click(removeName("service-account.json")); await shown(null);
    plain("empty row: a dashed area with its button, one tab stop and no button inside another", await evaluate(`(() => { const box = document.querySelector(".askdrop"); return [getComputedStyle(box).borderTopStyle, box.querySelector(".asktext").textContent, box.querySelectorAll("button, [tabindex]").length, box.tagName, box.hasAttribute("tabindex"), Math.round(box.getBoundingClientRect().height), box.querySelectorAll(":scope > svg").length, box.querySelectorAll("button svg").length]; })()`), ["dashed", w.askDropHere, 1, "DIV", false, 40, 0, 1]);
    let count = dialogsSince(); saved.attachment = account; await mouseAt(".askdrop .asktext"); await shown("service-account.json");
    plain("a click on the area opens the dialog once, then focus is on Change", [count(), await focusedControl()], [1, w.askChangeFile]);
    plain("chosen row: solid and not a field", await evaluate(`(() => { const box = document.querySelector(".askdrop"); return [getComputedStyle(box).borderTopStyle, box.classList.contains("input"), box.querySelectorAll("input").length]; })()`), ["solid", false, 0]);
    await keyOn("Tab"); check.equal(await focusedControl(), removeName("service-account.json")); await keyOn("Enter"); await shown(null); check.equal(await focusedControl(), chooseName);
    count = dialogsSince(); await keyOn("Space"); await shown("service-account.json"); plain("Space opens the dialog once", [count(), await focusedControl()], [1, w.askChangeFile]);
    count = dialogsSince(); saved.attachment = fileAt("second.json", "second"); await keyOn("Enter"); await shown("second.json"); plain("Enter on Change", [count(), await focusedControl()], [1, w.askChangeFile]);
    saved.attachment = undefined; await keyOn("Enter"); await shown("second.json"); plain("a cancelled change keeps the file", [await rowErrors(), await focusedControl()], [[""], w.askChangeFile]);
    saved.attachment = fileAt("empty.json", ""); await keyOn("Space"); await poll("the refusal of a change", async () => (await rowErrors())[0] === w.askFileEmpty); await shown("second.json");
    plain("a refused change: kept, said under its row, tied and announced, nothing at the foot", await evaluate(`(() => { const line = document.querySelector(".askerror"), button = document.querySelector('.askdrop [data-act="change"]'); return [button.getAttribute("aria-describedby") === line.id, line.getAttribute("aria-live"), line.querySelector('[role="alert"]') !== null]; })()`), [true, "polite", true]);
    check.deepEqual(await notices(), [w.askFileEmpty]); check.equal(await evaluate(`document.querySelectorAll(".dialog.request .notice").length - document.querySelectorAll(".askerror .notice").length`), 0);
    saved.attachment = account; await keyOn("Enter"); await shown("service-account.json"); check.deepEqual(await rowErrors(), [""]);
    await dragFiles(area, [fileAt("dropped.json", "dropped")]); await shown("dropped.json");
    await click(removeName("dropped.json")); await shown(null);
    await evaluate(`document.querySelector('input[name="WEBHOOK_SECRET"]').focus()`); await keyOn("Tab"); check.equal(await focusedControl(), w.reveal); await keyOn("Tab"); check.equal(await focusedControl(), chooseName);
    await dragFiles(area, [account], ["dragEnter", "dragOver"]); check.equal(await evaluate(`document.querySelector(".askdrop").classList.contains("over")`), true);
    await devtools("Input.dispatchDragEvent", { type: "dragCancel", x: 1, y: 1, data: { items: [], files: [account], dragOperationsMask: 1 } });
    await dragFiles(area, [account, fileAt("other.json", "other")]); await poll("two files are refused", async () => (await rowErrors())[0] === w.askOneFile); check.equal(await name(), null);
    await dragFiles(area, [pickFolder]); await poll("a folder is refused", async () => (await rowErrors())[0] === w.fileUnreadable); check.equal(await name(), null);
    const large = path.join(pickFolder, "large.bin"), handle = fs.openSync(large, "w"); fs.ftruncateSync(handle, 21 * 1024 * 1024); fs.closeSync(handle);
    await dragFiles(area, [large]); await poll("a file over the limit is refused", async () => (await rowErrors())[0] === w.fileTooLarge); check.equal(await name(), null);
    const address = await evaluate("location.href");
    for (const outside of [".rwho", ".dialog.request .answers", ".askform .label", ".titlebar"]) await dragFiles(outside, [account]);
    await wait(200); plain("a file dropped outside a row does nothing", [await evaluate("location.href"), await name()], [address, null]);
    // On a narrow card the hint stays on one line, short or gone, and the row keeps its height.
    const [, tall] = win.getContentSize(); win.webContents.enableDeviceEmulation({ screenPosition: "mobile", screenSize: { width: 320, height: tall }, viewSize: { width: 320, height: tall }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, scale: 1 }); await wait(400); await frame();
    plain("narrow: one line, 40 high", await evaluate(`(() => { const box = document.querySelector(".askdrop"), hint = box.querySelector(".asktext"); return [[${JSON.stringify(w.askDropShort)}, ""].includes(hint.textContent), hint.scrollWidth <= hint.clientWidth, Math.round(box.getBoundingClientRect().height)]; })()`), [true, true, 40]);
    win.webContents.disableDeviceEmulation(); await wait(400); await frame(); plain("wide again: the whole hint", await evaluate(`document.querySelector(".asktext").textContent`), w.askDropHere);
    await dragFiles(area, [account]); await shown("service-account.json"); check.deepEqual(await rowErrors(), [""]);
    await answered(w.save);
    const made = await agent.ask.wait(three.id); plain("three keys and a file: saved and handed over", [made.saved, made.values.map(item => item.value), made.files], [true, ["synthetic-one", "synthetic-two", ""], ["Service account"]]);
    plain("three keys and a file: the entry", (await manager.entries.get(made.entry)).entry.files.map(file => file.name), ["service-account.json"]);
    const login = await agent.ask.request({ kind: "login", name: "Panel de pagos", note: "Acceso al panel.", fields: ["username", "password", "website"] });
    await showing(w.askEntry("login"), subtitle("Panel de pagos"));
    plain("login: the form's own words, only the password hidden", await evaluate(`[[...document.querySelectorAll(".askform .label")].map(item => item.textContent), [...document.querySelectorAll(".askform input")].map(item => item.type)]`), [["username", "password", "website"].map(id => w.fieldLabel(id)), ["text", "password", "text"]]);
    await type("username", "alex.rivera"); await type("website", "nope"); await click(w.save); await poll("the website is refused", async () => (await text()).includes(w.badValue("website")));
    await type("website", "https://example.com"); await reqshoot("entryask-login"); await answered(w.save);
    const signedUp = await agent.ask.wait(login.id); plain("login: nothing comes back", [signedUp.saved, signedUp.values, signedUp.fields], [true, undefined, ["username", "password", "website"]]);
    const card = await agent.ask.request({ kind: "card", name: "Tarjeta de la empresa", note: "Para los pagos del servidor.", fields: ["number", "expiry", "securityCode", "holder"] });
    await showing(w.askEntry("card"), subtitle("Tarjeta de la empresa")); await type("number", "1234"); await click(w.save);
    await poll("the number is refused", async () => (await text()).includes(w.badValue("number"))); await reqshoot("entryask-card-wrong");
    plain("card: nothing saved with a wrong number", (await manager.entries.list()).some(row => row.entry.title === "Tarjeta de la empresa"), false);
    await answered(w.cancel); plain("card: cancelled", await agent.ask.wait(card.id), { state: "cancelled" });
    const note = await agent.ask.request({ kind: "note", name: "Hoja de recuperación", note: "El PDF que entrega el proveedor.", fields: [], files: ["Recovery sheet"] });
    await showing(w.askEntry("note"), subtitle("Hoja de recuperación")); await choose("Recovery sheet", fileAt("recovery.pdf", randomBytes(2048))); await poll("the file is shown", async () => (await chosen())[0][0] !== null);
    await reqshoot("entryask-note-file"); await answered(w.save); plain("a note with only a file", (await agent.ask.wait(note.id)).files, ["Recovery sheet"]);
    const longFile = `northwind-production-service-account-credentials-for-the-quarterly-reconciliation-${"x".repeat(40)}.json`;
    const wide = await agent.ask.request({ kind: "doc", name: "Credenciales", note: "Archivos del proveedor.", fields: ["Account", "Project", "Region", "Owner"], files: ["Credentials", "Certificate"] });
    await showing(w.askEntry("doc"), subtitle("Credenciales"));
    await dragFiles(".askfields .fg:last-child .askdrop", [fileAt("certificate.pem", "certificate")]); await poll("the second row", async () => (await chosen())[1][0] === "certificate.pem");
    check.equal((await chosen())[0][0], null); await choose("Credentials", fileAt(longFile, "synthetic")); await poll("the long name", async () => (await chosen())[0][0] === longFile);
    plain("a long file name: one line, cut, the whole name in the tooltip", await evaluate(`(() => { const name = document.querySelector(".askname"), box = name.parentElement, list = document.querySelector(".askfields"); return [name.scrollWidth > name.clientWidth, name.title.length, box.scrollWidth <= box.clientWidth, list.classList.contains("scroll"), Math.round(box.getBoundingClientRect().height)]; })()`), [true, longFile.length, true, true, 40]);
    await evaluate(`document.querySelector(".askfields").scrollTop = 1000`); await reqshoot("entryask-long-file"); await answered(w.cancel); await agent.ask.wait(wide.id);
  }
  // The pick card: choosing an API key inside Vault. The card is as tall as its content and so is the window; the list shows five rows and scrolls from six keys; the search is in the card from six keys only; one line under the list
  // says what Allow does; nothing is chosen beforehand; a key the app is not allowed for carries a warning and, once chosen, the line says the app is added to the key.
  say(`request window ${polishLang}: the pick card with none, one, three, five, six and fifteen keys`);
  {
    // An approval given in this window holds for the requests that follow; a lock and an unlock by another app end it, so the card asks for its proof again.
    await manager.lock(); await manager.unlock(password); await running.link.refresh(true);
    // The person touches the window first, as a person choosing a key does: a start for prompts then stays open while a hundred keys are filled in (the idle close is tested in units).
    for (const type of ["mouseDown", "mouseUp"]) win.webContents.sendInputEvent({ type, x: 100, y: 60, button: "left", clickCount: 1 }); await evaluate("dispatchEvent(new PointerEvent('pointerdown'))"); await wait(200);
    const card = "document.querySelector('.dialog.request')";
    const LONGEST = "Northwind Customer Records Synchronisation Service Production Key for the Quarterly Reconciliation of Every Regional Warehouse and Supplier Account";
    // The service allows an app 240 calls a minute; filling a hundred keys waits out the limit instead of failing.
    const paced = async call => { for (let tries = 0; ; tries++) { try { return await call(); } catch (error) { if (tries > 30 || !/rate_limited/.test(String(error && error.message || error))) throw error; await wait(3000); } } };
    const fillKeys = async (total, longest = false) => {
      for (const row of (await paced(() => manager.entries.list())).filter(item => item.entry.kind === "apikey")) await paced(() => manager.entries.remove(row.entry.id, row.version, { masterPassword: password }));
      const made = [];
      for (let index = 0; index < total; index++) {
        const entry = core.newEntry("apikey"); entry.title = longest && index === 1 ? LONGEST : total >= 15 && index === 4 ? "Northwind Customer Records Synchronisation Service Production Key" : `Pick key ${index}`;
        entry.fields = [{ id: "key", name: "Key", secret: true, value: `synthetic-${randomBytes(12).toString("hex")}` }, { id: "apps", name: "", secret: false, value: index % 3 === 0 ? "lyra" : "northwind-sync" }];
        await paced(() => manager.entries.save(entry, 0, { masterPassword: password })); made.push(entry);
      }
      return made;
    };
    const rows = () => evaluate("[...document.querySelectorAll('.pickrows .choice')].map(row => row.textContent.trim())");
    const choose = label => evaluate(`(() => { const row = [...document.querySelectorAll('.pickrows .choice')].find(item => item.textContent.includes(${JSON.stringify(label)})); if (!row) return false; row.click(); return true; })()`);
    const allowButton = "[...document.querySelectorAll('.dialog.request button')].find(item => item.textContent.trim() === " + JSON.stringify(w.allow) + ")";
    const allowDisabled = () => evaluate(`${allowButton}.disabled`);
    const allowLook = () => evaluate(`(() => { const style = getComputedStyle(${allowButton}); return [style.opacity, style.backgroundColor, style.color]; })()`);
    const listHeight = () => evaluate("Math.round(document.querySelector('.pickrows').getBoundingClientRect().height)");
    const scrolls = () => evaluate("(() => { const list = document.querySelector('.pickrows'); return list.scrollHeight > list.clientHeight + 1; })()");
    const searches = () => evaluate("document.querySelectorAll('.dialog.request input[name=search], .dialog.request [role=searchbox], .dialog.request [type=search]').length");
    // The first row ends where the list's column ends (the search field's, when there is one) within a pixel; the list fades by its scroll position (top, bottom).
    const rowEnd = () => evaluate("(() => { const rows = document.querySelector('.pickrows'), edge = (rows.parentElement.querySelector('.fg') ?? rows.closest('.dialog.request').querySelector(':scope > .rhead')); const right = edge.classList.contains('fg') ? edge.getBoundingClientRect().right : document.querySelector('.dialog.request').getBoundingClientRect().right - 24; return Math.abs(rows.querySelector('.choice').getBoundingClientRect().right - right) <= 1; })()");
    const pickFade = () => evaluate("(() => { const list = document.querySelector('.pickrows'); return [list.classList.contains('fade-top'), list.classList.contains('fade-bottom')]; })()");
    const closed = async work => { controls.length = 0; await work(); await poll("the window closes", async () => controls.includes("close")); controls.length = 0; };
    const line = () => evaluate("(() => { const text = document.querySelector('.dialog.request .rtext'); return [text.textContent, text.getAttribute('aria-live'), document.querySelectorAll('.dialog.request .rtext').length, document.querySelectorAll('.dialog.request .pickslot').length]; })()");
    // One line: the paragraph is as tall as its line height. Its gaps: list to text, text to what follows (the password field or the buttons), what comes before the buttons to the buttons, the buttons to the link row; all 16 within a pixel.
    const oneLine = () => evaluate("(() => { const text = document.querySelector('.dialog.request .rtext'); return Math.round(text.getBoundingClientRect().height) === parseFloat(getComputedStyle(text).lineHeight); })()");
    const gaps = () => evaluate(`(() => {
      const dialog = document.querySelector('.dialog.request'), text = dialog.querySelector('.rtext'), list = dialog.querySelector('.pickrows'), answers = dialog.querySelector('.answers'), foot = dialog.querySelector('.rfoot'), body = text.parentElement;
      const shown = node => !!node && node.getClientRects().length > 0, box = node => node.getBoundingClientRect();
      let next = body.nextElementSibling; while (next && !shown(next)) next = next.nextElementSibling;
      let before = answers.previousElementSibling; while (before && !shown(before)) before = before.previousElementSibling;
      return [box(text).top - box(list).bottom, box(next).top - box(text).bottom, box(answers).top - box(before).bottom, shown(foot) ? box(foot).top - box(answers).bottom : 16].map(gap => Math.abs(gap - 16) <= 1);
    })()`);
    const fits = () => evaluate("(() => { const card = document.querySelector('.dialog.request').getBoundingClientRect().height, bar = document.querySelector('.titlebar').getBoundingClientRect().height; return [innerHeight, card + bar]; })()").then(([inner, wanted]) => Math.abs(inner - wanted) <= 2 && Math.abs(win.getContentSize()[1] - wanted) <= (scaled ? 4 : 2));
    const open = async (total, tag, longest = false) => {
      const made = await fillKeys(total, longest), ticket = await lyra.keys.pick();
      await showing(w.pickAsk);
      if (total === 0) await showing(w.pickNoKeys, w.pickNoKeysBody); else await poll(`${total} keys listed`, async () => (await count(".pickrows .choice")) === total);
      await reqshoot(tag);
      plain(`${total} keys: the title, the line under it and the window as tall as the card`, [await evaluate("[document.getElementById('dialog-title').textContent, document.querySelector('.rwho').textContent, document.querySelector('.pickrows')?.getAttribute('aria-label') ?? null]"), await fits()], [[w.pickAsk, "Lyra", total === 0 ? null : w.pickAsk], true]);
      return { made, ticket };
    };
    // None: the empty message and Close alone, no search, line or password, fitted; Close ends the pick as cancelled.
    { const { ticket } = await open(0, "pick-none");
      plain("none: Close alone", await evaluate("[...document.querySelectorAll('.dialog.request button')].map(item => item.textContent.trim())"), [w.close]);
      plain("none: no field and no line", await evaluate("[document.querySelectorAll('.dialog.request input').length, document.body.innerText.includes(" + JSON.stringify(w.keyNote("Lyra")) + ")]"), [0, false]);
      await closed(() => click(w.close, card)); plain("none: the app is told", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    // One: no search; the list is one row tall; nothing is chosen beforehand; Allow is off and neutral; Deny cancels.
    { const { ticket } = await open(1, "pick-one");
      plain("one: nothing chosen, Allow off, no search, one row tall", [await evaluate("document.querySelectorAll('.pickrows input:checked').length"), await allowDisabled(), await searches(), await listHeight()], [0, true, 0, 38]);
      plain("one: the row is as wide as the card's content", await rowEnd(), true);
      await closed(() => click(w.deny, card)); plain("one: Deny cancels", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    // Three: the warning of a key not yet allowed has its name and its tooltip; one line, the key note; no search; the app cancelling closes the card.
    { const { ticket } = await open(3, "pick-few");
      plain("few: three rows, nothing chosen, no search", [await rows(), await evaluate("document.querySelectorAll('.pickrows input:checked').length"), await searches()], [["Pick key 0", "Pick key 1", "Pick key 2"], 0, 0]);
      plain("few: warning on the two keys not allowed", await evaluate("[...document.querySelectorAll('.pickrows .choice')].map(row => { const mark = row.querySelector('.warn'); return mark ? [mark.getAttribute('role'), mark.getAttribute('aria-label'), mark.title] : null; })"),
        [null, ["img", w.pickNotAllowed("Lyra"), w.pickNotAllowed("Lyra")], ["img", w.pickNotAllowed("Lyra"), w.pickNotAllowed("Lyra")]]);
      plain("few: one paragraph, polite, the key note, one line, no separate note line", [await line(), await oneLine()], [[w.keyNote("Lyra"), "polite", 1, 0], true]);
      plain("few: 16 px from the list, to the buttons, and to the link row", await gaps(), [true, true, true, true]);
      await closed(() => lyra.keys.pickCancel(ticket.id)); plain("few: the app cancelled", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    // Choosing a key not yet allowed: the line changes in the same paragraph and stays one line, Allow turns on, the list keeps its height. Allowing with the master password ends the pick and the key is granted.
    { const { made, ticket } = await open(3, "pick-few-again");
      plain("few: the list is three rows tall and does not fade", [await listHeight(), await pickFade()], [3 * 38 + 2 * 4, [false, false]]);
      plain("few: the row is as wide as the card's content", await rowEnd(), true);
      const off = await allowLook(); plain("few: Allow off is neutral, not dimmed", off[0], "1");
      const before = await evaluate("document.querySelector('.dialog.request').getBoundingClientRect().height");
      check.equal(await choose("Pick key 1"), true); await showing(w.pickAdds("Lyra")); await reqshoot("pick-few-chosen");
      plain("few: Allow on and the line says the app is added, still one line", [await allowDisabled(), (await line())[0], await oneLine(), (await allowLook())[1] !== off[1]], [false, w.pickAdds("Lyra"), true, true]);
      plain("few: the card kept its height and its gaps", [await evaluate("document.querySelector('.dialog.request').getBoundingClientRect().height") === before, await gaps()], [true, [true, true, true, true]]);
      check.equal(await choose("Pick key 0"), true); await showing(w.keyNote("Lyra")); plain("few: a key already allowed brings the note back", [(await line())[0], await oneLine()], [w.keyNote("Lyra"), true]);
      check.equal(await choose("Pick key 1"), true); await showing(w.pickAdds("Lyra"));
      const hello = !(await exists('input[name="password"]')), tall = await evaluate("document.querySelector('.dialog.request').getBoundingClientRect().height");
      if (hello) await click(w.usePassword, card);
      await poll("the password field", () => exists('input[name="password"]'));
      plain("few: the field sits between the text and the buttons", await evaluate("(() => { const text = document.querySelector('.dialog.request .rtext').parentElement, field = document.querySelector('input[name=password]').closest('.fg'), answers = document.querySelector('.dialog.request .answers'); return [text.nextElementSibling === field, field.nextElementSibling === answers || [...answers.parentElement.children].indexOf(field) < [...answers.parentElement.children].indexOf(answers)]; })()"), [true, true]);
      if (hello) { await poll("the window grows", async () => (await evaluate("document.querySelector('.dialog.request').getBoundingClientRect().height")) > tall); plain("few: the window follows the field", await fits(), true); }
      await type("password", password); await reqshoot("pick-few-password");
      await poll("the choice is kept", async () => (await evaluate("document.querySelectorAll('.pickrows input:checked').length")) === 1);
      if (hello) { await click(w.useHello, card); await poll("the field goes", async () => !(await exists('input[name="password"]'))); await poll("the window shrinks back", async () => (await evaluate("document.querySelector('.dialog.request').getBoundingClientRect().height")) === tall); plain("few: back with Windows Hello, the window fits", [await fits(), await gaps()], [true, [true, true, true, true]]); await click(w.usePassword, card); await poll("the password field", () => exists('input[name="password"]')); await type("password", password); }
      await click(w.allow, card);
      const done = await lyra.prompts.wait(ticket.id); plain("few: the pick is done with the chosen key", [done.state, done.entry.id === made[1].id, done.entry.label], ["done", true, "Pick key 1"]);
      plain("few: the app holds the key now", (await lyra.keys.list()).some(row => row.id === made[1].id), true);
      plain("few: the app reads it with no further prompt", (await lyra.keys.read(made[1].id)).key === made[1].fields[0].value, true);
      await poll("the window closes", async () => controls.includes("close")); controls.length = 0; }
    // Five: the list shows all five rows and does not scroll; no search. Six: the list is as tall as with five, scrolls and fades, and the search is in the card.
    { const { ticket } = await open(5, "pick-five");
      plain("five: no search, the list does not scroll, 206 tall", [await searches(), await scrolls(), await listHeight(), await pickFade()], [0, false, 5 * 38 + 4 * 4, [false, false]]);
      plain("five: one line and the gaps", [await oneLine(), await gaps()], [true, [true, true, true, true]]);
      await closed(() => click(w.deny, card)); plain("five: Deny cancels", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    let sixHeight = 0;
    { const { ticket } = await open(6, "pick-six"); sixHeight = win.getContentSize()[1];
      plain("six: the search is there, the list scrolls inside 206 and fades at the bottom", [await searches(), await scrolls(), await listHeight(), await pickFade()], [1, true, 5 * 38 + 4 * 4, [false, true]]);
      plain("six: the row is as wide as the search", await rowEnd(), true);
      await closed(() => click(w.deny, card)); plain("six: Deny cancels", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    // Fifteen: the search stays while typing, even when the filter leaves few rows; the list scrolls inside its own height, fading; the long-name key chosen leaves the line on one line.
    { const { ticket } = await open(15, "pick-many");
      plain("many: the row is as wide as the search", await rowEnd(), true);
      plain("many: before scrolling it fades at the bottom only", await pickFade(), [false, true]);
      await evaluate("(() => { const list = document.querySelector('.pickrows'); list.scrollTop = list.scrollHeight; })()"); await frame();
      plain("many: scrolled to the end it fades at the top only", await pickFade(), [true, false]);
      plain("many: scrolled, the row is still as wide as the search", await rowEnd(), true); await reqshoot("pick-many-scrolled"); check.equal(await choose("Northwind Customer Records"), true); await showing(w.pickAdds("Lyra")); await reqshoot("pick-many-chosen");
      plain("many: the long-name key chosen, the line is one line", [(await line())[0], await oneLine(), await gaps()], [w.pickAdds("Lyra"), true, [true, true, true, true]]);
      plain("many: five rows tall, the rest scrolls, fading", [await listHeight(), await scrolls(), (await pickFade()).some(Boolean)], [5 * 38 + 4 * 4, true, true]);
      await type("search", "KEY 1"); plain("many: the search filters without accents or case and and clears a choice it hides", [await searches(), (await rows()).length > 0 && (await rows()).every(row => /key 1/i.test(row)), await allowDisabled(), await evaluate("document.querySelectorAll('.pickrows input:checked').length"), (await line())[0]], [1, true, true, 0, w.keyNote("Lyra")]);
      await type("search", "zzz"); await frame(); await reqshoot("pick-many-nomatch");
      plain("many: a search with no match draws no row; the search, the list area and the window stay", [await count(".pickrows .choice"), await searches(), await allowDisabled(), await listHeight(), await fits(), win.getContentSize()[1] === sixHeight], [0, 1, true, 5 * 38 + 4 * 4, true, true]);
      plain("many: no match shows the message, nothing chosen, the key note", [await evaluate("document.querySelector('.pickrows .none')?.textContent"), await evaluate("document.querySelectorAll('.pickrows input:checked').length"), (await line())[0]], [w.pickNoMatch, 0, w.keyNote("Lyra")]);
      await type("search", "Key 14"); await poll("one row", async () => (await count(".pickrows .choice")) === 1);
      plain("many: a search that leaves one row keeps the search, the list area and the window", [await searches(), await listHeight(), await fits(), win.getContentSize()[1] === sixHeight], [1, 5 * 38 + 4 * 4, true, true]);
      check.equal(await choose("Pick key 14"), true); await showing(w.pickAdds("Lyra")); await type("search", "Key 13"); await poll("the other row", async () => (await rows())[0] === "Pick key 13"); await reqshoot("pick-many-onerow");
      plain("many: the chosen row hidden by the search: nothing chosen, Allow off, the key note", [await evaluate("document.querySelectorAll('.pickrows input:checked').length"), await allowDisabled(), (await line())[0]], [0, true, w.keyNote("Lyra")]);
      await type("search", ""); await poll("all rows again", async () => (await count(".pickrows .choice")) === 15);
      await closed(() => click(w.deny, card)); plain("many: Deny cancels", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    // A hundred keys: the list scrolls inside its height, the search is shown, the window is as tall as with six.
    { const { ticket } = await open(100, "pick-hundred");
      plain("hundred: search shown, the list scrolls inside 206, the window as with six", [await searches(), await scrolls(), await listHeight(), win.getContentSize()[1] === sixHeight, await fits()], [1, true, 5 * 38 + 4 * 4, true, true]);
      await closed(() => click(w.deny, card)); plain("hundred: Deny cancels", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    // The longest key name, chosen: the row ends in an ellipsis and the line stays one line, in this language.
    { const { ticket } = await open(6, "pick-longest", true);
      check.equal(await choose("Northwind Customer Records Synchronisation Service Production Key for"), true); await showing(w.pickAdds("Lyra")); await reqshoot("pick-longest-chosen");
      plain("longest: the name ends in an ellipsis, the line is one line, the window as with six", await evaluate("(() => { const name = document.querySelector('.pickrows .choice.on .strong'); return [name.scrollWidth > name.clientWidth, getComputedStyle(name).textOverflow]; })()"), [true, "ellipsis"]);
      plain("longest: one line and the window", [await oneLine(), await gaps(), win.getContentSize()[1] === sixHeight], [true, [true, true, true, true], true]);
      await closed(() => click(w.deny, card)); plain("longest: Deny cancels", await lyra.prompts.wait(ticket.id), { state: "cancelled" }); }
    await fillKeys(0);
  }
  await submit(Array.from({ length: 8 }, (_, i) => ["npm", "run", `task-${i + 1}`])); await showing(w.runAsk(8), w.moreCommands(5)); plain("three commands shown", await count(".command"), 3); await reqshoot("run-8");
  await click(w.moreCommands(5)); await showing("task-8"); plain("all eight shown", await count(".command"), 8); await reqshoot("run-8-open"); await answered(w.reject);
  await submit([["npm", "test"]], "absent"); await showing(w.runMissing("absent")); await reqshoot("run-missing"); await answered(w.reject);

  say(`request window ${polishLang}: opening Vault by hand turns it into the full window with the card over it`);
  await submit(pair); await showing(w.runAsk(2));
  for (const [call, input] of [["accountStatus"], ["accountDisconnect", { removeCopies: false, signOut: true }],
    ["localStatus"], ["localChange"], ["localRetry"], ["localDefault"], ["localChooseJoin"], ["localCancelJoin"],
    ["localJoin", { password: "Synthetic fixture" }], ["syncSignIn"], ["syncSignInOpen"], ["syncWait"], ["syncCancel"],
    ["syncEnable"], ["syncJoin", { password: "Synthetic fixture" }], ["syncNow"], ["syncAcceptance"], ["syncAcceptanceOpen"], ["syncAcceptanceWait"]]) {
    plain(`request window refuses ${call}`, await evaluate(`window.vault.${call}(${input ? JSON.stringify(input) : ""})`), { ok: false, code: "not_found" });
  }
  check.equal(win.isAlwaysOnTop(), true); front.length = 0; app.emit("second-instance", {}, [], "");
  plain("the full window comes above the others once and does not stay there", [front.join(), win.isAlwaysOnTop()], ["not above,above,show,focus,not above", false]);
  // From minimized and from hidden it comes back the same way.
  minimized.add(win); front.length = 0; app.emit("second-instance", {}, [], ""); plain("from minimized", [front.join(), win.isMinimized(), win.isAlwaysOnTop()], ["restore,above,show,focus,not above", false, false]);
  win.hide(); front.length = 0; app.emit("second-instance", {}, [], ""); plain("from hidden", [front.join(), win.isVisible(), win.isAlwaysOnTop()], ["above,show,focus,not above", true, false]);
  await poll("the full window", async () => { const [width, height] = win.getContentSize(); return scaled ? Math.abs(width - 920) <= 4 && Math.abs(height - 640) <= 4 : width === 920 && height === 640; });
  plain("resizable again", [win.isResizable(), win.isMaximizable(), win.getMinimumSize()], [true, true, [360, 336]]);
  await showing(w.runAsk(2)); check.equal((await running.compose()).requestWindow, false); await poll("the list behind the card", () => exists(".main .search input"));
  check.equal(await evaluate("document.querySelector('#screen').hasAttribute('inert')"), true);
  // The pick card over the full window, at 1920 by 1080 and at the smallest size: the card is as tall as its content and nothing scrolls but the list; at 360 by 336 the card is taller than the window, so the card itself scrolls and is reached by it.
  await click(w.reject, "document.querySelector('.dialog.request')");
  // The hundred keys of the pick cards may have used up the calls the service lets the console make in a minute.
  const paced = async call => { for (let tries = 0; ; tries++) { try { return await call(); } catch (error) { if (tries > 30 || !/rate_limited/.test(String(error && error.message || error))) throw error; await wait(3000); } } };
  {
    // A file on an environment by hand: added in the form and saved, downloaded, and removed.
    const made = core.newEntry("env"), variables = ["API_KEY", "API_SECRET", "WEBHOOK_SECRET"]; made.title = "Nebula entorno";
    made.fields = variables.map(name => ({ id: name, name, secret: true, value: `synthetic-${name}` }));
    await paced(() => manager.entries.save(made, 0, { masterPassword: password })); await running.link.refresh(true);
    const source = path.join(scratch, "cuenta-de-servicio.json"), bytes = randomBytes(2380); fs.writeFileSync(source, bytes);
    const stored = async () => (await paced(() => manager.entries.get(made.id))).entry, form = () => exists("form.formpane");
    await choose("Nebula entorno"); await click(w.edit); await poll("the form", form); saved.attachment = source; await click(w.addRow(w.fieldLabel("file"))); await showing("cuenta-de-servicio.json"); await click(w.save);
    await settle("the file saved by hand", async () => !(await form()) && (await stored()).files.length === 1);
    plain("an environment with a file by hand", [(await stored()).files.map(file => [file.name, file.size]), (await stored()).fields.map(field => field.value)], [[["cuenta-de-servicio.json", 2380]], variables.map(name => `synthetic-${name}`)]);
    fs.rmSync(saved.download, { force: true }); await click(w.downloadFile("cuenta-de-servicio.json")); await poll("the file downloaded", () => fs.existsSync(saved.download)); check.ok(fs.readFileSync(saved.download).equals(bytes));
    await click(w.edit); await poll("the form", form); await click(w.removeFile("cuenta-de-servicio.json")); await click(w.save);
    await settle("the file removed by hand", async () => !(await form()) && (await stored()).files.length === 0);
    plain("the variables stay", (await stored()).fields.map(field => field.name), variables);
    await paced(async () => manager.entries.remove(made.id, (await manager.entries.get(made.id)).version, { masterPassword: password })); await running.link.refresh(true);
  }
  {
    for (const row of (await paced(() => manager.entries.list())).filter(item => item.entry.kind === "apikey")) await paced(() => manager.entries.remove(row.entry.id, row.version, { masterPassword: password }));
    for (let index = 0; index < 15; index++) { const entry = core.newEntry("apikey"); entry.title = `Pick key ${index}`; entry.fields = [{ id: "key", name: "Key", secret: true, value: `synthetic-${randomBytes(12).toString("hex")}` }, { id: "apps", name: "", secret: false, value: index % 3 === 0 ? "lyra" : "northwind-sync" }]; await paced(() => manager.entries.save(entry, 0, { masterPassword: password })); }
    const ticket = await lyra.keys.pick(); await showing(w.pickAsk); await poll("fifteen keys listed", async () => (await count(".pickrows .choice")) === 15);
    for (const [width, height] of [[1920, 1080], [920, 640], [360, 336]]) {
      await sizeWindow(width, height); await frame();
      const measured = await evaluate("(() => { const card = document.querySelector('.dialog.request'); return [card.scrollHeight > card.clientHeight + 1, Math.round(card.getBoundingClientRect().height), document.scrollingElement.scrollHeight > innerHeight + 1, !!document.querySelector('input[name=search]')]; })()");
      plain(`full window ${width}x${height}: the card scrolls only when the window is smaller than it, the page never, the search shown`, [measured[0], measured[2], measured[3]], [width === 360 ? true : false, false, true]);
      await capture(`reqwin-${polishLang}-pick-full-${width}x${height}-dark`);
    }
    await sizeWindow(920, 640); await lyra.keys.pickCancel(ticket.id); await gone(w.pickAsk);
    for (const row of (await paced(() => manager.entries.list())).filter(item => item.entry.kind === "apikey")) await paced(() => manager.entries.remove(row.entry.id, row.version, { masterPassword: password }));
  }
  // Three runs over the full window at 480 by 640: the buttons stay inside the card, the subtitle on one line.
  {
    await sizeWindow(480, 640); for (let n = 0; n < 3; n++) await quick(); await showing(w.queueOf(1, 3)); await frame();
    plain("full 480x640: Approve all and Reject all in the card", await evaluate(`[...document.querySelectorAll(".dialog.request .rall .link")].map(node => node.textContent.trim())`), [w.approveAll(3), w.rejectAll(3)]);
    plain("full 480x640: the card is not cut and nothing but the card scrolls", await evaluate(`(() => { const card = document.querySelector(".dialog.request").getBoundingClientRect(); return [card.right <= innerWidth + 1, document.scrollingElement.scrollHeight <= innerHeight + 1]; })()`), [true, true]);
    await capture(`reqwin-${polishLang}-batch-full-480x640-dark`);
    const cardHeight = await evaluate(`Math.round(document.querySelector(".dialog.request").getBoundingClientRect().height)`);
    await click(w.approveAll(3)); await showing(w.reviewAsk(3)); await frame(); await settleMotion();
    plain("full 480x640: the review lists the three and keeps the card's height", [await count(".dialog.request .ritem"), await evaluate(`Math.round(document.querySelector(".dialog.request").getBoundingClientRect().height)`)], [3, cardHeight]);
    plain("full 480x640: the review is inside the card and the buttons are both shown", await evaluate(`(() => { const card = document.querySelector(".dialog.request").getBoundingClientRect(), list = document.querySelector(".rreview").getBoundingClientRect(), buttons = [...document.querySelectorAll(".dialog.request .answers .btn")].map(item => item.getBoundingClientRect()); return [list.right <= card.right + 1, list.bottom <= card.bottom, buttons.length, buttons.every(item => item.bottom <= card.bottom + 1 && item.right <= card.right + 1)]; })()`), [true, true, 2, true]);
    await capture(`reqwin-${polishLang}-batch-review-full-480x640-dark`);
    await click(w.cancel); await showing(w.queueOf(1, 3));
    await click(w.rejectAll(3)); await poll("no request waits", async () => running.link.snapshot().pending === 0);
    await sizeWindow(920, 640);
  }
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

/** Where a row of the list is, at its middle or at a point given as code over `box` (the row's rectangle), in the window's own pixels; the row is scrolled into view first. */
const rowPoint = (title, at = {}) => evaluate(`(() => {
  const row = [...document.querySelectorAll(".erow")].find(item => item.querySelector(".rname").textContent === ${JSON.stringify(title)}); if (!row) return null;
  row.scrollIntoView({ block: "nearest" }); const box = row.getBoundingClientRect();
  return [Math.round(${at.x ?? "box.left + box.width / 2"}), Math.round(${at.y ?? "box.top + box.height / 2"})]; })()`);
/** The input a person makes, sent the way the window receives it from the system: a right click, and a key with the modifiers held. */
const rightClick = ([x, y]) => { for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x, y, button: "right", clickCount: 1 }); };
const leftClick = ([x, y]) => { for (const type of ["mouseDown", "mouseUp"]) page().sendInputEvent({ type, x, y, button: "left", clickCount: 1 }); };
const pressKey = (keyCode, modifiers = []) => { for (const type of ["keyDown", "keyUp"]) page().sendInputEvent({ type, keyCode, modifiers }); };
// The only synthetic key of these steps: sendInputEvent takes "valid Accelerator key codes" only (electron.d.ts, KeyboardInputEvent.keyCode), none of which is the context-menu key, so "Apps" never reaches the page as key "ContextMenu"; this sends that one keydown to the focused row, and Shift+F10 stays on real input.
const pressMenuKey = () => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }))`);
/** A real right click on the row of an entry, at its middle or at a point of the row, and the wait for its menu on that row. It answers the point that was clicked. */
const rowMenu = async (title, at = {}) => {
  await poll(`the row ${title}`, async () => (await rowPoint(title, at)) !== null); await frame();
  const point = await rowPoint(title, at); rightClick(point);
  await poll("the row menu", () => evaluate(`document.querySelector(".erow.ctx .rname")?.textContent === ${JSON.stringify(title)} && !!document.querySelector(".popover .menu-item")`));
  return point;
};
const menuNames = () => evaluate(`[...document.querySelectorAll(".popover .menu > *")].map(node => node.classList.contains("rule") ? "rule" : node.querySelector(".name").textContent)`);
const menuFocus = () => evaluate(`document.activeElement.querySelector?.(".name")?.textContent ?? document.activeElement.className`);
const rowFocus = () => evaluate(`document.activeElement.classList.contains("erow") ? document.activeElement.querySelector(".rname").textContent : document.activeElement.className || document.activeElement.tagName`);
const menuKey = key => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);
const menuClosed = () => poll("the row menu to close", async () => !(await exists(".popover")));
const escapeKey = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))";
/**
 * The menu of a row, opened with a right click or the keyboard: Open (only with a website), Edit, Pin as a checkbox, a rule and Delete in the error colour, each one
 * word; it leaves the open entry alone, gives its row the hover look while it is open and the focus back when it closes. `w` is the window's words in English.
 */
async function rowMenuScenario(w, core) {
  const open = await entryNow(), oneWord = names => names.filter(name => name !== "rule").every(name => !/\s/.test(name));
  // An entry without a website: no Open.
  await rowMenu("Atlas Card");
  plain("a card's menu: no Open", await menuNames(), [w.edit, w.pin, "rule", w.deleteButton]); await capture("context-menu-card-en");
  plain("a card's menu: roles and checks", await evaluate(`[...document.querySelectorAll(".popover .menu-item")].map(node => [node.getAttribute("role"), node.getAttribute("aria-checked")])`), [["menuitem", null], ["menuitemcheckbox", "false"], ["menuitem", null]]);
  plain("the menu's shape, its row and the open entry", await evaluate(`[Math.round(document.querySelector(".popover").getBoundingClientRect().width), document.querySelector(".popover .menu").classList.contains("flush"), [...document.querySelectorAll(".erow.ctx .rname")].map(node => node.textContent), document.querySelectorAll(".erow.on").length]`), [220, true, ["Atlas Card"], 1]);
  plain("the open entry stays", await entryNow(), open);
  plain("the row has the hover look and Delete the error colour", await evaluate(`(() => {
    const colour = (property, value) => { const probe = document.createElement("i"); probe.style[property] = value; document.body.append(probe); const read = getComputedStyle(probe)[property]; probe.remove(); return read; };
    const error = colour("color", "var(--error)"), items = [...document.querySelectorAll(".popover .menu-item")], last = items.at(-1);
    return [getComputedStyle(document.querySelector(".erow.ctx")).backgroundColor === colour("backgroundColor", "var(--hover)"), getComputedStyle(last.querySelector(".name")).color === error, getComputedStyle(last.querySelector(".icon")).color === error, getComputedStyle(items[0].querySelector(".name")).color !== error]; })()`), [true, true, true, true]);
  plain("the first item has the focus", await menuFocus(), w.edit);
  await evaluate(escapeKey); await menuClosed();
  plain("Escape gives the focus back to the row and takes the hover look away", [await rowFocus(), await count(".erow.ctx")], ["Atlas Card", 0]);
  // A login with an empty website has no Open either: the kind has a website field, the entry has no address in it.
  const bare = core.newEntry("login"); bare.title = "Bare Login"; bare.fields.find(item => item.id === "username").value = "bare.user"; bare.fields.find(item => item.id === "password").value = "bare-synthetic-password-1";
  check.equal(bare.fields.find(item => item.id === "website").value, "", "the new login has an empty website");
  await manager.entries.save(bare, 0); await evaluate("window.dispatchEvent(new Event('focus'))");
  await rowMenu("Bare Login");
  plain("a login without a website: no Open", await menuNames(), [w.edit, w.pin, "rule", w.deleteButton]);
  await evaluate(escapeKey); await menuClosed();
  { const row = await rowOf("Bare Login"); await manager.entries.remove(row.entry.id, row.version); } await evaluate("window.dispatchEvent(new Event('focus'))");
  await poll("the bare login gone", async () => (await count(".erow")) === 8 && !(await rowPoint("Bare Login")));
  // A login with a website: Open, Edit, Pin (checked while the entry is pinned), a rule and Delete.
  await rowMenu("Northwind Mail");
  const login = [w.open, w.edit, w.pin, "rule", w.deleteButton];
  plain("a login's menu", await menuNames(), login); check.equal(oneWord(login), true, "one word each");
  plain("a login's menu: roles and checks", await evaluate(`[...document.querySelectorAll(".popover .menu-item")].map(node => [node.getAttribute("role"), node.getAttribute("aria-checked"), node.querySelectorAll(".icon").length])`), [["menuitem", null, 1], ["menuitem", null, 1], ["menuitemcheckbox", "true", 2], ["menuitem", null, 1]]);
  plain("the check is the brass one", await evaluate(`(() => { const probe = document.createElement("i"); probe.style.color = "var(--primary)"; document.body.append(probe); const brass = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(document.querySelector('.popover .menu-item[aria-checked="true"]').lastElementChild).color === brass; })()`), true);
  plain("the open row keeps its open look", await evaluate(`[...document.querySelectorAll(".erow.on.ctx .rname")].map(node => node.textContent)`), [open]);
  await capture("context-menu-en-dark");
  // Arrows, Home and End move through the items and wrap round.
  plain("Open has the focus", await menuFocus(), w.open);
  const moved = []; for (const key of ["ArrowDown", "End", "ArrowDown", "ArrowUp", "Home"]) { await menuKey(key); moved.push(await menuFocus()); }
  plain("the arrows move through the items", moved, [w.edit, w.deleteButton, w.open, w.deleteButton, w.open]);
  // Open opens the website, closes the menu and gives the focus back to the row.
  const before = opened.length; await evaluate(`document.activeElement.click()`); await menuClosed();
  await poll("the website opened", async () => opened.length === before + 1); plain("the website", opened.at(-1), "https://northwind.example/");
  plain("the focus is back on the row", await rowFocus(), "Northwind Mail");
  // Pin takes the pin away and puts it back.
  await rowMenu("Northwind Mail"); check.equal(await pickNow(w.pin), true); await menuClosed();
  await settle("the entry unpinned", async () => (await rowOf("Northwind Mail")).entry.favorite === false); await poll("the pin gone", async () => (await count(".erow .pin")) === 0);
  plain("unpinned: no line, the head button is the star alone", [await count(".pinline"), await evaluate(`(() => { const button = document.querySelector(".entry .head button[aria-pressed]"); return [button.getAttribute("aria-pressed"), button.getAttribute("aria-label"), button.textContent.trim()]; })()`)], [0, ["false", w.pin, ""]]);
  await rowMenu("Northwind Mail");
  plain("unpinned: the checkbox is clear", await evaluate(`[...document.querySelectorAll(".popover .menu-item")].map(node => [node.getAttribute("aria-checked"), node.querySelectorAll(".icon").length])`), [[null, 1], [null, 1], ["false", 1], [null, 1]]);
  check.equal(await pickNow(w.pin), true); await menuClosed();
  await settle("the entry pinned", async () => (await rowOf("Northwind Mail")).entry.favorite === true); await poll("the pin back", async () => (await count(".erow .pin")) === 1);
  plain("pinned again: the marker, the line and the head button", [await count(".pinline"), await evaluate(`document.querySelector(".erow .pin").getAttribute("aria-label")`), await evaluate(`document.querySelector(".entry .head button[aria-pressed]").getAttribute("aria-pressed")`)], [1, w.pinned, "true"]);
  // The menu follows the pointer: its corner is the click, and it opens downward where there is room below.
  for (const at of [{ x: "box.left + 40", y: "box.top + 14" }, { x: "box.left + 150", y: "box.top + 42" }]) {
    const [x, y] = await rowMenu("Northwind Mail", at);
    plain(`the menu opens at the click (${x}, ${y}), downward`, await evaluate(`(() => { const box = document.querySelector(".popover").getBoundingClientRect(); return [Math.abs(box.left - ${x}) <= 1, Math.abs(box.top - ${y}) <= 1, box.bottom <= innerHeight - 8]; })()`), [true, true, true]);
    await evaluate(escapeKey); await menuClosed();
  }
  // The window's entryOpen is answered through a gate: it counts the requests and can hold an answer back, so that a request is known to be pending when the test acts. It is put back after the pin checks below.
  const { ipcMain } = require("electron"), gateChannel = "vault:entryOpen", gateOriginal = ipcMain._invokeHandlers.get(gateChannel), gate = { calls: 0, hold: 0 };
  check.equal(typeof gateOriginal, "function", "the entryOpen handler is registered");
  ipcMain.removeHandler(gateChannel);
  ipcMain.handle(gateChannel, async (event, payload) => { gate.calls++; if (gate.hold) await wait(gate.hold); return gateOriginal(event, payload); });
  // The keyboard, with real keys: the context-menu key and Shift+F10 on a focused row open the menu at the row, once.
  const focusRow = title => evaluate(`[...document.querySelectorAll(".erow")].find(item => item.querySelector(".rname").textContent === ${JSON.stringify(title)}).focus()`);
  for (const [what, press] of [["the menu key", pressMenuKey], ["Shift+F10", () => pressKey("F10", ["shift"])]]) {
    await focusRow("Northwind Mail"); const asked = gate.calls; await press();
    await poll(`the menu from ${what}`, () => exists(".popover .menu-item")); await wait(700);
    plain(`${what}: the menu opens at the row`, await evaluate(`(() => { const row = document.querySelector(".erow.ctx").getBoundingClientRect(), box = document.querySelector(".popover").getBoundingClientRect(); return [document.querySelector(".erow.ctx .rname").textContent, Math.abs(box.left - (row.left + 24)) <= 1]; })()`), ["Northwind Mail", true]);
    plain(`${what}: the menu was asked for once and opened once`, [gate.calls - asked, await count(".popover")], [1, 1]);
    await evaluate(escapeKey); await menuClosed(); plain(`${what}: the focus is back on the row`, await rowFocus(), "Northwind Mail");
  }
  // A right click just after the key opened a menu, inside the 500 ms the key's own events are dropped for, still ends with the menu of the row under the pointer, and the key's menu is gone.
  const target = await rowPoint("Atlas Card", { x: "box.left + 60" }); gate.hold = 300;
  await focusRow("Northwind Mail"); const keyed = gate.calls; await pressMenuKey(); rightClick(target);
  await poll("the menu of the row under the pointer", () => evaluate(`document.querySelector(".erow.ctx .rname")?.textContent === "Atlas Card" && !!document.querySelector(".popover .menu-item")`)); await wait(700); gate.hold = 0;
  plain("a right click just after the key: both were asked for, the menu of the row under the pointer, alone", await evaluate(`(() => { const box = document.querySelector(".popover").getBoundingClientRect(); return [[...document.querySelectorAll(".erow.ctx .rname")].map(node => node.textContent), document.querySelectorAll(".popover").length, Math.abs(box.left - ${target[0]}) <= 1]; })()`), [["Atlas Card"], 1, true]);
  plain("the key's request and the click's request both went out", gate.calls - keyed, 2);
  await evaluate(escapeKey); await menuClosed();
  // A menu that was cancelled while its entry was still being fetched never opens: Escape, a press elsewhere, or the list drawn again, each sent once the request is out and held back.
  const aside = await evaluate(`(() => { const box = document.querySelector(".filterrow .fill").getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`);
  const redraw = () => evaluate(`document.querySelector('input[name="search"]').dispatchEvent(new Event("input", { bubbles: true }))`);
  for (const [what, cancel] of [["Escape", () => pressKey("Escape")], ["a press elsewhere", () => leftClick(aside)], ["the list drawn again", redraw]]) {
    gate.hold = 1500; const point = await rowPoint("Atlas Card"), asked = gate.calls; rightClick(point);
    await poll("the request is out", async () => gate.calls > asked, 5000, 10); cancel(); await wait(2300); gate.hold = 0;
    plain(`${what} while the request is pending: no menu and no hover look`, [gate.calls - asked, await count(".popover"), await count(".erow.ctx")], [1, 0, 0]);
  }
  // Edit opens the entry of the row in its form, whichever entry was open.
  await rowMenu("Atlas Card"); check.equal(await pickNow(w.edit), true); await menuClosed();
  const formOf = title => poll(`the form of ${title}`, async () => (await evaluate(`document.querySelector('input[name="title"]')?.value ?? null`)) === title);
  await formOf("Atlas Card"); await click(w.cancel);
  // Pinning from the menu the entry whose form is open does not break the save of that form: the field edited before the pin and the pin are both saved; a Cancel after the pin leaves the entry pinned with its old fields.
  const holder = async () => (await rowOf("Atlas Card")).entry.fields.find(item => item.id === "holder")?.value;
  const typeHolder = text => evaluate(`(() => { const input = document.querySelector('input[name="holder"]'); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const pinFromMenu = async on => { await rowMenu("Atlas Card"); check.equal(await pickNow(w.pin), true); await menuClosed(); await settle(`the card ${on ? "pinned" : "unpinned"}`, async () => (await rowOf("Atlas Card")).entry.favorite === on); };
  const oldHolder = await holder();
  await rowMenu("Atlas Card"); check.equal(await pickNow(w.edit), true); await menuClosed(); await formOf("Atlas Card");
  await typeHolder("Edited Holder"); await pinFromMenu(true);
  await click(w.save); await poll("the form saved without a conflict", async () => !(await exists("form.formpane")));
  plain("saved after the pin: the card is open, pinned, with the edited field", [await entryNow(), (await rowOf("Atlas Card")).entry.favorite, await holder()], ["Atlas Card", true, "EDITED HOLDER"]);
  await pinFromMenu(false);
  await rowMenu("Atlas Card"); check.equal(await pickNow(w.edit), true); await menuClosed(); await formOf("Atlas Card");
  await typeHolder("Abandoned Holder"); await pinFromMenu(true); await click(w.cancel); await poll("the form closed", async () => !(await exists("form.formpane")));
  plain("cancelled after the pin: pinned, with the fields it had", [(await rowOf("Atlas Card")).entry.favorite, await holder()], [true, "EDITED HOLDER"]);
  check.notEqual(oldHolder, "EDITED HOLDER");
  await pinFromMenu(false); await poll("the card's pin gone", async () => (await count(".erow .pin")) === 1);
  ipcMain.removeHandler(gateChannel); ipcMain.handle(gateChannel, gateOriginal);
  // Delete runs the app's own flow: an entry without files goes at once with Undo (one with files asks first, see the document below).
  await rowMenu("Atlas Card"); check.equal(await pickNow(w.deleteButton), true); await menuClosed();
  await showing(w.deleted("Atlas Card"), w.undo); await settle("the card gone", async () => !(await rowOf("Atlas Card")));
  await click(w.undo); await settle("the card back", async () => !!(await rowOf("Atlas Card")));
  await choose("Northwind Mail");
  // The smallest window: the menu of the bottom row opens upward and stays inside with its 8 px margin.
  const [width, height] = running.window.getContentSize();
  await sizeWindow(360, 336);
  try {
    await click(w.back); await poll("the list alone", () => exists(".erow"));
    // The list is taller than the window here: its bottom edge fades while rows follow and not at the end.
    const fades = () => evaluate(`(() => { const list = document.querySelector(".rows"); return [list.scrollHeight > list.clientHeight, list.classList.contains("fade-top"), list.classList.contains("fade-bottom")]; })()`);
    await evaluate(`document.querySelector(".rows").scrollTop = 0`); await frame();
    plain("the list at the top fades at the bottom only", await fades(), [true, false, true]);
    const last = (await rowsText()).at(-1)[0]; await evaluate(`document.querySelector(".rows").scrollTop = document.querySelector(".rows").scrollHeight`); await frame();
    plain("the list at its end does not fade at the bottom and fades at the top", await fades(), [true, true, false]);
    const [x, y] = await rowMenu(last); await capture("context-menu-360-en");
    // Where the click leaves no room below, the menu ends at the click (its bottom edge is the pointer); where the window is narrower than the click plus the menu, it stops at the margin.
    plain("at 360 by 336 the menu is whole, inside its margin, opens upward from the click and follows it", await evaluate(`(() => { const box = document.querySelector(".popover").getBoundingClientRect(), row = document.querySelector(".erow.ctx").getBoundingClientRect(), items = [...document.querySelectorAll(".popover .menu-item")].map(node => node.getBoundingClientRect());
      return [box.left >= 8, box.top >= 8, box.right <= innerWidth - 8, box.bottom <= innerHeight - 8, box.bottom <= row.top + row.height / 2 + 1, Math.round(box.width), document.querySelector(".popover").scrollHeight <= document.querySelector(".popover").clientHeight, items.every(item => item.top >= box.top && item.bottom <= box.bottom),
        Math.abs(box.bottom - ${y}) <= 1, Math.abs(box.left - Math.min(${x}, innerWidth - 220 - 8)) <= 1]; })()`), [true, true, true, true, true, 220, true, true, true, true]);
    await evaluate(escapeKey); await menuClosed();
  } finally { await sizeWindow(width, height); }
  await choose("Northwind Mail");
}
/** The same menu in Spanish, with its picture; the window goes back to English. */
async function rowMenuSpanish(w) {
  await setting({ language: "es" }); await showing(w.filterName("all"));
  await rowMenu("Northwind Mail");
  plain("es: a login's menu", await menuNames(), [w.open, w.edit, w.pin, "rule", w.deleteButton]); plain("es: the words", [w.open, w.edit, w.pin, w.pinned, w.deleteButton, w.filterName("pinned")], ["Abrir", "Editar", "Destacar", "Destacada", "Eliminar", "Destacadas"]);
  plain("es: Pin is checked", await evaluate(`document.querySelector(".popover .menu-item:nth-child(3)").getAttribute("aria-checked")`), "true");
  await shoot("context-menu-es", true);
  await evaluate(escapeKey); await menuClosed();
  plain("es: the marker and the head button", await evaluate(`[document.querySelector(".erow .pin").getAttribute("aria-label"), ...[...document.querySelectorAll(".entry .head button[aria-pressed]")].map(button => [button.getAttribute("aria-pressed"), button.getAttribute("aria-label"), button.textContent.trim()]).flat()]`), [w.pinned, "true", w.pin, ""]);
  await setting({ language: "en" }); await showing("All entries");
}
/** The rows of the open menu: each one's name and its hint. */
const menuRows = () => evaluate("[...document.querySelectorAll('.popover .menu-item')].map(node => [node.classList.contains('account-menu-item') ? node.getAttribute('aria-label') : node.querySelector('.name').textContent, node.querySelector('.hint')?.textContent ?? ''])");
/**
 * The three dots menu in one language: its rows in order, their shape, and the Updates row answering in place with the menu still open, a press while it checks doing
 * nothing, and an answer that comes after the menu closed being ignored. The hint and the name never wrap or touch.
 */
async function menuScenario(w, language) {
  const version = (await running.compose()).version.replace(/ \(build \d+\)$/, ""), escape = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))";
  check.match(version, /^\d+\.\d+\.\d+/);
  const open = async () => { await click(w.menu); await poll("the menu", () => exists(".popover .menu-item")); };
  const row = `[...document.querySelectorAll('.popover .menu-item')].find(node => node.querySelector('.name')?.textContent === ${JSON.stringify(w.menuUpdates)})`;
  const hint = () => evaluate(`${row}.querySelector('.hint').textContent`);
  const fits = async what => plain(`${language}: ${what} fits its row`, await evaluate(`(() => { const item = ${row}, name = item.querySelector('.name'), note = item.querySelector('.hint'), range = document.createRange(); range.selectNodeContents(name); const text = range.getBoundingClientRect(), place = note.getBoundingClientRect(), box = item.getBoundingClientRect(); return [text.right <= place.left, place.right <= box.right - 12 + 0.5, place.height < 20, name.getBoundingClientRect().height < 24, Math.round(box.height)]; })()`), [true, true, true, true, 36]);
  await open();
  plain(`${language}: the menu rows`, await menuRows(), [[w.accountTitle, ""], [w.menuGenerator, ""], [w.menuImport, ""], [w.menuSettings, ""], [w.menuUpdates, version], [w.lock, ""]]);
  plain(`${language}: the menu's shape`, await evaluate(`(() => { const items = [...document.querySelectorAll(".popover .menu-item")].map(node => node.getBoundingClientRect()); return [Math.round(document.querySelector(".popover").getBoundingClientRect().width), items[0].height > 36, items.slice(1).map(item => Math.round(item.height)), items.slice(1).map((item, at) => Math.round(item.top - items[at].bottom)), document.querySelectorAll(".popover .rule").length, document.querySelector(".popover .menu").classList.contains("flush")]; })()`),
    [264, true, [36, 36, 36, 36, 36], [17, 0, 0, 17, 0], 2, true]);
  await focused(async () => {
    const key = value => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(value)}, bubbles: true }))`);
    const active = () => evaluate("document.activeElement.getAttribute('aria-label') || document.activeElement.querySelector('.name')?.textContent");
    check.equal(await active(), w.accountTitle);
    await key("ArrowDown"); check.equal(await active(), w.menuGenerator);
    await key("ArrowUp"); check.equal(await active(), w.accountTitle);
    await key("End"); check.equal(await active(), w.lock);
    await key("Home"); check.equal(await active(), w.accountTitle);
    await key("Escape"); check.equal(await active(), w.menu);
    await open();
    // The release of the key is waited for: one that arrives late would press the menu opened next.
    await evaluate("window.enterReleased = false; addEventListener('keyup', () => { window.enterReleased = true; }, { once: true, capture: true }); true");
    for (const type of ["keyDown", "char", "keyUp"]) page().sendInputEvent({ type, keyCode: "Enter" });
    await poll("Account opened with Enter", () => activeSettingsAnchor("account")); await poll("the key released", () => evaluate("window.enterReleased"));
    await click(w.backToList); await listShown(); await open();
  });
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
  const { startService: serviceStart } = await import(pathToFileURL(path.join(root, "packages", "service", "dist", "service", "src", "server.js")).href);
  // The smoke checks stored values through the console identity; the console proof itself is covered by the service reveal tests.
  // The console needs the person's proof to lengthen the idle time or to keep the vault open after the last app, and a vault that does not exist yet cannot give it: a scenario that sets its settings before the vault exists passes `seed`, which puts them in the home before the service starts (the set that follows then changes nothing and needs no proof).
  const startService = ({ seed, ...options } = {}) => { if (seed) { fs.mkdirSync(options.home, { recursive: true }); fs.writeFileSync(path.join(options.home, "settings.json"), JSON.stringify(settings)); } return serviceStart({ consoleReadsSecrets: true, ...options }); };
  const core = await import(pathToFileURL(path.join(root, "packages", "core", "dist", "index.js")).href);
  const { recoveryKit } = await import(pathToFileURL(path.join(root, "packages", "client", "dist", "index.js")).href);
  const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
  // The service runs in this process, beside the page being driven, so on a busy machine its health check can miss its second; connecting asks again.
  const as = async (id, name, kind = "app") => {
    for (let attempt = 0; ; attempt++) {
      // The console's client sends the person's proof where the service asks for it, in every scenario.
      try { const api = await connect({ home, app: { id, name, kind }, tokens: tokens(), heartbeatMs: 2000 }); return id === "vault-cli" ? proving(api) : api; }
      catch (error) { if (attempt >= 4) throw error; await wait(750); }
    }
  };
  fs.mkdirSync(scratch, { recursive: true });
  await learn();
  if (responsiveChild) return process.env.VAULT_SMOKE === "polish-run" ? polishScenario({ core, startService, as }) : process.env.VAULT_SMOKE === "reqwin-run" ? reqwinScenario({ core, startService, as }) : responsiveScenario({ core, startService, as });
  if (process.env.VAULT_SMOKE === "heights") return heightsScenario({ core, startService, as });
  if (process.env.VAULT_SMOKE === "unlock") return unlockScenario({ core, startService, as });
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
  if (["join", "join-cloud"].includes(process.env.VAULT_SMOKE)) return joinScenario({ connect, startService, core, tokens, as }, process.env.VAULT_SMOKE === "join-cloud");
  if (["join-cloud-create", "join-cloud-create-failure"].includes(process.env.VAULT_SMOKE)) return cosmicCreateScenario({ startService, as }, process.env.VAULT_SMOKE === "join-cloud-create-failure");
  if (process.env.VAULT_SMOKE === "account") {
    service = await startService({ home }); manager = await as("vault-cli", "Vault CLI", "cosmic");
    await manager.create(password); await manager.settings.set(settings);
    running = await launch(); app.emit("second-instance", {}, [], "");
    await listShown(); await accountScenario();
    console.log(`Vault Account smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
    await running.stop(); await manager.close(); await service.shutdown();
    return;
  }
  // "Close" in the notification area (--quit) is the window's close button: with a recovery key neither saved nor printed it asks and Vault stays, icon
  // included; otherwise the window closes and the icon leaves once it has (VAULT_SMOKE=quit).
  if (process.env.VAULT_SMOKE === "quit") {
    service = await startService({ home, idleMs: 1e12, presenceMs: 1e12 });
    running = await launch(); app.emit("second-instance", {}, [], "");
    await poll("the welcome screen", () => evaluate("!!document.querySelector('#screen .choices')"), 15000);
    const quit = () => app.emit("second-instance", {}, ["vault", "--quit"], "");
    check.equal((await evaluate(`window.vault.create({ password: ${JSON.stringify(password)} })`)).ok, true);
    controls.length = 0; quit();
    check.deepEqual(controls.filter(name => name.startsWith("close")), ["close-asked"]); check.equal((await running.compose()).closing, true); check.equal(agentStops, 0);
    await evaluate("window.vault.cancelClose()"); check.equal((await running.compose()).closing, false);
    await evaluate("window.vault.finishSetup()"); controls.length = 0; quit();
    check.deepEqual(controls.filter(name => name.startsWith("close")), ["close"]); check.equal((await running.compose()).closing, false);
    console.log(`Vault quit smoke: ${checks} checks passed.`);
    // The stand-in close destroys nothing, so the window says it closed here: the icon is told to leave, and the app ends.
    // An icon pressed after it does not bring Vault back.
    let relaunched = 0; app.relaunch = () => { relaunched++; }; process.on("exit", () => { if (relaunched) { console.error("Vault came back after Close."); process.exitCode = 1; } });
    running.window.emit("closed"); app.emit("second-instance", {}, [], "");
    if (agentStops !== 1) { console.error("The icon was not told to leave."); process.exitCode = 1; app.exit(1); }
    return;
  }
  // An icon pressed while Vault leaves is not lost: a fresh Vault starts, once, as this one ends; an update that is installing opens Vault itself (VAULT_SMOKE=reopen).
  if (process.env.VAULT_SMOKE === "reopen") {
    service = await startService({ home, idleMs: 1e12, presenceMs: 1e12 });
    running = await launch(); const relaunches = [], real = app.exit; let ended; app.relaunch = options => { relaunches.push(options); };
    await poll("the page", async () => (await evaluate("document.readyState")) === "complete");
    const leaving = async (...events) => { const end = new Promise(done => { ended = done; }); app.exit = () => ended(); for (const event of events) event(); await end; app.exit = real; };
    const press = argv => () => app.emit("second-instance", {}, argv, ""), closed = () => running.window.emit("closed");
    front.length = 0; await leaving(closed, press(["vault"]), press(["vault"]), press(["vault", "--prompts"]));
    plain("one fresh Vault, started as by hand, and the window that leaves is not brought forward", [relaunches.length, relaunches[0].args.some(arg => arg.startsWith("--")), front.length], [1, false, 0]);
    await leaving(closed, press(["vault", "--prompts"])); plain("a start for requests does not bring it back", relaunches.length, 1);
    await leaving(closed, press(["vault"]), () => require("electron").autoUpdater.emit("before-quit-for-update")); plain("nor one while an update installs", relaunches.length, 1);
    console.log(`Vault reopen smoke: ${checks} checks passed.`); await service.shutdown(); return;
  }
  // A start for requests that cannot reach the service shows the full window after 8 seconds, stays open, and shows the request once the service answers (VAULT_SMOKE=unreached).
  if (process.env.VAULT_SMOKE === "unreached") {
    let quits = 0; app.quit = () => { quits++; };
    const at = Date.now(); running = await launch(); const win = running.window;
    await poll("the service out of reach", async () => running.link.snapshot().phase === "unavailable"); await wait(1000); plain("hidden at first", win.isVisible(), false);
    await poll("the window to say so", async () => win.isVisible(), 15000); check.ok(Date.now() - at >= 8000); const [width] = win.getContentSize(); check.ok(width > 440);
    const state = await running.compose(); plain("the full window", [state.requestWindow, state.phase], [false, "unavailable"]); check.equal(await exists("#screen button"), true); await shoot("unreached", true);
    await wait(Math.max(0, at + 34000 - Date.now())); plain("still open after the idle half minute", [quits, controls.includes("close"), win.isVisible()], [0, false, true]);
    service = await startService({ home, idleMs: 1e12, presenceMs: 1e12 }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.create(password);
    const asker = await as("field-notes", "Field Notes"); await manager.apps.allow("field-notes", { masterPassword: password }); await asker.present(); await manager.lock(); await asker.prompts.unlock("Open the notes"); running.link.retry();
    await poll("the request in the full window", async () => (await text()).includes("Field Notes"), 40000); plain("it is still the full window", [(await running.compose()).requestWindow, running.link.snapshot().phase], [false, "ready"]);
    console.log(`Vault unreached smoke: ${checks} checks passed.`); await asker.close(); await running.stop(); await manager.close(); await service.shutdown(); return;
  }
  // The vault locks itself after the idle time with the window open and untouched: the window shows the locked screen on its own, the list and the
  // values gone, with no click. A one-minute idle time and a clock moved past it stand in for a long wait (VAULT_SMOKE=idle).
  if (process.env.VAULT_SMOKE === "idle") {
    let offset = 0; const clock = () => Date.now() + offset;
    service = await startService({ home, now: clock, idleMs: 60000, presenceMs: 1e12 }); manager = await as("vault-cli", "Vault CLI", "cosmic");
    await manager.create(password); await manager.settings.set({ ...settings, idleMinutes: 1 });
    running = await launch(); app.emit("second-instance", {}, [], "");
    await listShown(); check.equal(running.link.snapshot().unlocked, true);
    offset = 61000;
    await poll("the window locked by the idle time", () => evaluate("!document.querySelector('.main .search input') && !!document.querySelector('input[name=password]')"), 15000);
    check.equal(running.link.snapshot().unlocked, false); await shoot("idle-locked", true);
    // Windows locking, or the computer going to sleep, locks an open vault at once.
    offset = 0; await manager.unlock(password); await running.link.refresh(true); await listShown(); check.equal(running.link.snapshot().unlocked, true);
    check.equal(typeof systemLock.listener, "function"); systemLock.listener();
    await poll("the window locked with Windows", () => evaluate("!document.querySelector('.main .search input') && !!document.querySelector('input[name=password]')"), 15000);
    check.equal(running.link.snapshot().unlocked, false); await shoot("system-locked", true);
    console.log(`Vault idle smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
    await running.stop(); await manager.close(); await service.shutdown(); return;
  }
  if (process.env.VAULT_SMOKE === "export") return exportScenario({ connect, startService, tokens });
  if (process.env.VAULT_SMOKE === "phones") return phonesScenario({ connect, startService, tokens });
  if (process.env.VAULT_SMOKE === "manage") return manageScenario({ core, startService, as });
  if (process.env.VAULT_SMOKE === "erase") return eraseScenario({ connect, startService, core, tokens, as });
  if (process.env.VAULT_SMOKE === "import") {
    service = await startService({ home }); manager = await as("vault-cli", "Vault CLI", "cosmic"); await manager.create(password); await manager.settings.set(settings);
    running = await launch(); app.emit("second-instance", {}, [], "");
    await listShown(); await click("Menu"); await pick("Settings"); await showing(words.en.idleTitle, words.en.connectCosmic); await importSection(core);
    console.log(`Vault app import smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`); await running.stop(); await service.shutdown(); return;
  }

  say("starting the service and the app");
  service = await startService({ home, prompts: { waitMs: 4000 }, seed: true });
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
  await showing("Welcome to Vault", "Create new", "Use existing", "Use Cosmic");
  const asker = await as("field-notes", "Field Notes"); await service.apps.setStatus("field-notes", "granted"); await asker.present();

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
  check.deepEqual(await evaluate("Object.keys(window.vault).sort()"), ["accountDisconnect","accountStatus","allowImport","allowImportWithHello","appAllow","appRevoke","approveAll","approveAllHeld","approveAllWithHello","approveHeld","approveRun","approveRunWithHello","apps","askAnswer","askChoose","askDropped","askRemove","batchPrompts","cancelClose","changePassword","checkUpdate","chooseBackup","close","confirmClose","create","disableHello","dismissPrompt","dismissTour","enableHello","entries","entryAttach","entryAttachDropped","entryCode","entryCopy","entryCopyCode","entryCopySelection","entryDiscard","entryDownload","entryFavorite","entryOpen","entryOpenSite","entryPaste","entryRemove","entryReveal","entrySave","entryUndo","eraseControl","eraseOpen","erasePreview","eraseStart","exportBackup","exportCancel","finishSetup","fitRequest","importCancel","importChoose","importCommit","importDetail","importDropped","importEnv","importPreview","installUpdate","interact","keyApprove","keyApproveWithHello","keyRevoke","keyUsage","localCancelJoin","localChange","localChooseJoin","localDefault","localJoin","localRetry","localStatus","lock","minimize","onState","openVault","passkeyApprove","passkeyApproveWithHello","passkeySettings","pickApprove","pickApproveHeld","pickApproveWithHello","printRecoverySheet","recover","rejectAll","remotePairCancel","remotePairStart","remotePairWait","remotePhoneRemove","remotePhoneUnlock","remotePhones","restoreBackup","restoreInto","retry","saveRecoverySheet","saveSettings","setListWidth","sshHostAdd","sshHostDrop","sshHostUse","sshHosts","state","syncAcceptance","syncAcceptanceOpen","syncAcceptanceWait","syncCancel","syncConflictDismiss","syncConflictRestore","syncConflicts","syncEnable","syncJoin","syncNow","syncSignIn","syncSignInOpen","syncWait","toggleMaximize","unlock","unlockWithHello"]);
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
  plain("the starting choices carry no line", await count("#screen .choices .line"), 0);
  plain("the Welcome buttons", await evaluate(`[...document.querySelectorAll("#screen button")].map(node => node.getAttribute("aria-label") ?? node.textContent.trim())`), ["Create new", "Use existing", "Use Cosmic Cloud"]); await shoot("welcome");
  await setting({ language: "es" }); await showing("Bienvenido a Vault", "Crear nueva", "Usar existente", "Usar Cosmic", "Nube"); await capture("welcome-es-dark"); await setting({ language: "en" }); await showing("Welcome to Vault");

  say("restore a backup: the screen, a wrong password, and back");
  await click("Use existing"); await click("Backup"); await showing("Restore a backup", "Choose a Vault backup and type the password it was made with.");
  await click("Restore"); await showing("Choose a backup file first.");
  await click("Choose"); await poll("the chosen file", async () => (await evaluate("document.querySelector('input[name=file]').value")) === "backup.vault");
  await type("backup-password", backupPassword); await shoot("restore");
  await type("backup-password", wrong); await click("Restore"); await showing("That backup password is not right.");
  check.equal((await manager.status()).created, false);
  await shoot("restore-error");
  await click("Back"); await showing("Vault location"); await click("Back"); await showing("Welcome to Vault");

  say("create a vault: not the same, then the same");
  await click("Create new"); await showing("Choose a master password", "15 to 128 characters.");
  await type("password", password); await type("repeat", `${password}x`); await click("Create vault"); await showing("The two passwords are not the same.");
  check.equal((await manager.status()).created, false);
  await shoot("create-mismatch");
  await click("Back"); await click("Create new"); await type("password", "short"); await type("repeat", "short"); await click("Create vault"); await showing("Use 15 to 128 characters.");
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
  // Open Vault waits for the checkbox, saved and printed or not, and unticking it blocks the button again.
  const openBlocked = () => evaluate("[...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Open Vault').disabled");
  const tickSaved = () => evaluate("document.querySelector('.checkbox input').click()");
  check.equal(await openBlocked(), true);
  check.equal(await evaluate("!!document.querySelector('.keybox')"), true);
  await tickSaved(); check.equal(await openBlocked(), false);
  await tickSaved(); check.equal(await openBlocked(), true);
  await tickSaved(); check.equal(await openBlocked(), false);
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
  await lockVault("Lock"); await showing("Vault is locked");
  check.equal(await unlocked(), false);
  check.equal(await evaluate("document.querySelectorAll('.titlebar .tool').length"), 1);
  await click("Menu"); await showing("Recover", "Erase");
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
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
  check.equal(await exists(".titlebar .tool"), true);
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
  check.equal(await exists(".titlebar .tool"), false);
  await shoot("hello", true);
  await showing("Your vault is empty"); check.equal(hello.verified, verified + 1); check.equal(await unlocked(), true); hello.delay = 0;
  // Cancel stops waiting; the late answer of the helper still opens the vault, and the window follows it.
  await manager.lock(); await running.link.refresh(); await showing("Windows Hello");
  hello.delay = 1500; await click("Windows Hello"); await showing("Waiting for Windows Hello"); await click("Cancel"); await showing("Vault is locked");
  await showing("Your vault is empty"); hello.delay = 0;

  say("an agent asks to run commands: the request, Reject, then Approve with Windows Hello and with the password");
  // The unlock with Windows Hello above holds for the requests that follow; a lock and an unlock by another app end it, so this card asks for its proof.
  await manager.lock(); await manager.unlock(password); await running.link.refresh(true); await showing("Your vault is empty");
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
  // That approval holds: the next request is answered with one click, with no Windows Hello and no password.
  id = await submit(folder, [["cmd.exe", "/c", "echo", "held output"]]);
  await showing("Run 1 command"); check.equal(await exists(".dialog.request input[name=password]"), false); check.equal(await evaluate(`!!${dialog}.querySelector("button .icon")`), false);
  await shoot("run-held"); const verifiedHeld = hello.verified; await click("Approve", dialog);
  progress = await poll("the held run to finish", async () => { const now = await agent.runs.get(id); return ["done", "failed"].includes(now.status) ? now : undefined; });
  check.equal(progress.status, "done"); check.equal(hello.verified, verifiedHeld); await gone("Claude Code ·");
  // A lock and an unlock by another app end it: the proof is asked again.
  await manager.lock(); await manager.unlock(password); await running.link.refresh(true);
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
  await manager.lock(); await manager.unlock(password); await running.link.refresh(true);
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
  await manager.lock(); await manager.unlock(password); await running.link.refresh(true);
  await other.permissions.request(); await showing("Import passwords", "Other App (other-app)");
  await click("Use master password", dialog); await type("password", wrong, dialog); await click("Allow", dialog); await showing("That password is not right.");
  check.deepEqual((await other.apps.self()).permissions, []);
  await wait(1100); await type("password", password, dialog); await click("Allow", dialog); await gone("Other App (other-app)"); check.deepEqual((await other.apps.self()).permissions, ["import"]);

  say("the recovery key replaces the master password, then the new key is shown");
  await manager.lock(); await running.link.refresh(); await showing("Vault is locked");
  await pickFrom("Menu", "Recover"); await showing("Use the recovery key", "New master password", "Windows Hello turns off and a new recovery key replaces this one.");
  await type("recovery", key); await type("new-password", changed); await type("repeat", changed); await shoot("recovery-unlock");
  await type("repeat", `${changed}x`); await click("Unlock"); await showing("The two passwords are not the same.");
  await type("repeat", changed);
  await type("recovery", "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF"); await click("Unlock"); await showing("That recovery key is not right.");
  await wait(1100); await type("recovery", key); await click("Unlock");
  await showing("Your recovery key"); vaultPassword = changed; const renewed = await keyOnScreen(); check.notEqual(renewed, key); check.equal(await unlocked(), true);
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
  const loginName = "alex.rivera", cardNumber = luhnNumber(), cardCode = String(1000 + randomBytes(2).readUInt16BE() % 9000), keyText = `-----BEGIN SYNTHETIC KEY-----\n${randomBytes(24).toString("hex")}\n-----END SYNTHETIC KEY-----`;
  const passphrase = `phrase-${randomBytes(8).toString("hex")}`, envValue = `env-${randomBytes(9).toString("hex")}`, spare = `spare-${randomBytes(6).toString("hex")}`, gate = `gate-${randomBytes(4).toString("hex")}`;
  const leaseNote = `lease-note-${randomBytes(6).toString("hex")}`, wifiText = `wifi-${randomBytes(8).toString("hex")}`, totpKey = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

  say("the kinds menu offers the five kinds, each on a coloured tile");
  await click("Add an entry");
  await showing("Key", "Card", "Note", "Environment", "SSH");
  // An option is its name alone: the Add menu carries no line under any kind.
  check.equal(await count(".popover .menu-item .line"), 0);
  check.equal(await count(".popover .menu-item"), 5); check.equal(await count(".popover .menu-item .mtile"), 5); await shoot("add-open", true);

  say("a key with a username and a site: the generator's length and switches, then Save");
  await pick("Key"); await formNamed("New key"); await showing("Username", "Password or key", "Website");
  plain("the chips of a new Key", await chipsNow(), ["2FA key", "Apps", "File", "Note", "Other"]);
  plain("the rows of a new Key", await labelsNow(), ["Username", "Password or key", "Website"]); plain("the name has no label over it and still says what it is", await evaluate(`document.querySelector('.nrow.title input[name="title"]').getAttribute("aria-label")`), "Name");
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
  check.equal(await evaluate("document.querySelector('input[name=key]').value"), generated); check.equal(await evaluate("document.querySelector('input[name=key]').type"), "text");
  await set('input[name="website"]', "https://northwind.example"); await click("Add 2FA key"); await poll("the code row", () => exists('input[name="totp"]')); await set('input[name="totp"]', totpKey);
  plain("the chip of the code row is gone", await chipsNow(), ["Apps", "File", "Note", "Other"]);
  await click("Save"); await poll("the new login", async () => (await entryNow()) === "Northwind Mail");
  {
    const row = await rowOf("Northwind Mail");
    plain("the login's fields", row.entry.fields.map(field => [field.id, field.secret, field.value]).sort(), [["password", true, generated], ["username", false, loginName], ["website", false, "https://northwind.example"]].sort());
    plain("the login's key", [row.entry.totp, row.entry.kind, row.version, row.entry.favorite], [totpKey, "login", 1, false]);
  }

  say("a card, a note with a file, a note, a key with an own field, an environment and the other fields");
  await addKind("Card"); await formNamed("New card"); await showing("Cardholder", "Number", "Expires", "Security code"); plain("the chips of a new card", await chipsNow(), ["Bank", "PIN", "File", "Note", "Other"]);
  await set('input[name="title"]', "Atlas Card"); await set('input[name="holder"]', "A. Rivera"); await set('input[name="number"]', cardNumber); await set('input[name="expiry"]', "09/29"); await set('input[name="securityCode"]', cardCode);
  await shoot("add-card", true); await click("Save"); await poll("the card", async () => (await entryNow()) === "Atlas Card");
  plain("the card's fields", (await rowOf("Atlas Card")).entry.fields.map(field => [field.id, field.secret, field.value]).sort(), [["holder", false, "A. RIVERA"], ["number", true, cardNumber], ["expiry", false, "09/29"], ["securityCode", true, cardCode]].sort());

  say("an entry's own icon: a glyph, a colour, any colour, a picture and the letter again");
  {
    const stored = async () => (await rowOf("Atlas Card")).entry.icon, look = selector => evaluate(`(() => { const node = document.querySelector('${selector} .tile'); return [getComputedStyle(node).color, !!node.querySelector("svg"), !!node.querySelector("canvas"), node.textContent]; })()`);
    const saveIcon = async () => { await click("Save"); await poll("the form closed", async () => !(await exists("form.formpane"))); }, openIcons = async () => { await click("Edit"); await poll("the form", () => exists("form.formpane")); await click("Icon"); await poll("the icon panel", () => exists(".iconpanel")); };
    plain("the letter at first", [await stored(), (await look(".erow.on")).slice(1)], [undefined, [false, false, "A"]]);
    await openIcons(); plain("the panel", [await count(".glyphs .ib"), await count(".dots .dot"), await evaluate("document.activeElement.getAttribute('aria-label')"), await evaluate("document.querySelector('.dots').lastElementChild.type")], [24, 9, "Globe", "color"]);
    // The star marks a pinned entry and is also one a person can pick; the Lucide pin is no glyph.
    plain("the star is offered, the pin is not", [await count('.glyphs .ib[aria-label="Star"]'), await count('.glyphs .ib[aria-label="Pin"]')], [1, 0]);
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

  await addKind("Note"); await formNamed("New note"); await showing("Text"); plain("the chips of a new note", await chipsNow(), ["File", "Other"]); await set('input[name="title"]', "Lease contract"); await set('textarea[name="note"]', leaseNote);
  plain("the file row", await evaluate("document.querySelectorAll('form.formpane .nfile').length"), 0);
  const attachmentBytes = randomBytes(4097); fs.writeFileSync(saved.attachment, attachmentBytes);
  await click("Add File"); await showing("synthetic.keystore", "4 KB"); plain("the file row", await count("form.formpane .nfile"), 1);
  await shoot("add-document", true); await click("Save"); await poll("the document", async () => (await entryNow()) === "Lease contract");
  check.equal((await rowOf("Lease contract")).entry.files.length, 1); await showing("synthetic.keystore", "4 KB");
  await lockVault("Lock"); await showing("Vault is locked"); await type("password", changed); await click("Unlock"); await listShown(); await choose("Lease contract");
  await click("Save synthetic.keystore"); await poll("the downloaded file", () => fs.existsSync(saved.download)); await showing("File saved");
  const downloadedFile = fs.readFileSync(saved.download); check.equal(createHash("sha256").update(downloadedFile).digest("hex") === createHash("sha256").update(attachmentBytes).digest("hex"), true); attachmentBytes.fill(0); downloadedFile.fill(0);
  await click("Edit"); await click("Remove synthetic.keystore"); check.equal(await count("form.formpane .nfile"), 0); await click("Save"); await poll("the document without files", async () => (await entryNow()) === "Lease contract" && (await rowOf("Lease contract")).entry.files.length === 0);
  plain("the note that had a file is a document", [(await rowOf("Lease contract")).entry.kind, (await rowOf("Lease contract")).entry.note, (await rowOf("Lease contract")).entry.fields, (await rowOf("Lease contract")).entry.files], ["doc", leaseNote, [], []]);

  say("attachments dropped for real: disk-backed files at chunk boundaries and the 20 MB limit, saved back unchanged");
  // A drop carries files from disk; DOM.setFileInputFiles gives the page such files, and the drop goes through the preload's path lookup like a real one.
  const dropFile = async file => {
    await evaluate("(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'smoke-drop'; input.style.display = 'none'; document.body.append(input); return true; })()");
    const inspector = page().debugger; inspector.attach("1.3");
    try { const { root } = await inspector.sendCommand("DOM.getDocument", {}); const { nodeId } = await inspector.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "#smoke-drop" }); await inspector.sendCommand("DOM.setFileInputFiles", { nodeId, files: [file] }); }
    finally { inspector.detach(); }
    await evaluate("(() => { const input = document.getElementById('smoke-drop'), data = new DataTransfer(); data.items.add(input.files[0]); const zone = document.querySelector('form.formpane .ngroup'); zone.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true })); zone.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })); input.remove(); return true; })()");
  };
  const limit = 20 * 1024 * 1024, drops = [[32768, "32 KB"], [32769, "32 KB"], [limit, "20.0 MB"]].map(([size, shown]) => ({ size, shown, name: `drop-${size}.bin`, bytes: randomBytes(size) }));
  await click("Edit");
  for (const drop of drops) { const file = path.join(scratch, drop.name); fs.writeFileSync(file, drop.bytes); await dropFile(file); await showing(drop.name, drop.shown); }
  { const tooLarge = path.join(scratch, "drop-too-large.bin"); fs.writeFileSync(tooLarge, Buffer.alloc(limit + 1)); await dropFile(tooLarge); await showing("The file is larger than 20 MB"); fs.rmSync(tooLarge); }
  check.equal(await count("form.formpane .nfile"), 3); await click("Save");
  await poll("the three dropped files", async () => (await rowOf("Lease contract")).entry.files.length === 3, 90000);
  plain("the stored sizes", (await rowOf("Lease contract")).entry.files.map(file => [file.name, file.size, file.chunks.length]), drops.map(drop => [drop.name, drop.size, Math.ceil(drop.size / 32768)]));
  await choose("Lease contract");
  for (const drop of drops) {
    fs.rmSync(saved.download, { force: true }); await click(`Save ${drop.name}`); await poll(`${drop.name} saved`, () => fs.existsSync(saved.download));
    const back = fs.readFileSync(saved.download); check.equal(createHash("sha256").update(back).digest("hex") === createHash("sha256").update(drop.bytes).digest("hex"), true); back.fill(0); drop.bytes.fill(0);
  }
  await click("Edit"); for (const drop of drops) await click(`Remove ${drop.name}`); await click("Save");
  await poll("the document emptied again", async () => (await rowOf("Lease contract")).entry.files.length === 0); check.equal(await count(".nfile"), 0); await poll("the form closed", async () => !(await exists("form.formpane")));

  await addKind("Note"); await formNamed("New note"); await showing("Text"); await set('input[name="title"]', "Home Wi-Fi"); await set('textarea[name="note"]', wifiText);
  await shoot("add-note", true); await click("Save"); await poll("the note", async () => (await entryNow()) === "Home Wi-Fi");
  plain("the note", [(await rowOf("Home Wi-Fi")).entry.kind, (await rowOf("Home Wi-Fi")).entry.note], ["note", wifiText]);

  // A key with several lines grows into a text area; a field of its own is added with Other.
  await addKind("Key"); await formNamed("New key"); await showing("Password or key"); await set('input[name="title"]', "Build server"); await pasteInto('input[name="key"]', keyText); await poll("the key as a text area", () => exists('textarea[name="key"]'));
  await click("Add Other"); await poll("the own row", () => exists('input[name="field-name"]')); await set('input[name="field-name"]', "Passphrase"); await set('input[name="field-value"]', passphrase);
  await shoot("add-key", true); await click("Save"); await poll("the key", async () => (await entryNow()) === "Build server");
  plain("the key's fields (an own field has an id of its own and its name)", (await rowOf("Build server")).entry.fields.map(field => [field.name || field.id, field.secret, field.value]), [["key", true, keyText], ["Passphrase", true, passphrase]]);
  plain("the key's kind", (await rowOf("Build server")).entry.kind, "key");

  // A site makes a Key a login; with the site taken away and the key given to Lyra it is an API key with the same value.
  {
    const siteKey = `synthetic-${randomBytes(8).toString("hex")}`;
    await addKind("Key"); await set('input[name="title"]', "Site key"); await set('input[name="key"]', siteKey); await set('input[name="website"]', "https://site.example"); await click("Save"); await poll("the site key", async () => (await entryNow()) === "Site key");
    plain("a Key with a site is a login", [(await rowOf("Site key")).entry.kind, (await rowOf("Site key")).entry.fields.find(field => field.id === "password")?.value], ["login", siteKey]);
    await click("Edit"); await poll("the form", () => exists("form.formpane")); await click("Remove Website"); await poll("the chip is back", async () => (await chipsNow()).includes("Website"));
    await click("Add Apps"); await poll("the apps row", () => exists(".napps")); await press(".napp", "Lyra"); plain("Lyra is on", await evaluate("[...document.querySelectorAll('.napp')].map(node => node.getAttribute('aria-pressed')).join()"), "true,false");
    await click("Save"); await poll("the site key saved", async () => (await rowOf("Site key")).entry.kind === "apikey");
    plain("the API key", [(await rowOf("Site key")).entry.fields.map(field => [field.id, field.value]), (await rowOf("Site key")).entry.fields.some(field => field.id === "website")], [[["key", siteKey], ["apps", "lyra"]], false]);
    { const row = await rowOf("Site key"); await manager.entries.remove(row.entry.id, row.version); await poll("the site key is gone", async () => !(await rowsText()).some(item => item[0] === "Site key")); }
  }

  // A project name that is taken is said under its field, and a variable's name must be one.
  await addKind("Environment"); await formNamed("New environment"); await showing("Value"); plain("the chips of a new environment", await chipsNow(), ["Value", "File"]);
  await set('input[name="title"]', "sprout"); await set('input[name="field-name"]', "API_URL", 0); await set('input[name="field-value"]', envValue, 0); await click("Save");
  await showing("Name in use"); check.equal(await evaluate("document.querySelector('[aria-invalid=true]') !== null"), true);
  await set('input[name="title"]', "forge"); await click("Add Value"); await poll("the second value", async () => (await count('input[name="field-name"]')) === 2);
  await set('input[name="field-name"]', "bad-name", 1); await set('input[name="field-value"]', envValue, 1); await shoot("add-env", true); await click("Save"); await showing("Not a valid name");
  await set('input[name="field-name"]', "API_URL", 1); await click("Save"); await showing("Repeated name");
  await set('input[name="field-name"]', "API_TOKEN", 1); await click("Save"); await poll("the environment", async () => (await entryNow()) === "forge");
  plain("the environment's fields", (await rowOf("forge")).entry.fields.map(field => [field.id, field.secret, field.value]), [["API_URL", true, envValue], ["API_TOKEN", true, envValue]]);

  // Fields of its own on a note: added, shown, renamed and taken away.
  await addKind("Note"); await formNamed("New note"); await set('input[name="title"]', "Gate code");
  await click("Add Other"); await poll("the own row", () => exists('input[name="field-name"]')); await set('input[name="field-name"]', "Code", 0); await set('input[name="field-value"]', gate, 0); await click("Reveal"); await poll("the field shown", async () => (await evaluate("document.querySelector('input[name=field-value]').type")) === "text");
  await click("Add Other"); await poll("the second field", async () => (await count('input[name="field-name"]')) === 2);
  await set('input[name="field-name"]', "Spare", 1); await set('input[name="field-value"]', spare, 1); await shoot("add-custom", true); await click("Save"); await poll("the note with fields", async () => (await entryNow()) === "Gate code");
  plain("the own fields", (await rowOf("Gate code")).entry.fields.map(field => [field.name, field.secret, field.value]), [["Code", false, gate], ["Spare", true, spare]]);
  await click("Edit"); await poll("the form", () => exists("form.formpane")); await set('input[name="field-name"]', "Spare 2", 1); await click("Save"); await poll("the renamed field", async () => (await rowOf("Gate code")).entry.fields.some(field => field.name === "Spare 2"));
  plain("the renamed field", (await rowOf("Gate code")).entry.fields.map(field => [field.name, field.value]), [["Code", gate], ["Spare 2", spare]]);
  await click("Edit"); await poll("the form", () => exists("form.formpane")); await click("Remove Spare 2"); await click("Save"); await poll("the field taken away", async () => (await rowOf("Gate code")).entry.fields.length === 1);
  plain("the field is gone", (await rowOf("Gate code")).entry.fields.map(field => [field.name, field.value]), [["Code", gate]]);
  plain("the custom fields", (await rowOf("Gate code")).entry.fields.map(field => [field.name, field.secret, field.value]), [["Code", false, gate]]);

  say("the one form at seven window sizes, with no, one, twelve and ninety own fields and a very long name and value: aligned, centred, no sideways overflow");
  {
    const sizes = [[360, 336], [360, 560], [560, 480], [920, 640], [1280, 720], [1920, 1080], [2560, 1440]], longName = "n".repeat(100), longValue = `${"v".repeat(500)} ${"w".repeat(300)}`;
    const geometry = () => evaluate(`(() => {
      const form = document.querySelector("form.formpane"), group = form.querySelector(".ngroup"), box = group.getBoundingClientRect(), rows = [...group.children].filter(node => node.classList.contains("nrow"));
      const copies = rows.map(row => Math.round(row.querySelector(".pickicon, .ncopy").getBoundingClientRect().left)), widths = rows.map(row => Math.round(row.getBoundingClientRect().width));
      const inside = [...group.querySelectorAll("input, textarea, button, .nlabel")].filter(node => !node.hidden && node.getClientRects().length).filter(node => { const at = node.getBoundingClientRect(); return at.left < box.left - 1 || at.right > box.right + 1; }).length;
      return { card: Math.round(box.width) <= 752, sameLeft: new Set(copies).size, sameWidth: new Set(widths).size, outside: inside, page: document.documentElement.scrollWidth <= document.documentElement.clientWidth, form: (() => { const bar = form.querySelector(".nscroll"), at = bar.getBoundingClientRect(); return bar.scrollWidth <= bar.clientWidth + 1 && at.left >= -1 && at.right <= document.documentElement.clientWidth + 1; })(), centred: (() => { const pane = form.getBoundingClientRect(); return Math.abs((box.left - pane.left) - (pane.right - box.right)) <= 24 + 12; })() };
    })()`);
    for (const own of [0, 1, 12, 90]) {
      await addKind("Note"); await formNamed("New note"); await set('input[name="title"]', "Layout probe");
      await evaluate(`(() => { const chip = [...document.querySelectorAll("form.formpane .nchip")].find(node => node.getAttribute("aria-label") === "Add Other"); for (let at = 0; at < ${own}; at++) chip.click(); return true; })()`);
      await poll(`${own} own rows`, async () => (await count('input[name="field-name"]')) === own);
      if (own) { await set('input[name="field-name"]', longName, 0); await set('input[name="field-value"]', longValue, 0); }
      for (const [width, height] of sizes) {
        await sizeWindow(width, height); await wait(150); const found = await geometry();
        plain(`the form at ${width}x${height} with ${own} own fields`, found, { card: true, sameLeft: 1, sameWidth: 1, outside: 0, page: true, form: true, centred: true });
        if (width === 360 && height === 336) await fits(`the form at ${width}x${height} with ${own} own fields`);
      }
      await sizeWindow(920, 640); await click("Cancel"); await poll("the form closed or asking", async () => !(await exists("form.formpane")) || (await text()).includes("Discard the changes?"));
      if (await exists("form.formpane")) { await click("Discard", "document.querySelector('#modal')"); await poll("the form closed", async () => !(await exists("form.formpane"))); }
    }
  }

  say("the list has one row for each, newest first, and no secret value has crossed to the window");
  plain("the rows", await rowsText(), [["Gate code", "Note"], ["forge", "Environment, 2 values"], ["Build server", "Key"], ["Home Wi-Fi", "Note"], ["Lease contract", "Note"], ["Atlas Card", "Card, A. RIVERA"], ["Northwind Mail", loginName], ["sprout", "Environment, 3 values"]]);
  {
    const wire = await evaluate(`(async () => { const list = await window.vault.entries(); if (!list.ok) throw new Error("entries " + list.code); const opened = await Promise.all(list.entries.map(item => window.vault.entryOpen({ id: item.id }))); return JSON.stringify([list, opened]); })()`);
    // The code is four digits, so it is looked for as a JSON string: the same digits inside an id or a number are not the code.
    for (const hidden of [generated, cardNumber, JSON.stringify(cardCode), keyText, passphrase, envValue, spare, leaseNote, wifiText, totpKey, canary, `${canary}-token`]) check.equal(wire.includes(hidden), false);
    for (const shown of [loginName, gate, "A. RIVERA", "https://northwind.example"]) check.equal(wire.includes(shown), true);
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
              { left: 0, below: 8, width: 220, inside: true, items: 5 });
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

  say("the kind filter shows its counts, pinned entries first");
  await click("Show: All entries"); await poll("the filter menu", () => exists(".popover .menu-item"));
  plain("the filter lines", await evaluate("[...document.querySelectorAll('.popover .menu-item')].map(node => [node.querySelector('.name').textContent, node.querySelector('.hint').textContent, node.getAttribute('aria-checked')])"),
    [["All entries", "8", "true"], ["Pinned", "0", "false"], ["Keys", "2", "false"], ["Passkeys", "0", "false"], ["Cards", "1", "false"], ["Notes", "3", "false"], ["Environment", "2", "false"], ["SSH", "0", "false"], ["Signing", "0", "false"]]);
  await shoot("filter-open", true); await pick("Environment"); plain("the environments", (await rowsText()).map(row => row[0]), ["forge", "sprout"]); check.equal(await read(".filter span"), "Environment"); check.equal(await read(".filterrow .count"), "2");
  await click("Show: Environment"); await pick("Keys"); plain("the keys", (await rowsText()).map(row => row[0]), ["Build server", "Northwind Mail"]);
  await choose("Northwind Mail"); await click("Pin"); await settle("the pinned entry", async () => (await rowOf("Northwind Mail")).entry.favorite === true);
  // The service saves the pin before the open entry is drawn again, so the button is waited for. It has one word in both states.
  await poll("the pin button", async () => (await evaluate("document.querySelector('.entry .head button[aria-pressed]').getAttribute('aria-pressed')")) === "true"); check.equal(await evaluate("document.querySelector('.entry .head button[aria-pressed]').getAttribute('aria-label')"), "Pin");
  await click("Show: Keys"); check.equal(await evaluate("[...document.querySelectorAll('.popover .menu-item')].find(node => node.querySelector('.name').textContent === 'Pinned').querySelector('.hint').textContent"), "1");
  await pick("Pinned"); plain("the pinned entries", (await rowsText()).map(row => row[0]), ["Northwind Mail"]);
  await click("Show: Pinned"); await pick("All entries"); check.equal(await count(".erow"), 8);
  // The pinned entry leads the list with its pin and one line after it, stays in view, and goes back to its place by date when the pin is removed.
  plain("the pinned row first, its pin, then the line", [(await rowsText())[0][0], await count(".erow .pin"), await evaluate("document.querySelector('.rows > .erow:first-child + .pinline') !== null")], ["Northwind Mail", 1, true]);
  plain("the pin's name", await evaluate("document.querySelector('.erow .pin').getAttribute('aria-label')"), "Pinned");
  plain("the open row is in view", await evaluate("(() => { const row = document.querySelector('.erow.on').getBoundingClientRect(), box = document.querySelector('.rows').getBoundingClientRect(); return row.top >= box.top - 1 && row.bottom <= box.bottom + 1; })()"), true);
  await click("Pin"); await poll("the pin gone", async () => (await count(".erow .pin")) === 0);
  plain("no line without a pinned entry", await count(".pinline"), 0);
  plain("back in place by date", (await rowsText()).map(row => row[0]), (await evaluate("window.vault.entries()")).entries.map(entry => entry.title));
  await click("Pin"); await poll("the pin back", async () => (await count(".erow .pin")) === 1);

  say("a right click on a row opens its menu: Open with a website, Edit, Pin and Delete, one word each");
  await rowMenuScenario(words.en, core); await rowMenuSpanish(words.es);

  say("an open entry shows its fields hidden; its one-time code counts down");
  await choose("Northwind Mail"); {
    const shown = await text();
    for (const part of ["Username", loginName, "Password", "••••••••••••••", "One-time code", "Website", "https://northwind.example"]) check.equal(shown.includes(part), true, part);
    check.equal(await evaluate(`!!document.querySelector('.entry .head .headtools button[aria-label="Edit"]')`), true, "Edit as its icon");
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
      plain("a failed answer goes back to the dots, no seconds, nothing said", [await codeRow(), (await text()).includes("The 2FA key is not valid.")], [["••• •••", ""], false]);
      await answered(2, "the second asking, five seconds later"); plain("still the dots after the second failure", await codeRow(), ["••• •••", ""]);
      plain("one request in flight at most", mostActive, 1);
      answer = "real"; await poll("the code by itself", async () => /^\d{3} \d{3}$/.test((await codeRow())[0]), 20000);
      check.match((await codeRow())[1], /^\d+ s$/);
      answer = "invalid_code_key"; calls = 0; await reopen(); await poll("the key not valid", async () => (await text()).includes("The 2FA key is not valid."), 20000);
      plain("not valid has no seconds", (await codeRow())[1], "");
      await wait(7500); plain("a key that is not valid is not asked again", calls, 1); check.equal((await text()).includes("The 2FA key is not valid."), true);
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
  const written = board.writes; await copyRow("Copy password or key");
  await showing("Password or key copied. It clears in 30 seconds."); check.equal(board.text, generated); check.equal(board.writes, written + 1);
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
  await choose("Build server"); await click("Reveal"); await poll("the key", async () => (await evaluate("document.querySelector('.value[data-protected]')?.textContent")) === keyText); await copyRow("Copy password or key"); await poll("the key copied", async () => board.text === keyText);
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
          const longest = "Copiado: código de un solo uso. Se borra en 30 segundos.";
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
  await choose("Home Wi-Fi"); await click("Reveal"); await poll("the text", async () => (await evaluate("document.querySelector('.entry .value[data-protected]')?.textContent")) === wifiText);
  await choose("Gate code"); check.equal((await text()).includes(gate), true); check.equal((await text()).includes(spare), false);
  await choose("forge"); {
    const shown = await text(); check.equal(shown.includes("API_URL") && shown.includes("API_TOKEN"), true); check.equal(shown.includes(envValue), false);
    // One value is shown at a time: showing the second hides the first, so only one eye is lit.
    const eyes = "[...document.querySelectorAll('.entry .frow .seg')].filter(node => ['Reveal', 'Hide'].includes(node.getAttribute('aria-label')))";
    check.equal(await evaluate(`${eyes}.length`) >= 2, true, "forge has two values to show");
    const heights = "[...document.querySelectorAll('.entry .frow')].map(row => Math.round(row.getBoundingClientRect().height))", hidden = await evaluate(heights);
    await evaluate(`${eyes}[0].click()`); await poll("the first value shown", async () => (await evaluate("document.querySelectorAll('.entry .frow.shown').length")) === 1);
    // A shown value stays on one line, so revealing never changes a row's height, a value far wider than the pane included.
    check.deepEqual(await evaluate(heights), hidden, "revealing keeps every row's height");
    await evaluate(`document.querySelector('.entry .frow.shown .value').textContent = "postgres://" + "a".repeat(400) + "@db.example.com:5432/app"`);
    check.deepEqual(await evaluate(heights), hidden, "a long shown value keeps the row's height");
    await shoot("env-long-shown", true);
    check.equal(await evaluate("(() => { const value = document.querySelector('.entry .frow.shown .value'); return getComputedStyle(value).whiteSpace === 'nowrap' && value.scrollWidth > value.clientWidth && value.closest('.frow').querySelector('.seg').getBoundingClientRect().right <= value.closest('.frow').getBoundingClientRect().right + 1; })()"), true, "a long shown value is cut and the eye stays in the row");
    await evaluate(`${eyes}[1].click()`); await poll("the second value shown", async () => (await evaluate(`${eyes}[1].getAttribute('aria-pressed')`)) === "true");
    check.deepEqual(await evaluate(`[document.querySelectorAll('.entry .frow.shown').length, ${eyes}[0].getAttribute('aria-pressed'), ${eyes}[0].getAttribute('aria-label')]`), [1, "false", "Reveal"], "showing a second value hides the first");
    await evaluate(`${eyes}[1].click()`); await poll("nothing shown", async () => (await evaluate("document.querySelectorAll('.entry .frow.shown').length")) === 0);
  }
  say("only what happens now and then moves: a menu, a dialog, the notice after a copy, a press and another kind of screen; choosing, searching and showing a value stay still");
  {
    // What starts moving is written down: each entrance by its name, and each exit by the still copy it plays on.
    await evaluate(`(() => { if (window.motionSeen) return true; window.motionSeen = []; addEventListener("animationstart", event => motionSeen.push(event.animationName), true);
      new MutationObserver(changes => { for (const change of changes) for (const node of change.addedNodes) if (node.classList?.contains("leaving")) motionSeen.push("leaving"); }).observe(document.body, { childList: true }); return true; })()`);
    const seen = async () => (await evaluate("motionSeen.splice(0)")).sort();
    // Everything plays at a tenth of its speed, so the frames in the middle of a motion can be looked at.
    const slow = async work => {
      const inspector = page().debugger; inspector.attach("1.3");
      try { await inspector.sendCommand("Animation.enable"); await inspector.sendCommand("Animation.setPlaybackRate", { playbackRate: 0.1 }); return await work(); }
      finally { try { await inspector.sendCommand("Animation.setPlaybackRate", { playbackRate: 1 }); } catch {} inspector.detach(); }
    };
    await settleMotion(); await seen();
    await choose("Gate code"); await choose("forge");
    await set(".main .search input", "forge"); await frame(); await set(".main .search input", ""); await frame();
    const eye = "[...document.querySelectorAll('.entry .frow .seg')].find(node => ['Reveal', 'Hide'].includes(node.getAttribute('aria-label')))";
    await evaluate(`${eye}.click()`); await poll("a value shown", async () => (await evaluate("document.querySelectorAll('.entry .frow.shown').length")) === 1);
    await evaluate(`${eye}.click()`); await poll("the value hidden again", async () => (await evaluate("document.querySelectorAll('.entry .frow.shown').length")) === 0);
    await frame(); plain("choosing entries, searching and showing a value move nothing", await seen(), []);
    // The menu grows out of its button's corner, solid all the way; closed, it is gone from the page at once while its copy shrinks away.
    await slow(async () => {
      await evaluate(`document.querySelector(".titlebar .tools .tool").click()`); await poll("the menu", () => exists(".popover .menu-item")); await wait(400);
      plain("the menu while it grows", await evaluate(`(() => { const menu = document.querySelector(".popover"), style = getComputedStyle(menu); return [menu.style.transformOrigin.split(" ").sort().join(" "), style.opacity, style.transform !== "none"]; })()`), ["right top", "1", true]);
      await capture("motion-menu-growing", false); await settleMotion();
      await menuEscape(); await wait(300);
      plain("the menu just closed", [await exists(".popover"), await exists(".leaving")], [false, true]);
      await capture("motion-menu-leaving", false);
    });
    await settleMotion(); plain("the menu's motion", await seen(), ["leaving", "vault-pop"]);
    // A dialog: the backdrop darkens while the dialog, solid from its first frame, grows a little, and it leaves the same way.
    await click("Edit"); await poll("the form", () => exists("form.formpane")); await set('input[name="title"]', "forge 2"); await settleMotion(); await seen();
    await slow(async () => {
      await evaluate("[...document.querySelectorAll('.erow')].find(row => row.querySelector('.rname').textContent === 'Gate code').click()"); await poll("the question", async () => (await text()).includes("Discard the changes?")); await wait(600);
      plain("the dialog while it comes in", await evaluate(`(() => { const scrim = document.querySelector("#modal .scrim"), dialog = scrim.querySelector(".dialog"); return [getComputedStyle(dialog).opacity, getComputedStyle(dialog).transform !== "none", getComputedStyle(scrim).backgroundColor !== "rgba(6, 7, 9, 0.66)"]; })()`), ["1", true, true]);
      await capture("motion-dialog-coming", false); await settleMotion();
      await click("Keep editing", MODAL); await wait(500);
      plain("the dialog just answered", [await exists("#modal .scrim"), await exists(".leaving")], [false, true]);
      await capture("motion-dialog-leaving", false);
    });
    await settleMotion(); check.equal(await exists("form.formpane"), true); plain("the dialog's motion", await seen(), ["leaving", "vault-backdrop", "vault-dialog"]);
    await evaluate("[...document.querySelectorAll('.erow')].find(row => row.querySelector('.rname').textContent === 'Gate code').click()"); await showing("Discard the changes?");
    await click("Discard", MODAL); await poll("Gate code open", async () => (await entryNow()) === "Gate code"); await choose("forge"); await settleMotion(); await seen();
    // The notice after a copy rises from the foot of the pane, solid; closed, it slides back down.
    await slow(async () => {
      await copyRow("Copy API_URL"); await poll("the notice", () => exists(".toast")); await wait(600);
      plain("the notice while it rises", await evaluate(`(() => { const style = getComputedStyle(document.querySelector(".toast")); return [style.opacity, new DOMMatrix(style.transform).m42 > 0]; })()`), ["1", true]);
      await capture("motion-notice-rising", false); await settleMotion();
      await click("Close", "document.querySelector('.toast')"); await wait(500);
      plain("the notice just closed", [await exists(".toast"), await exists(".leaving")], [false, true]);
      await capture("motion-notice-leaving", false);
    });
    await settleMotion(); plain("the notice's motion", await seen(), ["leaving", "vault-rise"]);
    // Settings is another kind of screen: the list fades out in 0.1 s, and only then Settings fades in.
    await slow(async () => {
      await lockVault("Settings"); await poll("Settings", () => exists(".settings-scroll")); await wait(400);
      plain("the list leaving for Settings", [await exists(".leaving"), await evaluate("getComputedStyle(document.querySelector('#screen > .arrive')).opacity")], [true, "0"]);
      await capture("motion-screen-leaving", false); await wait(1200); await capture("motion-screen-arriving", false);
    });
    await settleMotion();
    const knob = await evaluate("(() => { const on = document.querySelector('.toggle.on .knob'); return on ? new DOMMatrix(getComputedStyle(on).transform).m41 : null; })()");
    if (knob !== null) plain("a switch that is on has its knob moved by transform", knob, 20);
    await click("Back to the list"); await listShown(); await settleMotion();
    const trip = await seen(); plain("going to Settings and back fades both ways", [trip.filter(name => name === "vault-fade").length, trip.filter(name => name === "leaving").length >= 2], [2, true]);
    // A press: the button gives a little under the pointer, and the press goes nowhere once the pointer leaves it.
    await choose("forge"); await click("Edit"); await poll("the form", () => exists("form.formpane"));
    const [x, y] = await evaluate(`(() => { const button = [...document.querySelectorAll("form.formpane .btn")].find(node => node.textContent.trim() === "Cancel"); const box = button.getBoundingClientRect(); return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]; })()`);
    page().sendInputEvent({ type: "mouseMove", x, y }); page().sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 }); await wait(400);
    const pressed = await evaluate(`new DOMMatrix(getComputedStyle(document.elementFromPoint(${x}, ${y}).closest(".btn")).transform).a`);
    page().sendInputEvent({ type: "mouseMove", x: 4, y: 300 }); page().sendInputEvent({ type: "mouseUp", x: 4, y: 300, button: "left", clickCount: 1 }); await frame();
    plain("a pressed button gives a little", Math.round(pressed * 100) / 100, 0.97);
    await click("Cancel"); await poll("the form closed", async () => !(await exists("form.formpane")));
    // With less motion asked for in Windows, a menu only fades.
    await settleMotion(); await seen();
    {
      const inspector = page().debugger; inspector.attach("1.3");
      try {
        await inspector.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        await evaluate(`document.querySelector(".titlebar .tools .tool").click()`); await poll("the menu", () => exists(".popover .menu-item")); await wait(300);
        await menuEscape(); await settleMotion();
        plain("the menu with less motion", await seen(), ["leaving", "vault-fade"]);
      } finally { await inspector.sendCommand("Emulation.setEmulatedMedia", { features: [] }); inspector.detach(); }
    }
  }
  await wait(CLIPBOARD_MS + 300);

  say("the Copy hint sits in the middle of every row at every size, and a long web address is one line cut with an ellipsis, its title the whole address");
  {
    const longAddress = "https://accounts.northwind-internal.example.com/organizations/engineering/projects/billing-platform/settings/security/credentials";
    const long = core.newEntry("login"); long.title = "Long address";
    for (const field of long.fields) field.value = ({ username: "alex.rivera", password: "synthetic-secret", website: longAddress })[field.id] ?? "";
    // An environment variable named website is only a variable: it gets none of the login's website behaviour.
    const named = core.newEntry("env"); named.title = "Variable named website"; named.fields = [{ id: "website", name: "website", secret: true, value: "synthetic-variable" }];
    const own = core.newEntry("custom"); own.title = "Game accounts"; own.fields = ["First", "Second", "Third"].map((name, index) => ({ id: `own${index}`, name, secret: true, value: `synthetic-${index}` }));
    await manager.entries.save(long, 0); await manager.entries.save(own, 0); await manager.entries.save(named, 0); await evaluate("window.dispatchEvent(new Event('focus'))");
    // Each row as the page lays it out: how far the middle of the hint is from the middle of the row, whether it shows, and whether it touches the value or a segment.
    const measure = () => evaluate(`[...document.querySelectorAll(".entry .frow.copyable")].map(row => {
      const box = node => node.getBoundingClientRect(), hint = box(row.querySelector(".hint-copy")), all = box(row);
      const touches = node => { const other = box(node); return hint.left < other.right && other.left < hint.right && hint.top < other.bottom && other.top < hint.bottom; };
      return { site: row.classList.contains("site"), drawn: hint.width > 0, off: Math.abs((hint.top + hint.bottom) / 2 - (all.top + all.bottom) / 2), touches: [row.querySelector(".fcopy"), ...row.querySelectorAll(".seg")].some(touches) };
    })`);
    for (const title of ["Long address", "Game accounts"]) {
      await choose(title);
      for (const [width, height] of [[920, 640], [778, 640], [480, 640], [360, 336]]) {
        await sizeWindow(width, height); await frame();
        const rows = await measure(); check.ok(rows.length >= 3, `${title} has its rows at ${width}`);
        for (const [index, row] of rows.entries()) {
          plain(`${title}, row ${index} at ${width} by ${height}: the hint is drawn`, row.drawn, true);
          check.ok(row.off <= 1 && !row.touches, `${title}, row ${index} at ${width}: the hint is in the middle and touches nothing (off ${row.off}, touches ${row.touches})`);
        }
        if (title === "Long address") plain(`the long address at ${width} by ${height}: one line, cut, its title the whole address`, await evaluate(`(() => { const value = document.querySelector(".entry .frow.site .value"); return [value.getBoundingClientRect().height, value.scrollWidth > value.clientWidth, value.title]; })()`), [21, true, longAddress]);
      }
    }
    // Still at 360 by 336: the variable named website keeps its hint and has no website row or button; the login's website row still copies the whole address.
    await choose("Variable named website");
    plain("the variable named website at 360 by 336", await evaluate(`(() => { const row = document.querySelector(".entry .frow.copyable"); return [row.classList.contains("site"), [...document.querySelectorAll(".entry button")].some(node => node.textContent.trim() === "Open website" || node.getAttribute("aria-label") === "Open website"), row.querySelector(".hint-copy").getBoundingClientRect().width > 0]; })()`), [false, false, true]);
    await choose("Long address"); board.text = "";
    await copyRow("Copy website"); await poll("the whole long address copied", async () => board.text === longAddress);
    // A name the person gave is said as they wrote it.
    await sizeWindow(778, 640); await setting({ language: "es" }); await choose("Game accounts");
    // The row focused the way a keyboard does, so its Copy hint is drawn, polled until it is fully visible.
    const hintOn = selector => poll(`the Copy hint of ${selector}`, async () => {
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus({ focusVisible: true })`);
      return evaluate(`(() => { const row = document.querySelector(${JSON.stringify(selector)}); return row.matches(":focus-visible") && getComputedStyle(row.querySelector(".hint-copy")).opacity === "1"; })()`);
    });
    await focused(async () => {
      await evaluate(`document.querySelector(".entry .frow.copyable").focus({ focusVisible: true })`);
      await copyRow("Copiar First"); await showing("Copiado: First. Se borra en 30 segundos.");
      await hintOn(".entry .frow.copyable"); await shoot("copy-hint-own-name-es");
      await choose("Long address"); await hintOn(".entry .frow.copyable.site"); await shoot("copy-hint-website-es");
    });
    await setting({ language: "en" }); await sizeWindow(920, 640); await wait(CLIPBOARD_MS + 300);
    const mine = await rowOf("Game accounts"); await manager.entries.remove(mine.entry.id, mine.version);
    const stored = await rowOf("Long address"); await manager.entries.remove(stored.entry.id, stored.version);
    const variable = await rowOf("Variable named website"); await manager.entries.remove(variable.entry.id, variable.version); await evaluate("window.dispatchEvent(new Event('focus'))");
    await poll("the long address and the variable gone", async () => !(await rowsText()).some(row => row[0] === "Long address" || row[0] === "Variable named website"));
  }

  say("editing keeps every secret that was not typed again, and saves against the version that was seen");
  await choose("Northwind Mail"); const original = await rowOf("Northwind Mail");
  // Two panes at their narrowest: Pin, Edit and Delete entry are icons with a name, and a form's buttons share one row. At the usual size all show their words.
  const folded = selector => evaluate(`(() => { const node = document.querySelector('${selector}'), word = node.querySelector("span"); return [word ? getComputedStyle(word).display === "none" : true, node.getAttribute("aria-label"), node.title]; })()`);
  // The head's Pin is the star alone, a square as tall as Edit, at every size; the name is its label and tooltip.
  const pinShape = () => evaluate(`(() => { const pin = document.querySelector('.entry .head .headtools button[aria-pressed]'), edit = document.querySelector('.entry .head .headtools button[aria-label="Edit"]'), box = pin.getBoundingClientRect(); return [pin.textContent.trim(), pin.getAttribute("aria-label"), pin.title, pin.hasAttribute("aria-pressed"), Math.round(box.width) === Math.round(box.height), Math.round(box.height) === Math.round(edit.getBoundingClientRect().height), !!pin.querySelector("svg")]; })()`);
  const footRows = () => evaluate("new Set([...document.querySelectorAll('.formpane > .actions > button')].map(node => Math.round(node.getBoundingClientRect().top))).size");
  // Each head button is taken by its own name: Pin is the first one in the head, so a bare ".folds" would read Pin where Edit is meant.
  const pinHead = '.entry .head .headtools button[aria-pressed]', editHead = '.entry .head .headtools button[aria-label="Edit"]';
  plain("the head has Pin, then Edit", await evaluate(`[...document.querySelectorAll(".entry .head .headtools button")].map(node => node.getAttribute("aria-label"))`), ["Pin", "Edit"]);
  plain("Pin and Edit as their icons alone", [await folded(pinHead), await folded(editHead)], [[true, "Pin", "Pin"], [true, "Edit", "Edit"]]);
  plain("the head Pin: no visible word, its name kept, square, as tall as Edit", await pinShape(), ["", "Pin", "Pin", true, true, true, true]);
  for (const width of [564, 504]) { await sizeWindow(width, 640); plain(`Pin and Edit as icons at ${width}`, [await folded(pinHead), await folded(editHead)], [[true, "Pin", "Pin"], [true, "Edit", "Edit"]]); plain(`Pin still square and as tall as Edit at ${width}`, await pinShape(), ["", "Pin", "Pin", true, true, true, true]); await fits(`a narrow entry at ${width}`); }
  await sizeWindow(920, 640);
  await click("Edit"); await showing("Delete entry", "Cancel", "Save");
  plain("Delete entry with its word", [await folded(".formpane .folds"), await footRows()], [[false, "Delete entry", "Delete entry"], 1]);
  for (const [width, height] of [[564, 640], [504, 640], [480, 640], [360, 336]]) { await sizeWindow(width, height); plain(`the form's buttons on one row at ${width}`, await footRows(), 1); await fits(`a form at ${width}`); }
  for (const width of [564, 504]) { await sizeWindow(width, 640); plain(`Delete entry as an icon at ${width}`, await folded(".formpane .folds"), [true, "Delete entry", "Delete entry"]); }
  await sizeWindow(920, 640);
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
  { const back = await rowOf("Atlas Card"); plain("the restored card", [back.entry.id, back.entry.fields.map(field => field.value), back.version], [atlas.entry.id, atlas.entry.fields.map(field => field.value), atlas.version + 1]); }
  check.equal(await exists(".toast"), false);
  // A document's files go when it does and cannot come back, so that is asked first and no Undo is offered.
  {
    const bytes = randomBytes(40), chunk = crypto.randomUUID(), { key: dataKey } = service.vault.key();
    await service.vault.store.putChunk(chunk, await core.encrypt(dataKey, Uint8Array.from(bytes), `chunk:${chunk}`));
    const filed = core.newEntry("doc"); filed.title = "Passport scan"; filed.files = [{ id: crypto.randomUUID(), name: "passport.pdf", type: "application/pdf", size: 40, chunks: [chunk] }]; await manager.entries.save(filed, 0);
    await evaluate("window.dispatchEvent(new Event('focus'))"); await poll("the new row", async () => (await count(".erow")) === 9);
    await choose("Passport scan"); await showing("passport.pdf", "40 B"); check.deepEqual(await rowsText().then(rows => rows.find(row => row[0] === "Passport scan")), ["Passport scan", "Note, PDF"]);
    await shoot("doc-files", true);
    await click("Edit"); await click("Delete entry"); await showing("Delete Passport scan?", "Its files are deleted with it and cannot be restored."); await shoot("delete-files", true);
    await click("Cancel", "document.querySelector('#modal')"); await gone("Delete Passport scan?"); check.equal(!!(await rowOf("Passport scan")), true);
    // The row's menu asks the same question before it deletes a document with files.
    await rowMenu("Passport scan"); check.equal(await pickNow("Delete"), true); await showing("Delete Passport scan?", "Its files are deleted with it and cannot be restored."); await click("Cancel", "document.querySelector('#modal')"); await gone("Delete Passport scan?"); check.equal(!!(await rowOf("Passport scan")), true);
    await click("Delete entry"); await click("Delete", "document.querySelector('#modal')"); await settle("the document gone", async () => !(await rowOf("Passport scan")));
    await showing("Passport scan deleted."); check.equal(await exists(".toast-action"), false);
    await assert.rejects(() => service.vault.store.getChunk(chunk)); checks++;
  }
  await poll("the list again", async () => (await count(".erow")) === 8);

  app.emit("second-instance", {}, [], "");
  say("the menu: Account, Generator, Import, Settings, Updates and Lock, in both languages; Updates answers in its own row");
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
    await click("Add an entry"); await pick("Key"); await set('input[name="title"]', "Half typed"); await set('input[name="username"]', "half.typed");
    await click("Menu"); await pick("Generator"); await poll("the generator", () => exists(".popover .generator")); await click("Copy", "document.querySelector('.popover')"); await showing("Copied");
    await evaluate(escape); await poll("the panel closed", async () => !(await exists(".popover")));
    plain("the form as it was", await evaluate("[document.querySelector('form.formpane') !== null, document.querySelector('input[name=title]').value, document.querySelector('input[name=username]').value, document.querySelector('input[name=key]').value]"), [true, "Half typed", "half.typed", ""]);
    check.equal((await manager.entries.list()).length, entriesBefore);
    await click("Cancel"); await poll("the form closed", async () => !(await exists("form.formpane")));
  }

  say("Account and Settings open the same page, and Import returns to Data");
  const w = words.en;
  await openSettings(w);
  await poll("Account selected", () => activeSettingsAnchor("account"));
  await openSettings(w, w.menuSettings);
  await poll("Account selected again", () => activeSettingsAnchor("account"));
  await openSettingsAnchor("data");
  await click(w.import, "document.querySelector('#settings-data')"); await showing(w.importTitle);
  await click(w.backToList); await poll("back to Data", () => activeSettingsAnchor("data"));
  await click(w.backToList); await listShown();

  say("the settings: immediate saving and language");
  await openSettings(w, w.menuSettings);
  await showing(w.settingsTitle, w.idleTitle, w.lastAppTitle, w.hello, w.languageTitle, w.connectCosmic, w.local);
  check.equal(await exists(".main"), false);
  plain("the controls", await evaluate("[...document.querySelectorAll('.select, .toggle')].map(node => node.getAttribute('aria-label') + '|' + (node.getAttribute('aria-checked') ?? ''))"),
    [`${w.idleTitle}: ${w.idleChoice(15)}|`, `${w.lastAppTitle}|false`, `${w.hello}|false`, `${w.languageTitle}: English|`]);
  await click(w.tipsShow); await showing("Welcome to Vault", "1 of 2", "Add or import"); check.equal(await exists(".main"), true); await click("Got it"); await gone("Welcome to Vault");
  await openSettings(w, w.menuSettings);
  const resync = async () => { settings = await manager.settings.get(); };
  await shoot("settings", true);
  await click(`${w.idleTitle}: ${w.idleChoice(15)}`); await showing("1 minute", "5 minutes", "30 minutes", "1 hour", "4 hours"); check.equal(await count(".popover .menu-item"), 6); await shoot("idle-open", true);
  await pick("30 minutes"); await settle("the idle time", async () => (await manager.settings.get()).idleMinutes === 30); check.equal(service.vault.memory.idle, 30 * 60000); await resync();
  check.equal(await evaluate("document.querySelector('.select').getAttribute('aria-label')"), `${w.idleTitle}: ${w.idleChoice(30)}`);
  await click(w.lastAppTitle); await settle("the last-app rule", async () => (await manager.settings.get()).lockWithLastApp === true); check.equal(service.lifecycle.lockWithLastApp, true); await resync();
  await openSettingsAnchor("general");
  await click(`${w.languageTitle}: English`); await showing("System", "English", "Español"); await shoot("language-open", true); await pick("Español");
  await poll("Spanish", async () => (await evaluate("document.documentElement.lang")) === "es");
  await poll("General kept after changing language", () => activeSettingsAnchor("general"));
  await showing(words.es.settingsTitle, words.es.idleTitle, words.es.languageTitle, words.es.connectCosmic);
  check.equal((await manager.settings.get()).language, "es"); await resync(); await capture("settings-es-dark");
  await click(`${words.es.languageTitle}: Español`); await showing("Sistema"); await pick("English"); await poll("English", async () => (await evaluate("document.documentElement.lang")) === "en"); await showing(w.idleTitle); await resync();
  check.equal(/\bTheme\b/.test(await text()), false); plain("dark theme", await evaluate("document.documentElement.dataset.theme"), "dark");
  plain("the settings kept", await manager.settings.get(), { idleMinutes: 30, lockWithLastApp: true, language: "en", theme: "dark" });
  await click(w.lastAppTitle); await settle("the last-app rule off", async () => (await manager.settings.get()).lockWithLastApp === false); await resync();

  await accountScenario();
  // The account matrix opens Settings at a pace no person reaches and spends the service's 240 calls a minute (each opening also reads the paired phones);
  // the import steps wait for a fresh minute.
  await wait(61000);
  await openSettings(w);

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
    await requestWindow();
    const w = words[language], title = language === "en" ? "Synthetic service" : "Servicio sintético", overlayScope = "document.querySelector('#overlay')";
    say(`API keys in ${language === "en" ? "English" : "Spanish"}, by keyboard at the smallest window: a name and the key, Lyra off until the person allows it, asks once, is approved with the master password, reads the key by entry, and is stopped`);
    await setting({ language }); await showing(w.idleTitle);
    await click(w.backToList); await listShown(); await pickFrom(w.addEntry, w.kindName("key"));
    await formNamed(w.newTitle("key")); await showing(w.fieldLabel("key")); await wait(800); await formNamed(w.newTitle("key"));
    check.equal(/Provider|Base URL|Proveedor|URL base/.test(await text()), false); await click(w.addRow(w.fieldLabel("apps"))); await poll("the apps row", () => exists(".napps")); plain("Lyra and ONEM1ND off by default", await evaluate("[...document.querySelectorAll('.napp')].map(box => box.getAttribute('aria-pressed')).join()"), "false,false");
    const apiKey = `synthetic-${randomBytes(12).toString("hex")}`; await set('input[name="title"]', title); await set('input[name="key"]', apiKey);
    await evaluate("document.querySelectorAll('.napp').forEach(box => box.click())"); plain("Lyra and ONEM1ND allowed", await evaluate("[...document.querySelectorAll('.napp')].map(box => box.getAttribute('aria-pressed')).join()"), "true,true"); await look("add-apikey", language);
    await click(w.save); await showing(w.appsTitle, "Lyra", "ONEM1ND", w.notReadYet);
    const lyra = await as("lyra", "Lyra", "cosmic"), listed = await lyra.keys.list(); check.deepEqual(listed.map(row => row.label), [title]); const keyId = listed[0].id;
    // The unlock above holds for the requests that follow; a lock and an unlock by another app end it, so this request asks for the master password.
    await manager.lock(); await manager.unlock(changed); await running.link.refresh(true); await listShown();
    let keyAsked; try { await lyra.keys.read(keyId); } catch (error) { keyAsked = error?.code; } check.equal(keyAsked, "key_approval_required");
    await showing(w.keyAsk, `Lyra · ${title}`); await look("key-request", language);
    await type("password", changed, overlayScope); await click(w.allow, overlayScope); await gone(`Lyra · ${title}`);
    check.equal((await lyra.keys.read(keyId)).key, apiKey);
    // ONEM1ND asks for the same key on its own; Lyra's approval does not stand in for it.
    const host = await as("hivem1nd", "ONEM1ND", "cosmic"); check.deepEqual((await host.keys.list()).map(row => row.id), [keyId]);
    let hostAsked; try { await host.keys.read(keyId); } catch (error) { hostAsked = error?.code; } check.equal(hostAsked, "key_approval_required");
    await showing(w.keyAsk, `ONEM1ND · ${title}`); plain("Lyra’s approval holds: ONEM1ND is allowed with one click", await exists(".dialog.request input[name=password]"), false); await click(w.allow, overlayScope); await gone(`ONEM1ND · ${title}`);
    check.equal((await host.keys.read(keyId)).key, apiKey);
    await choose(title); await showing(w.appsTitle, w.lastRead(w.ago(0)), w.revoke); await poll("Revoke for both apps", async () => await labelled(w.revokeFrom("Lyra")) && await labelled(w.revokeFrom("ONEM1ND"))); await look("apikey-open", language);
    // Revoke shows while the row is pointed at: hidden at rest, drawn on a pointed row.
    plain("Revoke hidden at rest", await evaluate("getComputedStyle(document.querySelector('.access .revoke')).opacity"), "0");
    await click(w.revokeFrom("ONEM1ND")); await poll("ONEM1ND's row to go", async () => !await labelled(w.revokeFrom("ONEM1ND"))); await poll("Lyra's row to stay after the redraw", () => labelled(w.revokeFrom("Lyra"))); let hostStopped; try { await host.keys.read(keyId); } catch (error) { hostStopped = error?.code; } check.equal(hostStopped, "not_found"); await host.close();
    await click(w.revokeFrom("Lyra")); await poll("the apps table to go", () => evaluate("!document.querySelector('.access:not([hidden])')")); let keyStopped; try { await lyra.keys.read(keyId); } catch (error) { keyStopped = error?.code; } check.equal(keyStopped, "not_found");
    await lyra.close(); { const row = (await manager.entries.list()).find(item => item.entry.kind === "apikey"); await manager.entries.remove(row.entry.id, row.version); }
    await click(w.menu); await pick(w.menuSettings); await showing(w.idleTitle);
  } });
  await setting({ language: "en" }); await showing(words.en.idleTitle);
  await click("Back to the list"); await listShown(); await showing("Choose an entry to see it.");
  await wait(CLIPBOARD_MS + 300);

  // The stages above used most of the calls the service takes in a minute; this one locks and unlocks, so it starts on a new minute.
  await wait(61000);
  say("a downloaded update puts a dot on the three dots and Update first in the menu");
  const titleTools = () => evaluate("[...document.querySelectorAll('.titlebar .tools button')].map(node => [node.getAttribute('aria-label'), node.textContent, !!node.querySelector('svg')])");
  const probe = property => evaluate(`(() => { const node = document.createElement("i"); node.style.color = "var(${property})"; document.body.append(node); const value = getComputedStyle(node).color; node.remove(); return value; })()`);
  const escapeKey = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))";
  plain("the title bar without an update", await titleTools(), [["Menu", "", true]]); check.equal(await exists(".titlebar .tool.has-update"), false); check.equal(updateAsks.length, 0);
  await poll("the updater started", () => typeof updateEvents["update-downloaded"] === "function");
  // A menu anchored in the title bar closes when the bar is drawn again for the update.
  await click("Menu"); await poll("the menu", () => exists(".popover .menu-item"));
  updateEvents["update-downloaded"]({ version: "1.3.0-beta.2" });
  await poll("the update dot", () => exists(".titlebar .tool.has-update")); check.equal(await exists(".popover"), false);
  plain("the title bar with an update", await titleTools(), [["Menu, update available", "", true]]);
  await poll("the first question", () => updateAsks.length === 1); check.equal(updateAsks[0].message, "A new version of Vault is ready: 1.3.0 beta (build 2)");
  const dot = await evaluate(`(() => { const style = getComputedStyle(document.querySelector(".titlebar .tool.has-update"), "::after"); return [style.position, style.width, style.height, style.top, style.right, style.borderRadius, style.backgroundColor, style.boxShadow]; })()`);
  const primary = await probe("--primary"), chrome = await probe("--chrome");
  plain("the dot", dot, ["absolute", "8px", "8px", "3px", "3px", "50%", primary, `${chrome} 0px 0px 0px 2px`]);
  // A popover anchored elsewhere stays when a newer update draws the bar again.
  await click("Add an entry"); await poll("the Add menu", () => exists(".popover .menu-item"));
  updateEvents["update-downloaded"]({ version: "1.4.0-beta.1" });
  await poll("the second question", () => updateAsks.length === 2); check.equal(updateAsks[1].message, "A new version of Vault is ready: 1.4.0 beta (build 1)");
  await poll("the state with the newer update", async () => (await evaluate("window.vault.state().then(state => state.update)")) === "1.4.0 beta (build 1)"); await wait(300);
  check.equal(await count(".popover .menu-item"), 5); await evaluate(escapeKey); await poll("the Add menu closed", async () => !(await exists(".popover")));
  await click("Menu, update available"); await poll("the menu", () => exists(".popover .menu-item"));
  plain("the menu with an update", await menuRows(), [["Account", ""], ["Generator", ""], ["Import", ""], ["Settings", ""], ["Update", "1.4.0 beta"], ["Lock", ""]]);
  plain("the menu with an update, rules and brass", await evaluate(`(() => { const update = document.querySelector(".popover .menu-item.brass"), normal = update.nextElementSibling, colour = node => getComputedStyle(node).color; return [document.querySelectorAll(".popover .rule").length, colour(update.querySelector(".name")), colour(update.querySelector("svg")), colour(normal.querySelector(".name")) !== colour(update.querySelector(".name"))]; })()`), [2, primary, primary, true]);
  await capture("update-menu-en");
  await evaluate(escapeKey); await poll("the menu closed", async () => !(await exists(".popover")));
  await setting({ language: "es" });
  plain("the title bar with an update, in Spanish", await titleTools(), [["Menú, actualización disponible", "", true]]);
  await click("Menú, actualización disponible"); await poll("the menu", () => exists(".popover .menu-item"));
  plain("the menu with an update, in Spanish", await menuRows(), [["Cuenta", ""], ["Generador", ""], ["Importar", ""], ["Ajustes", ""], ["Actualizar", "1.4.0 beta"], ["Bloquear", ""]]);
  await capture("update-menu-es");
  await evaluate(escapeKey); await poll("the menu closed", async () => !(await exists(".popover")));
  await setting({ language: "en" });
  // Update asks again before the locked menu's recovery and erase actions.
  await lockVault("Lock"); await showing("Vault is locked");
  plain("the title bar locked with an update", await titleTools(), [["Menu, update available", "", true]]);
  await click("Menu, update available"); await poll("the menu", () => exists(".popover .menu-item"));
  plain("the locked menu", await menuRows(), [["Update", "1.4.0 beta"], ["Recover", ""], ["Erase", ""]]);
  plain("the update is separated from the two locked actions", await evaluate(`[...document.querySelector(".popover .menu").children].map(row => row.classList.contains("rule") ? "rule" : row.querySelector(".name").textContent)`), ["Update", "rule", "Recover", "Erase"]);
  await pick("Update"); await poll("the question asked again", () => updateAsks.length === 3);
  check.deepEqual(updateInstalls, []); check.equal(await exists(".titlebar .tool.has-update"), true); // later: nothing installs and the dot stays
  await type("password", "half typed");
  await evaluate(`window.__lockedPassword = document.querySelector("#screen input[name=password]"); window.__lockedPassword.focus();`);
  updateEvents["update-downloaded"]({ version: "1.4.0-beta.2" });
  await poll("the newer update reached the locked window", () => updateAsks.length === 4);
  await frame();
  plain("drawing the bar again keeps the typed password and its focus", await evaluate(`(() => {
    const same = window.__lockedPassword === document.querySelector("#screen input[name=password]");
    delete window.__lockedPassword;
    return [same, document.activeElement.matches("#screen input[name=password]"), document.activeElement.value];
  })()`), [true, true, "half typed"]);
  await type("password", changed); await click("Unlock"); await listShown();

  say("another entry pressed while a save is on its way waits for it, and nothing asks to discard what is being saved");
  {
    await choose("Build server"); await click("Edit"); await set('input[name="title"]', "Build server 2");
    plain("no question while it saves", await evaluate(`(async () => {
      [...document.querySelectorAll("form.formpane button")].find(item => item.textContent.trim() === "Save").click();
      [...document.querySelectorAll(".erow")].find(row => row.querySelector(".rname").textContent === "Home Wi-Fi").click();
      await new Promise(done => setTimeout(done, 0)); return document.querySelector("#modal .dialog") === null; })()`), true);
    await poll("the other entry", async () => (await entryNow()) === "Home Wi-Fi"); await poll("the new title in the list", async () => (await rowsText()).some(row => row[0] === "Build server 2"));
    check.equal(await exists("#modal .dialog"), false); check.equal(Boolean(await rowOf("Build server 2")), true);
    const renamed = await rowOf("Build server 2"); await manager.entries.save({ ...renamed.entry, title: "Build server" }, renamed.version);
  }

  say("a passkey saved into a login shows as a field of it, and Edit can remove it");
  {
    const before = await rowOf("Northwind Mail");
    const saving = await manager.passkeys.create({ rpId: "northwind.example", rpName: "Northwind", userId: Buffer.from("nw-1").toString("base64url"), userName: loginName, displayName: "A. Rivera", exclude: [] });
    await showing("Save passkey", `northwind.example · ${loginName}`); await shoot("passkey-card", true);
    await set('.dialog.request input[name="password"]', changed); await click("Save", "document.querySelector('.dialog.request')");
    let saved; await poll("the passkey saved", async () => (saved = await manager.passkeys.wait(saving.id)).state !== "pending", 20000); plain("the passkey saved", saved.state, "done");
    const after = await rowOf("Northwind Mail"); plain("one passkey, no key shown", [after.entry.passkeys?.length, after.entry.passkeys?.[0]?.privateKey, after.version], [1, undefined, before.version + 1]);
    // The open login is drawn again with its passkey once the list comes back with a new version, as it does when the window gets the focus back.
    await choose("Northwind Mail"); await evaluate("window.dispatchEvent(new Event('focus'))");
    await poll("the passkey row", () => exists(".entry .frow.passkey")); await showing("Passkey"); await shoot("entry-passkey", true);
    await click("Edit"); await poll("the passkey row in the form", () => exists("form.formpane .passkey")); await shoot("edit-passkey", true);
    plain("the remove button names the passkey", await evaluate("document.querySelector('form.formpane .passkey button').getAttribute('aria-label')"), "Remove passkey");
    await evaluate("document.querySelector('form.formpane .passkey button').click()"); await poll("the passkey row gone from the form", async () => !(await exists("form.formpane .passkey")));
    await click("Save"); await poll("the entry again", async () => (await entryNow()) === "Northwind Mail"); await poll("the passkey row gone", async () => !(await exists(".entry .frow.passkey")));
    plain("the passkey removed", ((await rowOf("Northwind Mail")).entry.passkeys ?? []).length, 0);
  }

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
  if (process.env.VAULT_SMOKE !== "main") for (const part of Object.values(PARTS)) await part();
  console.log(`Vault app smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
}

// The parts of a full run that take processes of their own, each also a VAULT_SMOKE of its own. VAULT_SMOKE=main is all the rest, so main and these
// are the full run. .github/workflows/check.yml runs each as a job, and test/release.mjs fails when one is missing there.
const PARTS = {
  responsive: responsiveProcesses,
  reqwin: reqwinProcesses,
  polish: polishProcesses,
  heights: heightsProcess,
  unlock: unlockProcess,
};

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
// ---- hidden and shown take the same height (VAULT_SMOKE=heights) ----------------------------------------------------------------------------------------
// Every place with a Show control, in both languages and at three window sizes: its row and its card are as tall shown as hidden, to the pixel, and as tall
// hidden again; hidden, they are the same whatever the length of the value. A note is one line too.
async function heightsScenario({ core, startService, as }) {
  const { generateKeyPairSync } = require("node:crypto");
  const off = [], hiddenAs = new Map(), expect = (ok, what) => { checks++; if (!ok) off.push(what); };
  let offset = 0, reveals = 0; const found = [], problems = [];
  const SIZES = [[360, 336], [920, 640], [1600, 1000]], LANGS = ["en", "es"];
  const lines = n => Array.from({ length: n }, (_, i) => `line-${i + 1}-synthetic-value`).join("\n");
  const V = { short: "s3cr-Et9", long: "Xy7-".repeat(120), six: lines(6), many: lines(30) }, NOTES = { short: "one line", four: lines(4), five: lines(5), long: lines(30) };
  /** A note takes one line, whatever its length, and a press on its row copies all of it with its line breaks. */
  async function noteLine() {
    const value = `document.querySelector(".entry .frow:has(button[aria-pressed='true']) .value")`;
    for (const language of LANGS) {
      await relang(language); let first;
      for (const [vk, text] of Object.entries(NOTES)) {
        const e = core.newEntry("note"); e.title = `Line ${language} ${vk}`; e.note = text;
        await manager.entries.save(e, 0); await running.link.refresh(true); await openRow(e.title);
        const tag = `${language} note line (${vk})`, eyeCode = `document.querySelector(".entry .frow button[aria-pressed]")`;
        await eye(tag, eyeCode, ".frow", ".group"); offset += 61000;
        await evaluate(`(${eyeCode}).click()`); await poll(`${tag} shown`, async () => (await evaluate(`${value}?.textContent`)) === text); await frame();
        const at = await evaluate(`(() => { const node = ${value}, style = getComputedStyle(node); return { row: node.closest(".frow").getBoundingClientRect().height, line: node.clientHeight, cut: style.textOverflow, wrap: style.whiteSpace }; })()`);
        first ??= at.row; expect(at.row === first && at.line <= 21 && at.cut === "ellipsis" && at.wrap === "nowrap", `${tag}: ${JSON.stringify(at)}`);
        const writes = board.writes; await evaluate(`${value}.closest(".frow").querySelector(".label").click()`);
        await poll(`${tag}: the note copied`, async () => board.writes > writes, 8000).catch(() => undefined);
        expect(board.text === text, `${tag}: a press on the row did not copy the whole note`);
        await evaluate(`(${eyeCode}).click()`); await frame();
      }
    }
  }
  /** A value with line breaks keeps every one of them through the form: shown, typed into and saved. */
  async function lineBreaks() {
    const w = await relang("en"), own = randomUUID(), e = core.newEntry("key"); e.title = "Breaks"; e.fields.find(f => f.id === "key").value = V.six; e.fields.push({ id: own, name: "Own", secret: true, value: NOTES.five });
    await manager.entries.save(e, 0); await running.link.refresh(true); await openRow(e.title); await click(w.edit); await poll("the form", () => exists("form.formpane"));
    const eyes = `[...document.querySelectorAll("form.formpane .nrow button[aria-label=${JSON.stringify("Reveal").replace(/"/g, "'")}]")]`;
    for (let i = 0; i < 2; i++) { const before = await evaluate(`document.querySelectorAll("form.formpane textarea.narea.mono").length`); offset += 61000; await evaluate(`${eyes}[0].click()`); await poll("shown", async () => (await evaluate(`document.querySelectorAll("form.formpane textarea.narea.mono").length`)) > before, 8000).catch(() => undefined); }
    const shown = await evaluate(`[...document.querySelectorAll("form.formpane textarea.narea.mono")].map(area => area.value)`);
    expect(shown.length === 2 && shown[0] === V.six && shown[1] === NOTES.five, "the form shows a value without its line breaks");
    await evaluate(`[...document.querySelectorAll("form.formpane textarea.narea.mono")].forEach(area => { area.value += "\\nadded"; area.dispatchEvent(new Event("input", { bubbles: true })); })`);
    await click(w.save, `document.querySelector("form.formpane")`); await poll("saved", async () => !(await exists("form.formpane")), 8000).catch(() => undefined);
    const stored = (await rowOf(e.title)).entry.fields;
    expect(stored.find(f => f.id === "key").value === `${V.six}\nadded` && stored.find(f => f.id === own).value === `${NOTES.five}\nadded`, "saving lost a line break");
  }
  /** A value that is not secret keeps its line breaks too: edited in the same box, one line high, and stored byte for byte while nobody touches it. */
  async function plainBreaks() {
    const w = await relang("en"), own = randomUUID(), user = "first\r\nsecond\n", text = "\tone\r\n\r\n  two\rthree\n";
    const e = core.newEntry("login"); e.title = "Plain breaks"; e.fields = e.fields.filter(f => f.id !== "apps"); e.fields.find(f => f.id === "username").value = user; e.fields.find(f => f.id === "password").value = "synthetic";
    e.fields.push({ id: own, name: "Plain", secret: false, value: text }, { id: randomUUID(), name: "Flat", secret: false, value: "one line" });
    await manager.entries.save(e, 0); await running.link.refresh(true);
    const edit = async title => { await openRow(title); await click(w.edit); await poll("the form", () => exists("form.formpane")); await settleMotion(); };
    const save = async () => { await click(w.save, `document.querySelector("form.formpane")`); await poll("saved", async () => !(await exists("form.formpane")), 8000); };
    const kept = async title => Object.fromEntries((await rowOf(title)).entry.fields.map(f => [f.name || f.id, f.value]));
    await edit("Plain breaks");
    const boxes = await evaluate(`[...document.querySelectorAll("form.formpane textarea.narea.mono")].map(area => [area.name, area.value, area.closest(".nrow").getBoundingClientRect().height, area.classList.contains("masked")])`), flat = await evaluate(`[...document.querySelectorAll("form.formpane .nname")].find(node => node.value === "Flat").closest(".nrow").getBoundingClientRect().height`);
    plain("a plain value with line breaks is edited in a box as tall as one line", boxes, [["username", "first\nsecond\n", flat, false], ["field-value", "\tone\n\n  two\nthree\n", flat, false]]);
    plain("the form opens on its name", await evaluate(`document.activeElement.name`), "title");
    await set("form.formpane input[name=title]", "Plain breaks 2"); await save();
    let now = await kept("Plain breaks 2"); check.ok(now.username === user && now.Plain === text, "a value nobody touched was stored another way");
    await edit("Plain breaks 2"); await evaluate(`(() => { const area = document.querySelector("form.formpane textarea[name=field-value]"); area.value += "added"; area.dispatchEvent(new Event("input", { bubbles: true })); })()`); await save();
    now = await kept("Plain breaks 2"); check.ok(now.username === user && now.Plain === "\tone\n\n  two\nthree\nadded", "an edited value lost its line breaks");
  }
  /** A file that cannot be read is said to be that, not Vault out of reach. */
  async function unreadable() {
    const w = await relang("es"), e = core.newEntry("env"), folder = path.join(scratch, "not-a-file"); fs.mkdirSync(folder, { recursive: true }); e.title = "unreadable"; e.fields = [{ id: "A", name: "A", secret: true, value: "synthetic-value" }];
    await manager.entries.save(e, 0); await running.link.refresh(true); await openRow(e.title); await click(w.edit); await poll("the form", () => exists("form.formpane")); await settleMotion();
    for (const target of [path.join(scratch, "gone.bin"), folder]) {
      saved.attachment = target; await evaluate(`[...document.querySelectorAll("form.formpane .nchip")].find(chip => chip.textContent.trim() === ${JSON.stringify(w.fieldLabel("file"))}).click()`);
      await poll("the refusal", () => exists("form.formpane .notice.error")); plain("a file that cannot be read", await read("form.formpane .notice.error"), w.fileUnreadable); await evaluate(`document.querySelector("form.formpane .notice.error").remove()`);
    }
    await problemsClose();
  }
  /** The eye from the keyboard keeps the focus, and what is hidden cannot be copied, cut or dragged out; shown, a copy goes the protected way. No event here is the system's, so nothing reaches the person's clipboard. */
  async function formSecrets() {
    const w = await relang("en"), e = core.newEntry("key"); e.title = "Form secrets"; e.fields.find(f => f.id === "key").value = V.six; e.fields.push({ id: randomUUID(), name: "Own", secret: true, value: V.short }); e.note = NOTES.five;
    await manager.entries.save(e, 0); await running.link.refresh(true); await openRow(e.title); await click(w.edit); await poll("the form", () => exists("form.formpane")); await settleMotion(); offset += 61000;
    const row = name => `[...document.querySelectorAll("form.formpane .nrow")].find(node => node.querySelector("[name=${name}]"))`, pressed = name => evaluate(`${row(name)}.querySelector(".ib[aria-pressed]").getAttribute("aria-pressed")`);
    const fire = (name, kind) => evaluate(`(() => { const area = ${row(name)}.querySelector("[name=${name}]"); area.focus(); area.select(); const event = ${JSON.stringify(kind)} === "dragstart" ? new DragEvent("dragstart", { bubbles: true, cancelable: true }) : new ClipboardEvent(${JSON.stringify(kind)}, { bubbles: true, cancelable: true }); area.dispatchEvent(event); return event.defaultPrevented; })()`);
    for (const [name, value] of [["key", V.six], ["field-value", V.short], ["note", NOTES.five]]) {
      await focused(async () => {
        await evaluate(`${row(name)}.querySelector(".ib[aria-pressed]").focus()`);
        const onEye = () => evaluate(`document.activeElement === ${row(name)}.querySelector(".ib[aria-pressed]")`);
        await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " }); await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
        await poll(`${name} shown`, async () => (await pressed(name)) === "true"); plain(`${name}: Space on the eye leaves the focus on it`, [await onEye(), await evaluate(`${row(name)}.querySelector("[name=${name}]").value.length`)], [true, value.length]);
        await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " }); await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
        await poll(`${name} hidden again`, async () => (await pressed(name)) === "false"); plain(`${name}: and Space again hides it`, await onEye(), true);
      });
      board.text = "";
      for (const kind of ["copy", "cut", "dragstart"]) plain(`${name}: hidden, ${kind} takes nothing`, [await fire(name, kind), await evaluate(`${row(name)}.querySelector("[name=${name}]").value.length`)], [true, value.length]);
      await wait(200); check.ok(board.text === "", `${name}: a hidden value reached the clipboard`);
      await evaluate(`${row(name)}.querySelector(".ib[aria-pressed]").click()`); await poll(`${name} shown`, async () => (await pressed(name)) === "true");
      plain(`${name}: shown, the browser does not copy it itself`, await fire(name, "copy"), true); await poll("the copy", async () => board.text !== ""); check.ok(board.text === value, `${name}: the protected copy is not the value`);
      board.text = ""; await fire(name, "cut"); await poll("the cut", async () => board.text !== ""); check.ok(board.text === value && await evaluate(`${row(name)}.querySelector("[name=${name}]").value === ""`), `${name}: the cut`);
    }
    await problemsClose();
  }
  service = await startService({ home, now: () => Date.now() + offset, idleMs: 1e9, presenceMs: 1e12, seed: true }); manager = await as("vault-cli", "Vault CLI", "cosmic");
  const { createTour } = await import(pathToFileURL(path.join(root, "packages/app/dist/main/tour.js")).href); await createTour(app.getPath("userData")).dismiss();
  running = await launch(); app.emit("second-instance", {}, [], "");
  const heights = (nodeCode, cardCode) => evaluate(`(() => { const node = ${nodeCode}, card = ${cardCode}; const h = item => item && item.getClientRects().length ? Math.round(item.getBoundingClientRect().height * 100) / 100 : null; return [h(node), h(card)]; })()`);
  /** Measures one eye: `at` is the page code of its button, `row` and `card` of what may grow, taken from the button. Hidden first, then shown, at the three sizes. */
  async function eye(place, at, row, card, sizes = SIZES) {
    const rowCode = `(${at})?.closest(${JSON.stringify(row)})`, cardCode = `(${at})?.closest(${JSON.stringify(card)})`;
    const hidden = [], shown = [];
    const measure = async into => { for (const [w, h] of sizes) { await sizeWindow(w, h); await frame(); await frame(); into.push(await heights(rowCode, cardCode)); } await sizeWindow(920, 640); await frame(); };
    try {
      await measure(hidden); if (++reveals % 9 === 0) offset += 61000;
      await evaluate(`(${at}).click()`); await poll(`${place} shown`, () => evaluate(`(${at})?.getAttribute("aria-pressed") === "true"`), 8000); await frame();
      await measure(shown);
      if (!(await evaluate(`(${at})?.getAttribute("aria-pressed") === "true"`))) problems.push(`${place}: the value was hidden again while resizing`);
      await evaluate(`(${at}).click()`); await frame(); const again = []; await measure(again);
      sizes.forEach(([w, h], i) => note(place, `${w}x${h}`, hidden[i], shown[i], again[i]));
    } catch (error) { problems.push(`${place}: ${error.message}`); }
  }
  function note(place, size, hidden, shown, again) {
    found.push(place); const tell = pair => `${pair[0]} (card ${pair[1]})`;
    expect(hidden[0] === shown[0] && hidden[1] === shown[1], `${place} at ${size}: hidden ${tell(hidden)}, shown ${tell(shown)}`);
    if (again) expect(hidden[0] === again[0] && hidden[1] === again[1], `${place} at ${size}: hidden ${tell(hidden)}, hidden again ${tell(again)}`);
    // The same place with a value of another length: the row is as tall while it is hidden.
    const key = `${place.replace(/ \([^()]*\)$/, "")} at ${size}`, first = hiddenAs.get(key);
    if (first === undefined) hiddenAs.set(key, hidden[0]); else expect(first === hidden[0], `${key}: hidden it is ${first} for one value and ${hidden[0]} for ${place}`);
  }
  const EYES = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(`${scope} button[aria-pressed]`)})].filter(b => b.getAttribute("aria-label") === ${JSON.stringify(label)})`;
  const put = (selector, value) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return false; node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  const save = async entry => { try { await manager.entries.save(entry, 0); return true; } catch (error) { problems.push(`not saved ${entry.title}: ${error.code}`); return false; } };
  const relang = async language => { await setting({ language }); return words[language]; };
  {
    for (const language of LANGS) {
      const w = await relang(language).catch(() => words[language]);
      await click(w.createNew); await poll("create", () => exists("input[name=repeat]"));
      for (const [vk, v] of Object.entries({ short: V.short, long: V.long })) {
        await put("input[name=password]", v); await put("input[name=repeat]", v);
        await eye(`${language} create vault: master password (${vk})`, `${EYES("#screen", w.reveal)}[0] || ${EYES("#screen", w.hide)}[0]`, ".fg", "form, .centred, #screen > *");
      }
      await click(w.back); await poll("welcome", () => exists("#screen .choices"));
    }
  }
  await manager.create(password); await manager.settings.set(settings, { masterPassword: password }).catch(() => manager.settings.set(settings));
  await running.link.refresh(true); if (!(await evaluate("!!document.querySelector('.main .search input')"))) { await evaluate("window.vault.finishSetup && window.vault.finishSetup()"); await running.link.refresh(true); }
  await listShown();
  const entries = [];
  const make = async (kind, vk) => {
    const e = core.newEntry(kind); e.title = `${kind} ${vk}`; const v = V[vk], one = v;
    for (const f of e.fields) f.value = f.secret ? (f.id === "number" || f.id === "securityCode" || f.id === "pin" ? (vk === "short" ? "4111" : "4".repeat(vk === "long" ? 300 : 19)) : one) : f.id === "expiry" ? "2030-01" : f.id === "website" ? "https://example.test/" : f.id === "apps" ? "" : "synthetic";
    if (kind !== "apikey") e.fields = e.fields.filter(f => f.id !== "apps");
    if (kind === "env") e.fields = [{ id: "TOKEN", name: "TOKEN", secret: true, value: v }, { id: "OTHER", name: "OTHER", secret: true, value: "x" }];
    else if (kind !== "signing" && kind !== "ssh") e.fields.push({ id: randomUUID(), name: "Own", secret: true, value: v });
    if (kind === "apikey") e.fields = [{ id: "key", name: "Key", secret: true, value: v }, { id: "apps", name: "", secret: false, value: "" }];
    e.note = v; if (kind === "login" || kind === "key") e.totp = "JBSWY3DPEHPK3PXP";
    if (await save(e)) entries.push({ kind, vk, title: e.title });
  };
  for (const kind of ["login", "card", "note", "key", "env", "apikey"]) for (const vk of Object.keys(V)) await make(kind, vk);
  {
    for (const [vk, pem] of [["ed25519", generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" })], ["rsa4096", generateKeyPairSync("rsa", { modulusLength: 4096 }).privateKey.export({ type: "pkcs8", format: "pem" })]]) {
      try {
        const key = await manager.sshKey({ privateKey: pem }), e = core.newEntry("ssh"); e.title = `ssh ${vk}`;
        e.fields.find(f => f.id === "privateKey").value = key.privateKey; e.note = V.six; await manager.entries.save(e, 0, { masterPassword: password }); entries.push({ kind: "ssh", vk, title: e.title });
      } catch (error) { problems.push(`ssh ${vk} not saved: ${error.code ?? error.message}`); }
    }
    try {
      const w = words[settings.language], maker = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code", { masterPassword: password }); await maker.signing.create("signing key"); await poll("the signing card", () => exists(".dialog.request"));
      if (!(await exists(".dialog.request input[name=password]"))) await click(w.usePassword, dialog).catch(() => undefined);
      if (await exists(".dialog.request input[name=password]")) await type("password", password, dialog); await evaluate(`[...document.querySelectorAll(".dialog.request .btn.primary")].at(-1).click()`); await poll("the card gone", async () => !(await exists(".dialog.request")), 20000);
      entries.push({ kind: "signing", vk: "made", title: "signing key" });
    } catch (error) { problems.push(`signing not made: ${error.code ?? error.message}`); }
  }
  await running.link.refresh(true); await wait(500);
  const openRow = async title => { await sizeWindow(920, 640); if (await exists("form.formpane")) await problemsClose(); await choose(title); await settleMotion(); };
  async function problemsClose() { const w = words[settings.language]; await click(w.cancel, "document.querySelector('form.formpane')").catch(() => click(w.cancel)); await wait(200); if (await exists(".dialog")) await click(w.discard, dialog); await poll("the form closed", async () => !(await exists("form.formpane"))); }
  for (const language of LANGS) {
    const w = await relang(language);
    for (const item of entries) {
      {
        try {
          await openRow(item.title);
          const labels = await evaluate(`${EYES(".entry", w.reveal)}.map(b => b.closest(".frow").querySelector(".label").textContent)`);
          for (let i = 0; i < labels.length; i++) {
            const at = `[...document.querySelectorAll(".entry .frow")].filter(r => r.querySelector("button[aria-pressed]"))[${i}]?.querySelector("button[aria-pressed]")`;
            await eye(`${language} open ${item.kind} / ${labels[i]} (${item.vk})`, at, ".frow", ".group");
          }
        } catch (error) { problems.push(`${language} open ${item.title}: ${error.message}`); }
      }
      {
        try {
          await openRow(item.title); await click(w.edit); await poll("the form", () => exists("form.formpane")); await settleMotion();
          const names = await evaluate(`${EYES("form.formpane", w.reveal)}.map(b => { const r = b.closest(".nrow"); return r.querySelector("label.nlabel")?.textContent ?? r.querySelector(".nname")?.value ?? "?"; })`);
          for (let i = 0; i < names.length; i++) {
            const at = `[...document.querySelectorAll("form.formpane .nrow")].filter(r => r.querySelector("button[aria-pressed] , button.ib[aria-pressed]"))[${i}]?.querySelector("button[aria-pressed]")`;
            await eye(`${language} edit ${item.kind} / ${names[i]} (${item.vk})`, at, ".nrow", ".ngroup");
          }
          await problemsClose();
        } catch (error) { problems.push(`${language} edit ${item.title}: ${error.message}`); if (await exists("form.formpane")) await problemsClose().catch(() => undefined); }
      }
    }
    {
      for (const kind of ["card", "note", "key", "env"]) for (const vk of ["short", "six", "many", "long"]) {
        try {
          await sizeWindow(920, 640); await click(w.addEntry); if (!(await pickNow(w.kindName(kind)))) { await evaluate("document.body.click()"); await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`); problems.push(`new ${kind}: not offered in the menu`); continue; }
          await poll("the form", () => exists("form.formpane")); await settleMotion();
          // Every row a chip can add: a one-time code key and a value of the person's own have an eye too.
          await evaluate(`[...document.querySelectorAll("form.formpane .nchip")].forEach(chip => { if (!chip.hidden && !chip.disabled && !chip.querySelector("input")) chip.click(); })`);
          const count = await evaluate(`document.querySelectorAll("form.formpane .nrow").length`);
          for (let i = 0; i < count; i++) {
            const has = await evaluate(`(() => { const r = document.querySelectorAll("form.formpane .nrow")[${i}]; const input = r.querySelector("input[type=password]"); if (!input) return false; input.setAttribute("data-heights", "${i}"); return r.querySelector("label.nlabel")?.textContent ?? "value"; })()`);
            if (!has) continue;
            const value = V[vk];
            if (value.includes("\n")) await pasteInto(`[data-heights="${i}"]`, value);
            await evaluate(`(() => { const r = document.querySelectorAll("form.formpane .nrow")[${i}]; const c = r.querySelector("input[data-heights]"); if (c && !${JSON.stringify(value.includes("\n"))}) { c.value = ${JSON.stringify(value)}; c.dispatchEvent(new Event("input", { bubbles: true })); } })()`);
            await frame();
            await eye(`${language} new ${kind} / ${has} (${vk})`, `document.querySelectorAll("form.formpane .nrow")[${i}].querySelector("button[aria-pressed]")`, ".nrow", ".ngroup");
          }
          await problemsClose();
        } catch (error) { problems.push(`${language} new ${kind} ${vk}: ${error.message}`); if (await exists("form.formpane")) await problemsClose().catch(() => undefined); }
      }
    }
    {
      const pems = { ed25519: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }), rsa4096: generateKeyPairSync("rsa", { modulusLength: 4096 }).privateKey.export({ type: "pkcs8", format: "pem" }), "one long line": "Ab1+".repeat(500), "six lines": V.six, "many lines": V.many };
      for (const [vk, pem] of Object.entries(pems)) {
        try {
          await sizeWindow(920, 640); await click(w.addEntry); await pick(w.kindName("ssh")); await poll("the form", () => exists("form.formpane"));
          await press("form.formpane .napp", w.import); board.text = pem; await click(w.sshPaste); await poll("the key", () => evaluate(`!!document.querySelector("form.formpane .nkeyline")`)); await settleMotion();
          await eye(`${language} new ssh / import box (${vk})`, `document.querySelector('form.formpane button[name="ssh-show"]')`, ".nrow", ".ngroup");
          await problemsClose();
        } catch (error) { problems.push(`${language} ssh import ${vk}: ${error.message}`); if (await exists("form.formpane")) await problemsClose().catch(() => undefined); }
      }
    }
    {
      const agent = await as(`agent-${language}`, "Synthetic agent", "agent"); await manager.apps.allow(`agent-${language}`, { masterPassword: password }).catch(() => manager.apps.allow(`agent-${language}`));
      for (const [kind, fields] of [["apikey", ["Token"]], ["env", ["A", "B", "C", "D", "E"]], ["login", ["username", "password"]]]) {
        try {
          const ticket = await agent.ask.request({ kind, name: `Asked ${kind}`, fields }); await poll("the card", () => exists(".dialog.request .askform")); await settleMotion();
          for (const vk of ["short", "long"]) {
            await evaluate(`document.querySelectorAll(".dialog.request .askform input").forEach(c => { c.value = ${JSON.stringify(V[vk])}; c.dispatchEvent(new Event("input", { bubbles: true })); })`);
            await eye(`${language} request card ${kind} (${vk})`, `[...document.querySelectorAll(".dialog.request .askform button[aria-pressed]")][0]`, ".fg", ".dialog");
          }
          await manager.prompts.dismiss(ticket.id).catch(() => undefined); await click(w.cancel, dialog).catch(() => undefined); await poll("the card gone", async () => !(await exists(".dialog.request")));
        } catch (error) { problems.push(`${language} card ${kind}: ${error.message}`); }
      }
    }
    {
      const dialogEye = (scope, i) => `[...document.querySelectorAll(${JSON.stringify(`${scope} .input button[aria-pressed]`)})][${i}]`;
      const each = async (tag, scope, card) => {
        const count = await evaluate(`document.querySelectorAll(${JSON.stringify(`${scope} .input button[aria-pressed]`)}).length`);
        if (!count) problems.push(`${tag}: no eye found`);
        for (let i = 0; i < count; i++) for (const vk of ["short", "long"]) {
          await evaluate(`document.querySelectorAll(${JSON.stringify(`${scope} .input input`)}).forEach(c => { c.value = ${JSON.stringify(V[vk])}; })`);
          await eye(`${language} ${tag} / ${await evaluate(`${dialogEye(scope, i)}.closest(".fg").querySelector(".label")?.textContent ?? "password"`)} (${vk})`, dialogEye(scope, i), ".fg", card);
        }
      };
      const toList = async () => { if (await exists(".dialog")) await click(w.cancel, dialog).catch(() => undefined); if (await exists(".settings-scroll")) await click(w.backToList); await listShown(); };
      try {
        await openSettings(w); await openSettingsAnchor("security").catch(() => undefined);
        await click(w.passwordChangeAction, `document.querySelector("#settings-security")`); await poll("the dialog", () => exists(".dialog input[name=current]")); await settleMotion();
        await each("change master password", ".dialog", ".dialog"); await click(w.cancel, dialog); await poll("closed", async () => !(await exists(".dialog")));
        await openSettingsAnchor("data").catch(() => undefined); await click(w.restoreIntoAction, `document.querySelector("#settings-data")`); await poll("restore", () => exists(".dialog input[name=backup-password]")); await settleMotion();
        await each("restore into", ".dialog", ".dialog"); await click(w.cancel, dialog); await poll("closed", async () => !(await exists(".dialog")));
        await click(w.exportAction, "document.querySelector('#settings-data')"); await poll("export", () => exists("input[name=export-master]")); await settleMotion();
        await each("export", "#screen", "form, #screen > *"); await click(w.back).catch(() => click(w.backToList)); await toList();
      } catch (error) { problems.push(`${language} settings screens: ${error.message}`); await toList().catch(() => undefined); }
      try {
        await manager.lock(); await running.link.refresh(true); await poll("locked", () => exists("#screen input[name=password]")); await settleMotion();
        await each("locked screen", "#screen", "form, #screen > *"); await manager.unlock(password); await running.link.refresh(true); await listShown();
      } catch (error) { problems.push(`${language} locked: ${error.message}`); }
    }
    {
      try {
        const vaultLogin = (title, site, user, secret) => { const next = core.newEntry("login"); next.title = title; next.fields.find(f => f.id === "website").value = site; next.fields.find(f => f.id === "username").value = user; next.fields.find(f => f.id === "password").value = secret; return next; };
        const kinds = { short: ["pa-old", "pa-new"], long: ["o".repeat(400), "n".repeat(400)], "six lines": [lines(6), `${lines(6)}-new`] };
        for (const [vk, [old, next]] of Object.entries(kinds)) {
          const title = `Imp ${language} ${vk}`, site = `https://${vk.replace(/ /g, "")}-${language}.example.test`;
          offset += 2000; await manager.unlock(password).catch(() => undefined); await manager.entries.save(vaultLogin(title, site, "u", old), 0);
          saved.importFile = path.join(scratch, `imp-${language}-${vk.replace(/ /g, "")}.csv`);
          fs.writeFileSync(saved.importFile, `name,url,username,password\r\n"${title}","${site}","u","${next}"\r\n`);
          await running.link.refresh(true); await sizeWindow(920, 640);
          await openSettings(w); await openSettingsAnchor("data").catch(() => undefined); await click(w.import, `document.querySelector("#settings-data")`); await showing(w.importTitle);
          if (await exists(".syncstep .actions") && !(await exists(".dropzone"))) await evaluate(`[...document.querySelectorAll(".syncstep .actions button")].find(b => b.textContent.trim() === ${JSON.stringify(w.importAgain)})?.click()`);
          await click(`${w.importFileLabel}: ${w.importDrop}`); await showing(path.basename(saved.importFile)); await click(w.continue); await showing(w.importSummaryTitle); await click(w.importReview); await poll("the conflict", () => exists(".sides .sline")); await settleMotion();
          const hidden = [], shown = [];
          const measure = async into => { for (const [wd, h] of SIZES) { await sizeWindow(wd, h); await frame(); await frame(); into.push(await evaluate(`(() => { const h = n => n ? Math.round(n.getBoundingClientRect().height * 100) / 100 : null; const row = [...document.querySelectorAll(".sides .sline")].find(n => n.querySelector(".value.mono")); return [h(row), h(document.querySelector(".sides"))]; })()`)); } await sizeWindow(920, 640); await frame(); };
          await measure(hidden); await evaluate(`document.querySelector(".syncstep .head .checkbox input").click()`); await poll("shown", () => evaluate(`document.querySelector(".sides")?.textContent.includes(${JSON.stringify(next.slice(0, 6))})`), 8000); await frame(); await measure(shown);
          SIZES.forEach(([wd, h], i) => note(`${language} import conflict / password (${vk})`, `${wd}x${h}`, hidden[i], shown[i]));
          for (let i = 0; i < 3 && !(await exists(".main .search input")); i++) { await click(w.backToList).catch(() => undefined); await wait(400); } await listShown();
        }
      } catch (error) { console.log(error.stack); problems.push(`${language} import: ${error.message}`); }
    }
  }
  await noteLine();
  await lineBreaks();
  await plainBreaks();
  await unreadable();
  await formSecrets();
  plain("every Show control was reached", problems, []);
  plain("every place is as tall hidden as shown", off, []);
  console.log(`Vault heights smoke: ${checks} checks passed, ${new Set(found).size} places measured.`);
  await running.stop(); await manager.close(); await service.shutdown();
}
/** The full run takes the heights in a process of their own, with their own vault, and counts their checks. */
async function heightsProcess() {
  say("hidden and shown take the same height, in a run of its own");
  const child = spawn(process.execPath, [__filename], { env: { ...process.env, VAULT_SMOKE: "heights" }, stdio: ["ignore", "pipe", "pipe"] });
  let said = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { said += chunk; process.stdout.write(chunk); });
  const code = await new Promise(done => child.once("close", done)); plain("the heights run", code, 0);
  checks += Number(/Vault heights smoke: (\d+) checks/.exec(said)?.[1] ?? 0);
}
// ---- the locked screen as the dial of a safe (VAULT_SMOKE=unlock, run on its own, in both languages, dark) -----------------------------------
/** Six window sizes: the field in its place over the dial with nothing clipped, what typing, a refusal and the opening do, and that nothing runs at rest. */
async function unlockScenario({ core, startService, as }) {
  settings = { ...settings, theme: "dark" };
  service = await startService({ home, presenceMs: 1e12, idleMs: 1e12, seed: true }); manager = await as("vault-cli", "Vault CLI", "cosmic");
  running = await launch(); app.emit("second-instance", {}, [], "");
  await manager.create(password); await running.link.refresh(true); await evaluate("window.vault.finishSetup()"); await running.link.refresh(true); await listShown();
  // The longest name and reason an app can send.
  const name = "Field Notes with a very long registered application name ".repeat(3).slice(0, 80).trim(), reason = "Publishing the release notes of the next version to everyone who asked for them. ".repeat(4).slice(0, 120).trim();
  const asker = await as("field-notes", name); await manager.apps.allow("field-notes");
  const sizes = [[360, 336], [480, 640], [504, 640], [564, 640], [920, 640], [1280, 800], [1920, 1080]];
  const lockNow = async () => { await manager.lock(); await running.link.refresh(true); await poll("locked", () => exists("#screen .dialview input")); await settleMotion(); };
  const open = async () => { await manager.unlock(password); await running.link.refresh(true); await listShown(); };
  const turns = () => evaluate(`[...document.querySelectorAll(".dial .ring")].map(ring => ring.style.transform)`);
  const lit = () => count(".dial .tick.lit");
  const running_ = () => evaluate(`document.getAnimations().filter(run => run.playState === "running" && document.querySelector(".dialview")?.contains(run.effect?.target)).length`);
  const press = async keys => { await focused(async () => { for (const keyCode of keys) { for (const type of keyCode === "Enter" ? ["rawKeyDown", "char", "keyUp"] : ["rawKeyDown", "keyUp"]) page().sendInputEvent({ type, keyCode: type === "char" ? "\r" : keyCode }); await frame(); } }); };
  const where = () => evaluate(`(() => { const view = document.querySelector(".dialview").getBoundingClientRect(), scroll = document.querySelector(".dialscroll"), box = document.querySelector(".dialcard .input, .dialcard h1:not(.sr)").getBoundingClientRect(), dial = document.querySelector(".dial").getBoundingClientRect(), pointer = document.querySelector(".pointer").getBoundingClientRect();
    return { field: Math.round(box.top - view.top - view.height / 2), middle: Math.round(box.left + box.width / 2 - view.left - view.width / 2), dial: [Math.round(dial.left + dial.width / 2 - view.left - view.width / 2), Math.round(dial.top + dial.height / 2 - view.top - view.height / 2), Math.round(dial.width)], pointer: Math.round(pointer.top - view.top), height: view.height, scrolls: scroll.scrollHeight > scroll.clientHeight, sideways: scroll.scrollWidth > scroll.clientWidth,
      cut: [...document.querySelectorAll(".dialcard p, .dialcard .btn span, .dialcard .notice span")].filter(node => node.scrollWidth > node.clientWidth + 1).length }; })()`);
  const layout = async (tag, placed = true) => {
    for (const [width, height] of sizes) {
      await sizeWindow(width, height); await frame(); await settleMotion();
      const at = await where(), name = `${tag} ${width}x${height}`, scale = Math.round(Math.min(1.4, Math.max(1, at.height / 604)) * 720);
      plain(`${name}: the dial is centred and scaled, the pointer at the top`, [...at.dial, at.pointer], [0, 0, scale, 6]);
      plain(`${name}: nothing cut or sideways`, [at.middle, at.sideways, at.cut], [0, false, 0]);
      if (placed && !at.scrolls) plain(`${name}: the field keeps its place above the middle`, at.field, -20);
      await fits(`unlock-${name}`);
      if (at.scrolls) { await evaluate(`document.querySelector(".dialscroll").scrollTop = 1e6`); await frame(); plain(`${name}: the last control can be scrolled to`, await evaluate(`(() => { const all = document.querySelectorAll(".dialcard button"), box = all[all.length - 1].getBoundingClientRect(); return box.bottom <= innerHeight && box.top >= 36; })()`), true); await evaluate(`document.querySelector(".dialscroll").scrollTop = 0`); }
      await capture(`unlock-${name.replaceAll(" ", "-")}`);
    }
    await sizeWindow(920, 640);
  };
  for (const language of ["en", "es"]) {
    const w = words[language]; await setting({ language }); await listShown();
    say(`the locked screen (${language}): at rest, typing, a wrong password`);
    await lockNow();
    plain("locked with the window in view or still, nothing is left running", await running_(), 0);
    plain("the field has the keyboard", await evaluate(`document.activeElement.name`), "password");
    plain("the title is there for screen readers", await read(".dialcard h1.sr"), w.lockedTitle);
    plain("what is drawn behind is hidden from them", await count(".dialview > :is(.dial, .pointer, .beam)[aria-hidden=true]"), 3);
    await layout(`${language} rest`);
    // Keyboard order, and Enter on an empty field.
    const order = []; for (let i = 0; i < 2; i++) { await press(["Tab"]); order.push(await evaluate(`document.activeElement.getAttribute("aria-label")`)); }
    plain("field, eye, unlock", order, [w.reveal, w.unlock]);
    await evaluate(`document.querySelector(".dialcard input").focus()`); await press(["Enter"]); await wait(300);
    plain("Enter on an empty field stays", [await exists(".dialcard .notice"), await evaluate(`document.activeElement.name`)], [false, "password"]);
    const rest = await turns();
    await type("password", "abc"); await settleMotion(); const three = await turns();
    check.ok(three.every((turn, i) => turn !== rest[i])); plain("five marks for each character", await lit(), 15);
    await type("password", "x".repeat(128)); await settleMotion(); plain("128 characters light every mark", await lit(), 120);
    await evaluate(`document.querySelector('.dialcard .ib').click()`); plain("the eye shows what was typed", await evaluate(`document.querySelector(".dialcard input").type`), "text");
    await layout(`${language} 128 characters`);
    await evaluate(`document.querySelector('.dialcard .ib').click()`);
    await type("password", ""); plain("clearing puts out the marks", await lit(), 0);
    await type("password", wrong); await click(w.unlock); await showing(w.lockedError);
    plain("the refusal reddens the ring and keeps the keyboard", [await exists(".dial.wrong"), await exists(".dialcard .input.error"), await evaluate(`document.activeElement.name`)], [true, true, "password"]);
    await layout(`${language} wrong password`);
    await type("password", "a"); plain("typing again ends it", [await exists(".dial.wrong"), await exists(".dialcard .input.error")], [false, false]);
    await wait(2500);

    say(`an app asks (${language}), with the longest name and reason, and Windows Hello`);
    const ticket = await asker.prompts.unlock(reason); await showing(w.lockedAsks(name, "field-notes"), w.lockedReason(reason));
    await layout(`${language} asked`, false);
    await click(w.cancel); await poll("the request gone", async () => !(await exists(".dialcard .asking"))); plain("cancelled", (await asker.prompts.wait(ticket.id)).state, "cancelled");
    await open(); await manager.hello.enable(password); await running.link.refresh(true); await lockNow();
    plain("Windows Hello is offered", await evaluate(`[...document.querySelectorAll(".dialcard button")].map(node => node.getAttribute("aria-label") || node.textContent)`), [w.reveal, w.unlock, w.hello]);
    await layout(`${language} Windows Hello offered`);
    const both = await asker.prompts.unlock(reason); await showing(w.lockedAsks(name, "field-notes"));
    await layout(`${language} asked with Windows Hello`, false);
    await click(w.cancel); await poll("the request gone", async () => !(await exists(".dialcard .asking")));
    hello.delay = 8000; await click(w.hello); await showing(w.helloTitle, w.helloBody);
    plain("the wait is the same screen going on", await count(".dialview .keyhole, .dialview > .dial"), 2);
    await layout(`${language} waiting for Windows Hello`, false);
    await click(w.cancel); await showing(w.lockedTitle); hello.delay = 0; await poll("the late answer opens it", () => exists(".main .search input"), 20000);

    say(`a request comes and goes while the person types (${language})`);
    await lockNow(); await type("password", "synthetic half"); await evaluate(`document.querySelector(".dialcard .ib").click()`); await evaluate(`document.querySelector(".dialcard input").setSelectionRange(3, 5)`); await settleMotion();
    const typing = () => evaluate(`(() => { const input = document.querySelector(".dialcard input"); return [input.value, input.type, input.selectionStart, input.selectionEnd, document.activeElement === input, document.querySelectorAll(".dial .tick.lit").length, ...[...document.querySelectorAll(".dial .ring")].map(ring => ring.style.transform)]; })()`);
    const kept = await typing(); plain("typed and shown", kept.slice(0, 6), ["synthetic half", "text", 3, 5, true, 70]);
    let asking = await asker.prompts.unlock(reason); await showing(w.lockedAsks(name, "field-notes")); plain("a request that arrives keeps what is typed", await typing(), kept);
    plain("in its place under the field, with Cancel last", await evaluate(`[...document.querySelector(".dialcard").children].slice(-3).map(node => node.className.replace(/^btn /, "") + (node.matches("button") ? ":" + node.textContent : ""))`), ["asking", `quiet:${w.hello}`, `quiet:${w.cancel}`]);
    await manager.prompts.dismiss(asking.id); await poll("the request gone", async () => !(await exists(".dialcard .asking"))); plain("one that goes too", await typing(), kept);
    await wait(2500);
    // A refusal said just before it arrives stays, and Cancel gives the keyboard back to the field.
    await type("password", wrong); await click(w.unlock); await showing(w.lockedError); asking = await asker.prompts.unlock(reason); await showing(w.lockedAsks(name, "field-notes"));
    plain("the refusal stays", [await exists(".dial.wrong"), await exists(".dialcard .input.error"), (await text()).includes(w.lockedError)], [true, true, true]);
    await evaluate(`[...document.querySelectorAll(".dialcard .btn")].at(-1).focus()`); await click(w.cancel); await poll("the request gone", async () => !(await exists(".dialcard .asking"))); plain("the field has the keyboard again", await evaluate(`document.activeElement.name`), "password");
    // Opening it starts the count of wrong passwords again.
    await wait(2500); await open(); await lockNow();

    say(`Windows Hello refused, and not there (${language})`);
    const verify = answers["hello-verify"];
    try {
      for (const [result, words2, offered] of [["Canceled", w.helloFailed, true], ...language === "es" ? [["", w.helloUnavailable, false]] : []]) {
        answers["hello-verify"] = async () => { if (!result) throw new Error("no helper"); return `${JSON.stringify({ result })}\n`; };
        await click(w.hello); await showing(words2); await settleMotion();
        plain(`Windows Hello ${result || "missing"}: said under the field, which has the keyboard`, [await evaluate(`document.activeElement.name`), await evaluate(`[...document.querySelectorAll(".dialcard .btn")].map(node => node.textContent)`)], ["password", offered ? [w.hello] : []]);
        await layout(`${language} Windows Hello ${result ? "refused" : "missing"}`);
        // Once it is missing it is not offered again while the app runs, so that comes last. The note goes with the next try, and what that try answers is not taken away with it.
        await type("password", wrong); await click(w.unlock); await showing(w.lockedError); await wait(300);
        plain(`Windows Hello ${result || "missing"}: a wrong password after it is said, kept and selected`, [(await text()).includes(w.lockedError), (await text()).includes(words2), await exists(".dial.wrong"), await evaluate(`document.querySelector(".dialcard input").value.length`)], [true, false, true, wrong.length]);
        await wait(2500); await open(); await lockNow();
      }
    } finally { answers["hello-verify"] = verify; }

    say(`a paste and a held key (${language})`);
    await focused(async () => {
      await page().debugger.sendCommand("Input.insertText", { text: "p".repeat(128) }); await frame(); plain("a paste of 128 characters is one turn", [await lit(), await running_()], [120, 3]);
      await settleMotion(); await type("password", ""); await settleMotion();
      for (let n = 0; n < 40; n++) await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, text: "a", autoRepeat: n > 0 });
      await page().debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
      check.ok(await running_() <= 3, "a held key queues movements"); plain("a held key types on", [await evaluate(`document.querySelector(".dialcard input").value.length`), await lit()], [40, 120]);
    });
    await settleMotion(); plain("and nothing is left running", await running_(), 0);
    await open();

    say(`the opening (${language}), and a lock with the window in view`);
    await lockNow(); await type("password", password);
    await evaluate(`(() => { window.__opening = {}; new MutationObserver(() => { const seen = window.__opening, view = document.querySelector(".dialview.opening"); if (view) { seen.from ??= performance.now(); seen.under ||= !!document.querySelector(".main"); } else if (seen.from && !seen.to) seen.to = performance.now(); }).observe(document.getElementById("screen"), { subtree: true, childList: true, attributes: true }); })()`);
    await click(w.unlock); await listShown();
    const opening = await evaluate(`({ ms: window.__opening.to - window.__opening.from, under: !!window.__opening.under })`);
    check.ok(opening.ms >= 400 && opening.ms <= 700, `the opening took ${opening.ms} ms`); plain("nothing of the vault under or over it", opening.under, false);
    await manager.lock(); await running.link.refresh(true);
    await poll("the rings turning to rest", async () => (await running_()) === 3, 2000, 10);
    await settleMotion(); plain("then nothing runs", await running_(), 0);
    plain("at rest again", await turns(), ["rotate(24deg)", "rotate(-52deg)", "rotate(97deg)"]);
    // A key during the opening ends it at once.
    await type("password", password); await click(w.unlock); await poll("opening", () => exists(".dialview.opening"), 30000, 10);
    const from = Date.now(); await press(["Shift"]); await listShown(); check.ok(Date.now() - from < 450, `the key left ${Date.now() - from} ms`);
    // A lock during the opening leaves a locked screen that works.
    await lockNow(); await type("password", password); await click(w.unlock); await poll("opening", () => exists(".dialview.opening"), 30000, 10);
    await manager.lock(); await running.link.refresh(true); await poll("locked again", () => exists(".dialview:not(.opening) input"), 4000);
    await wait(800); plain("it stays locked, with the keyboard in the field", [await exists(".main"), await evaluate(`document.activeElement.name`)], [false, "password"]);
    // The window changes size during the opening. The page itself notes where the dial is, since the opening is short.
    await lockNow(); await type("password", password);
    await evaluate(`(() => { window.__midway = null; addEventListener("resize", () => requestAnimationFrame(() => { const view = document.querySelector(".dialview.opening")?.getBoundingClientRect(), dial = document.querySelector(".dial")?.getBoundingClientRect(); if (view && dial) window.__midway = [innerWidth, Math.round(dial.left + dial.width / 2 - view.left - view.width / 2), Math.round(dial.top + dial.height / 2 - view.top - view.height / 2)]; }), { once: true }); })()`);
    await click(w.unlock); await poll("opening", () => exists(".dialview.opening"), 30000, 5); running.window.setContentSize(480, 640); await listShown();
    plain("a new size during the opening keeps the dial in the middle", await evaluate("window.__midway"), [480, 0, 0]); await sizeWindow(920, 640);
    // Less motion: colours only, and no wait.
    await devtools("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await manager.unlock(password); await running.link.refresh(true); await listShown(); await lockNow();
    const still = await turns(); await type("password", "abc"); plain("with less motion the rings stay", [await turns(), await lit(), await running_()], [still, 15, 0]);
    await devtools("Emulation.setEmulatedMedia", { features: [] }); page().debugger.detach();
    await open(); await manager.hello.disable(); await running.link.refresh(true);
  }
  say("a card over the locked screen: nothing opens under it, and it answers at once");
  { const w = words.es, agent = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code", { masterPassword: password });
    const ask = await agent.ask.request({ kind: "apikey", name: "Synthetic card", note: "Synthetic.", fields: ["Token"] }); await poll("the card", () => exists(".askform input")); await type("Token", "synthetic-token");
    await manager.lock(); await running.link.refresh(true); await poll("the card over the locked screen", async () => await exists("#screen .dialview") && await exists(".askform input"));
    await evaluate(`(() => { window.__opened = false; new MutationObserver(() => { window.__opened ||= !!document.querySelector(".dialview.opening"); }).observe(document.getElementById("screen"), { subtree: true, childList: true, attributes: true }); })()`);
    await manager.unlock(password); await running.link.refresh(true); await click(w.save, 'document.querySelector(".dialog.request")'); await poll("the card gone", async () => !(await exists(".dialog.request")), 5000);
    plain("nothing opened under the card, and one press saved it", [await evaluate("window.__opened"), (await agent.ask.wait(ask.id)).saved], [false, true]); await listShown(); }
  say("the service goes away during the opening");
  { const w = words.es; await lockNow(); await type("password", password); await click(w.unlock); await poll("opening", () => exists(".dialview.opening"), 30000, 10);
    await service.shutdown(); await poll("Vault out of reach, with neither the list nor the opening left", async () => !(await exists(".main")) && !(await exists(".dialview")), 60000); check.equal(running.link.snapshot().phase, "unavailable");
    service = await startService({ home, presenceMs: 1e12, idleMs: 1e12, seed: true }); running.link.retry(); await poll("the locked screen again", () => exists(".dialview:not(.opening) input"), 60000);
    plain("and the field has the keyboard", await evaluate(`document.activeElement.name`), "password"); }
  console.log(`Vault unlock smoke: ${checks} checks passed, ${shots} screenshots in ${path.relative(root, screens)}.`);
  await running.stop(); await manager.close().catch(() => undefined); await service.shutdown();
}

/** The full run takes the locked screen in a process of its own, and counts its checks. */
async function unlockProcess() {
  say("the locked screen, in a run of its own");
  const child = spawn(process.execPath, [__filename], { env: { ...process.env, VAULT_SMOKE: "unlock" }, stdio: ["ignore", "pipe", "pipe"] });
  let said = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { said += chunk; process.stdout.write(chunk); });
  const code = await new Promise(done => child.once("close", done)); plain("the locked screen's run", code, 0);
  checks += Number(/Vault unlock smoke: (\d+) checks/.exec(said)?.[1] ?? 0);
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
