import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { KINDS, newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { startService } from "../src/server.ts";
import { fakeQuantum } from "./fake-quantum.mjs";

const root = await mkdtemp(join(tmpdir(), "service-ssh-sync-")), password = randomUUID(), services = [], clients = [];
let stage = "start", quantum;
async function device(name) {
  const home = join(root, name), service = await startService({ home, idleMs: 1e12 }); services.push(service);
  const api = await connect({ home, app: { id: "vault-app", name: "Synthetic", kind: "cosmic" } }); clients.push(api);
  if (quantum) {
    const flow = await api.sync.quantum.signIn(quantum.api, quantum.api);
    const { callback } = quantum.issue(flow.url, "vault@synthetic.invalid");
    assert.ok((await fetch(callback)).ok); await api.sync.quantum.wait(flow.id);
  }
  return api;
}
try {
  for (const transport of ["folder", "cosmic"]) {
    stage = transport + " setup";
    if (transport === "cosmic") quantum = await fakeQuantum();
    const a = await device(transport + "-a"), b = await device(transport + "-b"), folder = join(root, "shared");
    await a.create(password);
    if (quantum) { await a.sync.setupQuantum(); await b.sync.joinQuantum({ password }); }
    else { await a.sync.setup(folder); await b.sync.join(folder, { password }); }
    const entry = newEntry("ssh"), key = await a.sshKey({});
    entry.title = "Server"; entry.note = randomUUID(); entry.fields[0].value = key.privateKey;
    // Locked, the second device cannot take the entry on its own before the older reader is in place.
    await b.lock(); await a.entries.save(entry, 0); await a.sync.now();
    stage = transport + " compatibility";
    // Reproduce the previous reader's allowlist for just this pulse. The shared sync engine is unchanged.
    const index = KINDS.indexOf("ssh"); assert.ok(index >= 0); KINDS.splice(index, 1);
    try {
      await b.unlock(password); await assert.rejects(() => b.sync.now(), { code: "invalid" });
      assert.equal((await b.sync.status()).failure?.cause, "invalid");
      assert.equal((await b.entries.list()).length, 0);
    } finally { KINDS.splice(index, 0, "ssh"); }
    stage = transport + " recovery";
    await b.sync.now();
    const received = (await b.entries.get(entry.id)).entry;
    assert.ok(received.kind === "ssh" && received.fields[0].value === key.privateKey && received.note === entry.note);
    assert.ok(received.fields[1].value === key.publicKey + " Server" && received.fields[2].value === key.fingerprint);
    await a.close(); await b.close();
  }
  stage = "erase";
  const target = await device("erase"); await target.create(password);
  const entry = newEntry("ssh"); entry.title = "Server"; entry.fields[0].value = (await target.sshKey({})).privateKey;
  await target.entries.save(entry, 0);
  const { challenge, word, entries } = await target.erase.preview(); assert.equal(entries, 1);
  let state = await target.erase.start({ challenge, word, removeCopies: false });
  for (let i = 0; i < 400 && state.state === "running"; i++) { await pause(50); state = await target.erase.progress(state.id); }
  assert.equal(state.state, "complete"); await target.create(randomUUID()); assert.equal((await target.entries.list()).length, 0);
  console.log("SSH sync: folder, simulated Cosmic, previous kinds, retry and erase passed.");
} catch (error) {
  console.error("SSH sync failed at " + stage + ": " + (/^[a-z_]+$/.test(error.code) ? error.code : "check"));
  console.error(error.stack?.split("\n").filter(line => /^\s+at .*ssh-sync\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  throw new Error("SSH sync check failed");
} finally {
  for (const api of clients) await api.close().catch(() => {});
  for (const service of services) await service.shutdown();
  await quantum?.close(); await rm(root, { recursive: true, force: true });
}
