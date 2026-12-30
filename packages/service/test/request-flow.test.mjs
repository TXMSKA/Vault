import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import { once } from "node:events";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { RESTART_GUARD_MS } from "../src/starter.ts";
import { VaultClientError as SourceError } from "../../client/src/index.ts";
import { ASK_UNLOCKS, runAsk } from "../../cli/src/ask.ts";

// The flows of requests: a request window that closes never locks Vault, one proof of the sitting covers the next requests, an unlock is asked once,
// an ssh answer follows its unlock without a second proof, and the app is started again when it left. Every value is synthetic; every home is a temporary folder.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-flow-")), services = [], clients = [];
const password = randomBytes(30).toString("base64"), wrongPassword = randomBytes(30).toString("base64");
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = (operation, code) => check.rejects(operation, error => error instanceof VaultClientError && error.code === code);
const wait = ms => new Promise(done => setTimeout(done, ms));
const clock = () => { const c = { time: 1000000 }; c.now = () => c.time; return c; };
const open = service => { try { service.vault.memory.get(service.vault.memory.ticket()); return true; } catch { return false; } };
const stores = new Map();
const tokens = key => { if (!stores.has(key)) { let value; stores.set(key, { async get() { return value; }, async set(token) { value = token; } }); } return stores.get(key); };
const begin = async (name, c, options = {}) => { const home = join(scratch, name); const service = await startService({ home, now: c.now, idleMs: 10 * 60000, presenceMs: 1e12, prompts: { waitMs: 5 }, ...options }); services.push(service); return { home, service }; };
const as = async (home, id, kind = "cosmic", extra = {}) => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens(`${home}|${id}`), ...extra }); clients.push(api); return api; };
// The Vault app as the request window runs it: the presence says it is request-only.
const requestWindow = (home, id = "vault-app") => as(home, id, "cosmic", { requestOnly: () => true });
const proof = async api => (await api.status()).proofValid;
async function pending(api, kind) { for (let tries = 0; tries < 50; tries++) { const row = (await api.prompts.list(true)).find(prompt => prompt.kind === kind); if (row) return row; await wait(20); } throw new Error("no_prompt"); }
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
const previousPipe = process.env.VAULT_SSH_PIPE;
try {
  stage = "a request window that closes never locks";
  {
    const c = clock(), { home, service } = await begin("presence", c);
    const main = await as(home, "vault-app"); await main.create(password); check.equal(open(service), true);
    // The main window keeps today's rule: the last app leaving locks.
    await main.close(); check.equal(open(service), false);
    const request = await requestWindow(home); await request.unlock(password); check.equal(open(service), true);
    await request.close(); check.equal(open(service), true);
    // A main window that opens afterwards and leaves still locks, with the request window long gone.
    const again = await as(home, "vault-app"); check.equal(open(service), true); await again.close(); check.equal(open(service), false);
    // While the unlock's confirmation stands the idle time closes Vault to view; once it ends, the vault locks.
    const waiting = await requestWindow(home); await waiting.unlock(password); check.equal(open(service), true);
    c.time += 11 * 60000; service.lifecycle.check(); check.equal(open(service), true); check.equal(service.vault.memory.closed, true);
    c.time += 4 * 60000; service.lifecycle.check(); check.equal(open(service), false);
  }

  stage = "a request window whose presence expires never locks";
  {
    const c = clock(), { home, service } = await begin("expiry", c, { presenceMs: 1000 });
    const main = await as(home, "vault-app"); await main.create(password); await main.close();
    const request = await requestWindow(home); await request.unlock(password); check.equal(open(service), true);
    c.time += 2000; service.lifecycle.check(); check.equal(open(service), true);
    // A main window whose presence expires is the last app gone, and locks.
    const full = await as(home, "vault-app"); c.time += 2000; service.lifecycle.check(); check.equal(open(service), false); await full.close().catch(() => undefined);
  }

  stage = "one proof covers the requests that follow";
  {
    const c = clock(), { home, service } = await begin("proof", c);
    const ui = await requestWindow(home), cli = await as(home, "vault-cli"), agent = await as(home, "synthetic-agent", "agent"), asker = await as(home, "synthetic-app", "app");
    await ui.apps.allow("synthetic-agent"); await ui.apps.allow("synthetic-app"); await asker.present(); await ui.create(password);
    check.equal(await proof(ui), false);
    await ui.lock(); const early = await agent.signing.create("Early"); await rejects(() => ui.signing.approve(early.id, {}), "proof_required"); await ui.prompts.dismiss(early.id);
    // The unlock the person makes in the card is the proof: the first request is answered with one click, and so is the next.
    await ui.unlock(password); check.equal(await proof(ui), true);
    const one = await agent.signing.create("One"), two = await agent.signing.create("Two");
    check.deepEqual(await ui.signing.approve(one.id, {}), { ok: true }); check.deepEqual(await ui.signing.approve(two.id, {}), { ok: true });
    check.equal((await agent.signing.wait(two.id)).state, "done");
    // A permission, too.
    const want = await asker.permissions.request(); check.deepEqual((await ui.permissions.importHeld("synthetic-app", want.id)).permissions, ["import"]);
    // Only Vault's own app holds a proof; the command line has none, and a wrong password never makes one.
    const three = await agent.signing.create("Three");
    await rejects(() => cli.signing.approve(three.id, {}), "forbidden");
    check.equal(await proof(cli), undefined);
    // A lock ends it, even when something else opens the vault again.
    await ui.lock(); await cli.unlock(password); check.equal(await proof(ui), false);
    await rejects(() => ui.signing.approve(three.id, {}), "proof_required");
    await rejects(() => ui.signing.approve(three.id, { password: wrongPassword }), "locked"); check.equal(await proof(ui), false); c.time += 31000;
    check.deepEqual(await ui.signing.approve(three.id, { password }), { ok: true }); check.equal(await proof(ui), true);
    // It lasts the time the person chose, counted from the confirmation, whatever keeps the vault open meanwhile.
    c.time += 6 * 60000; check.equal(await proof(ui), true); const kept = newEntry("login"); kept.title = "Kept open"; await ui.entries.save(kept, 0);
    c.time += 9 * 60000 - 1; check.equal(await proof(ui), true); c.time += 1; check.equal(open(service), true); check.equal(await proof(ui), false);
    const four = await agent.signing.create("Four"); await rejects(() => ui.signing.approve(four.id, {}), "proof_required");
    check.deepEqual(await ui.signing.approve(four.id, { password }), { ok: true });
    // The request window going away does not end it, and the vault stays open.
    const five = await agent.signing.create("Five"); check.equal(await proof(ui), true);
    await ui.close(); check.equal(open(service), true);
    const next = await as(home, "vault-app"); check.equal(await proof(next), true); check.deepEqual(await next.signing.approve(five.id, {}), { ok: true });
  }

  stage = "an unlock is asked once";
  {
    const c = clock(), { home, service } = await begin("unlock", c);
    const ui = await as(home, "vault-app"), cli = await as(home, "vault-cli"), a = await as(home, "synthetic-a", "app"), b = await as(home, "synthetic-b", "app");
    await ui.apps.allow("synthetic-a"); await ui.apps.allow("synthetic-b"); await a.present(); await b.present(); await ui.create(password); await ui.lock();
    const first = await a.prompts.unlock("one"), again = await a.prompts.unlock("two"), other = await b.prompts.unlock("three");
    check.equal(again.id, first.id); check.equal(other.id === first.id, false);
    check.equal(service.prompts.pending(true).length, 2);
    // The window is told of one unlock: one answer opens the vault for both.
    const listed = await ui.prompts.list(true); check.deepEqual(listed.map(row => row.kind), ["unlock"]); check.equal(listed[0].id, first.id);
    check.equal(service.prompts.pending().length, 1);
    await ui.unlock(password);
    check.equal((await a.prompts.wait(first.id)).state, "done"); check.equal((await b.prompts.wait(other.id)).state, "done");
    check.equal((await ui.prompts.list(true)).length, 0);
  }

  stage = "the app is started again after it left";
  {
    const c = clock(); const exe = await fakeApp(), log = `${exe}.log`;
    const starts = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
    const until = async (count, ms = 6000) => { for (let spent = 0; spent < ms; spent += 100) { if (await starts() >= count) return; await wait(100); } };
    const { home } = await begin("starter", c);
    const ui = await requestWindow(home), cli = await as(home, "vault-cli"), agent = await as(home, "synthetic-agent", "agent");
    await ui.apps.allow("synthetic-agent"); await ui.create(password); await cli.lock();
    await writeFile(join(home, "install.json"), JSON.stringify({ version: 1, command: process.execPath, args: [], app: exe }));
    await agent.signing.create("Waiting"); await wait(400); check.equal(await starts(), 0);
    // The window closes after its last request while another waits: the app starts at once, and when that start is lost (it collided with the window
    // that was quitting) it is tried again after a few seconds, not after thirty.
    await ui.close(); await until(1); check.equal(await starts(), 1);
    await wait(1300); check.equal(await starts(), 1);
    c.time += RESTART_GUARD_MS; await until(2); check.equal(await starts(), 2);
    c.time += RESTART_GUARD_MS; await wait(1500); check.equal(await starts(), 2);
  }

  stage = "vault ask asks again until the unlock holds";
  {
    const command = { kind: "apikey", name: "Synthetic", fields: ["Key"] }, io = { out() {}, err() {} };
    const api = (lockedTimes, seen = []) => ({ ask: {
      request: async () => { if (lockedTimes-- > 0) throw new SourceError("locked"); return { id: "ticket" }; },
      wait: async () => { seen.push("wait"); return { state: "done", saved: false, values: [{ label: "Key", value: "synthetic" }] }; },
    } });
    let unlocks = 0; const unlock = async () => { unlocks++; };
    // The vault locked again between the unlock and the request (the window that closed): the person is asked again, not failed.
    check.equal(await runAsk(api(2), io, command, unlock), 0); check.equal(unlocks, 2);
    // A vault that keeps locking ends with the lock after a bounded number of unlocks.
    unlocks = 0; await check.rejects(() => runAsk(api(99), io, command, unlock), error => error instanceof SourceError && error.code === "locked"); check.equal(unlocks, ASK_UNLOCKS);
  }

  if (process.platform !== "win32") console.log("Skipped on this system: an SSH request following its unlock (Vault is an SSH agent on Windows only).");
  if (process.platform === "win32") {
    stage = "ssh follows its unlock";
    const c = clock(), pipe = "\\\\.\\pipe\\vault-flow-" + randomUUID();
    process.env.VAULT_SSH_PIPE = pipe;
    const { home, service } = await begin("ssh", c, { prompts: { waitMs: 100, expiresMs: 60000 } });
    const ui = await requestWindow(home), data = randomBytes(64);
    const uint = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; }, string = bytes => Buffer.concat([uint(bytes.length), bytes]);
    async function send(packet) {
      const socket = createConnection(pipe); socket.setTimeout(15000, () => socket.destroy());
      try {
        await once(socket, "connect"); socket.write(string(packet)); let result = Buffer.alloc(0);
        for await (const chunk of socket) { result = Buffer.concat([result, chunk]); if (result.length >= 4 && result.length === 4 + result.readUInt32BE()) return result.subarray(4); }
        throw new Error("no_response");
      } finally { socket.destroy(); }
    }
    await ui.create(password);
    const made = await ui.sshKey({}), entry = newEntry("ssh"); entry.title = "Server"; entry.fields[0].value = made.privateKey; entry.fields[1].value = "untrusted";
    await ui.entries.save(entry, 0);
    const line = (await ui.entries.get(entry.id)).entry.fields[1].value, blob = Buffer.from(line.split(" ")[1], "base64");
    const sign = () => send(Buffer.concat([Buffer.of(13), string(blob), string(data), uint(0)]));
    const signed = response => { check.equal(response[0], 14); const outer = response.subarray(1), inner = outer.subarray(4, 4 + outer.readUInt32BE(0)), name = inner.subarray(4, 4 + inner.readUInt32BE(0)), bytes = inner.subarray(8 + name.length); check.ok(verify(null, data, createPublicKey(made.privateKey), bytes)); };
    // The vault is locked: the program's request opens one card that unlocks and connects, and the person's proof on it signs without a second card.
    await ui.lock(); let request = sign();
    const row = await pending(ui, "ssh"); check.deepEqual(row.summary, { entry: "", label: "" }); check.equal((await ui.prompts.list(true)).some(prompt => prompt.kind === "unlock"), false);
    check.deepEqual(await ui.sshApprove(row.id, { password }), { ok: true }); signed(await request);
    check.equal((await ui.prompts.list(true)).length, 0);

    // An answer covers the requests that wait on its card: one still held up in the queue when the person approves gets a card of its own, and signs with its own answer.
    stage = "ssh request held up behind an approval";
    await ui.lock(); await ui.unlock(password); request = sign();
    const second = await pending(ui, "ssh"), vault = service.vault, rows = vault.rows, entered = Promise.withResolvers(), gate = Promise.withResolvers(); let hold = false;
    vault.rows = async (...args) => { if (hold) { hold = false; entered.resolve(); await gate.promise; } return rows.apply(vault, args); };
    try {
      hold = true; const late = sign(); await entered.promise;
      service.prompts.sshGranted(second.id); await wait(150); gate.resolve();
      signed(await request); const own = await pending(ui, "ssh"); check.equal(own.id === second.id, false);
      check.deepEqual(await ui.sshApprove(own.id, { password }), { ok: true }); signed(await late);
      check.equal((await ui.prompts.list(true)).filter(prompt => prompt.kind === "ssh").length, 0);
    } finally { vault.rows = rows; gate.resolve(); }

    const cards = async () => (await ui.prompts.list(true)).filter(prompt => prompt.kind === "ssh");
    // A lock is no answer to the card that waits for the unlock: it stays, and the request signs after the unlock.
    stage = "a second lock keeps the unlock card";
    await ui.lock(); request = sign();
    const waiting = await pending(ui, "ssh"); await ui.lock(); await wait(150);
    check.deepEqual((await cards()).map(prompt => prompt.id), [waiting.id]);
    await ui.sshApprove(waiting.id, { password }); signed(await request);

    // A card that names a key ends with the lock, and the request comes back as the one that found the vault locked.
    stage = "a named card ended by a lock comes back as the unlock card";
    await ui.lock(); await ui.unlock(password); request = sign();
    const named = await pending(ui, "ssh"); check.equal(named.summary.entry, entry.id);
    await ui.lock(); await wait(150);
    const [back, ...more] = await cards(); check.equal(more.length, 0); check.deepEqual(back?.summary, { entry: "", label: "" });
    await ui.sshApprove(back.id, { password }); signed(await request); check.equal((await cards()).length, 0);

    stage = "a refusal by the person opens no second card";
    await ui.lock(); await ui.unlock(password); request = sign();
    await ui.prompts.dismiss((await pending(ui, "ssh")).id); check.deepEqual([...await request], [5]); await wait(150); check.equal((await cards()).length, 0);
    await ui.lock(); request = sign();
    await ui.prompts.dismiss((await pending(ui, "ssh")).id); check.deepEqual([...await request], [5]); await wait(150); check.equal((await cards()).length, 0);

    // The vault stays open here so that each new card names the key again: the third lock in a row ends the request.
    stage = "three locks in a row end a request";
    await ui.unlock(password); request = sign(); const seen = new Set();
    for (let round = 0; round < 3; round++) {
      const card = await pending(ui, "ssh"); check.equal(card.summary.entry, entry.id); check.equal(seen.has(card.id), false); seen.add(card.id);
      service.prompts.locked(); await wait(150);
    }
    check.deepEqual([...await request], [5]); check.equal((await cards()).length, 0);

    // A lock that lands once the person has answered, before the signature, loses neither the request nor the rule: it asks again, and no answer or key from before the lock signs.
    const lock = () => service.vault.memory.lock();
    /** Stops the request at its next read of the entries; `go` lets it on. */
    const stopAtRead = () => { const at = Promise.withResolvers(), on = Promise.withResolvers(); vault.rows = async (...args) => { vault.rows = rows; at.resolve(); await on.promise; return rows.apply(vault, args); }; return { at: at.promise, go: on.resolve }; };
    stage = "a lock after the unlock card's answer";
    try {
      await ui.lock(); request = sign(); let card = await pending(ui, "ssh"), held = stopAtRead();
      await ui.sshApprove(card.id, { password }); await held.at; lock(); held.go(); await wait(150);
      let [next, ...others] = await cards(); check.equal(others.length, 0); check.ok(next?.id !== card.id); check.deepEqual(next.summary, { entry: "", label: "" });
      await ui.sshApprove(next.id, { password }); signed(await request); check.equal((await cards()).length, 0);

      // The vault is open again by the time the request goes on: the answer from before the lock still counts for nothing.
      stage = "a lock and an unlock after a named card's answer";
      await ui.lock(); await ui.unlock(password); request = sign(); card = await pending(ui, "ssh"); check.equal(card.summary.entry, entry.id); held = stopAtRead();
      await ui.sshApprove(card.id, { password }); await held.at; lock(); await vault.auth.unlock(password); held.go(); await wait(150);
      [next, ...others] = await cards(); check.equal(others.length, 0); check.ok(next?.id !== card.id);
      await ui.prompts.dismiss(next.id); check.deepEqual([...await request], [5]); check.equal((await cards()).length, 0);

      stage = "a lock in the same moment as the answer";
      await ui.unlock(password); request = sign(); card = await pending(ui, "ssh"); check.equal(card.summary.entry, entry.id);
      service.prompts.sshGranted(card.id); lock(); await wait(150);
      [next, ...others] = await cards(); check.equal(others.length, 0); check.deepEqual(next?.summary, { entry: "", label: "" }); await ui.prompts.dismiss(next.id); check.deepEqual([...await request], [5]);

      stage = "three locks after three answers end a request";
      request = sign(); const answered = new Set();
      for (let round = 0; round < 3; round++) {
        card = await pending(ui, "ssh"); check.equal(answered.has(card.id), false); answered.add(card.id); held = stopAtRead();
        await ui.sshApprove(card.id, { password }); await held.at; lock(); held.go(); await wait(150);
      }
      check.deepEqual([...await request], [5]); check.equal((await cards()).length, 0);
    } finally { vault.rows = rows; }

    // The program that asked is gone: its card goes by itself, unless another request of the program waits on the same card.
    stage = "a caller that ended takes its card with it";
    const open = async () => { const socket = createConnection(pipe); socket.on("error", () => {}); await once(socket, "connect"); socket.write(string(Buffer.concat([Buffer.of(13), string(blob), string(data), uint(0)]))); return socket; };
    const goes = async () => { for (let i = 0; i < 40; i++) { if (!(await cards()).length) return true; await wait(50); } return false; };
    await ui.lock(); let caller = await open(); await pending(ui, "ssh"); caller.destroy(); check.equal(await goes(), true);
    await ui.unlock(password); caller = await open(); check.equal((await pending(ui, "ssh")).summary.entry, entry.id); caller.destroy(); check.equal(await goes(), true);
    stage = "a card shared with a live request stays";
    await ui.lock(); caller = await open(); const shared = await pending(ui, "ssh"); request = sign(); await wait(300); caller.destroy(); await wait(1500);
    check.deepEqual((await cards()).map(prompt => prompt.id), [shared.id]); await ui.sshApprove(shared.id, { password }); signed(await request);
  }

  console.log(`Request flows: ${checks} checks passed.`);
} catch (error) {
  console.error(`Request flows failed at ${stage}: ${error?.code ?? "assertion"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*request-flow\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  throw new Error("request flow check failed");
} finally {
  if (previousPipe === undefined) delete process.env.VAULT_SSH_PIPE; else process.env.VAULT_SSH_PIPE = previousPipe;
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown();
  await wait(200); assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true });
}
