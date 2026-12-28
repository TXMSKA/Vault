import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { main } from "../../cli/src/main.ts";
import { quantumUrls, QUANTUM_DEFAULTS } from "../../cli/src/quantum.ts";
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-quantum-cli-")), calls = [], launches = [], lines = [], answers = [], previous = Object.fromEntries(["VAULT_HOME", "VAULT_QUANTUM_API", "VAULT_QUANTUM_SITE", "LC_ALL"].map(name => [name, process.env[name]])), originalSpawn = childProcess.spawn;
const account = "synthetic@example.invalid", url = "https://cosmic.example.invalid/authorize?appId=vault", status = { configured: true, origin: "quantum", account, storage: { used: 120, pool: 1000 }, folder: null, lastSynced: null, computers: [], pending: 0, conflicts: 0, failure: null };
let tty = true;
const io = { isTTY: () => tty, async ask() { return answers.shift() ?? "no"; }, write(value) { lines.push(value); }, error(value) { lines.push(value); }, out(value) { lines.push(value); }, err(value) { lines.push(value); } };
let checks = 0, stage = "URL flags", waiting = 0, failure, blockNow = false, acceptanceMode = "ready", waitResult = "account";
const server = createServer(async (request, response) => {
  const parts = []; for await (const bytes of request) parts.push(bytes); const body = parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : undefined;
  const { proof, ...rest } = body ?? {}; calls.push({ method: request.method, path: request.url, body: body && rest, proof }); let result = { ok: true };
  if (request.url === "/v1/health") result = { ok: true, pid: process.pid };
  else if (request.url === "/v1/status") result = { created: true, unlocked: true, present: 1, idleMs: 1000 };
  else if (request.url === "/v1/sync/quantum/signin") { waiting = 0; result = { url, id: "synthetic-signin-id" }; }
  else if (request.url === "/v1/sync/quantum/acceptance") { if (acceptanceMode === "missing") { response.statusCode = 401; result = { error: { code: "sync_signin_required" } }; } else { waiting = 0; result = { url: "https://cosmic.example.invalid/privacy", id: "synthetic-acceptance-id" }; } }
  else if (request.url === "/v1/sync/quantum/wait") { if (waitResult === "account") result = waiting++ ? { account } : { pending: true }; else { response.statusCode = 400; result = { error: { code: waitResult } }; } }
  else if (request.url === "/v1/sync") result = status;
  else if (request.url === "/v1/account") result = { signedIn: true, email: account, displayName: null, sync: status.configured, managedSync: status.managedSync ?? null, storage: status.storage, storageStale: false, lastSynced: status.lastSynced, computers: status.computers.length, pending: status.pending, conflicts: status.conflicts, problem: status.failure?.cause ?? null };
  else if (request.url === "/v1/sync/now") { if (blockNow) { response.statusCode = 403; result = { error: { code: "sync_acceptance_required" } }; } else result = status; }
  else if (["/v1/sync/setup", "/v1/sync/join", "/v1/sync/switch"].includes(request.url)) result = status;
  if (failure && request.url === "/v1/sync/quantum/signout") { response.statusCode = 409; result = { error: { code: failure } }; }
  response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(result));
});
const command = async (args, input = [], interactive = true) => { tty = interactive; lines.length = 0; answers.length = 0; answers.push(...input); return main(["sync", ...args], io); };
try {
  process.env.VAULT_HOME = scratch; process.env.LC_ALL = "en"; delete process.env.VAULT_QUANTUM_API; delete process.env.VAULT_QUANTUM_SITE;
  assert.deepEqual(quantumUrls([]), { api: "https://quantum.txmska.com", site: "https://cosmic.txmska.com" }); assert.deepEqual(QUANTUM_DEFAULTS, quantumUrls([])); assert.deepEqual(quantumUrls(["--api", "http://127.0.0.1:1", "--site", "http://127.0.0.1:2"]), { api: "http://127.0.0.1:1", site: "http://127.0.0.1:2" }); checks += 3;
  for (const args of [["signin", "--api"], ["signin", "--api", "https://api.example.invalid", "--api", "https://other.example.invalid"], ["signin", "--unknown", "value"], ["signin", "--api", "--site"], ["signout", "extra"], ["switch"], ["switch", "folder"], ["switch", "--quantum", "extra"], ["setup", "--quantum", "extra"], ["join", "--quantum", "--wrong"]]) { assert.equal(await command(args), 2); checks++; }
  assert.equal(calls.length, 0); checks++;
  await new Promise(done => server.listen(0, "127.0.0.1", done)); await mkdir(join(scratch, "run")); await mkdir(join(scratch, "secrets", "clients"), { recursive: true });
  await writeFile(join(scratch, "run", "service.json"), JSON.stringify({ version: 1, pid: process.pid, port: server.address().port, serviceVersion: "0.1.0", startedAt: new Date().toISOString() })); await writeFile(join(scratch, "secrets", "clients", "vault-cli.token"), "s".repeat(43), { mode: 0o600 });
  childProcess.spawn = (file, args, options) => { if (["explorer.exe", "open", "xdg-open"].includes(String(file))) { launches.push({ file, args, options }); const child = new EventEmitter(); child.unref = () => {}; return child; } return originalSpawn(file, args, options); }; syncBuiltinESMExports();
  stage = "sign-in and wait polling";
  process.env.VAULT_QUANTUM_API = "https://api.example.invalid"; process.env.VAULT_QUANTUM_SITE = "https://site.example.invalid";
  assert.equal(await command(["signin"]), 0); assert.deepEqual(calls.find(call => call.path.endsWith("/signin")).body, { api: process.env.VAULT_QUANTUM_API, site: process.env.VAULT_QUANTUM_SITE }); assert.equal(calls.filter(call => call.path.endsWith("/wait")).length, 2); assert.equal(lines.includes(url), true); assert.equal(lines.includes(`Signed in as ${account}.`), true); checks += 5;
  // The console's sign-in carries the person's proof: what was typed at the prompt.
  assert.deepEqual(calls.find(call => call.path.endsWith("/signin")).proof, { masterPassword: "no" }); checks++;
  assert.equal(launches.length, 1); assert.equal(launches[0].file, process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open"); assert.deepEqual(launches[0].args, [url]); assert.equal(launches[0].options.shell, false); checks += 4;
  assert.equal(await command(["signin", "--site", "https://other-site.example.invalid", "--api", "https://other-api.example.invalid"]), 0); assert.deepEqual(calls.findLast(call => call.path.endsWith("/signin")).body, { api: "https://other-api.example.invalid", site: "https://other-site.example.invalid" }); checks += 2;
  stage = "Quantum setup, join and switch consent";
  for (const args of [["setup", "--quantum"], ["join", "--quantum"], ["join", "--quantum", "--recovery"], ["switch", "--quantum"]]) { const count = calls.length; assert.equal(await command(args, ["no"]), 1); assert.equal(calls.length, count); assert.equal(lines.some(line => line.includes("Cosmic account on Quantum")), true); checks += 3; }
  assert.equal(await command(["setup", "--quantum"], ["yes"]), 0); assert.deepEqual(calls.findLast(call => call.path === "/v1/sync/setup").body, { quantum: true }); checks += 2;
  for (const recovery of [false, true]) { assert.equal(await command(["join", "--quantum", ...recovery ? ["--recovery"] : []], ["yes", "synthetic-credential"]), 0); const body = calls.findLast(call => call.path === "/v1/sync/join").body; assert.deepEqual(Object.keys(body).sort(), [recovery ? "recovery" : "password", "quantum"].sort()); assert.equal(body.quantum, true); checks += 3; }
  assert.equal(await command(["switch", "--quantum"], ["yes"]), 0); assert.deepEqual(calls.findLast(call => call.path === "/v1/sync/switch").body, {}); checks += 2;
  stage = "status and localized errors";
  for (const language of ["en", "es"]) { process.env.LC_ALL = language; assert.equal(await command(["status"]), 0); assert.equal(lines.some(line => line.startsWith(language === "en" ? "Origin: quantum" : "Origen: quantum")), true); assert.equal(lines.some(line => line.includes(account)), true); assert.equal(lines.some(line => line.includes("120 / 1000 bytes")), true); checks += 4; }
  status.storage.pool = null; assert.equal(await command(["status"]), 0); assert.equal(lines.some(line => line.includes("sin límite")), true); checks += 2;
  for (const language of ["en", "es"]) { process.env.LC_ALL = language; assert.equal(await command(["setup", "--quantum"], ["no"]), 1); assert.equal(lines.some(line => line.includes(language === "en" ? "Quantum cannot read them" : "Quantum no puede leerlas")), true); checks += 2; }
  process.env.LC_ALL = "en";
  for (const code of ["sync_signin_required", "sync_acceptance_required", "sync_plan_required", "sync_storage_full", "sync_dataset_exists", "sync_signin_failed", "sync_signin_timeout"]) { failure = code; assert.equal(await command(["signout"]), 1); assert.equal(lines.some(line => line.includes("could not complete the operation")), false); checks += 2; }
  stage = "contract status notices";
  const policyUrl = "https://site.example.invalid/terms"; status.missingPolicies = [{ id: "terms", version: "2026-10-09", path: "/terms", url: policyUrl }];
  for (const language of ["en", "es"]) { process.env.LC_ALL = language; for (const allowed of [true, false]) { status.managedSync = allowed; await command(["status"]); assert.equal(lines.some(line => line.includes(language === "en" ? allowed ? "Managed sync: allowed." : "Managed sync: plan required." : allowed ? "permitida" : "requiere un plan")), true); assert.equal(lines.some(line => line.includes(policyUrl)), true); checks += 2; } for (const code of ["sync_acceptance_required", "sync_signin_required"]) { status.failure = { writer: null, cause: code }; await command(["status"]); assert.equal(lines.some(line => line.includes(code === "sync_signin_required" ? "vault sync signin" : language === "en" ? "Accept the current account policies" : "aceptar las")), true); checks++; } }
  status.failure = null; status.missingPolicies = []; process.env.LC_ALL = "en";
  stage = "acceptance handoff";
  blockNow = true; const launched = launches.length, root = "https://cosmic.example.invalid/";
  assert.equal(await command(["now"]), 1); assert.equal(launches.length, launched + 1); assert.deepEqual(launches.at(-1).args, [root]); assert.equal(calls.filter(call => call.path === "/v1/sync/quantum/acceptance").length, 1); assert.deepEqual(calls.find(call => call.path === "/v1/sync/quantum/acceptance").body, {}); assert.equal(calls.filter(call => call.path === "/v1/sync/quantum/wait").length > 0, true); assert.equal(lines.includes(root), true); assert.equal(lines.some(line => line.includes("Retry the original command.")), true); assert.equal(lines.includes("Sync finished. This computer is up to date."), false); assert.equal(lines.some(line => line.includes("could not complete the operation")), false); checks += 10;
  process.env.LC_ALL = "es"; assert.equal(await command(["now"]), 1); assert.equal(launches.length, launched + 2); assert.deepEqual(launches.at(-1).args, ["https://cosmic.example.invalid/es/"]); assert.equal(lines.some(line => line.includes("comando original")), true); checks += 4;
  process.env.LC_ALL = "en"; const quiet = launches.length, quietCalls = calls.length; assert.equal(await command(["now"], [], false), 1); assert.equal(launches.length, quiet); assert.equal(calls.slice(quietCalls).some(call => call.path === "/v1/sync/quantum/acceptance"), false); assert.equal(lines.some(line => line.includes("Accept the current account policies")), true); checks += 4;
  waitResult = "expired"; assert.equal(await command(["now"]), 1); assert.equal(lines.some(line => line.includes("expired")), true); assert.equal(lines.some(line => line.includes("sign-in failed") || line.includes("sign-in timed out")), false); checks += 3;
  waitResult = "cancelled"; assert.equal(await command(["now"]), 1); assert.equal(lines.includes("Cancelled. Nothing was changed."), true); assert.equal(lines.some(line => line.includes("sign-in failed")), false); checks += 3;
  waitResult = "account"; acceptanceMode = "missing"; const beforeMissing = launches.length; assert.equal(await command(["now"]), 1); assert.equal(launches.length, beforeMissing); assert.equal(lines.some(line => line.includes("vault sync signin")), true); checks += 3;
  acceptanceMode = "ready"; const statusLaunches = launches.length; await command(["status"]); await command(["status"]); assert.equal(launches.length, statusLaunches); checks++;
  blockNow = false; status.missingPolicies = [{ id: "beta", version: "2026-10-26", path: "/beta", url: "https://site.example.invalid/beta" }]; status.failure = null; const betaLaunches = launches.length, betaAcceptance = calls.filter(call => call.path === "/v1/sync/quantum/acceptance").length; assert.equal(await command(["now"]), 0); assert.equal(lines.includes("Sync finished. This computer is up to date."), true); assert.equal(launches.length, betaLaunches); assert.equal(calls.filter(call => call.path === "/v1/sync/quantum/acceptance").length, betaAcceptance); checks += 4;
  status.missingPolicies = [{ id: "privacy", version: "2026-11-06", path: "/privacy", url: "https://site.example.invalid/privacy" }]; assert.equal(await command(["status"]), 0); assert.equal(lines.some(line => line.includes("privacy") && line.includes("2026-11-06") && line.includes("https://site.example.invalid/privacy")), true); checks += 2;
  status.missingPolicies = []; status.failure = null; assert.equal(await command(["status"]), 0); assert.equal(lines.some(line => line.includes("Acceptance required")), false); checks += 2;
  failure = undefined; assert.equal(await command(["signout"]), 0); assert.equal(lines.includes("Signed out of Quantum."), true); checks += 2;
  console.log(`Quantum CLI: ${checks} checks passed.`);
} catch { console.error(`Quantum CLI failed at ${stage}.`); throw new Error("quantum CLI check failed"); }
finally { childProcess.spawn = originalSpawn; syncBuiltinESMExports(); for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value; await new Promise(done => server.close(done)); assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 10 }); }
