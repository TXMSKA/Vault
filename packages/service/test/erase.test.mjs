import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { startService } from "../src/server.ts";
import { fakeQuantum } from "./fake-quantum.mjs";
import { main as cliMain } from "../../cli/src/main.ts";

const scratch = await mkdtemp(join(tmpdir(), "service-erase-")), profiles = [];
const password = "Synthetic erase master password", manager = { id: "vault-app", name: "Synthetic erase manager", kind: "cosmic" };
let scenario = "setup", now = Date.now(), checks = 0;
let quantum;
const check = (actual, expected) => { assert.deepEqual(actual, expected); checks++; };
const reject = async (run, code) => { await assert.rejects(run, { code }); checks++; };
const read = async path => JSON.parse(await readFile(path, "utf8"));
const present = (v, app = manager) => connect({ home: v.home, app });
async function boot(v) {
  v.service = await startService({ home: v.home, now: () => now, idleMs: 1e12, presenceMs: 1e12 });
  v.api = await present(v);
}
async function make(name, create = true) {
  const v = { home: join(scratch, name) }; profiles.push(v);
  await boot(v);
  if (create) await v.api.create(password);
  return v;
}
async function stop(v) { await v.api.close().catch(() => {}); await v.service.shutdown(); }
const settings = (language) => ({ idleMinutes: 5, language, lockWithLastApp: false, theme: "dark" });
async function start(v, extra = {}) {
  const { challenge, word } = await v.api.erase.preview();
  return v.api.erase.start({ challenge, word, removeCopies: false, ...extra });
}
async function settled(v, id) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const view = await v.api.erase.progress(id);
    if (view.state !== "running") return view;
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error("erase_timeout");
}
async function move(v, folder) {
  await mkdir(folder);
  const inspected = await v.api.local.inspect(folder, "move");
  await v.api.local.change(inspected.selection, (await v.api.local.status()).revision);
  return v.service.sync.exportDataset();
}
async function signIn(v, email) {
  const flow = await v.api.sync.quantum.signIn(quantum.api, quantum.api);
  const { callback } = quantum.issue(flow.url, email);
  check((await fetch(callback)).ok, true);
  check(await v.api.sync.quantum.wait(flow.id), { account: email });
}
async function cliStatus(v, ...command) {
  const previous = process.env.VAULT_HOME, lines = [];
  process.env.VAULT_HOME = v.home;
  try {
    const exit = await cliMain(command, { isTTY: () => false, ask: async () => "", write: line => lines.push(line), error() {}, out() {}, err() {} });
    check(exit, 0);
    return lines;
  } finally {
    if (previous === undefined) delete process.env.VAULT_HOME;
    else process.env.VAULT_HOME = previous;
  }
}

try {
  scenario = "manager and confirmation";
  const a = await make("default"), cli = await present(a, { id: "vault-cli", name: "Synthetic CLI", kind: "cosmic" });
  const ordinary = await present(a, { id: "erase-tester", name: "Synthetic app", kind: "app" });
  await a.api.apps.allow("erase-tester");
  // The console may look and may start an erase, but only with the person's proof; a program that shares the account has none to give.
  const seen = await cli.erase.preview(); await reject(() => cli.erase.start({ challenge: seen.challenge, word: seen.word, removeCopies: false }), "proof_required");
  await reject(() => ordinary.erase.preview(), "forbidden");
  await a.api.settings.set(settings("en"));
  const entry = newEntry("note"); await a.api.entries.save(entry, 0);
  const first = await a.api.erase.preview();
  check(first.entries, 1); check(first.word, "DELETE");
  await reject(() => a.api.erase.start({ challenge: first.challenge, word: "BORRAR", removeCopies: false }), "erase_word");
  await reject(() => a.api.erase.start({ challenge: first.challenge, word: "DELETE", removeCopies: false }), "erase_changed");
  const expired = await a.api.erase.preview(); now += 300000;
  await reject(() => a.api.erase.start({ challenge: expired.challenge, word: "DELETE", removeCopies: false }), "erase_changed");
  await a.api.unlock(password);
  const edited = await a.api.erase.preview();
  await a.api.entries.save(newEntry("note"), 0);
  await reject(() => a.api.erase.start({ challenge: edited.challenge, word: "DELETE", removeCopies: false }), "erase_changed");
  await a.api.unlock(password);
  await reject(() => start(a, { removeCopies: true }), "invalid");
  await a.api.settings.set(settings("es"));
  await a.service.apps.grant("erase-tester", "import");
  await a.service.apps.grant("vault-app", "import");
  await a.api.apps.revoke("vault-cli");
  const registry = join(a.home, "secrets", "apps.json"), tokens = await read(registry);
  const managerToken = join(a.home, "secrets", "clients", "vault-app.token"), savedToken = await readFile(managerToken);
  await writeFile(join(a.home, "store", "foreign.txt"), "unrelated");
  await writeFile(join(a.home, "secrets", "hello.json"), "{}");
  await writeFile(join(a.home, "secrets", "pick.json.bad-1"), "{}");
  // The sealed phones and a write of them that a crash left behind.
  const phones = join(a.home, "remote.sealed"), phonesTemp = join(a.home, `remote.sealed.${randomUUID()}.tmp`);
  await writeFile(phones, "{}"); await writeFile(phonesTemp, "{}");
  const staging = join(a.home, "store", ".restore-test01");
  await mkdir(staging); await writeFile(join(staging, "entry-0.json"), "{}");
  await a.api.lock();
  const locked = await a.api.erase.preview();
  check(locked.entries, null); check(locked.word, "BORRAR"); check(locked.hello, true);
  const erased = await settled(a, (await a.api.erase.start({ challenge: locked.challenge, word: "BORRAR", removeCopies: false })).id);
  check(erased.state, "complete");
  check(erased.result, { folder: "default", cosmic: "not_requested", signOut: "not_signed_in" });
  await reject(() => lstat(join(a.home, "logs", "events.jsonl")), "ENOENT");
  check(await readFile(join(a.home, "store", "foreign.txt"), "utf8"), "unrelated");
  await reject(() => lstat(join(a.home, "secrets", "pick.json.bad-1")), "ENOENT");
  await reject(() => lstat(phones), "ENOENT"); await reject(() => lstat(phonesTemp), "ENOENT");
  await reject(() => lstat(staging), "ENOENT");
  await reject(() => lstat(join(a.home, "secrets", "clients", "erase-tester.token")), "ENOENT");
  check(savedToken.equals(await readFile(managerToken)), true);
  const after = await read(registry);
  check(after.every(row => row.app.permissions.length === 0), true);
  check(after.every(row => row.tokenHash === tokens.find(before => before.app.id === row.app.id).tokenHash), true);
  check(after.map(row => [row.app.id, row.app.status]), [["vault-app", "granted"], ["vault-cli", "revoked"], ["erase-tester", "revoked"]]);
  check((await a.api.status()).created, false);
  check((await a.api.settings.get()).language, "es");
  await a.api.create(password);
  check((await a.api.status()).created, true);
  await cli.close().catch(() => {}); await ordinary.close().catch(() => {});

  scenario = "locked shared folder and another dataset";
  const b = await make("writer"), peer = await make("peer", false), folder = join(scratch, "shared-folder");
  await b.api.entries.save(newEntry("note"), 0);
  const root = await move(b, folder);
  const backup = join(scratch, "before-erase.vault");
  await b.api.exportToFile(password, backup, { proof: { masterPassword: password } });
  await peer.api.sync.join(folder, { password });
  await peer.api.entries.save(newEntry("note"), 0);
  await peer.api.sync.now();
  await b.api.sync.now();
  const other = join(folder, "Vault Sync", randomUUID());
  await mkdir(other);
  await writeFile(join(other, "foreign.txt"), "other dataset");
  await writeFile(join(folder, "foreign.txt"), "outside dataset");
  await b.api.lock();
  check((await b.api.erase.preview()).local.shared, true);
  const shared = await settled(b, (await start(b)).id);
  check(shared.result?.folder, "erased");
  await reject(() => lstat(root), "ENOENT");
  const joinSource = await make("join-source"), joinFolder = join(scratch, "join-folder");
  await joinSource.api.entries.save(newEntry("note"), 0);
  await move(joinSource, joinFolder);
  const selection = await b.api.local.inspect(joinFolder, "join");
  await b.api.local.join(selection.selection, { password });
  check((await b.api.entries.list()).length, 1);
  check(await readFile(join(other, "foreign.txt"), "utf8"), "other dataset");
  check(await readFile(join(folder, "foreign.txt"), "utf8"), "outside dataset");
  await reject(() => peer.api.sync.now(), "local_incomplete");
  check((await peer.api.entries.list()).length, 2);
  await reject(() => lstat(root), "ENOENT");

  scenario = "folder foreign file links retry cancel and erase here";
  const c = await make("foreign"), checked = join(scratch, "checked-folder"), data = await move(c, checked);
  const unknown = join(data, "foreign.txt"), descriptor = join(data, "dataset.vsync");
  const snapshot = await readFile(descriptor, "utf8");
  await writeFile(unknown, "intruder");
  const foreign = await settled(c, (await start(c)).id);
  check(foreign.actions, ["retry", "cancel", "erase_here"]);
  check(await readFile(descriptor, "utf8"), snapshot);
  check((await c.api.erase.control(foreign.id, "cancel")).state, "cancelled");
  await c.api.unlock(password); await rm(unknown);
  const saved = `${checked}-parked`;
  await rename(checked, saved);
  await symlink(saved, checked, process.platform === "win32" ? "junction" : "dir");
  const linked = await settled(c, (await start(c)).id);
  check(linked.problem, "folder");
  await rm(checked);
  const missing = await c.api.erase.control(linked.id, "retry");
  check((await settled(c, missing.id)).problem, "folder");
  await c.api.erase.control(linked.id, "erase_here");
  check((await settled(c, linked.id)).result?.folder, "left_untouched");
  check(await readFile(join(saved, "Vault Sync", data.split(/[\\/]/).at(-1), "dataset.vsync"), "utf8"), snapshot);

  scenario = "late foreign file and descriptor last";
  const late = await make("late"), lateRoot = await move(late, join(scratch, "late-folder"));
  const original = fs.promises.unlink;
  let arrival;
  fs.promises.unlink = async path => {
    // The first deletion of the erase itself, not one of the round of sync that runs before it while the vault is still open.
    let open = true; try { late.service.vault.memory.get(late.service.vault.memory.ticket()); } catch { open = false; }
    if (!open && !arrival && String(path).startsWith(join(lateRoot, "writers"))) {
      arrival = join(lateRoot, "writers", "foreign.txt");
      await writeFile(arrival, "late file");
      check((await lstat(join(lateRoot, "dataset.vsync"))).isFile(), true);
    }
    return original(path);
  };
  syncBuiltinESMExports();
  try { check((await settled(late, (await start(late)).id)).result?.folder, "files_remain"); }
  finally { fs.promises.unlink = original; syncBuiltinESMExports(); }
  check(await readFile(arrival, "utf8"), "late file");
  await reject(() => lstat(join(lateRoot, "dataset.vsync")), "ENOENT");

  scenario = "retry restart and barrier";
  const d = await make("restart"), held = join(d.home, "store", "envelope.json");
  const removed = newEntry("note"); await d.api.entries.save(removed, 0); await d.api.entries.remove(removed.id, 1);
  check(await read(join(d.home, "store", `deleted-${removed.id}.json`)), 1);
  fs.promises.unlink = async path => { if (path === held) throw Object.assign(new Error("locked"), { code: "EPERM" }); return original(path); };
  syncBuiltinESMExports();
  let interrupted;
  try {
    interrupted = await settled(d, (await start(d)).id);
    check(interrupted.phase, "vault"); check(interrupted.actions, ["retry"]);
    await reject(() => d.api.status(), "erase_in_progress");
    await reject(() => d.api.create(password), "erase_in_progress");
    await stop(d);
  } finally { fs.promises.unlink = original; syncBuiltinESMExports(); }
  await boot(d);
  check((await d.api.erase.progress(interrupted.id)).state, "complete");
  check((await d.api.status()).created, false);
  check((await cliStatus(d, "status")).some(line => /not created|sin crear/.test(line)), true);
  check((await cliStatus(d, "sync", "status")).some(line => /sync is off|sincronización de Cosmic está desactivada/i.test(line)), true);
  check((await readdir(join(d.home, "store"))).length, 0);
  await d.api.create(password);
  check((await d.api.restoreFromFile(backup, password)).imported, 1);
  for (const finished of [a, b, peer, joinSource, c, late, d]) await stop(finished);

  scenario = "challenge bound to the manager token";
  const owner = await make("caller"), issued = await owner.api.erase.preview();
  let token;
  const otherManager = await connect({ home: owner.home, app: manager, tokens: { async get() { return token; }, async set(value) { token = value; } } });
  await reject(() => otherManager.erase.start({ challenge: issued.challenge, word: issued.word, removeCopies: false }), "erase_changed");
  check((await otherManager.status()).created, true);
  await otherManager.close(); await stop(owner);

  scenario = "barrier ends active import pending approvals and a running command";
  const traffic = await make("traffic"), lyra = await present(traffic, { id: "lyra", kind: "cosmic", name: "Synthetic key caller" });
  const requester = await present(traffic, { id: "requester", kind: "app", name: "Synthetic approval caller" });
  const nova = await present(traffic, { id: "nova", kind: "cosmic", name: "Synthetic run caller" });
  await traffic.api.apps.allow("requester"); await requester.present();
  await lyra.keys.pick(); await requester.permissions.request();
  const previewTraffic = await traffic.api.erase.preview();
  const originalSpawn = childProcess.spawn, originalKill = process.kill;
  const processId = 2147483647, command = new EventEmitter();
  let stopped = false;
  command.pid = processId; command.exitCode = null; command.signalCode = null;
  command.stdout = new PassThrough(); command.stderr = new PassThrough();
  command.kill = () => {
    if (!stopped) { stopped = true; command.signalCode = "SIGKILL"; queueMicrotask(() => command.emit("close", null, "SIGKILL")); }
    return true;
  };
  childProcess.spawn = (file, args, options) => {
    if (file === process.execPath) return command;
    if (basename(file).toLowerCase() === "taskkill.exe" && args.includes(String(processId))) {
      const helper = new EventEmitter(); queueMicrotask(() => { command.kill(); helper.emit("exit", 0); }); return helper;
    }
    return originalSpawn(file, args, options);
  };
  process.kill = (pid, signal) => {
    if (pid === -processId) return command.kill();
    return originalKill(pid, signal);
  };
  const importEntered = Promise.withResolvers(), importRelease = Promise.withResolvers(), importer = traffic.service.vault.importer;
  const originalImport = importer.text;
  importer.text = async function (...args) { importEntered.resolve(); await importRelease.promise; return originalImport.apply(this, args); };
  syncBuiltinESMExports();
  try {
    const actor = traffic.service.apps.list().find(app => app.id === "nova");
    const run = traffic.service.runs.submit(actor, { commands: [[process.execPath, "-v"]], cwd: scratch, env: {}, project: "Synthetic project" });
    traffic.service.runs.start(run.id, {});
    const importing = traffic.api.import("chrome", "name,url,username,password\nSynthetic,https://example.invalid,demo,synthetic");
    const rejectedImport = reject(() => importing, "locked");
    await importEntered.promise;
    const startTraffic = traffic.api.erase.start({ challenge: previewTraffic.challenge, word: previewTraffic.word, removeCopies: false });
    while (!stopped) await new Promise(done => setTimeout(done, 20));
    check((await traffic.api.erase.progress()).phase, "quiescing");
    check(traffic.service.prompts.pending().length, 0);
    check(stopped, true);
    importRelease.resolve();
    await rejectedImport;
    check((await settled(traffic, (await startTraffic).id)).state, "complete");
    await reject(() => requester.apps.self(), "revoked");
    await lyra.close(); await nova.close(); await requester.close().catch(() => {});
  } finally {
    importRelease.resolve(); importer.text = originalImport; childProcess.spawn = originalSpawn; process.kill = originalKill; syncBuiltinESMExports();
  }

  if (process.platform !== "win32") console.log("Skipped on this system: an erase that aborts a running Windows Hello proof (needs Windows Hello).");
  if (process.platform === "win32") {
    scenario = "erase aborts active Windows Hello proof";
    const proof = await make("hello-proof"), proving = Promise.withResolvers();
    let aborted = false;
    childProcess.spawn = (file, args = [], options) => {
      const verb = args[0];
      if (basename(file).toLowerCase() !== "vault-helper.exe" || !["hello-available", "hello-verify", "dpapi-protect", "dpapi-unprotect"].includes(verb)) return originalSpawn(file, args, options);
      const child = new EventEmitter(); child.stdout = new PassThrough();
      child.kill = () => { aborted = true; child.stdout.end(); queueMicrotask(() => child.emit("close", 1)); return true; };
      let input = "";
      child.stdin = new Writable({
        write(chunk, _encoding, done) { input += chunk; done(); },
        final(done) {
          done();
          if (verb === "hello-verify") { proving.resolve(); return; }
          queueMicrotask(() => { child.stdout.end(`${JSON.stringify(verb === "hello-available" ? { available: true } : { data: JSON.parse(input).data })}\n`); child.emit("close", 0); });
        },
      });
      return child;
    };
    syncBuiltinESMExports();
    try {
      await proof.api.hello.enable(password); await proof.api.lock();
      const preview = await proof.api.erase.preview();
      const unlocking = proof.api.hello.unlock("1").then(() => "unexpected_success", error => error.code);
      await proving.promise;
      const operation = await proof.api.erase.start({ challenge: preview.challenge, word: preview.word, removeCopies: false });
      check((await settled(proof, operation.id)).state, "complete");
      check(aborted, true);
      check((await unlocking) !== "unexpected_success", true);
    } finally { childProcess.spawn = originalSpawn; syncBuiltinESMExports(); }
  }

  scenario = "legacy cosmic removal retry after lost delete";
  quantum = await fakeQuantum();
  const legacy = await make("legacy"), otherDevice = await make("legacy-peer", false), email = "erase@example.invalid";
  await signIn(legacy, email); await legacy.api.sync.setupQuantum();
  await signIn(otherDevice, email); await otherDevice.api.sync.joinQuantum({ password });
  const cloud = JSON.parse(await readFile(join(legacy.home, "sync", "state.json"), "utf8"));
  const objects = quantum.account(email).datasets.get(cloud.datasetId), owned = `writers/${cloud.deviceId}/`, put = newEntry("note");
  await legacy.api.entries.save(put, 0);
  await legacy.api.sync.now();
  const peers = [...objects.keys()].filter(name => !name.startsWith(owned)).sort();
  const originalFetch = globalThis.fetch;
  let lost = false;
  globalThis.fetch = async (url, options) => {
    const response = await originalFetch(url, options);
    if (!lost && options?.method === "DELETE" && String(url).includes(`/objects/${owned}`)) {
      lost = true; await response.body.cancel();
      throw new Error("synthetic_lost_reply");
    }
    return response;
  };
  try {
    const started = await start(legacy, { removeCopies: true }), paused = await settled(legacy, started.id);
    check(paused.actions, ["retry", "skip", "cancel"]);
    check(lost, true);
    check((await legacy.service.vault.store.envelope()).state !== null, true);
    await legacy.api.erase.control(started.id, "retry");
    check((await settled(legacy, started.id)).result?.cosmic, "this_device_only");
    check([...objects.keys()].sort(), peers);
    check(quantum.counters.revoke, 1);
  } finally { globalThis.fetch = originalFetch; }

  scenario = "offline Cosmic cancel and skip";
  const offline = await make("offline");
  await signIn(offline, "offline-erase@example.invalid");
  await offline.api.sync.setupQuantum();
  globalThis.fetch = (url, options) => String(url).startsWith(`${quantum.api}/v1/datasets`) ? Promise.reject(new Error("synthetic_offline")) : originalFetch(url, options);
  try {
    const paused = await settled(offline, (await start(offline, { removeCopies: true })).id);
    check(paused.actions, ["retry", "skip", "cancel"]);
    check((await offline.api.erase.control(paused.id, "cancel")).state, "cancelled");
    check((await offline.api.status()).created, true);
    await offline.api.unlock(password);
    const skipped = await settled(offline, (await start(offline, { removeCopies: true })).id);
    await offline.api.erase.control(skipped.id, "skip");
    check((await settled(offline, skipped.id)).result?.cosmic, "left_behind");
    check(quantum.account("offline-erase@example.invalid").datasets.size, 1);
  } finally { globalThis.fetch = originalFetch; }

  scenario = "signed in with sync off and unconfirmed sign-out";
  const accountOnly = await make("account-only");
  await signIn(accountOnly, "account-only@example.invalid");
  const preview = await accountOnly.api.erase.preview();
  check(preview.cosmic, { sync: false, signedIn: true, email: "account-only@example.invalid", syncEmail: null });
  globalThis.fetch = (url, options) => String(url).endsWith("/v1/oauth/revoke") ? Promise.reject(new Error("synthetic_offline")) : originalFetch(url, options);
  try {
    const complete = await settled(accountOnly, (await start(accountOnly)).id);
    check(complete.result?.signOut, "unconfirmed");
    check((await accountOnly.api.account.status()).signedIn, false);
  } finally { globalThis.fetch = originalFetch; }
  console.log(`Vault erase passed ${checks} checks.`);
} catch (error) {
  process.exitCode = 1;
  const code = /^[a-zA-Z_]+$/.test(error?.code ?? "") ? error.code : "operation";
  const at = String(error?.stack ?? "").split("\n").find(line => /erase\.test\.mjs:\d+/.test(line))?.match(/erase\.test\.mjs:\d+/)?.[0];
  console.error(`Vault erase failed: ${scenario} ${code} ${at ?? ""}.`);
} finally {
  for (const v of profiles) await stop(v).catch(() => undefined);
  await quantum?.close();
  await rm(scratch, { recursive: true, force: true });
}
