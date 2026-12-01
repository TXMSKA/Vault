import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Sync } from "../src/sync.ts";
import { QuantumAuth } from "../src/quantum.ts";
import { ServiceError } from "../src/errors.ts";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-acceptance-"));
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const privacy = { id: "privacy", path: "/privacy", version: "synthetic" };
let checks = 0, stage = "origin";
const check = (actual, expected) => { checks++; assert.equal(actual, expected); };
function make(site = "https://accounts.example.invalid", language = "en") {
  let clock = Date.now(), revision = 1, current = { account: "qa@example.invalid", accountId: "qa-account", api: "https://api.example.invalid", site };
  let boot = { managedSync: true, missingPolicies: [privacy], storage: { used: 0, pool: 1 } };
  const vault = { memory: { ticket: () => 0, get() { throw new Error("locked"); } }, store: { envelope: async () => ({ state: null, version: 0 }) } };
  const sync = new Sync(scratch, vault, () => clock, async () => {}, () => {}, () => language);
  const quantum = sync.quantum;
  quantum.identity = () => { if (!current) throw new ServiceError("sync_signin_required", 401); return { ...current }; };
  quantum.authRevision = () => revision;
  quantum.dropBootstrap = async () => {};
  quantum.bootstrap = async () => structuredClone(boot);
  quantum.signOut = async () => { current = null; revision++; return { ok: true }; };
  quantum.requirements = async () => ({ ids: ["privacy"], retryAfter: 0 });
  return { sync, quantum, time(n) { clock += n; } };
}
const code = async promise => { try { const value = await promise; return "account" in value ? "done" : "pending"; } catch (error) { return error.code ?? "operation"; } };

try {
  for (const [site, language, pathname] of [
    ["https://accounts.example.invalid/account", "en", "/"],
    ["https://accounts.example.invalid:8443/account", "es", "/es/"],
  ]) {
    const flow = await make(site, language).sync.acceptance("vault-app"), url = new URL(flow.url);
    check(url.origin, new URL(site).origin); check(url.pathname, pathname); check(url.search, "");
  }

  stage = "refresh profile verification";
  {
    const api = "https://api.example.invalid", accountId = "qa-account", account = "qa@example.invalid";
    const auth = new QuantumAuth(scratch);
    auth.credentials = { api, site: api, deviceId: "synthetic-device", refreshToken: "a".repeat(43), account, accountId };
    auth.save = async () => {};
    const packet = value => ({ status: 200, headers: new Headers(), bytes: Buffer.from(JSON.stringify(value)) });
    const profile = Promise.withResolvers(), checking = Promise.withResolvers();
    let dataRequests = 0;
    auth.raw = async (_api, path) => {
      if (path === "/v1/oauth/token") return packet({ tokenType: "Bearer", expiresIn: 60, deviceId: "synthetic-device", accessToken: "b".repeat(43), refreshToken: "c".repeat(43), account_id: accountId });
      if (path === "/v1/me") { checking.resolve(); return profile.promise; }
      dataRequests++;
      return packet({});
    };
    const first = auth.request(api, "/v1/datasets");
    await checking.promise;
    const second = auth.request(api, "/v1/datasets");
    const beforeVerification = dataRequests;
    profile.resolve(packet({ accountId, email: account }));
    await Promise.all([first, second]);
    check(beforeVerification, 0); check(dataRequests, 2);
  }

  stage = "concurrent expired sessions refresh together";
  {
    const api = "https://api.example.invalid", accountId = "qa-account", account = "qa@example.invalid";
    const auth = new QuantumAuth(scratch);
    auth.credentials = { api, site: api, deviceId: "synthetic-device", refreshToken: "a".repeat(43), account, accountId };
    auth.access = "b".repeat(43);
    auth.save = async () => {};
    const packet = (value, status = 200) => ({ status, headers: new Headers(), bytes: Buffer.from(JSON.stringify(value)) });
    const checking = Promise.withResolvers(), profile = Promise.withResolvers(), responses = [];
    let rotations = 0;
    auth.raw = async (_api, path, init) => {
      if (path === "/v1/oauth/token") { rotations++; return packet({ tokenType: "Bearer", expiresIn: 60, deviceId: "synthetic-device", accessToken: "d".repeat(43), refreshToken: "e".repeat(43), account_id: accountId }); }
      if (path === "/v1/me") { checking.resolve(); return profile.promise; }
      if (init.headers.get("Authorization") === `Bearer ${"b".repeat(43)}`) {
        const response = Promise.withResolvers();
        responses.push(response);
        return response.promise;
      }
      return packet({});
    };
    const pending = Promise.allSettled([auth.request(api, "/v1/datasets"), auth.request(api, "/v1/datasets")]);
    check(responses.length, 2);
    responses[0].resolve(packet({}, 401));
    await checking.promise;
    responses[1].resolve(packet({}, 401));
    await sleep(1);
    profile.resolve(packet({ accountId, email: account }));
    check((await pending).every(item => item.status === "fulfilled"), true); check(rotations, 1);
  }

  stage = "an abandoned caller leaves credential rotation intact";
  {
    const api = "https://api.example.invalid", accountId = "qa-account", account = "qa@example.invalid";
    const auth = new QuantumAuth(scratch);
    auth.credentials = { api, site: api, deviceId: "synthetic-device", refreshToken: "a".repeat(43), account, accountId };
    let saved = 0, reads = 0, refreshSignal;
    auth.save = async () => { saved++; };
    const packet = value => ({ status: 200, headers: new Headers(), bytes: Buffer.from(JSON.stringify(value)) });
    const rotating = Promise.withResolvers(), upstream = Promise.withResolvers();
    auth.raw = async (_api, path, _init, _cap, signal) => {
      if (path === "/v1/oauth/token") { refreshSignal = signal; upstream.resolve(); return rotating.promise; }
      if (path === "/v1/me") return packet({ accountId, email: account });
      reads++;
      return packet({});
    };
    const caller = new AbortController();
    const first = auth.request(api, "/v1/datasets", { signal: caller.signal }).then(() => "completed", error => error.code);
    await upstream.promise;
    const second = auth.request(api, "/v1/datasets");
    caller.abort();
    const rotationAborted = refreshSignal?.aborted ?? false;
    rotating.resolve(packet({ tokenType: "Bearer", expiresIn: 60, deviceId: "synthetic-device", accessToken: "b".repeat(43), refreshToken: "c".repeat(43), account_id: accountId }));
    await second;
    check(rotationAborted, false); check(await first, "sync_unavailable"); check(saved, 1); check(reads, 1);
  }

  stage = "acceptance manager binding";
  {
    const fixture = make(), flow = await fixture.sync.acceptance("vault-app");
    let upstreamReads = 0;
    fixture.quantum.requirements = async () => { upstreamReads++; return { ids: ["privacy"], retryAfter: 0 }; };
    check(await code(fixture.sync.pollQuantum(flow.id, "vault-cli")), "not_found");
    check(upstreamReads, 0);
    check(await code(fixture.sync.pollQuantum(flow.id, "vault-app")), "pending");
    check(upstreamReads, 1);
  }

  stage = "completed acceptance after sign-out";
  {
    const fixture = make(), flow = await fixture.sync.acceptance("vault-app");
    fixture.quantum.requirements = async () => ({ ids: [], retryAfter: 0 });
    fixture.quantum.bootstrap = async () => ({ managedSync: true, missingPolicies: [], storage: { used: 0, pool: 1 } });
    check(await code(fixture.sync.pollQuantum(flow.id, "vault-app")), "done");
    await fixture.sync.signOut();
    check(await code(fixture.sync.pollQuantum(flow.id, "vault-app")), "sync_signin_required");
  }

  stage = "abort";
  {
    const fixture = make(), flow = await fixture.sync.acceptance("vault-app");
    let release = () => {}, upstream, settled = false;
    fixture.quantum.requirements = signal => { upstream = signal; return new Promise(resolve => { release = resolve; }); };
    const controller = new AbortController();
    const polling = fixture.sync.pollQuantum(flow.id, "vault-app", controller.signal).then(value => { settled = true; return value; });
    await sleep(20); controller.abort(); await sleep(100);
    check(settled, true); check(upstream.aborted, true);
    release({ ids: ["privacy"], retryAfter: 0 }); await polling; await sleep(10); fixture.time(2000);
    fixture.quantum.requirements = async () => ({ ids: ["privacy"], retryAfter: 0 });
    check(await code(fixture.sync.pollQuantum(flow.id, "vault-app")), "pending");
  }

  stage = "deadline";
  {
    const fixture = make(), flow = await fixture.sync.acceptance("vault-app");
    fixture.time(300000 - 80);
    let upstream;
    fixture.quantum.requirements = signal => { upstream = signal; return new Promise(() => {}); };
    const result = await Promise.race([code(fixture.sync.pollQuantum(flow.id, "vault-app")), sleep(500).then(() => "timeout")]);
    check(result, "expired"); check(upstream.aborted, true);
  }

  stage = "budget";
  {
    const fixture = make(), flow = await fixture.sync.acceptance("vault-app");
    let done = Promise.resolve();
    fixture.quantum.requirements = async () => { done = sleep(21050).then(() => ({ ids: ["privacy"], retryAfter: 0 })); return done; };
    const started = performance.now(), result = await code(fixture.sync.pollQuantum(flow.id, "vault-app")), elapsed = Math.round(performance.now() - started);
    check(result, "pending"); check(elapsed >= 19000 && elapsed <= 20500, true); await done;
  }

  stage = "join-read";
  for (const where of ["datasets", "dataset"]) {
    const fixture = make(), terms = { id: "terms", path: "/terms", version: "synthetic" }, device = "01234567-89ab-4cde-8fab-0123456789ab", datasetId = "11111111-1111-4111-8111-111111111111";
    fixture.quantum.identity = () => ({ account: "qa@example.invalid", accountId: "qa-account", api: "https://api.example.invalid", site: "https://accounts.example.invalid", deviceId: device });
    fixture.quantum.bootstrap = async () => ({ managedSync: true, missingPolicies: [terms], storage: { used: 0, pool: 1 } });
    fixture.quantum.blocked = () => ({ accountId: "qa-account", api: "https://api.example.invalid", site: "https://accounts.example.invalid", revision: 1, ids: ["privacy"] });
    fixture.quantum.datasets = async () => { if (where === "datasets") throw new ServiceError("sync_acceptance_required", 403); return [datasetId]; };
    fixture.quantum.request = async () => { throw new ServiceError("sync_acceptance_required", 403); };
    let failed = "";
    try { await fixture.sync.join(true, "synthetic-secret", false); } catch (error) { failed = error.code ?? ""; }
    check(failed, "sync_acceptance_required");
    fixture.quantum.requirements = async () => ({ ids: ["terms"], retryAfter: 0 });
    const flow = await fixture.sync.acceptance("vault-app");
    check(await code(fixture.sync.pollQuantum(flow.id, "vault-app")), "done");
  }

  stage = "completion-abort";
  {
    const fixture = make(), flow = await fixture.sync.acceptance("vault-app");
    let release = () => {}, entered = false, upstream;
    fixture.quantum.requirements = async () => ({ ids: [], retryAfter: 0 });
    fixture.quantum.bootstrap = (_now, signal) => { upstream = signal; entered = true; return new Promise(resolve => { release = () => resolve({ managedSync: true, missingPolicies: [], storage: { used: 0, pool: 1 } }); }); };
    const abort = new AbortController(), waiting = code(fixture.sync.pollQuantum(flow.id, "vault-app", abort.signal));
    for (let i = 0; i < 50 && !entered; i++) await sleep(1);
    check(entered, true); abort.abort(); const result = await waiting; release(); await sleep(20);
    let rereads = 0;
    fixture.quantum.requirements = async () => { rereads++; return { ids: ["privacy"], retryAfter: 0 }; };
    fixture.quantum.bootstrap = async () => ({ managedSync: true, missingPolicies: [privacy], storage: { used: 0, pool: 1 } });
    const resumed = await code(fixture.sync.pollQuantum(flow.id, "vault-app"));
    check(result, "pending"); check(upstream?.aborted ?? false, true); check(resumed, "pending"); check(rereads, 1);
  }

  stage = "cadence-wake";
  for (const action of ["cancel", "replace", "stop"]) {
    const fixture = make(), flow = await fixture.sync.acceptance("vault-app");
    fixture.quantum.requirements = async () => ({ ids: ["privacy"], retryAfter: 60000 });
    check(await code(fixture.sync.pollQuantum(flow.id, "vault-app")), "pending");
    const started = performance.now(), waiting = code(fixture.sync.pollQuantum(flow.id, "vault-app"));
    await sleep(20);
    if (action === "cancel") await fixture.sync.cancelAcceptance(flow.id, "vault-app");
    else if (action === "replace") await fixture.sync.acceptance("vault-app");
    else fixture.sync.stop();
    const result = await Promise.race([waiting, sleep(500).then(() => "asleep")]);
    check(result, "cancelled"); check(performance.now() - started < 500, true);
  }
  console.log(`Vault acceptance: ${checks} checks passed.`);
} catch (error) {
  console.error(`Vault acceptance failed at ${stage}: ${error instanceof ServiceError ? error.code : "assertion"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*acceptance\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  throw new Error("acceptance check failed");
} finally { assert.equal(resolve(scratch).startsWith(parent), true); await rm(scratch, { recursive: true, force: true }); }
