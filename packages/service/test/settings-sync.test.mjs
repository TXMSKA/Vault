import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { connect } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";

// The settings the computers of one sync directory share: two and three computers, both editing, one offline, one locked, one leaving. Temporary homes and synthetic values.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-settings-sync-")), folder = join(scratch, "shared"), computers = [], password = "Synthetic settings sync password";
const clock = { time: 1_700_000_000_000 };
let checks = 0, stage = "start";
const check = Object.fromEntries(["equal", "deepEqual", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
async function computer(name) {
  const home = join(scratch, name), self = { home, name, token: undefined };
  self.start = async () => {
    self.service = await startService({ home, now: () => clock.time, idleMs: 1e12, presenceMs: 1e12, remote: { computer: `Synthetic ${name}`, pingMs: 1e9 } });
    self.api = await connect({ home, app: { id: "vault-app", name: "Synthetic vault-app", kind: "cosmic" }, tokens: { async get() { return self.token; }, async set(value) { self.token = value; } } });
  };
  self.stop = async () => { await self.api.close(); await self.service.shutdown(); self.service = null; };
  await self.start(); computers.push(self); return self;
}
const sync = async (...list) => { for (const one of list) { clock.time += 1000; await one.api.sync.now(); } };
const view = one => one.api.settings.get();
const set = async (one, change, proof) => { clock.time += 1000; await one.api.settings.set({ ...await view(one), ...change }, proof); };
const proof = { masterPassword: password };
const times = async one => Object.fromEntries((await view(one)).computers.map(row => [row.name, row.approveMinutes]));
const files = async root => { const out = []; for (const item of await readdir(root, { withFileTypes: true })) { const path = join(root, item.name); if (item.isDirectory()) out.push(...await files(path)); else out.push(path); } return out; };

try {
  stage = "the choices of the first computer reach one that joins";
  const a = await computer("a"), b = await computer("b");
  await a.api.create(password);
  await set(a, { theme: "dark", requestMinutes: 60 }, proof); await set(a, { approveMinutes: 60 }, proof);
  await a.api.sync.setup(folder); await b.api.sync.join(folder, { password });
  // Joining takes what the sync holds; a fresh computer's defaults replace nothing.
  check.equal((await view(b)).theme, "dark"); check.equal((await view(b)).requestMinutes, 60); check.equal((await view(b)).approveMinutes, 15);
  await sync(a); check.equal((await view(a)).theme, "dark"); check.equal((await view(a)).requestMinutes, 60);
  check.deepEqual(await times(a), { "Synthetic a": 60, "Synthetic b": 15 }); check.deepEqual(await times(b), { "Synthetic a": 60, "Synthetic b": 15 });

  stage = "nothing of a choice is readable in the folder";
  for (const file of await files(folder)) { const text = await readFile(file, "latin1"); for (const value of ["requestMinutes", "approveMinutes", "Synthetic a", "Synthetic b"]) check.equal(text.includes(value), false); }

  stage = "both edit: the newest wins and nothing is asked";
  await set(a, { theme: "light" }); await set(b, { theme: "system" });
  await sync(a, b, a); check.equal((await view(a)).theme, "system"); check.equal((await view(b)).theme, "system");
  check.equal((await a.api.sync.status()).conflicts, 0);

  stage = "the time of the other computer";
  const other = (await view(a)).computers.find(row => !row.own);
  await assert.rejects(() => a.api.settings.setComputer(other.id, 180), { code: "proof_required" }); checks++;
  clock.time += 1000; await a.api.settings.setComputer(other.id, 180, proof);
  await sync(a, b); check.equal((await view(b)).approveMinutes, 180); check.equal((await view(b)).theme, "system");

  stage = "one offline, one locked, a third one";
  const c = await computer("c"); await c.api.sync.join(folder, { password });
  await b.stop();
  await set(a, { requestMinutes: 30 }); await sync(a);
  await c.api.lock(); clock.time += 31000;
  await set(c, { language: "es" });
  await sync(a); await b.start(); await b.api.unlock(password);
  await set(b, { approveMinutes: 5 }); await sync(b, a);
  await c.api.unlock(password); await sync(c, a, b, c);
  for (const one of [a, b, c]) {
    const seen = await view(one);
    check.equal(seen.requestMinutes, 30); check.equal(seen.language, "es"); check.equal(seen.theme, "system");
    check.deepEqual(await times(one), { "Synthetic a": 60, "Synthetic b": 5, "Synthetic c": 15 });
  }

  stage = "one that leaves takes its own record and keeps its choices";
  clock.time += 1000; await c.api.sync.leave(false); await sync(a, b);
  for (const one of [a, b]) check.deepEqual(await times(one), { "Synthetic a": 60, "Synthetic b": 5 });
  check.deepEqual(await times(c), { "Synthetic c": 15 }); check.equal((await view(c)).language, "es");

  stage = "a restart keeps them";
  await a.stop(); await a.start();
  check.deepEqual(await times(a), { "Synthetic a": 60, "Synthetic b": 5 }); check.equal((await view(a)).requestMinutes, 30);
  console.log(`Vault settings sync tests passed (${checks} checks).`);
} catch (error) {
  console.error(`Vault settings sync tests failed at ${stage}: ${error?.name === "AssertionError" ? error.message?.slice(0, 300) : error?.code ?? error?.message ?? "operation"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /settings-sync\.test\.mjs/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  for (const one of computers) if (one.service) await one.stop().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
