import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, mkdir, readFile, rename, rm, lstat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { startService } from "../src/server.ts";
import { connect } from "../../client/src/index.ts";
import { newEntry } from "vault-core";
import { fakeQuantum } from "./fake-quantum.mjs";
import { createFake } from "./fake-app-copy.mjs";

const scratch = await mkdtemp(join(tmpdir(), "service-erase-copy-"));
const password = "Synthetic Cosmic erase password", app = { id: "vault-app", name: "Synthetic copy manager", kind: "cosmic" };
const people = [], requests = [];
let now = Date.now(), site, gateway, fake, scenario = "setup", checks = 0, forced = null;
const check = (actual, expected) => { assert.deepEqual(actual, expected); checks++; };
const reject = async (run, code) => { await assert.rejects(run, { code }); checks++; };
const header = async v => JSON.parse(await readFile(join(v.home, "sync", "state.json"), "utf8"));
const shutdown = async person => { await person.api.close().catch(() => {}); await person.service.shutdown(); };
async function boot(v) {
  v.service = await startService({ home: v.home, now: () => now, idleMs: 1e12, presenceMs: 1e12 });
  v.api = await connect({ home: v.home, app });
}
async function make(name, create = true) {
  const v = { home: join(scratch, name) }; people.push(v);
  await boot(v);
  if (create) await v.api.create(password);
  return v;
}
async function signin(v, address) {
  v.address = address;
  const flow = await v.api.sync.quantum.signIn(site, site);
  const { callback, computer } = gateway.issue(flow.url, address);
  check((await fetch(callback)).ok, true);
  check(await v.api.sync.quantum.wait(flow.id), { account: address });
  v.computer = computer;
}
async function wait(v, id) {
  for (let i = 0; i < 400; i++) {
    const view = await v.api.erase.progress(id);
    if (view.state !== "running") return view;
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error("erase_timeout");
}
async function waitForComplete(v, id) {
  for (let i = 0; i < 400; i++) {
    const view = await v.api.erase.progress(id);
    if (!["running", "approval"].includes(view.state)) return view;
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error("erase_timeout");
}
async function erase(v) {
  const { challenge, word } = await v.api.erase.preview();
  return wait(v, (await v.api.erase.start({ challenge, word, removeCopies: true })).id);
}
function approve(v, url) {
  const session = "synthetic-site", accountId = gateway.account(v.address).accountId;
  fake.grant(session, { accountId, kind: "site" });
  return fake.answer("POST", `/v1${new URL(url).pathname}`, { Cookie: `session=${session}`, Origin: site, "X-Quantum-Csrf": "test-csrf" });
}
const revision = person => fake.inspect(gateway.account(person.address).accountId).account.apps.get("vault");

try {
  gateway = await fakeQuantum({ copy: async ({ method, path, headers, bytes, accountId, computer, chain, bearer }) => {
    const row = { method, path, computer, match: headers["if-match"], revision: headers["x-cosmic-erase-revision"], confirmed: headers["x-cosmic-create"] };
    requests.push(row);
    const refusal = forced?.(row);
    if (refusal) return refusal === true ? { status: 409, headers: { "X-Cosmic-Sync-Error": "app_upgrade_required" }, body: { error: { code: "app_upgrade_required" } } } : refusal;
    fake.grant(bearer, { accountId, computer, chain, device: computer });
    return fake.answer(method, path, headers, bytes);
  } });
  site = gateway.api;
  fake = createFake({ clock: now, site });

  scenario = "validator revision and replay of accepted upload";
  const address = "copy@example.invalid", writer = await make("writer"), peer = await make("peer", false);
  const folder = join(scratch, "writer-folder"); await mkdir(folder);
  await writer.api.sync.setup(folder);
  await signin(writer, address); await writer.api.sync.setupQuantum();
  const binding = await header(writer), old = binding.copy;
  check(old.id, binding.datasetId);
  const initial = requests.find(row => row.method === "PUT" && row.path.endsWith("/objects/dataset.vsync"));
  check(initial.match, `"${old.copyId}"`); check(initial.revision, "0");
  fake.cut("afterUpload", { code: "storage_unavailable" });
  await writer.api.entries.save(newEntry("note"), 0);
  const before = requests.length;
  await writer.api.sync.now();
  const writes = requests.slice(before).filter(row => row.method === "PUT" && row.path.includes("/objects/"));
  check(writes.some((row, i) => writes[i + 1]?.path === row.path && writes[i + 1].match === row.match), true);
  await signin(peer, address); await peer.api.sync.joinQuantum({ password });
  await peer.api.entries.save(newEntry("note"), 0);
  forced = row => row.computer === peer.computer && row.method === "PUT" && {
    status: 503, headers: {}, body: { error: { code: "storage_unavailable" } },
  };
  await reject(() => peer.api.sync.now(), "sync_unavailable");
  await peer.api.lock();
  forced = null;
  const queuedBefore = await readdir(join(peer.home, "sync", "outbox"));
  check(queuedBefore.length > 0, true);

  scenario = "approval cancel and expiry preserve local vault";
  const cancelled = await erase(writer);
  check(cancelled.state, "approval");
  const reopened = await writer.api.erase.approval(cancelled.id);
  check(new URL(reopened.approveUrl).origin, site);
  check(new URL(reopened.approveUrl).pathname.split("/").at(-1).length, 43);
  check((await writer.api.erase.control(cancelled.id, "cancel")).state, "cancelled");
  await writer.api.unlock(password);
  const stopped = await erase(writer);
  check(stopped.state, "approval");
  await shutdown(writer); await boot(writer); await writer.api.unlock(password);
  await reject(() => writer.api.erase.progress(stopped.id), "operation_missing");
  check((await writer.api.entries.list()).length, 1);
  const expired = await erase(writer);
  now += 600001; fake.setClock(now);
  check((await waitForComplete(writer, expired.id)).reason, "approval_expired");
  await writer.api.unlock(password);
  check((await writer.api.entries.list()).length, 1);
  check(revision(writer).revision, 0);

  scenario = "lost accepted delete pending erase and stale peer";
  const scope = revision(writer), held = scope.copies.get(old.id);
  const bytes = Buffer.from("synthetic fixture object"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const bearer = gateway.bearer(writer.computer);
  for (let i = 0; i < 35; i++) {
    const path = `writers/${binding.deviceId}/${binding.generationId}/blobs/${randomUUID()}.vsync`;
    const result = await fake.answer("PUT", `/v1/datasets/${old.id}/objects/${path}`, { Authorization: `Bearer ${bearer}`, "X-Cosmic-Erase-Revision": "0", "If-Match": `"${old.copyId}"`, "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length), "X-Content-SHA256": sha256 }, bytes);
    check(result.status, 201);
  }
  const approved = await erase(writer);
  check(approved.state, "approval");
  check((await approve(writer, approved.approveUrl)).status, 200);
  fake.cut("afterFence", { code: "storage_unavailable" });
  const unlink = fs.promises.unlink;
  fs.promises.unlink = async path => {
    if (path === join(writer.home, "store", "envelope.json")) throw Object.assign(new Error("synthetic_locked"), { code: "EPERM" });
    return unlink(path);
  };
  syncBuiltinESMExports();
  try {
    const blocked = await waitForComplete(writer, approved.id);
    check(blocked.state, "blocked"); check(blocked.actions, ["retry"]);
    check(blocked.outcome, { folder: "erased", cosmic: "pending", signOut: "confirmed" });
  } finally { fs.promises.unlink = unlink; syncBuiltinESMExports(); }
  await writer.api.erase.control(approved.id, "retry");
  const done = await waitForComplete(writer, approved.id);
  check(done.result, { folder: "erased", cosmic: "pending", signOut: "confirmed" });
  check(held.state, "erasing"); check(scope.revision, 1);
  check(requests.filter(row => row.method === "DELETE" && row.path === `/v1/datasets/${old.id}`).every(row => row.match === `"${old.copyId}"`), true);
  await peer.api.unlock(password);
  await reject(() => peer.api.sync.now(), "dataset_erased");
  check((await peer.api.account.status()).problem, "dataset_erased");
  check((await peer.api.entries.list()).length, 2);
  const queued = await readdir(join(peer.home, "sync", "outbox"));
  check(queued, queuedBefore);
  await shutdown(peer); await boot(peer); await peer.api.unlock(password);
  const pause = requests.length;
  await reject(() => peer.api.sync.now(), "dataset_erased");
  check((await peer.api.entries.list()).length, 2);
  check(await readdir(join(peer.home, "sync", "outbox")), queued);
  check(requests.slice(pause).some(row => row.computer === peer.computer && ["PUT", "DELETE"].includes(row.method)), false);

  scenario = "finish pending erase before a replacement with a separate id";
  const replacement = await make("replacement");
  await signin(replacement, address);
  await replacement.api.sync.setupQuantum();
  check(held.state, "erased");
  const next = (await header(replacement)).copy;
  check(next.id !== old.id, true);
  check(next.eraseRevision, "1");
  check(requests.some(row => row.method === "PUT" && row.path === `/v1/datasets/${next.id}` && row.confirmed === "confirmed" && row.revision === "1"), true);

  scenario = "completed cloud erase reports erased only after 200";
  const small = await erase(replacement);
  check((await approve(replacement, small.approveUrl)).status, 200);
  const removed = await waitForComplete(replacement, small.id);
  check(removed.result?.cosmic, "erased");

  scenario = "server restored behind the device";
  const restore = await make("restore"), restoreAddress = "restore@example.invalid";
  await signin(restore, restoreAddress);
  await restore.api.sync.quantum.account();
  const restoreScope = revision(restore);
  restoreScope.revision = 2;
  await restore.api.sync.setupQuantum();
  const newer = (await header(restore)).copy;
  check(newer.eraseRevision, "2");
  restoreScope.revision = 1;
  await restore.api.entries.save(newEntry("note"), 0);
  const beforeRestore = requests.length;
  await reject(() => restore.api.sync.now(), "copy_mismatch");
  check((await restore.api.account.status()).problem, "copy_mismatch");
  check((await restore.api.entries.list()).length, 1);
  check((await header(restore)).copy.eraseRevision, "2");
  check(requests.slice(beforeRestore).some(row => row.computer === restore.computer && row.method === "PUT"), false);

  scenario = "app upgrade response pauses the copy";
  const upgrade = await make("upgrade");
  await signin(upgrade, "upgrade@example.invalid"); await upgrade.api.sync.setupQuantum();
  forced = row => row.computer === upgrade.computer && row.path.includes("/objects?");
  await reject(() => upgrade.api.sync.now(), "app_upgrade_required");
  check((await upgrade.api.account.status()).problem, "app_upgrade_required");
  check((await lstat(join(upgrade.home, "store", "envelope.json"))).isFile(), true);

  scenario = "retired remote id is separate from the shared sealed id";
  forced = null;
  const sharedAddress = "retired-local@example.invalid", cloudWriter = await make("retired-cloud"), localWriter = await make("retired-local", false);
  const sharedFolder = join(scratch, "replacement-shared-folder"), parked = `${sharedFolder}-parked`;
  await mkdir(sharedFolder);
  await cloudWriter.api.entries.save(newEntry("note"), 0);
  await cloudWriter.api.sync.setup(sharedFolder);
  await localWriter.api.sync.join(sharedFolder, { password });
  await signin(cloudWriter, sharedAddress); await cloudWriter.api.sync.setupQuantum();
  const firstBinding = await header(cloudWriter);
  check(firstBinding.copy.id, firstBinding.datasetId);
  await rename(sharedFolder, parked);
  const missing = await erase(cloudWriter);
  check(missing.problem, "folder");
  await cloudWriter.api.erase.control(missing.id, "erase_here");
  const keepFolder = await wait(cloudWriter, missing.id);
  check((await approve(cloudWriter, keepFolder.approveUrl)).status, 200);
  check((await waitForComplete(cloudWriter, missing.id)).result?.folder, "left_untouched");
  await rename(parked, sharedFolder);
  await signin(localWriter, sharedAddress); await localWriter.api.sync.setupQuantum();
  const secondBinding = await header(localWriter);
  check(secondBinding.copy.id !== firstBinding.copy.id, true);
  check(secondBinding.datasetId, firstBinding.datasetId);
  const joiner = await make("replacement-joiner", false);
  await signin(joiner, sharedAddress); await joiner.api.sync.joinQuantum({ password });
  check((await header(joiner)).datasetId, firstBinding.datasetId);
  check((await header(joiner)).copy.id, secondBinding.copy.id);
  check((await joiner.api.entries.list()).length, 1);
  console.log(`Vault Cosmic erase passed ${checks} checks.`);
} catch (error) {
  process.exitCode = 1;
  const code = /^[a-zA-Z_]+$/.test(error?.code ?? "") ? error.code : "operation";
  const at = String(error?.stack ?? "").split("\n").find(line => /erase-copy\.test\.mjs:\d+/.test(line))?.match(/erase-copy\.test\.mjs:\d+/)?.[0];
  console.error(`Vault Cosmic erase failed: ${scenario} ${code} ${at ?? ""}.`);
} finally {
  for (const person of people) await shutdown(person).catch(() => {});
  await gateway?.close();
  await rm(scratch, { recursive: true, force: true });
}
