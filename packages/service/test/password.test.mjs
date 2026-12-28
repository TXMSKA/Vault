import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { randomBytes } from "node:crypto";
import { newEntry, VaultError } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { main } from "../../cli/src/main.ts";
import { startService } from "../src/server.ts";

// Changing the master password, and the console's proof on the paths that used to go without one: the vault key is wrapped again (nothing sealed with it changes), the old password stops
// working and the new one works, Windows Hello keeps unlocking, a wrong password is refused and throttled, and neither an agent nor an app can do any of it.
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-password-"));
const word = () => `Synthetic ${randomBytes(12).toString("hex")} master`;
const master = word(), next = word(), third = word(), wrong = word();
const original = childProcess.spawn, clock = { time: 1_700_000_000_000 };
const previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL };
let checks = 0, service;
const check = (value, expected) => { try { assert.deepEqual(value, expected); } catch (error) { console.error(JSON.stringify({ value, expected }).slice(0, 600)); throw error; } checks++; };
const rejects = async (operation, code) => { await assert.rejects(operation, { code }); checks++; };
const hello = { available: process.platform === "win32" };
function stubHelper() {
  childProcess.spawn = (file, args = [], options) => {
    const verb = args[0];
    if (basename(String(file)).toLowerCase() !== "vault-helper.exe" || !["foreground-window", "hello-available", "hello-verify", "dpapi-protect", "dpapi-unprotect"].includes(verb)) return original(file, args, options);
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => true; let input = "";
    child.stdin = new Writable({ write(chunk, _encoding, done) { input += chunk; done(); }, final(done) { done(); setImmediate(() => {
      const request = JSON.parse(input), answer = verb === "foreground-window" ? { hwnd: "1" } : verb === "hello-available" ? { available: hello.available } : verb === "hello-verify" ? { result: "Verified" } : { data: request.data };
      child.stdout.end(`${JSON.stringify(answer)}\n`); child.emit("close", 0);
    }); } });
    return child;
  };
  syncBuiltinESMExports();
}
/** One command in a fake terminal: the answers are what is typed at each hidden prompt, in order. */
async function run(args, answers = [], { tty = true } = {}) {
  const queue = [...answers], out = [], err = [], asked = [];
  const io = { isTTY: () => tty, ask: async label => { asked.push(label); if (!queue.length) throw Object.assign(new Error("unexpected prompt"), { code: "unexpected_prompt" }); return queue.shift(); }, write: text => out.push(text), error: text => err.push(text), out: text => out.push(text), err: text => err.push(text) };
  const code = await main(args, io); checks++;
  return { code, out, err, asked, left: queue.length };
}
const clients = [], tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic") => { const api = await connect({ home: scratch, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
/** Waits out the pause after a wrong attempt, which runs on the service's own clock. */
const pause = () => { clock.time += 31000; };
const open = () => { try { service.vault.memory.get(service.vault.memory.ticket()); return true; } catch { return false; } };
try {
  stubHelper(); process.env.VAULT_HOME = scratch; process.env.LC_ALL = "en";
  service = await startService({ home: scratch, now: () => clock.time, idleMs: 1e12, presenceMs: 1e12 });
  const ui = await as("vault-app"), cli = await as("vault-cli"), agent = await as("claude-code", "agent"), stranger = await as("synthetic-app", "app");
  const created = await ui.create(master); await ui.status(); await new Promise(done => setTimeout(done, 300));
  await rejects(() => agent.status(), "pending"); await ui.apps.allow("claude-code");
  const note = newEntry("note"); note.title = "Synthetic note"; note.note = "kept across the change"; await ui.entries.save(note, 0);
  const before = JSON.parse(await readFile(join(scratch, "store", "envelope.json"), "utf8"));
  const envelope = async () => JSON.parse(await readFile(join(scratch, "store", "envelope.json"), "utf8"));
  if (process.platform !== "win32") console.log("Skipped on this system: Windows Hello after a password change (needs Windows Hello).");
  if (hello.available) await ui.hello.enable(master);
  const helloOn = hello.available && (await ui.status()).hello?.enabled === true; if (hello.available) assert.ok(helloOn);

  // ---- who may change it, and what it takes ----
  await rejects(() => agent.password.change(master, next, next), "forbidden");
  await rejects(() => stranger.password.change(master, next, next), "pending");
  await rejects(() => ui.password.change(master, next, "different"), "password_mismatch");
  await rejects(() => ui.password.change(master, "short", "short"), "invalid");
  await rejects(() => ui.password.change(master, "x".repeat(129), "x".repeat(129)), "invalid");
  await rejects(() => ui.password.change(master, master, master), "password_same");
  check(await envelope(), before);
  // A wrong current password is refused as such, throttled like an unlock, and leaves the envelope as it was.
  await rejects(() => ui.password.change(wrong, next, next), "wrong_password");
  await rejects(() => ui.password.change(master, next, next), "limited");
  check(await envelope(), before);
  pause();

  // ---- a crash before the replace: neither password changes, and the old one works ----
  const store = service.vault.store, replace = store.replace;
  store.replace = async () => { throw new VaultError("unavailable"); };
  await rejects(() => ui.password.change(master, next, next), "unavailable");
  store.replace = replace; check(await envelope(), before);
  await ui.lock(); await ui.unlock(master); check(open(), true);

  // ---- the change: the vault stays unlocked, the old password stops, the new one works ----
  const changed = await cli.password.change(master, next, next); check(changed, { ok: true });
  check(open(), true); check((await ui.status()).unlocked, true);
  const after = await envelope();
  check([after.version, before.version], [before.version + 1, before.version]);
  check([after.value.master.data === before.value.master.data, after.value.masterSalt === before.value.masterSalt, after.value.masterHash === before.value.masterHash], [false, false, false]);
  // Only the master wrapping moved: the recovery wrap, its salt and hash, the format and the cost are what they were.
  check({ ...after.value, master: null, masterSalt: null, masterHash: null }, { ...before.value, master: null, masterSalt: null, masterHash: null });
  check((await ui.entries.get(note.id)).entry.note, "kept across the change");
  await ui.lock(); pause();
  await rejects(() => ui.unlock(master), "locked"); pause();
  await ui.unlock(next); check(open(), true);
  check((await ui.entries.get(note.id)).entry.note, "kept across the change");
  // The old password is no proof for the console either.
  pause(); await rejects(() => cli.apps.allow("synthetic-app", { masterPassword: master }), "wrong_password"); pause();
  await cli.apps.allow("synthetic-app", { masterPassword: next });

  // ---- Windows Hello still unlocks after the change ----
  if (helloOn) {
    await ui.lock(); await ui.hello.unlock("1"); check(open(), true); check((await ui.entries.get(note.id)).entry.note, "kept across the change");
    await ui.lock(); pause(); await ui.unlock(next); await cli.password.change(next, third, third);
    await ui.lock(); await ui.hello.unlock("1"); check(open(), true);
    pause(); await ui.lock(); await ui.unlock(third); await ui.password.change(third, next, next);
    await ui.lock(); await ui.hello.unlock("1"); check(open(), true);
  } else { await ui.password.change(next, third, third); await ui.password.change(third, next, next); }

  // ---- the console's proof: a wrong password says so, and the next wrong guess waits ----
  pause();
  await rejects(() => cli.apps.allow("synthetic-app", { masterPassword: wrong }), "wrong_password");
  await rejects(() => cli.apps.allow("synthetic-app", { masterPassword: wrong }), "limited");
  await rejects(() => ui.unlock(wrong), "limited");
  pause(); await cli.apps.allow("synthetic-app", { masterPassword: next });

  // ---- the paths that used to go without a proof ----
  const settings = await cli.settings.get(); check(settings.idleMinutes >= 1, true);
  await ui.settings.set({ ...settings, idleMinutes: 60, lockWithLastApp: true });
  const base = await cli.settings.get();
  await rejects(() => cli.settings.set({ ...base, idleMinutes: 240 }), "proof_required");
  await rejects(() => cli.settings.set({ ...base, lockWithLastApp: false }), "proof_required");
  check((await cli.settings.get()), base);
  check((await cli.settings.set({ ...base, idleMinutes: 30 })).idleMinutes, 30);
  check((await cli.settings.set({ ...base, idleMinutes: 30, language: "es" })).language, "es");
  check((await cli.settings.set({ ...base, idleMinutes: 30, language: base.language })).language, base.language);
  pause(); await rejects(() => cli.settings.set({ ...base, idleMinutes: 240 }, { masterPassword: wrong }), "wrong_password"); pause();
  check((await cli.settings.set({ ...base, idleMinutes: 240 }, { masterPassword: next })).idleMinutes, 240);
  check((await cli.settings.set({ ...base, idleMinutes: 240, lockWithLastApp: false }, { masterPassword: next })).lockWithLastApp, false);
  // Turning the lock back on, or shortening the time, takes no proof; a proof given where none is asked is refused, as it is from the window.
  check((await cli.settings.set({ ...base, idleMinutes: 30, lockWithLastApp: true })).lockWithLastApp, true);
  await rejects(() => cli.settings.set({ ...base, idleMinutes: 30 }, { masterPassword: next }), "invalid");
  await rejects(() => ui.settings.set({ ...base, idleMinutes: 240 }, { masterPassword: next }), "invalid");
  check((await ui.settings.set({ ...base, idleMinutes: 240, lockWithLastApp: false })).lockWithLastApp, false);
  await ui.settings.set({ ...base, idleMinutes: 60, lockWithLastApp: true });
  await rejects(() => agent.settings.set({ ...base, idleMinutes: 240 }), "forbidden");

  const proofless = [
    ["sync.leave", c => c.sync.leave(false)], ["account.disconnect", c => c.account.disconnect({ removeCopies: false, signOut: false })],
    ["restore", c => c.restore({ format: "vault-backup", version: 1, envelope: {}, sealed: {} }, wrong)], ["restoreFromFile", c => c.restoreFromFile(join(scratch, "none.vault"), wrong)],
    ["import", c => c.import("csv", "title,username,password\nSynthetic,a,b\n")], ["importEnv", c => c.importEnv("synthetic-project", "SYNTHETIC=1\n")],
    ["importer.commit", c => c.importer.commit(randomBytes(16).toString("hex"), { rest: "keep", items: {} })],
  ];
  for (const [name, call] of proofless) { await rejects(() => call(cli), "proof_required"); await rejects(() => call(agent), "forbidden"); }
  // The same paths with a wrong proof say so; none of them runs.
  pause();
  await rejects(() => cli.sync.leave(false, { masterPassword: wrong }), "wrong_password"); pause();
  await rejects(() => cli.importEnv("synthetic-project", "SYNTHETIC=1\n", { masterPassword: wrong }), "wrong_password"); pause();
  check((await ui.entries.list()).some(row => row.entry.title === "synthetic-project"), false);
  const imported = await cli.importEnv("synthetic-project", "SYNTHETIC=1\n", { masterPassword: next }); check(imported.added, 1);

  // ---- the console: vault password change ----
  pause();
  let result = await run(["password", "change"], [wrong, third, third]); check([result.code, result.err], [1, ["That master password is wrong. Nothing was changed."]]);
  pause();
  result = await run(["password", "change"], [next, third, "other"]); check([result.code, result.err], [1, ["The two copies of the new password differ. Nothing was changed."]]);
  result = await run(["password", "change"], [next, "short"]); check([result.code, result.err.length, result.left], [2, 1, 0]);
  result = await run(["password", "change"], [next, next, next]); check([result.code, result.err], [1, ["The new password is the same as the current one. Nothing was changed."]]);
  result = await run(["password", "change"], [next, third, third], { tty: false }); check([result.code, result.err[0].includes("terminal is required")], [1, true]);
  result = await run(["password", "change"], [next, third, third]); check([result.code, result.out, result.asked.length], [0, ["The master password was changed. The recovery key stays the same."], 3]);
  await ui.lock(); pause(); await rejects(() => ui.unlock(next), "locked"); pause(); await ui.unlock(third);
  process.env.LC_ALL = "es"; result = await run(["password", "change"], [third, next, next]); check([result.code, result.out], [0, ["Se cambió la contraseña maestra. La clave de recuperación sigue siendo la misma."]]);
  pause(); result = await run(["password", "change"], [wrong, next, next]); check(result.err, ["Esa contraseña maestra no es correcta. No se cambió nada."]); process.env.LC_ALL = "en";
  for (const args of [["password"], ["password", "change", "x"], ["password", "other"]]) check((await run(args)).code, 2);
  // The console's settings and its proof prompt.
  pause(); await ui.settings.set({ ...base, idleMinutes: 60, lockWithLastApp: true });
  result = await run(["settings", "set", "idle", "30"]); check([result.code, result.asked], [0, []]);
  result = await run(["settings", "set", "idle", "60"], [wrong]); check([result.code, result.err], [1, ["That master password is wrong. Nothing was changed."]]);
  pause(); result = await run(["settings", "set", "idle", "60"], [next]); check([result.code, result.out, result.asked.length], [0, ["The setting idle is now 60."], 1]);
  result = await run(["settings", "set", "last-app", "false"], [next]); check([result.code, result.asked.length], [0, 1]);
  result = await run(["settings", "set", "last-app", "true"]); check([result.code, result.asked], [0, []]);
  result = await run(["settings", "set", "idle", "30"]); check([result.code, result.asked], [0, []]);
  result = await run(["settings", "set", "idle", "240"], [], { tty: false }); check([result.code, result.err[0].includes("terminal is required")], [1, true]); check((await ui.settings.get()).idleMinutes, 30);

  // ---- the recovery key is the one it was, and it still opens the vault after any number of changes ----
  await ui.lock(); pause();
  const recovered = await ui.recover(created.recovery, word()); check(typeof recovered.recovery, "string");
  console.log(`Master password tests passed (${checks} checks).`);
} catch (error) { console.error(`Master password tests failed: ${error?.name === "AssertionError" ? "assertion" : error?.code ?? "operation"}.`); if (error?.stack) console.error(error.stack.split("\n").filter(line => /password\.test\.mjs:\d+/.test(line)).join("\n")); process.exitCode = 1; }
finally {
  for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  childProcess.spawn = original; syncBuiltinESMExports();
  for (const client of clients) await client.close().catch(() => undefined);
  await service?.shutdown().catch(() => undefined); await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
}
