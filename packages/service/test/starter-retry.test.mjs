import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { startService } from "../src/server.ts";
import { START_GUARD_MS } from "../src/starter.ts";
import { connect } from "../../client/dist/index.js";

// A request that waits must keep asking for Vault's window: a start that was lost (the app quit before it connected, or a presence that was
// about to end) is tried again once the last attempt is 30 seconds old. Every value is synthetic; the home is a temporary folder.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-starter-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64");
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const wait = ms => new Promise(done => setTimeout(done, ms));
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
// A stand-in for the Vault app that logs its start and quits at once, as an app does that dies before it connects.
async function fakeApp() {
  const folder = join(scratch, "fake-app"); await mkdir(folder);
  if (process.platform === "win32") {
    const source = join(folder, "fake-app.cs"), exe = join(folder, "fake-app.exe");
    await writeFile(source, 'using System; using System.IO; using System.Reflection; class P { static void Main(string[] a) { File.AppendAllText(Assembly.GetExecutingAssembly().Location + ".log", string.Join(" ", a) + "\\n"); } }');
    execFileSync(join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), ["/nologo", "/target:exe", `/out:${exe}`, source], { windowsHide: true, stdio: "ignore" });
    return exe;
  }
  const script = join(folder, "fake-app"); await writeFile(script, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$0.log"\n', { mode: 0o755 }); return script;
}
try {
  let time = 1000000; const exe = await fakeApp(), log = `${exe}.log`;
  const starts = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
  const until = async (count, ms = 6000) => { for (let spent = 0; spent < ms; spent += 100) { if (await starts() >= count) return; await wait(100); } };
  const service = await startService({ home, now: () => time, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 50 } }); services.push(service);
  const ui = await as("vault-app"), cli = await as("vault-cli"), agent = await as("nebula-release", "agent");
  await ui.apps.allow("nebula-release"); await ui.create(password); await cli.lock();
  await writeFile(join(home, "install.json"), JSON.stringify({ version: 1, command: process.execPath, args: [], app: exe }));

  stage = "an app that is present when the request comes";
  // The request finds Vault's app present and starts nothing; when that app is gone and the request still waits, the app is started.
  await agent.signing.create("nebula-updates"); await wait(600); check.equal(await starts(), 0);
  await ui.close(); await until(1); check.equal(await starts(), 1);

  stage = "a start that was lost";
  // The app started and quit without connecting: the request still waits, so another start follows once 30 seconds have passed.
  await wait(1500); check.equal(await starts(), 1);
  time += START_GUARD_MS; await until(2); check.equal(await starts(), 2);

  console.log(`Vault app start retry: ${checks} checks passed.`);
} catch (error) {
  console.error(`Vault app start retry failed at ${stage}: ${error?.code ?? "assertion"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*starter-retry\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  throw new Error("app start retry check failed");
} finally {
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown();
  await wait(200); assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true });
}
