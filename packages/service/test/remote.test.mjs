import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { encryptJson, newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { parseRequest, KIND_IDS } from "../../../remote/web/core.js";
import { describe, remoteOrigin } from "../src/remote.ts";
import { authenticator } from "./phone-fixture.mjs";
import { startRelay } from "../../../remote/relay/mock.mjs";
import { readVapid, startPush, subscriber } from "../../../remote/test/push-fake.mjs";
import { b64u, unb64u, utf8 } from "../src/protocol/b64u.js";
import { deriveKeys, seal, unseal } from "../src/protocol/envelope.js";
import { BATCH_CHALLENGE_PREFIX, PAIR_CHALLENGE_PREFIX } from "../src/protocol/labels.js";
import { CODE_TTL_MS, slotIdentity, splitCode, normalizeCode } from "../src/protocol/code.js";
import * as spake2 from "../src/protocol/spake2.js";
// The card that unlocks and connects names no key: a phone is shown the program and no target (it is mirrored only while the vault is open, as every request here).
assert.deepEqual(describe({ id: "x", kind: "ssh", app: { id: "ssh-a", name: "ssh" }, createdAt: "", expiresAt: "", summary: { entry: "", label: "" } }, "PC"), { kind: "ssh", action: "SSH", detail: "ssh", fields: { app: "ssh", computer: "PC" } });
assert.equal(describe({ id: "x", kind: "ssh", app: { id: "ssh-a", name: "ssh" }, createdAt: "", expiresAt: "", summary: { entry: "e", label: "deploy@host" } }, "PC")?.kind, "ssh");

// Phone approval, end to end through the relay mock: the real service, a software authenticator (P-256, CBOR attestation and assertion), a fake clock and a temporary home.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-remote-")), clients = [], services = [];
const password = randomBytes(30).toString("base64");
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok", "match", "notEqual", "throws", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (probe, what = "condition") => { for (let tries = 0; tries < 400; tries++) { const value = await probe(); if (value) return value; await wait(10); } throw new Error(`timeout: ${what}`); };
const sha = x => createHash("sha256").update(x).digest();
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const relay = await startRelay({ port: 0, limits: { rateMax: 1000 } }), ORIGIN = relay.url, RP = "localhost", RELAY = `${ORIGIN}/api/relay.php`;
const clock = { time: 1_700_000_000_000 }, IDLE = 3_600_000;
// Every body the service sends to the relay, and hooks the tests use to act in the middle of a poll: `onRecv` once a receive brings messages (that `onRecvWhen` accepts),
// `after` once a call of an operation returns, `fail` to answer a call with an error, `inject` to add bodies to the next receive on a slot.
const wire = { sent: [], recvs: 0, onRecv: null, onRecvWhen: null, after: null, fail: null, inject: null };
const json503 = () => new Response(JSON.stringify({ error: { code: "unavailable" } }), { status: 503, headers: { "content-type": "application/json" } });
const spy = async (url, init = {}) => {
  const op = new URL(url).searchParams.get("op"), pairId = new URL(url).searchParams.get("pairId") ?? (init.body ? JSON.parse(init.body).pairId : null);
  if (op === "recv") wire.recvs++;
  if (init.body) wire.sent.push({ op, body: JSON.parse(init.body) });
  if (wire.fail?.(op, pairId)) return json503();
  let response = await fetch(url, init);
  if (op === "recv" && wire.inject && wire.inject.pairId === pairId && response.ok) {
    const { bodies } = wire.inject; wire.inject = null; const json = await response.json();
    json.messages.push(...bodies.map((body, index) => ({ id: `injected-${index}`, at: clock.time, body })));
    response = new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (op === "recv" && wire.onRecv) { const copy = response.clone(), json = await copy.json(); if (json.messages?.length && (!wire.onRecvWhen || wire.onRecvWhen(json.messages, pairId))) { const hook = wire.onRecv; wire.onRecv = null; wire.onRecvWhen = null; await hook(json.messages); } }
  if (wire.after?.op === op) { const { run } = wire.after; wire.after = null; await run(); }
  return response;
};
// What the service writes to its debug log, which is never the event log.
const debugs = [];
const call = async (op, { method = "POST", body, query = "", token } = {}) => { const r = await fetch(`${RELAY}?op=${op}${query}`, { method, headers: { "content-type": "application/json", ...token ? { "X-Relay-Token": token } : {} }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };

async function begin(name, options = {}) {
  const home = join(scratch, name), service = await startService({ home, now: () => clock.time, idleMs: IDLE, presenceMs: 1e12, prompts: { waitMs: 5 }, remote: { origin: ORIGIN, pollMs: 15, pingMs: 1e9, fetch: spy, computer: "Test PC", debug: (event, fields) => debugs.push({ event, ...fields }) }, ...options }); services.push(service);
  const as = async (id, kind = "cosmic", name = `Synthetic ${id}`) => { const api = await connect({ home, app: { id, name, kind }, tokens: tokens() }); clients.push(api); return api; };
  const ui = await as("vault-app"), cli = await as("vault-cli"), agent = await as("synthetic-agent", "agent"), lyra = await as("lyra");
  await ui.apps.allow("synthetic-agent"); await ui.apps.allow("lyra"); await ui.create(password);
  return { home, service, as, ui, cli, agent, lyra };
}

// The software authenticator of a phone, on the relay mock's origin.
const makeAuth = () => authenticator(ORIGIN, RP);

// ---- the phone ----
async function phoneOn(pairId, S, auth = makeAuth()) {
  const keys = await deriveKeys(S), ctx = { pairId, encKey: keys.encKey }, seen = [];
  const phone = {
    pairId, S, auth, seen, keys,
    send: async msg => (await call("send", { token: keys.accessToken, body: { pairId, to: "vault", body: await seal(ctx, "vault", msg) } })).status,
    sendRaw: body => call("send", { token: keys.accessToken, body: { pairId, to: "vault", body } }),
    async drain() { const r = await call("recv", { method: "GET", token: keys.accessToken, query: `&pairId=${pairId}&to=phone` }); if (r.status !== 200) return null; for (const m of r.json.messages) { try { seen.push(await unseal(ctx, "phone", m.body)); } catch { /* not for this phone */ } } return seen; },
    async next(match, what) { return until(async () => { await phone.drain(); const at = seen.findIndex(match); return at >= 0 ? seen.splice(at, 1)[0] : null; }, what); },
    request: kind => phone.next(m => m.type === "request" && JSON.parse(m.req).kind === kind, `request ${kind}`),
    requestFor: id => phone.next(m => m.type === "request" && JSON.parse(m.req).id === id, `request ${id}`),
    deny: id => phone.send({ type: "deny", id }),
    result: id => phone.next(m => m.type === "result" && m.id === id, `result ${id}`),
    approve: (req, options = {}) => phone.send({ type: "approval", id: JSON.parse(req.req ?? req).id, ...auth.get({ reqJson: req.req ?? req, ...options }) }),
    register: (extra = {}, name = "Test phone") => phone.send({ type: "register", name, ...auth.create({ pairId, ...extra }) }),
  };
  return phone;
}
const parseLink = link => { const m = /^http:\/\/localhost:\d+\/#p=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(link); assert.ok(m, "link format"); return { pairId: m[1], S: unb64u(m[2]) }; };
async function pairQr(ui, name = "Test phone") {
  const start = await ui.remote.pairStart(), { pairId, S } = parseLink(start.link), phone = await phoneOn(pairId, S);
  check.equal(await phone.register({}, name), 200); await until(async () => (await ui.remote.pairWait(start.id)).state === "paired", "paired");
  check.equal((await phone.next(m => m.type === "paired", "paired msg")).name, "Test PC"); return { phone, start };
}
async function pairCode(ui, mutate = code => code) {
  const start = await ui.remote.pairStart(), code = normalizeCode(start.code), { slot, password: secret } = splitCode(code), id = await slotIdentity(slot), typed = mutate(secret);
  const take = async () => (await call("recv", { method: "GET", token: id.accessToken, query: `&pairId=${id.pairId}&to=phone` })).json?.messages ?? [];
  const mine = await spake2.start("phone", typed);
  check.equal((await call("send", { token: id.accessToken, body: { pairId: id.pairId, to: "vault", body: { type: "pake", msg: b64u(mine.share) } } })).status, 200);
  const x = await until(async () => (await take()).map(m => m.body).find(b => b.type === "pake"), "pake");
  const done = await spake2.finish(mine, unb64u(x.msg));
  await call("send", { token: id.accessToken, body: { pairId: id.pairId, to: "vault", body: { type: "confirm", mac: b64u(done.confirm) } } });
  return { start, id, take, done };
}

try {
  stage = "qr pairing";
  const A = await begin("a", {}), { ui, agent, lyra, cli, service } = A;
  const first = await pairQr(ui, "Alex's phone");
  check.deepEqual(Object.keys(first.start).sort(), ["code", "computer", "expiresAt", "id", "link"]);
  check.match(first.start.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/); check.equal(first.start.computer, "Test PC"); check.equal(first.start.expiresAt, new Date(clock.time + CODE_TTL_MS).toISOString());
  check.deepEqual((await ui.remote.pairWait(first.start.id)).phone, "Alex's phone");
  const listed = await ui.remote.phones(); check.equal(listed.length, 1); check.deepEqual(Object.keys(listed[0]).sort(), ["family", "id", "lastSeen", "name", "pairedAt", "unlock"]); check.equal(listed[0].family, "phone"); check.equal(listed[0].unlock, "off"); check.equal(listed[0].name, "Alex's phone");
  // Only the app lists and pairs; nothing the relay holds is a secret.
  await assert.rejects(() => agent.remote.phones(), VaultClientError); await assert.rejects(() => cli.remote.pairStart(), VaultClientError);
  const sealedText = await readFile(join(A.home, "remote.sealed"), "latin1");
  for (const secret of [b64u(first.phone.S), first.phone.pairId, first.phone.auth.credentialId, "Alex's phone", "jwk", "signCount"]) check.equal(sealedText.includes(secret), false);

  stage = "registration refusals";
  {
    const start = await ui.remote.pairStart(), { pairId, S } = parseLink(start.link), phone = await phoneOn(pairId, S);
    const refused = async (extra, reason) => { await phone.register(extra); check.equal((await phone.next(m => m.type === "pair-failed", reason)).reason, reason); check.equal((await ui.remote.pairWait(start.id)).state, "pending"); };
    await refused({ origin: "http://localhost:1" }, "client-data"); await refused({ challenge: b64u(sha("other")) }, "client-data"); await refused({ rpId: "evil.example" }, "auth-data");
    await refused({ flags: 0x41 }, "auth-data"); await refused({ flags: 0x05 }, "auth-data"); await refused({ alg: -257 }, "key");
    await phone.send({ type: "register", name: "x", ...phone.auth.create({ pairId }), credentialId: b64u(randomBytes(16)) }); check.equal((await phone.next(m => m.type === "pair-failed", "credential")).reason, "credential");
    await phone.register({}, "Second"); await until(async () => (await ui.remote.pairWait(start.id)).state === "paired", "paired");
    // One registration per pairing: a second one is ignored.
    await phone.register({}, "Third"); await wait(80); check.equal((await ui.remote.phones()).length, 2);
    await ui.remote.phoneRemove((await ui.remote.phones()).find(p => p.name === "Second").id);
  }

  stage = "code pairing";
  {
    const { start, id, done } = await pairCode(ui);
    const confirm = await until(async () => { const rows = await (await call("recv", { method: "GET", token: id.accessToken, query: `&pairId=${id.pairId}&to=phone` })).json?.messages ?? []; return rows.map(r => r.body).find(b => b.type === "confirm"); }, "vault confirm");
    check.equal(done.check(unb64u(confirm.mac)), true);
    const mainId = b64u(sha(utf8(`vault-remote-v1 main|${b64u(done.secret)}`)).subarray(0, 16)), phone = await phoneOn(mainId, new Uint8Array(done.secret));
    check.equal(await phone.register({}, "Code phone"), 200); await until(async () => (await ui.remote.pairWait(start.id)).state === "paired", "code paired");
    check.equal((await ui.remote.phones()).some(p => p.name === "Code phone"), true);
    // The code slot is closed once the phone is paired.
    check.equal(await until(async () => (await call("recv", { method: "GET", token: id.accessToken, query: `&pairId=${id.pairId}&to=phone` })).status === 401, "code slot closed"), true);
    await ui.remote.phoneRemove((await ui.remote.phones()).find(p => p.name === "Code phone").id);
  }

  stage = "a wrong code burns the slot";
  {
    const bad = await pairCode(ui, secret => `${secret.slice(0, 7)}${secret[7] === "0" ? "1" : "0"}`);
    check.equal((await until(async () => { const s = await ui.remote.pairWait(bad.start.id); return s.state !== "pending" ? s : null; }, "failed")).state, "failed");
    check.equal(await until(async () => (await call("recv", { method: "GET", token: bad.id.accessToken, query: `&pairId=${bad.id.pairId}&to=phone` })).status === 401, "burned slot closed"), true);
    // The right code no longer works on that slot.
    check.equal((await call("send", { token: bad.id.accessToken, body: { pairId: bad.id.pairId, to: "vault", body: { type: "pake", msg: "AA" } } })).status, 401);
  }

  stage = "an expired code";
  {
    const start = await ui.remote.pairStart(); check.equal((await ui.remote.pairWait(start.id)).state, "pending");
    clock.time += CODE_TTL_MS + 1; check.equal((await ui.remote.pairWait(start.id)).state, "expired");
    const id = await slotIdentity(splitCode(normalizeCode(start.code)).slot); check.equal((await call("recv", { method: "GET", token: id.accessToken, query: `&pairId=${id.pairId}&to=phone` })).status, 401);
    const { pairId } = parseLink(start.link); check.equal((await call("recv", { method: "GET", token: (await deriveKeys(parseLink(start.link).S)).accessToken, query: `&pairId=${pairId}&to=phone` })).status, 401);
    await assert.rejects(() => ui.remote.pairWait("00000000-0000-4000-8000-000000000000"), VaultClientError);
    const cancelled = await ui.remote.pairStart(); await ui.remote.pairCancel(cancelled.id); await assert.rejects(() => ui.remote.pairWait(cancelled.id), VaultClientError);
  }

  stage = "mirrored kinds";
  const phone = first.phone;
  const env = newEntry("env"); env.title = "Sprout"; env.fields = [{ id: "API_URL", name: "", value: "https://api.example", secret: true }]; await ui.entries.save(env, 0);
  // run: mirrored with its fields, approved from the phone, and the run completes.
  const ran = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-e", "console.log(1)"], [process.execPath, "-v"]], env: {} });
  const runReq = await phone.request("run"), run = JSON.parse(runReq.req);
  check.equal(run.id, ran.id); check.equal(run.action, "Run 2 commands"); check.equal(run.fields.project, "Sprout"); check.equal(run.fields.agent, "synthetic-agent"); check.equal(run.fields.commands.length, 2); check.equal(run.fields.computer, "Test PC");
  check.equal(run.expiresAt, Date.parse((await ui.runs.list()).find(r => r.id === ran.id).expiresAt));
  check.equal(await phone.approve(runReq), 200); check.equal((await phone.result(ran.id)).status, "accepted");
  check.equal((await until(async () => { const p = await agent.runs.get(ran.id); return ["done", "failed"].includes(p.status) ? p : null; }, "run done")).status, "done");
  // The phone approval did not set the desktop proof grace.
  check.equal((await ui.status()).proofValid, false);
  // ssh: a signing request waiting in the queue is granted.
  const sshApp = { id: "synthetic-ssh", name: "OpenSSH" }, sshTicket = service.prompts.ssh(sshApp, { entry: randomBytes(8).toString("hex"), label: "deploy@host" });
  const sshReq = await phone.request("ssh"); check.equal(JSON.parse(sshReq.req).fields.target, "deploy@host");
  check.equal(await phone.approve(sshReq), 200); check.equal((await phone.result(sshTicket.id)).status, "accepted"); check.equal(service.prompts.asked.get(sshTicket.id).state, "done");
  // key: an app asks to use an API key; the phone allows it and the read works.
  const apiKey = newEntry("apikey"); apiKey.title = "Phone key"; for (const field of apiKey.fields) field.value = ({ key: "k".repeat(24), apps: "lyra" })[field.id]; await ui.entries.save(apiKey, 0);
  await assert.rejects(() => lyra.keys.read(apiKey.id), error => error.code === "key_approval_required");
  const keyReq = await phone.request("key"); check.equal(JSON.parse(keyReq.req).fields.key, "Phone key"); check.equal(await phone.approve(keyReq), 200); check.equal((await phone.result(JSON.parse(keyReq.req).id)).status, "accepted");
  check.equal(typeof (await lyra.keys.read(apiKey.id)).key, "string");
  // perm: the import permission.
  const asker = await A.as("synthetic-app", "app"); await ui.apps.allow("synthetic-app"); await asker.present();
  const permTicket = await asker.permissions.request(), permReq = await phone.request("perm"); check.equal(JSON.parse(permReq.req).id, permTicket.id); check.equal(JSON.parse(permReq.req).fields.app, "Synthetic synthetic-app");
  check.equal(await phone.approve(permReq), 200); check.equal((await phone.result(permTicket.id)).status, "accepted"); check.ok((await asker.apps.self()).permissions.includes("import"));
  // app: an app never allowed asks for something; the phone allows it and the same call goes through.
  const stranger = await A.as("synthetic-stranger", "app"), strangers = stranger.entries.list(), appReq = await phone.request("app"), app = JSON.parse(appReq.req);
  check.equal(app.action, "Allow Synthetic synthetic-stranger"); check.deepEqual(app.fields, { app: "Synthetic synthetic-stranger", reads: "app", computer: "Test PC" });
  check.equal(await phone.approve(appReq), 200); check.equal((await phone.result(app.id)).status, "accepted"); check.ok(Array.isArray(await strangers));
  check.equal(service.apps.list().find(row => row.id === "synthetic-stranger").status, "granted");
  // A page from before app cards still sees the id and signs exactly what it received.
  const longest = await A.as("long-app", "app", "x".repeat(120)), resumed = longest.entries.list(), message = await phone.request("app");
  const index = KIND_IDS.indexOf("app"); KIND_IDS.splice(index, 1);
  try {
    const old = parseRequest(message.req, "Test PC");
    check.equal(old.kind, "generic"); check.ok(old.sub.includes("long-app")); check.ok(old.sub.includes("x".repeat(120)));
    check.equal(await phone.approve({ ...message, req: old.raw }), 200);
    check.equal((await phone.result(old.id)).status, "accepted"); check.ok(Array.isArray(await resumed));
  } finally { KIND_IDS.splice(index, 0, "app"); }
  // mk and sign: a signing key is made, then a file is signed.
  const made = await agent.signing.create("Phone signing"), mkReq = await phone.request("mk"); check.deepEqual(JSON.parse(mkReq.req).fields, { caller: "synthetic-agent", label: "Phone signing", computer: "Test PC" });
  check.equal(await phone.approve(mkReq), 200); check.equal((await phone.result(made.id)).status, "accepted"); check.equal((await agent.signing.wait(made.id)).state, "done");
  const signed = await agent.signing.sign("Phone signing", "Release 1", Buffer.from("bytes").toString("base64")), signReq = await phone.request("sign");
  check.equal(JSON.parse(signReq.req).fields.label, "Release 1"); check.match(JSON.parse(signReq.req).fields.sha256, /./);
  check.equal(await phone.approve(signReq), 200); check.equal((await phone.result(signed.id)).status, "accepted"); const signedWait = await agent.signing.wait(signed.id); check.equal(signedWait.state, "done"); check.equal(typeof signedWait.result, "string");
  // passkey: the bridge asks for a new passkey and the phone answers it.
  const bridge = cli, passkeyAsk = await bridge.passkeys.create({ rpId: "example.com", rpName: "Example", userId: b64u(Buffer.from("user-1")), userName: "alex.rivera", displayName: "Alex", exclude: [] });
  const pkReq = await phone.request("passkey"), pk = JSON.parse(pkReq.req); check.equal(pk.action, "Use a passkey"); check.equal(pk.fields.passkey, "create"); check.equal(pk.fields.site, "example.com"); check.equal(pk.fields.account, "alex.rivera");
  check.equal(await phone.approve(pkReq), 200); check.equal((await phone.result(passkeyAsk.id)).status, "accepted"); check.equal((await bridge.passkeys.wait(passkeyAsk.id)).state, "done");
  // Not mirrored: unlock and pick stay on the computer.
  await cli.lock(); stage = "unlock lyra"; const unlockAsk = await lyra.prompts.unlock(); stage = "cli unlock"; await cli.unlock(password); stage = "mirrored kinds"; await wait(150); await phone.drain(); check.equal(phone.seen.some(m => m.type === "request" && JSON.parse(m.req).id === unlockAsk.id), false);

  stage = "relay bodies are ciphertext";
  {
    // Every request above went through the relay sealed: the bodies decrypt to the requests, and none holds their text.
    const onPhoneSlot = wire.sent.filter(row => row.op === "send" && row.body.pairId === phone.pairId), kinds = [];
    for (const row of onPhoneSlot) {
      check.deepEqual(Object.keys(row.body.body).sort(), ["ct", "iv", "v"]);
      const text = JSON.stringify(row.body); for (const plain of ["Test PC", "Sprout", "synthetic-agent", "deploy@host", "Phone key", "Phone signing", "Release 1", "alex.rivera", "example.com", "request"]) check.equal(text.includes(plain), false, plain);
      const message = await unseal({ pairId: phone.pairId, encKey: phone.keys.encKey }, "phone", row.body.body); if (message.type === "request") kinds.push(JSON.parse(message.req).kind);
    }
    for (const kind of ["run", "ssh", "key", "perm", "app", "mk", "sign", "passkey"]) check.equal(kinds.includes(kind), true, kind);
  }

  stage = "deny";
  const denied = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }), denyReq = await phone.request("run");
  check.equal(await phone.send({ type: "deny", id: JSON.parse(denyReq.req).id }), 200); check.equal((await phone.result(denied.id)).status, "denied");
  check.equal((await until(async () => { const p = await agent.runs.get(denied.id); return p.status === "rejected" ? p : null; }, "rejected")).status, "rejected");
  check.equal(await phone.send({ type: "deny", id: denied.id }), 200); check.equal((await phone.result(denied.id)).reason, "replay");

  stage = "approve all: one assertion for a list";
  {
    const batch = (reqs, options = {}) => phone.send({ type: "approval-batch", ids: reqs.map(req => JSON.parse(req.req).id), ...phone.auth.get({ reqJson: BATCH_CHALLENGE_PREFIX + reqs.map(req => req.req).join("\n"), ...options }) });
    const idOf = req => JSON.parse(req.req).id, state = id => service.prompts.asked.get(id)?.state;
    // Two signing keys and an API key, answered by one assertion, each by the core of its own kind.
    const mkA = await agent.signing.create("Batch A"), mkB = await agent.signing.create("Batch B");
    const second = newEntry("apikey"); second.title = "Batch key"; for (const field of second.fields) field.value = ({ key: "b".repeat(24), apps: "lyra" })[field.id]; await ui.entries.save(second, 0);
    await assert.rejects(() => lyra.keys.read(second.id), error => error.code === "key_approval_required");
    const reqA = await phone.requestFor(mkA.id), reqB = await phone.requestFor(mkB.id), reqKey = await phone.request("key");
    const run = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }), reqRun = await phone.requestFor(run.id);
    // A list the phone did not sign in this order is refused whole, request by request.
    check.equal(await batch([reqB, reqA, reqKey], { challenge: b64u(sha(BATCH_CHALLENGE_PREFIX + [reqA, reqB, reqKey].map(req => req.req).join("\n"))) }), 200);
    for (const req of [reqA, reqB, reqKey]) check.equal((await phone.result(idOf(req))).reason, "client-data");
    check.deepEqual([state(mkA.id), state(mkB.id)], ["pending", "pending"]);
    // A single request's assertion does not stand for a list either.
    check.equal(await phone.send({ type: "approval-batch", ids: [idOf(reqA), idOf(reqB)], ...phone.auth.get({ reqJson: reqA.req }) }), 200);
    for (const req of [reqA, reqB]) check.equal((await phone.result(idOf(req))).reason, "client-data");
    // A run goes with the rest, its commands being on that list in full; one whose project is missing is refused on its own and says so to the phone.
    const lost = await agent.runs.submit({ project: "Nowhere", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }), reqLost = await phone.requestFor(lost.id);
    check.equal(JSON.parse(reqLost.req).fields.apart, "1"); check.equal(JSON.parse(reqRun.req).fields.apart, undefined);
    check.equal(await batch([reqA, reqRun, reqB, reqKey, reqLost]), 200);
    check.equal((await phone.result(idOf(reqLost))).reason, "invalid"); for (const req of [reqA, reqRun, reqB, reqKey]) check.equal((await phone.result(idOf(req))).status, "accepted");
    check.deepEqual([state(mkA.id), state(mkB.id)], ["done", "done"]); check.notEqual((await agent.runs.get(run.id)).status, "pending"); check.equal((await agent.runs.get(lost.id)).status, "pending");
    check.equal(typeof (await lyra.keys.read(second.id)).key, "string");
    // The same message again: every request already answered says so, and nothing is approved twice.
    check.equal(await batch([reqA, reqB, reqKey], { counter: 0 }), 200); for (const req of [reqA, reqB, reqKey]) check.equal((await phone.result(idOf(req))).reason, "replay");
    // Fewer than two, an id twice and an unknown id are not batches.
    const lone = await agent.signing.create("Batch C"), reqC = await phone.requestFor(lone.id);
    check.equal(await phone.send({ type: "approval-batch", ids: [idOf(reqC)], ...phone.auth.get({ reqJson: BATCH_CHALLENGE_PREFIX + reqC.req }) }), 200);
    check.equal(await phone.send({ type: "approval-batch", ids: [idOf(reqC), idOf(reqC)], ...phone.auth.get({ reqJson: BATCH_CHALLENGE_PREFIX + reqC.req + "\n" + reqC.req }) }), 200);
    check.equal(await phone.send({ type: "approval-batch", ids: [idOf(reqC), randomBytes(16).toString("hex")], ...phone.auth.get({ reqJson: "{}" }) }), 200);
    await wait(150); check.equal(state(lone.id), "pending");
    check.equal(await phone.approve(reqC), 200); check.equal((await phone.result(lone.id)).status, "accepted");
    await ui.prompts.dismiss(lost.id);
  }

  stage = "every rejection reason";
  {
    const submit = () => agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} });
    const t = await submit(), req = await phone.request("run"), pending = async () => (await agent.runs.get(t.id)).status === "pending";
    const answered = async (options, reason) => { check.equal(await phone.approve(req, options), 200); check.equal((await phone.result(t.id)).reason, reason); check.equal(await pending(), true); };
    check.equal(await phone.send({ type: "approval", id: randomBytes(16).toString("hex"), ...phone.auth.get({ reqJson: req.req }) }), 200);
    check.equal((await phone.next(m => m.type === "result" && m.reason === "unknown", "unknown")).status, "rejected");
    await answered({ credentialId: b64u(randomBytes(16)) }, "credential");
    await answered({ challenge: b64u(sha("other")) }, "client-data"); await answered({ origin: "https://evil.example" }, "client-data");
    await answered({ rpId: "evil.example" }, "auth-data"); await answered({ flags: 0x01 }, "auth-data");
    await answered({ key: createPrivateKey(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" })) }, "signature");
    await answered({ counter: 1 }, "counter");
    check.equal(await phone.approve(req, { counter: 100 }), 200); check.equal((await phone.result(t.id)).status, "accepted");
    check.equal(await phone.approve(req, { counter: 101 }), 200); check.equal((await phone.result(t.id)).reason, "replay");
    // expired: the clock passes the request's own expiry before the phone answers.
    const late = await submit(), lateReq = await phone.request("run"); clock.time += 16 * 60000;
    check.equal(await phone.approve(lateReq, { counter: 102 }), 200); const lateResult = await phone.result(late.id); check.equal(lateResult.reason, "expired");
  }
  const awake = async () => { try { service.vault.memory.get(service.vault.memory.ticket()); if (!service.vault.memory.closed) return; } catch {} service.lifecycle.check(); await cli.unlock(password); };
  const quick = (commands = [[process.execPath, "-v"]]) => agent.runs.submit({ project: "Sprout", cwd: scratch, commands, env: {} });

  stage = "what the phone signs is whole";
  {
    await awake();
    // A command longer than any display limit reaches the phone whole, its end included.
    const tail = `${"x".repeat(1000)} --and-then-this`, long = await quick([[process.execPath, "-e", tail]]), longReq = JSON.parse((await phone.requestFor(long.id)).req);
    check.equal(longReq.fields.commands[0], [process.execPath, "-e", tail].map(arg => /[\s"]/.test(arg) ? `"${arg.replace(/"/g, "\\\"")}"` : arg).join(" ")); check.equal(longReq.fields.commands[0].endsWith(' --and-then-this"'), true); check.equal(longReq.fields.folder, scratch);
    await ui.runs.reject(long.id); await phone.result(long.id);
    // A request that cannot go whole in one relay message stays on the computer: no phone is shown it, and an answer to it is unknown.
    const big = await quick([[process.execPath, "-e", "a".repeat(6000), "b".repeat(6000), "c".repeat(6000)]]), after = await quick();
    await phone.requestFor(after.id); await phone.drain();
    check.equal(phone.seen.some(m => m.type === "request" && JSON.parse(m.req).id === big.id), false);
    check.equal(await phone.send({ type: "approval", id: big.id, ...phone.auth.get({ reqJson: "{}", counter: 400 }) }), 200); check.equal((await phone.result(big.id)).reason, "unknown");
    check.equal((await agent.runs.get(big.id)).status, "pending");
    await ui.runs.reject(big.id); await ui.runs.reject(after.id); await phone.result(after.id);
  }

  stage = "decided requests never block a new one";
  {
    for (let index = 0; index < 200; index++) { const id = randomBytes(16).toString("hex"); service.remote.mirrors.set(id, { id, reqJson: "{}", promptKind: "run", expiresAt: clock.time, status: "accepted", sent: new Set() }); }
    const fresh = await quick(); await phone.requestFor(fresh.id);
    await ui.runs.reject(fresh.id); await phone.result(fresh.id);
    check.equal([...service.remote.mirrors.values()].filter(mirror => ["accepted", "denied", "ended"].includes(mirror.status)).length <= 200, true);
  }

  stage = "a phone approval waits in the service queue";
  {
    const second = newEntry("apikey"); second.title = "Queued key"; for (const field of second.fields) field.value = ({ key: "q".repeat(24), apps: "lyra" })[field.id]; await ui.entries.save(second, 0);
    await assert.rejects(() => lyra.keys.read(second.id), error => error.code === "key_approval_required");
    const keyReq = await phone.request("key"), keyId = JSON.parse(keyReq.req).id;
    let release; const held = service.serial(() => new Promise(done => { release = done; }));
    check.equal(await phone.approve(keyReq, { counter: 401 }), 200); await wait(200);
    check.equal(service.prompts.asked.get(keyId).state, "pending");
    release(); await held;
    check.equal((await phone.result(keyId)).status, "accepted"); check.equal(typeof (await lyra.keys.read(second.id)).key, "string");
  }

  stage = "a late phone denial never stops a running batch";
  {
    const slow = await quick([[process.execPath, "-e", "setTimeout(() => {}, 1500)"]]); await phone.requestFor(slow.id);
    // The computer approves it while the phone's denial is already on its way.
    wire.onRecvWhen = (messages, pairId) => pairId === phone.pairId; wire.onRecv = async () => { await ui.runs.approve(slow.id, password); };
    check.equal(await phone.deny(slow.id), 200); check.equal((await phone.result(slow.id)).reason, "replay");
    check.equal((await until(async () => { const p = await agent.runs.get(slow.id); return ["done", "failed", "stopped"].includes(p.status) ? p : null; }, "slow run ends")).status, "done");
  }

  stage = "expiry at the boundary";
  {
    await awake();
    const edge = await quick(), edgeReq = await phone.requestFor(edge.id), edgeEnd = JSON.parse(edgeReq.req).expiresAt;
    wire.onRecvWhen = (messages, pairId) => pairId === phone.pairId; wire.onRecv = async () => { clock.time = edgeEnd; };
    check.equal(await phone.approve(edgeReq, { counter: 402 }), 200); check.equal((await phone.result(edge.id)).reason, "expired");
    await awake();
    const late = await quick(), lateEnd = JSON.parse((await phone.requestFor(late.id)).req).expiresAt;
    wire.onRecvWhen = (messages, pairId) => pairId === phone.pairId; wire.onRecv = async () => { clock.time = lateEnd + 1; };
    check.equal(await phone.deny(late.id), 200); check.equal((await phone.result(late.id)).reason, "expired");
    await awake();
  }

  stage = "a counter that cannot be kept approves nothing";
  {
    const kept = await quick(), keptReq = await phone.requestFor(kept.id);
    service.remote.persist = () => Promise.reject(new Error("disk"));
    try { check.equal(await phone.approve(keptReq, { counter: 403 }), 200); check.equal((await phone.result(kept.id)).reason, "failed"); }
    finally { delete service.remote.persist; }
    check.equal((await agent.runs.get(kept.id)).status, "pending");
    // The counter was not taken in memory either: the same counter is still new.
    check.equal(await phone.approve(keptReq, { counter: 403 }), 200); check.equal((await phone.result(kept.id)).status, "accepted");
  }

  stage = "relay bodies are measured in bytes, and a relay answer has a limit";
  {
    const ctx = { pairId: phone.pairId, encKey: phone.keys.encKey };
    // Under the limit in characters, over it in UTF-8 bytes: dropped before it is opened, so the denial inside does nothing.
    const wide = await quick(); await phone.requestFor(wide.id);
    wire.inject = { pairId: phone.pairId, bodies: [{ ...await seal(ctx, "vault", { type: "deny", id: wide.id }), pad: "é".repeat(9000) }] };
    await until(() => debugs.some(row => row.event === "remote_drop" && row.reason === "size"), "size drop"); await wait(100);
    check.equal((await agent.runs.get(wide.id)).status, "pending");
    // An answer past the limit is refused whole, the denial in it included.
    wire.inject = { pairId: phone.pairId, bodies: [await seal(ctx, "vault", { type: "deny", id: wide.id }), ...Array.from({ length: 40 }, () => ({ pad: "x".repeat(15000) }))] };
    await until(() => !wire.inject, "injected"); await wait(150);
    check.equal((await agent.runs.get(wide.id)).status, "pending");
    await ui.runs.reject(wide.id); await phone.result(wide.id);
  }

  stage = "locked in the middle of a poll";
  {
    const B = await begin("b", { runs: { expiresMs: 3 * IDLE }, prompts: { waitMs: 5, expiresMs: 3 * IDLE } }), envB = newEntry("env"); envB.title = "Sprout"; envB.fields = [{ id: "API_URL", name: "", value: "https://api.example", secret: true }]; await B.ui.entries.save(envB, 0);
    const { phone: mid } = await pairQr(B.ui), midRun = await B.agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }), midReq = await mid.request("run");
    wire.onRecvWhen = (messages, pairId) => pairId === mid.pairId; wire.onRecv = async () => { clock.time += IDLE + 1000; };
    check.equal(await mid.approve(midReq, { counter: 200 }), 200); check.equal((await mid.result(midRun.id)).reason, "locked");
    check.equal((await B.agent.runs.get(midRun.id)).status, "pending");
    // The fake clock is shared: the first service idled out as well, and opens again.
    service.lifecycle.check(); await cli.unlock(password);
  }

  stage = "a failed decrypt is dropped";
  {
    check.equal((await phone.sendRaw({ v: 1, iv: b64u(randomBytes(12)), ct: b64u(randomBytes(48)) })).status, 200);
    check.equal((await phone.sendRaw({ type: "approval", id: "x" })).status, 200);
    await until(() => debugs.some(row => row.event === "remote_drop" && row.reason === "decrypt"), "drop in the debug log");
    // The debug log only: the event log has no line for it.
    check.equal((await readFile(join(A.home, "logs", "events.jsonl"), "utf8")).includes("remote_drop"), false);
    const after = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }); const req = await phone.request("run"); check.equal(await phone.approve(req, { counter: 500 }), 200); check.equal((await phone.result(after.id)).status, "accepted");
  }

  stage = "answered on the computer";
  {
    const one = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }); await phone.request("run"); await ui.runs.reject(one.id);
    const result = await phone.result(one.id); check.equal(result.status, "rejected"); check.equal(result.reason, "replay"); check.equal("ended" in result, false);
    const two = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} }); await phone.request("run"); clock.time += 16 * 60000;
    check.equal((await phone.result(two.id)).reason, "expired");
  }

  stage = "idle time is not refreshed by polling";
  {
    const open = () => { try { service.vault.memory.get(service.vault.memory.ticket()); return true; } catch { return false; } };
    await cli.lock(); await cli.unlock(password);
    const start = clock.time; await ui.remote.phones(); const before = wire.recvs;
    clock.time = start + IDLE - 2000; await until(() => wire.recvs > before + 3, "polling goes on"); check.equal(open(), true);
    clock.time = start + IDLE + 1; check.equal(open(), false); service.lifecycle.check();
  }

  stage = "lock stops polling and wipes memory";
  {
    await cli.unlock(password); await until(() => wire.recvs > 0); await ui.remote.phones();
    await ui.lock(); await wait(60); const frozen = wire.recvs; await wait(150); check.equal(wire.recvs, frozen);
    await assert.rejects(() => ui.remote.phones(), error => error.code === "locked");
    const wiped = service.remote; check.equal(Array.isArray(wiped.phonesList), true); check.equal(wiped.phonesList.length, 0); check.equal(wiped.slots.size, 0); check.equal(wiped.mirrors.size, 0); check.equal(wiped.pinged.size, 0); check.equal(wiped.pairing, null); check.equal(wiped.loaded, null);
    await cli.unlock(password); check.equal((await ui.remote.phones()).length, 1); await until(() => wire.recvs > frozen, "polling resumes");
  }

  stage = "a name of the person's own";
  {
    const { phone: tablet } = await pairQr(ui, "iPad"), row = async () => (await ui.remote.phones()).find(p => p.id === id), id = (await ui.remote.phones()).find(p => p.name === "iPad").id;
    check.equal((await row()).family, "tablet");
    await ui.remote.phoneRename(id, "  Ana's  "); check.deepEqual([(await row()).name, (await row()).family], ["Ana's", "tablet"]);
    // Two devices may share a name.
    const other = (await ui.remote.phones()).find(p => p.id !== id);
    await ui.remote.phoneRename(id, other.name); check.equal((await row()).name, other.name);
    await ui.remote.phoneRename(other.id, "iPad of Ana"); check.equal((await ui.remote.phones()).find(p => p.id === other.id).family, "phone");
    await ui.remote.phoneRename(other.id, other.name);
    for (const bad of ["", "   ", "x".repeat(41), "two\nlines", "hidden\u200bmark", "trailing\n", 5]) await assert.rejects(() => ui.remote.phoneRename(id, bad), error => error.code === "invalid");
    await assert.rejects(() => ui.remote.phoneRename(randomUUID(), "Nobody"), error => error.code === "not_found");
    await assert.rejects(() => cli.remote.phoneRename(randomUUID(), "Nobody"), error => error.code === "not_found");
    await assert.rejects(() => agent.remote.phoneRename(id, "Agent's"), VaultClientError);
    await cli.lock(); await assert.rejects(() => ui.remote.phoneRename(id, "Closed"), error => error.code === "locked"); await cli.unlock(password);
    check.deepEqual([(await row()).name, (await row()).family], [other.name, "tablet"]);
    const remote = service.remote, write = remote.writeStore.bind(remote);
    remote.writeStore = async () => { throw new Error("no_space"); };
    try { await check.rejects(() => ui.remote.phoneRename(id, "Lost"), VaultClientError); }
    finally { remote.writeStore = write; }
    check.deepEqual([(await row()).name, (await row()).family], [other.name, "tablet"]);
    // Reopen while the rename is still writing. The new sitting must read the resulting file.
    const gate = Promise.withResolvers(), writing = Promise.withResolvers();
    remote.writeStore = async (...args) => { writing.resolve(); await gate.promise; return write(...args); };
    const change = ui.remote.phoneRename(id, "Studio");
    try { await writing.promise; await cli.lock(); await cli.unlock(password); await wait(100); }
    finally { gate.resolve(); remote.writeStore = write; }
    await change;
    check.deepEqual([(await row()).name, (await row()).family], ["Studio", "tablet"]);
    await ui.remote.phoneRemove(id); await tablet.drain();
  }

  stage = "remove closes the slot and says removed first";
  {
    const { phone: second } = await pairQr(ui, "Second phone"), id = (await ui.remote.phones()).find(p => p.name === "Second phone").id, before = wire.sent.length;
    await ui.remote.phoneRemove(id);
    const rows = wire.sent.slice(before).filter(row => row.body.pairId === second.pairId), closeAt = rows.findIndex(row => row.op === "close"), sendAt = rows.findLastIndex((row, index) => row.op === "send" && index < closeAt);
    check.equal(sendAt >= 0 && closeAt > sendAt, true);
    check.deepEqual(await unseal({ pairId: second.pairId, encKey: second.keys.encKey }, "phone", rows[sendAt].body.body), { type: "removed" });
    check.equal(await second.drain(), null); check.equal((await ui.remote.phones()).some(p => p.id === id), false);
    await assert.rejects(() => ui.remote.phoneRemove(id), VaultClientError);
  }

  stage = "five phones at most, each revoked on its own";
  {
    const extra = []; for (let i = 0; i < 4; i++) extra.push((await pairQr(ui, `Phone ${i}`)).phone);
    check.equal((await ui.remote.phones()).length, 5); await assert.rejects(() => ui.remote.pairStart(), error => error.code === "limited");
    const rows = await ui.remote.phones(), gone = rows.find(p => p.name === "Phone 1");
    const t = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} });
    const reqs = await Promise.all([phone, ...extra].map(p => p.requestFor(t.id)));
    await ui.remote.phoneRemove(gone.id); check.equal((await ui.remote.phones()).length, 4);
    check.equal(await extra[2].approve(reqs[3], { counter: 5 }), 200);
    // The phone that answered gets its own answer, never an `ended` (that is only for the others).
    { const mine = await extra[2].result(t.id); check.equal(mine.status, "accepted"); check.equal("ended" in mine, false); }
    // The others hear that it was answered; the removed phone's slot is gone.
    { const heard = await extra[0].result(t.id); check.equal(heard.reason, "replay"); check.equal(heard.status, "rejected"); check.equal(heard.ended, "approved"); } check.equal(await extra[1].drain(), null);
    // A denial is heard the same way: the others are told it ended rejected, still with status "rejected" and reason "replay".
    const turned = await agent.runs.submit({ project: "Sprout", cwd: scratch, commands: [[process.execPath, "-v"]], env: {} });
    await Promise.all([extra[0], extra[3]].map(p => p.requestFor(turned.id)));
    check.equal(await extra[3].deny(turned.id), 200);
    { const mine = await extra[3].result(turned.id); check.equal(mine.status, "denied"); check.equal("ended" in mine, false); }
    { const heard = await extra[0].result(turned.id); check.equal(heard.status, "rejected"); check.equal(heard.reason, "replay"); check.equal(heard.ended, "rejected"); }
    await ui.remote.pairStart().then(start => ui.remote.pairCancel(start.id));
  }

  stage = "notifications";
  {
    const push = await startPush();
    try {
      const N = await begin("push", { remote: { origin: ORIGIN, pollMs: 15, pingMs: 1e9, fetch: spy, computer: "Test PC", pushOrigins: [push.origin], debug: (event, fields) => debugs.push({ event, ...fields }) } });
      const { phone } = await pairQr(N.ui), sub = subscriber(), vapid = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
      const subscription = { type: "push", endpoint: `${push.origin}/send/one`, p256dh: sub.p256dh, auth: sub.auth, key: vapid, at: 10 }, kept = () => N.service.remote.phonesList[0].push;
      // An endpoint that is no push service is not kept.
      check.equal(await phone.send({ ...subscription, endpoint: "https://example.test/send" }), 200); await wait(120); check.equal(kept(), undefined);
      check.equal(await phone.send(subscription), 200); await until(() => kept(), "subscribed");
      const stored = await readFile(join(N.home, "remote.sealed"), "latin1"); for (const secret of [vapid.d, sub.auth, "send/one"]) check.equal(stored.includes(secret), false);
      const first = await N.agent.signing.create("Notify A"); await phone.requestFor(first.id);
      await until(() => push.got.length === 1, "push");
      const sent = push.got[0];
      check.equal(sent.headers.urgency, "high"); check.ok(Number(sent.headers.ttl) > 0 && Number(sent.headers.ttl) <= 900); check.match(sent.headers.topic, /^[A-Za-z0-9_-]{32}$/);
      check.equal(readVapid(sent.headers.authorization).claims.aud, push.origin);
      // It names the computer and nothing of the request.
      check.deepEqual(JSON.parse(sub.decrypt(sent.body).toString()), { v: 1, computer: "Test PC", pair: phone.pairId });
      // A burst is one notification; a request of it that still waits is told when the pause ends, once.
      const second = await N.agent.signing.create("Notify B"); await phone.requestFor(second.id); await wait(120); check.equal(push.got.length, 1);
      clock.time += 10_001; await until(() => push.got.length === 2, "the one that waited"); clock.time += 10_001; await wait(120); check.equal(push.got.length, 2);
      // One that was answered during the pause is not told.
      const brief = await N.agent.signing.create("Notify brief"); await phone.requestFor(brief.id); await until(() => push.got.length === 3, "told");
      const gone = await N.agent.signing.create("Notify gone"); await phone.requestFor(gone.id); for (const one of [second, brief, gone]) { await phone.deny(one.id); await phone.result(one.id); }
      clock.time += 10_001; await wait(120); check.equal(push.got.length, 3);
      // A push service that never answers does not hold the poller.
      push.control.hold = true;
      const third = await N.agent.signing.create("Notify C"); await phone.requestFor(third.id); await until(() => push.got.length === 4, "held push");
      check.equal(await phone.deny(third.id), 200); check.equal((await phone.result(third.id)).status, "denied");
      push.control.hold = false;
      // A subscription the service no longer knows is dropped.
      clock.time += 10_001; push.control.status = 410;
      const fourth = await N.agent.signing.create("Notify D"); await phone.requestFor(fourth.id);
      await until(() => kept() === undefined, "dropped"); check.equal(push.got.length, 5);
      // Turned off on the phone.
      push.control.status = 201; check.equal(await phone.send(subscription), 200); await until(() => kept(), "again");
      check.equal(await phone.send({ type: "push-off", at: 11 }), 200); await until(() => kept() === undefined, "off");
      // The relay delivering the older choice again, or one with no time, turns nothing on.
      const { at: _at, ...timeless } = subscription; for (const old of [subscription, timeless]) { check.equal(await phone.send(old), 200); await wait(120); check.equal(kept(), undefined); }
      // A passkey sign-in says so to the phone.
      check.equal(describe({ id: "x", kind: "passkeyget", app: { id: "a", name: "a" }, createdAt: "", expiresAt: "", summary: { rpId: "example.com", rpName: "Example", accounts: [{ credentialId: "c", userName: "u" }] } }, "PC").fields.passkey, "signin");
    } finally { await push.close(); }
  }

  stage = "the phone app's origin";
  {
    for (const bad of ["https://txmska.com", "https://com", "https://txmska.com.", "http://vault.example.com", "http://192.168.1.2:8790", "https://user:pw@vault.example.com", "ftp://localhost"]) check.throws(() => remoteOrigin(bad), error => error.code === "invalid", bad);
    check.deepEqual(remoteOrigin("https://vault.txmska.com"), { origin: "https://vault.txmska.com", rpId: "vault.txmska.com" });
    check.deepEqual(remoteOrigin("http://127.0.0.1:8790"), { origin: "http://127.0.0.1:8790", rpId: "127.0.0.1" }); check.equal(remoteOrigin("http://localhost:1").rpId, "localhost");
    for (const bad of ["https://txmska.com", "http://vault.example.com"]) await assert.rejects(() => startService({ home: join(scratch, "origin"), remote: { origin: bad } }), error => error.code === "invalid");
  }

  stage = "pairing and the lock";
  {
    await awake();
    const C = await begin("c"), remote = C.service.remote;
    // Waiting on or cancelling a pairing needs the vault open.
    const open = await C.ui.remote.pairStart(); await C.ui.lock();
    await assert.rejects(() => C.ui.remote.pairWait(open.id), error => error.code === "locked"); await assert.rejects(() => C.ui.remote.pairCancel(open.id), error => error.code === "locked");
    await C.cli.unlock(password);
    // A lock while the slots are being opened: the start fails and nothing of it comes back after the vault opens again.
    wire.after = { op: "open", run: async () => { C.service.vault.memory.lock(); } };
    await assert.rejects(() => C.ui.remote.pairStart(), error => error.code === "locked");
    await C.cli.unlock(password); await wait(60); check.equal(remote.pairing, null);
    // A lock while the code's first message is answered: no answer goes out.
    const coded = await C.ui.remote.pairStart(), { slot: codeSlot, password: codeSecret } = splitCode(normalizeCode(coded.code)), codeId = await slotIdentity(codeSlot), before = wire.sent.length;
    wire.onRecvWhen = (messages, pairId) => pairId === codeId.pairId; wire.onRecv = async () => { C.service.vault.memory.lock(); };
    await call("send", { token: codeId.accessToken, body: { pairId: codeId.pairId, to: "vault", body: { type: "pake", msg: b64u((await spake2.start("phone", codeSecret)).share) } } });
    await until(() => !wire.onRecv, "code received"); await wait(120);
    check.equal(wire.sent.slice(before).some(row => row.op === "send" && row.body.pairId === codeId.pairId), false); check.equal(remote.pairing, null);
    await C.cli.unlock(password);
    // A registration taken after the code's end is refused, even when it was read before.
    const late = await C.ui.remote.pairStart(), { pairId, S } = parseLink(late.link), latePhone = await phoneOn(pairId, S);
    wire.onRecvWhen = (messages, slot) => slot === pairId; wire.onRecv = async () => { clock.time += CODE_TTL_MS + 1; };
    check.equal(await latePhone.register({}, "Late phone"), 200);
    check.equal((await until(async () => { const state = (await C.ui.remote.pairWait(late.id)).state; return state !== "pending" ? state : null; }, "late refused")), "expired"); check.equal((await C.ui.remote.phones()).length, 0);

    stage = "relay failures";
    // A pairing whose slots the relay cannot answer makes the poller back off.
    const failing = await C.ui.remote.pairStart(), failingId = parseLink(failing.link).pairId; let failed = 0;
    wire.fail = (op, slot) => { if (op === "recv" && slot === failingId) { failed++; return true; } return false; };
    await wait(1500); const errors = remote.errors; wire.fail = null;
    check.ok(errors >= 3, `poller errors ${errors}`); check.ok(failed >= 3 && failed <= 10, `failed receives ${failed}`);
    await C.ui.remote.pairCancel(failing.id);
    // A phone whose slot the relay no longer knows leaves the list.
    const { phone: leaving } = await pairQr(C.ui, "Leaving phone"); check.equal((await C.ui.remote.phones()).length, 1);
    check.equal((await call("close", { token: leaving.keys.accessToken, body: { pairId: leaving.pairId } })).status, 200);
    await until(() => remote.phonesList.length === 0, "closed slot reconciled"); check.equal((await C.ui.remote.phones()).length, 0);
    await until(async () => (await readFile(join(C.home, "logs", "events.jsonl"), "utf8")).includes('"event":"remote_unpair"'), "the unpair in the log"); checks++;

    stage = "a damaged phone store";
    await pairQr(C.ui, "Kept phone"); await C.ui.lock();
    await writeFile(join(C.home, "remote.sealed"), "damaged");
    await C.cli.unlock(password);
    await assert.rejects(() => C.ui.remote.phones(), error => error.code === "unavailable"); await assert.rejects(() => C.ui.remote.pairStart(), error => error.code === "unavailable");
    check.equal(await readFile(join(C.home, "remote.sealed"), "utf8"), "damaged");
    stage = "a phone store sealed by an earlier key is set aside";
    const otherKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await C.ui.lock(); await writeFile(join(C.home, "remote.sealed"), JSON.stringify({ version: 1, sealed: await encryptJson(otherKey, { phones: [] }, "remote:phones") })); await C.cli.unlock(password);
    check.deepEqual(await C.ui.remote.phones(), []);
    const names = await readdir(C.home); check.equal(names.includes("remote.sealed"), false); check.equal(names.filter(name => /^remote\.sealed\.stale-\d+$/.test(name)).length, 1);
    await pairQr(C.ui, "After the key change"); check.equal((await C.ui.remote.phones()).length, 1);
  }
  stage = "a standing approval";
  {
    const V = await begin("standing"), { phone } = await pairQr(V.ui, "Standing phone"), MINUTE = 60000;
    const set = async (change, proof) => V.ui.settings.set({ ...await V.ui.settings.get(), ...change }, proof);
    // The computer's own confirmation is what keeps Vault open past the idle time, so it stands until a lock here; the phone's lasts its own 15 minutes.
    await set({ requestMinutes: 1440, approveMinutes: null, phoneMinutes: 15 }, { masterPassword: password }); await V.ui.unlock(password);
    const ask = async name => { const card = await V.agent.signing.create(name); return { card, req: await phone.requestFor(card.id) }; };
    const pending = async id => (await V.ui.prompts.list()).some(prompt => prompt.id === id);
    let grant;
    const held = (to, { id, req }, extra = {}) => to.send({ type: "approval", id, standing: true, grant, digest: b64u(sha(req)), ...extra });
    const one = await ask("Standing one");
    const id = entry => entry.card.id, message = entry => ({ id: entry.card.id, req: entry.req.req });
    await held(phone, message(one), { grant: "AAAAAAAAAAAAAAAA" });
    check.equal((await phone.result(id(one))).reason, "proof"); check.equal(await pending(id(one)), true);
    await phone.approve(one.req);
    const accepted = await phone.result(id(one)); check.equal(accepted.status, "accepted"); check.equal(accepted.standingFor, 15 * MINUTE); grant = accepted.grant;
    stage = "altered, from another phone, replayed";
    const two = await ask("Standing two");
    await held(phone, message(two), { digest: b64u(sha(one.req.req)) }); check.equal((await phone.result(id(two))).reason, "proof");
    const { phone: other } = await pairQr(V.ui, "Other phone");
    const seen = await other.requestFor(id(two));
    await held(other, { id: id(two), req: seen.req }); check.equal((await other.result(id(two))).reason, "proof"); check.equal(await pending(id(two)), true);
    clock.time += 15 * MINUTE - 1;
    await held(phone, message(two)); check.equal((await phone.result(id(two))).status, "accepted"); check.equal(await pending(id(two)), false);
    stage = "at its last millisecond and after";
    const three = await ask("Standing three");
    // Sent again with something waiting, which is when the relay is read.
    await held(phone, message(two)); check.equal((await phone.result(id(two))).reason, "replay"); clock.time += 1;
    await held(phone, message(three)); check.equal((await phone.result(id(three))).reason, "proof"); check.equal(await pending(id(three)), true);
    // The same request is then approved with the fingerprint, with nothing sent again.
    await phone.approve(three.req);
    const again = await phone.result(id(three)); check.equal(again.status, "accepted"); grant = again.grant;
    stage = "the clock turned back";
    // Opened again first: a computer closed to view locks for good when its own confirmation falls to the same clock.
    await V.ui.unlock(password);
    const four = await ask("Standing four"); clock.time -= 6000;
    await held(phone, message(four)); check.equal((await phone.result(id(four))).reason, "proof"); clock.time += 6000;
    stage = "a shorter time applies to what stands";
    await phone.approve(four.req); grant = (await phone.result(id(four))).grant;
    await set({ phoneMinutes: 0 }, undefined);
    const five = await ask("Standing five");
    await held(phone, message(five)); check.equal((await phone.result(id(five))).reason, "proof");
    await assert.rejects(() => set({ phoneMinutes: 60 }, undefined), error => error.code === "proof_required"); checks++;
    await set({ phoneMinutes: 60 }, { masterPassword: password });
    await held(phone, message(five)); check.equal((await phone.result(id(five))).reason, "proof");
    stage = "a batch, and a lock";
    await phone.approve(five.req); grant = (await phone.result(id(five))).grant;
    const six = await ask("Standing six"), seven = await ask("Standing seven"), texts = [six.req.req, seven.req.req];
    await phone.send({ type: "approval-batch", ids: [id(six), id(seven)], standing: true, grant, digest: b64u(sha(BATCH_CHALLENGE_PREFIX + texts.join("\n"))) });
    check.equal((await phone.result(id(six))).status, "accepted"); check.equal((await phone.result(id(seven))).status, "accepted");
    stage = "sent again while it waits";
    const eight = await ask("Standing eight");
    clock.time += 8 * MINUTE;
    check.equal((await phone.requestFor(id(eight))).req, eight.req.req);
    stage = "gone while locked";
    await V.ui.lock(); clock.time += 31000;
    await V.ui.signing.approve(id(eight), { password });
    check.equal((await phone.result(id(eight))).reason, "replay");
    stage = "after a lock";
    const nine = await ask("Standing nine");
    await held(phone, message(nine)); check.equal((await phone.result(id(nine))).reason, "proof");
    stage = "after unlinking";
    await phone.approve(nine.req); grant = (await phone.result(id(nine))).grant;
    const ten = await ask("Standing ten"), linked = (await V.ui.remote.phones()).find(row => row.name === "Standing phone");
    await V.ui.remote.phoneRemove(linked.id);
    await held(phone, message(ten)); await wait(100); check.equal(await pending(id(ten)), true);
  }
  console.log(`Vault remote tests passed (${checks} checks).`);
} catch (error) {
  console.error(`Vault remote tests failed at ${stage}: ${error?.name === "AssertionError" ? error.message?.slice(0, 200) : error?.message ?? "operation"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /remote\.test\.mjs/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  // The batches launched in the scratch folder end before it goes, and a folder Windows still holds for a moment is tried again.
  for (const service of services) { service.runs.stopAll(); await Promise.all([...service.runs.executions]).catch(() => undefined); }
  await Promise.all(clients.map(api => api.close().catch(() => undefined))); await Promise.all(services.map(service => service.shutdown().catch(() => undefined)));
  await relay.close().catch(() => undefined); await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
