import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { ServiceError } from "../src/errors.ts";
import { PROMPT_LIMITS, Prompts } from "../src/prompts.ts";
import { main } from "../../cli/src/main.ts";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-signing-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64");
let now = 1000000, checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "match", "rejects", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = (operation, code) => check.rejects(operation, error => error instanceof VaultClientError && error.code === code);
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
const fingerprint = pem => "SHA256:" + createHash("sha256").update(createPublicKey(pem).export({ type: "spki", format: "der" })).digest("base64").replace(/=+$/, "");
async function tree(folder) { let contents = ""; for (const item of await readdir(folder, { withFileTypes: true })) { const path = join(folder, item.name); contents += item.isDirectory() ? await tree(path) : await readFile(path, "latin1"); } return contents; }
// Waits until the asking caller's prompt shows in the window's list, then answers it there.
async function pendingId(ui, kind) { for (let tries = 0; tries < 50; tries++) { const row = (await ui.prompts.list(true)).find(prompt => prompt.kind === kind); if (row) return row; } throw new Error("no_prompt"); }

try {
  const service = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 } }); services.push(service);
  const ui = await as("vault-app"), cli = await as("vault-cli"), lyra = await as("lyra"), agent = await as("synthetic-agent", "agent");
  await ui.apps.allow("synthetic-agent"); await ui.create(password);

  stage = "who may ask";
  await rejects(() => lyra.signing.create("Widgets"), "not_found"); await rejects(() => lyra.signing.public("Widgets"), "not_found");
  for (const name of ["", " ", "x".repeat(81), "line\nbreak"]) await rejects(() => agent.signing.create(name), "invalid");
  await rejects(() => agent.signing.public("Widgets"), "not_found");

  stage = "create";
  const created = await agent.signing.create("Widgets");
  const prompt = await pendingId(ui, "signcreate"); check.equal(prompt.id, created.id); check.deepEqual(prompt.summary, { name: "Widgets" }); check.equal(prompt.app.id, "synthetic-agent");
  check.deepEqual(await agent.signing.wait(created.id), { state: "pending" });
  await rejects(() => agent.signing.approve(created.id, { password }), "forbidden"); await rejects(() => lyra.signing.approve(created.id, { password }), "forbidden");
  await rejects(() => ui.signing.approve(created.id, { password: "wrong-password-of-enough-length" }), "locked"); now += 31000;
  check.deepEqual(await ui.signing.approve(created.id, { password }), { ok: true });
  const done = await agent.signing.wait(created.id); check.equal(done.state, "done");
  const key = done.result; check.equal(key.name, "Widgets"); check.match(key.publicKey, /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/); check.equal(key.fingerprint, fingerprint(key.publicKey));
  check.equal(createPublicKey(key.publicKey).asymmetricKeyType, "ed25519");
  check.deepEqual(await agent.signing.wait(created.id), { state: "done" });
  await rejects(() => ui.signing.approve(created.id, { password }), "not_pending");
  check.deepEqual(await agent.signing.public("Widgets"), key); check.deepEqual(await cli.signing.public("Widgets"), key);

  stage = "the private key never leaves";
  const rows = await ui.entries.list(), row = rows.find(entry => entry.entry.kind === "signing");
  check.equal(row.entry.title, "Widgets"); check.equal(row.entry.fields.find(field => field.id === "privateKey").value, "");
  check.equal((await ui.entries.get(row.entry.id)).entry.fields.find(field => field.id === "privateKey").value, "");
  check.equal(row.entry.fields.find(field => field.id === "publicKey").value, key.publicKey);
  check.equal(rows.some(entry => JSON.stringify(entry).includes("PRIVATE KEY")), false);
  check.equal((await (await as("nova")).entries.list()).some(entry => entry.entry.kind === "signing"), false);

  stage = "rename keeps the key";
  const renamed = { ...row.entry, title: "Widget packages", note: "Synthetic note", fields: row.entry.fields.map(field => field.id === "privateKey" ? { ...field, value: "" } : field) };
  await ui.entries.save(renamed, row.version);
  const after = await ui.entries.get(row.entry.id); check.equal(after.entry.title, "Widget packages"); check.equal(after.entry.fields.find(field => field.id === "publicKey").value, key.publicKey);
  await rejects(() => ui.entries.save({ ...after.entry, kind: "note" }, after.version), "invalid");
  const fresh = newEntry("signing"); fresh.title = "Imported"; fresh.fields.find(field => field.id === "privateKey").value = `-----BEGIN ${"PRIVATE KEY"}-----\nAAAA\n-----END PRIVATE KEY-----`;
  await rejects(() => ui.entries.save(fresh, 0), "invalid");
  await rejects(() => agent.signing.public("Widgets"), "not_found");
  check.deepEqual(await agent.signing.public("Widget packages"), { ...key, name: "Widget packages" });
  check.equal((await tree(home)).includes(key.publicKey.split("\n")[1]), false);

  stage = "duplicate name";
  const again = await agent.signing.create("Widget packages"); await pendingId(ui, "signcreate");
  await rejects(() => ui.signing.approve(again.id, { password }), "exists");
  check.deepEqual(await agent.signing.wait(again.id), { state: "cancelled", error: "exists" });

  stage = "sign";
  const payload = Buffer.from(JSON.stringify({ widget: "clock", version: "1.0.0" }));
  await rejects(() => agent.signing.sign("Widget packages", "clock.m1w", ""), "invalid");
  await rejects(() => agent.signing.sign("Widget packages", "clock.m1w", "not base64!"), "invalid");
  await rejects(() => agent.signing.sign("Widget packages", "clock.m1w", randomBytes(64 * 1024 + 1).toString("base64")), "too_large");
  await rejects(() => agent.signing.sign("Widget packages", "bad\nlabel", payload.toString("base64")), "invalid");
  const asked = await agent.signing.sign("Widget packages", "clock.m1w", payload.toString("base64"));
  const signPrompt = await pendingId(ui, "sign"); check.deepEqual(signPrompt.summary, { name: "Widget packages", label: "clock.m1w", digest: createHash("sha256").update(payload).digest("hex") });
  check.deepEqual(await ui.signing.approve(asked.id, { password }), { ok: true });
  const signed = await agent.signing.wait(asked.id); check.equal(signed.state, "done");
  check.ok(verify(null, payload, createPublicKey(key.publicKey), Buffer.from(signed.result, "base64")));
  check.deepEqual(await agent.signing.wait(asked.id), { state: "done" });
  const history = JSON.parse((await ui.entries.get(row.entry.id)).entry.fields.find(field => field.id === "history").value);
  check.deepEqual(history, [["clock.m1w", "synthetic-agent", new Date(now).toISOString()]]);
  const largest = randomBytes(64 * 1024), big = await agent.signing.sign("Widget packages", "largest", largest.toString("base64")); await pendingId(ui, "sign");
  await ui.signing.approve(big.id, { password }); check.ok(verify(null, largest, createPublicKey(key.publicKey), Buffer.from((await agent.signing.wait(big.id)).result, "base64")));

  stage = "deny, expire, missing key";
  const denied = await agent.signing.sign("Widget packages", "denied", payload.toString("base64")); await pendingId(ui, "sign");
  await ui.prompts.dismiss(denied.id); check.deepEqual(await agent.signing.wait(denied.id), { state: "cancelled" });
  const late = await agent.signing.sign("Widget packages", "late", payload.toString("base64")); now += PROMPT_LIMITS.expiresMs; check.deepEqual(await agent.signing.wait(late.id), { state: "expired" });
  await rejects(() => ui.signing.approve(late.id, { password }), "not_pending");
  const missing = await agent.signing.sign("Nothing", "x", payload.toString("base64")); await pendingId(ui, "sign");
  await rejects(() => ui.signing.approve(missing.id, { password }), "not_found"); check.deepEqual(await agent.signing.wait(missing.id), { state: "cancelled", error: "not_found" });
  await rejects(() => lyra.signing.wait(asked.id), "not_found");

  stage = "locked";
  await ui.lock(); await rejects(() => agent.signing.public("Widget packages"), "locked");
  const whileLocked = await agent.signing.sign("Widget packages", "locked", payload.toString("base64")); await pendingId(ui, "sign");
  check.deepEqual(await ui.signing.approve(whileLocked.id, { password }), { ok: true }); check.equal((await agent.signing.wait(whileLocked.id)).state, "done");

  stage = "command line";
  const lines = { out: [], err: [] }, previous = process.env.VAULT_HOME; process.env.VAULT_HOME = home;
  const io = input => ({ input: async () => input, isTTY: () => false, async ask() { throw new Error("unexpected_test_input"); }, write: value => lines.out.push(`${value}\n`), error: value => lines.err.push(value), out: value => lines.out.push(value), err: value => lines.err.push(value) });
  const command = async (args, input = Buffer.alloc(0)) => { lines.out.length = 0; lines.err.length = 0; return main(args, io(input)); };
  try {
    const unknown = command(["signing", "public", "Widget packages", "--agent", "cli-agent"]);
    // A new agent waits for its card; turned down, the command ends.
    let card; for (let tries = 0; tries < 100 && !card; tries++) { card = (await ui.prompts.list(true)).find(prompt => prompt.kind === "app"); if (!card) await new Promise(done => setTimeout(done, 100)); }
    await ui.prompts.dismiss(card.id); check.equal(await unknown, 3); check.equal(lines.err.at(-1), "denied");
    await ui.apps.allow("cli-agent");
    check.equal(await command(["signing", "public", "Widget packages", "--agent", "cli-agent"]), 0); check.equal(lines.out.join(""), `${key.publicKey}\n`);
    check.equal(await command(["signing", "public", "Nothing", "--agent", "cli-agent"]), 6); check.deepEqual(lines.err, ["not_found"]);
    check.equal(await command(["signing", "public", "Widget packages", "--json", "--agent", "cli-agent"]), 0); check.deepEqual(JSON.parse(lines.out.join("")), { ...key, name: "Widget packages" });
    for (const args of [["sign", "Widget packages"], ["sign", "--label", "x"], ["signing", "public"], ["signing", "create", "A", "--agent", "Bad Id"], ["sign", "A", "--label", "x", "--label", "y"], ["signing", "public", "A", "--terminal"], ["signing"], ["signing", "delete", "A"]]) { check.equal(await command(args), 2); check.deepEqual(lines.err, ["invalid"]); check.equal(lines.out.join(""), ""); }
    process.env.VAULT_HOME = join(scratch, "no-vault");
    check.equal(await command(["signing", "public", "Widget packages", "--json", "--agent", "cli-agent"]), 5); check.deepEqual(lines.err, ["unavailable"]); check.equal(lines.out.join(""), "");
    process.env.VAULT_HOME = home;
    check.equal(await command(["sign", "Widget packages", "--label", "x", "--agent", "cli-agent"]), 2); check.deepEqual(lines.err, ["invalid"]);
    check.equal(await command(["sign", "Widget packages", "--label", "x", "--agent", "cli-agent"], randomBytes(64 * 1024 + 1)), 1); check.deepEqual(lines.err, ["too_large"]);
    const running = command(["sign", "Widget packages", "--label", "cli.json", "--agent", "cli-agent"], Buffer.from(payload));
    const cliPrompt = await pendingId(ui, "sign"); check.equal(cliPrompt.summary.label, "cli.json"); await ui.signing.approve(cliPrompt.id, { password });
    check.equal(await running, 0); check.ok(verify(null, payload, createPublicKey(key.publicKey), Buffer.from(lines.out.join("").trim(), "base64"))); check.match(lines.out.join(""), /^[A-Za-z0-9+/]+=*\n$/);
    const exact = Buffer.from("{\"name\":\"Señal ✓\"}\r\n", "utf8"), exactRun = command(["sign", "Widget packages", "--label", "exact", "--agent", "cli-agent"], Buffer.from(exact));
    const exactPrompt = await pendingId(ui, "sign"); check.equal(exactPrompt.summary.digest, createHash("sha256").update(exact).digest("hex")); await ui.signing.approve(exactPrompt.id, { password });
    check.equal(await exactRun, 0); check.ok(verify(null, exact, createPublicKey(key.publicKey), Buffer.from(lines.out.join("").trim(), "base64")));
    const lateRun = command(["sign", "Widget packages", "--label", "late", "--agent", "cli-agent"], Buffer.from(payload)); await pendingId(ui, "sign"); now += PROMPT_LIMITS.expiresMs;
    check.equal(await lateRun, 4); check.equal(lines.err.at(-1), "expired");
    // An agent's read of a public key on a locked Vault asks for the unlock in the name of the command line, waits for it and answers.
    const unlockCard = async () => { for (let tries = 0; tries < 250; tries++) { const row = (await ui.prompts.list(true)).find(prompt => prompt.kind === "unlock"); if (row) return row; await new Promise(done => setTimeout(done, 20)); } throw new Error("no_prompt"); };
    await ui.lock(); const reading = command(["signing", "public", "Widget packages", "--agent", "cli-agent"]);
    check.equal((await unlockCard()).app.id, "vault-cli"); await ui.unlock(password);
    check.equal(await reading, 0); check.equal(lines.out.join(""), `${key.publicKey}\n`);
    await ui.lock(); const turned = command(["signing", "public", "Widget packages", "--agent", "cli-agent"]);
    await ui.prompts.dismiss((await unlockCard()).id); check.equal(await turned, 3); check.equal(lines.err.at(-1), "denied"); check.equal(lines.out.join(""), "");
    const creating = command(["signing", "create", "Catalog", "--agent", "cli-agent"]);
    const createPrompt = await pendingId(ui, "signcreate"); await ui.signing.approve(createPrompt.id, { password }); check.equal(await creating, 0);
    const printed = JSON.parse(lines.out.join("")); check.deepEqual(Object.keys(printed), ["id", "name", "publicKey", "fingerprint"]); check.equal(printed.name, "Catalog"); check.equal(printed.fingerprint, fingerprint(printed.publicKey));
    const refusing = command(["signing", "create", "Refused", "--agent", "cli-agent"]);
    const refusedPrompt = await pendingId(ui, "signcreate"); await ui.prompts.dismiss(refusedPrompt.id); check.equal(await refusing, 3); check.equal(lines.err.at(-1), "denied");
  } finally { if (previous === undefined) delete process.env.VAULT_HOME; else process.env.VAULT_HOME = previous; }

  stage = "an erase leaves an approved signature its bytes";
  {
    const prompts = new Prompts(() => now, { list: () => [] }, { unlocked: () => true, start() {} }), bytes = Buffer.from("signed bytes");
    const ticket = prompts.signing({ id: "synthetic-agent", name: "synthetic-agent" }, "sign", { name: "Widgets", label: "v1", digest: "d", data: bytes });
    const gate = Promise.withResolvers(); let seen;
    const answer = prompts.signingAnswer(ticket.id, async signing => { await gate.promise; seen = Buffer.from(signing.data); return "signature"; });
    prompts.cancelForErase(); gate.resolve(); await answer;
    check.equal(seen.toString(), "signed bytes"); check.equal(bytes.every(byte => byte === 0), true);
  }
  console.log(`Vault signing keys: ${checks} checks passed.`);
} catch (error) {
  console.error(`Vault signing keys failed at ${stage}: ${error instanceof ServiceError || error instanceof VaultClientError ? error.code : "assertion"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /signing\.test\.mjs:\d+:\d+/.test(line) || /AssertionError/.test(line)).join("\n"));
  throw new Error("signing keys check failed");
} finally {
  for (const api of clients) await api.close().catch(() => undefined); for (const service of services) await service.shutdown();
  assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true });
}
