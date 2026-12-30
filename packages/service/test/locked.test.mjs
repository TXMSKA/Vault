import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { WANTED_MS } from "../src/prompts.ts";
import { main } from "../../cli/src/main.ts";

// One confirmation when Vault is locked: each approval route takes the person's proof over the request and opens Vault with it, and the key named on an unlock
// card is approved once by that unlock. Every value is synthetic; every home is a temporary folder.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-locked-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64"), wrongPassword = randomBytes(30).toString("base64"), keyValue = randomBytes(30).toString("base64");
let now = 1000000, checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = (operation, code) => check.rejects(operation, error => error instanceof VaultClientError && error.code === code);
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };

try {
  const service = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 } }); services.push(service);
  const ui = await as("vault-app"), lyra = await as("lyra"), hive = await as("hivem1nd"), agent = await as("synthetic-agent", "agent"), asker = await as("synthetic-asker", "app");
  for (const id of ["synthetic-agent", "synthetic-asker", "lyra", "hivem1nd"]) await ui.apps.allow(id);
  await ui.create(password); await asker.present();
  const open = () => { try { service.vault.memory.get(service.vault.memory.ticket()); return true; } catch { return false; } };
  const entry = (title, apps) => { const value = newEntry("apikey"); value.title = title; value.updatedAt = new Date(now).toISOString(); for (const field of value.fields) field.value = ({ key: keyValue, apps })[field.id]; return value; };
  const lock = async () => { await ui.lock(); now += 31000; };
  const pending = async id => (await ui.prompts.list(true)).some(prompt => prompt.id === id);
  const environment = newEntry("env"); environment.title = "synthetic-project"; environment.fields = [{ id: "SYNTHETIC_API_VALUE", name: "Synthetic", value: keyValue, secret: true }]; await ui.entries.save(environment, 0);
  const first = entry("Synthetic payments", "lyra"); await ui.entries.save(first, 0);
  const submit = () => agent.runs.submit({ project: "synthetic-project", commands: [[process.execPath, "-e", ""]], cwd: scratch, env: {} });
  // The same route, asked wrong and then right: the wrong proof opens nothing and the request keeps waiting; the right one approves and opens.
  async function both(id, approve) {
    await lock(); check.equal(open(), false);
    await rejects(() => approve(wrongPassword), "locked"); check.equal(open(), false); check.equal(await pending(id), true);
    now += 31000;
    await approve(password); check.equal(open(), true); check.equal(await pending(id), false);
  }

  stage = "a run";
  { await lock(); const run = await submit(); await both(run.id, secret => ui.runs.approve(run.id, secret)); }

  stage = "an ssh signature, with a key named or none";
  for (const key of [{ entry: "", label: "" }, { entry: first.id, label: "Synthetic host" }]) {
    await lock(); const id = service.prompts.ssh({ id: "synthetic-ssh", name: "Synthetic ssh" }, key).id;
    await rejects(() => ui.sshApprove(id, { password: wrongPassword }), "locked"); check.equal(open(), false); check.equal(await pending(id), true);
    now += 31000; await ui.sshApprove(id, { password }); check.equal(open(), true); check.equal(await pending(id), false);
  }

  stage = "signing";
  {
    await lock(); const create = await agent.signing.create("Widgets");
    await both(create.id, secret => ui.signing.approve(create.id, { password: secret })); check.equal((await agent.signing.wait(create.id)).state, "done");
  }

  stage = "a passkey";
  {
    await lock();
    const card = service.prompts.passkey({ id: "synthetic-bridge", name: "Synthetic bridge" }, "passkeycreate", { rpId: "site.example", rpName: "Site", userName: "alex", create: { userId: randomBytes(16).toString("base64url"), displayName: "Alex", targets: [] } });
    await both(card.id, secret => ui.passkeys.approve(card.id, "new", { password: secret }));
  }

  stage = "a key read";
  {
    let id; await check.rejects(() => lyra.keys.read(first.id), error => { id = error.prompt; return error.code === "key_approval_required"; });
    await both(id, secret => ui.keys.approve(id, secret)); check.equal((await lyra.keys.read(first.id)).key, keyValue);
  }

  stage = "the import permission";
  { await lock(); const request = await asker.permissions.request(); await both(request.id, secret => ui.permissions.importWithPassword(secret, "synthetic-asker", request.id)); }

  stage = "all together";
  {
    await lock(); const a = await submit(), b = await submit();
    await rejects(() => ui.prompts.approveAll([a.id, b.id]), "proof_required"); check.equal(open(), false);
    now += 31000; await rejects(() => ui.prompts.approveAll([a.id, b.id], { password: wrongPassword }), "locked"); check.equal(open(), false); check.equal(await pending(a.id), true);
    now += 31000;
    check.deepEqual(await ui.prompts.approveAll([a.id, b.id], { password }), { results: [{ id: a.id, ok: true }, { id: b.id, ok: true }] }); check.equal(open(), true);
  }

  // ---- the key named on an unlock card ----
  const names = ["Synthetic one", "Synthetic two", "Synthetic three", "Synthetic four", "Synthetic five", "Synthetic six", "Synthetic seven"];
  const keys = [];
  await ui.unlock(password);
  for (const name of names) { const value = entry(name, "lyra, hivem1nd"); await ui.entries.save(value, 0); keys.push(value); }
  const card = async id => (await ui.prompts.list(true)).find(prompt => prompt.id === id);
  /** Locks, asks for the unlock naming a key and unlocks from the card as the desktop app does. */
  async function allow(app, name, { shown = true } = {}) {
    await lock(); const ticket = await app.prompts.unlock("synthetic reason", { kind: "key", name });
    check.deepEqual((await card(ticket.id)).summary, { reason: "synthetic reason", wants: { kind: "key", name } });
    await ui.unlock(password, shown ? ticket.id : undefined);
  }
  const needs = async (app, value) => check.rejects(() => app.keys.read(value.id), error => error.code === "key_approval_required");
  const reads = async (app, value) => check.equal((await app.keys.read(value.id)).key, keyValue);
  const granted = async (id, value) => (await ui.apps.list()).find(row => row.id === id).permissions.includes(`key:${value.id.toLowerCase()}`);

  stage = "allowed once, with its audit line";
  {
    const lines = async () => (await readFile(join(home, "logs", "events.jsonl"), "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(line => line.event === "request" && line.fields.actor === "lyra" && line.fields.outcome === "allowed").length;
    await allow(lyra, names[0]); const before = await lines(); await reads(lyra, keys[0]); check.equal(await lines() > before, true); check.equal(await granted("lyra", keys[0]), true);
  }
  stage = "another app gets its own card, and the grant still waits for its owner";
  { await allow(lyra, names[1]); await needs(hive, keys[1]); await reads(lyra, keys[1]); }
  stage = "another name is not it";
  { await allow(lyra, names[2]); await needs(lyra, keys[3]); check.equal(await granted("lyra", keys[3]), false); await reads(lyra, keys[2]); }
  stage = "used once";
  {
    await allow(hive, names[4]); await reads(hive, keys[4]);
    // The read spent the grant: with the permission taken away, the next one asks on its own card.
    check.equal(service.prompts.takeWanted("hivem1nd", names[4]), false);
  }
  stage = "after its minute";
  { await allow(lyra, names[3]); now += WANTED_MS; await needs(lyra, keys[3]); check.equal(await granted("lyra", keys[3]), false); }
  stage = "after a lock";
  { await allow(lyra, names[5]); await ui.lock(); await ui.unlock(password); await needs(lyra, keys[5]); }
  stage = "an unlock that did not show it grants nothing";
  { await allow(lyra, names[6], { shown: false }); await needs(lyra, keys[6]); }
  stage = "two entries with that name";
  {
    await ui.unlock(password); const twin = entry(names[6], "lyra"); await ui.entries.save(twin, 0);
    await allow(lyra, names[6]); await needs(lyra, twin); await needs(lyra, keys[6]); check.equal(await granted("lyra", twin), false);
  }
  stage = "an entry the app is not listed in";
  {
    await ui.unlock(password); const other = entry("Synthetic elsewhere", "hivem1nd"); await ui.entries.save(other, 0);
    await allow(lyra, other.title); await rejects(() => lyra.keys.read(other.id), "not_found");
  }
  stage = "who may say it was shown, and what may be named";
  {
    await lock(); const ticket = await lyra.prompts.unlock(undefined, { kind: "key", name: names[0] });
    await rejects(() => agent.unlock(password, ticket.id), "forbidden"); check.equal(open(), false);
    await rejects(() => lyra.prompts.unlock("synthetic", { kind: "key", name: "x".repeat(121) }), "invalid");
    await rejects(() => lyra.prompts.unlock("synthetic", { kind: "file", name: "x" }), "invalid");
  }
  stage = "the console asks once, over the request";
  {
    const previous = process.env.VAULT_HOME, locale = process.env.LC_ALL; process.env.VAULT_HOME = home; process.env.LC_ALL = "en";
    const lines = [], asked = [], answers = [], tty = { isTTY: () => true, async ask(question) { asked.push({ question, after: lines.length }); return answers.shift(); }, write(value) { lines.push(value); }, error(value) { lines.push(value); }, out(value) { lines.push(value); }, err(value) { lines.push(value); } };
    // One question per command, put after the request was printed.
    const once = () => { check.equal(asked.length, 1); check.ok(asked[0].after >= 4); check.equal(open(), true); asked.length = 0; lines.length = 0; };
    try {
      await lock(); answers.push(password);
      check.equal(await main(["run", "--project", "synthetic-project", "--", process.execPath, "-e", ""], tty), 0); once();
      await lock(); answers.push(wrongPassword);
      check.equal(await main(["run", "--project", "synthetic-project", "--", process.execPath, "-e", ""], tty), 1); check.equal(open(), false); asked.length = 0; lines.length = 0;
      for (const prompt of await ui.prompts.list(true)) await ui.prompts.dismiss(prompt.id);
      await lock(); const one = await submit(), two = await submit(); answers.push(password);
      check.equal(await main(["approve", "--all"], tty), 0); once(); check.equal(await pending(one.id) || await pending(two.id), false);
      await lock(); const three = await submit(); answers.push("y", password);
      check.equal(await main(["approve"], tty), 0); check.equal(asked.length, 2); check.equal(asked[0].after >= 4, true); check.equal(open(), true); check.equal(await pending(three.id), false); asked.length = 0;
      await lock(); const four = await submit(); answers.push("");
      check.equal(await main(["approve"], tty), 0); check.equal(open(), false); check.equal(await pending(four.id), true);
    } finally { if (previous === undefined) delete process.env.VAULT_HOME; else process.env.VAULT_HOME = previous; if (locale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = locale; }
  }
  const log = await readFile(join(home, "logs", "events.jsonl"), "utf8");
  check.equal([password, wrongPassword, keyValue].some(secret => log.includes(secret)), false);
  console.log(`Vault locked approval tests passed: ${checks} checks.`);
} catch (error) {
  console.error(`Vault locked approval tests failed at: ${stage}.`); throw error;
} finally {
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown();
  await rm(scratch, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
}
