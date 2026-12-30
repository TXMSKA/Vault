import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { newEntry } from "vault-core";

// While Windows Hello waits for the person nothing else waits for them: the window reads the state, Vault locks, the password opens it and other requests are answered. What the
// person then says to Windows counts only for what is still as it was. The helper is a stand-in that answers when the case says; no window of Windows opens.
if (process.platform !== "win32") console.log("Skipped on this system: the wait of Windows Hello (needs Windows Hello).");
else {
  const original = childProcess.spawn, asked = [];
  let holdCheck = false;
  childProcess.spawn = (file, args = [], options) => {
    const verb = args[0];
    if (basename(String(file)).toLowerCase() !== "vault-helper.exe" || !["hello-available", "hello-verify", "dpapi-protect", "dpapi-unprotect"].includes(verb)) return original(file, args, options);
    const child = new EventEmitter(); child.stdout = new PassThrough(); let input = "", over = false;
    const end = (value, code = 0) => { if (over) return; over = true; child.stdout.end(value === undefined ? "" : `${JSON.stringify(value)}\n`); setImmediate(() => child.emit("close", code)); };
    child.kill = () => { if (question) question.killed = true; end(undefined, 1); return true; };
    const question = verb === "hello-available" && holdCheck ? { answer: () => end({ available: true }), killed: false } : verb === "hello-verify" ? { answer: result => end({ result }), killed: false } : undefined;
    child.stdin = new Writable({ write(chunk, _encoding, done) { input += chunk; done(); }, final(done) { done(); if (question) asked.push(question); else end(verb === "hello-available" ? { available: true } : { data: JSON.parse(input).data }); } });
    return child;
  };
  syncBuiltinESMExports();
  const { connect } = await import("../../client/dist/index.js"), { startService } = await import("../src/server.ts");
  const scratch = await mkdtemp(join(resolve(tmpdir()), "service-hello-wait-")), home = join(scratch, "home"), clients = [], password = randomBytes(30).toString("base64");
  let service, checks = 0, stage = "start", now = 1000000;
  const check = Object.fromEntries(["equal", "deepEqual", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
  const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
  const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
  const code = promise => promise.then(() => "done", error => error.code);
  const until = async predicate => { const end = Date.now() + 10000; while (!predicate()) { if (Date.now() > end) throw new Error(`Never came: ${stage}`); await new Promise(done => setTimeout(done, 5)); } };
  // The question of this case, once Windows shows it.
  const question = async () => { const before = asked.length; return async () => { await until(() => asked.length > before); return asked[before]; }; };
  const soon = async work => { const start = performance.now(), value = await work(); check.ok(performance.now() - start < 5000, `${stage}: answered while Windows waits`); return value; };
  try {
    service = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 } });
    const ui = await as("vault-app"), agent = await as("synthetic-agent", "agent"); await ui.apps.allow("synthetic-agent");
    await ui.create(password); await ui.hello.enable(password);
    const environment = newEntry("env"); environment.title = "synthetic-project"; environment.fields = [{ id: "SYNTHETIC_API_VALUE", name: "Synthetic", value: "synthetic", secret: true }]; await ui.entries.save(environment, 0);
    const submit = () => agent.runs.submit({ project: "synthetic-project", commands: [[process.execPath, "-e", ""]], cwd: scratch, env: {} });
    const unlocked = async () => (await ui.status()).unlocked, lock = async () => { await ui.lock(); now += 31000; };

    stage = "everything answers while Windows waits, and the answer opens Vault";
    await lock();
    { const next = await question(), opening = code(ui.hello.unlock("1")), window = await next();
      check.equal((await soon(() => ui.status())).unlocked, false);
      const run = await soon(submit); check.ok((await soon(() => ui.runs.list())).some(row => row.id === run.id));
      await soon(() => ui.runs.reject(run.id)); check.ok(await soon(() => ui.settings.get()));
      window.answer("Verified"); check.equal(await opening, "done"); check.equal(await unlocked(), true); }

    stage = "a lock pressed meanwhile wins";
    { const next = await question(), run = await submit(), approving = code(ui.runs.approveWithHello(run.id, "1")), window = await next();
      await soon(() => ui.lock()); check.equal(await unlocked(), false);
      window.answer("Verified"); check.equal(await approving, "locked"); check.equal(await unlocked(), false);
      check.equal((await ui.runs.list()).find(row => row.id === run.id).status, "pending"); await ui.runs.reject(run.id); }

    stage = "the password opens Vault meanwhile";
    now += 31000;
    { const next = await question(), opening = code(ui.hello.unlock("1")), window = await next();
      await soon(() => ui.unlock(password)); check.equal(await unlocked(), true);
      window.answer("Verified"); check.equal(await opening, "done"); check.equal(await unlocked(), true); }

    stage = "a request answered elsewhere is not approved by a late answer";
    { const next = await question(), run = await submit(), approving = code(ui.runs.approveWithHello(run.id, "1")), window = await next();
      await soon(() => ui.runs.reject(run.id)); window.answer("Verified");
      check.ok(["not_pending", "conflict"].includes(await approving)); check.equal((await ui.runs.list()).find(row => row.id === run.id)?.status ?? "rejected", "rejected"); }

    stage = "whoever asked goes away, and so does the window";
    await lock();
    { const next = await question(), leaving = new AbortController(), opening = code(ui.hello.unlock("1", undefined, leaving.signal)), window = await next();
      leaving.abort(); check.ok(await opening !== "done"); await until(() => window.killed); check.equal(await unlocked(), false); }

    stage = "one question at a time";
    { const next = await question(), first = code(ui.hello.unlock("1")), window = await next(), then = await question(), second = code(ui.hello.unlock("1"));
      await soon(() => ui.status()); await new Promise(done => setTimeout(done, 200)); check.equal(asked.at(-1), window);
      window.answer("Canceled"); check.equal(await first, "locked"); (await then()).answer("Verified"); check.equal(await second, "done"); check.equal(await unlocked(), true); }

    stage = "a dismissed key request cannot leave a grant";
    await lock();
    { const reader = await as("lyra"); await ui.apps.allow("lyra"); await reader.present();
      const { id } = await reader.prompts.unlock("test", { kind: "key", name: "Synthetic" });
      const next = await question(), opening = code(ui.hello.unlock("1", id)), window = await next();
      await soon(() => ui.prompts.dismiss(id)); window.answer("Verified");
      check.equal(await opening, "done"); check.equal(service.prompts.takeWanted("lyra", "Synthetic"), false); }

    stage = "even checking availability leaves the queue free";
    await lock();
    { holdCheck = true;
      const next = await question(), opening = code(ui.hello.unlock("1")), window = await next();
      holdCheck = false; await soon(() => ui.lock()); window.answer();
      check.ok(await opening !== "done"); check.equal(await unlocked(), false); }

    stage = "Hello turned off meanwhile";
    await lock();
    { const next = await question(), opening = code(ui.hello.unlock("1")), window = await next();
      await soon(() => ui.hello.disable()); window.answer("Verified"); check.ok(await opening !== "done"); check.equal(await unlocked(), false); }

    stage = "stopping the service takes the window away";
    await ui.unlock(password); await ui.hello.enable(password); await lock();
    { const next = await question(), opening = code(ui.hello.unlock("1")), window = await next(); await soon(() => service.shutdown()); check.ok(await opening !== "done"); check.equal(window.killed, true); service = undefined; }
    console.log(`Vault Windows Hello wait: ${checks} checks passed.`);
  } catch (error) { error.message = `${stage}: ${error.message}`; console.error(stage); throw error; }
  finally {
    for (const client of clients) await client.close().catch(() => undefined);
    await service?.shutdown(); childProcess.spawn = original; syncBuiltinESMExports(); await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}
