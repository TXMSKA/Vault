import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { encryptJson, newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { startService } from "../src/server.ts";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-export-file-"));
const masterPassword = "Synthetic export master password", password = "Synthetic encrypted export password";
const profiles = [];
let scenario = "setup", checks = 0;
function check(value, expected) { assert.deepEqual(value, expected); checks++; }
async function rejects(operation, code) { await assert.rejects(operation, { code }); checks++; }
const absent = path => rejects(() => lstat(path), "ENOENT");
const temporary = file => typeof file === "string" && dirname(file) === scratch && /^\.vault-export-/.test(basename(file));
const clean = async () => check((await readdir(scratch)).filter(name => name.startsWith(".vault-export-")), []);
const output = name => join(scratch, `${name}.vault`);
const deferred = () => Promise.withResolvers();
function failed(error, stage = scenario) {
  const code = typeof error?.code === "string" && /^[a-zA-Z_]+$/.test(error.code) ? error.code : "operation";
  console.error(`Verified export failed: ${stage} ${code}.`);
  process.exitCode = 1;
}

async function make(name) {
  const home = join(scratch, name), service = await startService({ home, idleMs: 1e12, presenceMs: 1e12 });
  const profile = { home, service }; profiles.push(profile);
  profile.api = await connect({ home, app: { id: "vault-app", name: "Synthetic export manager", kind: "cosmic" } });
  await profile.api.create(masterPassword);
  return profile;
}
async function withTemporary(change, operation) {
  const original = fs.promises.open;
  fs.promises.open = async function (file, flags, ...args) {
    const handle = await original.call(this, file, flags, ...args);
    if (temporary(file)) change(handle, flags);
    return handle;
  };
  syncBuiltinESMExports();
  try { await operation(); }
  finally { fs.promises.open = original; syncBuiltinESMExports(); }
}

try {
  const source = await make("source"), { api, service } = source;
  const expected = [];
  for (const count of [0, 1, 200, 2000]) {
    scenario = `export ${count} entries`;
    const { key } = service.vault.key();
    await service.vault.store.staged(async store => {
      while (expected.length < count) {
        const entry = newEntry("note"); entry.title = `Synthetic export entry ${expected.length}`;
        await store.save(entry.id, await encryptJson(key, entry, `entry:${entry.id}`), 0, []);
        expected.push(entry);
      }
    });
    const path = output(`count-${count}`), result = await api.exportToFile(password, path, { proof: { masterPassword } });
    check(result, { entries: count, chunks: 0, bytes: (await lstat(path)).size });
    await clean();
  }
  scenario = "restore verified 2000 entries";
  const destination = await make("destination");
  check(await destination.api.restoreFromFile(output("count-2000"), password), { imported: 2000, duplicates: 0, skipped: 0 });
  const sorted = entries => entries.sort((a, b) => a.id.localeCompare(b.id));
  check(sorted((await destination.service.vault.rows()).map(row => row.entry)), sorted(expected));
  const small = await make("small"), smallApi = small.api;
  const entry = newEntry("note"); entry.title = "Synthetic locked export entry";
  await smallApi.entries.save(entry, 0);

  scenario = "open export needs the master password";
  await rejects(() => smallApi.exportToFile(password, output("open-missing-proof")), "locked");
  await absent(output("open-missing-proof"));

  scenario = "locked export password isolation";
  await smallApi.lock();
  await rejects(() => smallApi.exportToFile(password, output("missing-proof")), "locked");
  await withTemporary(() => check(!small.service.vault.memory.touch(), true), async () => {
    const result = await smallApi.exportToFile(password, output("locked-password"), { proof: { masterPassword } });
    check(result.entries, 1);
  });
  check((await smallApi.status()).unlocked, false);
  await rejects(() => smallApi.exportToFile(password, output("bad-proof"), { proof: { masterPassword: "Synthetic wrong password" } }), "locked");
  await absent(output("bad-proof"));

  if (process.platform !== "win32") console.log("Skipped on this system: a locked export keeping Windows Hello apart (needs Windows Hello).");
  if (process.platform === "win32") {
    scenario = "locked export Hello isolation";
    const hello = await make("hello"), original = childProcess.spawn;
    childProcess.spawn = (file, args = [], options) => {
      const verb = args[0];
      if (basename(String(file)).toLowerCase() !== "vault-helper.exe" || !["hello-available", "hello-verify", "dpapi-protect", "dpapi-unprotect"].includes(verb)) return original(file, args, options);
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => true;
      let input = "";
      child.stdin = new Writable({
        write(chunk, _encoding, done) { input += chunk; done(); },
        final(done) {
          done(); setImmediate(() => {
            const request = JSON.parse(input);
            const answer = verb === "hello-available" ? { available: true } : verb === "hello-verify" ? { result: "Verified" } : { data: request.data };
            child.stdout.end(`${JSON.stringify(answer)}\n`); child.emit("close", 0);
          });
        },
      });
      return child;
    };
    syncBuiltinESMExports();
    try {
      await hello.api.hello.enable(masterPassword); await hello.api.lock();
      const result = await hello.api.exportToFile(password, output("locked-hello"), { proof: { hwnd: "1" } });
      check(result.entries, 0); check((await hello.api.status()).unlocked, false);
    } finally { childProcess.spawn = original; syncBuiltinESMExports(); }
  }

  scenario = "home and managed dataset paths";
  await rejects(() => api.exportToFile(password, join(source.home, "inside.vault"), { proof: { masterPassword } }), "local_inside_home");
  const local = await make("managed-folder");
  const folder = join(scratch, "local"); await mkdir(folder);
  const selection = await local.api.local.inspect(folder, "move");
  await local.api.local.change(selection.selection, (await local.api.local.status()).revision);
  const dataset = local.service.sync.exportDataset(), alias = join(scratch, "local-alias");
  await symlink(dataset, alias, process.platform === "win32" ? "junction" : "dir");
  await rejects(() => local.api.exportToFile(password, join(dataset, "inside.vault"), { proof: { masterPassword } }), "local_inside_home");
  await rejects(() => local.api.exportToFile(password, join(alias, "inside.vault"), { proof: { masterPassword } }), "local_unsafe");
  await absent(join(dataset, "inside.vault"));
  check(selection.kind, "empty");

  scenario = "existing destination";
  const existing = output("existing"), sentinel = "Synthetic unrelated file";
  await writeFile(existing, sentinel);
  await rejects(() => api.exportToFile(password, existing, { proof: { masterPassword } }), "backup_exists");
  check(await readFile(existing, "utf8"), sentinel);
  const late = output("appears-at-publication"), originalLink = fs.promises.link;
  fs.promises.link = async function (from, to) {
    if (to === late) await writeFile(late, sentinel, { flag: "wx" });
    return originalLink.call(this, from, to);
  };
  syncBuiltinESMExports();
  try { await rejects(() => api.exportToFile(password, late, { proof: { masterPassword } }), "backup_exists"); }
  finally { fs.promises.link = originalLink; syncBuiltinESMExports(); }
  check(await readFile(late, "utf8"), sentinel); await clean();

  scenario = "exclusive reservation without hard links";
  const unsupported = output("unsupported-link"), takeover = output("reserved-name-exists"), failedRename = output("failed-rename");
  const originalRename = fs.promises.rename;
  fs.promises.link = async function (from, to) {
    if (![unsupported, takeover, failedRename].includes(to)) return originalLink.call(this, from, to);
    if (to === takeover) await writeFile(to, sentinel, { flag: "wx" });
    throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" });
  };
  fs.promises.rename = async function (from, to) {
    if (to === failedRename) throw Object.assign(new Error("synthetic_busy"), { code: "EBUSY" });
    return originalRename.call(this, from, to);
  };
  syncBuiltinESMExports();
  try {
    await smallApi.unlock(masterPassword);
    check((await smallApi.exportToFile(password, unsupported, { proof: { masterPassword } })).entries, 1);
    scenario = "restore after fallback publication";
    check((await destination.api.restoreFromFile(unsupported, password)).imported, 1);
    scenario = "existing name during fallback reservation";
    await rejects(() => smallApi.exportToFile(password, takeover, { proof: { masterPassword } }), "backup_exists");
    check(await readFile(takeover, "utf8"), sentinel);
    scenario = "reservation cleanup after rename failure";
    await rejects(() => smallApi.exportToFile(password, failedRename, { proof: { masterPassword } }), "local_locked");
    await absent(failedRename);
  } finally { fs.promises.link = originalLink; fs.promises.rename = originalRename; syncBuiltinESMExports(); }
  await clean();

  scenario = "non-stable file identity verifies the final destination";
  const withoutIdentity = output("unstable-identity"), originalLstat = fs.promises.lstat, originalOpen = fs.promises.open;
  let finalRead = false;
  const unstable = stat => Object.defineProperty(stat, "ino", { value: 0n });
  fs.promises.link = async (from, to) => {
    if (to === withoutIdentity) throw Object.assign(new Error("unsupported"), { code: "EPERM" });
    return originalLink(from, to);
  };
  fs.promises.lstat = async (path, options) => {
    const stat = await originalLstat(path, options);
    return options?.bigint && (temporary(path) || path === withoutIdentity) ? unstable(stat) : stat;
  };
  fs.promises.open = async (path, flags, ...args) => {
    const handle = await originalOpen(path, flags, ...args);
    if (temporary(path) || path === withoutIdentity) {
      const stat = handle.stat.bind(handle);
      handle.stat = async options => options?.bigint ? unstable(await stat(options)) : stat(options);
      if (path === withoutIdentity && flags !== "wx") {
        const read = handle.read.bind(handle);
        handle.read = async (...input) => { finalRead = true; return read(...input); };
      }
    }
    return handle;
  };
  syncBuiltinESMExports();
  try {
    check((await smallApi.exportToFile(password, withoutIdentity, { proof: { masterPassword } })).entries, 1);
    check(finalRead, true);
  } finally { fs.promises.link = originalLink; fs.promises.lstat = originalLstat; fs.promises.open = originalOpen; syncBuiltinESMExports(); }
  await clean();

  scenario = "bad trailer";
  const failure = await make("verification"), bad = output("bad-trailer");
  let trailerSeen = false;
  await withTemporary((file, flags) => {
    if (flags === "wx") return;
    const read = file.read.bind(file);
    file.read = async (bytes, offset, length, position) => {
      const result = await read(bytes, offset, length, position);
      const trailer = bytes.subarray(offset, offset + result.bytesRead).indexOf('"end":');
      if (trailer >= 0) {
        const start = offset + trailer, data = bytes.indexOf('"data":"', start) + 8;
        bytes[data] = bytes[data] === 65 ? 66 : 65; trailerSeen = true;
      }
      return result;
    };
  }, () => rejects(() => failure.api.exportToFile(password, bad, { proof: { masterPassword } }), "backup_verify"));
  check(trailerSeen, true); await absent(bad); await clean();

  scenario = "full disk during write";
  const full = output("full-disk");
  await withTemporary((file, flags) => {
    if (flags !== "wx") return;
    const write = file.writeFile.bind(file);
    let calls = 0;
    file.writeFile = async (...args) => { if (++calls === 2) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); await write(...args); };
  }, () => rejects(() => failure.api.exportToFile(password, full, { proof: { masterPassword } }), "local_full"));
  await absent(full); await clean();

  for (const mode of ["lock", "cancellation"]) {
    scenario = `${mode} during flush`;
    const current = await make(mode), path = output(mode), entered = deferred(), resume = deferred(), closed = deferred();
    const controller = new AbortController();
    if (mode === "cancellation") await current.api.lock();
    const onRequest = (request, response) => { if (request.url === "/v1/export/file") response.once("close", closed.resolve); };
    current.service.server.on("request", onRequest);
    try {
      await withTemporary((file, flags) => {
        if (flags !== "wx") return;
        const sync = file.sync.bind(file);
        file.sync = async () => { entered.resolve(); await resume.promise; await sync(); };
      }, async () => {
        const options = mode === "cancellation" ? { proof: { masterPassword }, signal: controller.signal } : { proof: { masterPassword } };
        const result = rejects(() => current.api.exportToFile(password, path, options), mode === "cancellation" ? "cancelled" : "locked");
        try {
          await Promise.race([entered.promise, result.then(() => { throw new Error("flush_not_reached"); })]);
          if (mode === "cancellation") { controller.abort(); await closed.promise; }
          else await current.api.lock();
        } finally { resume.resolve(); }
        await result;
        check((await current.api.status()).unlocked, false);
      });
    } finally { current.service.server.off("request", onRequest); }
    await absent(path); await clean();
  }
  console.log(`Verified export: ${checks} checks passed.`);
} catch (error) { failed(error); }
finally {
  for (const { api, service } of profiles.reverse()) {
    try { await api?.close(); } catch (error) { failed(error, "client cleanup"); }
    try { await service.shutdown(); } catch (error) { failed(error, "service cleanup"); }
  }
  try { assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true, maxRetries: 10 }); }
  catch (error) { failed(error, "folder cleanup"); }
}
