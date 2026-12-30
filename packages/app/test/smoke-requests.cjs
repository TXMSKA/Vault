"use strict";
// Drives the lock screen and the request cards of the real app against a real service from this checkout, in a hidden window: what is asked for by programs,
// "Allow" in its five forms, Vault closed to view and locked for good, the list of every request, Windows Hello asked on opening, presses while the processor
// is busy, motion frame by frame, the header's ink and no overflow at four sizes in both languages.
//
//   electron.exe packages\app\test\smoke-requests.cjs        the checks
//   VAULT_SMOKE=speed                                        five times each: unlock to the list, a request to its card
//
// Build the service, client, core and app first. Everything is synthetic and lives in one temporary folder. Windows Hello is a stand-in for the native helper,
// the clipboard, the browser and the system dialogs are stand-ins in memory, and the service opens no SSH pipe.
const { app, BrowserWindow } = require("electron");
// An error nobody caught ends the run: without a listener of its own, Electron puts a box on the screen of whoever is working there.
for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, error => { console.error(`Vault app smoke: ${event}\n${error?.stack ?? error}`); process.exit(1); });
app.commandLine.appendSwitch("disable-renderer-backgrounding"); app.commandLine.appendSwitch("disable-backgrounding-occluded-windows"); app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("force-prefers-no-reduced-motion"); app.commandLine.appendSwitch("force-device-scale-factor", "1");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { PassThrough, Writable } = require("node:stream");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..", "..", "..");
delete process.env.ELECTRON_RUN_AS_NODE;
require(path.join(root, "test", "guard.mjs"));
try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
const scratch = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), "app-smoke-req-")), home = path.join(scratch, "home"), shots = path.join(root, "build", "screens-requests");
Object.assign(process.env, { VAULT_HOME: home, VAULT_SSH_CONFIG_HOME: home, VAULT_SSH_PIPE: "", VAULT_SSH_OWN_PIPE: "" });
fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(home, { recursive: true });
const wait = ms => new Promise(done => setTimeout(done, ms));
let checks = 0, step = "start";
const same = (label, actual, expected) => { checks++; assert.deepEqual(actual, expected, `${label} (${step})`); };
const yes = (label, value) => { checks++; assert.ok(value, `${label} (${step})`); };
const say = text => { step = text; console.log(`  ${text}`); };

// ---- stand-ins: the native helper, the window's way on screen -------------------------------------------------------------------------------------------------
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
// Shown but fully transparent, out of the way of the mouse and the taskbar, never taking the keyboard, never above the others.
BrowserWindow.prototype.show = function show() { this.setOpacity(0); this.setIgnoreMouseEvents(true); this.setSkipTaskbar(true); this.showInactive(); };
BrowserWindow.prototype.focus = function focus() {};
BrowserWindow.prototype.setAlwaysOnTop = function setAlwaysOnTop() {};
for (const name of ["minimize", "maximize", "unmaximize", "close", "destroy"]) BrowserWindow.prototype[name] = function control() {};
const { prepare } = require(path.join(root, "packages", "app", "dist", "main", "app.js"));
const board = { text: "" };
const updater = { autoDownload: false, autoInstallOnAppQuit: true, allowPrerelease: false, allowDowngrade: true, setFeedURL() {}, on() {}, async checkForUpdates() { return null; }, quitAndInstall() {} };
const none = async () => undefined;
const launch = prepare({ env: process.env, argv: ["--prompts"], clipboardMs: 1200, updater: async () => updater, platform: {
  saveFile: none, saveBackup: none, openFile: none, chooseFolder: none, chooseAttachment: none, saveAttachment: none, chooseImport: none, print: async () => ({ ok: false }),
  clipboard: { readText: async () => board.text, writeText: async text => { board.text = text; }, clear: () => { board.text = ""; } }, pasteText: async () => board.text,
  openUrl: none, systemLocks: lock => { windowsLocks = lock; return () => {}; }, askUpdate: async () => "later", stopAgent: () => {},
} });
if (!launch) { console.error("Another Vault app already runs on this home."); app.exit(1); }

// ---- driving the page ---------------------------------------------------------------------------------------------------------------------------------------
const password = randomBytes(24).toString("base64"), wrong = randomBytes(24).toString("base64");
let running, service, manager, windowsLocks;
const page = () => running.window.webContents;
const evaluate = code => Promise.race([page().executeJavaScript(code, true), new Promise((_, fail) => setTimeout(() => fail(new Error(`The page did not answer (${step})`)), 30000).unref())]);
const poll = async (what, work, ms = 30000) => { const end = Date.now() + ms; for (;;) { let value; try { value = await work(); } catch {} if (value) return value; if (Date.now() > end) throw new Error(`Timed out waiting for ${what} (${step})`); await wait(40); } };
const exists = selector => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
const count = selector => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const still = () => poll("the motion over", () => evaluate(`document.getAnimations().every(run => run.playState !== "running" || run.effect?.getTiming().iterations === Infinity) && !document.querySelector(".leaving")`), 5000);
/** Presses a control of this written list and no other: the walk never installs, updates, connects, signs out, sends, deletes or uninstalls. */
const ALLOWED = [".dialgo", ".lkb > .btn", ".recover", ".asklast .btn", ".allowing .link", ".standing .btn", ".v-dlock", ".rall", ".allowsel", ".popover .menu-item", ".dialog.request .answers .btn", ".rall-head .ib", ".ritem", "#modal .btn"];
const press = (selector, at = 0) => { assert.ok(ALLOWED.includes(selector), `not on the list: ${selector}`); return poll(`${selector} ${at}`, () => evaluate(`(() => { const node = [...document.querySelectorAll(${JSON.stringify(selector)})].at(${at}); if (!node || node.disabled || node.hidden || !node.getClientRects().length) return false; node.click(); return true; })()`)); };
const answer = async which => { await still(); await wait(500); await press(".dialog.request .answers .btn", which === "approve" ? -1 : 0); };
const approve = () => answer("approve"), refuse = () => answer("refuse");
const fill = (selector, value) => poll(selector, () => evaluate(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!input) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`));
const size = async (width, height) => { running.window.setMinimumSize(1, 1); running.window.setContentSize(width, height); await poll(`the viewport at ${width}x${height}`, async () => (await evaluate("innerWidth + 'x' + innerHeight")) === `${width}x${height}`); };
const capture = async name => { await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))"); fs.writeFileSync(path.join(shots, `${name}.png`), (await page().capturePage()).toPNG()); };
/** The states of the vault, for the tokens of the apps played here. */
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };

/** Nothing runs out of the window, every answer is inside it, a card stands at its top, and the header's ink is inside its mark. */
const LOOK = `(() => {
  const wide = [...document.querySelectorAll("#screen *, #overlay *")].filter(node => { const box = node.getBoundingClientRect(); return box.width && (box.right > innerWidth + .5 || box.left < -.5) && !node.closest("svg") && node.tagName !== "svg" && !node.closest(".sr"); }).map(node => node.getAttribute("class") || node.tagName);
  const hidden = [...document.querySelectorAll(".dialog.request .answers .btn")].filter(node => { const box = node.getBoundingClientRect(); return box.bottom > innerHeight + .5 || box.top < 36; }).length;
  const scrolled = [...document.querySelectorAll(".scrim, .dialog.request, .rreview")].filter(node => node.scrollTop > 0).length;
  const ink = element => { const style = getComputedStyle(element), box = element.getBoundingClientRect(), pen = document.createElement("canvas").getContext("2d"); pen.font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily; const measure = pen.measureText(element.textContent), line = parseFloat(style.lineHeight), base = box.top + (line - (measure.fontBoundingBoxAscent + measure.fontBoundingBoxDescent)) / 2 + measure.fontBoundingBoxAscent; return { top: base - measure.actualBoundingBoxAscent, bottom: base + measure.actualBoundingBoxDescent, lines: Math.round(box.height / line) }; };
  const head = document.querySelector(".dialog.request .rhead"); let header = true;
  if (head && head.querySelector(".rtile")) { const mark = head.querySelector(".rtile").getBoundingClientRect(), title = ink(head.querySelector("h1")), sub = head.querySelector("p") && ink(head.querySelector("p")); header = title.top >= mark.top - .2 && title.lines === 1 && (!sub || sub.bottom <= mark.bottom + .2 && sub.lines === 1); }
  return { wide, hidden, scrolled, header };
})()`;
const SIZES = [[920, 640], [1280, 800], [504, 640], [360, 336]];
async function fits(name) {
  for (const [width, height] of SIZES) {
    await size(width, height); await still(); await evaluate(`document.querySelectorAll(".scrim, .dialog.request, .rreview").forEach(node => { node.scrollTop = 0; })`);
    same(`${name} at ${width}x${height}`, await evaluate(LOOK), { wide: [], hidden: 0, scrolled: 0, header: true });
    await capture(`${name}-${width}x${height}-${await evaluate("document.documentElement.lang")}`);
  }
  await size(920, 640);
}

/** Every animation the page starts from now on is kept, those of the leaving copies included; with `freeze` it waits at its start. */
const HOOK = `(() => { if (window.moved) { window.moved.length = 0; return; } window.moved = []; const animate = Element.prototype.animate; Element.prototype.animate = function (...args) { const run = animate.apply(this, args); window.moved.push(run); if (window.freeze) run.pause(); return run; }; const later = window.setTimeout; window.setTimeout = (work, ms, ...rest) => ms === 1000 && window.freeze ? 0 : later(work, ms, ...rest); })()`;
/** Frames 0, 16 ms, middle, last and rest of what `act` moves; nothing of the leaving copy stays, and the last frame is where it rests, within half a pixel. */
async function frames(name, act) {
  await still(); await evaluate(HOOK); await evaluate("window.freeze = true");
  await act();
  await poll(`${name} to start`, () => evaluate("window.moved.length > 0"));
  const spots = `[...document.querySelectorAll("#overlay .dialog > *, #overlay .rdock > *")].map(node => { const box = node.getBoundingClientRect(); return [box.left, box.top, +getComputedStyle(node).opacity]; })`;
  const length = await evaluate("Math.max(...window.moved.map(run => run.effect.getComputedTiming().endTime))");
  yes(`${name} takes at most 240 ms after its delay`, length <= 340);
  let last;
  for (const [label, at] of [["0", 0], ["1", 16], ["middle", length / 2], ["last", length - 1]]) { await evaluate(`window.moved.forEach(run => { run.currentTime = ${at}; })`); await capture(`motion-${name}-${label}`); last = await evaluate(spots); }
  await evaluate(`window.freeze = false; window.moved.forEach(run => run.finish()); document.querySelectorAll(".leaving").forEach(node => node.remove())`);
  await capture(`motion-${name}-rest`); same(`${name}: no scrollbar comes with it`, await evaluate(`document.querySelector(".dialog.request").scrollWidth <= document.querySelector(".dialog.request").clientWidth`), true);
  const rest = await evaluate(spots);
  same(`${name}: the same parts at the end`, last.length, rest.length);
  yes(`${name}: no jump into rest`, last.every((spot, i) => Math.abs(spot[0] - rest[i][0]) < 0.5 && Math.abs(spot[1] - rest[i][1]) < 0.5 && Math.abs(spot[2] - rest[i][2]) < 0.05));
}

/** A press answers on screen within 100 ms with the page's processor six times slower: the button changes, or what it opens is there. */
async function quick(selector, at = 0) {
  assert.ok(ALLOWED.includes(selector));
  const debug = page().debugger; debug.attach("1.3");
  try {
    const box = await poll(selector, () => evaluate(`(() => { const node = [...document.querySelectorAll(${JSON.stringify(selector)})].at(${at}); if (!node || !node.getClientRects().length) return null; node.scrollIntoView({ block: "nearest" }); const box = node.getBoundingClientRect(); window.probe = { node, before: getComputedStyle(node).opacity + getComputedStyle(node).transform + getComputedStyle(node).backgroundColor, took: undefined }; node.addEventListener("pointerdown", () => { const from = performance.now(); const look = () => { const style = getComputedStyle(node); if (!node.isConnected || style.opacity + style.transform + style.backgroundColor !== window.probe.before) window.probe.took = performance.now() - from; else if (performance.now() - from < 1000) requestAnimationFrame(look); }; requestAnimationFrame(look); }, { once: true }); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`));
    await debug.sendCommand("Emulation.setCPUThrottlingRate", { rate: 6 });
    await debug.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 });
    const took = await poll(`${selector} to show the press`, () => evaluate("window.probe.took"), 3000).catch(() => undefined);
    // The press is let go away from the button: nothing is answered by this check.
    await debug.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1, y: 40, button: "left", clickCount: 1 });
    console.log(`    press ${selector}: ${took === undefined ? "nothing" : Math.round(took)} ms`);
    yes(`${selector} shows its press within 100 ms`, took !== undefined && took < 100);
  } finally { await debug.sendCommand("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {}); debug.detach(); }
}

async function run() {
  await app.whenReady();
  const { connect } = await import(pathToFileURL(path.join(root, "packages", "client", "dist", "index.js")).href);
  const { startService } = await import(pathToFileURL(path.join(root, "packages", "service", "dist", "service", "src", "server.js")).href);
  const core = await import(pathToFileURL(path.join(root, "packages", "core", "dist", "index.js")).href);
  const settings = { idleMinutes: 15, lockWithLastApp: false, language: "es", theme: "dark" };
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings));
  service = await startService({ home, consoleReadsSecrets: true, idleMs: 1e12, presenceMs: 1e12 });
  const as = async (id, name, kind) => { for (let attempt = 0; ; attempt++) { try { return await connect({ home, app: { id, name, kind }, tokens: tokens(), heartbeatMs: 2000 }); } catch (error) { if (attempt >= 4) throw error; await wait(750); } } };
  manager = await as("vault-cli", "Vault CLI", "cosmic");
  await manager.create(password);
  const project = core.newEntry("env"); project.title = "tienda"; project.fields = [{ id: "API_TOKEN", name: "API_TOKEN", secret: true, value: randomBytes(12).toString("hex") }];
  await manager.entries.save(project, 0, { masterPassword: password });
  if (process.env.VAULT_SMOKE === "speed") { const rows = Array.from({ length: 200 }, (_, n) => `Site ${n},https://site${n}.example.com,ana+${n}@example.com,${randomBytes(12).toString("hex")}`); await manager.import("chrome", `name,url,username,password\r\n${rows.join("\r\n")}\r\n`, { masterPassword: password }); }
  const agent = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code", { masterPassword: password });
  // One app may have three requests waiting: the fourth comes from another.
  const other = await as("codex", "Codex", "agent"); await manager.apps.allow("codex", { masterPassword: password });
  const tool = await as("herramienta", "Herramienta", "app"); await manager.apps.allow("herramienta", { masterPassword: password }); await tool.present();
  const environment = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD", SystemRoot: process.env.SystemRoot };
  const folder = path.join(scratch, "tienda"); fs.mkdirSync(folder);
  const ask = async (script = "uno", from = agent) => (await from.runs.submit({ project: "tienda", cwd: folder, commands: [["cmd.exe", "/c", "echo", script]], env: environment })).id;
  const status = async id => (await agent.runs.get(id).catch(() => other.runs.get(id))).status;
  const approved = id => poll("the run approved", async () => ["running", "done", "failed"].includes(await status(id)));
  const refused = id => poll("the run refused", async () => await status(id) === "rejected");
  await manager.lock();
  running = await launch(); app.emit("second-instance", {}, [], "");
  await poll("the lock screen", () => exists("input[name=password]"));
  const lockNow = async () => { await press(".v-dlock"); await poll("the lock screen", () => exists(".dialview input[name=password]")); await still(); };
  /** Windows locks: while everything stands approved, Vault only closes to view. */
  const closeToView = async () => { await windowsLocks(); await poll("the lock screen", () => exists(".dialview input[name=password]")); await still(); };
  const unlockTyped = async () => { await fill("input[name=password]", password); await press(".dialgo"); await poll("Vault open", async () => !await exists(".dialview")); await still(); };
  const card = () => poll("the card", () => exists(".dialog.request .answers"));
  const noCard = () => poll("the card gone", async () => !await exists(".dialog.request"));
  const password_ = () => fill(".dialog.request input[name=password]", password);
  /** The card asks for its proof with the password when Windows Hello is not set up, and after the choice of how long. */
  const proveAndApprove = async () => { if (await exists(".dialog.request input[name=password]")) await password_(); await approve(); };
  const allow = async index => { await press(".allowsel"); await press(".popover .menu-item", index); await still(); };

  if (process.env.VAULT_SMOKE === "speed") return speed({ ask, lockNow, noCard, card, refuse, refused, unlockTyped });

  say("the locked screen at rest: no recovery key, and it shows after a wrong password");
  same("with no other way in, the recovery link is always there", await evaluate(`getComputedStyle(document.querySelector(".recover")).display === "none"`), false);
  await manager.hello.enable(password); await manager.lock(); await running.link.refresh(true); await poll("Windows Hello offered", () => exists(".lkb > .btn"));
  same("no recovery link with another way in", await evaluate(`getComputedStyle(document.querySelector(".recover")).display`), "none");
  await fill("input[name=password]", wrong); await press(".dialgo"); await poll("the recovery link", () => evaluate(`getComputedStyle(document.querySelector(".recover")).display !== "none"`));
  await fits("locked-wrong");
  yes("the words of the ways in keep 12 px from their edges", await evaluate(`[...document.querySelectorAll(".lkb > .btn")].every(node => { const box = node.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(node); const words = range.getBoundingClientRect(); return words.left - box.left >= 11.5 && box.right - words.right >= 11.5; })`));

  say("a program asks to unlock: the group inside the inner ring, Cancel last");
  await fill("input[name=password]", "");
  const unlockAsk = await tool.prompts.unlock("Sincronizar"); await poll("the program's words", () => exists(".asking"));
  same("Cancel is the last line", await evaluate(`document.querySelector(".dialcard").lastElementChild.classList.contains("asklast")`), true);
  yes("what is asked stands inside the inner ring", await evaluate(`(() => { const dial = document.querySelector(".dial").getBoundingClientRect(), x0 = dial.left + dial.width / 2, y0 = dial.top + dial.height / 2, unit = dial.width / 720; return [...document.querySelectorAll(".asking p, .dialcard .input, .lkb > .btn, .asklast .btn, .keyhole")].every(node => { const box = node.getBoundingClientRect(); return [[box.left, box.top], [box.right, box.top], [box.left, box.bottom], [box.right, box.bottom]].every(([x, y]) => Math.hypot(x - x0, y - y0) / unit < 196); }); })()`));
  await fits("locked-program");
  await press(".asklast .btn"); await poll("the ask gone", async () => !await exists(".asking"));
  same("the program hears it was cancelled", (await tool.prompts.wait(unlockAsk.id)).state, "cancelled");

  say("presses on the locked screen while the processor is busy");
  await quick(".lkb > .btn"); await quick(".dialgo");

  say("Windows Hello is asked by itself on opening, after it was the last way in");
  await press(".lkb > .btn"); await poll("Vault open by Windows Hello", async () => (await manager.status()).unlocked && !await exists(".dialview"));
  await still(); await manager.lock(); await running.link.refresh(); await poll("the lock screen", () => exists(".dialview input[name=password]"));
  const verified = hello.verified; app.emit("second-instance", {}, [], ""); await wait(600);
  same("a window already in sight does not ask by itself", hello.verified, verified);
  running.window.hide(); app.emit("second-instance", {}, [], "");
  await poll("Windows Hello asked with no press", () => hello.verified === verified + 1);
  await poll("Vault open", async () => !await exists(".dialview")); await still();
  await manager.hello.disable({ masterPassword: password }); await running.link.refresh(true);

  say("Allow once");
  await lockNow(); await unlockTyped();
  let id = await ask(); await card(); await fits("card-run");
  await quick(".dialog.request .answers .btn", 0); await quick(".dialog.request .answers .btn", -1); await quick(".allowsel");
  await proveAndApprove(); await approved(id); await noCard();
  id = await ask(); await card(); yes("once: the same request asks again", await status(id) === "pending"); await refuse(); await refused(id); await noCard();

  say("Allow always this request");
  id = await ask("siempre"); await card(); await allow(1); await proveAndApprove(); await approved(id); await noCard();
  id = await ask("siempre"); await approved(id); same("always: no card", await exists(".dialog.request"), false);
  id = await ask("otro"); await card(); await refuse(); await refused(id); await noCard();

  say("Allow everything for a time, closed to view when Windows locks, Stop, and the lock by hand that ends it");
  id = await ask("todo"); await card(); await allow(2); yes("the warning is said", await exists(".warn1")); await fits("card-allow-all"); await proveAndApprove(); await approved(id); await noCard();
  id = await ask("cualquiera"); await approved(id); same("everything: no card", await exists(".dialog.request"), false);
  await closeToView(); await poll("closed to view says what goes on", () => exists(".allowing"));
  id = await ask("cerrada"); await approved(id); await fits("locked-serving");
  await press(".allowing .link"); await poll("the line gone", async () => !await exists(".allowing"));
  if (await exists(".standing .btn")) { await press(".standing .btn"); await poll("locked for good", async () => !(await manager.status()).serving); }
  await unlockTyped();

  say("Allow until restart, then the full lock");
  id = await ask("reinicio"); await card(); await allow(3); await proveAndApprove(); await approved(id); await noCard();
  await closeToView(); await poll("until restart said", () => exists(".allowing")); await poll("the full lock offered", () => exists(".standing .btn"));
  await press(".standing .btn", -1); await poll("nothing is served", async () => { const now = await manager.status(); return !now.unlocked && !now.serving; });
  await poll("nothing is allowed any more", async () => !await exists(".allowing")); await unlockTyped();
  id = await ask("despues"); await card(); yes("a lock by hand ends what was allowed", await status(id) === "pending"); await refuse(); await refused(id); await noCard();

  say("Allow everything for a time of one's own");
  id = await ask("propio"); await card(); await allow(4); await poll("the time dialog", () => exists("#modal input[name=amount]"));
  await fill("#modal input[name=amount]", "3"); await press("#modal .btn", -1); await still();
  yes("the chosen time is on the card", await evaluate(`/3/.test(document.querySelector(".allowsel").textContent)`));
  await proveAndApprove(); await approved(id); await noCard(); await manager.approvals.stop(); await running.link.refresh(true);

  say("several requests: the answered one leaves and the next enters, the list and back, one proof for those ticked");
  await lockNow(); await unlockTyped();
  const ids = [await ask("a"), await ask("b"), await ask("c"), await ask("d", other)]; await card(); await poll("the count of four", () => evaluate(`/4/.test(document.querySelector(".rfoot")?.innerText ?? "")`));
  await fits("card-queue");
  await frames("next", () => refuse()); await refused(ids[0]);
  await frames("list-in", () => press(".rall")); await poll("the list", () => exists(".rreview")); await fits("list");
  same("the list opens with every request ticked", await count(".ritem input:checked"), 3);
  await quick(".dialog.request .answers .btn", -1);
  await press(".ritem", -1); same("one left out", await count(".ritem input:checked"), 2);
  await frames("list-out", () => press(".rall-head .ib")); await press(".rall"); await poll("the list", () => exists(".rreview"));
  await frames("row-gone", async () => { await manager.runs.reject(ids[1]); });
  const late = await ask("e"); await poll("the late row", async () => (await count(".ritem")) === 3); same("what arrives is not ticked", await count(".ritem input:checked"), 2);
  if (await exists(".dialog.request input[name=password]")) await password_();
  await evaluate(`document.querySelector(".rreview").scrollTop = 1e6`); await still(); await wait(500);
  await press(".dialog.request .answers .btn", -1); await approved(ids[2]); await approved(ids[3]); yes("the late one still waits", await status(late) === "pending");
  await card(); await refuse(); await refused(late); await noCard();

  say("less motion: the card only fades");
  const debug = page().debugger; debug.attach("1.3");
  try {
    await debug.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const two = [await ask("f"), await ask("g")]; await card(); await still(); await evaluate(HOOK); await refuse(); await refused(two[0]); await poll("the change", () => evaluate("window.moved.length > 0"));
    yes("nothing travels", await evaluate(`window.moved.every(run => run.effect.getKeyframes().every(frame => !frame.transform || frame.transform === "none"))`));
    await card(); await refuse(); await refused(two[1]); await noCard();
  } finally { await debug.sendCommand("Emulation.setEmulatedMedia", { features: [] }).catch(() => {}); debug.detach(); }

  say("the same in English");
  await manager.settings.set({ ...settings, language: "en" }); await running.link.refresh(true);
  const english = [await ask("h"), await ask("i")]; await card(); await poll("English", () => evaluate(`document.documentElement.lang === "en"`)); await fits("card-queue");
  await press(".rall"); await poll("the list", () => exists(".rreview")); await fits("list"); await press(".dialog.request .answers .btn", 0); await refused(english[0]); await refused(english[1]); await noCard();
  await lockNow(); await fits("locked");
  console.log(`Vault requests smoke: ${checks} checks passed, pictures in ${path.relative(root, shots)}.`);
}

/** Five times each, medians: the press that unlocks to the list on screen, and a request sent to its card on screen. */
async function speed({ ask, lockNow, noCard, card, refuse, refused, unlockTyped }) {
  const median = list => { const sorted = [...list].sort((a, b) => a - b); return `${Math.round(sorted[sorted.length >> 1])} ms (${Math.round(sorted[0])}-${Math.round(sorted.at(-1))}, n ${sorted.length})`; };
  const unlocks = [], cards = [];
  for (let n = 0; n < 5; n++) {
    await fill("input[name=password]", password); await wait(500);
    unlocks.push(await evaluate(`(async () => { const from = performance.now(); document.querySelector(".dialgo").click(); while (!(document.querySelector(".erow") && !document.querySelector(".dialview"))) { if (performance.now() - from > 20000) return -1; await new Promise(done => { const channel = new MessageChannel(); channel.port1.onmessage = done; channel.port2.postMessage(0); }); } return performance.now() - from; })()`));
    await wait(500); if (n < 4) await lockNow();
  }
  console.log(`PERF unlock press to list (200 entries): ${median(unlocks)}`);
  for (let n = 0; n < 5; n++) {
    await wait(1500);
    const from = Date.now(), id = await ask(`speed-${n}`);
    await evaluate(`new Promise(done => { const look = () => document.querySelector(".dialog.request .command") ? done(true) : requestAnimationFrame(look); look(); })`);
    cards.push(Date.now() - from); await card(); await refuse(); await refused(id); await noCard();
  }
  console.log(`PERF request sent to its card on screen: ${median(cards)}`);
}

run().then(() => 0, async error => { await capture("failed").catch(() => {}); console.error(`${JSON.stringify(await evaluate(`document.querySelector("#overlay").innerText`).catch(() => ""))}`); console.error(`Vault requests smoke failed at "${step}": ${error.stack}`); return 1; }).then(async code => {
  try { await running?.stop(); await manager?.close(); } catch {}
  try { await service?.shutdown(); } catch {}
  try { fs.rmSync(scratch, { recursive: true, force: true }); } catch {}
  app.exit(code);
});
