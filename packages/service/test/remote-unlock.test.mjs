import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { encryptJson, newEntry } from "vault-core";
import { connect } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { UnlockFile, waiting } from "../src/remote-unlock.ts";
import * as approvals from "../src/approvals.ts";
import { main } from "../../cli/src/main.ts";
import { startRelay } from "../../../remote/relay/mock.mjs";
import { startPush, subscriber } from "../../../remote/test/push-fake.mjs";
import { b64u, unb64u } from "../src/protocol/b64u.js";
import { accessHashOf, deriveKeys, seal, sealUnlock, unseal, unsealUnlock } from "../src/protocol/envelope.js";
import { ephemeral, importUnlockKey, openBox, sealBox, unlockKeyBytes, unlockShare, unwrapKey, wrapKey } from "../src/protocol/unlock.js";
import { BATCH_CHALLENGE_PREFIX, UNLOCK_CHALLENGE_PREFIX } from "../src/protocol/labels.js";
import { allowText } from "../src/advance.ts";
import { authenticator } from "./phone-fixture.mjs";

// Unlocking a locked Vault from a paired phone, end to end through the relay mock: the real service, a software authenticator with a fixed PRF output, a fake clock and temporary homes.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-unlock-")), clients = [], services = [];
const password = randomBytes(30).toString("base64"), changed = randomBytes(30).toString("base64");
let checks = 0, stage = "start";
const began = Date.now(), at = name => { stage = name; if (process.env.VAULT_TEST_STAGES) console.error(`${((Date.now() - began) / 1000).toFixed(1)} ${name}`); };
const check = Object.fromEntries(["equal", "deepEqual", "ok", "match", "notEqual"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = async (run, code) => { checks++; await assert.rejects(run, error => error.code === code); };
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (probe, what = "condition") => { for (let tries = 0; tries < 1500; tries++) { const value = await probe(); if (value) return value; await wait(10); } throw new Error(`timeout: ${what}`); };
const sha = x => createHash("sha256").update(x).digest();
const relay = await startRelay({ port: 0, limits: { rateMax: 100000 } }), ORIGIN = relay.url, RP = "localhost", RELAY = `${ORIGIN}/api/relay.php`;
const clock = { time: 1_700_000_000_000 }, IDLE = 3_600_000;
// Every call the service makes to the relay; `fail` answers an operation with an error and `hold` keeps every call waiting.
const wire = { calls: 0, sent: [], fail: null, hold: null };
const spy = async (url, init = {}) => {
  const op = new URL(url).searchParams.get("op"); wire.calls++;
  if (init.body) wire.sent.push({ op, body: JSON.parse(init.body) });
  if (wire.fail === op) return new Response(JSON.stringify({ error: { code: "unavailable" } }), { status: 503, headers: { "content-type": "application/json" } });
  if (wire.hold) await wire.hold;
  return fetch(url, init);
};
const call = async (op, { method = "POST", body, query = "", token } = {}) => { const r = await fetch(`${RELAY}?op=${op}${query}`, { method, headers: { "content-type": "application/json", ...token ? { "X-Relay-Token": token } : {} }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };

const stores = new Map();
const tokens = key => { if (!stores.has(key)) { let value; stores.set(key, { async get() { return value; }, async set(token) { value = token; } }); } return stores.get(key); };
async function start(name, remote = {}) {
  const home = join(scratch, name), service = await startService({ home, now: () => clock.time, idleMs: IDLE, presenceMs: 1e12, prompts: { waitMs: 5 }, remote: { origin: ORIGIN, pollMs: 15, pingMs: 1e9, fetch: spy, computer: "Test PC", ...remote } });
  services.push(service);
  const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens(`${home} ${id}`) }); clients.push(api); return api; };
  return { name, home, service, as, ui: await as("vault-app"), cli: await as("vault-cli") };
}
async function begin(name, remote) {
  const vault = await start(name, remote), agent = await vault.as("synthetic-agent", "agent"), lyra = await vault.as("lyra");
  await vault.ui.apps.allow("synthetic-agent"); await vault.ui.apps.allow("lyra"); const { recovery } = await vault.ui.create(password);
  return { ...vault, agent, lyra, recovery };
}

// ---- the phone ----
async function phoneOn(pairId, S) {
  const auth = authenticator(ORIGIN, RP), prf = randomBytes(32), keys = await deriveKeys(S), seen = [];
  const ctx = { pairId, encKey: keys.encKey, unlockKey: await importUnlockKey(await unlockKeyBytes(S)) };
  const put = body => call("send", { token: keys.accessToken, body: { pairId, to: "vault", body } });
  const phone = {
    pairId, S, auth, prf, seen, keys, ctx, share: await unlockShare(prf, pairId),
    put,
    send: async message => (await put(await seal(ctx, "vault", message))).status,
    sendU: async message => (await put(await sealUnlock(ctx, "vault", message))).status,
    async drain() {
      const reply = await call("recv", { method: "GET", token: keys.accessToken, query: `&pairId=${pairId}&to=phone` }); if (reply.status !== 200) return null;
      for (const { body } of reply.json.messages) {
        try { seen.push({ ...await unsealUnlock(ctx, "phone", body), U: true }); continue; } catch { /* the main key */ }
        try { seen.push({ ...await unseal(ctx, "phone", body), U: false }); } catch { /* plain pairing messages */ }
      }
    },
    async next(match, what) { return until(async () => { await phone.drain(); const at = seen.findIndex(match); return at >= 0 ? seen.splice(at, 1)[0] : null; }, what); },
    /** The next unlock request, which only ever comes under the unlock key. */
    async asked() { const message = await phone.next(m => m.type === "request" && JSON.parse(m.req).kind === "unlock", "unlock request"); check.equal(message.U, true); return { raw: message.req, ...JSON.parse(message.req) }; },
    request: kind => phone.next(m => !m.U && m.type === "request" && JSON.parse(m.req).kind === kind, `request ${kind}`),
    result: id => phone.next(m => m.type === "result" && m.id === id, `result ${id}`),
    async answer(ask, { share = phone.share, text = ask.raw, shown, ...options } = {}) {
      return { type: "unlock", id: ask.id, ...shown === undefined ? {} : { shown }, ...auth.get({ reqJson: ask.raw, challenge: b64u(sha(UNLOCK_CHALLENGE_PREFIX + ask.raw)), ...options }), ...await sealBox(ask.fields.epk, text, share) };
    },
    async unlock(ask, options) { check.equal(await phone.sendU(await phone.answer(ask, options)), 200); return phone.result(ask.id); },
    approve: req => phone.send({ type: "approval", id: JSON.parse(req.req).id, ...auth.get({ reqJson: req.req }) }),
  };
  return phone;
}
const parseLink = link => { const m = /#p=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(link); assert.ok(m, "link format"); return { pairId: m[1], S: unb64u(m[2]) }; };
async function pair(vault, name = "Test phone") {
  const started = await vault.ui.remote.pairStart(), { pairId, S } = parseLink(started.link), phone = await phoneOn(pairId, S);
  await phone.send({ type: "register", name, ...phone.auth.create({ pairId }) }); await phone.next(m => m.type === "paired", "paired");
  phone.id = (await vault.ui.remote.phones()).find(row => row.name === name).id;
  return phone;
}
const stateOf = async (vault, phone) => (await vault.ui.remote.phones()).find(row => row.id === phone.id)?.unlock;
const becomes = (vault, phone, state) => until(async () => await stateOf(vault, phone) === state, `state ${state}`);
/** The phone's half, then the computer's. */
async function enable(vault, phone, secret = password) {
  await phone.send({ type: "unlock-key", share: b64u(phone.share) }); await until(async () => await stateOf(vault, phone) !== "off", "share");
  await vault.ui.remote.phoneUnlock(phone.id, secret); check.equal(await stateOf(vault, phone), "on");
}
const lockedNow = vault => !(() => { try { vault.service.vault.memory.get(vault.service.vault.memory.ticket()); return true; } catch { return false; } })();
/** Locks, has a program ask for the unlock and gives back what the phone is shown. */
async function ask(vault, phone, api = vault.cli, reason = "vault keys") {
  await vault.ui.lock(); clock.time += 1000; phone.seen.length = 0; await phone.drain(); phone.seen.length = 0;
  const ticket = await api.prompts.unlock(reason), request = await phone.asked();
  return { ticket, request };
}
const deny = async (phone, request) => { await phone.sendU({ type: "deny", id: request.id }); check.equal((await phone.result(request.id)).status, "denied"); };
const refused = async (vault, phone, request, reason, options) => { const result = await phone.unlock(request, options); check.equal(result.status, "rejected"); check.equal(result.reason, reason); check.equal(lockedNow(vault), true); };
const accepted = async (vault, phone, request) => { check.equal((await phone.unlock(request)).status, "accepted"); check.equal(lockedNow(vault), false); };
/** Ends the services that are done with. */
const rest = async () => { for (const api of clients.splice(0)) await api.close().catch(() => undefined); for (const running of services.splice(0)) await running.shutdown(); };
const exists = path => stat(path).then(() => true, () => false);
// The state shows as soon as the record changes; the file follows it.
const gone = path => until(async () => !await exists(path), "file removed");

try {
  at("turning on");
  const A = await begin("a"), { ui, cli, agent, lyra, service, home } = A, file = join(home, "remote-unlock.json"), unlockFile = new UnlockFile(home);
  const phone = await pair(A, "Alex's phone");
  check.equal(await stateOf(A, phone), "off"); check.equal((await cli.status()).phoneUnlock, false);
  await rejects(() => cli.remote.phoneUnlock(phone.id, password), "not_ready");
  await phone.send({ type: "unlock-key", share: b64u(randomBytes(16)) }); await wait(80); check.equal(await stateOf(A, phone), "off");
  await phone.send({ type: "unlock-key", share: b64u(phone.share) }); await becomes(A, phone, "ready");
  await phone.next(m => m.type === "ping" && m.unlock === "ready", "ping ready");
  check.equal((await cli.status()).phoneUnlock, false); check.equal(await exists(file), false);
  await rejects(() => cli.remote.phoneUnlock(phone.id, "Synthetic wrong master password"), "wrong_password"); clock.time += 60000;
  check.equal(await stateOf(A, phone), "ready");
  await rejects(() => agent.remote.phoneUnlock(phone.id, password), "forbidden");
  await cli.remote.phoneUnlock(phone.id, password);
  check.equal(await stateOf(A, phone), "on"); check.equal((await cli.status()).phoneUnlock, true);
  await phone.next(m => m.type === "ping" && m.unlock === "on", "ping on");

  at("what is stored");
  const vaultKey = await service.vault.auth.withKey(password, async bytes => Buffer.from(bytes));
  const mainKey = Buffer.from(hkdfSync("sha256", phone.S, "vault-remote-v1", "enc", 32));
  const secrets = [phone.share, phone.prf, phone.S, vaultKey, mainKey].flatMap(bytes => [b64u(bytes), Buffer.from(bytes).toString("base64"), Buffer.from(bytes).toString("hex")]);
  const data = await unlockFile.read(), raw = await readFile(file, "utf8");
  check.deepEqual(Object.keys(JSON.parse(raw)).sort(), ["data", "version"]);
  check.deepEqual(Object.keys(data).sort(), ["envelope", "phones"]);
  check.deepEqual(Object.keys(data.phones[0]).sort(), ["credentialId", "id", "jwk", "name", "pairId", "token", "u", "wrap"]);
  check.equal(data.envelope, (await service.vault.store.envelope()).version);
  for (const secret of [...secrets, password]) { check.equal(raw.includes(secret), false); check.equal(JSON.stringify(data).includes(secret), false); }
  if (process.platform === "win32") for (const hidden of [data.phones[0].token, data.phones[0].u, "Alex's phone", phone.pairId]) check.equal(raw.includes(hidden), false);
  else check.equal((await stat(file)).mode & 0o777, 0o600);

  at("a locked idle vault is silent");
  await ui.lock(); await wait(100); const quiet = wire.calls; await wait(250); check.equal(wire.calls, quiet);
  check.equal((await cli.status()).phoneUnlock, true);

  at("the full path");
  wire.sent.length = 0;
  const first = await cli.prompts.unlock("vault keys"), shown = await phone.asked();
  check.equal(shown.action, "Unlock Vault"); check.equal(shown.detail, "Synthetic vault-cli · vault keys");
  check.deepEqual(Object.keys(shown.fields).sort(), ["app", "computer", "epk", "reason"]); check.equal(shown.fields.reason, "vault keys"); check.equal(shown.fields.computer, "Test PC");
  check.equal(shown.expiresAt, Date.parse(first.expiresAt)); check.equal(unb64u(shown.fields.epk).length, 65);
  check.equal(service.prompts.pending().length, 1);
  const answered = await sealUnlock(phone.ctx, "vault", await phone.answer(shown));
  await phone.put(answered);
  check.equal((await phone.result(shown.id)).status, "accepted");
  check.equal(lockedNow(A), false); check.equal((await cli.prompts.wait(first.id)).state, "done");
  check.equal(service.prompts.pending().length, 0); check.equal((await ui.status()).proofValid, true);
  check.equal((await ui.entries.list()).length, 0);

  at("a passive reader");
  {
    // Everything on disk that a locked vault reads and every message the relay carried: the share and the wrapped key stay shut.
    const reader = { pairId: phone.pairId, unlockKey: await importUnlockKey(unb64u(data.phones[0].u)) }, plain = [];
    for (const { body } of wire.sent) if (body.body?.iv) for (const to of ["phone", "vault"]) try { plain.push(await unsealUnlock(reader, to, body.body)); } catch { /* not under U */ }
    const reply = await unsealUnlock(reader, "vault", answered), request = JSON.parse(plain.find(m => m.type === "request").req);
    check.equal(reply.type, "unlock"); check.equal(secrets.some(secret => JSON.stringify([plain, reply]).includes(secret)), false);
    checks += 2;
    await assert.rejects(async () => openBox((await ephemeral()).privateKey, JSON.stringify(request), reply));
    for (const guess of [unb64u(data.phones[0].u), unb64u(data.phones[0].token)]) await assert.rejects(unwrapKey(guess, phone.pairId, phone.auth.credentialId, data.phones[0].wrap));
  }

  at("after a restart of the service");
  await ui.lock(); for (const api of clients.splice(0)) await api.close().catch(() => undefined); await service.shutdown(); services.length = 0;
  Object.assign(A, await start("a")); A.agent = await A.as("synthetic-agent", "agent"); A.lyra = await A.as("lyra");
  check.equal(lockedNow(A), true); check.equal((await A.cli.status()).phoneUnlock, true);
  { const { request } = await ask(A, phone); await accepted(A, phone, request); }

  at("the ssh card connects with one answer");
  const sshApp = { id: "synthetic-ssh", name: "OpenSSH" };
  {
    await A.ui.lock(); clock.time += 1000; phone.seen.length = 0;
    const card = A.service.prompts.ssh(sshApp, { entry: "", label: "" }), request = await phone.asked();
    check.equal(request.fields.app, "OpenSSH"); check.equal(request.detail, "OpenSSH · SSH"); check.equal("reason" in request.fields, false); check.equal(request.fields.waits, "ssh"); check.equal("what" in request.fields, false);
    checks++; await assert.rejects(() => approvals.approveSsh(A.service.remote.d, card.id, approvals.noProof), /locked/);
    await accepted(A, phone, request);
    await until(() => A.service.prompts.asked.get(card.id).state === "done", "card granted");
    await wait(100); await phone.drain(); check.equal(phone.seen.some(m => m.type === "request"), false);
    // With the vault open the same card is shown to the phone, which answers it.
    const open = A.service.prompts.ssh(sshApp, { entry: "", label: "" }), mirrored = await phone.request("ssh"), fields = JSON.parse(mirrored.req).fields;
    check.deepEqual(Object.keys(fields).sort(), ["app", "computer"]);
    await phone.approve(mirrored); check.equal((await phone.result(open.id)).status, "accepted"); check.equal(A.service.prompts.asked.get(open.id).state, "done");
  }

  at("a run, and then its own request");
  {
    const env = newEntry("env"); env.title = "Sprout"; env.fields = [{ id: "API_URL", name: "", value: "https://api.example", secret: true }]; await A.ui.entries.save(env, 0);
    await A.ui.lock(); clock.time += 1000; phone.seen.length = 0;
    const ran = await A.agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }), request = await phone.asked();
    check.equal(request.fields.app, "synthetic-agent"); check.equal(request.detail, "synthetic-agent · Sprout");
    // The whole request travels with the unlock, so the phone can show it under "Vault is locked".
    check.deepEqual(Object.keys(request.fields).sort(), ["about", "action", "agent", "app", "commands", "computer", "epk", "folder", "project", "waits", "what", "whole"]); check.equal(request.fields.waits, "run"); check.equal(request.fields.action, "Run 1 command"); check.equal(request.fields.what, "Sprout");
    check.equal(request.fields.whole, "1"); check.equal(request.fields.folder, scratch); check.equal(request.fields.commands.length, 1); check.ok(request.fields.commands[0].endsWith("-v"));
    // A page from before says nothing about what it drew: the run reaches it apart, as its own request.
    await accepted(A, phone, request);
    const mirrored = await phone.request("run"); check.equal(JSON.parse(mirrored.req).id, ran.id);
    await phone.approve(mirrored); check.equal((await phone.result(ran.id)).status, "accepted");
    check.equal((await until(async () => { const progress = await A.agent.runs.get(ran.id); return ["done", "failed"].includes(progress.status) ? progress : null; }, "run done")).status, "done");
  }

  at("one answer over the request shown whole");
  {
    const locked = async () => { await A.ui.lock(); clock.time += 31000; await phone.drain(); phone.seen.length = 0; };
    const answer = async request => { check.equal((await phone.unlock(request, { shown: true })).status, "accepted"); check.equal(lockedNow(A), false); };
    const quiet = async () => { await wait(120); await phone.drain(); check.equal(phone.seen.some(m => !m.U && m.type === "request"), false); };
    const submit = () => A.agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} });
    const done = id => until(async () => { const progress = await A.agent.runs.get(id); return ["done", "failed"].includes(progress.status) ? progress : null; }, "run done");

    await locked(); const ran = await submit(); await answer(await phone.asked());
    check.equal((await done(ran.id)).status, "done"); await quiet();

    // A wrong answer grants nothing.
    await locked(); const held = await submit(), request = await phone.asked();
    await refused(A, phone, request, "share", { share: randomBytes(32), shown: true }); check.equal((await A.agent.runs.get(held.id)).status, "pending");
    // Only the word true says the phone drew it.
    check.equal((await phone.unlock(request, { shown: "true" })).status, "accepted");
    const own = await phone.request("run"); check.equal(JSON.parse(own.req).id, held.id); check.equal((await A.agent.runs.get(held.id)).status, "pending");
    await phone.approve(own); check.equal((await phone.result(held.id)).status, "accepted");

    await locked(); const made = await A.agent.signing.create("Widgets"), create = await phone.asked();
    check.equal(create.fields.whole, "1"); check.equal(create.fields.label, "Widgets"); await answer(create);
    check.equal((await A.agent.signing.wait(made.id)).state, "done"); await quiet();

    await locked(); const signed = await A.agent.signing.sign("Widgets", "app.zip", Buffer.from("synthetic").toString("base64")), sign = await phone.asked();
    check.equal(sign.fields.label, "app.zip"); check.equal(sign.fields.sha256.length, 64); await answer(sign);
    check.equal((await A.agent.signing.wait(signed.id)).state, "done"); await quiet();

    const asker = await A.as("synthetic-asker", "app"); await A.ui.unlock(password); await A.ui.apps.allow("synthetic-asker"); await asker.present();
    await locked(); await asker.permissions.request(); const permission = await phone.asked();
    check.equal(permission.fields.waits, "perm"); await answer(permission); check.ok((await asker.apps.self()).permissions.includes("import")); await quiet();

    const key = newEntry("apikey"); key.title = "Synthetic mail key"; key.updatedAt = new Date(clock.time).toISOString();
    const value = randomBytes(24).toString("base64"); for (const field of key.fields) field.value = ({ key: value, apps: "lyra" })[field.id];
    await A.ui.entries.save(key, 0);
    await locked(); const named = await A.lyra.prompts.unlock("reading a key", { kind: "key", name: key.title }), card = await phone.asked();
    check.equal(card.fields.waits, "key"); check.equal(card.fields.key, key.title); check.equal(card.fields.whole, "1"); check.equal(card.fields.reason, "reading a key");
    await answer(card); check.equal((await A.lyra.prompts.wait(named.id)).state, "done");
    check.equal((await A.lyra.keys.read(key.id)).key, value);

    // Too long for a message: only what names it travels, and saying it was shown grants nothing.
    await locked(); const long = await A.agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-e", "x".repeat(8000), "y".repeat(8000), "z".repeat(8000)]], env: {} }), short = await phone.asked();
    check.deepEqual(Object.keys(short.fields).sort(), ["action", "app", "computer", "epk", "waits", "what"]); await answer(short);
    check.equal((await A.agent.runs.get(long.id)).status, "pending"); await A.ui.runs.reject(long.id);

    // A grant that fails leaves the request waiting and the vault open.
    const environment = A.service.vault.environment;
    await locked(); const failing = await submit(), third = await phone.asked();
    A.service.vault.environment = async () => { throw new Error("synthetic"); };
    try { await answer(third); } finally { A.service.vault.environment = environment; }
    check.equal((await A.agent.runs.get(failing.id)).status, "pending"); await A.ui.runs.reject(failing.id);
  }

  at("a choice with the unlock, and an unlock of a vault closed to view");
  {
    const locked = async () => { await A.ui.lock(); clock.time += 31000; await phone.drain(); phone.seen.length = 0; };
    const submit = () => A.agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} });
    const answer = async (request, allow, signed = allow) => {
      const message = await phone.answer(request, { shown: true, challenge: b64u(sha(UNLOCK_CHALLENGE_PREFIX + allowText(request.raw, signed))) });
      check.equal(await phone.sendU({ ...message, ...allow === undefined ? {} : { allow } }), 200); return phone.result(request.id);
    };
    await locked(); await A.lyra.prompts.unlock("reading a key", { kind: "key", name: "Synthetic" });
    const named = await phone.asked(); check.equal(named.fields.once, "1");
    check.equal((await answer(named, "all:120")).status, "rejected"); check.equal(lockedNow(A), true);
    check.equal((await answer(named)).status, "accepted");
    await locked(); const held = await submit(), request = await phone.asked();
    // Other minutes than the signed ones, or a choice that was not signed, open nothing.
    for (const [allow, signed] of [["all:1440", "all:120"], ["all:120", "once"], [undefined, "all:120"], ["all:9999", "once"]]) {
      check.equal((await answer(request, allow, signed)).status, "rejected"); check.equal(lockedNow(A), true);
    }
    check.equal((await answer(request, "all:120")).status, "accepted"); check.equal(lockedNow(A), false);
    check.equal((await A.ui.status()).approveAll.until, new Date(clock.time + 120 * 60000).toISOString());
    await until(async () => { const progress = await A.agent.runs.get(held.id); return ["done", "failed"].includes(progress.status); }, "the held run");
    // Closed to view, what "everything" answers still runs, and the phone opens it again as it opens a locked one.
    clock.time += IDLE + 1000; A.service.lifecycle.check(); check.equal((await A.ui.status()).serving, true);
    await phone.drain(); phone.seen.length = 0;
    await A.cli.prompts.unlock("vault keys"); const again = await phone.asked();
    check.equal((await answer(again)).status, "accepted");
    check.equal((await A.ui.status()).unlocked, true); check.equal((await A.ui.status()).serving, undefined);
    await A.ui.approvals.stop(); check.equal((await A.ui.status()).approveAll, undefined);
  }

  at("what waits, of every kind");
  {
    const said = (kind, summary) => waiting({ id: "x", app: { id: "a", name: "App" }, createdAt: "", expiresAt: "", kind, summary }, "Test PC");
    check.equal(said("unlock", { reason: "vault keys" }), null); check.equal(said("pick", {}), null);
    check.deepEqual(said("run", { project: "Sprout", cwd: "C:/private", commands: [["node", "--token=hidden"], ["b"]] }), { waits: "run", action: "Run 2 commands", what: "Sprout" });
    check.deepEqual(said("key", { entry: "e", label: "Mail API" }), { waits: "key", action: "Use an API key", what: "Mail API" });
    check.deepEqual(said("ssh", { entry: "", label: "" }), { waits: "ssh", action: "SSH" });
    check.deepEqual(said("permission", { permission: "import" }), { waits: "perm", action: "Import passwords" });
    check.deepEqual(said("signcreate", { name: "Releases" }), { waits: "mk", action: "Create signing key", what: "Releases" });
    check.deepEqual(said("sign", { name: "Releases", label: "app.zip", digest: "0".repeat(64) }), { waits: "sign", action: "Sign file", what: "app.zip" });
    check.deepEqual(said("passkeycreate", { rpId: "site.example", rpName: "Site", userName: "alex", targets: [{}, {}] }), { waits: "passkey", action: "Use a passkey", what: "site.example", passkey: "create" });
    check.deepEqual(said("passkeyget", { rpId: "site.example", rpName: "Site", accounts: [{ userName: "alex" }, { userName: "sam" }] }), { waits: "passkey", action: "Use a passkey", what: "site.example", passkey: "signin" });
    check.deepEqual(said("entryask", { kind: "env", name: "Sprout", note: "", fields: ["API_KEY"], exists: false }), { waits: "ask", action: "Enter details", what: "Sprout" });
    check.equal(said("run", { project: "x".repeat(300), cwd: "", commands: [["a"]] }).what.length, 200);
  }

  at("denied from the phone");
  {
    const { ticket, request } = await ask(A, phone); await deny(phone, request);
    check.equal((await A.cli.prompts.wait(ticket.id)).state, "cancelled"); check.equal(lockedNow(A), true); check.equal(A.service.prompts.pending().length, 0);
  }

  at("expired");
  {
    const { request } = await ask(A, phone);
    clock.time += 15 * 60 * 1000 + 1000;
    const result = await phone.result(request.id); check.equal(result.status, "rejected"); check.equal(result.reason, "expired");
    // Nothing waits, so nothing is read from the relay: the late answer is turned down with the next request.
    const idle = wire.calls; check.equal(await phone.sendU(await phone.answer(request)), 200); await wait(150); check.equal(wire.calls, idle);
    await A.cli.prompts.unlock("later"); const late = await phone.result(request.id); check.equal(late.status, "rejected"); check.equal(late.reason, "replay"); check.equal(lockedNow(A), true);
    await deny(phone, await phone.asked());
  }

  at("one request at a time");
  {
    await A.ui.lock(); clock.time += 1000; await phone.drain(); phone.seen.length = 0;
    await A.cli.prompts.unlock("vault keys"); clock.time += 1000; await A.lyra.prompts.unlock("second");
    const one = await phone.asked(); check.equal(one.fields.reason, "vault keys");
    await wait(100); await phone.drain(); check.equal(phone.seen.some(m => m.type === "request"), false);
    await deny(phone, one);
    const two = await phone.asked(); check.equal(two.fields.reason, "second"); check.notEqual(two.id, one.id); check.notEqual(two.fields.epk, one.fields.epk);
    await deny(phone, two);
  }

  at("wrong answers open nothing and end nothing");
  {
    const { ticket, request } = await ask(A, phone);
    await refused(A, phone, request, "share", { share: randomBytes(32) });
    await refused(A, phone, request, "box", { text: `${request.raw} ` });
    await refused(A, phone, request, "signature", { key: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey });
    await refused(A, phone, request, "client-data", { challenge: b64u(sha(request.raw)) });
    await refused(A, phone, request, "client-data", { origin: "http://localhost:1" });
    await refused(A, phone, request, "auth-data", { rpId: "evil.example" });
    await refused(A, phone, request, "auth-data", { flags: 0x01 });
    await refused(A, phone, request, "credential", { credentialId: b64u(randomBytes(16)) });
    check.equal((await A.cli.prompts.wait(ticket.id)).state, "pending");
    await accepted(A, phone, request);
  }

  at("a counter going back, and a replayed answer");
  {
    const one = await ask(A, phone); await refused(A, phone, one.request, "counter", { counter: 1 });
    const body = await sealUnlock(phone.ctx, "vault", await phone.answer(one.request));
    await phone.put(body); check.equal((await phone.result(one.request.id)).status, "accepted");
    const two = await ask(A, phone); await phone.put(body);
    const result = await phone.result(one.request.id); check.equal(result.status, "rejected"); check.equal(result.reason, "replay"); check.equal(lockedNow(A), true);
    await deny(phone, two.request);
  }

  at("a tampered file");
  {
    await A.ui.unlock(password);
    const good = await unlockFile.read(), bytes = await readFile(file, "utf8");
    const flip = text => { const value = Buffer.from(unb64u(text)); value[0] ^= 1; return b64u(value); };
    await unlockFile.write({ ...good, phones: [{ ...good.phones[0], wrap: { ...good.phones[0].wrap, ct: flip(good.phones[0].wrap.ct) } }] });
    let { request } = await ask(A, phone); await refused(A, phone, request, "share"); await deny(phone, request);
    const attacker = generateKeyPairSync("ec", { namedCurve: "P-256" });
    await unlockFile.write({ ...good, phones: [{ ...good.phones[0], jwk: attacker.publicKey.export({ format: "jwk" }) }] });
    ({ request } = await ask(A, phone)); await refused(A, phone, request, "signature"); await refused(A, phone, request, "phone", { key: attacker.privateKey }); await deny(phone, request);
    await unlockFile.write({ ...good, envelope: good.envelope + 1 });
    ({ request } = await ask(A, phone)); await refused(A, phone, request, "stale"); await deny(phone, request);
    await writeFile(file, '{"version":1,"data":"nothing"}'); await A.ui.lock(); phone.seen.length = 0;
    const ticket = await A.cli.prompts.unlock("garbage"); await wait(150); await phone.drain(); check.equal(phone.seen.some(m => m.type === "request"), false); check.equal(lockedNow(A), true);
    await writeFile(file, bytes); await accepted(A, phone, await phone.asked()); check.equal((await A.cli.prompts.wait(ticket.id)).state, "done");
  }

  at("two phones");
  const second = await pair(A, "Second phone"); await enable(A, second);
  check.equal((await unlockFile.read()).phones.length, 2);
  {
    await A.ui.lock(); clock.time += 1000; await phone.drain(); phone.seen.length = 0; await second.drain(); second.seen.length = 0;
    await A.cli.prompts.unlock("two");
    const mine = await phone.asked(), theirs = await second.asked(); check.equal(mine.raw, theirs.raw);
    // One phone's share or passkey is no use in the other's answer.
    await refused(A, second, theirs, "share", { share: phone.share });
    check.equal((await second.unlock(theirs)).status, "accepted"); check.equal(lockedNow(A), false);
    const result = await phone.result(mine.id); check.equal(result.reason, "replay"); check.equal(result.ended, "approved");
  }

  at("a removed phone and an old file");
  {
    const old = await readFile(file, "utf8");
    wire.fail = "close"; await A.ui.remote.phoneRemove(second.id); wire.fail = null;
    check.equal((await unlockFile.read()).phones.length, 1);
    // The unlock just before reads the phones again and may still be writing them: the old file is put back once that ended.
    await A.ui.lock(); await A.service.remote.settle(); await writeFile(file, old); clock.time += 1000; await second.drain(); second.seen.length = 0;
    await A.cli.prompts.unlock("removed"); const theirs = await second.asked();
    await refused(A, second, theirs, "phone"); await deny(second, theirs);
  }

  at("turned off and an old file");
  {
    await A.ui.unlock(password); const old = await readFile(file, "utf8");
    await A.cli.remote.phoneUnlock(phone.id);
    check.equal(await stateOf(A, phone), "ready"); check.equal(await exists(file), false); check.equal((await A.cli.status()).phoneUnlock, false);
    await A.ui.lock(); phone.seen.length = 0; await phone.drain(); phone.seen.length = 0;
    const silent = wire.calls; const idle = await A.cli.prompts.unlock("off"); await wait(150); check.equal(wire.calls, silent);
    await writeFile(file, old); await A.cli.prompts.unlock("off"); const request = await phone.asked();
    await refused(A, phone, request, "phone"); await deny(phone, request); check.ok(idle.id);
    await A.ui.unlock(password); await rm(file, { force: true });
    await A.cli.remote.phoneUnlock(phone.id, password);
    // The phone takes it back itself, and a new share asks the computer again.
    await phone.send({ type: "unlock-off" }); await becomes(A, phone, "off"); await gone(file);
    await enable(A, phone);
    phone.share = randomBytes(32); await phone.send({ type: "unlock-key", share: b64u(phone.share) }); await becomes(A, phone, "ready"); await gone(file);
    await enable(A, phone);
  }

  at("opened on the computer meanwhile");
  {
    const { request } = await ask(A, phone);
    await A.ui.unlock(password);
    const result = await phone.result(request.id); check.equal(result.status, "rejected"); check.equal(result.reason, "replay"); check.equal(result.ended, "approved");
    await phone.sendU(await phone.answer(request)); await wait(100); await phone.drain(); check.equal(phone.seen.some(m => m.type === "result" && m.status === "accepted"), false);
  }

  at("a lock during the answer");
  {
    const { request } = await ask(A, phone), deps = A.service.remote.unlocking.d, proven = deps.proven;
    deps.proven = async (...args) => { const kept = await proven(...args); A.service.vault.memory.lock(); return kept; };
    try { await refused(A, phone, request, "locked"); } finally { deps.proven = proven; }
    await accepted(A, phone, request);
  }

  at("what arrives while locked is kept");
  {
    const { request } = await ask(A, phone);
    for (let i = 0; i < 4; i++) { for (let n = 0; n < 15; n++) await phone.send({ type: "nothing", n }); await wait(80); }
    await until(() => A.service.remote.held.get(phone.id)?.length === 50, "held");
    await wait(80); check.equal(A.service.remote.held.get(phone.id).length, 50);
    A.service.remote.held.get(phone.id).length = 0;
    await phone.send({ type: "unlock-off" }); await until(() => A.service.remote.held.get(phone.id)?.length === 1, "held off");
    await deny(phone, request);
    await A.ui.unlock(password); await becomes(A, phone, "off"); await gone(file);
    await enable(A, phone);
  }

  at("a password change keeps it");
  {
    const before = (await unlockFile.read()).envelope;
    await A.ui.password.change(password, changed, changed);
    check.equal((await unlockFile.read()).envelope, (await A.service.vault.store.envelope()).version); check.notEqual((await unlockFile.read()).envelope, before);
    const { request } = await ask(A, phone); await accepted(A, phone, request); check.equal(await stateOf(A, phone), "on");
  }

  at("recovery drops it");
  {
    await A.ui.lock(); check.equal(await exists(file), true);
    await A.ui.recover(A.recovery, password);
    check.equal(await exists(file), false); await becomes(A, phone, "ready"); check.equal((await A.cli.status()).phoneUnlock, false);
  }

  at("files and logs");
  for (const secret of [...secrets, password, changed]) check.equal((await readFile(join(home, "logs", "events.jsonl"), "utf8")).includes(secret), false);
  const events = (await readFile(join(home, "logs", "events.jsonl"), "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line));
  check.ok(events.some(row => row.event === "remote_unlock" && row.fields.outcome === "allowed"));
  check.ok(events.some(row => row.event === "remote_unlock" && row.fields.outcome === "share"));
  check.equal((await readdir(home)).some(name => name.startsWith("remote-unlock")), false);
  await rest();

  at("erase drops it");
  {
    const E = await begin("erase"), mine = await pair(E); await enable(E, mine);
    const path = join(E.home, "remote-unlock.json"); await writeFile(`${path}.00000000-0000-4000-8000-000000000000.tmp`, "{}");
    const { challenge, word } = await E.ui.erase.preview(), operation = await E.ui.erase.start({ challenge, word, removeCopies: false });
    await until(async () => (await E.ui.erase.progress(operation.id)).state === "complete", "erased");
    check.equal((await readdir(E.home)).some(name => name.startsWith("remote-unlock")), false);
    const silent = wire.calls; await wait(150); check.equal(wire.calls, silent);
  }

  at("a change through sync drops it");
  {
    const folder = join(scratch, "folder"); await mkdir(folder);
    const P = await begin("sync-a"), Q = await start("sync-b");
    await P.ui.sync.setup(folder); await Q.ui.sync.join(folder, { password });
    const mine = await pair(Q); await enable(Q, mine); const path = join(Q.home, "remote-unlock.json"); check.equal(await exists(path), true);
    await P.ui.password.change(password, changed, changed); await P.ui.sync.now(); await Q.ui.sync.now();
    await until(async () => !await exists(path), "dropped"); await becomes(Q, mine, "ready");
  }

  at("the push");
  {
    const push = await startPush();
    try {
      const N = await begin("push", { pushOrigins: [push.origin] }), mine = await pair(N), sub = subscriber(), key = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
      await mine.send({ type: "push", endpoint: `${push.origin}/send/one`, p256dh: sub.p256dh, auth: sub.auth, key, at: 10 });
      await until(() => N.service.remote.phonesList[0]?.push, "subscription"); await enable(N, mine);
      const before = push.got.length, { request } = await ask(N, mine);
      const sent = await until(() => push.got[before], "push");
      check.deepEqual(JSON.parse(sub.decrypt(sent.body).toString()), { v: 1, computer: "Test PC", pair: mine.pairId });
      await wait(150); check.equal(push.got.length, before + 1);
      await deny(mine, request);
    } finally { await push.close(); }
  }

  await rest();
  at("recovery with an approval on its way");
  {
    const V = await begin("faults-recover"), mine = await pair(V); await enable(V, mine); V.asker = await V.as("synthetic-app", "app"); await V.ui.apps.allow("synthetic-app"); await V.asker.present();
    const { id } = await V.asker.permissions.request(), request = await mine.request("perm");
    let free; const held = V.service.serial(() => new Promise(done => { free = done; }));
    const recovered = V.ui.recover(V.recovery, changed); await wait(100);
    await mine.approve(request); await until(() => V.service.remote.mirrors.get(id)?.status === "deciding", "approval on its way");
    await wait(100); free(); await held;
    const result = await Promise.race([recovered, wait(8000).then(() => null)]); check.ok(result?.recovery, "recovery answered");
    check.equal(await exists(join(V.home, "remote-unlock.json")), false); await becomes(V, mine, "ready");
  }

  at("recovery when the file cannot be removed");
  {
    const V = await begin("faults-busy"), mine = await pair(V); await enable(V, mine);
    const files = V.service.remote.unlockFile, write = files.write; files.write = async () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); };
    let result; try { result = await V.ui.recover(V.recovery, changed); } finally { files.write = write; }
    check.ok(result.recovery); check.equal(await exists(join(V.home, "remote-unlock.json")), true);
    await becomes(V, mine, "ready");
    // What was left behind opens nothing, and goes the next time the vault opens.
    await V.ui.lock(); clock.time += 1000; await mine.drain(); mine.seen.length = 0; await V.cli.prompts.unlock("left behind");
    const left = await mine.asked(); await refused(V, mine, left, "stale"); await deny(mine, left);
    await V.ui.unlock(changed); await gone(join(V.home, "remote-unlock.json"));
  }

  at("a stopped service is silent");
  {
    let made = 0;
    const V = await begin("faults-stop", { fetch: (...args) => { made++; return spy(...args); } }), mine = await pair(V); await enable(V, mine);
    await V.ui.lock(); clock.time += 1000; await mine.drain(); mine.seen.length = 0;
    let free; wire.hold = new Promise(done => { free = done; }); const before = made;
    await V.cli.prompts.unlock("stopping"); await until(() => made > before, "a call in flight");
    const down = V.service.shutdown(); free(); wire.hold = null; await down; services.splice(services.indexOf(V.service), 1);
    const quiet = made; await wait(300); check.equal(made, quiet);
  }

  at("a vault key that is not this vault's");
  {
    // Both files are replaced by whoever can write in the home: their own key, their own phone, the right envelope version.
    const V = await begin("faults-key"), mine = await pair(V); await enable(V, mine);
    const entry = newEntry("login"); entry.title = "Known"; await V.ui.entries.save(entry, 0);
    const S = randomBytes(32), pairId = b64u(randomBytes(16)), keys = await deriveKeys(S);
    check.equal((await call("open", { body: { pairId, accessHash: await accessHashOf(keys.accessToken) } })).status, 201);
    const theirs = await phoneOn(pairId, S), bytes = randomBytes(32), key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    const jwk = theirs.auth.jwk, id = randomUUID();
    await V.ui.lock(); clock.time += 1000;
    const good = await V.service.remote.unlockFile.read(), sealed = await readFile(join(V.home, "remote.sealed"), "utf8");
    const phones = [{ id, pairId, secret: b64u(S), credentialId: theirs.auth.credentialId, jwk, signCount: 0, name: "Other", pairedAt: 1, lastSeen: 1, share: b64u(theirs.share), unlocks: true }];
    await writeFile(join(V.home, "remote.sealed"), JSON.stringify({ version: 1, sealed: await encryptJson(key, { phones }, "remote:phones") }));
    await V.service.remote.unlockFile.write({ envelope: good.envelope, phones: [{ id, pairId, token: keys.accessToken, u: b64u(await unlockKeyBytes(S)), credentialId: theirs.auth.credentialId, jwk, name: "Other", wrap: await wrapKey(theirs.share, pairId, theirs.auth.credentialId, bytes) }] });
    await V.cli.prompts.unlock("planted"); const request = await theirs.asked(), result = await theirs.unlock(request);
    check.equal(result.status, "rejected"); check.equal(result.reason, "stale"); check.equal(lockedNow(V), true);
    await deny(theirs, request); await writeFile(join(V.home, "remote.sealed"), sealed); await V.service.remote.unlockFile.write(good);
    { const { request } = await ask(V, mine); await accepted(V, mine, request); }
  }

  at("what was held outlives a relay failure");
  {
    const V = await begin("faults-held"), mine = await pair(V); await enable(V, mine);
    await ask(V, mine); await mine.send({ type: "unlock-off" }); await until(() => V.service.remote.held.get(mine.id)?.length === 1, "held");
    clock.time += 60000; wire.fail = "recv"; await V.ui.unlock(password); await wait(200); wire.fail = null;
    await until(() => V.service.remote.phonesList[0] && !V.service.remote.phonesList[0].share, "turned off"); check.equal(await stateOf(V, mine), "off");
  }

  await rest();
  at("a request shown before the lock");
  {
    const V = await begin("faults-before"), mine = await pair(V); await enable(V, mine); V.asker = await V.as("synthetic-app", "app"); await V.ui.apps.allow("synthetic-app"); await V.asker.present(); V.nova = await V.as("synthetic-other", "app"); await V.ui.apps.allow("synthetic-other"); await V.nova.present();
    const { id } = await V.asker.permissions.request(), shown = await mine.request("perm");
    // Opened again from the phone: the same request, word for word, so the card the phone has still answers it.
    await V.ui.lock(); await accepted(V, mine, await mine.asked());
    const again = await mine.request("perm"); check.equal(again.req, shown.req);
    await mine.approve(shown); check.equal((await mine.result(id)).status, "accepted");
    // Answered while the vault was locked: the answer is kept and counts once the computer opens it.
    const late = await V.nova.permissions.request(), card = await mine.request("perm");
    await V.ui.lock(); await mine.asked(); await mine.approve(card); await until(() => V.service.remote.held.get(mine.id)?.length === 1, "held");
    await V.ui.unlock(password); check.equal((await mine.result(late.id)).status, "accepted"); check.equal((await V.nova.prompts.wait(late.id)).state, "done");
  }

  at("a file left by a crash");
  {
    const V = await begin("faults-left"), mine = await pair(V), other = await pair(V, "Other phone"), path = join(V.home, "remote-unlock.json"); await enable(V, mine); await enable(V, other);
    const both = await readFile(path, "utf8");
    // The phone left the sealed record and the service ended before the file followed.
    await V.ui.remote.phoneUnlock(other.id); check.equal((await V.service.remote.unlockFile.read()).phones.length, 1);
    await V.ui.lock(); await writeFile(path, both); await V.ui.unlock(password);
    // The file is read once the repair ended: Windows does not replace a file that is being read, and reading it over and over here could keep the repair out.
    await until(() => !V.service.remote.loading, "the repair ended"); check.equal((await V.service.remote.unlockFile.read()).phones.length, 1);
    await V.ui.remote.phoneUnlock(mine.id); await V.ui.lock(); await writeFile(path, both); check.equal((await V.cli.status()).phoneUnlock, true);
    await V.ui.unlock(password); await gone(path); check.equal((await V.cli.status()).phoneUnlock, false);
    // A file that cannot be read keeps nobody from being turned on.
    await V.ui.remote.phoneUnlock(mine.id, password); await V.ui.remote.phoneUnlock(other.id, password); await V.ui.remote.phoneUnlock(other.id);
    await writeFile(path, '{"version":1,"data":"nothing"}'); await V.ui.remote.phoneUnlock(other.id, password);
    check.equal(await stateOf(V, other), "on"); check.equal(await stateOf(V, mine), "ready");
  }

  at("turning off that cannot be kept");
  {
    const V = await begin("faults-off"), mine = await pair(V); await enable(V, mine);
    const remote = V.service.remote, store = remote.writeStore; remote.writeStore = async () => { throw new Error("full"); };
    try { checks++; await assert.rejects(() => V.ui.remote.phoneUnlock(mine.id)); check.equal(await stateOf(V, mine), "on"); await mine.send({ type: "unlock-off" }); await wait(200); check.equal(await stateOf(V, mine), "on"); } finally { remote.writeStore = store; }
    await V.ui.remote.phoneUnlock(mine.id); check.equal(await stateOf(V, mine), "ready");
  }

  at("rejected on the computer during the answer");
  {
    const V = await begin("faults-dismiss"), mine = await pair(V); await enable(V, mine);
    const { ticket, request } = await ask(V, mine), deps = V.service.remote.unlocking.d, proven = deps.proven;
    deps.proven = async (...args) => { const kept = await proven(...args); V.service.prompts.dismiss(ticket.id); return kept; };
    try { await refused(V, mine, request, "replay"); } finally { deps.proven = proven; }
  }

  at("an answer after the idle time, before the lock is noticed");
  {
    const V = await begin("faults-idle"), mine = await pair(V); await enable(V, mine);
    const lifecycle = V.service.lifecycle, look = lifecycle.check; lifecycle.check = () => undefined;
    try {
      clock.time += IDLE + 1; check.equal(lockedNow(V), true); mine.seen.length = 0;
      V.service.prompts.ssh({ id: "synthetic-ssh", name: "OpenSSH" }, { entry: "", label: "" });
      const request = await mine.asked(); await accepted(V, mine, request);
      const counter = mine.auth.counter(); await until(() => V.service.remote.phonesList[0], "phones read"); check.equal(V.service.remote.phonesList[0].signCount, counter);
    } finally { lifecycle.check = look; }
  }

  at("an erase while the file is being written");
  {
    const V = await begin("faults-erase"), mine = await pair(V), other = await pair(V, "Other phone"); await enable(V, mine); await enable(V, other);
    const files = V.service.remote.unlockFile, protect = files.protect.bind(files); let writing, free; const reached = new Promise(done => { writing = done; }), gate = new Promise(done => { free = done; });
    files.protect = async plain => { const data = await protect(plain); writing(); await gate; return data; };
    await other.send({ type: "unlock-off" }); await reached;
    const { challenge, word } = await V.ui.erase.preview(), starting = V.ui.erase.start({ challenge, word, removeCopies: false });
    // The erase waits for the write in flight; it never lets it land after the wipe.
    await wait(1000); free(); const operation = await starting;
    const complete = async () => (await V.ui.erase.progress(operation.id)).state === "complete";
    for (let tries = 0; tries < 100 && !await complete(); tries++) await wait(100);
    check.equal(await complete(), true); await wait(300);
    check.equal((await readdir(V.home)).some(name => name.startsWith("remote")), false);
  }

  at("the ssh card that names no key is not part of a batch");
  {
    const V = await begin("faults-batch"), mine = await pair(V), sshApp = { id: "synthetic-ssh", name: "OpenSSH" }; V.asker = await V.as("synthetic-app", "app"); await V.ui.apps.allow("synthetic-app"); await V.asker.present();
    const open = V.service.prompts.ssh(sshApp, { entry: "", label: "" }), named = await V.asker.permissions.request();
    const cards = [await mine.request("ssh"), await mine.request("perm")];
    await mine.send({ type: "approval-batch", ids: cards.map(card => JSON.parse(card.req).id), ...mine.auth.get({ reqJson: BATCH_CHALLENGE_PREFIX + cards.map(card => card.req).join("\n") }) });
    const result = await mine.result(open.id); check.equal(result.status, "rejected"); check.equal(result.reason, "invalid");
    check.equal((await mine.result(named.id)).status, "accepted"); check.equal(V.service.prompts.asked.get(open.id).state, "pending");
  }

  await rest();
  at("the console");
  {
    const C = await begin("console"), previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL };
    process.env.VAULT_HOME = C.home; process.env.LC_ALL = "en";
    let link = null; const start_ = C.service.remote.pairStart.bind(C.service.remote);
    C.service.remote.pairStart = async (...args) => { const started = await start_(...args); link = started.link; return started; };
    /** One command in a fake terminal: the answers are what is typed at each prompt, in order. */
    const command = (args, answers = [], { tty = true, signal } = {}) => {
      const queue = [...answers], out = [], err = [], asked = [];
      const io = { isTTY: () => tty, ask: async label => { asked.push(label); if (!queue.length) throw Object.assign(new Error("unexpected prompt"), { code: "unexpected_prompt" }); return queue.shift(); }, write: text => out.push(text), error: text => err.push(text), out: text => out.push(text), err: text => err.push(text), ...signal ? { signal } : {} };
      return { out, err, asked, done: main(args, io) };
    };
    const ran = async (...args) => { const run = command(...args); return { ...run, code: await run.done }; };
    const scan = async name => { const { pairId, S } = parseLink(await until(() => link, "link")); link = null; const phone = await phoneOn(pairId, S); await phone.send({ type: "register", name, ...phone.auth.create({ pairId }) }); await phone.next(m => m.type === "paired", "paired"); return phone; };
    try {
      const pairing = command(["phones", "pair"], [password, "y"]), mine = await scan("Console phone");
      await until(() => pairing.out.some(line => line.startsWith("On the phone, turn on")), "asked for the phone");
      await mine.send({ type: "unlock-key", share: b64u(mine.share) });
      check.equal(await pairing.done, 0); check.equal(pairing.asked.length, 2); check.match(pairing.out.at(-1), /can now unlock Vault\.$/);
      mine.id = (await C.ui.remote.phones())[0].id;
      check.match((await ran(["phones"])).out[0], /\| unlocks Vault$/);
      let run = await ran(["phones", "unlock", mine.id, "off"]); check.equal(run.code, 0); check.equal(run.asked.length, 0); check.match((await ran(["phones"])).out[0], /\| unlock waits to be turned on$/);
      run = await ran(["phones", "unlock", mine.id], [], { tty: false }); check.equal(run.code, 1); check.match(run.err[0], /terminal/);
      run = await ran(["phones", "unlock", mine.id], ["Synthetic wrong master password"]); check.equal(run.code, 1); check.match(run.err[0], /master password is wrong/); clock.time += 60000;
      run = await ran(["phones", "unlock", mine.id], [password]); check.equal(run.code, 0); check.equal(await stateOf(C, mine), "on");
      await mine.send({ type: "unlock-off" }); await becomes(C, mine, "off");
      run = await ran(["phones", "unlock", mine.id], [password]); check.equal(run.code, 1); check.match(run.err[0], /has not set up unlocking/);
      await enable(C, mine);
      check.equal((await ran(["phones", "unlock", "00000000-0000-4000-8000-000000000000"], [password])).code, 1);
      check.equal((await ran(["phones", "unlock", mine.id, "on"])).code, 2);

      // A call without a terminal, which could not be answered before, waits for the phone.
      await C.ui.lock(); clock.time += 1000; await mine.drain(); mine.seen.length = 0;
      const listing = command(["keys"], [], { tty: false }); await accepted(C, mine, await mine.asked());
      check.equal(await listing.done, 0); check.match(listing.err[0], /Approve it on the paired phone/); check.equal(listing.asked.length, 0);
      const env = newEntry("env"); env.title = "Sprout"; env.fields = [{ id: "API_URL", name: "", value: "https://api.example", secret: true }]; await C.ui.entries.save(env, 0);
      // The person allows the agent once, as for any app: its command waits for that, then asks for its run.
      await mine.drain(); mine.seen.length = 0;
      const first = command(["run", "--project", "Sprout", "--", process.execPath, "-v"], [], { tty: false });
      await until(async () => (await C.ui.prompts.list(true)).some(prompt => prompt.kind === "app" && prompt.app.id === "agent"), "the card of a new agent");
      await C.ui.apps.allow("agent"); await mine.approve(await mine.request("run")); check.equal(await first.done, 0); check.match(first.err[0], /^Waiting for Vault to allow Agent\.$/);
      await C.ui.lock(); clock.time += 1000; await mine.drain(); mine.seen.length = 0;
      const running = command(["run", "--project", "Sprout", "--", process.execPath, "-v"], [], { tty: false }); await accepted(C, mine, await mine.asked());
      await mine.approve(await mine.request("run")); check.equal(await running.done, 0); check.equal(running.asked.length, 0);
      // A person in a terminal still types the password there.
      await C.ui.lock(); const typed = await ran(["keys"], [password]); check.equal(typed.code, 0); check.equal(typed.asked.length, 1);

      // Ctrl+C ends only the unlock step: the pairing stays.
      const stop = new AbortController(), second = command(["phones", "pair"], [password, "y"], { signal: stop.signal }); await scan("Second console phone");
      await until(() => second.out.some(line => line.startsWith("On the phone, turn on")), "asked again"); stop.abort();
      check.equal(await second.done, 0); check.match(second.out.at(-1), /Unlock was not turned on/); check.equal((await C.ui.remote.phones()).length, 2);
      const third = command(["phones", "pair"], [password, "n"]); await scan("Third console phone"); check.equal(await third.done, 0); check.equal(third.asked.length, 2);
    } finally {
      for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }

  at("the vault stays open as after vault unlock");
  for (const lockWithLastApp of [true, false]) {
    const L = await begin(`last-${lockWithLastApp}`), mine = await pair(L); await enable(L, mine);
    L.service.lifecycle.lockWithLastApp = lockWithLastApp;
    const after = async how => {
      // Nobody is present: what waits is the ssh card alone.
      await L.ui.lock(); for (const api of clients.splice(0)) await api.close().catch(() => undefined);
      check.equal(L.service.lifecycle.presences.size, 0);
      if (how === "phone") { clock.time += 1000; mine.seen.length = 0; L.service.prompts.ssh(sshApp, { entry: "", label: "" }); await accepted(L, mine, await mine.asked()); L.service.lifecycle.check(); check.equal(lockedNow(L), false); clock.time += IDLE + 1; L.service.lifecycle.check(); check.equal(lockedNow(L), true); }
      // A program waits, is answered and goes.
      const person = await L.as("vault-cli"); L.ui = await L.as("vault-app"); await L.ui.lock(); await L.ui.close();
      clock.time += 1000; mine.seen.length = 0; await mine.drain(); mine.seen.length = 0;
      if (how === "phone") { const ticket = await person.prompts.unlock("vault keys"); await accepted(L, mine, await mine.asked()); check.equal((await person.prompts.wait(ticket.id)).state, "done"); }
      else await person.unlock(password);
      check.equal(lockedNow(L), false); L.service.lifecycle.check(); check.equal(lockedNow(L), false);
      await person.close();
      const closed = lockedNow(L); L.ui = await L.as("vault-app"); L.cli = await L.as("vault-cli");
      return closed;
    };
    const typed = await after("password"), phoned = await after("phone");
    check.equal(phoned, typed); check.equal(phoned, lockWithLastApp);
  }
  console.log(`Vault remote unlock tests passed (${checks} checks).`);
} catch (error) {
  // Only static locations and a stage name reach the output.
  console.error(`Vault remote unlock test failed at ${stage}: ${error?.name === "AssertionError" ? "assertion" : error?.code ?? error?.message ?? "error"}`);
  console.error(String(error?.stack).split("\n").filter(line => /remote-unlock\.test\.mjs:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  await Promise.all(clients.map(api => api.close().catch(() => undefined))); await Promise.all(services.map(service => service.shutdown().catch(() => undefined)));
  await relay.close(); await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
}
