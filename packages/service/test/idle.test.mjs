import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";

// Only the person's own actions count as activity: background reads (the window's list refresh, apps listing keys or reading an environment, the one-time code tick) never keep the vault open.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-idle-")), IDLE = 60000, clients = [], services = [];
const password = randomBytes(30).toString("base64"), secret = randomBytes(24).toString("base64");
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; }, token: () => value }; };
async function scenario(name, run) {
  const clock = { now: 1_000_000 }, home = join(scratch, name);
  const service = await startService({ home, now: () => clock.now, idleMs: IDLE, presenceMs: 1e12, prompts: { waitMs: 5 } }); services.push(service);
  const stores = {}, as = async (id, kind = "cosmic") => { const store = tokens(), api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: store }); clients.push(api); stores[id] = store; return Object.assign(api, { token: () => store.token() }); };
  const ui = await as("vault-app"), cli = await as("vault-cli"), lyra = await as("lyra"), nova = await as("nova");
  await ui.apps.allow("lyra"); await ui.apps.allow("nova");
  await ui.create(password);
  const login = newEntry("login"); login.title = "Synthetic login"; login.fields.find(field => field.id === "password").value = secret;
  const environment = newEntry("env"); environment.title = "synthetic-project"; environment.fields = [{ id: "SYNTHETIC_VALUE", name: "Synthetic", value: secret, secret: true }];
  const key = newEntry("apikey"); key.title = "Synthetic key"; for (const field of key.fields) field.value = ({ key: secret, apps: "lyra" })[field.id];
  await ui.entries.save(login, 0); await ui.entries.save(environment, 0); await ui.entries.save(key, 0);
  const open = () => { try { service.vault.memory.get(service.vault.memory.ticket()); return true; } catch { return false; } };
  const envRead = () => new Promise((done, fail) => {
    const request = http.request({ hostname: "127.0.0.1", port: service.port, path: "/v1/env?project=synthetic-project", headers: { Authorization: `Bearer ${nova.token()}` } }, response => { response.resume(); response.on("end", () => done(response.statusCode)); });
    request.on("error", fail); request.end();
  });
  // Runs the action every `every` ms of fake time and returns the time the vault locked, or null when it stayed open for 5 idle periods.
  const lockedAfter = async (action, every) => {
    const start = clock.now; assert.equal(open(), true);
    for (let t = every; t <= 5 * IDLE; t += every) { clock.now = start + t; if (!open()) return t; await action(); }
    clock.now = start + 5 * IDLE + 1; return open() ? null : 5 * IDLE;
  };
  try { await run({ ui, cli, lyra, nova, login, clock, open, lockedAfter, envRead, service, as }); } finally { await Promise.all(Object.values(clients).map(api => api.close().catch(() => {}))); }
}
try {
  await scenario("window", async ({ ui, lockedAfter, login }) => {
    // The window's list refresh (every 15 s) never keeps the vault open.
    const locked = await lockedAfter(() => ui.entries.list(), 15000); assert.ok(locked !== null && locked <= IDLE + 15000, `list refresh kept the vault open (${locked})`);
  });
  await scenario("apps", async ({ lyra, lockedAfter, envRead }) => {
    // Apps listing keys, reading the environment or asking key usage in the background never keep it open.
    const locked = await lockedAfter(async () => { await lyra.keys.list(); assert.equal(await envRead(), 200); }, 10000); assert.ok(locked !== null && locked <= IDLE + 10000, `app reads kept the vault open (${locked})`);
  });
  await scenario("usage", async ({ ui, lockedAfter }) => {
    const locked = await lockedAfter(() => ui.keys.usage(), 10000); assert.ok(locked !== null && locked <= IDLE + 10000, `key usage kept the vault open (${locked})`);
  });
  await scenario("quiet", async ({ ui, lockedAfter, login }) => {
    // The code tick (a quiet read by vault-app) does not count.
    const locked = await lockedAfter(() => ui.entries.get(login.id, { quiet: true }), 10000); assert.ok(locked !== null && locked <= IDLE + 10000, `quiet read kept the vault open (${locked})`);
  });
  await scenario("quiet-other", async ({ cli, lockedAfter, login }) => {
    // Another app cannot go quiet: `quiet` is ignored, so its read still counts.
    assert.equal(await lockedAfter(() => cli.entries.get(login.id, { quiet: true }), 30000), null);
  });
  await scenario("normal-get", async ({ ui, lockedAfter, login }) => {
    // A normal read (copy, reveal, open) still counts as activity.
    assert.equal(await lockedAfter(() => ui.entries.get(login.id), 30000), null);
  });
  await scenario("save", async ({ ui, lockedAfter, login }) => {
    // Saving an entry still counts as activity.
    let version = 1; const row = await ui.entries.get(login.id); version = row.version;
    assert.equal(await lockedAfter(async () => { const edited = structuredClone(login); edited.title = `Synthetic ${version}`; version = (await ui.entries.save(edited, version)).version; }, 30000), null);
  });
  await scenario("bad-quiet", async ({ ui, login, service }) => {
    const status = await new Promise((done, fail) => { const request = http.request({ hostname: "127.0.0.1", port: service.port, path: `/v1/entries/get?id=${login.id}&quiet=2`, headers: { Authorization: `Bearer ${ui.token()}` } }, response => { response.resume(); response.on("end", () => done(response.statusCode)); }); request.on("error", fail); request.end(); });
    assert.equal(status, 400);
  });
  console.log("Idle lock tests passed.");
} catch (error) { console.error(`Idle lock tests failed: ${error?.message ?? "operation"}`); process.exitCode = 1; } finally { for (const service of services) await service.shutdown().catch(() => {}); await rm(scratch, { recursive: true, force: true }); }
