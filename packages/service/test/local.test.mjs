import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { decrypt, newEntry } from "vault-core";
import { startService } from "../src/server.ts";
import { FolderTransport } from "../src/sync.ts";
import { connect } from "../../client/dist/index.js";
import { createEntries } from "../../app/src/main/entries.ts";
import { fakeQuantum } from "./fake-quantum.mjs";
import { main } from "../../cli/src/main.ts";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-local-")), password = "Synthetic local test password";
const services = [], clients = [];
let scenario = "setup", checks = 0, clock = Date.now();
const check = (value, expected) => { assert.deepEqual(value, expected); checks++; };
const rejects = async (run, code) => { await assert.rejects(run, error => error?.code === code); checks++; };
const absent = async path => { await assert.rejects(() => fs.promises.lstat(path), error => error?.code === "ENOENT"); checks++; };
const folder = async name => { const path = join(scratch, name); await mkdir(path); return path; };
const tokens = () => { let held; return { async get() { return held; }, async set(value) { held = value; } }; };
const manager = { id: "vault-app", name: "Synthetic Local manager", kind: "cosmic" };
const client = async (home, app, token = tokens()) => { const api = await connect({ home, app, tokens: token }); clients.push(api); return api; };
const open = async home => { const service = await startService({ home, now: () => clock, idleMs: 1e12, presenceMs: 1e12 }); services.push(service); const token = tokens(); return { home, service, token, api: await client(home, manager, token) }; };
const make = async (name, created = true) => { const person = await open(join(scratch, name)); if (created) person.kit = await person.api.create(password); return person; };
const stop = async person => { await person.api.close(); await person.service.shutdown(); };
const reopen = async person => { Object.assign(person, await open(person.home)); await person.api.unlock(password); };
const state = async person => JSON.parse(await readFile(join(person.home, "sync", "state.json"), "utf8"));
const dataset = (path, header) => join(path, "Vault Sync", header.datasetId);
const change = async (person, path) => { const view = await person.api.local.status(), selection = await person.api.local.inspect(path, "move"); return person.api.local.change(selection.selection, view.revision); };
const useDefault = async person => person.api.local.default((await person.api.local.status()).revision);
const retry = async person => person.api.local.retry((await person.api.local.status()).revision);
const joinFolder = async (person, path, secret = { password }) => person.api.local.join((await person.api.local.inspect(path, "join")).selection, secret);
const entries = async person => (await person.api.entries.list()).map(row => row.entry.id).sort();
const key = person => person.service.vault.memory.get(person.service.vault.memory.ticket());
const add = async (person, count) => {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const row = newEntry(i === 0 ? "doc" : "note"); row.title = `Synthetic local entry ${i}`;
    if (i === 0) { const { ids } = await person.api.chunks.put([Buffer.from("synthetic attachment").toString("base64")]); row.files = [{ id: randomUUID(), name: "synthetic.bin", type: "application/octet-stream", size: 20, chunks: ids }]; }
    await person.api.entries.save(row, 0); rows.push(row);
  }
  return rows;
};
const assertStore = async (person, rows) => {
  check((await person.api.status()).created, true); check(await entries(person), rows.map(row => row.id).sort());
  for (const row of rows) for (const attachment of row.files) for (const id of attachment.chunks) {
    const bytes = await decrypt(key(person), await person.service.vault.store.getChunk(id), `chunk:${id}`);
    try { check(bytes.length, 20); check(Buffer.from(bytes).equals(Buffer.from("synthetic attachment")), true); } finally { bytes.fill(0); }
  }
};
const fault = async (run, inject) => {
  const original = FolderTransport.prototype.write;
  FolderTransport.prototype.write = async function (name, ...args) { await inject(this, name); return original.call(this, name, ...args); };
  try { return await run(); } finally { FolderTransport.prototype.write = original; }
};

try {
  scenario = "path refusals and one-use selection";
  const pilot = await make("pilot"), selected = await folder("selection");
  await mkdir(join(pilot.home, "nested"));
  const alias = join(scratch, "alias"); await symlink(selected, alias, process.platform === "win32" ? "junction" : "dir");
  for (const [path, code] of [["relative", "local_relative"], [process.platform === "win32" ? "C:relative" : "~/relative", "local_relative"], [scratch, "local_inside_home"], [join(pilot.home, "nested"), "local_inside_home"], [parse(scratch).root, "local_unsafe"], [alias, "local_unsafe"], [`${selected}/../selection`, "local_unsafe"], [join(scratch, "x".repeat(256)), "local_too_long"], [process.platform === "win32" ? process.env.SystemRoot : "/etc", "local_system"]]) await rejects(() => pilot.api.local.inspect(path, "move"), code);
  const originalAccess = fs.promises.access;
  fs.promises.access = async (path, ...options) => { if (path === selected) throw Object.assign(new Error(), { code: "EACCES" }); return originalAccess(path, ...options); }; syncBuiltinESMExports();
  try { await rejects(() => pilot.api.local.inspect(selected, "move"), "local_permission"); }
  finally { fs.promises.access = originalAccess; syncBuiltinESMExports(); }
  const prior = await pilot.api.local.status(), selection = await pilot.api.local.inspect(selected, "move");
  await rename(selected, `${selected}-original`); await mkdir(selected);
  await rejects(() => pilot.api.local.change(selection.selection, prior.revision), "local_changed");
  await rejects(() => pilot.api.local.change(selection.selection, prior.revision), "local_changed");
  check((await pilot.api.local.status()).isDefault, true);
  const multi = await folder("multiple"); for (const name of [randomUUID(), randomUUID()]) await mkdir(join(multi, "Vault Sync", name), { recursive: true });
  await rejects(() => pilot.api.local.inspect(multi, "move"), "local_multiple");

  scenario = "four moves with empty single and many entries";
  for (const count of [0, 1, 32]) {
    const person = await make(`owner-${count}`), peer = await make(`peer-${count}`, false), a = await folder(`first-${count}`), b = await folder(`second-${count}`), rows = await add(person, count);
    await writeFile(join(a, "unrelated.txt"), "synthetic outside file");
    scenario = "home to external";
    check((await change(person, a)).problem, null); await assertStore(person, rows);
    scenario = "join before a peer moves";
    await joinFolder(peer, a); await assertStore(peer, rows);
    await person.api.sync.now(); const first = await state(person);
    scenario = "external to empty external";
    check((await change(person, b)).problem, null); check((await person.api.local.status()).path, b); await assertStore(person, rows);
    await absent(join(dataset(a, first), "writers", first.deviceId)); await assertStore(peer, rows);
    check(await readFile(join(a, "unrelated.txt"), "utf8"), "synthetic outside file");
    scenario = "external to existing same vault";
    const second = await state(person); check((await change(person, a)).problem, null); await assertStore(person, rows);
    await absent(dataset(b, second));
    scenario = "external to home";
    check((await useDefault(person)).problem, null); check((await person.api.local.status()).isDefault, true); await assertStore(person, rows);
    check((await peer.api.local.status()).path, a);
    await stop(person); await stop(peer);
  }

  for (const dual of [false, true]) {
    scenario = `undo before sync, move and pin, Cosmic ${dual}`;
    const owner = await make(`undo-${dual}`), peer = await make(`undo-peer-${dual}`, false), next = await make(`undo-next-${dual}`, false);
    const a = await folder(`undo-first-${dual}`), b = await folder(`undo-second-${dual}`), note = newEntry("note"), app = createEntries({ service: () => owner.api, undoMs: 600000 });
    const row = person => person.api.entries.get(note.id), q = dual && await fakeQuantum(), cloud = dual && await make("undo-cloud", false);
    try {
      note.title = "Original"; await owner.api.entries.save(note, 0); await change(owner, a);
      if (dual) {
        for (const person of [owner, cloud]) {
          const request = await person.api.sync.quantum.signIn(q.api, q.api);
          check((await fetch(q.issue(request.url, "undo@cosmic.invalid").callback)).ok, true); await person.api.sync.quantum.wait(request.id);
          if (person === owner) await owner.api.sync.setupQuantum(); else await cloud.api.sync.joinQuantum({ password });
        }
      }
      await joinFolder(peer, a); await owner.api.sync.now(); check((await row(peer)).entry.title, "Original");
      await owner.api.entries.save({ ...note, title: "Edited" }, 1);
      check((await app.remove(note.id, 2)).undo, true); check((await app.undo(note.id)).ok, true);
      check((await row(owner)).version > 2, true); await rejects(() => owner.api.entries.save(note, 2), "conflict");
      await owner.api.sync.now();
      for (const person of dual ? [peer, cloud] : [peer]) { await person.api.sync.now(); check((await row(person)).entry.title, "Edited"); }
      await change(owner, b); await joinFolder(next, b);
      const pinned = await row(next); check(pinned.entry.title, "Edited"); await next.api.entries.save({ ...pinned.entry, favorite: true }, pinned.version);
      await next.api.sync.now(); const status = await owner.api.sync.now(), latest = await row(owner);
      check([latest.entry.title, latest.entry.favorite, status.pending, status.conflicts], ["Edited", true, 0, 0]);

      scenario = `undo across a published deletion, Cosmic ${dual}`;
      check((await app.remove(note.id, latest.version)).undo, true); await owner.api.sync.now(); await next.api.sync.now();
      await rejects(() => row(next), "not_found");
      check((await app.undo(note.id)).ok, true); check((await row(owner)).version > latest.version, true);
      await owner.api.sync.now(); check((await next.api.sync.now()).pending, 0); check((await row(next)).version > pinned.version + 1, true);

      scenario = `legacy undo reused a version, Cosmic ${dual}`;
      const prior = await row(owner), path = join(owner.home, "store", `entry-${note.id}.json`);
      await owner.api.entries.save({ ...prior.entry, title: "Legacy edit" }, prior.version);
      const stored = JSON.parse(await readFile(path, "utf8")); stored.version = prior.version; await writeFile(path, JSON.stringify(stored));
      // The service's own background round may reach the edit before this explicit one does (seen under load in Cosmic mode): only the outcome is checked.
      await owner.api.sync.now(); const settled = await owner.api.sync.status(); check([settled.pending, settled.conflicts], [0, 1]);
      await next.api.sync.now(); check((await row(next)).entry.title, "Legacy edit");
      const [conflict] = await owner.api.sync.conflicts(); await owner.api.sync.restore(conflict.id);
      check((await row(owner)).entry.title, "Edited");
    } finally {
      app.forget(); for (const person of [owner, peer, next, cloud]) if (person) await stop(person);
      if (q) await q.close();
    }
  }

  scenario = "different vault and failed joins";
  const vacant = await make("vacant-join", false), empty = await folder("join-empty");
  await rejects(() => vacant.api.local.inspect(empty, "join"), "local_empty");
  const incomplete = await folder("join-incomplete"), descriptor = join(incomplete, "Vault Sync", randomUUID(), "dataset.vsync");
  await mkdir(dirname(descriptor), { recursive: true });
  await rejects(() => vacant.api.local.inspect(incomplete, "join"), "local_incomplete");
  await writeFile(descriptor, '{"format":"vault-sync","version":999}');
  await rejects(() => vacant.api.local.inspect(incomplete, "join"), "local_unsupported_format");
  check((await vacant.api.status()).created, false); await stop(vacant);
  const foreign = await make("foreign"), foreignPath = await folder("foreign-target");
  const sourceRows = await add(foreign, 1); await change(foreign, foreignPath);
  const foreignState = await state(foreign), wrong = await make("wrong", false);
  await rejects(() => pilot.api.local.inspect(foreignPath, "move"), "local_different_vault");
  await rejects(() => joinFolder(wrong, foreignPath, { password: "Synthetic incorrect local credential" }), "locked");
  check((await wrong.api.status()).created, false); await absent(join(wrong.home, "store", "envelope.json"));
  const chunk = sourceRows[0].files[0].chunks[0], blob = join(dataset(foreignPath, foreignState), "writers", foreignState.deviceId, foreignState.generationId, "blobs", `${chunk}.vsync`);
  await rename(blob, `${blob}.hidden`); clock += 2000;
  try { await rejects(() => joinFolder(wrong, foreignPath), "local_incomplete"); check((await wrong.api.status()).created, false); await absent(join(wrong.home, "store", "envelope.json")); }
  finally { await rename(`${blob}.hidden`, blob); }
  await joinFolder(wrong, foreignPath, { recovery: foreign.kit.recovery }); await assertStore(wrong, sourceRows);
  await stop(foreign); await stop(wrong); await stop(pilot);

  scenario = "failed copy and concurrent edit";
  const writer = await make("writer"), base = await folder("base"), rows = await add(writer, 2); await change(writer, base);
  for (const [failure, issue] of [["ENOSPC", "local_full"], ["EBUSY", "local_locked"], ["ENOENT", "local_missing"]]) {
    const target = await folder(`fault-${failure}`); let injected = false;
    await rejects(() => fault(() => change(writer, target), async (transport, name) => {
      if (!injected && transport.root.startsWith(target) && name.includes("/checkpoints/")) {
        injected = true;
        if (failure === "ENOENT") await rename(target, `${target}-parked`);
        throw Object.assign(new Error(), { code: failure });
      }
    }), issue);
    check(injected, true); check((await writer.api.local.status()).path, base); await assertStore(writer, rows);
    if (failure === "ENOENT") await absent(target);
  }
  const editTarget = await folder("concurrent-target"), later = newEntry("note"); later.title = "Synthetic arriving edit";
  let edited = false;
  await fault(() => change(writer, editTarget), async (transport, name) => {
    if (!edited && transport.root.startsWith(editTarget) && name.includes("/checkpoints/")) { edited = true; await writer.api.entries.save(later, 0); }
  });
  rows.push(later); check(edited, true); check((await writer.api.local.status()).path, editTarget); await assertStore(writer, rows);
  const editedPeer = await make("edited-peer", false); await joinFolder(editedPeer, editTarget); await assertStore(editedPeer, rows);

  scenario = "missing and replaced folder";
  const parked = `${editTarget}-parked`;
  await rename(editTarget, parked); check((await writer.api.local.status()).state, "missing");
  const pending = newEntry("note"); pending.title = "Synthetic offline edit"; await writer.api.entries.save(pending, 0);
  check((await retry(writer)).state, "missing"); await absent(editTarget);
  await mkdir(editTarget); check((await retry(writer)).state, "changed"); check(await readdir(editTarget), []);
  await rmdir(editTarget); await rename(parked, editTarget);
  check((await retry(writer)).state, "ready"); await editedPeer.api.sync.now(); check((await entries(editedPeer)).includes(pending.id), true);

  scenario = "failed cleanup retries after the switch";
  const old = await state(writer), originalUnlink = fs.promises.unlink;
  fs.promises.unlink = async (path, ...args) => { if (path.startsWith(join(dataset(editTarget, old), "writers", old.deviceId))) throw Object.assign(new Error(), { code: "EBUSY" }); return originalUnlink(path, ...args); }; syncBuiltinESMExports();
  try { check((await useDefault(writer)).problem, "local_cleanup"); check((await writer.api.local.status()).path, writer.home); check((await retry(writer)).problem, "local_cleanup"); }
  finally { fs.promises.unlink = originalUnlink; syncBuiltinESMExports(); }
  check((await retry(writer)).problem, null); await absent(join(dataset(editTarget, old), "writers", old.deviceId));
  check((await editedPeer.api.local.status()).path, editTarget);
  await stop(writer); await stop(editedPeer);

  scenario = "an old folder that is gone asks for nothing and is cleaned when it returns";
  const mover = await make("gone-mover"), gone = await folder("gone-target"), away = join(scratch, "gone-away"), moved = await add(mover, 1);
  await change(mover, gone); const left = await state(mover); await rename(gone, away);
  check((await useDefault(mover)).problem, null); check((await retry(mover)).problem, null); await absent(gone);
  await mkdir(gone); check((await retry(mover)).problem, null); check(await readdir(gone), []); await rmdir(gone);
  await stop(mover); Object.assign(mover, await open(mover.home)); await mover.api.unlock(password); check((await mover.api.local.status()).problem, null);
  await rename(away, gone); check((await retry(mover)).problem, null); await absent(join(dataset(gone, left), "writers", left.deviceId));
  await assertStore(mover, moved); await stop(mover);

  scenario = "installed state formats";
  for (const format of [1, 2]) {
    const v = await make(`installed-${format}`), path = await folder(`installed-target-${format}`), fixture = await add(v, 1); await change(v, path); await stop(v);
    const header = await state(v); delete header.local; delete header.shared;
    if (format === 1) { header.format = 1; delete header.origin; delete header.quantum; }
    await writeFile(join(v.home, "sync", "state.json"), JSON.stringify(header));
    Object.assign(v, await open(v.home)); check((await v.api.local.status()).path, path); check((await v.api.status()).created, true);
    await v.api.unlock(password); check((await retry(v)).state, "ready"); await assertStore(v, fixture); check((await state(v)).datasetId, header.datasetId);
    await useDefault(v); check((await readdir(dataset(path, header))).includes("dataset.vsync"), true); await stop(v);
  }

  scenario = "retained losers survive a fresh join";
  const winner = await make("winner"), loser = await make("loser", false), conflictFolder = await folder("conflicts"), [record] = await add(winner, 1);
  await change(winner, conflictFolder); await joinFolder(loser, conflictFolder);
  for (const [v, note] of [[winner, "Synthetic winner revision"], [loser, "Synthetic loser revision"]]) {
    const row = await v.api.entries.get(record.id); await v.api.entries.save({ ...row.entry, note }, row.version);
  }
  await loser.api.sync.now(); clock++; await winner.api.sync.now(); check((await winner.api.sync.conflicts()).length, 1);
  const complete = await folder("conflict-checkpoint"); await change(winner, complete);
  const newcomer = await make("newcomer", false); await joinFolder(newcomer, complete);
  const retained = await newcomer.api.sync.conflicts(); check(retained.length, 1); await newcomer.api.sync.restore(retained[0].id); await assertStore(newcomer, [record]);
  for (const person of [winner, loser, newcomer]) await stop(person);

  scenario = "manager access and presence on every route";
  const role = await make("roles"), ordinary = { id: "synthetic-local-other", kind: "app", name: "Synthetic ordinary caller" };
  const ordinaryToken = tokens(), other = await client(role.home, ordinary, ordinaryToken); await role.api.apps.allow(ordinary.id);
  const agentToken = tokens(); await client(role.home, { id: "synthetic-local-agent", kind: "agent", name: "Synthetic agent" }, agentToken); await role.api.apps.allow("synthetic-local-agent");
  const urls = ["local", "local/inspect", "local/change", "local/default", "local/retry", "local/join", "account", "account/disconnect"];
  const bodies = [null, { path: selected, purpose: "move" }, { selection: randomUUID(), revision: 1 }, { revision: 1 }, { revision: 1 }, { selection: randomUUID(), password }, null, { removeCopies: false, signOut: false }];
  const request = async (index, token) => { const body = bodies[index]; const response = await fetch(`http://127.0.0.1:${role.service.port}/v1/${urls[index]}`, { method: body ? "POST" : "GET", headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return [(await response.json()).error?.code ?? null, response.status]; };
  for (let i = 0; i < urls.length; i++) { check(await request(i, undefined), ["unauthenticated", 401]); check(await request(i, await ordinaryToken.get()), ["forbidden", 403]); check(await request(i, await agentToken.get()), ["forbidden", 403]); }
  await other.close(); await role.api.apps.revoke(ordinary.id);
  for (let i = 0; i < urls.length; i++) check(await request(i, await ordinaryToken.get()), ["revoked", 403]);
  await role.api.close();
  for (let i = 0; i < urls.length; i++) check(await request(i, await role.token.get()), bodies[i] ? ["not_present", 403] : [null, 200]);
  await stop(role);

  scenario = "signed out account and signed in with sync off or on";
  const q = await fakeQuantum(), account = await make("account"), email = "synthetic-local@cosmic.invalid";
  try {
    const out = await account.api.account.status(); check([out.signedIn, out.email, out.storage, out.sync], [false, null, null, false]);
    const request = await account.api.sync.quantum.signIn(q.api, q.api); check((await fetch(q.issue(request.url, email).callback)).ok, true); await account.api.sync.quantum.wait(request.id);
    const off = await account.api.account.status(); check([off.signedIn, off.email, off.displayName, off.sync, off.storage.pool], [true, email, null, false, 100000000]);
    scenario = "account name and stale storage";
    q.account(email).displayName = "Synthetic Account"; clock = Math.max(clock, Date.now()) + 60001;
    check((await account.api.account.status()).displayName, "Synthetic Account");
    q.controls.bootstrapFailure = 100; clock += 60001;
    const stale = await account.api.account.status(); check(stale.storageStale, true); check(stale.storage, off.storage); q.controls.bootstrapFailure = 0;
    scenario = "exclusive Cosmic sync and disconnect choices";
    const external = await folder("cosmic-guard"); await change(account, external);
    await rejects(() => account.api.sync.switchToQuantum(), "sync_configured");
    await useDefault(account); await account.api.sync.setupQuantum();
    const on = await account.api.account.status(); check([on.sync, on.computers, on.pending, on.problem], [true, 1, 0, null]); check(typeof on.lastSynced, "string");
    const before = await state(account);
    const paused = await account.api.account.disconnect({ removeCopies: false, signOut: false });
    check([paused.signedIn, paused.sync], [true, false]);
    const rows = await add(account, 1);
    await account.api.sync.setupQuantum();
    check((await state(account)).datasetId, before.datasetId);
    check((await account.api.account.status()).pending, 0);
    await assertStore(account, rows);
    const disconnected = await account.api.account.disconnect({ removeCopies: true, signOut: false }); check([disconnected.signedIn, disconnected.sync], [true, false]);
    await rejects(() => account.api.sync.setupQuantum(), "sync_resume_unverified");
    await assertStore(account, rows);
    const signedOut = await account.api.account.disconnect({ removeCopies: false, signOut: true }); check([signedOut.signedIn, signedOut.email, signedOut.storage], [false, null, null]);
  } finally { await q.close(); await stop(account); }

  scenario = "localized Local CLI and folder aliases";
  const cliOwner = await make("local-cli"), cliJoin = await make("local-cli-join", false), cliPath = await folder("local-cli-target");
  const previousHome = process.env.VAULT_HOME, previousLocale = process.env.LC_ALL, shown = [];
  let interactive = true, answers = [];
  const io = { isTTY: () => interactive, ask: async () => answers.shift() ?? "", write: value => shown.push(value), error: value => shown.push(value), out() {}, err() {} };
  try {
    process.env.VAULT_HOME = cliOwner.home;
    for (const language of ["en", "es"]) {
      process.env.LC_ALL = language; shown.length = 0;
      check(await main(["local", "--help"], io), 0); check(shown[0].includes(language === "en" ? "<folder>" : "<carpeta>"), true);
      answers = [language === "en" ? "yes" : "s"]; shown.length = 0;
      check(await main(["local", "change", "relative", "--terminal"], io), 1);
      check(shown.at(-1).includes(language === "en" ? "full folder path" : "ruta completa"), true);
    }
    process.env.LC_ALL = "en"; interactive = false;
    check(await main(["sync", "setup", cliPath], io), 1); check(await readdir(cliPath), []);
    interactive = true; answers = ["yes", password];
    check(await main(["sync", "setup", cliPath, "--terminal"], io), 0);
    process.env.VAULT_HOME = cliJoin.home; answers = ["yes", password];
    check(await main(["sync", "join", cliPath], io), 0); check((await cliJoin.api.status()).created, true);
  } finally {
    if (previousHome === undefined) delete process.env.VAULT_HOME; else process.env.VAULT_HOME = previousHome;
    if (previousLocale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = previousLocale;
    await stop(cliOwner); await stop(cliJoin);
  }

  scenario = "repair after process stops at each journal boundary";
  for (const phase of ["prepared", "copying", "verifying", "switching", "previous", "installed", "state pointer", "cleanup"]) {
    const owner = await make(`crash-${phase}`), a = await folder(`crash-old-${phase}`), b = await folder(`crash-new-${phase}`), rows = await add(owner, 2);
    await change(owner, a); await stop(owner);
    const childCode = `
      try {
        await import('./test/guard.mjs'); await import('./packages/service/test/privacy-fixture.mjs');
        const { startService } = await import('./packages/service/src/server.ts');
        const { Local } = await import('./packages/service/src/local.ts');
        const { unlock } = await import('vault-core');
        const { join } = await import('node:path'), { default: fs } = await import('node:fs');
        const { LOCAL_TEST_HOME, LOCAL_TEST_TARGET, LOCAL_TEST_PHASE } = process.env;
        const service = await startService({ home: LOCAL_TEST_HOME, idleMs: 1e12, presenceMs: 1e12 });
        const opened = await unlock((await service.vault.store.envelope()).state, 'Synthetic local test password');
        opened.bytes.fill(0); service.vault.memory.open(opened.key, service.vault.memory.ticket());
        for (const [method, checkpoint] of [['begin', 'prepared'], ['phase', null], ['committed', 'cleanup']]) {
          const original = Local.prototype[method];
          Local.prototype[method] = function (...args) { const result = original.apply(this, args); if ((checkpoint ?? args[0]) === LOCAL_TEST_PHASE) process.exit(73); return result; };
        }
        const rename = fs.renameSync, root = join(LOCAL_TEST_HOME, 'sync');
        fs.renameSync = function (from, to) {
          rename.call(this, from, to);
          if (!fs.existsSync(join(root, 'local-move.json'))) return;
          if (LOCAL_TEST_PHASE === 'previous' && to === join(root, 'previous') || LOCAL_TEST_PHASE === 'installed' && to === join(LOCAL_TEST_HOME, 'store') || LOCAL_TEST_PHASE === 'state pointer' && to === join(root, 'state.json')) process.exit(73);
        };
        const { selection } = await service.sync.localInspect(LOCAL_TEST_TARGET, 'move', 'vault-cli');
        await service.sync.localChange(selection, (await service.sync.localStatus()).revision, 'vault-cli', () => {});
        process.exit(74);
      } catch { process.exit(75); }
    `;
    const exit = await new Promise((done, fail) => { const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], { cwd: new URL("../../../", import.meta.url), env: { ...process.env, LOCAL_TEST_HOME: owner.home, LOCAL_TEST_TARGET: b, LOCAL_TEST_PHASE: phase }, windowsHide: true, stdio: "ignore", signal: AbortSignal.timeout(60000) }); child.once("exit", done); child.once("error", fail); });
    check(exit, 73); await reopen(owner); const expected = ["state pointer", "cleanup"].includes(phase) ? b : a;
    check((await owner.api.local.status()).path, expected); await assertStore(owner, rows);
    check((await retry(owner)).path, expected); await assertStore(owner, rows);
    await stop(owner);
  }
  console.log(`Vault Local and account: ${checks} checks passed.`);
} catch (error) {
  const code = ["ERR_ASSERTION", "ENOENT", "EACCES", "EPERM", "local_changed", "local_cleanup", "local_verify", "local_incomplete", "sync_changed", "invalid", "unavailable", "locked", "forbidden", "not_present", "revoked", "unauthenticated"].includes(error?.code) ? error.code : "operation";
  console.error(`Vault Local and account failed at ${scenario}: ${code}.`);
  throw new Error("local_test_failed");
} finally {
  for (const api of clients) await api.close().catch(() => {});
  for (const service of services) await service.shutdown();
  assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 10 });
}
