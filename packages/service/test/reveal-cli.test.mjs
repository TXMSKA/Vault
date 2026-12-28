import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { main } from "../../cli/src/main.ts";
import { startService } from "../src/server.ts";

// The console never reads a secret value without the person's proof: the master password, or Windows Hello over the console window.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-reveal-cli-"));
const master = "Synthetic reveal master password", secrets = { password: "synthetic-login-secret-1", totp: "synthetic-totp-secret", pin: "synthetic-pin-2", envValue: "synthetic-env-value-3" };
const previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL }, original = childProcess.spawn;
let checks = 0, service, hello = { available: false };
const check = (value, expected) => { assert.deepEqual(value, expected); checks++; };
const rejects = async (operation, code) => { await assert.rejects(operation, { code }); checks++; };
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
try {
  process.env.VAULT_HOME = scratch; process.env.LC_ALL = "en";
  service = await startService({ home: scratch, idleMs: 1e12, presenceMs: 1e12 });
  const owner = await connect({ home: scratch, app: { id: "vault-app", name: "Synthetic manager", kind: "cosmic" } });
  const console_ = await connect({ home: scratch, app: { id: "vault-cli", name: "Synthetic console", kind: "cosmic" } });
  await owner.create(master);
  const login = newEntry("login"); login.title = "Synthetic mail";
  for (const field of login.fields) { if (field.id === "username") field.value = "synthetic-user"; if (field.id === "password") field.value = secrets.password; }
  login.totp = secrets.totp; login.recovery = [{ value: "synthetic-recovery-code", used: false }];
  const card = newEntry("card"); card.title = "Synthetic card"; for (const field of card.fields) if (field.id === "pin") field.value = secrets.pin;
  const env = newEntry("env"); env.title = "Synthetic project"; env.fields = [{ id: "TOKEN", name: "", value: secrets.envValue, secret: true }];
  const rows = {};
  for (const entry of [login, card, env]) try { rows[entry.id] = await owner.entries.save(entry, 0); } catch (e) { console.error("save", entry.kind); throw e; }
  const value = (row, id) => row.entry.fields.find(field => field.id === id)?.value;

  // The console sees ordinary fields and no secret values, on every route that returns entries.
  const got = await console_.entries.get(login.id);
  check(value(got, "username"), "synthetic-user"); check(value(got, "password"), ""); check(got.entry.totp, ""); check(got.entry.recovery, []);
  check(value(await console_.entries.get(card.id), "pin"), ""); check(value(await console_.entries.get(env.id), "TOKEN"), "");
  const listed = await console_.entries.list(); check(listed.length, 3);
  assert.equal(JSON.stringify(listed).includes("synthetic-login-secret") || JSON.stringify(listed).includes(secrets.envValue) || JSON.stringify(listed).includes(secrets.totp), false); checks++;
  // The window app reads as before.
  const app = await owner.entries.get(login.id);
  check(value(app, "password"), secrets.password); check(app.entry.totp, secrets.totp); check((await owner.entries.list()).some(row => value(row, "password") === secrets.password), true);

  // Saving what the console read keeps the stored secrets.
  got.entry.note = "synthetic-note-edit"; await rejects(() => console_.entries.save(got.entry, got.version), "proof_required"); await console_.entries.save(got.entry, got.version, { masterPassword: master });
  const kept = await owner.entries.get(login.id); check(kept.entry.note, "synthetic-note-edit"); check(value(kept, "password"), secrets.password); check(kept.entry.totp, secrets.totp); check(kept.entry.recovery, [{ value: "synthetic-recovery-code", used: false }]);

  // Reveal: the master password proves the person; a missing or wrong proof never gets a value.
  check(await console_.entries.reveal(login.id, "password", { masterPassword: master }), { value: secrets.password });
  check(await console_.entries.reveal(env.id, "TOKEN", { masterPassword: master }), { value: secrets.envValue });
  await rejects(() => console_.entries.reveal(login.id, "password"), "locked");
  await rejects(() => console_.entries.reveal(login.id, "nothing", { masterPassword: master }), "not_found");
  check((await owner.status()).unlocked, true);
  await rejects(() => owner.entries.reveal(login.id, "password", { masterPassword: master }), "not_found");

  if (process.platform !== "win32") console.log("Skipped on this system: a value revealed with Windows Hello (needs Windows Hello).");
  if (process.platform === "win32") {
    stubHelper();
    // Hello over the console window.
    hello = { available: true }; await owner.hello.enable(master);
    check(await console_.entries.reveal(login.id, "password", { hwnd: "1" }), { value: secrets.password });
    check((await owner.status()).unlocked, true);
  }
  // The command: it asks for Hello, falls back to the master password when Hello is not there, and prints only the value. Off Windows there is none to ask for.
  if (process.platform === "win32") await owner.hello.disable();
  {
    hello = { available: false };
    const lines = [], questions = [], answers = ["y", master];
    const io = { isTTY: () => true, async ask(label) { questions.push(label); return answers.shift() ?? ""; }, write: text => lines.push(text), error: text => lines.push(text), out: text => lines.push(text), err: text => lines.push(text) };
    check(await main(["get", login.id, "password", "--reveal"], io), 0);
    check(lines, [secrets.password]); check(questions.at(-1), "Master password: ");
    lines.length = 0; answers.push("y");
    check(await main(["get", login.id, "username", "--reveal"], io), 0); check(lines, ["synthetic-user"]);
    process.env.LC_ALL = "es"; lines.length = 0; questions.length = 0; answers.push("s", master);
    check(await main(["get", login.id, "password", "--reveal"], io), 0); check(questions.at(-1), "Contraseña maestra: ");
  }
  // A wrong password is refused and, as for an export, throttles the next attempts, so it comes last.
  await rejects(() => console_.entries.reveal(login.id, "password", { masterPassword: "Synthetic wrong password" }), "locked");
  console.log(`Reveal checks passed: ${checks}.`);
} catch (error) {
  console.error(`Reveal test failed: ${typeof error?.code === "string" ? error.code : error?.name ?? "error"}${error?.message && !/synthetic/i.test(error.message) ? ` ${String(error.message).slice(0, 200)}` : ""}.`);
  process.exitCode = 1;
} finally {
  childProcess.spawn = original; syncBuiltinESMExports();
  for (const key of Object.keys(previous)) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  await service?.shutdown?.().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
}
