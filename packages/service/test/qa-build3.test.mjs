import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { newEntry } from "vault-core";
import { connect, findService } from "../../client/src/index.ts";
import { main } from "../../cli/src/main.ts";
import { runErase } from "../../cli/src/erase.ts";
import { createSshHosts } from "../../cli/src/ssh-hosts.ts";
import { startService } from "../src/server.ts";

// Regressions of the build 3 QA findings, each in the service or the command line. Every home, folder and value is synthetic and temporary.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-qa-")), clients = [], services = [];
const password = "Synthetic QA master password", wrong = "Synthetic wrong password", noteText = "synthetic secure note\nsecond line";
const previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL }, spawn = childProcess.spawn;
let checks = 0, stage = "setup";
const check = Object.fromEntries(["equal", "deepEqual", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const code = async work => { try { await work(); return "ok"; } catch (error) { return error.code ?? error.name; } };
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (home, id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
async function make(name, create = true, options = {}) {
  const home = join(scratch, name), service = await startService({ home, idleMs: 1e12, presenceMs: 1e12, ...options }); services.push(service);
  const ui = await as(home, "vault-app"), cli = await as(home, "vault-cli"); if (create) await ui.create(password);
  return { home, service, ui, cli };
}
const terminal = (answers, log) => ({ isTTY: () => true, ask: async label => { log.push(`ASK ${label}`); return answers.shift() ?? ""; }, write: line => log.push(line), error: line => log.push(line), out: line => log.push(line), err: line => log.push(line) });
// Windows Hello is not set up here: the window handle answers, and Hello does not, so a typed password is the proof.
childProcess.spawn = (file, args = [], options) => {
  if (basename(String(file)).toLowerCase() !== "vault-helper.exe" || !["foreground-window", "hello-available", "dpapi-protect", "dpapi-unprotect"].includes(args[0])) return spawn(file, args, options);
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => true; let input = "";
  child.stdin = new Writable({ write(chunk, _encoding, done) { input += chunk; done(); }, final(done) { done(); setImmediate(() => {
    const answer = args[0] === "foreground-window" ? { hwnd: "1" } : args[0] === "hello-available" ? { available: false } : { data: JSON.parse(input).data };
    child.stdout.end(`${JSON.stringify(answer)}\n`); child.emit("close", 0);
  }); } });
  return child;
};
syncBuiltinESMExports();

try {
  process.env.LC_ALL = "en";
  stage = "a blocked erase started from the console is seen and answered in the window";
  {
    const v = await make("erase"), folder = join(scratch, "erase-folder", "vault"); await mkdir(folder, { recursive: true });
    const { selection } = await v.ui.local.inspect(folder, "move"); await v.ui.local.change(selection, (await v.ui.local.status()).revision);
    const settled = async (api, view) => { for (let i = 0; i < 200 && view.state === "running"; i++) { await new Promise(done => setTimeout(done, 50)); view = await api.erase.progress(view.id); } return view; };
    const begin = async (api, proof) => { const p = await api.erase.preview(); return settled(api, await api.erase.start({ challenge: p.challenge, word: p.word, removeCopies: false }, proof)); };
    await rm((await v.ui.local.status()).path, { recursive: true, force: true });
    // Started in the window: the console never sees it.
    const own = await begin(v.ui); check.equal(own.state, "blocked");
    check.equal(await code(() => v.cli.erase.progress()), "operation_missing");
    check.equal(await code(() => v.cli.erase.control(own.id, "cancel")), "operation_missing");
    await v.ui.erase.control(own.id, "cancel");
    const started = await begin(v.cli, { masterPassword: password }); check.equal(started.state, "blocked");
    const seen = await v.ui.erase.progress(); check.deepEqual([seen.id, seen.state, seen.actions], [started.id, "blocked", started.actions]);
    check.equal((await v.ui.erase.control(started.id, "cancel")).state, "cancelled");
    check.equal((await v.ui.status()).created, true);
  }

  stage = "without the Vault app, a blocked erase is answered in the terminal, by the same command or by another run of it";
  for (const language of ["en", "es"]) {
    process.env.LC_ALL = language;
    const v = await make(`erase-console-${language}`, true, { consoleErase: true }), folder = join(scratch, `erase-console-folder-${language}`, "vault"); await mkdir(folder, { recursive: true });
    const { selection } = await v.ui.local.inspect(folder, "move"); await v.ui.local.change(selection, (await v.ui.local.status()).revision);
    await rm((await v.ui.local.status()).path, { recursive: true, force: true });
    // The console's own token file, as each run of the command finds it.
    const open = async () => { const api = await connect({ home: v.home, app: { id: "vault-cli", name: "Vault CLI", kind: "cosmic" } }); clients.push(api); return api; };
    const quick = () => new Promise(done => setTimeout(done, 20)), first = await open(), word = (await first.erase.preview()).word, log = [];
    // Enter leaves it stopped; trying again finds the same problem.
    check.equal(await runErase(first, terminal([word, password, "1", ""], log), quick, false), 1);
    check.equal(log.filter(line => /^(?:The erase stopped|El borrado se detuvo): /.test(line)).length, 2); check.deepEqual(log.filter(line => /^ {2}\d\. /.test(line)).length, 6);
    check.equal(log.some(line => /Vault app|app de Vault/.test(line)), false); check.ok(log.at(-1).includes("vault erase"));
    await first.close().catch(() => undefined); // as the command does: leaving is refused while the erase is under way
    const second = await open(), again = []; check.equal(await code(() => second.entries.list()), "erase_in_progress");
    check.equal(await runErase(second, terminal(language === "en" ? ["9", ""] : ["2"], again), quick, false), 1);
    check.ok(/already being erased|ya está en curso/.test(again[0])); check.equal(again.some(line => line.includes(word)), false);
    if (language === "en") { // An answer that is no option changes nothing, and erasing without the folder ends the erase.
      const third = await open(), last = []; check.equal(await runErase(third, terminal(["3"], last), quick, false), 0);
      check.ok(last.includes("Vault was erased.") && last.includes("The chosen vault folder was left as it was.")); check.equal((await third.status()).created, false);
    } else { check.equal(again.at(-1), "Se canceló el borrado."); check.equal((await second.status()).created, true); }
  }
  process.env.LC_ALL = "en";
  {
    // With the Vault app, on Windows, the console is not let in meanwhile, as before.
    const v = await make("erase-window", true, { consoleErase: false }), folder = join(scratch, "erase-window-folder", "vault"); await mkdir(folder, { recursive: true });
    const { selection } = await v.ui.local.inspect(folder, "move"); await v.ui.local.change(selection, (await v.ui.local.status()).revision);
    await rm((await v.ui.local.status()).path, { recursive: true, force: true });
    const word = (await v.cli.erase.preview()).word, log = []; check.equal(await runErase(v.cli, terminal([word, password], log), undefined, true), 1);
    check.ok(log.at(-1).includes("Open the Vault app to retry, skip or cancel it.")); check.equal(await code(() => as(v.home, "vault-cli")), "erase_in_progress");
  }

  stage = "vault erase says it was erased only when that is known";
  for (const [status, exit] of [[async () => ({ created: false }), 0], [async () => ({ created: true }), 1], [async () => { throw Object.assign(new Error(), { code: "unavailable" }); }, 1]]) {
    const { VaultClientError } = await import("../../client/src/errors.ts"), log = [];
    const api = { status, erase: {
      preview: async () => ({ challenge: "c", word: "DELETE", entries: 0, apps: [], local: { path: "C:\\synthetic", isDefault: true }, cosmic: { sync: false }, expiresAt: Date.now() + 60000 }),
      start: async () => ({ id: "x", state: "running" }), progress: async () => { throw new VaultClientError("operation_missing"); },
    } };
    check.equal(await runErase(api, terminal(["DELETE", password], log), async () => {}), exit);
    check.equal(log.includes("Vault was erased."), exit === 0); check.equal(log.some(line => line.includes("could not be confirmed")), exit === 1);
  }

  stage = "the console's routes that open or move this vault ask for the person's proof";
  {
    const v = await make("proof"), id = "00000000-0000-4000-8000-000000000000", folder = join(scratch, "proof-folder"); await mkdir(folder);
    const { selection } = await v.cli.local.inspect(folder, "move"), { revision } = await v.cli.local.status();
    const routes = {
      "sync setup": proof => v.cli.sync.setup(folder, proof), "sync switch": proof => v.cli.sync.switchToQuantum(proof),
      "signin": proof => v.cli.sync.quantum.signIn("http://127.0.0.1:1", "http://127.0.0.1:1", proof), "signout": proof => v.cli.sync.quantum.signOut(proof),
      "conflict restore": proof => v.cli.sync.restore(id, proof), "conflict dismiss": proof => v.cli.sync.dismiss(id, proof),
      "local change": proof => v.cli.local.change(selection, revision, proof), "local default": proof => v.cli.local.default(revision, proof),
    };
    for (const [name, call] of Object.entries(routes)) {
      stage = `proof: ${name}`;
      check.equal(await code(() => call()), "proof_required", name);
      check.ok(["wrong_password", "limited"].includes(await code(() => call({ masterPassword: wrong }))), name);
      await new Promise(done => setTimeout(done, 20));
    }
    // The wrong passwords above start the pause that follows mistakes, so the vault is checked untouched, not retried at once.
    check.deepEqual((await v.ui.local.status()).isDefault, true); check.equal((await v.ui.sync.status()).configured, false);
    // Joining needs no proof: it is refused outright where a vault already exists. Locking, revoking and syncing only reduce or repeat access.
    check.equal(await code(() => v.cli.sync.join(folder, { password })), "sync_existing");
    await v.ui.lock();
    // The window sends none, as before.
    await v.ui.unlock(password).catch(() => undefined);
    // With no vault on this computer there is nothing to prove against.
    const fresh = await make("proof-fresh", false);
    check.equal(await code(() => fresh.cli.sync.quantum.signOut()), "ok");
    check.ok(await code(() => fresh.cli.sync.quantum.signIn("http://127.0.0.1:1", "http://127.0.0.1:1")) !== "proof_required");
  }

  stage = "the console command asks for the password on a console route";
  {
    const v = await make("proof-cli"), log = []; process.env.VAULT_HOME = v.home;
    check.equal(await main(["sync", "dismiss", "00000000-0000-4000-8000-000000000000", "--terminal"], terminal([password], log)), 1);
    check.equal(log.filter(line => line.startsWith(process.platform === "win32" ? "ASK Master password, or press Enter" : "ASK Master password: ")).length, 1);
  }

  stage = "a secure note's text reaches the console only with a proof";
  {
    const v = await make("note"), note = newEntry("note"); note.title = "Synthetic note"; note.note = noteText; await v.ui.entries.save(note, 0);
    const login = newEntry("login"); login.title = "Synthetic login"; login.note = "plain login note"; await v.ui.entries.save(login, 0);
    const got = await v.cli.entries.get(note.id);
    check.equal(got.entry.note, ""); check.equal(JSON.stringify(await v.cli.entries.list()).includes("second line"), false);
    check.equal((await v.cli.entries.get(login.id)).entry.note, "plain login note");
    check.equal((await v.ui.entries.get(note.id)).entry.note, noteText);
    check.deepEqual(await v.cli.entries.reveal(note.id, "@note", { masterPassword: password }), { value: noteText });
    // Saving what the console read keeps the note.
    got.entry.title = "Renamed note"; await v.cli.entries.save(got.entry, got.version, { masterPassword: password });
    check.equal((await v.ui.entries.get(note.id)).entry.note, noteText);
    process.env.VAULT_HOME = v.home;
    for (const args of [["get", note.id, "--reveal"], ["get", note.id, "note", "--reveal"]]) {
      const log = []; check.equal(await main([...args, "--terminal"], terminal(["y", password], log)), 0); check.ok(log.includes(noteText));
    }
  }

  stage = "approve --all and \"a\" approve only what was printed before the yes";
  {
    let time = Date.now();
    const v = await make("approve", true, { now: () => time }), agent = await as(v.home, "synthetic-agent", "agent"); await v.ui.apps.allow("synthetic-agent");
    const env = newEntry("env"); env.title = "synthetic-project"; env.fields = [{ id: "TOKEN", name: "", value: "synthetic-value", secret: true }]; await v.ui.entries.save(env, 0);
    const submit = () => agent.runs.submit({ project: "synthetic-project", commands: [[process.execPath, "-e", "0"]], cwd: scratch, env: {} });
    const runs = [await submit(), await submit()], status = async () => Promise.all(runs.map(async run => (await agent.runs.get(run.id)).status));
    process.env.VAULT_HOME = v.home;
    const order = (log, count) => { const asked = log.findIndex(line => /^ASK (Approve .*shown above|Master password)/.test(line)); check.ok(asked >= 0, "a yes is asked"); check.equal(log.slice(0, asked).filter(line => line.startsWith("Request ")).length, count); };
    await v.ui.lock();
    // With --all the password, asked after the whole list, is the yes; leaving it empty approves nothing.
    let log = []; check.equal(await main(["approve", "--all", "--terminal"], terminal([""], log)), 1); order(log, 2); check.deepEqual(await status(), ["pending", "pending"]);
    time += 31000;
    log = []; check.equal(await main(["approve", "--terminal"], terminal(["a", "n"], log)), 1); order(log, 2); check.deepEqual(await status(), ["pending", "pending"]);
    await v.ui.lock();
    log = []; check.equal(await main(["approve", "--all", "--terminal"], terminal([password, "y"], log)), 0); order(log, 2); check.ok((await status()).every(value => value !== "pending"));
  }

  stage = "a passkey is stored before the old one of the account is removed";
  {
    const v = await make("passkey"), login = newEntry("login"); login.title = "Synthetic site"; await v.ui.entries.save(login, 0);
    const request = { rpId: "example.com", rpName: "Example", userId: Buffer.from("synthetic-user").toString("base64url"), userName: "synthetic", displayName: "Synthetic" };
    await v.service.vault.passkeyCreate(request, login.id);
    const store = v.service.vault.store, save = store.save.bind(store), held = async () => (await v.service.vault.passkeyAccounts("example.com", [])).map(row => row.entry);
    // The new login cannot be written: the account keeps the passkey it had.
    store.save = async (entryId, ...rest) => { if (entryId !== login.id) throw Object.assign(new Error(), { code: "unavailable" }); return save(entryId, ...rest); };
    check.equal(await code(() => v.service.vault.passkeyCreate(request, "new")), "unavailable");
    check.deepEqual(await held(), [login.id]);
    store.save = save;
    const made = await v.service.vault.passkeyCreate(request, "new"); check.deepEqual(await held(), [made.entry]);
  }

  stage = "an SSH config that is not UTF-8 keeps every byte";
  {
    const home = join(scratch, "ssh"), config = join(home, ".ssh", "config"); await mkdir(join(home, ".ssh"), { recursive: true });
    const before = Buffer.concat([Buffer.from("Host box\r\n  HostName 192.0.2.1\r\n  IdentityFile C:/Users/Jos"), Buffer.from([0xe9]), Buffer.from("/key\r\n")]); // one Windows-1252 letter
    await writeFile(config, before);
    const id = "11111111-1111-4111-8111-111111111111", hosts = createSshHosts({ home, pipe: () => "\\\\.\\pipe\\synthetic-jos\u00e9", publicKey: async () => "ssh-ed25519 AAAA", ssh: null });
    await hosts.use(id, "box");
    const used = await readFile(config);
    check.ok(used.includes(before), "the person's lines keep their bytes"); check.ok(used.includes(Buffer.from("IdentityAgent //./pipe/synthetic-jos\u00e9", "utf8")), "Vault's own lines are UTF-8");
    await hosts.drop(id, "box"); check.ok((await readFile(config)).equals(before));
    await writeFile(config, Buffer.from("H\0o\0s\0t\0 \0b\0", "latin1"));
    check.equal(await code(() => hosts.add(id, "other", "192.0.2.2", "")), "ssh_config"); check.equal((await readFile(config)).length, 12);
  }
  console.log(`Vault build 3 QA tests passed: ${checks} checks.`);
} catch (error) {
  console.error(`Vault build 3 QA tests failed at: ${stage}. ${error?.name === "AssertionError" ? `${error.message} expected ${JSON.stringify(error.expected)} got ${JSON.stringify(error.actual)}` : error?.code ?? error?.name}`);
  console.error(error?.stack?.split("\n").filter(line => /^\s+at .*qa-build3/.test(line)).join("\n"));
  throw error;
} finally {
  childProcess.spawn = spawn; syncBuiltinESMExports();
  for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 }).catch(() => undefined);
}
