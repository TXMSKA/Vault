// The extension in a real headless Chrome, Chromium or Edge with a throwaway profile, against a test site on this machine and a throwaway Vault home with its
// own service. On Linux the browser finds the real host through the profile's own NativeMessagingHosts folder. On Windows that registration is the person's
// registry, which no test touches, so the worker's connectNative is a double that carries the same messages to the same host, run in this process.
// node packages/extension/test/browser.mjs   (VAULT_BROWSER names the browser and VAULT_BROWSER_SCALE the screen scale, 1.25 for example; the workspace is built first)
import "../../../test/guard.mjs";
import "../../service/test/privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { launch, sleep, until } from "./cdp.mjs";
import { build } from "../scripts/build.mjs";

const here = dirname(fileURLToPath(import.meta.url)), repo = join(here, "../../..");
const scratch = mkdtempSync(join(tmpdir(), "extension-suite-")), home = join(scratch, "home"), profile = join(scratch, "profile");
process.env.VAULT_HOME = home; process.env.LC_ALL = "en";
const double = process.platform !== "linux";
const { newEntry } = await import("vault-core");
const { startService } = await import("../../service/src/server.ts");
const { connect } = await import("../../client/dist/index.js");
const { browserHost } = await import("../../cli/src/browser-host.ts");
const { BROWSER_IDS } = await import("../../cli/src/browser-ids.ts");

let checks = 0, stage = "setup";
const check = Object.fromEntries(["equal", "notEqual", "ok", "match"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const password = randomBytes(30).toString("base64"), secret = () => `made-up-${randomBytes(9).toString("hex")}`;
const TOTP = "JBSWY3DPEHPK3PXP";

// The test site: one server, reached as 127.0.0.1 (the site the logins are saved for) and as localhost (another site).
const input = (type, id, autocomplete) => `<p><label>${id} <input id="${id}" name="${id}" type="${type}" autocomplete="${autocomplete}" style="display:block;width:320.37px;height:40.6px"></label></p>`;
const form = (action, ...fields) => `<form method="post" action="${action}">${fields.join("")}<button id="go">Sign in</button></form>`;
const PAGES = {
  "/login": form("/done", input("email", "user", "username"), input("password", "pass", "current-password")),
  "/apps/deep": form("/done", input("email", "user", "username"), input("password", "pass", "current-password")),
  "/step1": `<form action="/step2">${input("email", "user", "username")}<button id="go">Next</button></form>`,
  "/step2": form("/done", input("password", "pass", "current-password")),
  "/code": form("/done", input("text", "code", "one-time-code")),
  "/done": "<h1>Done</h1>",
};
const server = createServer((request, response) => {
  request.resume();
  const body = PAGES[new URL(request.url, "http://x").pathname] ?? "<h1>Test</h1>";
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><meta charset="utf-8"><body style="margin:0;padding:24px">${body}</body>`);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const site = `http://127.0.0.1:${server.address().port}`, elsewhere = `http://localhost:${server.address().port}`;

let service, browser, bridge;
const clients = [];
try {
  // Vault.
  const appFile = join(scratch, "Vault-app"); writeFileSync(appFile, "");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "install.json"), JSON.stringify({ version: 1, command: process.execPath, args: [join(repo, "packages/service/src/main.ts")], app: appFile }));
  service = await startService({ home, presenceMs: 1e12, idleMs: 24 * 3600000 });
  let token;
  const person = await connect({ home, app: { id: "vault-app", name: "Synthetic vault-app", kind: "cosmic" }, tokens: { async get() { return token; }, async set(value) { token = value; } } });
  clients.push(person);
  await person.create(password);
  const login = async (title, website, extra = {}) => {
    const entry = newEntry("login"), values = { username: "ana@example.com", password: secret(), website };
    for (const field of entry.fields) if (field.id in values) field.value = values[field.id];
    entry.title = title; Object.assign(entry, extra); await person.entries.save(entry, 0);
    return { id: entry.id, ...values };
  };
  const stored = async id => (await person.entries.get(id)).entry;
  const field = (entry, id) => entry.fields.find(item => item.id === id).value;
  const titled = async title => (await person.entries.list()).find(row => row.entry.title === title)?.entry;
  const shop = await login("Shop", site, { totp: TOTP });
  const card = kind => service.prompts.pending(true).find(prompt => prompt.kind === kind && prompt.app?.id.startsWith("browser-"));

  // The browser, with the built extension and, on Linux, the host registered for this profile only.
  const built = build(join(scratch, "extension"), join(scratch, "compiled"));
  const id = BROWSER_IDS[0];
  if (!double) {
    const wrapper = join(scratch, "host.sh"), quote = value => `'${value.replaceAll("'", "'\\''")}'`;
    writeFileSync(wrapper, `#!/bin/sh\nexec env VAULT_HOME=${quote(home)} ${quote(process.execPath)} ${quote(join(repo, "packages/cli/src/main.ts"))} browser-host "$@"\n`); chmodSync(wrapper, 0o700);
    mkdirSync(join(profile, "NativeMessagingHosts"), { recursive: true });
    writeFileSync(join(profile, "NativeMessagingHosts", "com.txmska.vault.json"), JSON.stringify({ name: "com.txmska.vault", description: "Vault", path: wrapper, type: "stdio", allowed_origins: [`chrome-extension://${id}/`] }));
  }
  mkdirSync(profile, { recursive: true });
  browser = await launch({ profile, args: [`--load-extension=${built.out}`, `--disable-extensions-except=${built.out}`, "--disable-features=DisableLoadExtensionCommandLineSwitch", "--window-size=1280,900", ...process.env.VAULT_BROWSER_SCALE ? [`--force-device-scale-factor=${process.env.VAULT_BROWSER_SCALE}`] : []], env: { ...process.env, VAULT_HOME: home } });
  const worker = await until(async () => (await browser.targets()).find(target => target.type === "service_worker" && target.url.startsWith(`chrome-extension://${id}/`)), 20000, "the extension");

  if (double) {
    const sw = await browser.attach(worker.targetId);
    // The worker is listed a moment before its own API is there.
    await until(() => sw.evaluate("typeof chrome?.runtime?.connectNative === \"function\""), 10000, "the worker");
    await sw.call("Runtime.enable"); await sw.call("Runtime.addBinding", { name: "__toHost" });
    let running;
    const stop = () => { running?.input.end(); running = undefined; };
    bridge = { stop };
    const start = () => {
      const stdin = new PassThrough(); let held = Buffer.alloc(0);
      const output = chunk => {
        held = Buffer.concat([held, chunk]);
        while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
          const length = held.readUInt32LE(0), text = held.subarray(4, 4 + length).toString("utf8"); held = held.subarray(4 + length);
          void sw.evaluate(`globalThis.__fromHost(${text})`).catch(() => {});
        }
      };
      void browserHost([`chrome-extension://${id}/`], { home, input: stdin, output, launch: () => {}, clip: [process.execPath, join(repo, "packages/service/test/browser-clip-fixture.mjs"), join(scratch, "clip.log"), "400"] });
      return { input: stdin };
    };
    browser.listeners.add(message => {
      if (message.sessionId !== sw.sessionId || message.method !== "Runtime.bindingCalled") return;
      const sent = JSON.parse(message.params.payload);
      if (sent.close) return stop();
      running ??= start();
      const body = Buffer.from(message.params.payload), head = Buffer.alloc(4); head.writeUInt32LE(body.length);
      running.input.write(Buffer.concat([head, body]));
    });
    check.equal(await sw.evaluate(`(()=>{const double=()=>{const message=[],gone=[];globalThis.__fromHost=value=>{for(const run of message)run(value)};
      return {postMessage:value=>__toHost(JSON.stringify(value)),disconnect(){__toHost('{"close":true}')},onMessage:{addListener:run=>message.push(run)},onDisconnect:{addListener:run=>gone.push(run)}}};
      chrome.runtime.connectNative=double;return chrome.runtime.connectNative===double})()`), true);
  }

  // One of the extension's own pages, to ask what the person would ask from the popup.
  const own = await browser.page();
  await own.goto(`chrome-extension://${id}/options.html`);
  const ask = message => own.evaluate(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);
  const popup = await browser.page();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  const connectAsked = popup.evaluate("chrome.runtime.sendMessage({ type: 'connect' })");
  const prompt = await until(() => card("app"), 20000, "the connection card");
  await person.apps.approve(prompt.id, { password });
  check.equal((await connectAsked).state, "ready");
  await browser.send("Target.closeTarget", { targetId: popup.targetId });

  const tab = await browser.page();
  await tab.call("Page.enable"); await tab.call("Emulation.setFocusEmulationEnabled", { enabled: true });
  const open = async url => { await tab.goto(url); await sleep(600); };
  const value = selector => tab.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
  const overlays = () => tab.evaluate("document.querySelectorAll('vault-overlay').length");
  /** The extension's page inside a frame, once it has drawn what `ready` looks for. */
  async function frame(page, ready) {
    return until(async () => {
      for (const target of (await browser.targets()).filter(item => item.url.includes(`/${page}.html`) && item.url.includes("#"))) {
        const inside = await browser.attach(target.targetId);
        if (await inside.evaluate(`!!document.querySelector(${JSON.stringify(ready)})`).catch(() => false)) return inside;
      }
    }, 10000, `${page} ${ready}`);
  }
  const box = selector => tab.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,x:r.left+r.width/2,y:r.top+r.height/2,viewport:innerWidth}})()`);
  const press = async selector => { const at = await box(selector); await tab.clickAt(at.x, at.y); };
  /** Presses something inside the list or the notice, where it stands on the page. */
  async function pressIn(inside, selector, origin) {
    const at = await inside.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
    await tab.clickAt(origin.left + at[0], origin.top + at[1]);
  }
  async function listUnder(selector, ready = ".er") {
    await press(selector);
    const inside = await frame("list", ready);
    await sleep(800);
    const at = await box(selector), width = Math.min(Math.max(at.width, 280), 360, at.viewport - 16);
    return { inside, origin: { left: Math.max(8, Math.min(at.left, at.viewport - width - 8)), top: at.bottom + 8 } };
  }
  const enter = () => tab.key("Enter", "Enter", 13, "\r");

  stage = "fill";
  await open(`${site}/login`);
  await until(async () => await overlays() > 0, 10000, "the keyhole");
  await listUnder("#user"); await enter();
  await until(async () => await value("#pass") === shop.password, 8000, "the fill");
  check.equal(await value("#user"), shop.username);
  check.equal(await tab.evaluate("location.pathname"), "/login");

  stage = "every page of the site, and after a change of address";
  for (const go of [`${site}/apps/deep?q=1#x`, "push"]) {
    if (go === "push") await tab.evaluate("history.pushState({}, '', '/elsewhere/inside'); document.activeElement.blur()"); else await open(go);
    await tab.evaluate("document.querySelector('#user').value = ''");
    const { inside } = await listUnder("#user");
    check.equal(await inside.evaluate("document.querySelector('.er b').textContent"), "Shop");
    await tab.key("Escape", "Escape", 27); await sleep(300);
  }

  stage = "two steps";
  await open(`${site}/step1`); await listUnder("#user"); await enter();
  await until(async () => await value("#user") === shop.username, 8000, "the name");
  await open(`${site}/step2`); await listUnder("#pass"); await enter();
  await until(async () => await value("#pass") === shop.password, 8000, "the password");

  stage = "code";
  await open(`${site}/code`);
  {
    // The seconds run without drawing the row anew, which would swallow a press made at that moment.
    const { inside } = await listUnder("#code", ".er .ring em");
    const before = await inside.evaluate("globalThis.kept=document.querySelector('.er'),kept.querySelector('.ring em').textContent");
    await until(async () => await inside.evaluate("kept.querySelector('.ring em').textContent") !== before, 4000, "the seconds to run");
    check.equal(await inside.evaluate("kept.isConnected"), true);
  }
  await enter();
  await until(async () => /^\d{6}$/.test(await value("#code")), 8000, "the code"); checks++;

  stage = "a hostile page";
  await open(`${site}/login`);
  check.equal(await tab.evaluate("typeof chrome?.runtime?.sendMessage"), "undefined");
  check.equal(await tab.evaluate("document.querySelector('vault-overlay').shadowRoot"), null);
  // Messages made up by the page reach no one: nothing of the extension listens to it.
  await tab.evaluate("for (const type of ['fill', 'focus', 'submitted', 'notice']) window.postMessage({ type, username: 'x', password: 'x', token: '01234567-89ab-4cde-8f01-23456789abcd' }, '*')");
  await tab.evaluate(`(()=>{const e=document.querySelector('#user');for(const type of ['focusin','pointerdown','click'])e.dispatchEvent(new MouseEvent(type,{bubbles:true,composed:true}));
    e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,composed:true}));document.querySelector('vault-overlay').click()})()`);
  await sleep(800);
  check.equal((await browser.targets()).some(target => target.url.includes("/list.html#")), false);
  check.equal(await value("#pass"), "");
  {
    const { inside, origin } = await listUnder("#user");
    check.equal(await tab.evaluate("document.querySelectorAll('iframe').length"), 0);
    // A cover the pointer goes through, over the whole list: nothing under it counts.
    await tab.evaluate(`(()=>{const c=document.createElement('div');c.id='cover';c.setAttribute('popover','manual');c.style.cssText='position:fixed;inset:0;margin:0;width:100vw;height:100vh;border:0;background:#fff;pointer-events:none';document.body.append(c);c.showPopover()})()`);
    await sleep(800); await pressIn(inside, ".er", origin); await sleep(800);
    check.equal(await value("#pass"), "");
    await tab.evaluate("document.querySelector('#cover').remove()");
    await sleep(900); await pressIn(inside, ".er", origin);
    await until(async () => await value("#pass") === shop.password, 8000, "a press once uncovered"); checks++;
  }

  stage = "another site";
  await open(`${elsewhere}/login`);
  {
    const { inside, origin } = await listUnder("#user");
    check.equal(await inside.evaluate("document.body.textContent.includes('Shop')"), false);
    await pressIn(inside, ".er", origin); await until(() => inside.evaluate("!!document.querySelector('.find input')"), 5000, "the search");
    await sleep(800); await pressIn(inside, ".results .er", origin);
    await until(() => inside.evaluate("!!document.querySelector('.wn')"), 5000, "the warning");
    check.equal(await value("#pass"), "");
    await sleep(800); await pressIn(inside, ".ft .b:last-child", origin);
    await until(async () => await value("#pass") === shop.password, 8000, "the accepted fill"); checks++;
  }

  const notice = async (ready = ".nt") => { const inside = await frame("notice", ready); await sleep(900); const width = await tab.evaluate("innerWidth"); return { inside, origin: { left: width - 12 - 360, top: 12 } }; };
  const send = async (url, name, value_) => {
    await open(url);
    await tab.evaluate(`document.querySelector('#user').value=${JSON.stringify(name)};document.querySelector('#pass').value=${JSON.stringify(value_)}`);
    await press("#go");
    await until(() => tab.evaluate("location.pathname === '/done'"), 8000, "the next page");
  };

  stage = "save and undo";
  const typed = secret();
  await send(`${elsewhere}/login`, "new-person@example.com", typed);
  {
    const { inside, origin } = await notice();
    await pressIn(inside, ".b.pri", origin);
    const row = await until(() => titled("localhost"), 8000, "the saved login");
    check.equal(field(await stored(row.id), "password"), typed);
    await until(() => inside.evaluate("!!document.querySelector('.tst button')"), 5000, "the saved notice"); await sleep(900);
    const toast = await inside.evaluate("document.querySelector('.tst').getBoundingClientRect().width"), width = await tab.evaluate("innerWidth");
    await pressIn(inside, ".tst button", { left: width - 12 - toast, top: 12 });
    await until(async () => !await titled("localhost"), 8000, "the undo"); checks++;
  }

  stage = "update";
  const changed = secret();
  await send(`${site}/login`, shop.username, changed);
  {
    const { inside, origin } = await notice();
    check.equal(await inside.evaluate("document.querySelector('.dht p').textContent"), "Shop");
    await pressIn(inside, ".b.pri", origin);
    await until(async () => field(await stored(shop.id), "password") === changed, 8000, "the update"); checks++;
  }

  stage = "never";
  await send(`${elsewhere}/login`, "never@example.com", secret());
  {
    const { inside, origin } = await notice();
    await pressIn(inside, ".dh .ib2", origin); await until(() => inside.evaluate("!!document.querySelector('.menu-item')"), 5000, "the menu");
    await sleep(900); await pressIn(inside, ".menu-item", origin);
    await until(async () => (await own.evaluate("chrome.storage.local.get({never:[]})")).never.includes("localhost"), 8000, "the list of sites"); checks++;
    await send(`${elsewhere}/login`, "never@example.com", secret()); await sleep(3500);
    check.equal((await browser.targets()).some(target => target.url.includes("/notice.html#")), false);
  }

  stage = "pause";
  await own.evaluate("chrome.storage.local.set({paused:['127.0.0.1']})");
  await open(`${site}/login`);
  check.equal(await overlays(), 0);
  await own.evaluate("chrome.storage.local.set({paused:[]})");
  await until(async () => await overlays() > 0, 8000, "the keyhole again");

  stage = "locked and unlocked";
  await person.lock();
  await open(`${site}/login`);
  {
    await listUnder("#user"); await enter();
    const unlocking = await until(() => card("unlock"), 20000, "the unlock card");
    await person.unlock(password, unlocking.id);
    await frame("list", ".er .tile");
    await sleep(800); await enter();
    await until(async () => await value("#pass") === changed, 8000, "the fill after unlocking"); checks++;
  }
  check.equal((await ask({ type: "state" })).state, "ready");
  console.log(`Extension in a browser: ${checks} checks passed (${double ? "with the host double for native messaging" : "with the real native host"}).`);
} catch (error) {
  // Only the stage and the kind of failure: a message could carry a value of the run.
  console.error(`Extension browser suite failed at: ${stage}. ${error?.name === "AssertionError" ? `assertion at ${String(error.stack).split("\n").find(line => line.includes("browser.mjs"))?.trim()}` : String(error?.message ?? "").split("\n")[0].slice(0, 160)}`);
  process.exitCode = 1;
} finally {
  bridge?.stop();
  await browser?.close().catch(() => {});
  for (const client of clients) await client.close().catch(() => undefined);
  await service?.shutdown().catch(() => undefined);
  server.close(); server.closeAllConnections?.();
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the guard removes it next run */ }
  setTimeout(() => process.exit(process.exitCode ?? 0), 2000).unref();
}
