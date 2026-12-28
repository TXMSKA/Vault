import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { newEntry } from "vault-core";
import { connect } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";

// The three answers an app waits for (a typed secret, a signing request, a passkey request) hold nothing else up, with the default wait and a
// caller that asks again while it is pending, as the command line and the passkey bridge do. Each stage can be run alone. All data is synthetic.
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-waits-")), clients = [], services = [], password = randomBytes(30).toString("base64");
const only = process.argv.slice(2), pause = ms => new Promise(done => setTimeout(done, ms)), run = name => !only.length || only.includes(name);
/** The result of a promise that must settle within `ms`, a refusal as its code. */
async function within(ms, promise) {
  let timer; const late = new Promise((_, fail) => { timer = setTimeout(() => fail(Object.assign(new Error("late"), { late: true })), ms); });
  try { return await Promise.race([Promise.resolve(promise).then(value => value, error => ({ refused: error.code })), late]); } finally { clearTimeout(timer); }
}
let homes = 0;
async function ready() {
  const home = join(scratch, `home-${++homes}`), clock = { offset: 0 }, service = await startService({ home, now: () => Date.now() + clock.offset, idleMs: 1e9, presenceMs: 1e12 }); services.push(service);
  const tokens = new Map();
  const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: { async get() { return tokens.get(id); }, async set(token) { tokens.set(id, token); } } }); clients.push(api); return api; };
  const ui = await as("vault-app"), bridge = await as("vault-cli"), agent = await as("synthetic-agent", "agent"), other = await as("other-agent", "agent");
  await ui.apps.allow("synthetic-agent"); await ui.apps.allow("other-agent"); await ui.create(password);
  const login = newEntry("login"); login.title = "Site";
  for (const field of login.fields) { if (field.id === "username") field.value = "synthetic.user"; if (field.id === "website") field.value = "https://example.test/"; }
  await ui.entries.save(login, 0);
  let made = 0;
  /** Each kind: who asks, how it is asked, waited for and approved, what must arrive, and the field that carries it. */
  const kinds = {
    ask: { owner: agent, other, route: "/v1/entries/ask/wait", token: "synthetic-agent", gives: "values",
      make: (api = agent) => api.ask.request({ kind: "apikey", name: `Key ${++made}`, fields: ["Token"] }), wait: (id, api = agent) => api.ask.wait(id),
      approve: id => ui.ask.answer(id, "save", ["synthetic-value"]), right: outcome => outcome.values?.[0]?.value === "synthetic-value" },
    signing: { owner: agent, other, route: "/v1/signing/wait", token: "synthetic-agent", gives: "result",
      make: (api = agent) => api.signing.create(`Signer ${++made}`), wait: (id, api = agent) => api.signing.wait(id),
      approve: id => ui.signing.approve(id, { password }), right: outcome => typeof outcome.result?.publicKey === "string" },
    passkey: { owner: bridge, other: agent, route: "/v1/passkeys/wait", token: "vault-cli", gives: "result",
      make: () => bridge.passkeys.create({ rpId: "example.test", rpName: "Example", userId: Buffer.from(`user-${++made}`).toString("base64url"), userName: "synthetic.user", displayName: "Synthetic", exclude: [] }), wait: (id, api = bridge) => api.passkeys.wait(id),
      approve: id => ui.passkeys.approve(id, login.id, { password }), right: outcome => typeof outcome.result?.credentialId === "string" },
  };
  return { home, service, clock, ui, bridge, agent, other, login, kinds, tokens };
}
/** Asks again while the request is pending, and never rejects: a refusal is the outcome. */
const loop = async (kind, id, api) => { try { for (;;) { const outcome = await kind.wait(id, api); if (outcome.state !== "pending") return outcome; } } catch (error) { return { refused: error.code }; } };
/** A wait by hand, so that the caller can go away in the middle of it. */
async function leaving(at, kind, id) {
  const { port } = JSON.parse(await readFile(join(at.home, "run", "service.json"), "utf8")), caller = new AbortController();
  const call = fetch(`http://127.0.0.1:${port}${kind.route}?id=${id}`, { headers: { Authorization: `Bearer ${at.tokens.get(kind.token)}` }, signal: caller.signal }).catch(() => undefined);
  await pause(400); caller.abort(); await call;
}
const NAMES = ["ask", "signing", "passkey"];
const saved = (at, title) => { const entry = newEntry("note"); entry.title = title; return at.ui.entries.save(entry, 0); };

try {
  for (const name of NAMES) if (run(name)) {
    const at = await ready(), kind = at.kinds[name];
    stage = `${name}: the list, a save and the approval while one waits`;
    let { id } = await kind.make(), outcome = loop(kind, id); await pause(400);
    check.ok(Array.isArray(await within(5000, at.ui.entries.list()))); check.equal((await within(5000, saved(at, "While waiting"))).refused, undefined);
    check.equal((await within(5000, at.ui.prompts.list(true))).filter(prompt => prompt.id === id).length, 1);
    check.equal((await within(5000, kind.approve(id))).refused, undefined);
    let got = await within(5000, outcome); check.equal(got.state, "done"); check.ok(kind.right(got));
    // Read once.
    got = await within(5000, kind.wait(id)); check.equal(got.state, "done"); check.equal(got[kind.gives], undefined);
    stage = `${name}: two waits on one request`;
    ({ id } = await kind.make()); const two = [loop(kind, id), loop(kind, id)]; await pause(400);
    check.equal((await within(5000, kind.wait(id, kind.other))).refused, name === "passkey" ? "forbidden" : "not_found");
    check.equal((await within(5000, kind.approve(id))).refused, undefined);
    const both = await within(5000, Promise.all(two)); check.deepEqual(both.map(one => one.state), ["done", "done"]);
    check.equal(both.filter(one => one[kind.gives] !== undefined).length, 1); check.ok(kind.right(both.find(one => one[kind.gives] !== undefined)));
  }

  if (run("apps")) {
    stage = "two apps at once";
    const at = await ready(), { ask, signing } = at.kinds;
    const first = await ask.make(at.agent), second = await ask.make(at.other), third = await signing.make(at.other), fourth = await at.kinds.passkey.make();
    const waits = [loop(ask, first.id, at.agent), loop(ask, second.id, at.other), loop(signing, third.id, at.other), loop(at.kinds.passkey, fourth.id)]; await pause(500);
    for (const [kind, id] of [[at.kinds.passkey, fourth.id], [signing, third.id], [ask, second.id], [ask, first.id]]) check.equal((await within(5000, kind.approve(id))).refused, undefined);
    const got = await within(5000, Promise.all(waits)); check.deepEqual(got.map(one => one.state), ["done", "done", "done", "done"]);
    check.ok(ask.right(got[0]) && ask.right(got[1]) && signing.right(got[2]) && at.kinds.passkey.right(got[3]));
  }

  if (run("lock")) {
    stage = "a lock during a wait";
    // As before: the lock ends none of the three, each wait answers pending when its own time is up, and nothing is handed over.
    const at = await ready(), ids = {}, waits = [];
    for (const name of NAMES) { ids[name] = (await at.kinds[name].make()).id; waits.push(at.kinds[name].wait(ids[name]).catch(error => ({ refused: error.code }))); }
    await pause(400); const from = Date.now(); await within(5000, at.ui.lock());
    check.deepEqual(await Promise.all(waits), [{ state: "pending" }, { state: "pending" }, { state: "pending" }]); check.ok(Date.now() - from > 20000);
    check.equal(at.service.prompts.asked.get(ids.ask).ask.values, undefined);
    await at.ui.unlock(password);
    for (const name of NAMES) { const outcome = loop(at.kinds[name], ids[name]); await pause(200); check.equal((await within(5000, at.kinds[name].approve(ids[name]))).refused, undefined); check.ok(at.kinds[name].right(await within(5000, outcome))); }
    stage = "a lock that lands during an approval";
    // The entry is stored when the lock lands, so the answer succeeds and the card goes: answering it again would save the entry twice.
    // The asker hears it was saved and gets no value.
    const { id } = await at.kinds.ask.make(), outcome = loop(at.kinds.ask, id); await pause(400);
    const store = at.service.vault.store, save = store.save; store.save = async (...args) => { store.save = save; const result = await save.apply(store, args); await at.ui.lock(); return result; };
    check.equal((await within(5000, at.kinds.ask.approve(id))).refused, undefined); check.equal(at.service.prompts.asked.get(id).ask.values, undefined);
    const got = await within(5000, outcome); check.deepEqual([got.state, got.saved, got.values], ["done", true, undefined]);
    await at.ui.unlock(password); check.equal((await within(5000, at.ui.prompts.dismiss(id))).refused, "not_pending");
  }

  if (run("cap")) {
    stage = "one app holding many waits";
    // 70 waits on one request, each on a connection of its own and opened again when it ends.
    let at = await ready(); const kind = at.kinds.ask;
    const port = async () => JSON.parse(await readFile(join(at.home, "run", "service.json"), "utf8")).port;
    const open = async (route, id, token) => {
      const seen = { status: 0 }, call = http.get({ host: "127.0.0.1", port: await port(), path: `${route}?id=${id}`, agent: false, headers: { authorization: `Bearer ${at.tokens.get(token)}` } });
      seen.done = new Promise(done => { call.on("response", response => { seen.status = response.statusCode; seen.connection = response.headers.connection; response.resume(); response.on("end", done); }); call.on("error", done); call.on("close", done); });
      seen.drop = () => call.destroy(); return seen;
    };
    let { id } = await kind.make(); const theirs = await kind.make(at.other), live = new Set(); let stop = false;
    const one = async () => { if (stop) return; const call = await open(kind.route, id, kind.token); live.add(call); await call.done; live.delete(call); if (!stop) setTimeout(one, 300); };
    for (let i = 0; i < 70; i++) void one();
    await pause(3000);
    const others = loop(kind, theirs.id, at.other);
    for (let i = 0; i < 3; i++) {
      check.ok(Array.isArray(await within(5000, at.ui.prompts.list(true)))); check.ok(Array.isArray(await within(5000, at.ui.entries.list())));
      await pause(2000);
    }
    check.equal((await within(5000, kind.approve(theirs.id))).refused, undefined); check.ok(kind.right(await within(5000, others)));
    check.equal((await within(5000, at.ui.lock())).refused, undefined); await at.ui.unlock(password);
    check.equal((await within(5000, at.ui.apps.revoke("synthetic-agent"))).refused, undefined);
    stop = true; for (const call of live) call.drop();

    stage = "eight at once, over the three routes";
    at = await ready(); const { ask, signing } = at.kinds;
    const first = await ask.make(), second = await signing.make(), held = [];
    for (let i = 0; i < 8; i++) held.push(await open(i < 4 ? ask.route : signing.route, i < 4 ? first.id : second.id, ask.token));
    await pause(500);
    let from = Date.now(), ninth = await open(ask.route, first.id, ask.token); await within(5000, ninth.done); check.equal(ninth.status, 503); check.ok(Date.now() - from < 2000);
    // The refusal gives its connection back, so an app that asks again cannot fill them.
    check.equal(ninth.connection, "close");
    check.equal((await within(5000, ask.wait(first.id))).refused, "busy");
    // An answer and a refusal each free their places.
    await ask.approve(first.id); await within(5000, Promise.all(held.slice(0, 4).map(call => call.done))); await at.ui.prompts.dismiss(second.id); await within(5000, Promise.all(held.slice(4).map(call => call.done)));
    check.deepEqual(held.map(call => call.status), Array(8).fill(200));

    stage = "five requests at once from one app";
    at = await ready();
    const asked = []; for (const name of ["ask", "ask", "ask", "signing", "signing"]) asked.push({ kind: at.kinds[name], id: (await at.kinds[name].make()).id });
    const waits = asked.map(({ kind, id }) => loop(kind, id)); await pause(500);
    for (const { kind, id } of asked) check.equal((await within(5000, kind.approve(id))).refused, undefined);
    const got = await within(5000, Promise.all(waits)); got.forEach((outcome, i) => check.ok(asked[i].kind.right(outcome)));

    stage = "after 100 waits dropped by their callers";
    at = await ready(); ({ id } = await at.kinds.ask.make());
    for (let n = 0; n < 104; n += 8) {
      const batch = []; for (let i = 0; i < 8; i++) batch.push(await open(at.kinds.ask.route, id, at.kinds.ask.token));
      await pause(150); check.deepEqual(batch.map(call => call.status), Array(8).fill(0)); for (const call of batch) call.drop(); await pause(100);
    }
    const last = await open(at.kinds.ask.route, id, at.kinds.ask.token); await pause(500); check.equal(last.status, 0);
    await at.kinds.ask.approve(id); await within(5000, last.done); check.equal(last.status, 200);
  }

  if (run("refused")) {
    stage = "a refusal before the handler gives its connection back";
    const at = await ready(), pool = new http.Agent({ keepAlive: true, maxSockets: 80 }), { port } = JSON.parse(await readFile(join(at.home, "run", "service.json"), "utf8"));
    /** One call over a connection the caller would keep. A body goes in pieces, so the service can refuse it while it is still on its way. */
    const ask = (path, token, body, declared) => within(10000, new Promise((done, fail) => {
      const call = http.request({ host: "127.0.0.1", port, path, agent: pool, method: body === undefined ? "GET" : "POST", headers: { ...token ? { authorization: `Bearer ${token}` } : {}, ...body === undefined ? {} : { "content-type": "application/json", "content-length": declared ?? Buffer.byteLength(body) } } },
        response => { let said = ""; response.on("data", part => { said += part; }); response.on("error", fail); response.on("end", () => { done({ status: response.statusCode, connection: response.headers.connection, retry: response.headers["retry-after"], code: JSON.parse(said).error?.code }); if (declared) call.destroy(); }); });
      call.on("error", fail); if (body === undefined) call.end(); else { let sent = 0; const next = () => { if (sent >= body.length) { if (!declared) call.end(); return; } call.write(body.slice(sent, sent += 65536)); setImmediate(next); }; next(); }
    }));
    const connections = () => new Promise(done => at.service.server.getConnections((_, count) => done(count)));
    const mine = at.tokens.get("synthetic-agent"), big = JSON.stringify({ data: ["x".repeat(3 * 1024 * 1024)] });
    // What a handler answers keeps its connection, as before.
    const { id } = await at.kinds.ask.make(); await at.ui.prompts.dismiss(id);
    let got = await ask(`/v1/entries/ask/wait?id=${id}`, mine); check.deepEqual([got.status, got.connection], [200, "keep-alive"]);
    const before = await connections();
    for (const [path, token, body, code] of [["/v1/entries", "nobody", undefined, "unauthenticated"], ["/v1/chunks", "nobody", big, "unauthenticated"], ["/v1/chunks", mine, big, "forbidden"], ["/v1/nothing", mine, undefined, "not_found"]])
      for (const one of await Promise.all(Array.from({ length: 20 }, () => ask(path, token, body)))) check.deepEqual([one.code, one.connection], [code, "close"]);
    // A body that is too long is refused at once, without waiting for the rest of it.
    got = await ask("/v1/entries", at.tokens.get("vault-app"), "{", 64 * 1024 * 1024); check.equal(got.code, "too_large");
    // A caller's minute starts with its first call, so a new one leaves it whole for these.
    at.clock.offset += 61000; for (const [path, token] of [[`/v1/entries/ask/wait?id=${id}`, mine], ["/v1/status", at.tokens.get("vault-cli")]]) {
      let limited = 0; for (let n = 0; n < 300; n += 20) for (const one of await Promise.all(Array.from({ length: 20 }, () => ask(path, token)))) if (one.code === "rate_limited") { limited++; check.deepEqual([one.status, one.connection, one.retry], [429, "close", "60"]); }
      check.ok(limited >= 60);
    }
    for (const one of await Promise.all(Array.from({ length: 10 }, () => ask("/v1/chunks", at.tokens.get("vault-cli"), big)))) check.deepEqual([one.code, one.connection], ["rate_limited", "close"]);
    // The refusals left no connection behind; those kept are the pool's own, of calls that were answered.
    await pause(200); const kept = Object.values(pool.freeSockets).flat().length; check.ok(await connections() - before <= kept);
    // Whoever was refused goes on once the minute is over, and nobody else noticed.
    check.equal((await within(5000, at.agent.ask.wait(id))).refused, "rate_limited"); check.equal((await within(5000, at.bridge.chunks.put([Buffer.alloc(65536).toString("base64")]))).refused, "rate_limited"); check.ok(Array.isArray(await within(5000, at.ui.entries.list())));
    at.clock.offset += 61000; const later = await at.kinds.ask.make(); await at.ui.prompts.dismiss(later.id); check.equal((await within(5000, at.agent.ask.wait(later.id))).state, "cancelled"); check.ok(Array.isArray(await within(5000, at.bridge.entries.list()))); pool.destroy();
  }

  if (run("ends")) for (const name of NAMES) {
    stage = `${name}: dismiss during a wait`;
    let at = await ready(), kind = at.kinds[name], { id } = await kind.make(), outcome = loop(kind, id); await pause(400);
    await within(5000, at.ui.prompts.dismiss(id)); check.deepEqual(await within(5000, outcome), { state: "cancelled" }); check.equal(at.service.prompts.sleepers.size, 0);
    if (name === "passkey") {
      stage = "passkey: cancel by the bridge during a wait";
      ({ id } = await kind.make()); outcome = loop(kind, id); await pause(400); await within(5000, at.bridge.passkeys.cancel(id)); check.deepEqual(await within(5000, outcome), { state: "cancelled" });
    }
    stage = `${name}: expiry during a wait`;
    ({ id } = await kind.make()); at.clock.offset = at.service.prompts.asked.get(id).expiresAt - Date.now() - 1500; outcome = loop(kind, id);
    check.deepEqual(await within(5000, outcome), { state: "expired" }); at.clock.offset = 0;
    stage = `${name}: the vault is erased during a wait`;
    ({ id } = await kind.make()); outcome = loop(kind, id); await pause(400);
    const { challenge, word } = await within(5000, at.ui.erase.preview()); check.equal((await within(5000, at.ui.erase.start({ challenge, word, removeCopies: false }))).refused, undefined);
    let got = await within(5000, outcome); console.log(`${name}: a wait during an erase ends with ${JSON.stringify(got)}`); check.equal(got[kind.gives], undefined); check.ok(got.state === "cancelled" || got.refused === "erase_in_progress");
    stage = `${name}: the service stops during a wait`;
    at = await ready(); kind = at.kinds[name]; ({ id } = await kind.make()); outcome = loop(kind, id); await pause(400);
    await within(5000, at.service.shutdown()); got = await within(5000, outcome); console.log(`${name}: a wait during a stop ends with ${JSON.stringify(got)}`); check.equal(got[kind.gives], undefined);
  }

  if (run("gone")) {
    stage = "a caller that goes away in the middle of a wait";
    const at = await ready();
    for (const name of NAMES) {
      const kind = at.kinds[name], { id } = await kind.make(); await leaving(at, kind, id);
      check.ok(Array.isArray(await within(5000, at.ui.entries.list()))); await within(5000, at.ui.prompts.dismiss(id)); check.equal(at.service.prompts.sleepers.size, 0);
    }
    // With nothing else happening, nothing is kept waiting for a caller that left.
    for (const name of NAMES) { const { id } = await at.kinds[name].make(); await leaving(at, at.kinds[name], id); await pause(200); check.equal(at.service.prompts.sleepers.size, 0); }
  }

  if (run("again")) for (const name of NAMES) {
    // The caller drops and asks again: the wait it left takes nothing, whether the approval comes before or after it asks again.
    const at = await ready(), kind = at.kinds[name];
    for (const delay of [0, 50, 500]) for (const approvedFirst of [false, true]) {
      stage = `${name}: asked again ${delay} ms after dropping, ${approvedFirst ? "approved before" : "approved after"}`;
      const { id } = await kind.make(); await leaving(at, kind, id);
      if (approvedFirst) check.equal((await within(5000, kind.approve(id))).refused, undefined);
      await pause(delay); const next = loop(kind, id);
      if (!approvedFirst) { await pause(100); check.equal((await within(5000, kind.approve(id))).refused, undefined); }
      let got = await within(5000, next); check.equal(got.state, "done"); check.ok(kind.right(got));
      got = await within(5000, kind.wait(id)); check.equal(got.state, "done"); check.equal(got[kind.gives], undefined);
      check.equal((await within(5000, kind.wait(id, kind.other))).refused, name === "passkey" ? "forbidden" : "not_found");
      if (name !== "ask") await at.ui.prompts.list(true);
    }
    stage = `${name}: dropped, approved, then locked`;
    const { id } = await kind.make(); await leaving(at, kind, id); check.equal((await within(5000, kind.approve(id))).refused, undefined);
    await within(5000, at.ui.lock()); await at.ui.unlock(password);
    const got = await within(5000, kind.wait(id)); check.equal(got.state, "done"); check.equal(got[kind.gives], undefined);
  }
  console.log(`Vault waits: ${checks} checks passed.`);
} catch (error) {
  // Assertions can include input; only the stage, a code and the test's own lines are printed.
  console.error(`Vault waits failed at ${stage}: ${error?.late ? "too slow" : error?.code === "ERR_ASSERTION" ? "assertion" : error?.code ?? error?.name}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*waits\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  for (const client of clients) await client.close().catch(() => undefined);
  for (const service of services) await service.shutdown().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
}
