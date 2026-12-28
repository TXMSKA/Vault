import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { ServiceError } from "../src/errors.ts";
import { routes } from "../src/routes.ts";
import { Apps } from "../src/secrets.ts";
import { PROMPT_LIMITS } from "../src/prompts.ts";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-pick-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64"), wrongPassword = randomBytes(30).toString("base64"), valueA = randomBytes(30).toString("base64"), valueB = randomBytes(30).toString("base64"), valueC = randomBytes(30).toString("base64");
const secrets = [password, wrongPassword, valueA, valueB, valueC];
let now = 1000000, checks = 0, stage = "registration", helloRefused = false, helloWindow, inject, expireInHello = false, breakLog = false, gate, holding = false;
const check = Object.fromEntries(["equal", "deepEqual", "match", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = (operation, code) => check.rejects(operation, error => error instanceof VaultClientError && error.code === code);
const noSecrets = value => check.equal(secrets.some(secret => JSON.stringify(value).includes(secret)), false);
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; }, token: () => value }; };
const as = async (id, kind = "cosmic") => { const store = tokens(), api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: store }); clients.push(api); return Object.assign(api, { token: () => store.token() }); };
const apiKey = (title, key, apps) => { const entry = newEntry("apikey"); entry.title = title; entry.updatedAt = new Date(now).toISOString(); for (const field of entry.fields) field.value = ({ key, apps })[field.id]; return entry; };
const probe = (service, path, { method = "GET", api, body } = {}) => new Promise((done, fail) => {
  const request = http.request({ hostname: "127.0.0.1", port: service.port, path, method, headers: { ...(api ? { Authorization: `Bearer ${api.token()}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) } }, response => {
    let content = ""; response.on("data", chunk => { content += chunk; }); response.on("end", () => { try { done({ status: response.statusCode, value: JSON.parse(content) }); } catch { fail(new Error("invalid_test_response")); } });
  });
  request.on("error", fail); request.setTimeout(10000, () => request.destroy(new Error("test_timeout"))); request.end(body === undefined ? undefined : JSON.stringify(body));
});
const code = (result, status, name) => { check.equal(result.status, status); check.equal(result.value.error.code, name); noSecrets(result.value); };
try {
  // Failures injected into the steps of an approval; `inject` is a list of names: the grant, the audit line, the entry save, the revoke, or the end of the prompt right after the save.
  const refuse = () => { throw new ServiceError("unavailable", 503); }, on = name => inject?.split(",").includes(name);
  const injected = c => {
    const vault = {}, apps = {}, over = {};
    if (on("save")) vault.save = { value: async () => refuse() };
    // The entry save waits for the test to let it go, so other requests can be sent while the approval is in flight.
    if (on("hold")) vault.save = { value: async (...args) => { holding = true; await gate; return c.vault.save(...args); } };
    if (on("saveThenEnd")) vault.save = { value: async (...args) => { const saved = await c.vault.save(...args); c.prompts.dismiss(c.body.id); return saved; } };
    if (on("saveThenExpire")) vault.save = { value: async (...args) => { const saved = await c.vault.save(...args); now += PROMPT_LIMITS.expiresMs; return saved; } };
    if (on("saveThenLock")) vault.save = { value: async (...args) => { await c.vault.save(...args); c.vault.memory.lock(); throw new ServiceError("locked", 423); } };
    // The real object does the writes (a wrapper would keep its own copy of the rows), so both are delegated.
    // A lock or the end of the time that lands while the permission is being written.
    const afterGrant = on("lockInGrant") ? () => c.vault.memory.lock() : on("expireInGrant") ? () => { now += PROMPT_LIMITS.expiresMs; } : undefined;
    if (on("grant") || on("revoke") || afterGrant) { apps.grant = { value: on("grant") ? async () => refuse() : async (...args) => { const row = await c.apps.grant(...args); afterGrant?.(); return row; } }; apps.revoke = { value: on("revoke") ? async () => refuse() : (...args) => c.apps.revoke(...args) }; }
    // The audit line before the commit is refused; the outcome line after it is written.
    if (on("audit")) over.audit = (outcome, last) => { if (outcome === "approving") refuse(); return c.audit(outcome, last); };
    // The final outcome line after the commit is refused.
    if (on("auditLast")) over.audit = (outcome, last) => { if (outcome === "allowed") refuse(); return c.audit(outcome, last); };
    return { ...c, ...over, ...Object.keys(vault).length ? { vault: Object.create(c.vault, vault) } : {}, ...Object.keys(apps).length ? { apps: Object.create(c.apps, apps) } : {} };
  };
  const hello = c => ({ ...injected(c), hello: { ...c.hello, async unlock(hwnd) { helloWindow = hwnd; if (helloRefused) throw new ServiceError("cancelled", 403); await c.vault.auth.unlock(password); if (expireInHello) now += PROMPT_LIMITS.expiresMs; if (breakLog) { await rename(join(home, "logs", "events.jsonl"), join(home, "logs", "events.old")); await mkdir(join(home, "logs", "events.jsonl")); } } } });
  const table = routes.map(route => route.path === "/v1/keys/pick/approve" || route.path === "/v1/keys/approve" ? { ...route, handle: c => route.handle(injected(c)) } : route.path === "/v1/keys/pick/approve/hello" ? { ...route, handle: c => route.handle(hello(c)) } : route);
  const service = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 }, routes: table }); services.push(service);
  const ui = await as("vault-app"), cli = await as("vault-cli"), lyra = await as("lyra"), nova = await as("nova"), hivem1nd = await as("hivem1nd");
  await ui.apps.allow("lyra"); await ui.apps.allow("hivem1nd");
  await ui.create(password);
  const zeta = apiKey("Zeta", valueA, "nova"), alpha = apiKey("alpha", valueB, "lyra"), beta = apiKey("Beta", valueC, ""), empty = apiKey("Empty", "", "lyra"), login = newEntry("login"); login.title = "Synthetic login";
  for (const entry of [zeta, alpha, beta, empty, login]) await ui.entries.save(entry, 0);

  stage = "ticket";
  const ticket = await lyra.keys.pick(); check.match(ticket.id, /^[0-9a-f-]{36}$/); check.equal(ticket.expiresAt, new Date(now + PROMPT_LIMITS.expiresMs).toISOString());
  check.deepEqual(await lyra.keys.pick(), ticket); check.deepEqual(await lyra.prompts.wait(ticket.id), { state: "pending" });
  const listed = await ui.prompts.list(); check.equal(listed.length, 1); check.deepEqual(listed[0], { id: ticket.id, kind: "pick", app: { id: "lyra", name: "Synthetic lyra" }, summary: {}, createdAt: new Date(now).toISOString(), expiresAt: ticket.expiresAt });
  check.deepEqual(await hivem1nd.keys.pick().then(row => row.id !== ticket.id), true); await ui.prompts.dismiss((await ui.prompts.list()).find(row => row.app.id === "hivem1nd").id);
  for (const api of [nova, ui, cli]) code(await probe(service, "/v1/keys/pick", { api, method: "POST", body: {} }), 403, "forbidden");
  code(await probe(service, "/v1/keys/pick", { method: "POST", body: {} }), 401, "unauthenticated"); code(await probe(service, "/v1/keys/pick", { api: lyra, method: "POST", body: { x: 1 } }), 400, "invalid");

  stage = "options";
  const options = await ui.keys.pickOptions(ticket.id); noSecrets(options);
  check.deepEqual(options, { app: { id: "lyra", name: "Synthetic lyra" }, keys: [{ id: alpha.id, label: "alpha", allowed: true }, { id: beta.id, label: "Beta", allowed: false }, { id: zeta.id, label: "Zeta", allowed: false }] });
  for (const api of [lyra, nova, hivem1nd]) code(await probe(service, `/v1/keys/pick/options?id=${ticket.id}`, { api }), 403, "forbidden");
  code(await probe(service, `/v1/keys/pick/options?id=${randomUUID()}`, { api: cli }), 403, "forbidden");
  await rejects(() => ui.keys.pickOptions(randomUUID()), "not_found");
  const other = await nova.prompts.unlock(); await rejects(() => ui.keys.pickOptions(other.id), "not_found");

  stage = "approve with password";
  await rejects(() => lyra.keys.pickApprove(ticket.id, beta.id, "Beta", password), "forbidden"); await rejects(() => cli.keys.pickApprove(ticket.id, beta.id, "Beta", password), "forbidden");
  await rejects(() => ui.keys.pickApprove(ticket.id, beta.id, "Beta", wrongPassword), "locked"); check.deepEqual(await lyra.prompts.wait(ticket.id), { state: "pending" }); check.deepEqual((await lyra.apps.self()).permissions, []);
  now += 31000; await rejects(() => ui.keys.pickApprove(ticket.id, empty.id, "Empty", password), "not_found"); await rejects(() => ui.keys.pickApprove(ticket.id, login.id, "Synthetic login", password), "not_found"); await rejects(() => ui.keys.pickApprove(ticket.id, randomUUID(), "Beta", password), "not_found");
  check.deepEqual(await lyra.prompts.wait(ticket.id), { state: "pending" });
  check.deepEqual(await ui.keys.pickApprove(ticket.id, beta.id, "Beta", password), { ok: true });
  check.deepEqual(await lyra.prompts.wait(ticket.id), { state: "done", entry: { id: beta.id, label: "Beta" } });
  check.deepEqual(await lyra.prompts.wait(ticket.id), { state: "done", entry: { id: beta.id, label: "Beta" } });
  check.equal((await ui.entries.get(beta.id)).entry.fields.find(field => field.id === "apps").value, "lyra");
  check.deepEqual((await lyra.apps.self()).permissions, [`key:${beta.id}`]);
  check.deepEqual((await lyra.keys.list()).map(row => row.id).sort(), [alpha.id, beta.id].sort());
  check.equal((await lyra.keys.read(beta.id)).key === valueC, true); check.deepEqual(service.prompts.pending(), []);
  await rejects(() => ui.keys.pickApprove(ticket.id, beta.id, "Beta", password), "not_pending"); await rejects(() => lyra.keys.pickCancel(ticket.id), "not_pending");
  // Other prompts answer exactly as before.
  const unlockRow = await lyra.prompts.unlock(); check.deepEqual(await lyra.prompts.wait(unlockRow.id), { state: "done" });

  stage = "approve an allowed key and Hello";
  const second = await lyra.keys.pick(); check.equal(second.id !== ticket.id, true);
  check.deepEqual((await ui.keys.pickOptions(second.id)).keys.find(row => row.id === alpha.id), { id: alpha.id, label: "alpha", allowed: true });
  helloRefused = true; await rejects(() => ui.keys.pickApproveWithHello(second.id, alpha.id, "alpha", "42"), "cancelled"); check.equal(helloWindow, 42n); check.deepEqual(await lyra.prompts.wait(second.id), { state: "pending" });
  helloRefused = false; check.deepEqual(await ui.keys.pickApproveWithHello(second.id, alpha.id, "alpha", "42"), { ok: true });
  check.deepEqual(await lyra.prompts.wait(second.id), { state: "done", entry: { id: alpha.id, label: "alpha" } });
  check.equal((await ui.entries.get(alpha.id)).entry.fields.find(field => field.id === "apps").value, "lyra"); check.equal((await ui.entries.get(alpha.id)).version, 1);
  check.equal((await lyra.keys.read(alpha.id)).key === valueB, true);

  stage = "a failed approval leaves nothing behind";
  const appsOf = async entry => (await ui.entries.get(entry.id)).entry.fields.find(field => field.id === "apps").value, held = async () => (await lyra.apps.self()).permissions;
  const shown = async entry => (await lyra.keys.list()).some(row => row.id === entry.id), records = () => service.vault.picks.records, unlockedAgain = async () => { await ui.unlock(password); };
  const fresh = async (title, apps = "") => { const entry = apiKey(title, valueA, apps); await ui.entries.save(entry, 0); return entry; };
  const until = async operation => { for (let i = 0; i < 200 && !operation(); i++) await new Promise(done => setTimeout(done, 25)); check.equal(operation(), true); };
  // The app sees and reads nothing of the key, holds what it held, the journal is empty and the pick still waits.
  const nothing = async (entry, pick, permissions) => { check.equal(await appsOf(entry), ""); check.deepEqual(await held(), permissions); check.equal(await shown(entry), false); await rejects(() => lyra.keys.read(entry.id), "not_found"); check.equal(records().length, 0); check.deepEqual(await lyra.prompts.wait(pick.id), { state: "pending" }); };
  const third = await lyra.keys.pick(), gamma = await fresh("Gamma"), gammaKey = `key:${gamma.id}`, before = await held();
  for (const failing of ["grant", "audit", "save"]) { inject = failing; await rejects(() => ui.keys.pickApprove(third.id, gamma.id, "Gamma", password), "unavailable"); await nothing(gamma, third, before); }
  inject = "save"; await rejects(() => ui.keys.pickApproveWithHello(third.id, gamma.id, "Gamma", "42"), "unavailable"); await nothing(gamma, third, before); inject = undefined;
  // The save fails and so does the revoke: the record stays with the granted permission, and the app still sees and reads nothing.
  // The vault cannot be read for recovery meanwhile (as when it locks), so the open that the proof causes decides nothing yet.
  const unreadable = async () => { throw new ServiceError("locked", 423); }; service.vault.listed = unreadable;
  inject = "save,revoke"; await rejects(() => ui.keys.pickApprove(third.id, gamma.id, "Gamma", password), "unavailable"); inject = undefined;
  check.equal(records().length, 1); check.equal((await held()).includes(gammaKey), true); check.equal(await appsOf(gamma), ""); check.equal(await shown(gamma), false); await rejects(() => lyra.keys.read(gamma.id), "not_found");
  // The entry could not be read to know whether the save landed: the wait ends cancelled, the permission stays recorded.
  check.deepEqual(await lyra.prompts.wait(third.id), { state: "cancelled" });
  delete service.vault.listed;
  // A new pick settles the leftover first, then finishes: the waiter hears done only now, when the entry was saved.
  const third2 = await lyra.keys.pick(); check.deepEqual(await ui.keys.pickApprove(third2.id, gamma.id, "Gamma", password), { ok: true });
  check.deepEqual(await lyra.prompts.wait(third2.id), { state: "done", entry: { id: gamma.id, label: "Gamma" } }); check.equal(await appsOf(gamma), "lyra"); check.deepEqual(await held(), [...before, gammaKey]);
  check.equal(await shown(gamma), true); check.equal((await lyra.keys.read(gamma.id)).key === valueA, true); check.equal(records().length, 0);
  // A completed pick answers only the app that asked.
  await rejects(() => nova.prompts.wait(third2.id), "not_found"); await rejects(() => hivem1nd.prompts.wait(third2.id), "not_found");
  // A permission the app held before the pick survives every failure.
  const omega = await fresh("Omega"), omegaKey = `key:${omega.id}`, fourth = await lyra.keys.pick(); await service.apps.grant("lyra", omegaKey); const heldBefore = await held();
  for (const failing of ["audit", "save", "save,revoke"]) { inject = failing; await rejects(() => ui.keys.pickApprove(fourth.id, omega.id, "Omega", password), "unavailable"); await nothing(omega, fourth, heldBefore); }
  inject = undefined; check.equal(heldBefore.includes(omegaKey), true);
  // The person approves the key they saw: another title is a conflict, and the options then carry the new one.
  await ui.entries.save({ ...(await ui.entries.get(zeta.id)).entry, title: "Zeta renamed" }, (await ui.entries.get(zeta.id)).version);
  await rejects(() => ui.keys.pickApprove(fourth.id, zeta.id, "Zeta", password), "not_pending"); await rejects(() => ui.keys.pickApproveWithHello(fourth.id, zeta.id, "Zeta", "42"), "not_pending");
  check.equal(await appsOf(zeta), "nova"); check.deepEqual(await held(), heldBefore); check.deepEqual(await lyra.prompts.wait(fourth.id), { state: "pending" });
  check.deepEqual((await ui.keys.pickOptions(fourth.id)).keys.find(row => row.id === zeta.id), { id: zeta.id, label: "Zeta renamed", allowed: false });
  // A request that ends while the proof is being given saves nothing.
  expireInHello = true; await rejects(() => ui.keys.pickApproveWithHello(fourth.id, zeta.id, "Zeta renamed", "42"), "not_pending"); expireInHello = false;
  check.equal(await appsOf(zeta), "nova"); check.deepEqual(await held(), heldBefore); check.deepEqual(await lyra.prompts.wait(fourth.id), { state: "expired" }); check.equal(records().length, 0);
  const fifth = await lyra.keys.pick(); check.deepEqual(await ui.keys.pickApprove(fifth.id, zeta.id, "Zeta renamed", password), { ok: true });
  check.deepEqual(await lyra.prompts.wait(fifth.id), { state: "done", entry: { id: zeta.id, label: "Zeta renamed" } }); check.equal(await appsOf(zeta), "nova,lyra"); check.deepEqual(await held(), [...heldBefore, `key:${zeta.id}`]);
  // A key the app is already listed in without the permission: the grant commits, and a failed grant leaves it as it was.
  const sigma = await fresh("Sigma", "lyra"), sixth = await lyra.keys.pick(); check.equal(await shown(sigma), true); const heldSigma = await held();
  inject = "grant"; await rejects(() => ui.keys.pickApprove(sixth.id, sigma.id, "Sigma", password), "unavailable"); inject = undefined; check.deepEqual(await held(), heldSigma); check.deepEqual(await lyra.prompts.wait(sixth.id), { state: "pending" });
  check.deepEqual(await ui.keys.pickApprove(sixth.id, sigma.id, "Sigma", password), { ok: true }); check.deepEqual(await held(), [...heldSigma, `key:${sigma.id}`]); check.equal(records().length, 0);

  stage = "the pick is done once the entry is saved";
  // The prompt ends right after the entry save (a dismiss that reached it first): the entry holds the app, so the waiter hears done.
  const kappa = await fresh("Kappa"), seventh = await lyra.keys.pick(); inject = "saveThenEnd";
  check.deepEqual(await ui.keys.pickApprove(seventh.id, kappa.id, "Kappa", password), { ok: true }); inject = undefined;
  check.deepEqual(await lyra.prompts.wait(seventh.id), { state: "done", entry: { id: kappa.id, label: "Kappa" } }); check.equal(await appsOf(kappa), "lyra"); check.equal((await held()).includes(`key:${kappa.id}`), true); check.equal((await lyra.keys.read(kappa.id)).key === valueA, true);
  // The vault locks during the entry save, after its write: the outcome cannot be known, so the wait says cancelled and the permission the person approved is kept (the accepted residual).
  // The next open reads the entry, finds the app in it and keeps the permission.
  const lambda = await fresh("Lambda"), eighth = await lyra.keys.pick(); inject = "saveThenLock"; await rejects(() => ui.keys.pickApprove(eighth.id, lambda.id, "Lambda", password), "locked"); inject = undefined;
  check.deepEqual(await lyra.prompts.wait(eighth.id), { state: "cancelled" }); await unlockedAgain(); await until(() => records().length === 0);
  check.equal((await held()).includes(`key:${lambda.id}`), true); check.equal(await appsOf(lambda), "lyra"); check.equal((await lyra.keys.read(lambda.id)).key === valueA, true);
  stage = "one end for a pick whose approval is in flight";
  // A waiter is in flight while a lock or the end of the time lands during the approval; it hears one end, and a second wait on the ticket hears the same.
  const lines = async () => (await readFile(join(home, "logs", "events.jsonl"), "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line));
  const flying = async (entry, mode, state) => {
    const pick = await lyra.keys.pick(); service.prompts.limits.waitMs = 20000; const waiter = lyra.prompts.wait(pick.id); await until(() => service.prompts.sleepers.size > 0);
    inject = mode; await ui.keys.pickApprove(pick.id, entry.id, entry.title, password).then(() => undefined, () => undefined); inject = undefined;
    const heard = await waiter.then(row => row, error => ({ state: error.code })); service.prompts.limits.waitMs = 5; if (mode.toLowerCase().includes("lock")) await unlockedAgain();
    check.equal(heard.state, state); check.deepEqual(await lyra.prompts.wait(pick.id), heard); return pick;
  };
  // The lock lands while the permission is written, before the commit: cancelled, and the permission is taken back.
  const nu = await fresh("Nu"); await flying(nu, "lockInGrant", "cancelled"); check.equal(await appsOf(nu), ""); check.equal((await held()).includes(`key:${nu.id}`), false); check.equal(records().length, 0);
  // The time ends while the permission is written, before the commit: expired.
  const xi = await fresh("Xi"); await flying(xi, "expireInGrant", "expired"); check.equal(await appsOf(xi), ""); check.equal((await held()).includes(`key:${xi.id}`), false); check.equal(records().length, 0);
  // The key already lists the app: the permission write is the commit, so a lock that lands in it still ends done.
  const omicron = await fresh("Omicron", "lyra"); await flying(omicron, "lockInGrant", "done"); check.equal((await held()).includes(`key:${omicron.id}`), true);
  // The time ends during the entry save, after the commit: done, not expired.
  const pi = await fresh("Pi"); await flying(pi, "saveThenExpire", "done"); check.equal(await appsOf(pi), "lyra"); check.equal((await held()).includes(`key:${pi.id}`), true);
  // The time ends during the permission write of a listed key: done.
  const rho = await fresh("Rho", "lyra"); await flying(rho, "expireInGrant", "done"); check.equal((await held()).includes(`key:${rho.id}`), true);
  // The lock lands during the entry save and the outcome cannot be known: cancelled for both waits (the residual is in the Lambda case above).
  const tau = await fresh("Tau"); await flying(tau, "saveThenLock", "cancelled"); await until(() => records().length === 0);
  // A pending ordinary prompt for the same app and key is closed as done when the pick ends done, so its later approval or expiry cannot take the permission back.
  const phi = await fresh("Phi"); const oldAsk = service.prompts.key({ id: "lyra", name: "Synthetic lyra" }, { entry: phi.id, label: "Phi" });
  const phiPick = await lyra.keys.pick(); check.deepEqual(await ui.keys.pickApprove(phiPick.id, phi.id, "Phi", password), { ok: true });
  check.deepEqual(await lyra.prompts.wait(oldAsk.id), { state: "done" }); await rejects(() => ui.keys.approve(oldAsk.id, password), "not_pending");
  now += PROMPT_LIMITS.expiresMs; service.prompts.sweep(); check.equal((await held()).includes(`key:${phi.id}`), true); check.equal((await lyra.keys.read(phi.id)).key === valueA, true);
  // An ordinary key approval never takes back a permission it did not grant: the prompt ends while the grant is written, and the permission the app already held stays.
  const chi = await fresh("Chi", "lyra"); await service.apps.grant("lyra", `key:${chi.id}`); const chiAsk = service.prompts.key({ id: "lyra", name: "Synthetic lyra" }, { entry: chi.id, label: "Chi" });
  inject = "expireInGrant"; await rejects(() => ui.keys.approve(chiAsk.id, password), "not_pending"); inject = undefined; check.equal((await held()).includes(`key:${chi.id}`), true);
  // The audit says what happened: allowed for a pick that ended done, failed for one that did not, one outcome line each and no generic error line for the same request.
  const outcomes = async operation => { const before = (await lines()).length; await operation(); return (await lines()).slice(before).filter(line => line.event === "pick_approve").map(line => line.fields.outcome); };
  const psi = await fresh("Psi"), psiPick = await lyra.keys.pick(), omega2 = await fresh("Omega two");
  check.deepEqual(await outcomes(() => ui.keys.pickApprove(psiPick.id, psi.id, "Psi", password)), ["approving", "allowed"]);
  const omegaPick = await lyra.keys.pick(); inject = "save"; check.deepEqual(await outcomes(() => ui.keys.pickApprove(omegaPick.id, omega2.id, "Omega two", password).catch(() => undefined)), ["approving", "failed"]); inject = undefined;
  await lyra.keys.pickCancel(omegaPick.id);
  // The audit sink breaks with a waiter in flight: the waiter never hears done, and nothing stays allowed.
  const mu = await fresh("Mu"), ninth = await lyra.keys.pick();
  service.prompts.limits.waitMs = 20000; const waiter = lyra.prompts.wait(ninth.id).then(row => row.state, error => error.code); await until(() => service.prompts.sleepers.size > 0);
  breakLog = true; const refusedAudit = await probe(service, "/v1/keys/pick/approve/hello", { api: ui, method: "POST", body: { id: ninth.id, entry: mu.id, hwnd: "42", label: "Mu" } }); breakLog = false;
  check.equal(refusedAudit.status >= 500, true); noSecrets(refusedAudit.value);
  check.equal(["cancelled", "locked", "unavailable"].includes(await waiter), true); service.prompts.limits.waitMs = 5;
  await rm(join(home, "logs", "events.jsonl"), { recursive: true, force: true }); await rename(join(home, "logs", "events.old"), join(home, "logs", "events.jsonl")); await unlockedAgain();
  check.deepEqual(await lyra.prompts.wait(ninth.id), { state: "cancelled" }); check.equal(await appsOf(mu), ""); check.equal(await shown(mu), false); check.equal((await held()).includes(`key:${mu.id}`), false); check.equal(records().length, 0);

  stage = "nothing slow after the commit";
  // A journal drop that never finishes holds neither the waiter's answer nor the next approval, and the record it leaves behind is harmless.
  const stalled = async operation => { let timer; try { return await Promise.race([operation(), new Promise((_, fail) => { timer = setTimeout(() => fail(new Error("stalled")), 8000); })]); } finally { clearTimeout(timer); } };
  const journal0 = service.vault.picks; journal0.drop = record => { journal0.records = journal0.records.filter(row => row.entry !== record.entry); return new Promise(() => undefined); };
  const upsilon = await fresh("Upsilon"), upsilonPick = await lyra.keys.pick(); service.prompts.limits.waitMs = 20000;
  const upsilonWaiter = lyra.prompts.wait(upsilonPick.id); await until(() => service.prompts.sleepers.size > 0);
  check.deepEqual(await stalled(() => ui.keys.pickApprove(upsilonPick.id, upsilon.id, "Upsilon", password)), { ok: true });
  check.deepEqual(await stalled(() => upsilonWaiter), { state: "done", entry: { id: upsilon.id, label: "Upsilon" } }); service.prompts.limits.waitMs = 5;
  const chiPick = await lyra.keys.pick(), psi2 = await fresh("Psi two");
  check.deepEqual(await stalled(() => ui.keys.pickApprove(chiPick.id, psi2.id, "Psi two", password)), { ok: true });
  check.deepEqual(await stalled(() => lyra.prompts.wait(chiPick.id)), { state: "done", entry: { id: psi2.id, label: "Psi two" } });
  check.equal(records().length, 0); delete service.vault.picks.drop; 
  // An HTTP cancel and an HTTP dismiss sent while the approval is in flight wait behind it in the queue: the approval that passed proof commits, and both answer not_pending.
  const held2 = await fresh("Held"), flightPick = await lyra.keys.pick();
  let open; gate = new Promise(done => { open = done; }); holding = false; inject = "hold";
  const approval = ui.keys.pickApprove(flightPick.id, held2.id, "Held", password); await until(() => holding); inject = undefined;
  const cancelled = lyra.keys.pickCancel(flightPick.id).then(() => "ok", error => error.code), dismissed2 = ui.prompts.dismiss(flightPick.id).then(() => "ok", error => error.code);
  await new Promise(done => setTimeout(done, 200)); open();
  check.deepEqual(await stalled(() => approval), { ok: true }); check.equal(await stalled(() => cancelled), "not_pending"); check.equal(await stalled(() => dismissed2), "not_pending");
  check.deepEqual(await lyra.prompts.wait(flightPick.id), { state: "done", entry: { id: held2.id, label: "Held" } }); check.equal(await appsOf(held2), "lyra"); check.equal((await held()).includes(`key:${held2.id}`), true);
  // A request has exactly its own audit lines (the ticket, the proof, the approval before and after the commit, the wait) and no generic duplicate: nothing is filtered by event name.
  const rows = async operation => { const before = (await lines()).length; await operation(); return (await lines()).slice(before).map(line => `${line.event}:${line.fields.outcome}`); };
  const lambda2 = await fresh("Lambda two"); let exactPick;
  check.deepEqual(await rows(async () => { exactPick = await lyra.keys.pick(); await ui.keys.pickApprove(exactPick.id, lambda2.id, "Lambda two", password); await lyra.prompts.wait(exactPick.id); }), ["pick_request:allowed", "unlock:allowed", "pick_approve:approving", "pick_approve:allowed", "request:allowed"]);
  // The final outcome line fails after the commit: the vault locks and the answer says so, while the pick stays done and the access is kept.
  const theta = await fresh("Theta"), thetaPick = await lyra.keys.pick(); service.prompts.limits.waitMs = 20000;
  const thetaWaiter = lyra.prompts.wait(thetaPick.id); await until(() => service.prompts.sleepers.size > 0); inject = "auditLast";
  const thetaRows = await rows(() => rejects(() => ui.keys.pickApprove(thetaPick.id, theta.id, "Theta", password), "locked")); inject = undefined;
  check.deepEqual(await thetaWaiter, { state: "done", entry: { id: theta.id, label: "Theta" } }); service.prompts.limits.waitMs = 5;
  check.equal(thetaRows.includes("pick_approve:allowed"), false); await rejects(() => lyra.keys.list(), "locked"); await unlockedAgain();
  check.equal(await appsOf(theta), "lyra"); check.equal((await held()).includes(`key:${theta.id}`), true); check.equal((await lyra.keys.read(theta.id)).key === valueA, true); check.equal(records().length, 0);

  stage = "dismiss, app cancel, lock and expiry";
  const dismissed = await lyra.keys.pick(); await ui.prompts.dismiss(dismissed.id); check.deepEqual(await lyra.prompts.wait(dismissed.id), { state: "cancelled" });
  const own = await lyra.keys.pick(); check.equal(own.id !== dismissed.id, true);
  await rejects(() => hivem1nd.keys.pickCancel(own.id), "not_found"); await rejects(() => lyra.keys.pickCancel(randomUUID()), "not_found"); await rejects(() => nova.keys.pickCancel(own.id), "not_found");
  check.deepEqual(await lyra.prompts.wait(own.id), { state: "pending" });
  check.deepEqual(await lyra.keys.pickCancel(own.id), { ok: true }); check.deepEqual(await lyra.prompts.wait(own.id), { state: "cancelled" }); check.deepEqual(service.prompts.pending(), []);
  const locking = await lyra.keys.pick(); await ui.lock(); check.deepEqual(await lyra.prompts.wait(locking.id), { state: "cancelled" });
  code(await probe(service, "/v1/keys/pick", { api: lyra, method: "POST", body: {} }), 423, "locked"); await rejects(() => lyra.keys.pick(), "locked"); await ui.unlock(password);
  // A pick that ran out of time before the vault locked answers expired, not cancelled.
  const late = await lyra.keys.pick(); now += PROMPT_LIMITS.expiresMs; await ui.lock(); check.deepEqual(await lyra.prompts.wait(late.id), { state: "expired" }); await ui.unlock(password);
  const expiring = await lyra.keys.pick(); now += PROMPT_LIMITS.expiresMs; check.deepEqual(await lyra.prompts.wait(expiring.id), { state: "expired" }); await rejects(() => lyra.keys.pickCancel(expiring.id), "not_pending");
  await rejects(() => ui.keys.pickApprove(expiring.id, beta.id, "Beta", password), "not_pending");

  stage = "limits and audit";
  for (let i = 0; i < PROMPT_LIMITS.perApp; i++) service.prompts.key({ id: "lyra", name: "Synthetic lyra" }, { entry: randomUUID(), label: "Synthetic" });
  await rejects(() => lyra.keys.pick(), "limited");
  const logs = await readFile(join(home, "logs", "events.jsonl"), "utf8"); noSecrets(logs);
  for (const name of ["pick_request", "pick_cancel", "pick_approve"]) check.equal(logs.includes(`"event":"${name}"`), true);
  stage = "a restart with a record left";
  await unlockedAgain(); service.prompts.limits.perApp = 50;
  const eps1 = await fresh("Eps one"), eps2 = await fresh("Eps two"), eps3 = await fresh("Eps three"), eps4 = await fresh("Eps four");
  // eps1 did not finish: the entry save and the revoke failed, so the permission is granted and the app is not in the entry.
  service.vault.listed = unreadable; const pickA = await lyra.keys.pick(); inject = "save,revoke"; await rejects(() => ui.keys.pickApprove(pickA.id, eps1.id, "Eps one", password), "unavailable"); inject = undefined; check.deepEqual(await lyra.prompts.wait(pickA.id), { state: "cancelled" });
  // eps2 finished, but its record could not be dropped: the app is in the entry and holds the permission.
  service.vault.picks.drop = async () => undefined; const pickB = await lyra.keys.pick(); check.deepEqual(await ui.keys.pickApprove(pickB.id, eps2.id, "Eps two", password), { ok: true }); delete service.vault.picks.drop;
  check.equal(records().length, 2); const journal = await readFile(join(home, "secrets", "pick.json"), "utf8"); noSecrets(journal);
  check.deepEqual(JSON.parse(journal).records.map(row => Object.keys(row).sort().join()), ["app,entry", "app,entry"]);
  await service.shutdown();
  const again = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 }, routes: table }); services.push(again);
  const ui2 = await as("vault-app"), lyra2 = await as("lyra"), appsIn = async entry => (await ui2.entries.get(entry.id)).entry.fields.find(field => field.id === "apps").value, permissionsOf = () => again.apps.list().find(row => row.id === "lyra").permissions;
  // Started locked: the records are read back and nothing is decided yet; the permission alone shows and reads nothing.
  check.equal(again.vault.picks.records.length, 2); check.equal(permissionsOf().includes(`key:${eps1.id}`), true);
  // The vault opens while the app keeps reading and listing: no answer carries the key of the pick that did not finish.
  const racers = []; for (let i = 0; i < 8; i++) racers.push(lyra2.keys.read(eps1.id).then(row => row.key, error => error.code), lyra2.keys.list().then(rows => rows.some(row => row.id === eps1.id), error => error.code));
  const raced = await Promise.all([...racers, ui2.unlock(password)]); check.equal(raced.some(result => result === valueA || result === true), false);
  await until(() => again.vault.picks.records.length === 0);
  check.equal(permissionsOf().includes(`key:${eps1.id}`), false); check.equal(await appsIn(eps1), ""); await rejects(() => lyra2.keys.read(eps1.id), "not_found");
  check.equal(permissionsOf().includes(`key:${eps2.id}`), true); check.equal(await appsIn(eps2), "lyra"); check.equal((await lyra2.keys.read(eps2.id)).key === valueA, true);
  check.deepEqual(JSON.parse(await readFile(join(home, "secrets", "pick.json"), "utf8")).records, []);
  // A grant racing a revoke, and racing a recovery, keeps both changes in memory and on disk.
  const saved = async () => { const reloaded = new Apps(home); await reloaded.load(); return reloaded.list().find(row => row.id === "lyra").permissions; };
  await again.apps.grant("lyra", `key:${eps1.id}`); await Promise.all([again.apps.revoke("lyra", `key:${eps1.id}`), again.apps.grant("lyra", `key:${eps3.id}`)]);
  check.deepEqual([permissionsOf().includes(`key:${eps1.id}`), permissionsOf().includes(`key:${eps3.id}`)], [false, true]); check.deepEqual((await saved()).filter(item => [eps1.id, eps3.id].some(entry => item === `key:${entry}`)), [`key:${eps3.id}`]);
  await again.apps.grant("lyra", `key:${eps1.id}`); await again.vault.picks.add({ app: "lyra", entry: eps1.id });
  await Promise.all([again.vault.picks.recover(again.apps, again.vault), again.apps.grant("lyra", `key:${eps4.id}`)]);
  for (const list of [permissionsOf(), await saved()]) check.deepEqual([list.includes(`key:${eps1.id}`), list.includes(`key:${eps3.id}`), list.includes(`key:${eps4.id}`), list.includes(`key:${eps2.id}`)], [false, true, true, true]);
  check.equal(again.vault.picks.records.length, 0);
  // An unreadable journal does not stop the service: it is moved aside, reported, and the service starts with none.
  // A journal write still in flight at shutdown finishes before the lock is released, so the old service cannot overwrite a record the next one wrote.
  // The real drop and the real write are used; only the write queue is held shut for a moment.
  const oldJournal = again.vault.picks; let openWrite; oldJournal.writing = new Promise(done => { openWrite = done; });
  const dropping = oldJournal.drop({ app: "lyra", entry: eps1.id }); let stopped = false; const stopping = again.shutdown().then(() => { stopped = true; });
  await new Promise(done => setTimeout(done, 300)); check.equal(stopped, false); openWrite(); await stopping; await dropping;
  const next = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 }, routes: table }); services.push(next);
  await next.vault.picks.add({ app: "lyra", entry: eps2.id }); await new Promise(done => setTimeout(done, 300));
  check.deepEqual(JSON.parse(await readFile(join(home, "secrets", "pick.json"), "utf8")).records, [{ app: "lyra", entry: eps2.id }]);
  await next.shutdown(); await writeFile(join(home, "secrets", "pick.json"), "{not a journal");
  const last = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 }, routes: table }); services.push(last);
  check.equal(last.vault.picks.records.length, 0); check.equal((await readdir(join(home, "secrets"))).some(name => name.startsWith("pick.json.bad-")), true);
  check.equal((await readFile(join(home, "logs", "events.jsonl"), "utf8")).includes('"event":"pick_journal"'), true);
  for (const api of clients) await api.close().catch(() => undefined); await last.shutdown();
  console.log(`Vault pick service: ${checks} checks passed.`);
} catch (error) {
  console.error(`Vault pick service failed at ${stage}: ${error instanceof ServiceError || error instanceof VaultClientError ? error.code : "assertion"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*pick\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  throw new Error("pick service check failed");
} finally {
  for (const api of clients) await api.close().catch(() => undefined); for (const service of services) await service.shutdown();
  assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true });
}
