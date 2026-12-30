import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import "../../../test/guard.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { mock } from "node:test";
import { setImmediate } from "node:timers/promises";
import { FileVaultStore, VaultError } from "../dist/index.js";

const parent = resolve(tmpdir()); await fs.mkdir(parent, { recursive: true });
const scratch = await fs.mkdtemp(join(parent, "locks-"));
const deadPid = 2147483647, owner = () => ({ pid: deadPid, token: randomUUID(), time: 0 });
const code = expected => error => error instanceof VaultError && error.code === expected;
const failure = code => Object.assign(new Error(code), { code });
let checks = 0, stage = "failed publication", started = performance.now();
function timing(next) {
  console.log(`Vault file store stage ${stage}: ${((performance.now() - started) / 1000).toFixed(3)} s.`);
  stage = next; started = performance.now();
}
async function withFs(name, replacement, operation) {
  const original = fs[name]; fs[name] = (...args) => replacement(original, ...args); syncBuiltinESMExports();
  try { return await operation(); }
  finally { fs[name] = original; syncBuiltinESMExports(); }
}
async function retries(operation) {
  // Fault counts exercise the retry boundaries without random sleeps or dependence on Windows timer resolution.
  mock.timers.enable({ apis: ["setTimeout"] }); let finished = false;
  const pending = operation().finally(() => { finished = true; }); pending.catch(() => undefined);
  try {
    while (!finished) { mock.timers.tick(20); await setImmediate(); }
    return await pending;
  } finally { mock.timers.reset(); }
}
try {
  assert.throws(() => process.kill(deadPid, 0), error => error.code === "ESRCH");
  const folder = join(scratch, "publication"), store = new FileVaultStore(folder);
  await withFs("open", async (original, path, ...args) => {
    const file = await original(path, ...args);
    if (dirname(path) === folder && path.includes(".tmp-")) file.writeFile = async () => { throw failure("EIO"); };
    return file;
  }, () => assert.rejects(() => store.entries(), code("unavailable")));
  assert.deepEqual(await fs.readdir(folder), []);
  await withFs("link", async (original, from, to) => {
    if (to === join(folder, ".lock")) {
      const published = JSON.parse(await fs.readFile(from, "utf8"));
      assert.equal(published.pid, process.pid); assert.equal(typeof published.token, "string");
    }
    return original(from, to);
  }, async () => assert.deepEqual(await store.entries(), [])); checks += 3;

  timing("abandoned reaper and competing recovery");
  const recovery = join(scratch, "recovery"); await fs.mkdir(recovery);
  const previous = owner(), guard = owner();
  await fs.writeFile(join(recovery, ".lock"), JSON.stringify(previous));
  await fs.writeFile(join(recovery, `.reap-${previous.token}`), JSON.stringify(guard));
  const first = new FileVaultStore(recovery, { staleLockMs: 1 }), second = new FileVaultStore(recovery, { staleLockMs: 1 });
  assert.deepEqual(await Promise.all([first.entries(), second.entries()]), [[], []]);
  assert.deepEqual(await fs.readdir(recovery), []); checks += 2;

  timing("replacement owner protection");
  const replacement = join(scratch, "replacement"); await fs.mkdir(replacement);
  const abandoned = owner(), live = { ...owner(), pid: process.pid };
  await fs.writeFile(join(replacement, ".lock"), JSON.stringify(abandoned));
  let changed = false;
  await withFs("link", async (original, from, to) => {
    await original(from, to);
    if (to === join(replacement, `.reap-${abandoned.token}`) && !changed) {
      changed = true; await fs.unlink(join(replacement, ".lock"));
      await fs.writeFile(join(replacement, ".lock"), JSON.stringify(live));
    }
  }, () => assert.rejects(() => new FileVaultStore(replacement, { lockTimeoutMs: 150, staleLockMs: 1 }).entries(), code("unavailable")));
  assert.equal(changed, true);
  assert.equal(JSON.parse(await fs.readFile(join(replacement, ".lock"), "utf8")).token, live.token); checks += 3;

  timing("failed inventory drains readers");
  const inventory = join(scratch, "inventory"); await fs.mkdir(inventory);
  const ids = Array.from({ length: 16 }, randomUUID).sort();
  for (const id of ids) {
    const sealed = { iv: randomBytes(12).toString("base64"), data: randomBytes(48).toString("base64") };
    await fs.writeFile(join(inventory, `entry-${id}.json`), JSON.stringify(id === ids[0] ? null : { version: 1, value: { id, sealed, chunks: [] } }));
  }
  let readers = 0;
  await withFs("open", async (original, path, ...args) => {
    const file = await original(path, ...args);
    if (dirname(path) === inventory && path.includes("entry-")) {
      readers++; const close = file.close.bind(file);
      file.close = async () => {
        if (path !== join(inventory, `entry-${ids[0]}.json`)) await new Promise(done => setTimeout(done, 30));
        try { await close(); } finally { readers--; }
      };
    }
    return file;
  }, async () => {
    await assert.rejects(() => new FileVaultStore(inventory).entries(), code("invalid"));
    assert.equal(readers, 0);
    await assert.rejects(() => fs.access(join(inventory, ".lock")), error => error.code === "ENOENT");
  }); checks += 3;

  timing("slow reader keeps pool moving");
  const moving = join(scratch, "moving"); await fs.mkdir(moving);
  const names = Array.from({ length: 33 }, randomUUID).sort().map(id => `entry-${id}.json`);
  for (const name of names) {
    const id = name.slice(6, -5), sealed = { iv: randomBytes(12).toString("base64"), data: randomBytes(48).toString("base64") };
    await fs.writeFile(join(moving, name), JSON.stringify({ version: 1, value: { id, sealed, chunks: [] } }));
  }
  let unblock, expired = false, advanced = false;
  const blocked = new Promise(done => { unblock = done; });
  const timer = setTimeout(() => { expired = true; unblock(); }, 2500);
  try {
    await withFs("open", async (original, path, ...args) => {
      const file = await original(path, ...args);
      if (path === join(moving, names[0])) {
        const close = file.close.bind(file); file.close = async () => { await blocked; await close(); };
      }
      if (path === join(moving, names.at(-1))) { advanced = true; unblock(); }
      return file;
    }, async () => assert.equal((await new FileVaultStore(moving).entries()).length, names.length));
    assert.equal(advanced, true); assert.equal(expired, false); checks += 3;
  } finally { clearTimeout(timer); unblock(); }

  if (process.platform !== "win32") console.log("Skipped on this system: retries over Windows delete-pending and release denials (Windows file locking).");
  timing("Windows delete-pending observation");
  if (process.platform === "win32") {
    for (const denied of ["EPERM", "EACCES", "EBUSY"]) {
      const pending = join(scratch, denied); await fs.mkdir(pending);
      const path = join(pending, ".lock"); await fs.writeFile(path, JSON.stringify(live));
      let attempts = 0;
      // Keep denial beyond one observation's retry budget, then complete the owner's deletion.
      await retries(() => withFs("open", async (original, name, ...args) => {
        if (name === path && typeof args[0] === "number" && attempts < 51) {
          if (++attempts === 51) await fs.unlink(path);
          throw failure(denied);
        }
        return original(name, ...args);
      }, async () => assert.deepEqual(await new FileVaultStore(pending).entries(), [])));
      assert.equal(attempts, 51); assert.deepEqual(await fs.readdir(pending), []); checks += 3;
    }
  }
  timing("Windows release observation and deletion");
  if (process.platform === "win32") {
    for (const denied of ["EPERM", "EACCES", "EBUSY"]) {
      const release = join(scratch, `release-${denied}`), path = join(release, ".lock");
      let reads = 0, deletes = 0;
      // The operation acquired its lock without reading it; these failures occur only during release.
      await retries(() => withFs("open", async (original, name, ...args) => {
        if (name === path && typeof args[0] === "number" && reads++ < 51) throw failure(denied);
        return original(name, ...args);
      }, () => withFs("unlink", async (original, name) => {
        if (name === path && deletes++ < 51) throw failure(denied);
        return original(name);
      }, async () => assert.deepEqual(await new FileVaultStore(release).entries(), []))));
      assert.equal(reads, 52); assert.equal(deletes, 52); assert.deepEqual(await fs.readdir(release), []); checks += 4;
    }
  }
  timing("rows kept in memory are never stale");
  {
    const kept = join(scratch, "kept"), mine = new FileVaultStore(kept), other = new FileVaultStore(kept);
    const payload = () => ({ iv: randomBytes(12).toString("base64"), data: randomBytes(48).toString("base64") });
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
    for (const id of ids) await other.save(id, payload(), 0, []);
    const file = id => join(kept, `entry-${id}.json`);
    let reads = 0;
    const counted = operation => withFs("open", (original, path, ...args) => { if (path.includes("entry-") && !path.includes(".tmp-")) reads++; return original(path, ...args); }, operation);
    // Just written: read every time, since another write in the same tick of the clock would look the same.
    await counted(async () => { await mine.entries(); await mine.entries(); }); assert.equal(reads, 6); checks++;
    // Seen from later, the files are settled: listing opens none of them, and what comes out is a copy.
    const real = Date.now; Date.now = () => real() + 60000;
    try {
      const first = await mine.entries(); reads = 0;
      first[0].sealed.data = "changed by a caller"; first[0].chunks.push("x");
      const second = await counted(() => mine.entries());
      assert.equal(reads, 0); assert.deepEqual(second.map(row => row.id), ids); assert.notEqual(second[0].sealed.data, first[0].sealed.data); assert.deepEqual(second[0].chunks, []); checks += 4;
      // Another store saves over one: only that file is read again.
      const changed = payload(); await other.save(ids[0], changed, 1, []); reads = 0;
      const third = await counted(() => mine.entries()); assert.equal(third[0].sealed.data, changed.data); assert.equal(third[0].version, 2); assert.equal(reads, 1); checks += 3;
      // Rewritten in place, the same length, with its old date put back.
      await new Promise(done => setTimeout(done, 50));
      const before = await fs.stat(file(ids[1])), row = JSON.parse(await fs.readFile(file(ids[1]), "utf8")), swapped = payload();
      row.value.sealed = swapped; await fs.writeFile(file(ids[1]), JSON.stringify(row)); await fs.utimes(file(ids[1]), before.atime, before.mtime);
      assert.equal((await fs.stat(file(ids[1]))).size, before.size); assert.equal((await mine.entries())[1].sealed.data, swapped.data); checks += 2;
      // Replaced by a file renamed over it, then removed, both from outside.
      const renamed = payload(); row.value.sealed = renamed; await fs.writeFile(join(kept, "outside"), JSON.stringify(row)); await fs.rename(join(kept, "outside"), file(ids[1]));
      assert.equal((await mine.entries())[1].sealed.data, renamed.data); checks++;
      await fs.unlink(file(ids[2])); assert.deepEqual((await mine.entries()).map(entry => entry.id), ids.slice(0, 2)); checks++;
      // A damaged file is refused as it always was, and whole again it is read again.
      await new Promise(done => setTimeout(done, 50));
      const whole = await fs.readFile(file(ids[0]), "utf8"); await fs.writeFile(file(ids[0]), whole.slice(0, -2) + "  ");
      await assert.rejects(() => mine.entries(), code("unavailable")); await fs.writeFile(file(ids[0]), whole);
      assert.equal((await mine.entries())[0].sealed.data, changed.data); checks += 2;
      await mine.remove(ids[0], 2); assert.deepEqual((await mine.entries()).map(entry => entry.id), [ids[1]]); assert.deepEqual((await other.entries()).map(entry => entry.id), [ids[1]]); checks += 2;
    } finally { Date.now = real; }
  }
  console.log(`Vault file store: ${checks} checks passed.`);
} catch (error) {
  console.error(`Vault file store failed at ${stage}: ${error instanceof VaultError ? error.code : error?.name === "AssertionError" ? "assertion" : "unavailable"}.`);
  throw new Error("file store check failed");
} finally {
  timing("cleanup");
  assert.equal(dirname(scratch), parent); await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 10 });
  timing("done");
}
