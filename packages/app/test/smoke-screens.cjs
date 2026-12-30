"use strict";
// A walk of the new screens in the real app, hidden, over a real service in a throwaway home: first run, an empty vault, a note, an entry, the generator,
// each Settings category, an import, the locked screen and two requests through "View all", then the list and Settings at the four sizes in both languages.
// Run with the Electron binary after building the service and app, under a build slot:
//   & "$env:ELECTRON_OVERRIDE_DIST_PATH\electron.exe" packages\app\test\smoke-screens.cjs
// It presses only what press() below allows. The clipboard, the browser, the system dialogs, the updater and Windows Hello are stand-ins in memory, no
// account is connected and the relay address is a closed local port.
const { app, BrowserWindow } = require("electron");
// An error nobody caught ends the run: without a listener of its own, Electron puts a box on the screen of whoever is working there.
for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, error => { console.error(`Vault app smoke: ${event}\n${error?.stack ?? error}`); process.exit(1); });
for (const name of ["disable-renderer-backgrounding", "disable-backgrounding-occluded-windows", "disable-background-timer-throttling", "force-prefers-no-reduced-motion"]) app.commandLine.appendSwitch(name);
app.commandLine.appendSwitch("force-device-scale-factor", "1");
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
delete process.env.ELECTRON_RUN_AS_NODE; delete process.env.VAULT_SSH_PIPE; delete process.env.VAULT_SSH_OWN_PIPE;
require(path.join(root, "test", "guard.mjs"));
try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
const scratch = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), "app-screens-")), home = path.join(scratch, "home"), shots = path.join(root, "build", "screens");
process.env.VAULT_HOME = home; process.env.VAULT_SSH_CONFIG_HOME = home; process.env.VAULT_REMOTE_ORIGIN = "http://127.0.0.1:9";
fs.mkdirSync(shots, { recursive: true });
const wait = ms => new Promise(done => setTimeout(done, ms));
let checks = 0, step = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const say = text => { step = text; console.log(`  ${text}`); };

const answers = {
  "protect-folder": '{"ok":true}', "check-file": '{"ok":true}', "hello-available": '{"available":false}',
};
const isHelper = file => path.basename(String(file)).toLowerCase() === "vault-helper.exe";
const spawn = childProcess.spawn, spawnSync = childProcess.spawnSync;
childProcess.spawn = (file, args = [], options = {}) => {
  if (!isHelper(file)) return spawn(file, args, options);
  const child = new EventEmitter(), stdout = new PassThrough(); let input = "";
  child.stdin = new Writable({ write(chunk, _encoding, done) { input += chunk; done(); }, final(done) {
    done();
    const protect = args[0].startsWith("dpapi-") ? JSON.stringify({ data: JSON.parse(input).data }) : answers[args[0]];
    stdout.end(`${protect ?? '{"ok":false}'}\n`); setImmediate(() => child.emit("close", 0));
  } });
  child.stdout = stdout; child.kill = () => true;
  return child;
};
childProcess.spawnSync = (file, args = [], options = {}) => {
  if (!isHelper(file) || !["protect-folder", "check-file"].includes(args[0])) return spawnSync(file, args, options);
  const stdout = Buffer.from('{"ok":true}\n');
  return { pid: 0, status: 0, signal: null, output: [null, stdout, null], stdout, stderr: Buffer.alloc(0) };
};
require("node:module").syncBuiltinESMExports();
// Shown fully transparent, off the taskbar, and never given the keyboard.
BrowserWindow.prototype.show = function show() { this.setOpacity(0); this.setIgnoreMouseEvents(true); this.setSkipTaskbar(true); this.showInactive(); };
BrowserWindow.prototype.focus = () => {};

const board = { text: "" }, saved = { importFile: path.join(scratch, "chrome.csv"), kit: path.join(scratch, "kit.txt") };
const updater = { autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false, allowDowngrade: false, setFeedURL() {}, on() {}, async checkForUpdates() { return null; }, quitAndInstall() { throw new Error("The walk never installs."); } };
const { prepare } = require(path.join(root, "packages", "app", "dist", "main", "app.js"));
const launch = prepare({ env: process.env, argv: ["--prompts"], clipboardMs: 1200, updater: async () => updater, platform: {
  saveFile: async () => saved.kit, saveBackup: async () => undefined, openFile: async () => "", chooseFolder: async () => "", chooseAttachment: async () => "", saveAttachment: async () => "", chooseImport: async () => saved.importFile,
  print: async () => ({ ok: true }),
  clipboard: { readText: async () => board.text, writeText: async text => { board.text = text; }, clear: () => { board.text = ""; } }, pasteText: async () => board.text,
  openUrl: async () => {}, systemLocks: () => () => {}, askUpdate: async () => "later", stopAgent: () => {},
} });
if (!launch) { console.error("Another Vault app already runs on this home."); app.exit(1); }

const password = randomBytes(24).toString("base64"), wrong = randomBytes(24).toString("base64"), canary = randomBytes(24).toString("base64");
let running, service, manager, words;
const page = () => running.window.webContents;
const evaluate = code => Promise.race([page().executeJavaScript(code, true), new Promise((_, fail) => setTimeout(() => fail(new Error("The page did not answer.")), 30000).unref())]);
const poll = async (what, work, ms = 30000) => {
  for (const end = Date.now() + ms;;) {
    let value; try { value = await work(); } catch {} if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(100);
  }
};
const exists = selector => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
const still = () => poll("the motion over", () => evaluate(`document.getAnimations().every(run => run.playState !== "running" || run.effect?.getTiming().iterations === Infinity || run.effect?.getTiming().duration > 1000) && !document.querySelector(".leaving")`), 5000);
const showing = async part => { await poll(`"${part}" on screen`, async () => (await evaluate("document.body.innerText")).includes(part)); await still(); };
const type = (selector, value) => poll(`the field ${selector}`, () => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return false; node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`));

/**
 * The only way anything is pressed. `selector` is one of these, and the control has to carry `label` (its text or its name) where one is given. Whatever
 * matches, a control that installs, downloads, updates, connects, signs out, sends, deletes or uninstalls is refused.
 */
const ALLOWED = [".choices .btn", ".v-createways .btn[type=submit]", ".v-byhand", "#screen .btn.primary", ".add", ".popover .menu-item", ".formpane .btn", ".erow", '.erow[data-walk="login"]', ".v-acts .btn.primary", ".v-dk", ".v-dlock",
  ".v-nav", ".v-settings .v-go", ".v-import button:has(.btn.primary)", ".v-importfoot .btn.primary", ".dialgo", ".link.rall", ".dialog.request .rhead button", ".dialog.request .answers .btn"];
const FORBIDDEN = /install|download|update|connect|sign ?out|send|delete|erase|remove|instal|descarg|actualiz|conect|cerrar sesión|enviar|elimin|borrar|quitar/i;
const press = async (selector, label) => {
  assert.ok(ALLOWED.includes(selector), `not on the list of what may be pressed: ${selector}`);
  const found = await poll(`${selector} ${label ?? ""}`, () => evaluate(`(() => {
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item => !item.disabled && item.getClientRects().length && (${JSON.stringify(label ?? null)} === null
      || item.textContent.trim() === ${JSON.stringify(label ?? null)} || item.getAttribute("aria-label") === ${JSON.stringify(label ?? null)} || item.querySelector("strong, .name")?.textContent === ${JSON.stringify(label ?? null)}));
    if (!node) return false;
    const name = (node.getAttribute("aria-label") ?? "") + " " + node.textContent;
    if (${FORBIDDEN}.test(name) && !node.matches(".erow, .v-nav, .v-importfoot .btn")) return { refused: name.trim().slice(0, 60) };
    node.click(); return { refused: null };
  })()`));
  assert.equal(found.refused, null, `refused to press ${found.refused}`);
  await still();
};
const fits = async name => check.deepEqual(await evaluate(`(() => [...document.querySelectorAll("#screen *, .titlebar *")].filter(node => { const box = node.getBoundingClientRect();
  return box.width && box.right > innerWidth + 1 && !node.closest("svg, .dialview, [hidden]") && getComputedStyle(node).visibility !== "hidden"; }).slice(0, 4).map(node => String(node.className)))()`), [], name);
const shoot = async name => { await still(); await wait(120); fs.writeFileSync(path.join(shots, `screens-${name}.png`), (await page().capturePage()).toPNG()); await fits(name); };

async function main() {
  const load = file => import(pathToFileURL(path.join(root, "packages", ...file)).href);
  const { connect } = await load(["client", "dist", "index.js"]), { startService } = await load(["service", "dist", "service", "src", "server.js"]), core = await load(["core", "dist", "index.js"]);
  const { dictionary } = await load(["app", "dist", "renderer", "i18n.js"]), { house } = await load(["app", "dist", "renderer", "house-words.js"]);
  words = { en: { ...dictionary("en"), ...house("en") }, es: { ...dictionary("es"), ...house("es") } };
  const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
  const as = (id, name, kind) => connect({ home, app: { id, name, kind }, tokens: tokens(), heartbeatMs: 2000 });
  const settings = { idleMinutes: 15, lockWithLastApp: false, language: "en", theme: "dark" }, t = words.en;
  fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings));
  service = await startService({ home, consoleReadsSecrets: true }); manager = await as("vault-cli", "Vault CLI", "cosmic");
  running = await launch(); app.emit("second-instance", {}, [], "");
  const problems = [];
  page().on("console-message", event => { if (event.level === "error") problems.push(event.message); });

  say("first run: welcome, create, the recovery key");
  await showing(t.welcomeLead); await shoot("welcome");
  await press(".choices .btn", t.createVault); await showing(t.createHeading);
  await type("input[name=password]", password); await type("input[name=repeat]", password); await shoot("create");
  await press(".v-createways .btn[type=submit]"); await showing(t.recoveryTitle); await shoot("recovery-key");
  check.equal((await manager.status()).created, true);
  await press(".v-byhand", t.savedByHand); await press("#screen .btn.primary", t.openVault);

  say("an empty vault, then a note made in the form");
  await poll("the list", () => exists(".add")); await shoot("empty");
  await press(".add"); await press(".popover .menu-item", t.kindName("note"));
  await type("form.formpane input[name=title]", "Synthetic note"); await type("form.formpane textarea", "synthetic text");
  await press(".formpane .btn", t.save); await poll("the note saved", async () => (await manager.entries.list()).length === 1);

  say("an entry: opened, its password copied, never on screen");
  const login = core.newEntry("login"); login.title = "Northwind Mail";
  login.fields = [{ id: "username", name: "Username", secret: false, value: "alex.rivera" }, { id: "password", name: "Password", secret: true, value: canary }];
  await manager.entries.save(login, 0, { masterPassword: password }); await evaluate("window.dispatchEvent(new Event('focus'))");
  await poll("its row", async () => (await evaluate("document.querySelectorAll('.erow').length")) === 2);
  await evaluate(`[...document.querySelectorAll(".erow")].find(row => row.textContent.includes("Northwind Mail")).dataset.walk = "login"`);
  await press('.erow[data-walk="login"]'); await showing("alex.rivera");
  await press(".v-acts .btn.primary"); await poll("the copy", async () => board.text === canary);
  check.equal((await evaluate("document.body.innerText")).includes(canary), false); await shoot("entry");

  say("the generator page");
  await press(".v-dk", t.dockGenerator); await poll("the generator", () => exists(".v-generator")); await shoot("generator");

  say("Settings, one category at a time; nothing in a category is pressed");
  await press(".v-dk", t.dockSettings);
  for (const anchor of ["account", "security", "phones", "apps", "data", "general"]) {
    await press(`.v-nav`, await evaluate(`document.querySelector('.v-nav[data-anchor="${anchor}"] strong')?.textContent ?? null`));
    await poll(`the ${anchor} category`, () => exists(`#settings-${anchor}:not([hidden])`));
    check.equal(await evaluate("document.querySelectorAll('.settings-section:not([hidden])').length"), 1); await shoot(`settings-${anchor}`);
  }

  say("import: a file chosen and its entries brought in");
  fs.writeFileSync(saved.importFile, "name,url,username,password\nAtlas,https://atlas.example,ana,synthetic-1\nBorealis,https://borealis.example,ana,synthetic-2\n");
  await press(".v-nav", await evaluate(`document.querySelector('.v-nav[data-anchor="data"] strong').textContent`));
  await press(".v-settings .v-go", t.importRow); await showing(t.dropOrChoose);
  await press(".v-import button:has(.btn.primary)"); await poll("the summary", () => exists(".v-importfoot .btn.primary")); await shoot("import");
  await press(".v-importfoot .btn.primary"); await poll("the entries", async () => (await manager.entries.list()).length === 4);

  say("the locked screen: a wrong password, then the right one");
  await press(".v-dk", t.dockEntries); await press(".v-dlock");
  await poll("locked", async () => !(await manager.status()).unlocked && await exists(".dialcard input[name=password]")); await shoot("locked");
  await type(".dialcard input[name=password]", wrong); await press(".dialgo"); await showing(t.lockedError);
  check.equal((await manager.status()).unlocked, false); await poll("the recovery link", () => exists(".recover:not([hidden])"));
  await wait(1100); await type(".dialcard input[name=password]", password); await press(".dialgo"); await poll("the list again", () => exists(".add"));

  say("two requests to run: View all, back, then rejected one by one");
  const project = core.newEntry("env"); project.title = "sprout"; project.fields = [{ id: "DEBUG", name: "DEBUG", secret: true, value: "synthetic" }];
  await manager.entries.save(project, 0, { masterPassword: password });
  const agent = await as("claude-code", "Claude Code", "agent"); await manager.apps.allow("claude-code", { masterPassword: password });
  const folder = path.join(scratch, "sprout"); fs.mkdirSync(folder);
  const submit = async line => (await agent.runs.submit({ project: "sprout", cwd: folder, commands: [["cmd.exe", "/c", "echo", line]], env: { SystemRoot: process.env.SystemRoot } })).id;
  const ids = [await submit("one"), await submit("two")];
  await poll("the request card", () => exists(".dialog.request .link.rall"), 40000); await shoot("request");
  await press(".link.rall"); await poll("the list of requests", () => exists(".dialog.request.reviewing")); await shoot("requests-all");
  await press(".dialog.request .rhead button");
  for (let left = ids.length; left > 0; left--) { await wait(1200); await press(".dialog.request .answers .btn", t.reject); }
  for (const id of ids) await poll("the rejection", async () => (await agent.runs.get(id)).status === "rejected");
  await poll("the cards gone", async () => !(await exists(".dialog.request")));

  say("the list and Settings at the four sizes, in both languages");
  for (const language of ["en", "es"]) {
    await manager.settings.set({ ...settings, language }); await running.link.refresh(true);
    await poll("the language", async () => (await evaluate("document.documentElement.lang")) === language);
    for (const [width, height] of [[920, 640], [1280, 800], [504, 640], [360, 336]]) {
      running.window.setContentSize(width, height); await poll("the size", async () => (await evaluate("innerWidth")) === width);
      await shoot(`${language}-${width}x${height}`);
    }
    running.window.setContentSize(920, 640); await poll("the size", async () => (await evaluate("innerWidth")) === 920);
  }
  check.deepEqual(problems, []);
  console.log(`Vault screens walk: ${checks} checks passed.`);
  await agent.close(); await running.stop(); await manager.close(); await service.shutdown();
}
const finish = code => { try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} app.exit(code); };
setTimeout(() => { console.error(`Vault screens walk timed out at "${step}".`); finish(1); }, 8 * 60000).unref();
if (launch) main().then(() => finish(0), async error => {
  console.error(`Vault screens walk failed at "${step}": ${error?.message ?? error}`);
  try { fs.writeFileSync(path.join(shots, "screens-failure.png"), (await page().capturePage()).toPNG()); } catch {}
  finish(1);
});
