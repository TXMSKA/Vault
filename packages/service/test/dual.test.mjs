import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { startService } from "../src/server.ts";
import { FolderTransport } from "../src/sync.ts";
import { QuantumTransport } from "../src/quantum.ts";
import { connect } from "../../client/dist/index.js";
import { newEntry } from "vault-core";
import { fakeQuantum } from "./fake-quantum.mjs";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-dual-")), services = [], clients = [], password = "Synthetic dual master password", nextPassword = "Synthetic next dual password", quantum = await fakeQuantum();
let checks = 0, stage = "fake Cosmic", now = Date.now();
const app = { id: "vault-app", name: "Synthetic dual app", kind: "cosmic" }, reject = (run, code) => assert.rejects(run, error => error?.code === code);
const tokens = () => { let token; return { async get() { return token; }, async set(value) { token = value; } }; };
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
// Every transport call of every computer passes here: a test can make one destination fail, or stop the whole process at a chosen step, and counts what was published.
const counts = { folder: 0, cosmic: 0 }, hooks = { folder: null, cosmic: null, dead: false };
for (const [place, proto] of [["folder", FolderTransport.prototype], ["cosmic", QuantumTransport.prototype]]) for (const method of ["list", "read", "write", "remove"]) {
  const original = proto[method];
  proto[method] = async function (...args) { if (hooks.dead) throw Object.assign(new Error("synthetic_dead"), { code: "EIO" }); await hooks[place]?.(method, args[0], this); const result = await original.apply(this, args); if (method === "write" && result) counts[place]++; return result; };
}
const published = () => counts.folder + counts.cosmic;
// A pulse the server starts by itself must never overlap one a test asks for.
const gate = v => { const engine = v.service.sync, pulse = engine.pulse; let tail = Promise.resolve(); engine.pulse = function (...args) { if (v.mute && !v.explicit) return Promise.resolve(); const run = tail.then(() => pulse.apply(this, args)); tail = run.catch(() => {}); return run; }; };
const wrap = api => new Proxy(api, { get(target, key) { const value = target[key]; return value && typeof value === "object" ? wrap(value) : typeof value === "function" ? (...args) => { now += 1000; return value.apply(target, args); } : value; } });
const start = async home => { const service = await startService({ home, now: () => now, idleMs: 1e12, presenceMs: 1e12 }); services.push(service); const api = await connect({ home, app, tokens: tokens() }); clients.push(api); return { service, api: wrap(api) }; };
const make = async name => { const home = join(scratch, name), v = { home, ...await start(home) }; gate(v); return v; };
const restart = async (v, secret = nextPassword) => { await v.api.close(); await v.service.shutdown(); Object.assign(v, await start(v.home)); gate(v); await v.api.unlock(secret); };
const state = async v => JSON.parse(await readFile(join(v.home, "sync", "state.json"), "utf8"));
const sync = async v => { v.explicit = true; try { return await v.api.sync.now(); } finally { v.explicit = false; } };
const settle = async (people, times = 3) => { for (let i = 0; i < times; i++) for (const v of people) await sync(v); };
const email = name => `${name}@cosmic.invalid`;
async function signIn(v, address) {
  const started = await v.api.sync.quantum.signIn(quantum.api, quantum.api), issued = quantum.issue(started.url, address);
  assert.equal((await fetch(issued.callback)).ok, true); assert.deepEqual(await v.api.sync.quantum.wait(started.id), { account: address }); return issued.computer;
}
const attach = async (v, entry, text) => { const { ids } = await v.api.chunks.put([Buffer.from(text).toString("base64")]); entry.files = [{ id: randomUUID(), name: "synthetic.bin", type: "application/octet-stream", size: text.length, chunks: ids }]; };
const put = async (v, title, file) => { const entry = newEntry("note"); entry.title = title; entry.note = "synthetic-first"; if (file) await attach(v, entry, `synthetic attachment of ${title}`); await v.api.entries.save(entry, 0); return entry; };
const edit = async (v, id, note) => { const row = await v.api.entries.get(id); row.entry.note = note; await v.api.entries.save(row.entry, row.version); };
const drop = async (v, id) => v.api.entries.remove(id, (await v.api.entries.get(id)).version);
const rows = async v => (await v.api.entries.list()).map(row => row.entry).sort((x, y) => x.id.localeCompare(y.id));
const losers = async v => (await v.api.sync.conflicts()).map(row => row.id).sort();
// Entries, kept losers and attachment bytes are equal everywhere.
const same = async (...people) => {
  const first = people[0], expected = await rows(first), kept = await losers(first);
  for (const other of people.slice(1)) {
    assert.deepEqual(await rows(other), expected);
    assert.deepEqual(await losers(other), kept);
    for (const entry of expected) for (const file of entry.files) for (const chunk of file.chunks) assert.deepEqual(await other.service.vault.store.getChunk(chunk), await first.service.vault.store.getChunk(chunk));
  } checks++;
};
const withEntry = async (v, id) => (await rows(v)).some(entry => entry.id === id);
const dataset = (folder, id) => join(folder, "Vault Sync", id);
const remote = (address, id) => quantum.account(address).datasets.get(id);
async function walk(root) { const result = []; try { for (const item of await readdir(root, { withFileTypes: true })) { const path = join(root, item.name); if (item.isDirectory()) result.push(...await walk(path)); else result.push(path); } } catch (error) { if (error.code !== "ENOENT") throw error; } return result; }
// The same files with the same bytes in this writer's directory of the folder and of Cosmic.
const ownDirectories = async (t, v) => {
  const header = await state(v), prefix = `writers/${header.deviceId}/${header.generationId}/`, root = dataset(t.folder, header.datasetId), local = {}, cloud = {};
  for (const path of await walk(join(root, "writers", header.deviceId, header.generationId))) local[path.slice(root.length + 1).replaceAll("\\", "/")] = digest(await readFile(path));
  for (const [path, row] of remote(t.address, header.datasetId)) if (path.startsWith(prefix)) cloud[path] = digest(row.bytes);
  assert.deepEqual(local, cloud); assert.equal(Object.keys(local).length > 0, true); checks++;
};
// A (both), B (folder only) and C (Cosmic only) of one vault; A2 is a second computer that uses both.
async function build(name, { second = false, entries = 2 } = {}) {
  const folder = join(scratch, `${name}-folder`), address = email(name); await mkdir(folder);
  const a = await make(`${name}-a`), kit = await a.api.create(password), made = [];
  for (let i = 0; i < entries; i++) made.push(await put(a, `Synthetic ${name} ${i}`, i === 0));
  await a.api.sync.setup(folder); await signIn(a, address); await a.api.sync.setupQuantum();
  const t = { name, folder, address, kit, a, made, dataset: (await state(a)).datasetId };
  t.b = await make(`${name}-b`); await t.b.api.sync.join(folder, { password });
  t.c = await make(`${name}-c`); await signIn(t.c, address); await t.c.api.sync.joinQuantum({ password });
  if (second) { t.a2 = await make(`${name}-a2`); await t.a2.api.sync.join(folder, { password }); await signIn(t.a2, address); await t.a2.api.sync.setupQuantum(); }
  return t;
}
const dual = async (v, t) => { const header = await state(v); assert.equal(header.origin, "quantum"); assert.equal(header.folder, t.folder); assert.equal(header.datasetId, t.dataset); checks += 3; };

try {
  stage = "shared dataset removed while the selected folder remains";
  const shared = await build("removed", { second: true, entries: 1 });
  const peers = [shared.b, shared.a2, shared.c];
  await settle([shared.a, ...peers]);
  await shared.a.api.close(); await shared.a.service.shutdown();
  for (const peer of peers) peer.mute = true;
  const beforeRemoval = await Promise.all(peers.map(rows));
  const selected = dataset(shared.folder, shared.dataset), parked = join(scratch, "removed-dataset");
  const foreign = join(shared.folder, "foreign.txt");
  await writeFile(foreign, "synthetic unrelated file");
  await rename(selected, parked);
  const requestsBeforeRemoval = quantum.requests.length;
  let folderMutations = 0;
  hooks.folder = async method => { if (method === "write" || method === "remove") folderMutations++; };
  try {
    for (let round = 0; round < 2; round++) {
      await reject(() => sync(shared.b), "local_incomplete");
      await sync(shared.a2); await sync(shared.c);
    }
    for (const peer of [shared.b, shared.a2]) assert.equal((await peer.api.local.status()).problem, "local_incomplete");
    for (const [index, peer] of peers.entries()) {
      assert.equal((await peer.api.status()).created, true);
      assert.equal(JSON.stringify(await rows(peer)) === JSON.stringify(beforeRemoval[index]), true);
    }
    await same(...peers);
    assert.equal(folderMutations, 0);
    assert.equal(quantum.requests.slice(requestsBeforeRemoval).some(request => request.path.startsWith(`/v1/datasets/${shared.dataset}`) && ["PUT", "DELETE"].includes(request.method)), false);
    await assert.rejects(() => readdir(selected), { code: "ENOENT" });
    assert.equal(await readFile(foreign, "utf8") === "synthetic unrelated file", true);
    checks += 14;
  } finally { hooks.folder = null; }
  for (const peer of peers) { await peer.api.close(); await peer.service.shutdown(); }

  stage = "turning Cosmic on with the folder";
  const one = await build("one", { second: true }), { a, b, c, a2 } = one; await dual(a, one); await dual(a2, one);
  assert.equal((await state(a)).local !== undefined, true); assert.equal((await state(a)).quantum.account, one.address); checks += 2;
  await settle([a, b, c, a2]); await same(a, b, c, a2);
  for (const v of [a, b, c, a2]) assert.equal((await rows(v)).length, 2);

  stage = "three computers through one that uses both";
  const created = await put(b, "Synthetic created in the folder", true); await sync(b); await sync(a); await sync(c); assert.equal(await withEntry(c, created.id), true); await same(a, b, c);
  await edit(c, created.id, "synthetic-edited-in-cosmic"); await sync(c); await sync(a); await sync(b); assert.equal((await b.api.entries.get(created.id)).entry.note, "synthetic-edited-in-cosmic"); await same(a, b, c);
  const fromCosmic = await put(c, "Synthetic created in Cosmic", true); await sync(c); await sync(a); await sync(b); assert.equal(await withEntry(b, fromCosmic.id), true); await same(a, b, c);
  await drop(b, one.made[1].id); await sync(b); await sync(a); await sync(c); assert.equal(await withEntry(c, one.made[1].id), false); await same(a, b, c);
  await drop(c, fromCosmic.id); await sync(c); await sync(a); await sync(b); assert.equal(await withEntry(b, fromCosmic.id), false); await same(a, b, c);
  checks += 5;
  // Concurrent edits: both survive, one as the kept loser, the same one everywhere. The second computer of A takes part too: a loser is dismissed on each computer, and one it has not met yet would stay.
  await edit(b, created.id, "synthetic-concurrent-folder"); await sync(b); await edit(c, created.id, "synthetic-concurrent-cosmic"); await sync(c); await settle([a, b, c, a2]);
  await same(a, b, c); assert.equal((await losers(a)).length, 1); assert.equal((await a.api.entries.get(created.id)).entry.note, "synthetic-concurrent-cosmic"); checks += 2;
  const loser = (await losers(a))[0]; for (const v of [a, b, c, a2]) await v.api.sync.dismiss(loser).catch(() => undefined); await settle([a, b, c, a2]); assert.deepEqual(await losers(a), []); checks++;
  // A master password change travels both ways.
  const changed = await b.api.recover(one.kit.recovery, nextPassword); await settle([b, a, c]);
  for (const v of [a, c]) { await v.api.lock(); await reject(() => v.api.unlock(password), "locked"); await v.api.unlock(nextPassword); } await same(a, b, c); assert.notEqual(changed.recovery, one.kit.recovery); checks += 2;
  for (const v of [a, b, c, a2]) { await v.api.lock(); await v.api.unlock(nextPassword); } await settle([a, b, c, a2]); await same(a, b, c, a2);
  // A is off while the folder and Cosmic each go on; it comes back and joins them.
  await a.api.close(); await a.service.shutdown();
  await edit(b, created.id, "synthetic-while-a-is-off-folder"); const second = await put(b, "Synthetic folder while A is off", true); await sync(b);
  const third = await put(c, "Synthetic Cosmic while A is off", true); await edit(c, one.made[0].id, "synthetic-cosmic-while-a-is-off"); await sync(c);
  Object.assign(a, await start(a.home)); gate(a); await a.api.unlock(nextPassword); await settle([a, b, c, a2]); await same(a, b, c, a2);
  for (const entry of [second, third]) for (const v of [a, b, c, a2]) assert.equal(await withEntry(v, entry.id), true); checks += 8;

  stage = "a relayed operation that returns after the record moved on";
  await edit(b, created.id, "synthetic-moved-on-one"); await sync(b); await sync(a); await edit(b, created.id, "synthetic-moved-on-two"); await sync(b); await settle([a, c, a2, b]);
  for (const v of [a, b, c, a2]) assert.deepEqual(await losers(v), []); assert.equal((await c.api.entries.get(created.id)).entry.note, "synthetic-moved-on-two"); checks += 5;

  stage = "one hundred edits of one entry between two rounds";
  const before = published(); for (let i = 0; i < 100; i++) { await edit(c, created.id, `synthetic-hundred-${i}`); await sync(c); }
  await sync(a); await sync(b); await sync(c); await sync(a2); await settle([a, b, c, a2]); await same(a, b, c, a2);
  for (const v of [a, b, c, a2]) { assert.deepEqual(await losers(v), []); assert.equal((await v.api.entries.get(created.id)).entry.note, "synthetic-hundred-99"); } assert.equal(published() > before + 100, true); checks += 8;

  stage = "publications stop with two computers that use both";
  const last = await put(b, "Synthetic last edit", true); await edit(c, created.id, "synthetic-last-edit"); await sync(b); await sync(c);
  for (let round = 0; round < 8; round++) { const mark = published(); for (const v of [a, a2, b, c]) await sync(v); if (published() === mark) break; assert.equal(round < 7, true); }
  const settled = published(); for (let round = 0; round < 3; round++) for (const v of [a, a2, b, c]) await sync(v);
  assert.equal(published(), settled); await same(a, b, c, a2); assert.equal(await withEntry(c, last.id), true); checks += 3;

  stage = "the same batch by both ways in both orders";
  const writer = async v => { const header = await state(v); return join(dataset(one.folder, one.dataset), "writers", header.deviceId); };
  // Order one: the folder's copy first. The second computer relays it too, and nobody sees a conflict.
  await edit(b, created.id, "synthetic-order-folder-first"); await sync(b); await sync(a2); await settle([a, c, b, a2]);
  for (const v of [a, b, c, a2]) assert.deepEqual(await losers(v), []); await same(a, b, c, a2);
  // Order two: the relay first, the folder's own copy late.
  const hidden = join(scratch, "hidden-writer"), place = await writer(b); await edit(b, created.id, "synthetic-order-relay-first"); await sync(b); await sync(a);
  await rename(place, hidden); await sync(a2); await edit(a2, created.id, "synthetic-after-the-relay"); await sync(a2); await rename(hidden, place); await settle([a, c, b, a2]);
  for (const v of [a, b, c, a2]) assert.deepEqual(await losers(v), []); await same(a, b, c, a2); assert.equal((await c.api.entries.get(created.id)).entry.note, "synthetic-after-the-relay"); checks += 8;

  stage = "a writer late in the folder";
  for (const wait of [14 * 60000, 16 * 60000]) {
    // The folder refuses the writer's files for a while, so its batch reaches Cosmic only; the writer then goes away.
    const device = (await state(a2)).deviceId; hooks.folder = async (method, name) => { if (method === "write" && name.startsWith(`writers/${device}/`)) throw Object.assign(new Error("synthetic_late"), { code: "EIO" }); };
    const late = await put(a2, `Synthetic late ${wait}`, true); await sync(a2); hooks.folder = null; await a2.api.close(); await a2.service.shutdown();
    const mark = published(); await sync(a); await sync(a);
    assert.equal(await withEntry(a, late.id), true); assert.equal(published(), mark); now += wait; await sync(a);
    if (wait > 15 * 60000) assert.equal(published() > mark, true); else assert.equal(published(), mark);
    Object.assign(a2, await start(a2.home)); gate(a2); await a2.api.unlock(nextPassword); await settle([a, b, c, a2]); await same(a, b, c, a2); assert.equal(await withEntry(b, late.id), true); checks += 4;
  }

  stage = "a damaged copy in the folder with a good one in Cosmic";
  const header = await state(a), damagedPath = (await walk(join(dataset(one.folder, one.dataset), "writers", header.deviceId, header.generationId, "batches"))).sort().at(-1), good = await readFile(damagedPath);
  const probe = await put(a, "Synthetic damaged copy", true); await sync(a); const batches = (await walk(join(dataset(one.folder, one.dataset), "writers", header.deviceId, header.generationId, "batches"))).sort(), target = batches.at(-1), bytes = await readFile(target);
  await writeFile(target, bytes.subarray(0, Math.floor(bytes.length / 2))); await sync(a2); await sync(c); await same(a, c, a2); assert.equal(await withEntry(a2, probe.id), true);
  await writeFile(target, bytes); await writeFile(`${target}.conflicted copy`, bytes); await settle([a, b, c, a2]); await same(a, b, c, a2); await rm(`${target}.conflicted copy`); assert.notEqual(good.length, 0); checks += 3;

  stage = "a destination lost at each write of a commit and back later";
  for (const place of ["folder", "cosmic"]) for (let step = 1; step <= 3; step++) {
    const entry = await put(a, `Synthetic lost ${place} ${step}`, true), device = (await state(a)).deviceId; let seen = 0;
    hooks[place] = async (method, name) => { if (method === "write" && name.startsWith(`writers/${device}/`) && ++seen >= step) throw Object.assign(new Error("synthetic_lost"), { code: "EIO" }); };
    try { await sync(a); } finally { hooks[place] = null; }
    await sync(a); await settle([b, c, a, a2]); assert.equal(await withEntry(b, entry.id), true); assert.equal(await withEntry(c, entry.id), true); await same(a, b, c, a2); await ownDirectories(one, a); checks += 2;
  }

  stage = "the process stopped at each step and started again";
  // A small vault keeps every round short; the step goes up until a round ends without having been stopped.
  const small = await build("small", { entries: 1 }), mine = small.a;
  for (const phase of ["commit", "catch-up", "compaction"]) {
    for (let step = 1; ; step++) {
      assert.equal(step < 60, true);
      const entry = await put(mine, `Synthetic stopped ${phase} ${step}`, true), device = (await state(mine)).deviceId; let seen = 0, stopped = false;
      if (phase !== "commit") { hooks.cosmic = async (method, name) => { if (method === "write" && name.startsWith(`writers/${device}/`)) throw Object.assign(new Error("synthetic_lost"), { code: "EIO" }); }; await sync(mine); hooks.cosmic = null; }
      if (phase === "compaction") now += 31 * 86400000;
      hooks.folder = hooks.cosmic = async method => { if (["write", "remove"].includes(method) && ++seen >= step) { hooks.dead = true; stopped = true; } };
      try { await sync(mine); } catch { /* the process is gone */ } finally { hooks.folder = hooks.cosmic = null; hooks.dead = false; }
      await restart(mine, password); await settle([mine, small.b, small.c]); assert.equal(await withEntry(small.b, entry.id) && await withEntry(small.c, entry.id), true); await same(mine, small.b, small.c); await ownDirectories(small, mine); checks += 2;
      if (!stopped) break;
    }
  }

  stage = "a destination that comes back after the other compacted";
  const compacted = await put(a, "Synthetic before the outage", true); await sync(a); quantum.controls.unavailable = true;
  try { for (let i = 0; i < 4; i++) { await edit(a, compacted.id, `synthetic-outage-${i}`); await sync(a); } now += 31 * 86400000; await edit(a, compacted.id, "synthetic-outage-last"); await sync(a); await sync(a); }
  finally { quantum.controls.unavailable = false; }
  await settle([a, b, c, a2]); await same(a, b, c, a2); assert.equal((await c.api.entries.get(compacted.id)).entry.note, "synthetic-outage-last"); await ownDirectories(one, a); checks += 3;

  stage = "the folder unreachable while Cosmic works, the reverse, then both swapped";
  const away = join(scratch, "folder-away"), aside = join(one.folder, "Vault Sync");
  const outage = async (place, run) => { if (place === "folder") await rename(aside, away); else quantum.controls.unavailable = true; try { await run(); } finally { if (place === "folder") await rename(away, aside); else quantum.controls.unavailable = false; } };
  const solo = await put(a, "Synthetic cosmic only", true); await outage("folder", async () => { await sync(a); await sync(c); assert.equal(await withEntry(c, solo.id), true); assert.equal(await withEntry(b, solo.id), false); });
  await sync(a); await sync(b); assert.equal(await withEntry(b, solo.id), true); await same(a, b, c);
  const only = await put(a, "Synthetic folder only", true); await outage("cosmic", async () => { await sync(a); await sync(b); assert.equal(await withEntry(b, only.id), true); assert.equal(await withEntry(c, only.id), false); });
  await sync(a); await sync(c); assert.equal(await withEntry(c, only.id), true); await same(a, b, c);
  // Swapped, with the batch the folder lacks no longer in Cosmic either: a numbered checkpoint carries it.
  const header2 = await state(a), first = await put(a, "Synthetic nowhere one", true); await outage("folder", () => sync(a)); const second2 = await put(a, "Synthetic nowhere two", true); await outage("cosmic", () => sync(a));
  for (const path of [...remote(one.address, one.dataset).keys()]) if (path.startsWith(`writers/${header2.deviceId}/${header2.generationId}/batches/`)) remote(one.address, one.dataset).delete(path);
  await settle([a, b, c, a2]); for (const v of [b, c, a2]) { assert.equal(await withEntry(v, first.id), true); assert.equal(await withEntry(v, second2.id), true); } await same(a, b, c, a2); checks += 11;
  quantum.controls.unavailable = false;

  stage = "folder with late files";
  a.mute = a2.mute = true;
  const lateHeader = await state(b), root = join(dataset(one.folder, one.dataset), "writers", lateHeader.deviceId, lateHeader.generationId), known = new Set(await walk(root));
  const lateEntry = await put(b, "Synthetic late files", true); await sync(b);
  const fresh = (await walk(root)).filter(path => !known.has(path)), blobFile = fresh.find(path => path.includes(`${"\\"}blobs${"\\"}`) || path.includes("/blobs/")), batchFile = fresh.find(path => path.includes(`${"\\"}batches${"\\"}`) || path.includes("/batches/")), blobBytes = await readFile(blobFile), batchBytes = await readFile(batchFile);
  for (const [file, bytes] of [[blobFile, blobBytes], [batchFile, batchBytes]]) {
    await rm(file); await sync(a).catch(() => undefined); assert.equal(await withEntry(a, lateEntry.id), false); await writeFile(file, bytes); checks += 2;
  }
  await writeFile(batchFile, batchBytes.subarray(0, 40)); await sync(a).catch(() => undefined); assert.equal(await withEntry(a, lateEntry.id), false); await writeFile(batchFile, batchBytes);
  await writeFile(`${batchFile}.copy`, batchBytes); await writeFile(join(root, "batches", "1 (conflicted copy).vsync"), batchBytes);
  await settle([a, b, c, a2]); assert.equal(await withEntry(c, lateEntry.id), true); await same(a, b, c, a2); checks += 4;

  a.mute = a2.mute = false; stage = "an empty vault";
  const empty = await make("empty"); await empty.api.create(password); const emptyFolder = join(scratch, "empty-folder"); await mkdir(emptyFolder); await empty.api.sync.setup(emptyFolder); await signIn(empty, email("empty")); await empty.api.sync.setupQuantum(); await sync(empty); assert.equal((await rows(empty)).length, 0); await dual(empty, { folder: emptyFolder, dataset: (await state(empty)).datasetId }); checks++;
} catch (error) { console.error(`Vault dual sync failed at ${stage}: ${typeof error?.code === "string" && /^[A-Za-z_]{1,40}$/.test(error.code) ? error.code : "assertion"}.`); if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*dual\.test\.mjs:\d+:\d+/.test(line)).join("\n")); throw new Error("dual sync service check failed"); }
finally { hooks.dead = false; for (const api of clients) await api.close().catch(() => undefined); for (const service of services) await service.shutdown(); await quantum.close(); assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 10 }); }
console.log(`Vault dual sync: ${checks} checks passed.`);
