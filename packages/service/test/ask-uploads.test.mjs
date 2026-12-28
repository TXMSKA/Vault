import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { connect } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { main } from "../../cli/src/main.ts";
import { encryptJson, newEntry } from "vault-core";
import { createAskFiles } from "../../app/src/main/ask-files.ts";

// What an agent's request and the uploads behind it must survive: waiting beside the queue, the file limit of one entry, a lock or a departure in the middle of a save, and the command line's answer. All data is synthetic.
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "match", "ok", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-ask-uploads-")), clients = [], services = [], password = randomBytes(30).toString("base64");
const only = process.argv.slice(2), pause = ms => new Promise(done => setTimeout(done, ms));
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
async function ready(name, options = {}) {
  const home = join(scratch, name), service = await startService({ home, idleMs: 1e9, presenceMs: 1e12, ...options }); services.push(service);
  const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
  const ui = await as("vault-app"), agent = await as("synthetic-agent", "agent"); await ui.apps.allow("synthetic-agent"); await ui.create(password);
  const chunkFiles = async () => (await readdir(join(home, "store"))).filter(file => file.startsWith("chunk-")).map(file => file.slice(6, -5));
  return { home, service, as, ui, agent, chunkFiles };
}
const put = async (api, bytes) => (await api.chunks.put(Array.from({ length: Math.ceil(bytes.length / 32768) }, (_, at) => bytes.subarray(at * 32768, (at + 1) * 32768).toString("base64")))).ids;
const upload = async (api, name, bytes) => { const chunks = []; for (let at = 0; at < bytes.length; at += 64 * 32768) chunks.push(...await put(api, bytes.subarray(at, at + 64 * 32768))); return { id: randomUUID(), name, type: "application/octet-stream", size: bytes.length, chunks }; };
const readBack = async (api, entry, file) => { const parts = []; for (let at = 0; at < file.chunks.length; at += 64) parts.push(...(await api.chunks.get(entry, file.chunks.slice(at, at + 64))).data.map(value => Buffer.from(value, "base64"))); return Buffer.concat(parts); };
const titled = async (api, title) => (await api.entries.list()).map(row => row.entry).filter(entry => entry.title === title);
/** Every chunk on disk belongs to an entry, and every chunk an entry holds is on disk. */
async function whole(at) { const disk = (await at.chunkFiles()).sort(), held = (await at.ui.entries.list()).flatMap(row => row.entry.files.flatMap(file => file.chunks)).sort(); check.deepEqual(disk, held); }
/** Runs `act` as the next write of an entry lands, `before` it or after it. */
function atSave(at, act, before = false) { const store = at.service.vault.store, save = store.save; store.save = async (...args) => { store.save = save; if (before) await act(); const result = await save.apply(store, args); if (!before) await act(); return result; }; }
const loop = async (at, id) => { for (;;) { const outcome = await at.agent.ask.wait(id); if (outcome.state !== "pending") return outcome; } };
const run = name => !only.length || only.includes(name);

try {
  if (run("wait")) {
    stage = "an asker that waits holds nothing up";
    // The default wait of 25 seconds, and an asker that asks again the moment it ends, as `vault ask` does.
    const at = await ready("wait"), { ui, agent } = at, bytes = randomBytes(3 * 1048576);
    let ticket = await agent.ask.request({ kind: "doc", name: "Waited", fields: [], files: ["F"] }), outcome = loop(at, ticket.id); await pause(500);
    let from = Date.now(); await ui.ask.answer(ticket.id, "save", [], [await upload(ui, "three.bin", bytes)]); check.ok(Date.now() - from < 10000);
    check.equal((await outcome).saved, true); const [saved] = await titled(ui, "Waited"); check.ok((await readBack(ui, saved.id, saved.files[0])).equals(bytes));
    ticket = await agent.ask.request({ kind: "apikey", name: "Waited key", fields: ["Token"] }); outcome = loop(at, ticket.id); await pause(500);
    from = Date.now(); await ui.ask.answer(ticket.id, "save", ["synthetic-value"]); check.ok(Date.now() - from < 10000);
    check.deepEqual((await outcome).values, [{ label: "Token", value: "synthetic-value" }]);
    // A lock while the asker waits: nothing waits on it, and no value is handed over afterwards.
    ticket = await agent.ask.request({ kind: "apikey", name: "Locked key", fields: ["Token"] }); outcome = loop(at, ticket.id); await pause(500);
    atSave(at, () => ui.lock()); from = Date.now(); await ui.ask.answer(ticket.id, "save", ["synthetic-value"]); check.ok(Date.now() - from < 10000);
    const locked = await outcome; check.deepEqual([locked.saved, locked.values], [true, undefined]);
  }

  if (run("limit")) {
    stage = "the files of one entry";
    const at = await ready("limit", { prompts: { waitMs: 5 } }), { ui, agent } = at, twenty = randomBytes(20 * 1048576);
    const several = async (kind, name, count) => { const labels = Array.from({ length: count }, (_, i) => `F${i}`), { id } = await agent.ask.request({ kind, name, fields: [], files: labels }), files = []; for (const label of labels) files.push(await upload(ui, label, twenty)); return { id, files }; };
    let ask = await several("env", "Proj", 3); await ui.ask.answer(ask.id, "save", [], ask.files);
    const [before] = await titled(ui, "Proj"), version = (await ui.entries.get(before.id)).version, disk = (await at.chunkFiles()).length;
    ask = await several("env", "Proj", 2); await check.rejects(ui.ask.answer(ask.id, "save", [], ask.files), error => error.code === "files_size");
    check.equal((await ui.entries.get(before.id)).version, version); check.equal((await at.chunkFiles()).length, disk); await whole(at); await ui.prompts.dismiss(ask.id);
    ask = await several("doc", "Five", 5); await check.rejects(ui.ask.answer(ask.id, "save", [], ask.files), error => error.code === "files_size");
    check.equal((await titled(ui, "Five")).length, 0); check.equal((await at.chunkFiles()).length, disk); await ui.prompts.dismiss(ask.id);
  }

  if (run("refused")) {
    stage = "a refused answer in a large vault";
    const at = await ready("refused", { prompts: { waitMs: 5 } }), { service, ui, agent } = at, bytes = randomBytes(5 * 1048576), source = join(scratch, "refused.bin"); await writeFile(source, bytes);
    const key = service.vault.memory.get(service.vault.memory.ticket());
    for (let n = 0; n < 1000; n++) { const note = { ...newEntry("note"), title: `Note ${n}` }; await writeFile(join(at.home, "store", `entry-${note.id}.json`), JSON.stringify({ version: 1, value: { id: note.id, sealed: await encryptJson(key, note, `entry:${note.id}`), chunks: [] } })); }
    let removals = 0, puts = 0, fail = 0;
    const api = { chunks: { put: data => { if (++puts === fail) throw Object.assign(new Error("cut"), { code: "unavailable" }); return ui.chunks.put(data); }, remove: ids => { removals++; return ui.chunks.remove(ids); } } };
    const chosen = async title => { const { id } = await agent.ask.request({ kind: "doc", name: title, fields: [], files: ["F"] }), files = createAskFiles(); await files.choose(id, 0, source, Date.now() + 3e5, () => true); return { id, files }; };
    let card = await chosen("Refused"), sent;
    await check.rejects(card.files.send(api, card.id, 1, async attachments => { sent = Date.now(); await ui.ask.answer(card.id, "save", ["one too many"], attachments); }), error => error.code === "invalid");
    check.ok(Date.now() - sent < 3000); check.ok(removals > 0); check.equal((await at.chunkFiles()).length, 0);
    // The card is free again.
    check.equal(card.files.remove(card.id, 0), true); await ui.prompts.dismiss(card.id);

    stage = "a failure during the upload";
    card = await chosen("Cut"); fail = puts + 2;
    await check.rejects(card.files.send(api, card.id, 1, async () => assert.fail("never answered")), error => error.code === "unavailable");
    check.ok(removals > 0); check.equal((await at.chunkFiles()).length, 0); await ui.prompts.dismiss(card.id);

    stage = "a reply lost after the save landed";
    card = await chosen("Landed"); removals = 0;
    await check.rejects(card.files.send(api, card.id, 1, async attachments => { await ui.ask.answer(card.id, "save", [], attachments); throw Object.assign(new Error("lost"), { code: "unavailable" }); }), error => error.code === "unavailable");
    const [kept] = await titled(ui, "Landed"); check.equal(removals, 0); check.ok((await readBack(ui, kept.id, kept.files[0])).equals(bytes));

    stage = "no reply and no save";
    card = await chosen("Silent"); const held = (await at.chunkFiles()).length;
    await check.rejects(card.files.send(api, card.id, 1, async () => { throw Object.assign(new Error("lost"), { code: "unavailable" }); }), error => error.code === "unavailable");
    check.equal(removals, 0); check.ok((await at.chunkFiles()).length > held);
    await ui.lock(); await ui.unlock(password); check.equal((await at.chunkFiles()).length, held); check.ok((await readBack(ui, kept.id, kept.files[0])).equals(bytes));
  }

  if (run("eighty")) {
    stage = "two refused answers of 80 MB and then a save";
    const at = await ready("eighty", { prompts: { waitMs: 5 } }), { ui, agent } = at, source = join(scratch, "twenty.bin"); await writeFile(source, randomBytes(20 * 1048576));
    const labels = ["1", "2", "3", "4"], { id } = await agent.ask.request({ kind: "doc", name: "Big", fields: [], files: labels }), files = createAskFiles();
    for (let i = 0; i < 4; i++) await files.choose(id, i, source, Date.now() + 6e5, () => true);
    // Refused before the answer's handler runs, so the service drops nothing itself.
    for (let i = 0; i < 2; i++) { await check.rejects(files.send(ui, id, 4, async () => { throw Object.assign(new Error("refused"), { code: "busy" }); }), error => error.code === "busy"); check.equal((await at.chunkFiles()).length, 0); }
    await files.send(ui, id, 4, attachments => ui.ask.answer(id, "save", [], attachments)); await whole(at); check.equal((await at.chunkFiles()).length, 2560);
    stage = "a held chunk is not removed";
    const [kept] = await titled(ui, "Big"), held = kept.files[0].chunks[0], [loose] = (await ui.chunks.put([Buffer.from("loose").toString("base64")])).ids;
    await check.rejects(ui.chunks.remove([loose, held]), error => error.code === "conflict"); check.equal((await at.chunkFiles()).length, 2560); await whole(at);
    check.deepEqual(await ui.chunks.remove([randomUUID()]), { ok: true });
  }

  if (run("uploads")) {
    stage = "a lock in the middle of an upload";
    let at = await ready("uploads", { prompts: { waitMs: 5 } });
    const { ui, agent } = at, six = randomBytes(6 * 1048576), doc = (title, files) => ({ ...newEntry("doc"), title, files });
    await put(ui, six.subarray(0, 64 * 32768)); await put(ui, six.subarray(64 * 32768, 128 * 32768)); await ui.lock(); await ui.unlock(password); await whole(at);
    stage = "a lock that lands while a save runs";
    // Before the write, the save ends locked; after it, the file is whole.
    for (const before of [true, false]) {
      const entry = doc(`At ${before}`, [await upload(ui, "six.bin", six)]); atSave(at, () => ui.lock(), before);
      await ui.entries.save(entry, 0).catch(() => undefined); await ui.unlock(password); await whole(at);
      for (const row of await titled(ui, entry.title)) check.ok((await readBack(ui, row.id, row.files[0])).equals(six));
    }
    for (const delay of [0, 1, 3, 6, 10, 15, 25, 40, 70, 120]) for (const by of ["form", "request"]) {
      const title = `Race ${by} ${delay}`, bytes = randomBytes(300000), file = await upload(ui, "r.bin", bytes);
      const id = by === "request" ? (await agent.ask.request({ kind: "doc", name: title, fields: [], files: ["F"] })).id : undefined;
      const save = (id ? ui.ask.answer(id, "save", [], [file]) : ui.entries.save(doc(title, [file]), 0)).catch(() => undefined);
      await pause(delay); await ui.lock(); await save; await ui.unlock(password); await whole(at);
      const rows = await titled(ui, title); check.ok(rows.length <= 1); if (rows.length) check.ok((await readBack(ui, rows[0].id, rows[0].files[0])).equals(bytes));
      if (id) await ui.prompts.dismiss(id).catch(() => undefined);
    }
    stage = "what a lock leaves alone";
    const kept = randomBytes(100000), good = doc("Good", [await upload(ui, "g.bin", kept)]); await ui.entries.save(good, 0);
    // A chunk that did not come from this process, as one a sync pulse writes before its entry or a restore brings.
    const other = randomUUID(); await at.service.vault.store.putChunk(other, { iv: randomBytes(12).toString("base64"), data: randomBytes(64).toString("base64") });
    const pending = await upload(ui, "p.bin", kept); await ui.entries.save(doc("Unrelated", []), 0);
    check.ok((await at.chunkFiles()).includes(pending.chunks[0]));
    await ui.entries.save(doc("Pending", [pending]), 0); await ui.lock(); await ui.unlock(password);
    check.ok((await at.chunkFiles()).includes(other)); await at.service.vault.store.removeChunk(other);
    for (const title of ["Good", "Pending"]) { const [row] = await titled(ui, title); check.ok((await readBack(ui, row.id, row.files[0])).equals(kept)); }
    await whole(at);
    const backup = join(scratch, "copy.vault"), there = await ready("restored", { prompts: { waitMs: 5 } });
    await ui.exportToFile(password, backup, { proof: { masterPassword: password } }); await there.ui.restoreFromFile(backup, password); await there.ui.lock(); await there.ui.unlock(password);
    const [back] = await titled(there.ui, "Good"); check.ok((await readBack(there.ui, back.id, back.files[0])).equals(kept)); await whole(there);

    stage = "the app leaves in the middle of a save";
    for (const saving of [false, true]) {
      at = await ready(`leaving-${saving}`);
      const bytes = randomBytes(3 * 1048576), file = await upload(at.ui, "l.bin", bytes);
      if (saving) atSave(at, () => at.ui.close(), true);
      if (saving) await at.ui.entries.save(doc("Left", [file]), 0).catch(() => undefined); else await at.ui.close();
      const again = await at.as("vault-app"); check.equal((await again.status()).unlocked, false); await again.unlock(password); await whole({ ...at, ui: again });
      for (const row of await titled(again, "Left")) check.ok((await readBack(again, row.id, row.files[0])).equals(bytes));
    }
    stage = "the service stops with an upload pending";
    at = await ready("stopping"); await upload(at.ui, "s.bin", randomBytes(200000)); await at.service.shutdown(); check.deepEqual(await at.chunkFiles(), []);
  }

  if (run("cli")) {
    stage = "the command line hears that it was saved";
    const at = await ready("cli", { prompts: { waitMs: 300 } }), previous = [process.env.VAULT_HOME, process.env.LC_ALL]; process.env.VAULT_HOME = at.home;
    for (const [kind, json, language] of [["apikey", false, "en"], ["apikey", true, "es"], ["env", false, "es"], ["env", true, "en"]]) {
      process.env.LC_ALL = language;
      const out = [], err = [], io = { input: async () => Buffer.alloc(0), isTTY: () => false, async ask() { throw new Error("unexpected_test_input"); }, write: value => out.push(value), error: value => err.push(`${value}\n`), out: value => out.push(value), err: value => err.push(value) };
      const running = main(["ask", kind, `Cli ${kind} ${json}`, "--field", "A", ...json ? ["--json"] : [], "--agent", "synthetic-agent"], io);
      let prompt; while (!(prompt = (await at.ui.prompts.list(true)).find(item => item.kind === "entryask"))) await pause(20);
      atSave(at, () => at.ui.lock()); await at.ui.ask.answer(prompt.id, "save", ["synthetic-value"]); await at.ui.unlock(password);
      check.equal(await running, 5); check.deepEqual(out, []); check.equal(err.at(-1), "locked\n");
      check.match(err.join(""), language === "es" ? /Se guardó, pero Vault se bloqueó antes de entregar el valor\./ : /It was saved, but Vault locked before the value could be given\./);
      check.ok(!err.join("").includes("synthetic-value"));
    }
    [process.env.VAULT_HOME, process.env.LC_ALL] = previous; if (process.env.VAULT_HOME === undefined) delete process.env.VAULT_HOME; if (process.env.LC_ALL === undefined) delete process.env.LC_ALL;
  }
  console.log(`Vault uploads and waits: ${checks} checks passed.`);
} catch (error) {
  // Assertions can include input; only the stage, the code and the test's own lines are printed.
  console.error(`Vault uploads and waits failed at ${stage}: ${error?.code === "ERR_ASSERTION" ? "assertion" : error?.code ?? "operation"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*ask-uploads\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  for (const client of clients) await client.close().catch(() => undefined);
  for (const service of services) await service.shutdown().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
}
