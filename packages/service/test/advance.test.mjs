import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { allowText, choiceOf } from "../src/advance.ts";
import { authenticator } from "./phone-fixture.mjs";
import { startRelay } from "../../../remote/relay/mock.mjs";
import { b64u, unb64u } from "../src/protocol/b64u.js";
import { deriveKeys, seal, unseal } from "../src/protocol/envelope.js";
import { BATCH_CHALLENGE_PREFIX } from "../src/protocol/labels.js";

// Approving in advance, attacked: who may ask for it, what a forged or repeated choice does, how close a request may come to an allowed one, and what ends it.
// Synthetic values, temporary homes, the relay mock and a fake clock.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-advance-")), clients = [], services = [];
const password = randomBytes(30).toString("base64"), wrong = randomBytes(30).toString("base64");
const MINUTE = 60000, IDLE = 10 * MINUTE, clock = { time: 1_700_000_000_000 };
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok", "match"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = async (operation, code) => { checks++; await assert.rejects(operation, error => { const right = error instanceof VaultClientError && (code === undefined || error.code === code); if (!right) console.error(`refused with ${error?.code}, expected ${code}`); return right; }); };
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (probe, what = "condition") => { for (let tries = 0; tries < 1500; tries++) { const value = await probe(); if (value) return value; await wait(10); } throw new Error(`timeout: ${what}`); };
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const relay = await startRelay({ port: 0, limits: { rateMax: 100000 } }), ORIGIN = relay.url, RP = "localhost", RELAY = `${ORIGIN}/api/relay.php`;
const call = async (op, { method = "POST", body, query = "", token } = {}) => { const r = await fetch(`${RELAY}?op=${op}${query}`, { method, headers: { "content-type": "application/json", ...token ? { "X-Relay-Token": token } : {} }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };

async function start(home) {
  const service = await startService({ home, now: () => clock.time, idleMs: IDLE, presenceMs: 1e12, prompts: { waitMs: 5 }, remote: { origin: ORIGIN, pollMs: 15, pingMs: 1e9, computer: "Test PC" } });
  services.push(service);
  const stores = {};
  const as = async (id, kind = "cosmic", name = `Synthetic ${id}`) => { const api = await connect({ home, app: { id, name, kind }, tokens: stores[id] = tokens() }); clients.push(api); return api; };
  return { home, service, stores, as, ui: await as("vault-app"), cli: await as("vault-cli"), agent: await as("synthetic-agent", "agent"), twin: await as("synthetic-twin", "agent", "Synthetic synthetic-agent"), lyra: await as("lyra") };
}
async function begin(name) {
  const vault = await start(join(scratch, name)), { ui } = vault;
  for (const id of ["synthetic-agent", "synthetic-twin", "lyra"]) await ui.apps.allow(id);
  await ui.create(password);
  const project = newEntry("env"); project.title = "synthetic-project"; project.fields = [{ id: "SYNTHETIC_API_VALUE", name: "Synthetic", value: randomBytes(20).toString("base64"), secret: true }];
  await ui.entries.save(project, 0);
  return vault;
}
const folder = join(scratch, "work"), other = join(scratch, "work2"); await mkdir(folder); await mkdir(other);
const script = 'process.exit(0)';
const run = (api, change = {}) => api.runs.submit({ project: "synthetic-project", commands: [[process.execPath, "-e", script]], cwd: folder, env: { SYNTHETIC_FLAG: "1", PATH: "synthetic-path" }, ...change });
const status = async (vault, id) => vault.service.runs.batches.get(id)?.status;
const settle = async vault => { await wait(60); await vault.service.advance.settle(); await Promise.all([...vault.service.runs.executions]).catch(() => undefined); };
const approved = async (vault, id) => { await settle(vault); const state = await status(vault, id); check.ok(state !== "pending" && state !== "rejected", `approved, found ${state}`); };
const waits = async (vault, id) => { await settle(vault); check.equal(await status(vault, id), "pending"); };
const openState = vault => { try { vault.service.vault.memory.get(vault.service.vault.memory.ticket()); return !vault.service.vault.memory.closed ? "open" : "closed"; } catch { return "locked"; } };
const raw = async (vault, app, path, body) => {

  const token = await vault.stores[app].get();
  const response = await fetch(`http://127.0.0.1:${vault.service.port}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) };
};

// ---- the phone ----
async function pair(vault) {
  const started = await vault.ui.remote.pairStart(), match = /#p=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(started.link), pairId = match[1], keys = await deriveKeys(unb64u(match[2])), ctx = { pairId, encKey: keys.encKey };
  const auth = authenticator(ORIGIN, RP), seen = [];
  const phone = {
    pairId, auth, seen,
    send: async msg => (await call("send", { token: keys.accessToken, body: { pairId, to: "vault", body: await seal(ctx, "vault", msg) } })).status,
    async drain() { const r = await call("recv", { method: "GET", token: keys.accessToken, query: `&pairId=${pairId}&to=phone` }); if (r.status !== 200) return; for (const m of r.json.messages) { try { seen.push(await unseal(ctx, "phone", m.body)); } catch { /* not for this phone */ } } },
    async next(want, what) { return until(async () => { await phone.drain(); const at = seen.findIndex(want); return at >= 0 ? seen.splice(at, 1)[0] : null; }, what); },
    requestFor: id => phone.next(m => m.type === "request" && JSON.parse(m.req).id === id, `request ${id}`),
    result: id => phone.next(m => m.type === "result" && m.id === id, `result ${id}`),
  };
  check.equal(await phone.send({ type: "register", name: "Test phone", ...auth.create({ pairId }) }), 200);
  await until(async () => (await vault.ui.remote.pairWait(started.id)).state === "paired", "paired"); await phone.next(m => m.type === "paired", "paired message");
  return phone;
}

try {
  stage = "the choice as it travels";
  for (const value of [undefined, "once"]) check.equal(choiceOf(value), null);
  check.deepEqual(choiceOf("all:1440"), { kind: "all", minutes: 1440 }); check.deepEqual(choiceOf("all:restart"), { kind: "all", minutes: null });
  for (const value of ["all:0", "all:1441", "all:-1", "all:1.5", "all:", "all:05", "all", "everything", 60, null, {}]) { checks++; assert.throws(() => choiceOf(value)); }
  check.equal(allowText("{}", "once"), "{}"); check.equal(allowText("{}", "all:5"), "{}\nallow:all:5");

  const V = await begin("local"), { ui, cli, agent, twin, lyra } = V;

  stage = "a program asks for it";
  {
    const { id } = await run(agent);
    for (const api of [agent, lyra]) {
      await rejects(() => api.approvals.allowAll(60, { password }), "forbidden"); await rejects(() => api.approvals.stop(), "forbidden");
      await rejects(() => api.approvals.always(), "forbidden"); await rejects(() => api.approvals.automatic(), "forbidden");
      await rejects(() => api.runs.approve(id, password, "all:60"));
      await waits(V, id);
    }
    // The console has no switch of its own: its choice travels with an approval and its password, and Windows Hello is not taken from it.
    await rejects(() => cli.approvals.allowAll(60, { password }), "forbidden");
    await rejects(() => cli.runs.approveWithHello(id, "1", "all:60"));
    // Neither the app's confirmation nor the console's pass gives a choice.
    for (const app of ["vault-app", "vault-cli"]) {
      const answer = await raw(V, app, "/v1/runs/approve", { id, allow: "all:60" });
      check.equal(answer.status, 403); await waits(V, id);
    }
    await rejects(() => ui.runs.approve(id, wrong, "all:60")); await rejects(() => ui.approvals.allowAll(60, { password: wrong }));
    for (const minutes of [0, 1441, 1.5, "60", NaN, Infinity, -Infinity]) await rejects(() => ui.approvals.allowAll(minutes, { password }), "invalid");
    check.equal((await ui.status()).approveAll, undefined);
    await ui.runs.reject(id); clock.time += 31000;
  }

  const vault = V.service.vault, environment = vault.environment;
  stage = "always this request";
  {
    const first = await run(agent); await ui.runs.approve(first.id, password, "always"); await settle(V);
    check.equal((await ui.approvals.always()).rules.length, 1);
    let reads = 0;
    vault.environment = function (...args) { reads++; return environment.apply(this, args); };
    try { const same = await run(agent); await approved(V, same.id); check.equal(reads, 1); }
    finally { vault.environment = environment; }
    // The same command in another window: only what names the window differs.
    const window = await run(agent, { env: { PATH: "synthetic-path", WT_SESSION: "other", TEMP: other, SYNTHETIC_FLAG: "1" } }); await approved(V, window.id);
    const changes = [
      { env: { SYNTHETIC_FLAG: "2", PATH: "synthetic-path" } },
      { commands: [[process.execPath, "-e", "process.exit(1)"]] }, { commands: [[process.execPath, "-e", `${script} `]] }, { commands: [[process.execPath, "-e", script], [process.execPath, "-e", script]] },
      { commands: [[process.execPath, "-e", script, ""]] }, { cwd: other }, { env: { SYNTHETIC_FLAG: "1", PATH: "synthetic-path", SYNTHETIC_MORE: "1" } },
      { env: { SYNTHETIC_FLAGS: "1", PATH: "synthetic-path" } }, { env: { SYNTHETIC_FLAG: "1", PATH: "synthetic-path2" } }, { env: { SYNTHETIC_FLAG: "1", PATH: "synthetic-path", NODE_OPTIONS: "--no-warnings" } },
    ];
    for (const change of changes) { const { id } = await run(agent, change); await waits(V, id); await ui.runs.reject(id); }
    // A second program with the same name is not the one allowed.
    { const { id } = await run(twin); await waits(V, id); await ui.runs.reject(id); }
    const history = (await ui.approvals.automatic()).entries;
    check.equal(history.length, 2); check.equal(history[0].by, "always"); check.equal(history[0].outcome, "automatic");
    const signing = (label, digest, name = "Test") => {
      const { id } = V.service.prompts.signing({ id: "synthetic-agent", name: "Synthetic" }, "sign", { name, label, digest });
      const match = V.service.advance.subject(id).match; V.service.prompts.dismiss(id); return match;
    };
    const match = signing("first", "a");
    check.equal(match, signing("first", "a")); check.equal(match, signing("other", "b")); check.ok(match !== signing("first", "a", "Other"));
    check.ok(!(await readFile(join(V.home, "approvals.sealed"), "utf8")).includes("synthetic-project"));
    await ui.lock(); const locked = await run(agent); await waits(V, locked.id); check.equal(openState(V), "locked");
    // The unlock is all a locked Vault asks for: the rules answer what waits.
    clock.time += 31000; await ui.unlock(password); await approved(V, locked.id);
  }

  stage = "what ends everything";
  const begun = async (allow = "all:60") => { const { id } = await run(agent, { commands: [[process.execPath, "-e", "process.exit(3)"]] }); await ui.runs.approve(id, password, allow); await settle(V); check.ok((await ui.status()).approveAll ?? openState(V) !== "open"); };
  const asks = async () => { const { id } = await run(agent, { commands: [[process.execPath, "-e", `0;${randomBytes(4).readUInt32LE()}`]] }); await waits(V, id); await ui.runs.reject(id).catch(() => undefined); };
  const answered = async () => { const { id } = await run(agent, { commands: [[process.execPath, "-e", `0;${randomBytes(4).readUInt32LE()}`]] }); await approved(V, id); };
  {
    clock.time += 2 * MINUTE;
    // What already waits is answered, and what needs a choice or typing is not.
    const waiting = await run(agent, { commands: [[process.execPath, "-e", "process.exit(4)"]] });
    const card = V.service.prompts.passkey({ id: "synthetic-bridge", name: "Synthetic bridge" }, "passkeycreate", { rpId: "site.example", rpName: "Site", userName: "alex", create: { userId: randomBytes(16).toString("base64url"), displayName: "Alex", targets: [] } });
    const unlock = V.service.prompts.ssh({ id: "synthetic-ssh", name: "Synthetic ssh" }, { entry: "", label: "" });
    await begun(); await approved(V, waiting.id); await answered();
    check.ok((await ui.prompts.list(true)).some(prompt => prompt.id === card.id));
    check.ok((await ui.prompts.list(true)).some(prompt => prompt.id === unlock.id));
    await ui.prompts.dismiss(card.id); await ui.prompts.dismiss(unlock.id);
    const borrower = await V.as("nova");
    await borrower.permissions.request(); await settle(V);
    const borrowed = () => V.service.apps.list().find(app => app.id === "nova").permissions.includes("import");
    check.ok(borrowed());
    const onDisk = JSON.parse(await readFile(join(V.home, "secrets", "apps.json"), "utf8"));
    check.equal(onDisk.find(row => row.app.id === "nova").app.permissions.includes("import"), false);
    stage = "stop"; await cli.approvals.stop(); check.equal(borrowed(), false); check.equal((await ui.status()).approveAll, undefined); await asks();
    stage = "lock by hand"; await begun(); await ui.lock(); await asks(); clock.time += 31000; await ui.unlock(password); check.equal((await ui.status()).approveAll, undefined); await asks();
    stage = "the end of the time, with a run going";
    clock.time += 2 * MINUTE; await begun("all:1");
    const going = await run(agent, { commands: [[process.execPath, "-e", "setTimeout(()=>{},700)"]] }); await wait(100); await V.service.advance.settle();
    check.equal(await status(V, going.id), "running"); clock.time += MINUTE; check.equal((await ui.status()).approveAll, undefined);
    await Promise.all([...V.service.runs.executions]); check.equal(await status(V, going.id), "done"); await asks();
    stage = "the clock set back"; clock.time += 2 * MINUTE; await begun(); clock.time -= 24 * 60 * MINUTE; await asks(); check.equal((await ui.status()).approveAll, undefined); clock.time += 24 * 60 * MINUTE + 2 * MINUTE;
    stage = "the clock set forward"; if (openState(V) !== "open") await ui.unlock(password); await begun(); clock.time += 25 * 60 * MINUTE; await asks(); check.equal((await ui.status()).approveAll, undefined);
    stage = "idle in the middle"; clock.time += 2 * MINUTE; if (openState(V) !== "open") await ui.unlock(password);
    await begun("all:restart"); clock.time += IDLE + MINUTE; V.service.lifecycle.check(); check.equal(openState(V), "closed"); await rejects(() => ui.entries.list(), "locked"); await answered();
    clock.time += 30 * 24 * 60 * MINUTE; await answered(); await ui.approvals.stop(); check.equal(openState(V), "locked"); await asks();
    stage = "Windows lock in the middle"; clock.time += 31000; await ui.unlock(password); await begun("all:30");
    check.deepEqual(await ui.lock({ system: true }), { ok: true, kept: true }); check.equal(openState(V), "closed"); await answered();
    clock.time += 31 * MINUTE; await asks(); check.equal(openState(V), "locked");
    stage = "a program's lock is no Windows lock"; await ui.unlock(password); await begun("all:30"); await lyra.lock({ system: true }); check.equal(openState(V), "locked"); await asks();
    stage = "the app closed"; clock.time += 31000; await ui.unlock(password); await begun("all:30");
  vault.environment = async function (...args) { const values = await environment.apply(this, args); V.service.advance.closed(); return values; };
  try { await asks(); } finally { vault.environment = environment; }
  await asks();
  }

  stage = "the cap, with 1000 requests";
  {
    clock.time += 2 * MINUTE; if (openState(V) !== "open") await ui.unlock(password);
    const before = (await ui.approvals.automatic()).entries.length;
    await ui.approvals.allowAll(60, { password }); await ui.approvals.allowAll(30, { password });
    check.equal((await ui.status()).approveAll.until, new Date(clock.time + 30 * MINUTE).toISOString());
    let taken = 0, refused = 0;
    for (let i = 0; i < 1000; i++) { try { await run(agent, { commands: [[process.execPath, "-e", `0;${i}`]] }); taken++; } catch { refused++; } if (i % 100 === 0) await V.service.advance.settle(); }
    await settle(V);
    const entries = (await ui.approvals.automatic()).entries.slice(0, -before || undefined);
    check.equal(entries.filter(entry => entry.outcome === "automatic").length, 30);
    check.ok(taken + refused === 1000);
    await ui.approvals.stop(); V.service.runs.stopAll();
    for (const [id, batch] of V.service.runs.batches) if (batch.status === "pending") await ui.runs.reject(id).catch(() => undefined);
  }

  stage = "restart";
  {
    clock.time += 2 * MINUTE; await ui.approvals.allowAll(null, { password }); await V.service.shutdown();
    const again = await start(V.home); clock.time += 31000; await again.ui.unlock(password);
    check.equal((await again.ui.status()).approveAll, undefined); check.equal((await again.ui.approvals.always()).rules.length, 1);
    const other = await run(again.agent, { commands: [[process.execPath, "-e", "process.exit(5)"]] }); await waits(again, other.id);
    const same = await run(again.agent); await approved(again, same.id);
    stage = "revoking a rule"; const { rules } = await again.ui.approvals.always(); await again.ui.approvals.revoke(rules[0].id);
    const gone = await run(again.agent); await waits(again, gone.id);
    stage = "revoking the app takes its rules";
    await again.ui.runs.approve(gone.id, password, "always"); await settle(again); check.equal((await again.ui.approvals.always()).rules.length, 1);
    await again.ui.apps.revoke("synthetic-agent"); check.equal((await again.ui.approvals.always()).rules.length, 0);
  }

  stage = "a phone forges the choice";
  {
    clock.time += 2 * MINUTE;
    const P = await begin("phone"), phone = await pair(P);
    const card = async () => { const { id } = await run(P.agent, { commands: [[process.execPath, "-e", `0;${randomBytes(4).readUInt32LE()}`]] }); P.service.remote.wake(); return { id, req: (await phone.requestFor(id)).req }; };
    const refused = async (request, message) => { check.equal(await phone.send({ type: "approval", id: request.id, ...message }), 200); check.equal((await phone.result(request.id)).status, "rejected"); await waits(P, request.id); };
    const request = await card(), { req } = request;
    await refused(request, { allow: "all:60", ...phone.auth.get({ reqJson: req }) });
    await refused(request, { allow: "all:1440", ...phone.auth.get({ reqJson: allowText(req, "all:60") }) });
    await refused(request, { allow: "all:restart", ...phone.auth.get({ reqJson: allowText(req, "all:60") }) });
    await refused(request, { allow: "always", ...phone.auth.get({ reqJson: allowText(req, "all:60") }) });
    await refused(request, { ...phone.auth.get({ reqJson: allowText(req, "all:60") }) });
    await refused(request, { allow: "all:100000", ...phone.auth.get({ reqJson: req }) });
    await refused(request, { allow: "all:60", standing: true, grant: "x", digest: "x" });
    const extra = await card();
    check.equal(await phone.send({ type: "approval-batch", ids: [request.id, extra.id], allow: "all:60", ...phone.auth.get({ reqJson: BATCH_CHALLENGE_PREFIX + [req, extra.req].join("\n") }) }), 200);
    check.equal((await phone.result(request.id)).status, "rejected"); await waits(P, request.id); await waits(P, extra.id);
    await P.ui.runs.reject(extra.id);
    check.equal((await P.ui.status()).approveAll, undefined);

    stage = "the phone knows when the rule was not saved";
    const lost = await card(), grant = P.service.advance.grant;
    try {
      P.service.advance.grant = async () => false;
      await phone.send({ type: "approval", id: lost.id, allow: "always", ...phone.auth.get({ reqJson: allowText(lost.req, "always") }) });
      const result = await phone.result(lost.id); check.equal(result.status, "accepted"); check.equal(result.reason, "not_saved");
    } finally { P.service.advance.grant = grant; }

    stage = "a phone signs the choice";
    const signed = phone.auth.get({ reqJson: allowText(req, "all:60") });
    check.equal(await phone.send({ type: "approval", id: request.id, allow: "all:60", ...signed }), 200); check.equal((await phone.result(request.id)).status, "accepted");
    await approved(P, request.id); check.equal((await P.ui.status()).approveAll.until, new Date(clock.time + 60 * MINUTE).toISOString());
    const next = await run(P.agent, { commands: [[process.execPath, "-e", "process.exit(6)"]] }); await approved(P, next.id); P.service.remote.wake();
    const told = await phone.next(m => m.type === "auto", "automatic approval"); check.ok(JSON.parse(told.req).id);
    const ping = await phone.next(m => m.type === "ping" && m.approveAll, "ping with everything"); check.equal(ping.allowMinutes, 480); check.equal(ping.approveAll.left, 60 * MINUTE);

    stage = "two phones stop at once, and an old signature again";
    const second = await pair(P);
    await Promise.all([phone.send({ type: "approve-all-stop" }), second.send({ type: "approve-all-stop" })]);
    await until(async () => !(await P.ui.status()).approveAll, "stopped");
    check.equal(await phone.send({ type: "approval", id: request.id, allow: "all:60", ...signed }), 200); await wait(150); check.equal((await P.ui.status()).approveAll, undefined);
    const later = await card(); await refused(later, { allow: "all:60", ...signed });

    stage = "a phone's confirmation keeps Vault serving";
    clock.time += 2 * MINUTE; await P.ui.settings.set({ ...await P.ui.settings.get(), phoneMinutes: 60 }, { masterPassword: password });
    const held = await card(); await phone.send({ type: "approval", id: held.id, ...phone.auth.get({ reqJson: held.req }) }); check.equal((await phone.result(held.id)).status, "accepted");
    clock.time += IDLE + MINUTE; P.service.lifecycle.check(); check.equal(openState(P), "closed");
    clock.time += 60 * MINUTE; P.service.lifecycle.check(); check.equal(openState(P), "locked");
  }

  console.log(`advance: ${checks} checks passed`);
} catch (error) {
  console.error(`advance failed at: ${stage}`);
  console.error(error?.name === "AssertionError" ? `assertion: ${error.message.split("\n")[0]}` : `${error?.name}: ${error?.code ?? error?.message}`);
  console.error(error?.stack?.split("\n").filter(line => /advance\.test\.mjs/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown().catch(() => undefined);
  await relay.close(); await rm(scratch, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
}
