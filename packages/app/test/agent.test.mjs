import "../../../test/guard.mjs";
import "../../service/test/privacy-fixture.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect } from "../../client/dist/index.js";
import { startService } from "../../service/dist/service/src/server.js";
import { IDENTITY } from "../dist/main/link.js";
import { stopAgent, stopWindow } from "../../cli/src/install.ts";

// The notification-area process in a real Electron, with a stand-in icon and stand-in Windows lock events: its menu, the lock it asks for, and how it leaves.
export const counts = { checks: 0 };
const check = (actual, expected, message) => { assert.deepEqual(actual, expected, message); counts.checks++; };
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (predicate, label) => { for (let i = 0; i < 300; i++) { if (await predicate()) return; await wait(100); } throw new assert.AssertionError({ message: `Never became true: ${label}` }); };
const electron = createRequire(import.meta.url)("electron"), scratch = await mkdtemp(join(resolve(tmpdir()), "service-agent-")), home = join(scratch, "home"), children = [];
const main = join(scratch, "agent.cjs");
await writeFile(main, `
const { app } = require("electron"), { existsSync, writeFileSync, rmSync } = require("node:fs"), { join } = require("node:path");
const say = line => process.stdout.write("AGENT " + line + "\\n"), handlers = {}, events = {};
const tray = () => ({ setToolTip() {}, on: (name, fn) => { handlers[name] = fn; }, popUpContextMenu: menu => say("menu " + menu.items.map(item => item.label).join()), destroy: () => say("destroyed") });
const orders = join(process.env.VAULT_HOME, "..", "orders");
import(${JSON.stringify(new URL("../dist/main/tray.js", import.meta.url).href)}).then(async ({ runAgent }) => {
  await runAgent(process.env, process.argv, { tray, power: { on: (name, fn) => { events[name] = fn; } } });
  say("ready");
  setInterval(() => { if (!existsSync(orders)) return; const order = require("node:fs").readFileSync(orders, "utf8"); if (!order) return; rmSync(orders, { force: true }); if (order === "menu") handlers["right-click"](); else events[order]?.(); }, 20);
}).catch(error => { say("failed " + error.message); app.exit(1); });
`);
const env = { ...process.env, VAULT_HOME: home, VAULT_SSH_PIPE: "", VAULT_SSH_OWN_PIPE: "" }; delete env.ELECTRON_RUN_AS_NODE;
function start(...args) {
  const child = spawn(electron, [main, "--agent", ...args], { env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }), lines = [];
  child.stdout.on("data", data => lines.push(...String(data).split(/\r?\n/).filter(line => line.startsWith("AGENT ")).map(line => line.slice(6))));
  const ended = new Promise(done => child.once("exit", done)); children.push(child);
  return { child, lines, ended };
}
const order = name => writeFile(join(scratch, "orders"), name);
let service, ui;
try {
  await mkdir(home, { recursive: true });
  service = await startService({ home, idleMs: 1e12, presenceMs: 1e12 });
  // The window app keeps its token in the home, which is where the agent reads it.
  ui = await connect({ home, app: IDENTITY }); const password = "Synthetic agent master password";
  await ui.create(password); await ui.settings.set({ idleMinutes: 15, lockWithLastApp: false, language: "es", theme: "dark" });
  const agent = start();
  await until(() => agent.lines.includes("ready"), "the agent is up");
  await order("menu"); await until(() => agent.lines.includes("menu Cerrar"), "the menu in Vault's language");
  await ui.settings.set({ idleMinutes: 15, lockWithLastApp: false, language: "en", theme: "dark" });
  await order("menu"); await until(() => agent.lines.includes("menu Close"), "the menu follows the setting");
  for (const event of ["lock-screen", "suspend"]) {
    await ui.unlock(password); const present = (await ui.status()).present;
    check((await ui.status()).unlocked, true, "open before");
    await order(event); await wait(700); await until(async () => !(await ui.status()).unlocked, `locked on ${event}`);
    check((await ui.status()).present, present, "locking counts as no app being there");
  }
  // Uninstall asks it to leave and waits for its files; it does so through the single-instance lock of this home alone.
  const lockfile = join(home, "app", "agent", "lockfile");
  if (process.platform === "win32") { await assert.rejects(rm(lockfile, { force: true })); counts.checks++; }
  await writeFile(join(home, "install.json"), JSON.stringify({ app: process.platform === "win32" && !electron.endsWith(".exe") ? `${electron}.exe` : electron }));
  await stopAgent(home, () => { start("--quit"); });
  await agent.ended; check(agent.lines.includes("destroyed"), true, "the icon goes");
  check(existsSync(lockfile), false);
  await rm(join(home, "app"), { recursive: true, force: true }); counts.checks++;
  // Nothing running: nothing is asked. A file that stays held is reported before anything is deleted.
  await stopAgent(home, () => assert.fail("nothing to ask")); counts.checks++;
  // With no service, a lock of Windows starts none.
  await service.shutdown(); service = undefined;
  const { lockRunning } = await import("../../client/dist/index.js"), empty = join(scratch, "empty"); await mkdir(empty);
  await lockRunning(empty, IDENTITY); check(existsSync(join(empty, "run")), false, "no service started");
  // A service that is there but answers late, refuses or drops the call is asked again until it says it locked; one whose process ended is not waited for.
  const slow = join(scratch, "slow"), calls = []; await mkdir(join(slow, "run"), { recursive: true });
  const busy = createServer((request, response) => {
    calls.push(request.url); const say = (status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
    if (request.url === "/v1/health") return calls.length === 1 ? request.socket.destroy() : say(200, { ok: true, pid: process.pid });
    const locks = calls.filter(url => url === "/v1/lock").length; if (locks === 1) return say(429, { error: { code: "rate_limited", message: "x", fields: [] } }); if (locks === 2) return request.socket.destroy(); say(200, { ok: true });
  });
  await new Promise(done => busy.listen(0, "127.0.0.1", done));
  const record = pid => writeFile(join(slow, "run", "service.json"), JSON.stringify({ version: 1, pid, port: busy.address().port, serviceVersion: "0.1.0", startedAt: new Date().toISOString() }));
  const held = { async get() { return "synthetic-token"; }, async set() {} };
  try {
    await record(process.pid); await lockRunning(slow, IDENTITY, held); check(calls.filter(url => url === "/v1/lock").length, 3, "asked until it locked");
    const before = calls.length; await record(children[0].pid); await lockRunning(slow, IDENTITY, held); check(calls.slice(before).includes("/v1/lock"), false, "a dead service is not waited for");
  } finally { busy.closeAllConnections(); busy.close(); }
  // Uninstall with the data: a window that does not close stops it before anything is deleted, and says so.
  const open = join(scratch, "open"); await mkdir(join(open, "app", "lockfile", "held"), { recursive: true });
  await assert.rejects(stopWindow(open, () => {}), { code: "window_open" }); check(existsSync(join(open, "app", "lockfile", "held")), true, "nothing deleted");
  await rm(join(open, "app", "lockfile"), { recursive: true }); await stopWindow(open, () => assert.fail("nothing to ask")); counts.checks++;
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await ui?.close().catch(() => {}); await service?.shutdown().catch(() => {});
  await rm(scratch, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 }).catch(() => {});
}
