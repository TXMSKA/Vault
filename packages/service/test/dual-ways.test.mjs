import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile, copyFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { startService } from "../src/server.ts";
import { FolderTransport } from "../src/sync.ts";
import { QuantumTransport } from "../src/quantum.ts";
import { PairTransport } from "../src/pair-transport.ts";
import { connect } from "../../client/dist/index.js";
import { newEntry, VaultError } from "vault-core";
import { fakeQuantum } from "./fake-quantum.mjs";

// The corrections of the first piece, the ways out of the two-destination state, health, and the sizes. WAYS=name,name runs only those cases.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-ways-")), services = [], clients = [], password = "Synthetic ways master password", quantum = await fakeQuantum();
let checks = 0, stage = "fake Cosmic", now = Date.now();
const app = { id: "vault-app", name: "Synthetic ways app", kind: "cosmic" }, reject = (run, code) => assert.rejects(run, error => error?.code === code);
const tokens = () => { let token; return { async get() { return token; }, async set(value) { token = value; } }; };
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const counts = { folder: 0, cosmic: 0 }, hooks = { folder: null, cosmic: null, dead: false }, requests = { cosmic: 0 };
for (const [place, proto] of [["folder", FolderTransport.prototype], ["cosmic", QuantumTransport.prototype]]) for (const method of ["list", "read", "write", "remove"]) {
  const original = proto[method];
  proto[method] = async function (...args) { if (hooks.dead) throw Object.assign(new Error("synthetic_dead"), { code: "EIO" }); await hooks[place]?.(method, args[0], this); if (place === "cosmic") requests.cosmic++; const result = await original.apply(this, args); if (method === "write" && result) counts[place]++; return result; };
}
const published = () => counts.folder + counts.cosmic;
const gate = v => { const engine = v.service.sync, pulse = engine.pulse; let tail = Promise.resolve(); engine.pulse = function (...args) { if (v.mute && !v.explicit) return Promise.resolve(); const run = tail.then(() => pulse.apply(this, args)); tail = run.catch(() => {}); return run; }; };
const wrap = api => new Proxy(api, { get(target, key) { const value = target[key]; return value && typeof value === "object" ? wrap(value) : typeof value === "function" ? (...args) => { now += 1000; return value.apply(target, args); } : value; } });
const start = async home => { const service = await startService({ home, now: () => now, idleMs: 1e12, presenceMs: 1e12 }); services.push(service); const api = await connect({ home, app, tokens: tokens() }); clients.push(api); return { service, api: wrap(api) }; };
const make = async name => { const home = join(scratch, name), v = { home, mute: true, ...await start(home) }; gate(v); return v; };
const restart = async (v, secret = password) => { await v.api.close(); await v.service.shutdown(); Object.assign(v, await start(v.home)); gate(v); await v.api.unlock(secret); };
const state = async v => JSON.parse(await readFile(join(v.home, "sync", "state.json"), "utf8"));
const sync = async v => { v.explicit = true; try { return await v.api.sync.now(); } finally { v.explicit = false; } };
const settle = async (people, times = 3) => { for (let i = 0; i < times; i++) for (const v of people) { await sync(v); } };
const email = name => `${name}@cosmic.invalid`;
async function signIn(v, address) {
  const started = await v.api.sync.quantum.signIn(quantum.api, quantum.api), issued = quantum.issue(started.url, address);
  assert.equal((await fetch(issued.callback)).ok, true); assert.deepEqual(await v.api.sync.quantum.wait(started.id), { account: address }); return issued.computer;
}
const attach = async (v, entry, text) => { const { ids } = await v.api.chunks.put([Buffer.from(text).toString("base64")]); entry.files = [{ id: randomUUID(), name: "synthetic.bin", type: "application/octet-stream", size: text.length, chunks: ids }]; };
const put = async (v, title, file) => { const entry = newEntry("note"); entry.title = title; entry.note = "synthetic-first"; if (file) await attach(v, entry, `synthetic attachment of ${title}`); await v.api.entries.save(entry, 0); return entry; };
const edit = async (v, id, note) => { const row = await v.api.entries.get(id); row.entry.note = note; await v.api.entries.save(row.entry, row.version); };
const rows = async v => (await v.api.entries.list()).map(row => row.entry).sort((x, y) => x.id.localeCompare(y.id));
const losers = async v => (await v.api.sync.conflicts()).map(row => row.id).sort();
const note = async (v, id) => (await v.api.entries.get(id)).entry.note;
const same = async (...people) => {
  const first = people[0], expected = await rows(first), kept = await losers(first);
  for (const other of people.slice(1)) {
    assert.deepEqual(await rows(other), expected); assert.deepEqual(await losers(other), kept);
    for (const entry of expected) for (const file of entry.files) for (const chunk of file.chunks) assert.deepEqual(await other.service.vault.store.getChunk(chunk), await first.service.vault.store.getChunk(chunk));
  } checks++;
};
const withEntry = async (v, id) => (await rows(v)).some(entry => entry.id === id);
const dataset = (folder, id) => join(folder, "Vault Sync", id);
const remote = (address, id) => quantum.account(address).datasets.get(id);
async function walk(root) { const result = []; try { for (const item of await readdir(root, { withFileTypes: true })) { const path = join(root, item.name); if (item.isDirectory()) result.push(...await walk(path)); else result.push(path); } } catch (error) { if (error.code !== "ENOENT") throw error; } return result; }
const ownDirectories = async (t, v) => {
  const header = await state(v), prefix = `writers/${header.deviceId}/${header.generationId}/`, root = dataset(t.folder, header.datasetId), local = {}, cloud = {};
  for (const path of await walk(join(root, "writers", header.deviceId, header.generationId))) local[path.slice(root.length + 1).replaceAll("\\", "/")] = digest(await readFile(path));
  for (const [path, row] of remote(t.address, header.datasetId)) if (path.startsWith(prefix)) cloud[path] = digest(row.bytes);
  assert.deepEqual(local, cloud); assert.equal(Object.keys(local).length > 0, true); checks++;
};
// A computer of the folder only and a computer of Cosmic only are made with `joinFolder` and `joinCosmic`; a computer that uses both with `both`.
const setupFolder = async (name, entries = 2) => { const folder = join(scratch, `${name}-folder`); await mkdir(folder); const a = await make(`${name}-a`); a.kit = await a.api.create(password); const made = []; for (let i = 0; i < entries; i++) made.push(await put(a, `Synthetic ${name} ${i}`, i === 0)); await a.api.sync.setup(folder); return { name, folder, address: email(name), a, made, dataset: (await state(a)).datasetId }; };
const joinFolder = async (t, label) => { const v = await make(`${t.name}-${label}`); await v.api.sync.join(t.folder, { password }); return v; };
const joinCosmic = async (t, label) => { const v = await make(`${t.name}-${label}`); await signIn(v, t.address); await v.api.sync.joinQuantum({ password }); return v; };
const both = async (t, v) => { if (!(await state(v)).folder) throw new Error("not a folder computer"); await signIn(v, t.address); await v.api.sync.setupQuantum(); return v; };
// A (both), B (folder only), C (Cosmic only); A2 a second computer that uses both.
async function build(name, { second = false, entries = 2 } = {}) {
  const t = await setupFolder(name, entries); await both(t, t.a); t.b = await joinFolder(t, "b"); t.c = await joinCosmic(t, "c");
  if (second) { t.a2 = await joinFolder(t, "a2"); await both(t, t.a2); }
  return t;
}
const dualState = async (v, t) => { const header = await state(v); assert.equal(header.origin, "quantum"); assert.equal(header.folder, t.folder); assert.equal(header.datasetId, t.dataset); checks += 3; return header; };
const cosmicOnly = async (v, t) => { const header = await state(v); assert.equal(header.origin, "quantum"); assert.equal(header.folder, ""); assert.equal(header.datasetId, t.dataset); assert.equal(header.local, undefined); assert.equal(header.shared, undefined); checks += 4; return header; };
const folderOnly = async (v, t) => { const header = await state(v); assert.equal(header.origin, "folder"); assert.equal(header.quantum, null); assert.equal(header.folder, t.folder); assert.equal(header.cursor, undefined); checks += 4; return header; };
const files = async folder => (await walk(folder)).map(path => path.slice(folder.length)).sort();
// The stopped transitions take long: they run from their own files (dual-ways-*.test.mjs) which name the rows and variants, or when named in WAYS.
const cases = new Map(), wanted = process.env.WAYS ? process.env.WAYS.split(",") : null, heavy = new Set(["transitions-crash"]);
const run = (name, body) => cases.set(name, body);

run("chain-folder", async () => {
  // A computer that reads two writers in one round meets the later edit first when the later writer sorts first.
  const t = await setupFolder("chain", 1), p = t.a, q = await joinFolder(t, "q"), z = await joinFolder(t, "z"); await settle([p, q, z]);
  const ids = new Map(); for (const v of [p, q]) ids.set(v, (await state(v)).deviceId);
  const [first, second] = ids.get(p) < ids.get(q) ? [p, q] : [q, p];
  for (const [early, late] of [[first, second], [second, first]]) {
    const entry = await put(p, `Synthetic chain ${ids.get(early).slice(0, 4)}`); await settle([p, q, z]);
    await edit(early, entry.id, "synthetic-early"); await sync(early); await sync(late); await edit(late, entry.id, "synthetic-late"); await sync(late);
    await sync(z); assert.deepEqual(await losers(z), []); assert.equal(await note(z, entry.id), "synthetic-late");
    await settle([p, q, z]); await same(p, q, z); for (const v of [p, q, z]) assert.deepEqual(await losers(v), []); checks += 4;
  }
});

run("chain-slices", async () => {
  // Two computers that use both relay different slices of one chain; the folder computer reads them one writer after the other.
  const t = await build("slices", { second: true, entries: 1 }), { a, a2, b, c } = t; await settle([a, a2, b, c]);
  const ids = new Map(); for (const v of [a, a2]) ids.set(v, (await state(v)).deviceId);
  const [first, second] = ids.get(a) < ids.get(a2) ? [a, a2] : [a2, a];
  for (const [x, y] of [[first, second], [second, first]]) {
    const entry = await put(c, `Synthetic slices ${ids.get(x).slice(0, 4)}`); await settle([c, a, a2, b]);
    for (const n of [1, 2]) { await edit(c, entry.id, `slice-${n}`); await sync(c); } await sync(x);
    for (const n of [3, 4]) { await edit(c, entry.id, `slice-${n}`); await sync(c); } await sync(y);
    for (const n of [5, 6]) { await edit(c, entry.id, `slice-${n}`); await sync(c); } await sync(x);
    await sync(b); assert.deepEqual(await losers(b), []); assert.equal(await note(b, entry.id), "slice-6");
    await settle([a, a2, b, c]); for (const v of [a, a2, b, c]) assert.deepEqual(await losers(v), []); await same(a, a2, b, c); checks += 4;
  }
});

// The lineage a checkpoint carries stops at 64 revisions; a computer further behind than that has to prove from the batches that what it holds is an ancestor.
const toDefault = async v => act(v, async () => v.api.local.default((await v.api.local.status()).revision));
const toFolder = async (v, folder) => { const { selection } = await v.api.local.inspect(folder, "move"); return act(v, async () => v.api.local.change(selection, (await v.api.local.status()).revision)); };
const many = async (v, id, count, label) => { for (let i = 0; i < count; i++) { await edit(v, id, `${label}-${i}`); await sync(v); } };
const quiet = async people => { for (const v of people) assert.deepEqual(await losers(v), []); };
run("long", async () => {
  // A computer that uses both returns to the default folder, edits one entry 70 times and chooses the folder again; the other two were behind.
  const t = await build("long", { entries: 1 }), { a, b, c } = t, [first] = t.made; await settle([a, b, c]);
  await toDefault(a); await cosmicOnly(a, t); await many(a, first.id, 70, "long-a"); await toFolder(a, t.folder); await dualState(a, t);
  await settle([b, c, a]); for (const v of [a, b, c]) assert.equal(await note(v, first.id), "long-a-69"); await same(a, b, c); await quiet([a, b, c]); checks += 4;
});
run("long-chooser", async () => {
  // The computer that is behind is the one that chooses the folder.
  const t = await build("longc", { entries: 1 }), { a, b, c } = t, [first] = t.made; await settle([a, b, c]);
  await toDefault(a); await many(a, first.id, 70, "longc-a"); await toFolder(a, t.folder); await dualState(a, t);
  await toFolder(c, t.folder); await dualState(c, t); await settle([c, b, a]); for (const v of [a, b, c]) assert.equal(await note(v, first.id), "longc-a-69"); await same(a, b, c); await quiet([a, b, c]); checks += 5;
});
run("long-concurrent", async () => {
  // 70 edits against one genuine concurrent edit of another computer: exactly one loser, the same everywhere.
  const t = await build("longx", { entries: 1 }), { a, b, c } = t, [first] = t.made; await settle([a, b, c]);
  await toDefault(a); await edit(b, first.id, "longx-b"); await sync(b); await many(a, first.id, 70, "longx-a"); await toFolder(a, t.folder); await dualState(a, t);
  await settle([b, c, a]); await settle([b, c, a]); const kept = await losers(a); assert.equal(kept.length, 1);
  for (const v of [a, b, c]) { assert.deepEqual(await losers(v), kept); assert.equal(await note(v, first.id), "longx-a-69"); } await same(a, b, c); checks += 8;
});

// The engine's own pulses inside a call (before a move, after turning Cosmic off) are muted like the automatic ones unless the call is marked.
const act = async (v, run) => { v.explicit = true; try { return await run(); } finally { v.explicit = false; } };
const markDue = async v => { await v.api.close(); await v.service.shutdown(); const path = join(v.home, "sync", "state.json"), header = JSON.parse(await readFile(path, "utf8")); header.due = true; await writeFile(path, JSON.stringify(header)); Object.assign(v, await start(v.home)); gate(v); await v.api.unlock(password); };
run("due-readonly", async () => {
  // A debt a round could not publish survives: the round that applies a recovered checkpoint with no destination writable, then a later one that can.
  const t = await build("due", { entries: 1 }), { a, b, c } = t; await settle([a, b, c]);
  assert.equal((await state(c)).due, undefined);
  await markDue(c); assert.equal((await state(c)).due, true); await sync(c); assert.equal((await state(c)).due, undefined); checks += 2;
  await settle([a, b, c]); const entry = await put(c, "Synthetic due entry", true); await sync(c);
  for (let i = 0; i < 3; i++) { await edit(c, entry.id, `synthetic-due-${i}`); await sync(c); }
  now += 31 * 86400000; await markDue(c); await edit(c, entry.id, "synthetic-due-last"); await sync(c);
  const away = join(scratch, "due-away"), aside = join(t.folder, "Vault Sync"); await rename(aside, away); quantum.account(t.address).plan = false;
  try { await reject(() => sync(a), "sync_plan_required"); } finally { await rename(away, aside); quantum.account(t.address).plan = true; now += 61000; }
  assert.equal(await note(a, entry.id), "synthetic-due-last"); assert.equal((await state(a)).due, true); assert.equal(await withEntry(b, entry.id), false); checks += 3;
  await sync(a); assert.equal((await state(a)).due, undefined); await settle([b, a, c]); assert.equal(await note(b, entry.id), "synthetic-due-last"); await same(a, b, c); await ownDirectories(t, a); checks += 3;
});

run("stale-intent", async () => {
  // A setup without a folder that stopped before Cosmic held anything leaves its intent; turning Cosmic on with the folder later is not blocked by it.
  const t = await setupFolder("stale", 1), a = t.a; await signIn(a, t.address);
  const header = await state(a), { local: _local, shared: _shared, ...rest } = header, intent = { ...rest, origin: "quantum", quantum: { api: quantum.api, site: quantum.api, account: t.address }, folder: "", datasetId: randomUUID(), index: randomUUID(), deviceId: header.deviceId };
  await a.api.close(); await a.service.shutdown(); await writeFile(join(a.home, "sync", "quantum-setup.json"), JSON.stringify(intent)); Object.assign(a, await start(a.home)); gate(a); await a.api.unlock(password);
  await a.api.sync.setupQuantum(); await dualState(a, t); await settle([a]); assert.equal(quantum.account(t.address).datasets.size, 1); assert.equal(quantum.account(t.address).datasets.has(t.dataset), true);
  const b = await joinCosmic(t, "c"); await settle([a, b]); await same(a, b); checks += 3;
});

run("damaged-own", async () => {
  // The pair repairs a damaged copy of this computer's own package when the same name is written again, and never one that opens, one of another writer or the descriptor.
  const memory = files => ({ async list() { return [...files.keys()]; }, async read(name) { if (!files.has(name)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return files.get(name); }, async write(name, bytes) { if (files.has(name)) { if (files.get(name) !== bytes) throw new VaultError("conflict"); return false; } files.set(name, bytes); return true; }, async remove(name) { if (!files.delete(name)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); } });
  const own = "writers/d/g/", mine = `${own}batches/1-x.vsync`, theirs = "writers/e/g/batches/1-x.vsync";
  const pair = (folder, cosmic) => new PairTransport("k", { folder: memory(folder), cosmic: memory(cosmic) }, new Set(), new Map(), new Set(), own, async (path, bytes) => bytes.startsWith("good"));
  let folder = new Map([[mine, "damaged"]]), cosmic = new Map(), transport = pair(folder, cosmic); await transport.write(mine, "good-1"); assert.equal(folder.get(mine), "good-1"); assert.equal(cosmic.get(mine), "good-1"); assert.equal(transport.dropped.size, 0);
  folder = new Map([[mine, "good-2"]]); cosmic = new Map(); transport = pair(folder, cosmic); await transport.write(mine, "good-3"); assert.equal(folder.get(mine), "good-2"); assert.equal(transport.dropped.has("folder"), true); assert.equal(cosmic.get(mine), "good-3");
  folder = new Map([[theirs, "damaged"]]); cosmic = new Map(); transport = pair(folder, cosmic); await transport.write(theirs, "good-4"); assert.equal(folder.get(theirs), "damaged"); assert.equal(transport.dropped.has("folder"), true);
  folder = new Map([["dataset.vsync", "damaged"]]); cosmic = new Map(); transport = pair(folder, cosmic); await transport.write("dataset.vsync", "good-5", true); assert.equal(folder.get("dataset.vsync"), "damaged"); assert.equal(transport.dropped.has("folder"), true); checks += 11;
  // A damaged copy in the folder that Cosmic never received does not stop the rounds: a numbered checkpoint replaces what cannot be copied.
  const t = await build("damaged", { entries: 1 }), { a, b, c } = t; await settle([a, b, c]);
  const header = await state(a), root = join(dataset(t.folder, t.dataset), "writers", header.deviceId, header.generationId), known = new Set(await walk(root));
  const entry = await put(a, "Synthetic damaged own", false);
  hooks.cosmic = async (method, name) => { if (method === "write" && name.includes("/batches/")) throw Object.assign(new Error("synthetic_lost"), { code: "EIO" }); };
  try { await sync(a); } finally { hooks.cosmic = null; }
  const fresh = (await walk(root)).filter(path => !known.has(path) && path.includes("batches")); assert.equal(fresh.length, 1); const good = await readFile(fresh[0]);
  await writeFile(fresh[0], good.subarray(0, Math.floor(good.length / 2)));
  await settle([a, b, c]); assert.equal(await withEntry(b, entry.id), true); assert.equal(await withEntry(c, entry.id), true); await same(a, b, c); checks += 4;
});

const mine = async (v, folder, id) => (await walk(join(dataset(folder, id), "writers", (await state(v)).deviceId))).length;
run("ways-out", async () => {
  const t = await build("out", { entries: 2 }), { a, b, c } = t, [first, second] = t.made; await settle([a, b, c]); const lost = async () => { for (const v of [a, b, c]) assert.deepEqual(await losers(v), []); };
  // Cosmic off with a folder in use, copies kept: what Cosmic gave this computer reaches the folder, and the folder goes on alone.
  await edit(c, first.id, "c-1"); await sync(c); await sync(a); const dual = await state(a);
  await act(a, () => a.api.sync.leave(false)); const off = await folderOnly(a, t); assert.equal(off.deviceId, dual.deviceId); assert.equal(off.generationId, dual.generationId); assert.equal(off.due, undefined); assert.equal(off.sequence > dual.sequence, true);
  await sync(b); assert.equal(await note(b, first.id), "c-1"); await edit(a, second.id, "a-off"); await sync(a); await sync(b); assert.equal(await note(b, second.id), "a-off"); await edit(c, first.id, "c-2"); await sync(c); await sync(c); assert.equal(await note(c, second.id), "synthetic-first"); checks += 5;
  await a.api.sync.setupQuantum(); await dualState(a, t); await settle([a, b, c]); assert.equal(await note(c, second.id), "a-off"); assert.equal(await note(a, first.id), "c-2"); await same(a, b, c); await lost(); await ownDirectories(t, a);
  // The same with the copies removed, and a removal that fails changes nothing.
  quantum.controls.unavailable = true; const before = await state(a); try { await reject(() => a.api.sync.leave(true), "sync_unavailable"); } finally { quantum.controls.unavailable = false; } assert.deepEqual(await state(a), before); checks++;
  await edit(c, second.id, "c-3"); await sync(c); await sync(a); await act(a, () => a.api.sync.leave(true)); await folderOnly(a, t);
  assert.equal([...remote(t.address, t.dataset).keys()].some(path => path.startsWith(`writers/${before.deviceId}/`)), false); await sync(b); assert.equal(await note(b, second.id), "c-3"); await edit(b, first.id, "b-off"); await sync(b); await sync(a); await sync(c); assert.equal(await note(c, first.id), "c-2"); checks += 3;
  await a.api.sync.setupQuantum(); await dualState(a, t); await settle([a, b, c]); assert.equal(await note(c, first.id), "b-off"); await same(a, b, c); await lost(); await ownDirectories(t, a);
  // Returning to the default folder with Cosmic on: nothing is lost, edits the folder gave reach Cosmic, and the folder keeps this computer's packages while another computer writes there.
  quantum.controls.unavailable = true; await edit(b, second.id, "b-x"); await sync(b); await sync(a); assert.equal(await note(a, second.id), "b-x"); const rev = await a.api.local.status(); assert.equal(rev.isDefault, false);
  try { await toDefault(a); } finally { quantum.controls.unavailable = false; }
  const home = await cosmicOnly(a, t); assert.equal(home.due, true); assert.equal(home.deviceId, dual.deviceId); assert.equal((await a.api.local.status()).isDefault, true); assert.equal(await mine(a, t.folder, t.dataset) > 0, true);
  await sync(a); assert.equal((await state(a)).due, undefined); await sync(c); assert.equal(await note(c, second.id), "b-x"); await edit(c, first.id, "c-4"); await sync(c); await sync(a); assert.equal(await note(a, first.id), "c-4"); await sync(b); assert.equal(await note(b, first.id), "b-off"); checks += 7;
  // Choosing the folder again with Cosmic on, then leaving it while it is lost.
  await toFolder(a, t.folder); await dualState(a, t); await settle([a, b, c]); await same(a, b, c); await lost();
  const away = join(scratch, "out-away"), aside = join(t.folder, "Vault Sync"); await rename(aside, away);
  try { await toDefault(a); } finally { await rename(away, aside); }
  await cosmicOnly(a, t); for (const entry of [first, second]) assert.equal(await withEntry(a, entry.id), true); await settle([a, c]); await same(a, c); checks += 3;
});

// A computer of Cosmic only, with another one beside it; its folder is chosen later.
const cosmicPair = async name => { const t = { name, address: email(name) }; t.d = await make(`${name}-d`); t.kit = await t.d.api.create(password); t.made = [await put(t.d, `Synthetic ${name} 0`, true)]; await signIn(t.d, t.address); await t.d.api.sync.setupQuantum(); t.dataset = (await state(t.d)).datasetId; t.e = await joinCosmic(t, "e"); await settle([t.d, t.e]); return t; };
run("ways-clean", async () => {
  // Where nobody else writes in the folder it is cleaned when left, though another computer uses Cosmic; where somebody does, or joined after the last round, the packages stay.
  const t = await cosmicPair("clean"), { d, e } = t; t.folder = join(scratch, "clean-folder"); await mkdir(t.folder);
  await toFolder(d, t.folder); await dualState(d, t); await settle([d, e]); assert.equal(await mine(d, t.folder, t.dataset) > 0, true); assert.equal((await state(d)).shared === true, false);
  await toDefault(d); await cosmicOnly(d, t); assert.equal(await mine(d, t.folder, t.dataset), 0); await settle([d, e]); await same(d, e); checks += 3;
  const lateFolder = join(scratch, "clean-late"); await mkdir(lateFolder); await toFolder(d, lateFolder); await settle([d, e]); const away = join(scratch, "clean-late-away"), aside = join(lateFolder, "Vault Sync"); await rename(aside, away);
  try { await toDefault(d); } finally { await rename(away, aside); }
  const joined = await make("clean-f"); await joined.api.sync.join(lateFolder, { password }); await settle([joined]); await sync(d); await sync(d);
  assert.equal(await mine(d, lateFolder, t.dataset) > 0, true); assert.equal(await withEntry(joined, t.made[0].id), true); await settle([d, e, joined]); await same(d, e); checks += 3;
});

// A child process does one transition and stops after the Nth durable step of the home (a pointer, a journal, the store swap); the parent starts again and finishes it.
const childCode = `
  try {
    await import('./test/guard.mjs'); await import('./packages/service/test/privacy-fixture.mjs');
    const { startService } = await import('./packages/service/src/server.ts');
    const { unlock } = await import('vault-core');
    const { basename } = await import('node:path'), { default: fs } = await import('node:fs');
    const { WAYS_HOME, WAYS_ACTION, WAYS_STEP, WAYS_TARGET, WAYS_PASSWORD } = process.env;
    const service = await startService({ home: WAYS_HOME, idleMs: 1e12, presenceMs: 1e12 });
    const opened = await unlock((await service.vault.store.envelope()).state, WAYS_PASSWORD); opened.bytes.fill(0); service.vault.memory.open(opened.key, service.vault.memory.ticket());
    const names = new Set(['state.json', 'commit.json', 'local-move.json', 'detached.json', 'quantum-setup.json', 'quantum-switch.json', 'previous', 'store']);
    const watched = path => { const name = basename(String(path)); return names.has(name) || name.startsWith('local-cleanup-'); };
    let count = 0; for (const method of ['renameSync', 'unlinkSync', 'rmSync']) { const original = fs[method]; fs[method] = function (...args) { const result = original.apply(this, args); if (args.slice(0, method === 'renameSync' ? 2 : 1).some(watched) && ++count >= Number(WAYS_STEP)) process.exit(73); return result; }; }
    // Every package a transport really writes, into the folder or into Cosmic, counts as a step once it happened.
    const { FolderTransport } = await import('./packages/service/src/folder-transport.ts'), { QuantumTransport } = await import('./packages/service/src/quantum.ts');
    for (const proto of [FolderTransport.prototype, QuantumTransport.prototype]) { const original = proto.write; proto.write = async function (...args) { const result = await original.apply(this, args); if (result && ++count >= Number(WAYS_STEP)) process.exit(73); return result; }; }
    if (WAYS_ACTION === 'cosmic-on') await service.sync.setup(true);
    else if (WAYS_ACTION === 'cosmic-off') await service.sync.leave(false);
    else if (WAYS_ACTION === 'default') await service.sync.localDefault((await service.sync.localStatus()).revision, () => {});
    else { const { selection } = await service.sync.localInspect(WAYS_TARGET, 'move', 'vault-cli'); await service.sync.localChange(selection, (await service.sync.localStatus()).revision, 'vault-cli', () => {}); }
    process.exit(74);
  } catch (error) { try { (await import('node:fs')).writeFileSync(process.env.WAYS_HOME + '.child', String(error?.code ?? error?.name)); } catch {} process.exit(75); }
`;
const kindOf = header => header.origin === "folder" ? "folder" : header.folder ? "dual" : "cosmic";
const go = async (v, t, want) => { for (let n = 0; n < 4 && kindOf(await state(v)) !== want; n++) { const have = kindOf(await state(v)); if (have === "dual") { if (want === "folder") await act(v, () => v.api.sync.leave(false)); else await toDefault(v); } else if (have === "folder") await act(v, () => v.api.sync.setupQuantum()); else await toFolder(v, t.folder); } assert.equal(kindOf(await state(v)), want); };
const rowsOf = t => [
  { name: "cosmic-off", from: "dual", to: "folder", redo: () => act(t.a, () => t.a.api.sync.leave(false)), peers: [t.a, t.b] },
  { name: "cosmic-on", from: "folder", to: "dual", redo: () => act(t.a, () => t.a.api.sync.setupQuantum()), peers: [t.a, t.b, t.c] },
  { name: "default", from: "dual", to: "cosmic", redo: () => toDefault(t.a), peers: [t.a, t.b, t.c] },
  { name: "choose", from: "cosmic", to: "dual", redo: () => toFolder(t.a, t.folder), peers: [t.a, t.b, t.c] },
];
const sharing = (t, kind) => ({ folder: [t.b], dual: [t.b, t.c], cosmic: [t.c] })[kind];
// Each transition is stopped at every step (a durable file of the home, or a package written into the folder or Cosmic), the computer is started again, and then
//   a: the second try at once; b: one round first; c: one round, the others sync, the computer edits the second entry and creates a third, and every computer that shares a destination with it holds both before any second try;
//   d: as c, with the others syncing already before the computer starts again, so they read what the stopped process left.
// Nothing is a loser anywhere and the entries are equal everywhere, at every step. WAYS_ROW and WAYS_VARIANT narrow the run.
run("transitions-crash", async () => {
  for (const variant of (process.env.WAYS_VARIANT ?? "a,b,c,d").split(",")) for (const name of (process.env.WAYS_ROW ?? "cosmic-off,cosmic-on,default,choose").split(",")) {
    const t = await build(`crash-${variant}-${name}`, { entries: 2 }), { a, b, c } = t, row = rowsOf(t).find(item => item.name === name), ids = new Set(t.made.map(entry => entry.id)); await settle([a, b, c]);
    for (let step = Number(process.env.WAYS_FROM ?? 1); ; step++) {
      stage = `transitions-crash ${variant} ${name} ${step}`; assert.equal(step < 80, true); const mark = `${name}-${step}`;
      await go(a, t, row.from); await settle([a, b, c]); await edit(a, t.made[0].id, `crash-${mark}`);
      await a.api.close(); await a.service.shutdown();
      const exit = await new Promise((done, fail) => { const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], { cwd: new URL("../../../", import.meta.url), env: { ...process.env, WAYS_HOME: a.home, WAYS_ACTION: row.name, WAYS_STEP: String(step), WAYS_TARGET: t.folder, WAYS_PASSWORD: password }, windowsHide: true, stdio: "ignore", signal: AbortSignal.timeout(120000) }); child.once("exit", done); child.once("error", fail); });
      // 0xC0000409 is Windows ending the stopped process while a file operation was still open; it counts as the stop.
      // Windows refuses to delete the old folder while the other computers hold it open; cleanup is retried later, so that ends the run as unstopped.
      const refused = exit === 75 && await readFile(`${a.home}.child`, "utf8").catch(() => "") === "local_permission";
      assert.equal([73, 74, 0xC0000409].includes(exit) || refused, true);
      if (variant === "d") for (const v of [b, c]) await sync(v);
      Object.assign(a, await start(a.home)); gate(a);
      // A store lock the stopped process held is taken over once it is stale.
      for (let wait = 0; ; wait++) { try { await a.api.unlock(password); break; } catch (error) { if (error.code !== "unavailable" || wait >= 30) throw error; await new Promise(done => setTimeout(done, 2000)); } }
      let kind = kindOf(await state(a)); assert.equal([row.from, row.to].includes(kind), true);
      assert.deepEqual((await rows(a)).map(entry => entry.id), [...ids].sort((x, y) => x.localeCompare(y))); assert.equal(await note(a, t.made[0].id), `crash-${mark}`);
      if (variant !== "a") await act(a, () => a.api.sync.now());
      let edited = null;
      if (variant === "c" || variant === "d") {
        for (const v of [b, c]) await sync(v);
        await edit(a, t.made[1].id, `second-${mark}`); const third = await put(a, `Synthetic third ${mark}`, false); ids.add(third.id); await sync(a); for (const v of [b, c]) await sync(v);
        edited = kindOf(await state(a));
        for (const v of sharing(t, edited)) { assert.equal(await note(v, t.made[1].id), `second-${mark}`); assert.equal(await withEntry(v, third.id), true); assert.equal(await note(v, t.made[0].id), `crash-${mark}`); }
        checks += 3;
      }
      if (kindOf(await state(a)) === row.from) await row.redo();
      if (["default", "choose"].includes(name)) await act(a, async () => a.api.local.retry((await a.api.local.status()).revision)).catch(error => { if (error.code !== "invalid") throw error; });
      assert.equal(kindOf(await state(a)), row.to); await settle([a, b, c]); 
      // An edit made after the transition had committed reaches only the computers that share a destination with the new state; one made before it reaches everyone the transition keeps connected.
      const equal = edited === row.to ? [a, ...sharing(t, row.to)] : row.peers; await same(...equal); for (const v of [a, b, c]) assert.deepEqual(await losers(v), []); checks += 6;
      if (variant === "c" || variant === "d") { for (const v of equal) { assert.equal(await note(v, t.made[1].id), `second-${mark}`); assert.equal((await rows(v)).length, ids.size); } checks++; }
      if (exit === 74 || refused) break;
    }
    await go(a, t, "dual"); await settle([a, b, c]); await same(a, b, c);
  }
});

const aside = async (folder, run) => { const away = join(scratch, `away-${randomUUID()}`), place = join(folder, "Vault Sync"); await rename(place, away); try { await run(); } finally { await rename(away, place); } };
const stamp = value => Date.parse(value);
run("health", async () => {
  // Each destination keeps its own problem and last success; a problem of one never stops the other, and the views show only their own.
  const t = await build("health", { entries: 2 }), { a, b, c } = t, [first] = t.made, destinations = () => a.service.sync.destinations; await settle([a, b, c]);
  const views = async () => ({ local: await a.api.local.status(), account: await a.api.account.status() });
  const clear = async () => { now += 61000; await settle([a, b, c]); await settle([a, b, c]); const v = await views(); assert.equal(v.local.problem, null); assert.equal(v.account.problem, null); assert.equal(destinations().folder.problem, null); assert.equal(destinations().cosmic.problem, null); };
  const folderProblems = [
    ["missing", async run => aside(t.folder, run)],
    ["changed", async run => aside(t.folder, async () => { await mkdir(join(t.folder, "Vault Sync")); try { await run(); } finally { await rm(join(t.folder, "Vault Sync"), { recursive: true, force: true }); } })],
    ["locked", async run => { hooks.folder = async () => { throw Object.assign(new Error("synthetic_locked"), { code: "EBUSY" }); }; try { await run(); } finally { hooks.folder = null; } }],
    ["read-only", async run => { hooks.folder = async method => { if (method === "write" || method === "remove") throw Object.assign(new Error("synthetic_read_only"), { code: "EACCES" }); }; try { await run(); } finally { hooks.folder = null; } }],
    ["full", async run => { hooks.folder = async method => { if (method === "write") throw Object.assign(new Error("synthetic_full"), { code: "ENOSPC" }); }; try { await run(); } finally { hooks.folder = null; } }],
  ];
  for (const [name, wrapRun] of folderProblems) {
    await clear(); const before = destinations().folder.success; await wrapRun(async () => {
      await edit(a, first.id, `folder-${name}`); await sync(a); await sync(a); const v = await views(); assert.notEqual(v.local.problem, null); assert.equal(v.account.problem, null); assert.equal(destinations().cosmic.problem, null);
      assert.equal(stamp(v.account.lastSynced) > stamp(before), true); assert.equal(destinations().folder.success, before); await sync(c); assert.equal(await note(c, first.id), `folder-${name}`); await edit(c, first.id, `from-cosmic-${name}`); await sync(c); await sync(a); assert.equal(await note(a, first.id), `from-cosmic-${name}`);
    });
    await clear(); await settle([a, b, c]); assert.equal(await note(b, first.id), `from-cosmic-${name}`); await same(a, b, c); checks += 8;
  }
  const cosmicProblems = [
    ["offline", () => { quantum.controls.unavailable = true; }, () => { quantum.controls.unavailable = false; }],
    ["no plan", () => { quantum.account(t.address).plan = false; }, () => { quantum.account(t.address).plan = true; }],
    ["full", () => { quantum.account(t.address).full = true; }, () => { quantum.account(t.address).full = false; }],
    ["acceptance", () => { quantum.account(t.address).missingPolicies = [{ id: "terms", version: "2026-11-06", path: "/terms" }]; }, () => { quantum.account(t.address).missingPolicies = []; }],
    ["too many requests", () => { quantum.controls.busy = 100000; }, () => { quantum.controls.busy = 0; }],
  ];
  for (const [name, cause, repair] of cosmicProblems) {
    await clear(); const before = destinations().cosmic.success; cause(); now += 61000; let edited = "";
    try {
      edited = `cosmic-${name}`; await edit(a, first.id, edited); await sync(a); await sync(a); const v = await views(); assert.equal(v.local.problem, null); assert.equal(destinations().folder.problem, null);
      assert.equal(stamp(destinations().folder.success) > stamp(before), true); assert.equal(destinations().cosmic.success, before); assert.notEqual(destinations().cosmic.problem, null); assert.equal(v.account.lastSynced, before);
      await sync(b); assert.equal(await note(b, first.id), edited); await edit(b, first.id, `from-folder-${name}`); await sync(b); await sync(a); assert.equal(await note(a, first.id), `from-folder-${name}`);
    } finally { repair(); }
    await clear(); await settle([a, b, c]); assert.equal(await note(c, first.id), `from-folder-${name}`); await same(a, b, c); checks += 9;
  }
  // The signed-out case: the folder goes on, and Cosmic asks for the sign-in.
  quantum.account(t.address).refuseRefresh = true; quantum.expire(t.address); now += 61000; await edit(a, first.id, "signed-out"); await sync(a); await sync(a); const out = await views(); assert.equal(out.account.problem, "sync_signin_required"); assert.equal(out.local.problem, null); await sync(b); assert.equal(await note(b, first.id), "signed-out"); checks += 3;
  // Both are kept across a restart.
  const saved = JSON.stringify(destinations()); await restart(a); assert.equal(JSON.stringify(a.service.sync.destinations), saved); checks++;
  quantum.account(t.address).refuseRefresh = false; await signIn(a, t.address); await signIn(c, t.address); await clear(); await settle([a, b, c]); assert.equal(await note(c, first.id), "signed-out"); await same(a, b, c); checks += 2;
});
run("home-copied", async () => {
  // A home copied to another computer: Cosmic asks for the sign-in, the folder goes on with a new writer, and the sign-in brings Cosmic level.
  const t = await build("copied", { entries: 2 }), { a, b, c } = t, [first] = t.made; await settle([a, b, c]); const old = await state(a);
  await a.api.close(); await a.service.shutdown(); const path = join(a.home, "sync", "state.json"), header = JSON.parse(await readFile(path, "utf8")); header.binding = "0".repeat(64); await writeFile(path, JSON.stringify(header));
  Object.assign(a, await start(a.home)); gate(a); await a.api.unlock(password);
  await edit(a, first.id, "copied-edit"); await sync(a); const moved = await state(a); assert.notEqual(moved.deviceId, old.deviceId); assert.equal(moved.origin, "quantum"); assert.equal(moved.folder, t.folder);
  assert.equal((await a.api.account.status()).problem, "sync_signin_required"); assert.equal((await a.api.local.status()).problem, null); await sync(b); assert.equal(await note(b, first.id), "copied-edit"); await sync(c); assert.equal(await note(c, first.id) === "copied-edit", false);
  await signIn(a, t.address); await settle([a, b, c]); await settle([a, b, c]); assert.equal(await note(c, first.id), "copied-edit"); await same(a, b, c); assert.equal((await a.api.account.status()).problem, null); checks += 8;
});
run("sign-out", async () => {
  // Signing out with both on turns Cosmic off and the folder goes on; the same account signs in again and Cosmic on again; another account is refused and changes nothing.
  const t = await build("signout", { entries: 2 }), { a, b, c } = t, [first] = t.made; await settle([a, b, c]);
  await act(a, () => a.api.account.disconnect({ removeCopies: false, signOut: true })); const view = await a.api.account.status(); assert.equal(view.signedIn, false); assert.equal(view.sync, false); await folderOnly(a, t);
  await edit(a, first.id, "signed-out-edit"); await sync(a); await sync(b); assert.equal(await note(b, first.id), "signed-out-edit");
  await signIn(a, t.address); await act(a, () => a.api.sync.setupQuantum()); await dualState(a, t); await settle([a, b, c]); assert.equal(await note(c, first.id), "signed-out-edit"); await same(a, b, c);
  const before = await state(a), cosmicBefore = JSON.stringify([...remote(t.address, t.dataset).keys()]); await signIn(a, email("someone-else")); await edit(a, first.id, "other-account"); await sync(a); await sync(a);
  assert.equal((await a.api.account.status()).problem, "sync_signin_required"); assert.equal((await state(a)).quantum.account, t.address); assert.equal((await state(a)).deviceId, before.deviceId); assert.equal(JSON.stringify([...remote(t.address, t.dataset).keys()]), cosmicBefore); await sync(b); assert.equal(await note(b, first.id), "other-account"); checks += 12;
});

// `cursor` is left out: it is how far this computer has read the changes of Cosmic, and the background reader writes it about a second after a join, whatever else happens.
const world = async (v, folders, address) => JSON.stringify([{ ...JSON.parse(await readFile(join(v.home, "sync", "state.json"), "utf8")), cursor: undefined }, await Promise.all(folders.map(async folder => Promise.all((await walk(folder)).sort().map(async path => [path, digest(await readFile(path))])))), [...(quantum.account(address).datasets)].map(([id, set]) => [id, [...set].sort(([x], [y]) => x < y ? -1 : 1).map(([path, row]) => [path, digest(row.bytes)])])]);
run("identity", async () => {
  // Another vault on either side is refused, and a refusal changes nothing on disk or in Cosmic; the same vault in a folder is taken in.
  const t = await build("identity", { entries: 2 }), { a, b, c } = t; await settle([a, b, c]);
  const other = await setupFolder("identity-other", 1), q = other.a; await signIn(q, t.address); let before = await world(q, [other.folder], t.address);
  await reject(() => act(q, () => q.api.sync.setupQuantum()), "sync_dataset_exists"); assert.equal(await world(q, [other.folder], t.address), before); await folderOnly(q, other);
  const d = await joinCosmic(t, "d"); before = await world(d, [t.folder, other.folder], t.address);
  await reject(() => d.api.local.inspect(other.folder, "move"), "local_other_copy"); assert.equal(await world(d, [t.folder, other.folder], t.address), before); await cosmicOnly(d, t);
  await toFolder(d, t.folder); await dualState(d, t); await settle([a, b, c, d]); await same(a, b, c, d); for (const v of [a, b, c, d]) assert.deepEqual(await losers(v), []); checks += 6;
});
const populate = async (v, count) => { for (let i = 0; i < count; i++) { const entry = newEntry("note"); entry.title = `Synthetic size ${i}`; entry.note = `synthetic-${i}`; if (i % 20 === 0) await attach(v, entry, `synthetic attachment ${i}`); await v.api.entries.save(entry, 0); } };
const timed = async run => { const start = performance.now(); const result = await run(); return { result, ms: Math.round(performance.now() - start) }; };
run("sizes", async () => {
  // None, one and 200 entries (WAYS_SIZES=0,1,200,2000 adds 2,000, whose fixture alone takes about half an hour), some with attachments, through both destinations; the times and the requests to Cosmic are printed.
  for (const count of (process.env.WAYS_SIZES ?? "0,1,200").split(",").map(Number)) {
    const name = `size${count}`, folder = join(scratch, `${name}-folder`); await mkdir(folder); const a = await make(`${name}-a`); await a.api.create(password); await populate(a, count);
    const t = { name, folder, address: email(name), a }; await a.api.sync.setup(folder); t.dataset = (await state(a)).datasetId; await signIn(a, t.address);
    const on = await timed(() => act(a, () => a.api.sync.setupQuantum())); t.b = await joinFolder(t, "b"); const joined = await timed(() => joinCosmic(t, "c")); t.c = joined.result; const { b, c } = t;
    await settle([a, b, c]); assert.equal((await rows(a)).length, count); await same(a, b, c);
    let mark = quantum.requests.length; await sync(a); const idle = quantum.requests.length - mark;
    if (count) { await edit(a, (await rows(a))[0].id, "synthetic-size-edit"); mark = quantum.requests.length; await sync(a); } const afterEdit = quantum.requests.length - mark;
    await markDue(a); const numbered = await timed(() => sync(a));
    quantum.controls.unavailable = true; const entries = await rows(a);
    try { for (let i = 0; i < Math.min(20, entries.length); i++) { await edit(a, entries[i].id, `synthetic-away-${i}`); await sync(a); } } finally { quantum.controls.unavailable = false; }
    const catchUp = await timed(() => sync(a)); await settle([a, b, c]); await same(a, b, c); await ownDirectories({ folder, address: t.address }, a);
    console.log(`MEASURE entries=${count} cosmic-on=${on.ms}ms join-cosmic=${joined.ms}ms numbered-checkpoint=${numbered.ms}ms catch-up-of-${Math.min(20, entries.length)}-batches=${catchUp.ms}ms idle-round-requests=${idle} round-after-one-edit-requests=${afterEdit}`);
    checks += 5;
  }
});

run("server-pulse", async () => {
  // With a folder the round also runs every minute whatever the Cosmic feed does; with Cosmic only the timing is as it was.
  // A held feed never ends by itself here: on a slow computer that answer would bring one more round of its own, as it should, and the count would be off.
  const hold = quantum.controls.feedHoldMs; quantum.controls.feedHoldMs = 1e9;
  const t = await build("pulse", { entries: 1 }), { a, b, c } = t; await settle([a, b, c]);
  const pulses = new Map([[a, 0], [c, 0]]); for (const v of [a, c]) { const inner = v.service.sync.pulse; v.service.sync.pulse = function (...args) { pulses.set(v, pulses.get(v) + 1); return inner.apply(this, args); }; v.mute = false; }
  quantum.controls.feedFailure = 1e9; quantum.controls.feedRetryAfter = 1;
  const until = async check => { for (let i = 0; i < 2400 && !check(); i++) await new Promise(done => setTimeout(done, 50)); return check(); };
  // A round that only waits its turn counts as well: on a quick computer the first one of c, which it owes after joining, is still queued here.
  const idle = async () => { for (const v of [a, c]) { await v.service.serial(async () => {}); for (let i = 0; i < 2400 && (v.service.sync.pulsing > 0); i++) await new Promise(done => setTimeout(done, 50)); } };
  now += 61000; a.service.checkSync(); c.service.checkSync(); await idle(); const base = new Map(pulses);
  for (let round = 1; round <= 3; round++) { now += 61000; a.service.checkSync(); c.service.checkSync(); assert.equal(await until(() => pulses.get(a) >= base.get(a) + round), true); await idle(); }
  assert.equal(pulses.get(c), base.get(c)); quantum.controls.feedFailure = 0; quantum.controls.feedHoldMs = hold; checks += 4;
});
const keys = value => Object.keys(value).sort();
run("legacy", async () => {
  // Homes of one destination keep the state, files and requests they had: nothing of the second destination appears.
  const folderHome = await setupFolder("legacy-folder", 2), cosmicHome = await cosmicPair("legacy-cosmic");
  for (const [v, peers] of [[folderHome.a, []], [cosmicHome.d, [cosmicHome.e]]]) { await settle([v, ...peers]); await edit(v, (await rows(v))[0].id, "legacy-edit"); await settle([v, ...peers]); }
  const base = "binding,checkpoint,computers,conflicts,datasetId,deviceId,failure,folder,format,generationId,index,lastSynced,operations,origin,quantum,sequence";
  const f = await state(folderHome.a), q = await state(cosmicHome.d);
  assert.deepEqual(keys(f), `${base},local,shared`.split(",").filter(key => key !== "shared" || f.shared !== undefined).sort()); assert.equal(f.due, undefined); assert.equal(f.origin, "folder");
  assert.deepEqual(keys(q), `${base}${q.cursor === undefined ? "" : ",cursor"}`.split(",").sort()); assert.equal(q.due, undefined); assert.equal(q.folder, "");
  for (const v of [folderHome.a, cosmicHome.d]) { const names = (await readdir(join(v.home, "sync"))).sort(); assert.equal(names.includes("destinations.json"), false); const index = JSON.parse(await readFile(join(v.home, "sync", "index", (await state(v)).index, "0.json"), "utf8")); assert.equal(typeof index, "object"); }
  assert.equal([...remote(cosmicHome.address, cosmicHome.dataset).keys()].every(path => path === "dataset.vsync" || path.startsWith("writers/")), true); checks += 8;
});

try {
  for (const [name, body] of cases) { if (wanted ? !wanted.includes(name) : heavy.has(name)) continue; stage = name; await body(); }
} catch (error) { console.error(`Vault dual ways failed at ${stage}: ${typeof error?.code === "string" && /^[A-Za-z_]{1,40}$/.test(error.code) ? error.code : "assertion"}.`); if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*dual-ways\.test\.mjs(?:\?[\w-]+)?:\d+:\d+/.test(line)).join("\n")); throw new Error("dual ways service check failed"); }
finally { hooks.dead = false; for (const api of clients) await api.close().catch(() => undefined); for (const service of services) await service.shutdown(); await quantum.close(); assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 10 }); }
console.log(`Vault dual ways: ${checks} checks passed.`);
