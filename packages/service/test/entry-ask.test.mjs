import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { ServiceError } from "../src/errors.ts";
import { PROMPT_LIMITS, Prompts } from "../src/prompts.ts";
import { main } from "../../cli/src/main.ts";
import { askCommand } from "../../cli/src/ask.ts";
import { keyApps } from "../../core/dist/index.js";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-entry-ask-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64");
let now = 1000000, checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "match", "rejects", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = (operation, code) => check.rejects(operation, error => { if (!(error instanceof VaultClientError && error.code === code)) console.error("got", error?.code, error?.message, "wanted", code); return error instanceof VaultClientError && error.code === code; });
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
// Waits until the asking caller's prompt shows in the window's list.
async function pendingId(ui, kind) { for (let tries = 0; tries < 60; tries++) { const row = (await ui.prompts.list(true)).find(prompt => prompt.kind === kind); if (row) return row; await new Promise(done => setTimeout(done, 100)); } throw new Error("no_prompt"); }
const titled = async (ui, title) => (await ui.entries.list()).filter(row => row.entry.title === title);

try {
  const service = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 60 } }); services.push(service);
  const ui = await as("vault-app"), cli = await as("vault-cli"), lyra = await as("lyra"), agent = await as("synthetic-agent", "agent"), other = await as("other-agent", "agent");
  await ui.apps.allow("synthetic-agent"); await ui.apps.allow("other-agent"); await ui.create(password);

  stage = "who may ask";
  const apikey = { kind: "apikey", name: "Cloudflare", fields: ["Token"] };
  const nova = await as("nova"), unknown = "0f8fad5b-d9cb-469f-a165-70867728950e";
  await rejects(() => nova.ask.request(apikey), "not_found"); await rejects(() => nova.ask.wait(unknown), "not_found");
  await rejects(() => lyra.ask.request(apikey), "forbidden"); await rejects(() => lyra.ask.wait(unknown), "forbidden");
  await rejects(() => agent.ask.answer("0f8fad5b-d9cb-469f-a165-70867728950e", "once", [""]), "forbidden");

  stage = "invalid asks";
  const bad = [
    { ...apikey, kind: "ssh" }, { ...apikey, kind: "signing" }, { ...apikey, name: "" }, { ...apikey, name: "   " }, { ...apikey, name: "x".repeat(101) }, { ...apikey, name: "line\nbreak" },
    { ...apikey, note: "x".repeat(301) }, { ...apikey, note: "bell\u0007" }, { ...apikey, fields: [] }, { ...apikey, fields: Array.from({ length: 33 }, (_, index) => `F${index}`) },
    { ...apikey, fields: ["A", "a"] }, { ...apikey, fields: [""] }, { ...apikey, fields: ["x".repeat(101)] }, { ...apikey, fields: "Token" }, { ...apikey, fields: [1] },
    { kind: "env", name: "Env", fields: ["1BAD"] }, { kind: "env", name: "Env", fields: ["HAS SPACE"] }, { kind: "env", name: "Env", fields: ["DASH-ED"] },
  ];
  for (const input of bad) await rejects(() => agent.ask.request(input), "invalid");
  check.equal((await ui.prompts.list(true)).length, 0);
  const widest = await agent.ask.request({ kind: "env", name: "x".repeat(100), note: "n".repeat(300), fields: Array.from({ length: 32 }, (_, index) => `F${index}`.padEnd(100, "X")) });
  check.equal((await pendingId(ui, "entryask")).summary.fields.length, 32); await ui.prompts.dismiss(widest.id);

  stage = "use once";
  const first = await agent.ask.request({ ...apikey, name: "  Cloudflare notes ", note: "DNS token" });
  const prompt = await pendingId(ui, "entryask"); check.equal(prompt.id, first.id); check.equal(prompt.app.id, "synthetic-agent");
  check.deepEqual(prompt.summary, { kind: "apikey", name: "Cloudflare notes", note: "DNS token", fields: ["Token"], exists: false });
  check.deepEqual(await agent.ask.wait(first.id), { state: "pending" });
  await rejects(() => other.ask.wait(first.id), "not_found"); await rejects(() => cli.ask.wait(first.id), "not_found");
  await rejects(() => agent.ask.answer(first.id, "once", ["x"]), "forbidden"); await rejects(() => cli.ask.answer(first.id, "once", ["x"]), "forbidden");
  await rejects(() => ui.ask.answer(first.id, "once", []), "invalid"); await rejects(() => ui.ask.answer(first.id, "once", ["a", "b"]), "invalid"); await rejects(() => ui.ask.answer(first.id, "keep", ["a"]), "invalid");
  await rejects(() => ui.ask.answer(first.id, "once", ["x".repeat(64 * 1024 + 1)]), "invalid");
  check.deepEqual(await ui.ask.answer(first.id, "once", ["sk_test_once"]), { ok: true });
  check.deepEqual(await agent.ask.wait(first.id), { state: "done", saved: false, values: [{ label: "Token", value: "sk_test_once" }] });
  check.deepEqual(await agent.ask.wait(first.id), { state: "done", saved: false });
  await rejects(() => other.ask.wait(first.id), "not_found"); await rejects(() => ui.ask.answer(first.id, "once", ["y"]), "not_pending");
  check.equal((await titled(ui, "Cloudflare notes")).length, 0);

  stage = "empty values";
  const blank = await agent.ask.request({ kind: "env", name: "Blank", fields: ["A", "B"] }); await pendingId(ui, "entryask");
  await ui.ask.answer(blank.id, "once", ["", ""]); check.deepEqual(await agent.ask.wait(blank.id), { state: "done", saved: false, values: [{ label: "A", value: "" }, { label: "B", value: "" }] });

  stage = "save an API key";
  const saving = await agent.ask.request({ kind: "apikey", name: "Cloudflare notes", note: "DNS token", fields: ["Token", "Account"] }); await pendingId(ui, "entryask");
  check.deepEqual(await ui.ask.answer(saving.id, "save", ["tok_123", "acct_9"]), { ok: true });
  const saved = await agent.ask.wait(saving.id); check.equal(saved.state, "done"); check.equal(saved.saved, true); check.match(saved.entry, /^[0-9a-f-]{36}$/);
  check.deepEqual(saved.values, [{ label: "Token", value: "tok_123" }, { label: "Account", value: "acct_9" }]);
  const row = await ui.entries.get(saved.entry); check.equal(row.entry.kind, "apikey"); check.equal(row.entry.title, "Cloudflare notes"); check.equal(row.entry.note, "DNS token");
  check.equal(row.entry.fields.length, 3);
  check.equal(row.entry.fields.find(field => field.id === "key").value, "tok_123"); check.equal(row.entry.fields.find(field => field.id === "key").secret, true);
  const extra = row.entry.fields.find(field => field.name === "Account"); check.equal(extra.value, "acct_9"); check.equal(extra.secret, true); check.equal(row.entry.fields.find(field => field.id === "apps").value, "");
  check.deepEqual(await agent.ask.wait(saving.id), { state: "done", saved: true, entry: saved.entry });

  stage = "a second entry of the same name";
  const again = await agent.ask.request({ kind: "apikey", name: "Cloudflare notes", fields: ["Token"] }); const duplicate = await pendingId(ui, "entryask");
  check.equal(duplicate.summary.exists, true); check.equal(duplicate.summary.note, "");
  await ui.ask.answer(again.id, "save", ["tok_456"]); const second = await agent.ask.wait(again.id);
  check.equal((await titled(ui, "Cloudflare notes")).length, 2); check.equal((await ui.entries.get(saved.entry)).entry.fields.find(field => field.id === "key").value, "tok_123");
  check.equal((await ui.entries.get(second.entry)).entry.fields.find(field => field.id === "key").value, "tok_456");
  const otherKind = await agent.ask.request({ kind: "env", name: "Cloudflare notes", fields: ["TOKEN"] }); check.equal((await pendingId(ui, "entryask")).summary.exists, false); await ui.prompts.dismiss(otherKind.id);

  stage = "save an environment";
  const environment = await agent.ask.request({ kind: "env", name: "Nebula production", note: "server .env", fields: ["DATABASE_URL", "SESSION_SECRET", "EMPTY"] }); await pendingId(ui, "entryask");
  await ui.ask.answer(environment.id, "save", ["postgres://synthetic", "s3cret", ""]);
  const env = await agent.ask.wait(environment.id), stored = (await ui.entries.get(env.entry)).entry;
  check.equal(stored.kind, "env"); check.equal(stored.note, "server .env"); check.deepEqual(stored.fields.map(field => [field.id, field.name, field.value, field.secret]), [["DATABASE_URL", "DATABASE_URL", "postgres://synthetic", true], ["SESSION_SECRET", "SESSION_SECRET", "s3cret", true], ["EMPTY", "EMPTY", "", true]]);
  const before = await ui.entries.get(env.entry);
  const twin = await agent.ask.request({ kind: "env", name: "Nebula production", note: "ignored", fields: ["SESSION_secret", "NEW_VAR", "EMPTY", "BLANK_NEW"] }); check.equal((await pendingId(ui, "entryask")).summary.exists, true);
  await ui.ask.answer(twin.id, "save", ["rotated", "added", "", ""]); const updated = await agent.ask.wait(twin.id);
  check.equal(updated.saved, true); check.equal(updated.entry, env.entry); check.equal((await titled(ui, "Nebula production")).length, 1);
  const after = await ui.entries.get(env.entry);
  check.equal(after.version, before.version + 1); check.equal(after.entry.note, "server .env"); check.equal(Date.parse(after.entry.updatedAt) >= Date.parse(before.entry.updatedAt), true);
  check.deepEqual(after.entry.fields.map(field => [field.id, field.value, field.secret]), [["DATABASE_URL", "postgres://synthetic", true], ["SESSION_SECRET", "rotated", true], ["EMPTY", "", true], ["NEW_VAR", "added", true]]);
  check.deepEqual(updated.values.map(item => item.label), ["SESSION_secret", "NEW_VAR", "EMPTY", "BLANK_NEW"]);

  stage = "a value too large to keep";
  const large = await agent.ask.request({ kind: "apikey", name: "Large", fields: ["Token"] }); await pendingId(ui, "entryask");
  await rejects(() => ui.ask.answer(large.id, "save", ["x".repeat(33000)]), "too_large"); check.deepEqual(await agent.ask.wait(large.id), { state: "pending" });
  await ui.ask.answer(large.id, "once", ["x".repeat(33000)]); check.equal((await agent.ask.wait(large.id)).values[0].value.length, 33000); check.equal((await titled(ui, "Large")).length, 0);

  stage = "cancel and expiry";
  const refused = await agent.ask.request(apikey); await pendingId(ui, "entryask"); await ui.prompts.dismiss(refused.id);
  check.deepEqual(await agent.ask.wait(refused.id), { state: "cancelled" }); await rejects(() => ui.ask.answer(refused.id, "once", ["x"]), "not_pending");
  const late = await agent.ask.request(apikey); await pendingId(ui, "entryask"); now += PROMPT_LIMITS.expiresMs;
  check.deepEqual(await agent.ask.wait(late.id), { state: "expired" }); await rejects(() => ui.ask.answer(late.id, "once", ["x"]), "not_pending");
  check.equal((await ui.prompts.list(true)).length, 0);

  stage = "locked";
  await ui.lock(); await rejects(() => agent.ask.request(apikey), "locked");
  await ui.unlock(password);
  const held = await agent.ask.request({ kind: "apikey", name: "Held", fields: ["Token"] }); await pendingId(ui, "entryask");
  await ui.lock();
  await rejects(() => ui.ask.answer(held.id, "save", ["x"]), "locked"); check.deepEqual(await agent.ask.wait(held.id), { state: "pending" });
  check.deepEqual(await ui.ask.answer(held.id, "once", ["typed while locked"]), { ok: true });
  check.deepEqual(await agent.ask.wait(held.id), { state: "done", saved: false, values: [{ label: "Token", value: "typed while locked" }] });
  await ui.unlock(password);
  const unread = await agent.ask.request({ kind: "apikey", name: "Unread", fields: ["Token"] }); await pendingId(ui, "entryask");
  await ui.ask.answer(unread.id, "once", ["never read"]); await ui.lock();
  check.deepEqual(await agent.ask.wait(unread.id), { state: "done", saved: false }); await ui.unlock(password);
  check.equal((await titled(ui, "Held")).length, 0);

  stage = "values held in memory only";
  {
    const prompts = new Prompts(() => now, { list: () => [] }, { unlocked: () => true, start() {} }), app = { id: "synthetic-agent", name: "synthetic-agent" };
    const ticket = prompts.entryAsk(app, { kind: "env", name: "Unit", note: "", fields: ["A"], exists: false });
    await prompts.entryAskAnswer(ticket.id, ["secret"]); const row = prompts.asked.get(ticket.id);
    check.deepEqual(row.ask.values, ["secret"]); prompts.cancelForErase(); check.equal(row.ask.values, undefined);
    const again = new Prompts(() => now, { list: () => [] }, { unlocked: () => true, start() {} }, { expiresMs: 10 }), pending = again.entryAsk(app, { kind: "env", name: "Unit", note: "", fields: ["A"], exists: false });
    now += 20; check.deepEqual(await again.entryAskWait(app, pending.id), { state: "expired" }); check.equal(again.asked.get(pending.id).ask.values, undefined);
    await assert.rejects(() => again.entryAskWait({ id: "nova", name: "nova" }, pending.id), error => error instanceof ServiceError && error.code === "not_found");
  }

  stage = "any entry";
  {
    const chunkFiles = async () => (await readdir(join(home, "store"))).filter(name => name.startsWith("chunk-")).length;
    const upload = async (name, bytes, api = ui) => { const chunks = []; for (let at = 0; at < bytes.length; at += 32768) chunks.push(...(await api.chunks.put([bytes.subarray(at, at + 32768).toString("base64")])).ids); return { id: randomUUID(), name, type: "application/octet-stream", size: bytes.length, chunks }; };
    const readBack = async (entryId, file, api = ui) => Buffer.concat((await api.chunks.get(entryId, file.chunks)).data.map(value => Buffer.from(value, "base64")));
    const asked = async input => { const ticket = await agent.ask.request(input); return { id: ticket.id, prompt: await pendingId(ui, "entryask") }; };
    const shared = async entryId => keyApps((await ui.entries.get(entryId)).entry);
    const shape = entry => entry.fields.map(field => [field.id.length === 36 ? "own" : field.id, field.name, field.value, field.secret]);
    const bytes = randomBytes(70000);

    // One request per kind: what is stored, and what the asking app hears.
    const kinds = [
      { kind: "login", fields: ["Username", "PASSWORD", "website", "Recovery PIN"], values: ["ada", "pw-synthetic", "https://example.com", "4321"], files: [], stored: [["username", "", "ada", false], ["password", "", "pw-synthetic", true], ["website", "", "https://example.com", false], ["own", "Recovery PIN", "4321", true]] },
      { kind: "login", name: "Bare login", fields: ["Token"], values: ["t-1"], files: [], stored: [["password", "", "", true], ["own", "Token", "t-1", true]] },
      { kind: "card", fields: ["holder", "Number", "expiry", "securityCode", "Bank", "Phone"], values: ["ADA LOVELACE", "4111111111111111", "04/29", "123", "Synthetic Bank", "555"], files: ["Front"], stored: [["bank", "", "Synthetic Bank", false], ["number", "", "4111111111111111", true], ["expiry", "", "04/29", false], ["securityCode", "", "123", true], ["holder", "", "ADA LOVELACE", false], ["own", "Phone", "555", true]] },
      { kind: "key", fields: ["API secret", "License"], values: ["k-1", "l-1"], files: [], stored: [["key", "", "k-1", true], ["license", "", "l-1", true]] },
      { kind: "key", name: "Named key", fields: ["Other", "Key"], values: ["o-1", "k-2"], files: [], stored: [["key", "", "k-2", true], ["own", "Other", "o-1", true]] },
      { kind: "doc", fields: ["Passport number"], values: ["X1"], files: ["Scan", "Photo"], stored: [["own", "Passport number", "X1", true]] },
      { kind: "note", fields: [], values: [], files: ["Recovery sheet"], stored: [] },
      { kind: "custom", fields: ["username", "apps", "$apps"], values: ["u", "lyra", "lyra"], files: [], stored: [["own", "username", "u", true], ["own", "apps", "lyra", true], ["own", "$apps", "lyra", true]] },
    ];
    for (const item of kinds) {
      const name = item.name ?? `Any ${item.kind}`, input = { kind: item.kind, name, note: "synthetic note", fields: item.fields, ...item.files.length ? { files: item.files } : {} };
      const { id, prompt } = await asked(input);
      check.deepEqual(prompt.summary, { kind: item.kind, name, note: "synthetic note", fields: item.fields, ...item.files.length ? { files: item.files } : {}, exists: false });
      const before = await chunkFiles();
      const files = []; for (const label of item.files) files.push(await upload(`synthetic-${label}.bin`, bytes));
      await rejects(() => ui.ask.answer(id, "once", item.values, files), "invalid");
      check.equal(await chunkFiles(), before);
      const again = []; for (const label of item.files) again.push(await upload(`synthetic-${label}.bin`, bytes));
      check.deepEqual(await ui.ask.answer(id, "save", item.values, again), { ok: true });
      const outcome = await agent.ask.wait(id);
      check.deepEqual(outcome, { state: "done", saved: true, entry: outcome.entry, fields: item.fields, ...item.files.length ? { files: item.files } : {} });
      check.equal(service.prompts.asked.get(id).ask.values, undefined);
      const entry = (await ui.entries.get(outcome.entry)).entry;
      check.equal(entry.kind, item.kind); check.equal(entry.title, name); check.equal(entry.note, "synthetic note"); check.deepEqual(shape(entry), item.stored);
      check.equal(entry.files.length, item.files.length); for (const file of entry.files) check.ok((await readBack(entry.id, file)).equals(bytes));
      check.deepEqual(await shared(entry.id), []);
      const second = await asked(input); check.equal(second.prompt.summary.exists, true); await ui.prompts.dismiss(second.id);
    }
    for (const [kind, fields] of [["apikey", ["Token", "apps", "$apps"]], ["env", ["apps"]], ["login", ["apps", "$apps"]], ["key", ["x", "apps", "$apps"]]]) {
      const { id } = await asked({ kind, name: `Shared ${kind}`, fields }); await ui.ask.answer(id, "save", fields.map(() => "lyra")); check.deepEqual(await shared((await agent.ask.wait(id)).entry), []);
    }

    stage = "three keys and a file";
    const three = { kind: "env", name: "Three keys", fields: ["ONE", "TWO", "THREE"], files: ["Service account"] };
    const made = await asked(three), first = await upload("synthetic-account.json", bytes);
    await ui.ask.answer(made.id, "save", ["1", "2", "3"], [first]);
    const created = await agent.ask.wait(made.id);
    check.deepEqual(created, { state: "done", saved: true, entry: created.entry, values: [{ label: "ONE", value: "1" }, { label: "TWO", value: "2" }, { label: "THREE", value: "3" }], files: ["Service account"] });
    check.deepEqual(await agent.ask.wait(made.id), { state: "done", saved: true, entry: created.entry, files: ["Service account"] });
    const merged = await asked(three), next = await upload("synthetic-second.json", randomBytes(100)); check.equal(merged.prompt.summary.exists, true);
    await ui.ask.answer(merged.id, "save", ["uno", "", ""], [next]); check.equal((await agent.ask.wait(merged.id)).entry, created.entry);
    const project = (await ui.entries.get(created.entry)).entry;
    check.deepEqual(project.fields.map(field => [field.id, field.value]), [["ONE", "uno"], ["TWO", "2"], ["THREE", "3"]]);
    check.deepEqual(project.files.map(file => file.name), ["synthetic-account.json", "synthetic-second.json"]);
    check.ok((await readBack(project.id, project.files[0])).equals(bytes));
    const only = await asked({ kind: "apikey", name: "Only a file", fields: [], files: ["Key file"] }); await ui.ask.answer(only.id, "save", [], [await upload("synthetic.pem", randomBytes(10))]);
    const onlyOutcome = await agent.ask.wait(only.id); check.deepEqual(onlyOutcome.values, []); check.deepEqual(onlyOutcome.files, ["Key file"]); check.equal((await ui.entries.get(onlyOutcome.entry)).entry.fields.find(field => field.id === "key").value, "");

    stage = "refusals of fields and files";
    const env = { kind: "env", name: "Refused", fields: ["A"] };
    for (const input of [
      { ...env, kind: "ssh" }, { ...env, kind: "signing" }, { ...env, kind: "other" }, { ...env, fields: [], files: [] }, { ...env, fields: [] }, { ...env, files: ["a"] }, { ...env, files: ["B", "b"] }, { ...env, files: [""] }, { ...env, files: ["x".repeat(101)] }, { ...env, files: "B" }, { ...env, files: [1] },
      { ...env, files: Array.from({ length: 32 }, (_, index) => `f${index}`) }, { kind: "doc", name: "x", fields: ["Same"], files: ["same"] },
    ]) await rejects(() => agent.ask.request(input), "invalid");
    const spaced = await asked({ ...env, files: ["Service account.json"] }); await ui.prompts.dismiss(spaced.id);
    const login = await asked({ kind: "login", name: "Once", fields: ["username"] }); await rejects(() => ui.ask.answer(login.id, "once", ["x"]), "invalid"); await ui.prompts.dismiss(login.id);
    const held = await asked({ kind: "env", name: "Refused", fields: ["A"], files: ["B"] }), count = await chunkFiles();
    const refused = async (action, values, files, code) => { await rejects(() => ui.ask.answer(held.id, action, values, files), code); check.equal(await chunkFiles(), count); };
    await refused("once", ["x"], [await upload("a", randomBytes(5))], "invalid");
    await refused("save", ["x"], [], "invalid");
    await refused("save", ["x"], [await upload("a", randomBytes(5)), await upload("b", randomBytes(5))], "invalid");
    await refused("save", [], [await upload("a", randomBytes(5))], "invalid");
    await refused("save", ["x"], [{ id: randomUUID(), name: "a", type: "a/b", size: 5, chunks: [randomUUID()] }], "invalid");
    await refused("save", ["x"], [{ ...await upload("a", randomBytes(5)), size: 20 * 1024 * 1024 + 1 }], "invalid");
    await refused("save", ["x"], [{ ...await upload("a", randomBytes(5)), name: "n".repeat(181) }], "invalid");
    await refused("save", ["x"], [{ ...await upload("a", randomBytes(5)), extra: 1 }], "invalid");
    await refused("save", ["x".repeat(33000)], [await upload("a", randomBytes(5))], "too_large");
    // A chunk another entry holds is never taken or removed.
    await refused("save", ["x"], [{ ...first, id: randomUUID() }], "conflict");
    check.ok((await readBack(project.id, project.files[0])).equals(bytes));
    check.deepEqual(await agent.ask.wait(held.id), { state: "pending" }); check.equal((await titled(ui, "Refused")).length, 0);
    // A second answer, or one after the request ended, leaves nothing behind.
    await ui.prompts.dismiss(held.id); await refused("save", ["x"], [await upload("a", randomBytes(5))], "not_pending");
    check.deepEqual(await agent.ask.wait(held.id), { state: "cancelled" });

    const many = await asked({ kind: "env", name: "Full", fields: [], files: Array.from({ length: 32 }, (_, index) => `f${index}`) });
    const tiny = async total => { const files = []; for (let index = 0; index < total; index++) files.push(await upload(`t${index}`, Buffer.from([index]))); return files; };
    await ui.ask.answer(many.id, "save", [], await tiny(32)); const full = (await agent.ask.wait(many.id)).entry;
    const over = await asked({ kind: "env", name: "Full", fields: ["MORE"], files: Array.from({ length: 19 }, (_, index) => `g${index}`) }), kept = await chunkFiles(), version = (await ui.entries.get(full)).version;
    await rejects(async () => ui.ask.answer(over.id, "save", ["v"], await tiny(19)), "files_full");
    check.equal(await chunkFiles(), kept); check.equal((await ui.entries.get(full)).version, version); await ui.prompts.dismiss(over.id);

    stage = "locked and expired with files";
    const locked = await asked({ kind: "doc", name: "Locked", fields: [], files: ["A"] }), uploaded = await upload("a", randomBytes(5)), held2 = await chunkFiles();
    await ui.lock(); await rejects(() => ui.ask.answer(locked.id, "save", [], [uploaded]), "locked"); await ui.unlock(password);
    check.equal(await chunkFiles(), held2 - 1); await ui.prompts.dismiss(locked.id);
    const read = await asked({ kind: "env", name: "Unread env", fields: ["A"], files: ["B"] }); await ui.ask.answer(read.id, "save", ["never read"], [await upload("b", randomBytes(5))]); await ui.lock();
    check.equal(service.prompts.asked.get(read.id).ask.values, undefined); check.equal((await agent.ask.wait(read.id)).values, undefined); await ui.unlock(password);
    const late = await asked({ kind: "doc", name: "Late", fields: [], files: ["A"] }), before = await chunkFiles(), stale = await upload("a", randomBytes(5)); now += PROMPT_LIMITS.expiresMs;
    await rejects(() => ui.ask.answer(late.id, "save", [], [stale]), "not_pending"); check.equal(await chunkFiles(), before); check.deepEqual(await agent.ask.wait(late.id), { state: "expired" });

    stage = "one request saves once";
    {
      // The vault locks while the write is landing: the entry is stored, and answering again must neither add a second one nor append the files again.
      const lockDuringSave = async () => { const store = service.vault.store, save = store.save; store.save = async (...args) => { const result = await save.apply(store, args); store.save = save; await ui.lock(); return result; }; };
      for (const input of [{ kind: "doc", name: "Once doc", fields: ["A"], files: ["F"] }, { kind: "env", name: "Once new", fields: ["A"], files: ["F"] }, { kind: "env", name: "Once new", fields: ["A"], files: ["F"] }]) {
        const before = (await titled(ui, input.name))[0]?.entry.files.length ?? 0, { id } = await asked(input), file = await upload("once.bin", randomBytes(5));
        await lockDuringSave();
        const first = await ui.ask.answer(id, "save", ["1"], [file]).then(() => "ok", error => error.code); await ui.unlock(password);
        const second = await ui.ask.answer(id, "save", ["1"], [await upload("once.bin", randomBytes(5))]).then(() => "ok", error => error.code);
        const rows = await titled(ui, input.name); check.equal(rows.length, 1); check.equal(rows[0].entry.files.length, before + 1);
        check.deepEqual([first, second], ["ok", "ok"]); check.equal(service.prompts.asked.get(id).ask.values, undefined);
        const outcome = await agent.ask.wait(id); check.deepEqual(outcome, { state: "done", saved: true, entry: rows[0].entry.id, ...input.kind === "doc" ? { fields: ["A"], files: ["F"] } : { files: ["F"] } });
      }
      // A lost reply: the window answers again with a new upload and hears the first result; nothing is saved twice and the new chunks go.
      const { id } = await asked({ kind: "doc", name: "Lost reply", fields: [], files: ["F"] });
      await ui.ask.answer(id, "save", [], [await upload("first.bin", randomBytes(5))]); const kept = await chunkFiles(), version = (await titled(ui, "Lost reply"))[0].version;
      check.deepEqual(await ui.ask.answer(id, "save", [], [await upload("again.bin", randomBytes(5))]), { ok: true });
      const rows = await titled(ui, "Lost reply"); check.equal(rows.length, 1); check.equal(rows[0].version, version); check.equal(rows[0].entry.files[0].name, "first.bin"); check.equal(await chunkFiles(), kept);
      await rejects(() => ui.ask.answer(id, "once", [], []), "not_pending");
    }

    stage = "a project with a file through sync, export and restore";
    const shared2 = join(scratch, "shared"), peerHome = join(scratch, "peer"), peerService = await startService({ home: peerHome, now: () => now, idleMs: 1e12, presenceMs: 1e12 }); services.push(peerService);
    const peer = await connect({ home: peerHome, app: { id: "vault-app", name: "Synthetic peer", kind: "cosmic" }, tokens: tokens() }); clients.push(peer);
    await service.sync.setup(shared2); await peerService.sync.join(shared2, password, false); now++; await peer.sync.now();
    const same = async api => { const entry = (await api.entries.get(created.entry)).entry; check.deepEqual(entry, (await ui.entries.get(created.entry)).entry); check.ok((await readBack(entry.id, entry.files[0], api)).equals(bytes)); };
    await same(peer);
    const after = await asked(three), third = randomBytes(40000); await ui.ask.answer(after.id, "save", ["", "dos", ""], [await upload("synthetic-third.bin", third)]); await agent.ask.wait(after.id);
    now++; await ui.sync.now(); now++; await peer.sync.now(); await same(peer);
    check.ok((await readBack(created.entry, (await peer.entries.get(created.entry)).entry.files[2], peer)).equals(third));
    const backup = join(scratch, "copy.vault"), restoredHome = join(scratch, "restored"), restoredService = await startService({ home: restoredHome, now: () => now, idleMs: 1e12, presenceMs: 1e12 }); services.push(restoredService);
    const restored = await connect({ home: restoredHome, app: { id: "vault-app", name: "Synthetic restore", kind: "cosmic" }, tokens: tokens() }); clients.push(restored);
    await ui.exportToFile(password, backup, { proof: { masterPassword: password } }); await restored.create(password); await restored.restoreFromFile(backup, password);
    const back = (await restored.entries.list()).map(row => row.entry).find(entry => entry.title === "Three keys"), source = (await ui.entries.get(created.entry)).entry;
    check.deepEqual(back.fields, source.fields); check.deepEqual(back.files.map(file => [file.name, file.size]), source.files.map(file => [file.name, file.size]));
    check.ok((await readBack(back.id, back.files[0], restored)).equals(bytes)); check.ok((await readBack(back.id, back.files[2], restored)).equals(third));
  }

  stage = "command line";
  const lines = { out: [], err: [] }, previous = process.env.VAULT_HOME; process.env.VAULT_HOME = home;
  const io = { input: async () => Buffer.alloc(0), isTTY: () => false, async ask() { throw new Error("unexpected_test_input"); }, write: value => lines.out.push(`${value}\n`), error: value => lines.err.push(value), out: value => lines.out.push(value), err: value => lines.err.push(value) };
  const command = async args => { lines.out.length = 0; lines.err.length = 0; return main(args, io); };
  const answering = async (args, action, values) => { const running = command(args), prompt = await pendingId(ui, "entryask"); await ui.ask.answer(prompt.id, action, values); return { code: await running, prompt }; };
  try {
    for (const args of [["ask"], ["ask", "apikey"], ["ask", "apikey", "Name"], ["ask", "ssh", "Name", "--field", "T"], ["ask", "apikey", "--field", "T"], ["ask", "apikey", "Name", "--field"], ["ask", "apikey", "Name", "--field", "T", "--note", "a", "--note", "b"], ["ask", "apikey", "Name", "--field", "T", "--agent", "Bad Id"], ["ask", "apikey", "Name", "--field", "T", "--terminal"], ["ask", "apikey", "Name", "--field", "T", "--bogus", "x"], ["ask", "env", "Name", "--field", "1BAD", "--agent", "synthetic-agent"]]) { const code = await command(args); if (code !== 2) console.error("args", args, code, lines.err); check.equal(code, 2); check.deepEqual(lines.err, ["invalid"]); check.equal(lines.out.join(""), ""); }
    const left = await ui.prompts.list(true); if (left.length) console.error(JSON.stringify(left)); check.equal(left.length, 0);
    let result = await answering(["ask", "apikey", "CLI key", "--field", "Token", "--note", "From the test", "--agent", "synthetic-agent"], "once", ["tok_cli"]);
    check.equal(result.code, 0); check.equal(lines.out.join(""), "tok_cli\n"); check.equal(result.prompt.summary.note, "From the test");
    result = await answering(["ask", "env", "CLI env", "--field", "PLAIN", "--field", "SPACED", "--field", "QUOTED", "--field", "HASH", "--field", "LINES", "--field", "SLASH", "--field", "NONE", "--agent", "synthetic-agent"], "save", ["plain", "with space", "say \"hi\"", "a#b", "one\ntwo", "back\\slash", ""]);
    check.equal(result.code, 0); check.equal(lines.out.join(""), "PLAIN=plain\nSPACED=\"with space\"\nQUOTED=\"say \\\"hi\\\"\"\nHASH=\"a#b\"\nLINES=\"one\\ntwo\"\nSLASH=\"back\\\\slash\"\nNONE=\n");
    check.equal((await titled(ui, "CLI env")).length, 1);
    result = await answering(["ask", "apikey", "CLI two", "--field", "Token", "--field", "Secret", "--agent", "synthetic-agent"], "once", ["a", "b c"]);
    check.equal(result.code, 0); check.equal(lines.out.join(""), "Token=a\nSecret=\"b c\"\n");
    result = await answering(["ask", "apikey", "CLI json", "--field", "Token", "--json", "--agent", "synthetic-agent"], "save", ["tok_json"]);
    const printed = JSON.parse(lines.out.join("")); check.equal(printed.saved, true); check.equal((await ui.entries.get(printed.entry)).entry.title, "CLI json"); check.deepEqual(printed.values, { Token: "tok_json" });
    result = await answering(["ask", "apikey", "CLI once", "--field", "Token", "--json", "--agent", "synthetic-agent"], "once", ["tok_once"]); check.deepEqual(JSON.parse(lines.out.join("")), { saved: false, entry: null, values: { Token: "tok_once" } });
    const refusing = command(["ask", "apikey", "CLI no", "--field", "Token", "--agent", "synthetic-agent"]); await ui.prompts.dismiss((await pendingId(ui, "entryask")).id);
    check.equal(await refusing, 3); check.deepEqual(lines.err.at(-1), "denied"); check.equal(lines.out.join(""), "");
    const waiting = command(["ask", "apikey", "CLI late", "--field", "Token", "--agent", "synthetic-agent"]); await pendingId(ui, "entryask"); now += PROMPT_LIMITS.expiresMs;
    check.equal(await waiting, 4); check.equal(lines.err.at(-1), "expired");
    const unknown = command(["ask", "apikey", "CLI unknown", "--field", "Token", "--agent", "not-allowed-yet"]); await ui.prompts.dismiss((await pendingId(ui, "app")).id);
    check.equal(await unknown, 3); check.equal(lines.err.length, 2); check.equal(lines.err.at(-1), "denied");
    process.env.VAULT_HOME = join(scratch, "no-vault"); check.equal(await command(["ask", "apikey", "CLI none", "--field", "Token", "--agent", "synthetic-agent"]), 5); check.deepEqual(lines.err, ["unavailable"]); process.env.VAULT_HOME = home;

    stage = "command line, any entry";
    check.equal(askCommand(["run"], /^[a-z]+$/), undefined);
    check.deepEqual(askCommand(["ask", "doc", "N", "--file", "A", "--field", "B", "--file", "C", "--json"], /^[a-z]+$/), { kind: "doc", name: "N", fields: ["B"], files: ["A", "C"], json: true });
    check.deepEqual(askCommand(["ask", "apikey", "N", "--field", "B"], /^[a-z]+$/), { kind: "apikey", name: "N", fields: ["B"] });
    for (const args of [["ask", "signing", "N", "--field", "T"], ["ask", "doc", "N"], ["ask", "doc", "N", "--file"]]) { check.equal(await command([...args]), 2); check.deepEqual(lines.err, ["invalid"]); }
    // Off Windows this home has no app, so no window can show the request and the command says so.
    const typedLine = process.platform === "win32" ? ["Type the value in Vault's window.\n", "Escribir el valor en la ventana de Vault.\n"] : ["No window here can show this request: it is answered in the Vault app, which has no Linux version yet. Ctrl+C stops waiting; the person can add the value with vault add.\n", "Aquí no hay una ventana que muestre este pedido: se responde en la app de Vault, que todavía no tiene versión para Linux. Ctrl+C deja de esperar; la persona puede agregar el valor con vault add.\n"];
    result = await answering(["ask", "apikey", "Bytes", "--field", "Token", "--json", "--agent", "synthetic-agent"], "save", ["t"]);
    check.equal(lines.out.join(""), `{"saved":true,"entry":"${JSON.parse(lines.out.join("")).entry}","values":{"Token":"t"}}\n`); check.equal(lines.err.length, 1); check.ok(typedLine.includes(lines.err[0]));
    const withFile = async (args, values, names) => {
      const running = command(args), prompt = await pendingId(ui, "entryask"), files = [];
      for (const name of names) files.push({ id: randomUUID(), name, type: "application/pdf", size: 6, chunks: (await ui.chunks.put([Buffer.from("secret").toString("base64")])).ids });
      await ui.ask.answer(prompt.id, "save", values, files); return running;
    };
    check.equal(await withFile(["ask", "env", "CLI files", "--field", "A", "--file", "Cert", "--agent", "synthetic-agent"], ["v a"], ["hidden-name.pdf"]), 0);
    check.equal(lines.out.join(""), "A=\"v a\"\n"); check.ok(["The file was saved.\n", "Se guardó el archivo.\n"].includes(lines.err.at(-1)));
    check.equal(await withFile(["ask", "env", "CLI files", "--field", "A", "--file", "Cert", "--file", "Key", "--json", "--agent", "synthetic-agent"], ["w"], ["hidden-name.pdf", "other-name.pdf"]), 0);
    const json = JSON.parse(lines.out.join("")); check.deepEqual(json, { saved: true, entry: json.entry, values: { A: "w" }, files: ["Cert", "Key"] });
    check.equal(await withFile(["ask", "doc", "CLI doc", "--field", "Number", "--file", "Scan", "--agent", "synthetic-agent"], ["private-9"], ["hidden-name.pdf"]), 0);
    check.equal(lines.out.join(""), "saved\n");
    check.equal(await withFile(["ask", "login", "CLI login", "--field", "password", "--file", "Scan", "--json", "--agent", "synthetic-agent"], ["private-9"], ["hidden-name.pdf"]), 0);
    const only = JSON.parse(lines.out.join("")); check.deepEqual(only, { saved: true, entry: only.entry, fields: ["password"], files: ["Scan"] });
    check.equal([...lines.out, ...lines.err].some(line => line.includes("private-9") || line.includes("hidden-name")), false);

    stage = "command line, locked";
    await ui.lock();
    const unlocking = command(["ask", "apikey", "CLI locked", "--field", "Token", "--agent", "synthetic-agent"]);
    const unlock = await pendingId(ui, "unlock"); check.ok(["Enter a key", "Ingresar una clave"].includes(unlock.summary.reason)); check.equal(unlock.app.id, "vault-cli");
    await ui.unlock(password); const typed = await pendingId(ui, "entryask"); await ui.ask.answer(typed.id, "once", ["after unlock"]);
    check.equal(await unlocking, 0); check.equal(lines.out.join(""), "after unlock\n");
    await ui.lock(); const unanswered = command(["ask", "apikey", "CLI locked", "--field", "Token", "--agent", "synthetic-agent"]);
    await ui.prompts.dismiss((await pendingId(ui, "unlock")).id); check.equal(await unanswered, 3); check.equal(lines.err.at(-1), "denied");
    await ui.unlock(password);
  } finally { if (previous === undefined) delete process.env.VAULT_HOME; else process.env.VAULT_HOME = previous; }
  console.log(`Vault typed secrets: ${checks} checks passed.`);
} catch (error) {
  console.error(`Vault typed secrets failed at ${stage}: ${error instanceof ServiceError || error instanceof VaultClientError ? error.code : "assertion"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /entry-ask\.test\.mjs:\d+:\d+/.test(line) || /AssertionError/.test(line)).join("\n"));
  throw new Error("typed secrets check failed");
} finally {
  for (const api of clients) await api.close().catch(() => undefined); for (const service of services) await service.shutdown();
  assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true });
}
