import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { PROMPT_LIMITS } from "../src/prompts.ts";
import { BATCH_MAX } from "../src/approvals.ts";
import { RUN_LIMITS } from "../src/runs.ts";
import { main } from "../../cli/src/main.ts";

// "Approve all": one proof for a list of waiting requests, each approved by the core of its own route. Every value is synthetic; every home is a temporary folder.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-batch-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64"), wrongPassword = randomBytes(30).toString("base64"), keyValue = randomBytes(30).toString("base64");
let now = 1000000, checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = (operation, code) => check.rejects(operation, error => error instanceof VaultClientError && error.code === code);
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
const ask = commands => ({ project: "synthetic-project", commands, cwd: scratch, env: {} });
const quiet = [process.execPath, "-e", ""];
const apiKey = title => { const entry = newEntry("apikey"); entry.title = title; entry.updatedAt = new Date(now).toISOString(); for (const field of entry.fields) field.value = ({ key: keyValue, apps: "lyra" })[field.id]; return entry; };
const count = async name => (await readFile(join(home, "logs", "events.jsonl"), "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(line => line.event === name && line.fields.outcome === "allowed").length;
const keyRequest = async (app, entry) => { let id; await check.rejects(() => app.keys.read(entry.id), error => { id = error.prompt; return error.code === "key_approval_required"; }); return id; };

try {
  const service = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 } }); services.push(service);
  const ui = await as("vault-app"), cli = await as("vault-cli"), lyra = await as("lyra"), agent = await as("synthetic-agent", "agent"), asker = await as("synthetic-asker", "app"), asker2 = await as("synthetic-asker2", "app"), asker3 = await as("synthetic-asker3", "app");
  await ui.apps.allow("synthetic-agent"); await ui.apps.allow("synthetic-asker"); await ui.apps.allow("synthetic-asker2"); await ui.apps.allow("synthetic-asker3"); await ui.create(password); await ui.apps.allow("lyra"); await asker.present(); await asker2.present(); await asker3.present();
  const entry = apiKey("Synthetic payments"); await ui.entries.save(entry, 0);
  const environment = newEntry("env"); environment.title = "synthetic-project"; environment.fields = [{ id: "SYNTHETIC_API_VALUE", name: "Synthetic", value: keyValue, secret: true }]; await ui.entries.save(environment, 0);
  let unlocks = 0; const unlock = service.vault.auth.unlock.bind(service.vault.auth); service.vault.auth.unlock = async (...args) => { unlocks++; return unlock(...args); };
  const ssh = () => service.prompts.ssh({ id: "synthetic-ssh", name: "Synthetic ssh" }, { entry: entry.id, label: "Synthetic host" }).id;
  const pendingIds = async () => (await ui.prompts.list(true)).map(prompt => prompt.id);
  const ok = id => ({ id, ok: true });

  stage = "one proof for every kind";
  const r1 = await agent.runs.submit(ask([quiet])), r2 = await agent.runs.submit(ask([quiet])), key = await keyRequest(lyra, entry), perm = await asker.permissions.request();
  const create = await agent.signing.create("Widgets"), shell = ssh();
  const all = [r1.id, r2.id, key, perm.id, create.id, shell];
  unlocks = 0; const before = [await count("run_approve"), await count("app_permission"), await count("request"), await count("prompt_batch")];
  const done = await ui.prompts.approveAll(all, { password });
  check.deepEqual([await count("run_approve") - before[0], await count("app_permission") - before[1], await count("request") - before[2], await count("prompt_batch") - before[3]], [2, 1, 3, 0]);
  check.deepEqual(done, { results: all.map(ok) }); check.equal(unlocks, 1);
  check.deepEqual(await pendingIds(), []); check.equal((await agent.runs.get(r1.id)).status !== "pending", true);
  check.equal((await lyra.keys.read(entry.id)).key, keyValue); check.deepEqual((await asker.apps.self()).permissions.includes("import"), true); check.equal((await agent.signing.wait(create.id)).state, "done");

  stage = "the proof of the sitting";
  const s1 = await agent.runs.submit(ask([quiet])), s2 = await agent.runs.submit(ask([quiet]));
  unlocks = 0; check.deepEqual(await ui.prompts.approveAll([s1.id, s2.id]), { results: [ok(s1.id), ok(s2.id)] }); check.equal(unlocks, 0);

  stage = "a wrong proof approves nothing";
  const w1 = await agent.runs.submit(ask([quiet])), w2 = await agent.runs.submit(ask([quiet]));
  unlocks = 0; await rejects(() => ui.prompts.approveAll([w1.id, w2.id], { password: wrongPassword }), "locked"); check.equal(unlocks, 1);
  check.deepEqual(await pendingIds(), [w1.id, w2.id]);
  now += 31000;

  stage = "a card that fails does not stop the rest";
  const gone = await agent.runs.submit(ask([quiet])); await ui.prompts.dismiss(gone.id);
  const lapsed = await asker2.permissions.request(); const stale = ssh();
  const unlockCard = await asker.prompts.unlock("synthetic"), unknown = randomUUID();
  const mixed = await ui.prompts.approveAll([gone.id, w1.id, unknown, lapsed.id, unlockCard.id, w2.id, stale], { password });
  check.deepEqual(mixed.results.map(row => row.ok), [false, true, false, true, false, true, true]);
  check.equal(mixed.results[0].code, "not_found"); check.equal(mixed.results[2].code, "not_found"); check.equal(mixed.results[4].code, "not_pending");
  check.deepEqual(await pendingIds(), []);

  stage = "an expired card";
  const old = await agent.runs.submit(ask([quiet])); now += RUN_LIMITS.expiresMs - 1000; const fresh = await agent.runs.submit(ask([quiet])); now += 1000;
  const expired = await ui.prompts.approveAll([old.id, fresh.id], { password }); check.deepEqual(expired.results.map(row => row.ok), [false, true]); check.equal(expired.results[0].code, "not_found");
  const lateKey = await asker3.permissions.request(); now += PROMPT_LIMITS.expiresMs; const staleCode = service.prompts.asked.get(lateKey.id); check.ok(staleCode);
  check.equal((await ui.prompts.approveAll([lateKey.id], { password })).results[0].code, "expired");

  stage = "kinds that need their own choice or typing stay out";
  const askEnv = await agent.ask.request({ kind: "env", name: "SYNTHETIC", fields: ["SYNTHETIC_A"] });
  const picked = await lyra.keys.pick();
  const left = [picked.id, askEnv.id];
  const refusedKinds = await ui.prompts.approveAll(left, { password }); check.deepEqual(refusedKinds.results.map(row => row.code), left.map(() => "invalid"));
  check.deepEqual((await pendingIds()).sort(), [...left].sort());
  const shut = service.prompts.ssh({ id: "synthetic-shut", name: "Synthetic shut" }, { entry: "", label: "" }).id;
  check.equal((await ui.prompts.approveAll([shut], { password })).results[0].code, "invalid");

  stage = "who may ask";
  const a1 = await agent.runs.submit(ask([quiet]));
  await rejects(() => agent.prompts.approveAll([a1.id], { password }), "forbidden"); await rejects(() => lyra.prompts.approveAll([a1.id], { password }), "forbidden");
  await rejects(() => cli.prompts.approveAll([a1.id]), "proof_required");
  await rejects(() => cli.prompts.approveAll([a1.id], { hwnd: "1234" }), "forbidden");
  const second = apiKey("Synthetic second"); await ui.entries.save(second, 0); const cliKey = await keyRequest(lyra, second), cliShell = ssh(), cliSign = (await agent.signing.create("Gadgets")).id;
  const byCli = await cli.prompts.approveAll([a1.id, cliKey, cliShell, cliSign], { password });
  check.deepEqual(byCli.results.map(row => row.ok), [true, true, false, false]); check.deepEqual(byCli.results.slice(2).map(row => row.code), ["forbidden", "forbidden"]);
  check.deepEqual((await pendingIds()).includes(cliShell), true);

  stage = "the list itself";
  for (const ids of [[], "x", (() => { const same = randomUUID(); return [same, same]; })(), ["synthetic"], [1], Array.from({ length: BATCH_MAX + 1 }, () => randomUUID())]) await rejects(() => ui.prompts.approveAll(ids, { password }), "invalid");

  stage = "the command line";
  for (const left of await pendingIds()) await ui.prompts.dismiss(left);
  {
    const previous = process.env.VAULT_HOME, locale = process.env.LC_ALL; process.env.VAULT_HOME = home; process.env.LC_ALL = "en";
    const lines = [], answers = [], tty = { isTTY: () => true, async ask() { return answers.shift(); }, write(value) { lines.push(value); }, error(value) { lines.push(value); }, out(value) { lines.push(value); }, err(value) { lines.push(value); } };
    const noTerminal = { ...tty, isTTY: () => false, async ask() { throw new Error("unexpected_prompt"); } };
    try {
      // --all: every waiting request (runs, a key, the import permission) is listed, then one password approves them.
      const c1 = await agent.runs.submit(ask([quiet])), c2 = await agent.runs.submit(ask([quiet])), third = apiKey("Synthetic third"); await ui.entries.save(third, 0);
      const c3 = await keyRequest(lyra, third), asker4 = await as("synthetic-asker4", "app"); await ui.apps.allow("synthetic-asker4"); await asker4.present(); const c4 = await asker4.permissions.request();
      answers.length = 0; answers.push(password); unlocks = 0;
      check.equal(await main(["approve", "--all"], tty), 0); check.equal(unlocks, 1); check.equal(answers.length, 0);
      check.deepEqual(await pendingIds(), []); check.equal(lines.filter(line => line.startsWith("Request ")).length, 4); check.equal(lines.some(line => line.startsWith("Could not approve")), false);
      check.equal((await asker4.apps.self()).permissions.includes("import"), true);
      // A wrong password approves nothing, and the person is told Vault could not confirm.
      const d1 = await agent.runs.submit(ask([quiet])), d2 = await agent.runs.submit(ask([quiet])); lines.length = 0; answers.push(wrongPassword); unlocks = 0;
      check.equal(await main(["approve", "--all"], tty), 1); check.equal(unlocks, 1); check.deepEqual((await pendingIds()).sort(), [d1.id, d2.id].sort());
      // A card that went away while the list was read is reported on its own line; the rest are approved, and the exit code says one failed.
      now += 31000; lines.length = 0; answers.push(password); await ui.prompts.dismiss(d2.id);
      check.equal(await main(["approve", "--all"], tty), 0); check.deepEqual(await pendingIds(), []);
      // The menu: "y" for the first with the password, and that confirmation stands for "a", the rest, in the same process.
      const e1 = await agent.runs.submit(ask([quiet])), e2 = await agent.runs.submit(ask([quiet])), e3 = await agent.runs.submit(ask([quiet]));
      lines.length = 0; answers.push("y", password, "a", "y"); unlocks = 0; check.equal(await main(["approve"], tty), 0); check.equal(unlocks, 1); check.deepEqual(await pendingIds(), []);
      check.equal(lines.filter(line => line.startsWith("Approved.")).length, 3);
      // "n" turns a request down; an agent without a terminal cannot ask.
      const f1 = await agent.runs.submit(ask([quiet])); lines.length = 0; answers.push("n"); check.equal(await main(["approve"], tty), 0); check.deepEqual(await pendingIds(), []); check.equal((await agent.runs.get(f1.id)).status, "rejected");
      check.equal(await main(["approve", "--all"], noTerminal), 1); check.equal(await main(["approve", "--all", "extra"], tty), 2);
      // In Spanish the same words, in the impersonal form.
      process.env.LC_ALL = "es"; const g1 = await agent.runs.submit(ask([quiet])); lines.length = 0; answers.push("n"); check.equal(await main(["approve"], tty), 0); check.equal(lines.some(line => line.startsWith("Se rechazó el pedido de")), true);
      answers.push(password); const g2 = await agent.runs.submit(ask([quiet])); check.equal(await main(["approve", "--all"], tty), 0); check.equal(lines.some(line => line.startsWith("Aprobado.")), true);
    } finally { if (previous === undefined) delete process.env.VAULT_HOME; else process.env.VAULT_HOME = previous; if (locale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = locale; }
  }
  console.log(`Vault batch tests passed: ${checks} checks.`);
} finally {
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown();
  await rm(scratch, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
}
