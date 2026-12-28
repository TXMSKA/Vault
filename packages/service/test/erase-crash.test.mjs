import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "../../client/src/index.ts";
import { startService } from "../src/server.ts";

const app = { id: "vault-app", name: "Synthetic recovery manager", kind: "cosmic" }, password = "Synthetic erase recovery password";
const childMode = "--erase-crash-worker";
const boot = async home => {
  const service = await startService({ home, idleMs: 1e12, presenceMs: 1e12 });
  const api = await connect({ home, app });
  return { service, api };
};
const close = async v => { await v.api.close().catch(() => {}); await v.service.shutdown(); };
async function start(api) {
  const { challenge, word } = await api.erase.preview();
  return api.erase.start({ challenge, word, removeCopies: false });
}
async function untilBlocked(api, id) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const view = await api.erase.progress(id);
    if (view.state !== "running") return view;
    await new Promise(done => setTimeout(done, 20));
  }
  throw new Error("erase_timeout");
}

if (process.argv[2] === childMode) {
  const home = process.env.VAULT_HOME, expectedRoot = /^service-erase-crash-[A-Za-z0-9]+$/;
  if (!home || !expectedRoot.test(home.split(/[\\/]/).at(-2))) process.exit(4);
  const v = await boot(home), unlink = fs.promises.unlink;
  fs.promises.unlink = async path => {
    if (path === join(home, "store", "envelope.json")) process.exit(27);
    return unlink(path);
  };
  syncBuiltinESMExports();
  await start(v.api);
  await new Promise(done => setTimeout(done, 30000));
  process.exit(5);
}

const scratch = await mkdtemp(join(tmpdir(), "service-erase-crash-")), originalRename = fs.renameSync;
let stage = "prepared", v, checks = 0;
const check = (actual, expected) => { assert.deepEqual(actual, expected); checks++; };
try {
  for (const boundary of ["prepared", "quiescing", "folder_check", "session", "sync", "hello", "apps", "local", "vault", "activity", "complete"]) {
    stage = boundary;
    const home = join(scratch, boundary), journal = join(home, "run", "erase.json");
    v = await boot(home); await v.api.create(password);
    let injected = false;
    fs.renameSync = (from, to) => {
      if (!injected && to === journal && JSON.parse(fs.readFileSync(from, "utf8")).phase === boundary) {
        injected = true;
        throw Object.assign(new Error("synthetic_step_failure"), { code: "EIO" });
      }
      return originalRename(from, to);
    };
    syncBuiltinESMExports();
    try {
      if (boundary === "prepared" || boundary === "quiescing") await assert.rejects(() => start(v.api), { code: "internal" });
      else {
        const started = await start(v.api), blocked = await untilBlocked(v.api, started.id);
        check(blocked.state, "blocked");
        check(blocked.irreversible, !["folder_check", "session"].includes(boundary));
      }
      check(injected, true);
      await close(v); v = undefined;
    } finally { fs.renameSync = originalRename; syncBuiltinESMExports(); }
    v = await boot(home);
    if (["prepared", "quiescing", "folder_check", "session"].includes(boundary)) {
      check((await v.api.status()).created, true);
      await v.api.unlock(password);
      check((await v.api.erase.preview()).entries, 0);
    } else {
      check((await v.api.erase.progress()).state, "complete");
      check((await v.api.status()).created, false);
    }
    await close(v); v = undefined;
  }
  stage = "child stops in private store";
  const home = join(scratch, "child");
  v = await boot(home); await v.api.create(password); await close(v); v = undefined;
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), childMode], {
    env: { ...process.env, VAULT_HOME: home }, stdio: "ignore", windowsHide: true,
  });
  const result = await new Promise((resolve, reject) => {
    child.once("error", error => ["EPERM", "EACCES", "ENOENT"].includes(error.code) ? resolve(error.code) : reject(error));
    child.once("exit", resolve);
  });
  if (typeof result === "string") console.log(`Vault erase child process unavailable: ${result}.`);
  else {
    check(result, 27);
    check((await lstat(join(home, "store", "envelope.json"))).isFile(), true);
    v = await boot(home);
    check((await v.api.erase.progress()).state, "complete");
    check((await v.api.status()).created, false);
  }
  console.log(`Vault erase recovery passed ${checks} checks.`);
} catch (error) {
  process.exitCode = 1;
  const code = /^[a-zA-Z_]+$/.test(error?.code ?? "") ? error.code : "operation";
  console.error(`Vault erase recovery failed: ${stage} ${code}.`);
} finally {
  if (v) await close(v).catch(() => {});
  await rm(scratch, { recursive: true, force: true });
}
