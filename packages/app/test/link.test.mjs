import "../../../test/guard.mjs";
import "../../service/test/privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createEnvelope, encryptJson, newEntry } from "vault-core";
import { connect } from "../../client/dist/index.js";
import { startService } from "../../service/dist/service/src/server.js";
import { createAskFiles } from "../dist/main/ask-files.js";
import { createLink, DEFAULTS, IDENTITY } from "../dist/main/link.js";
import { dataFolder, SERVICE_FOLDERS } from "../dist/main/paths.js";
import { counts } from "./units.test.mjs";

// The main process's link to the service: against the real service in this process (at the speed it has, since the service limits an app to 240 calls a minute), and against a stand-in client for what the service cannot be made to do
// on demand (errors, a service that goes away). Every value is synthetic and every home is a temporary folder named so that the ACL stand-in covers it.
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "ok", "rejects"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-app-")), services = [], clients = [], links = [];
const password = randomBytes(30).toString("base64"), wrong = randomBytes(30).toString("base64"), changed = randomBytes(30).toString("base64"), canary = randomBytes(30).toString("base64");
// The four choices of a settings answer, which also carries the times and the computers.
const four = ({ idleMinutes, lockWithLastApp, language, theme }) => ({ idleMinutes, lockWithLastApp, language, theme });
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (predicate, label, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) { const value = await predicate(); if (value) return value; if (Date.now() > end) throw new assert.AssertionError({ message: `Never became true: ${label}` }); await wait(15); }
};
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (home, id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens(), heartbeatMs: 2000 }); clients.push(api); return api; };
const joined = async (home, manager, id, kind = "app") => { const api = await as(home, id, kind); await manager.apps.allow(id, { masterPassword: password }); if (kind !== "agent") await api.present(); return api; };
const begin = async name => { const home = join(scratch, name); const service = await startService({ home, prompts: { waitMs: 1000 } }); services.push(service); return { home, service }; };
const open = (home, options = {}) => {
  const link = createLink({ connect: () => connect({ home, app: IDENTITY, tokens: tokens(), heartbeatMs: 2000 }), handle: () => "1", ...options });
  links.push(link); return link;
};
const key = /^[A-HJ-NP-Z2-9]{4}( - [A-HJ-NP-Z2-9]{4}){5}$/;
process.setMaxListeners(60);
try {
  // ---- the presence repeats on a timer, also while the app closes: a window that is gone by then never throws out of the timer ----
  {
    const { home } = await begin("presence-after-window"); let asked = 0, gone = false;
    clients.push(await connect({ home, app: IDENTITY, tokens: tokens(), heartbeatMs: 20, requestOnly: () => { asked++; if (gone) throw new TypeError("Object has been destroyed"); return true; } }));
    let escaped; const caught = error => { escaped = error; }; process.on("uncaughtException", caught);
    gone = true; const before = asked; await until(() => asked > before + 2, "the presence repeats"); process.off("uncaughtException", caught);
    check.equal(escaped, undefined);
  }
  // ---- an unlock given from the request window outlives the window: Vault quits after the last answer, and the asking app still has its open vault ----
  {
    const { home } = await begin("quit"), manager = await as(home, "vault-cli"); await manager.create(password);
    const asker = await joined(home, manager, "synthetic-app"), quitter = open(home); quitter.start(); await until(() => quitter.snapshot().phase === "ready", "ready");
    await manager.lock(); await quitter.refresh();
    const held = await asker.prompts.unlock("synthetic reason"); await until(() => quitter.snapshot().prompt?.id === held.id, "unlock prompt");
    await wait(1100); check.equal((await quitter.unlock(password)).ok, true); check.deepEqual(await asker.prompts.wait(held.id), { state: "done" });
    check.equal(quitter.snapshot().pending, 0);
    await quitter.stop(); await wait(1500); check.equal((await manager.status()).unlocked, true);
  }
  // ---- the real service ---------------------------------------------------------------------------------------------------------------------
  {
    const { home, service } = await begin("one"), arrived = [], changes = [], link = open(home);
    link.onArrival(ids => arrived.push(...ids)); link.onChange(snapshot => changes.push(snapshot.phase));
    check.equal(link.snapshot().phase, "starting"); link.start();
    await until(() => link.snapshot().phase === "ready", "ready");
    // Whether Windows Hello can be used is what the machine's helper says, so only its type is known here.
    check.equal(typeof link.snapshot().helloAvailable, "boolean");
    check.deepEqual({ ...link.snapshot(), settings: four(link.snapshot().settings), helloAvailable: false, prompt: null }, { phase: "ready", problem: null, created: false, unlocked: false, serving: false, hello: false, helloAvailable: false, proof: false, settings: DEFAULTS, prompt: null, pending: 0, batch: 0 });
    // The app's own folder is inside the home and is not one the service made.
    const names = await readdir(home);
    check.equal(names.includes("app"), false); check.equal(names.filter(name => !name.includes(".")).every(name => SERVICE_FOLDERS.includes(name)), true); check.equal(SERVICE_FOLDERS.includes("app"), false); check.equal(dataFolder(home), join(home, "app"));
    check.equal(changes.includes("ready"), true);
    // A vault is created with the typed password; the recovery key is held for the sheet until the person is done.
    const made = await link.create(password);
    check.equal(made.ok, true); check.match(made.recovery, key); check.equal(link.recovery(), made.recovery);
    check.equal(link.snapshot().created, true); check.equal(link.snapshot().unlocked, true);
    check.equal((await link.create(password)).ok, false); check.equal(link.recovery(), made.recovery);
    // The key counts as safe once the sheet was saved or printed; a new key starts unsafe again.
    check.equal(link.secured(), false); link.secure(); check.equal(link.secured(), true);
    link.release(); check.equal(link.recovery(), undefined); check.equal(link.secured(), false);
    const manager = await as(home, "vault-cli"), asker = await joined(home, manager, "synthetic-app"), other = await joined(home, manager, "other-app"), agent = await joined(home, manager, "claude-code", "agent");

    // An unlock prompt names the app that asks, by its registered name and id; a wrong password does not answer it, the right one does.
    check.equal((await link.lock()).ok, true); check.equal(link.snapshot().unlocked, false);
    const ticket = await asker.prompts.unlock("synthetic reason");
    await until(() => link.snapshot().prompt?.id === ticket.id, "unlock prompt");
    check.deepEqual(link.snapshot().prompt, { id: ticket.id, kind: "unlock", app: { id: "synthetic-app", name: "Synthetic synthetic-app" }, reason: "synthetic reason", expiresAt: ticket.expiresAt });
    check.deepEqual(arrived, [ticket.id]);
    const missed = await link.unlock(wrong); check.deepEqual(missed, { ok: false, code: "locked" });
    check.equal((await link.unlock(password)).ok, false); // still inside the pause that follows a mistake
    await wait(1100);
    check.deepEqual(await link.unlock(password), { ok: true }); check.equal(link.snapshot().unlocked, true);
    check.deepEqual(await asker.prompts.wait(ticket.id), { state: "done" }); await until(() => link.snapshot().prompt === null, "prompt gone");
    // Windows Hello that is not set up answers a code, and nothing opens.
    await link.lock(); check.deepEqual(await link.unlockWithHello(), { ok: false, code: "not_found" }); check.equal(link.snapshot().unlocked, false);
    // Cancel turns an unlock prompt down: the app that asked hears so.
    const again = await asker.prompts.unlock("synthetic reason"); await until(() => link.snapshot().prompt?.id === again.id, "second unlock prompt");
    check.equal((await link.dismiss(again.id)).ok, true); check.equal(link.snapshot().prompt, null); check.deepEqual(await asker.prompts.wait(again.id), { state: "cancelled" });
    await wait(1100); check.equal((await link.unlock(password)).ok, true);
    // Every waiting request is counted, whichever one is shown, and the count returns to 0 once they are answered.
    await link.lock(); check.equal(link.snapshot().pending, 0);
    // Two unlock asks of different apps are one request for the person (one unlock opens the vault for both), so the second one here is a permission.
    const first = await asker.prompts.unlock("one"), second = await other.permissions.request();
    await until(() => link.snapshot().pending === 2, "two waiting"); check.equal(link.snapshot().prompt?.id, first.id);
    check.equal((await link.dismiss(first.id)).ok, true); check.equal(link.snapshot().pending, 1);
    check.equal((await link.dismiss(second.id)).ok, true); check.equal(link.snapshot().pending, 0);
    await asker.prompts.wait(first.id); await other.prompts.wait(second.id);
    await wait(1100); check.equal((await link.unlock(password)).ok, true);
    // An unlock given from the request window still holds for the asking app after Vault has quit (the window closes after the last answer).

    // A run: the commands, project and folder as asked, the names too short to hide, and an answer from the person.
    const project = newEntry("env"); project.title = "sprout"; project.fields = [{ id: "DATABASE_URL", name: "DATABASE_URL", secret: true, value: canary }, { id: "DEBUG", name: "DEBUG", secret: true, value: "1" }];
    await manager.entries.save(project, 0, { masterPassword: password });
    const folder = join(scratch, "project"); await mkdir(folder);
    const environment = { SystemRoot: process.env.SystemRoot ?? "", PATH: process.env.PATH ?? "" };
    const ask = async (name, commands) => (await agent.runs.submit({ project: name, cwd: folder, commands, env: environment })).id;
    const show = [process.execPath, "-e", "console.log('synthetic output ' + (process.env.DATABASE_URL ? 'values' : 'none'))"];
    let id = await ask("sprout", [show, ["npm", "run", "db:seed"]]);
    await until(() => link.snapshot().prompt?.id === id, "run prompt");
    check.deepEqual(link.snapshot().prompt, { id, kind: "run", app: { id: "claude-code", name: "Claude Code" }, project: "sprout", cwd: folder, commands: [show, ["npm", "run", "db:seed"]], short: ["DEBUG"], problem: null, expiresAt: link.snapshot().prompt.expiresAt });
    check.deepEqual(await link.approveRun(id, wrong), { ok: false, code: "locked" }); check.equal(link.snapshot().prompt?.id, id);
    await wait(1100);
    check.deepEqual(await link.approveRun(id, password), { ok: true });
    const finished = await until(async () => { const progress = await agent.runs.get(id); return progress.status === "done" || progress.status === "failed" ? progress : undefined; }, "run finished");
    check.equal(finished.status === "done" || finished.commands[0].status === "done", true);
    check.ok(finished.chunks.some(chunk => chunk.text.includes("synthetic output values")));
    check.equal(JSON.stringify(finished).includes(canary), false);
    check.equal(link.snapshot().prompt, null);
    // Reject turns a run down: nothing runs. A project that is not in Vault is said so before anything is approved.
    id = await ask("sprout", [show]); await until(() => link.snapshot().prompt?.id === id, "second run prompt");
    check.equal((await link.dismiss(id)).ok, true); check.equal(link.snapshot().prompt, null); check.equal((await agent.runs.get(id)).status, "rejected");
    id = await ask("absent", [show]); await until(() => link.snapshot().prompt?.id === id, "run prompt without a project");
    check.equal(link.snapshot().prompt.problem, "missing"); check.equal((await link.dismiss(id)).ok, true);

    // An app asks to import: the permission goes to that app, as the prompt names it, and only after the password.
    const permit = await asker.permissions.request(); await until(() => link.snapshot().prompt?.id === permit.id, "permission prompt");
    check.deepEqual(link.snapshot().prompt, { id: permit.id, kind: "permission", app: { id: "synthetic-app", name: "Synthetic synthetic-app" }, permission: "import", expiresAt: permit.expiresAt });
    check.deepEqual(await link.allowImport("00000000-0000-4000-8000-00000000dead", password), { ok: false, code: "not_found" });
    check.deepEqual(await link.allowImport(permit.id, wrong), { ok: false, code: "locked" }); check.equal((await asker.apps.self()).permissions.includes("import"), false);
    await wait(1100);
    check.deepEqual(await link.allowImport(permit.id, password), { ok: true });
    check.deepEqual((await asker.apps.self()).permissions, ["import"]); check.deepEqual((await other.apps.self()).permissions, []); check.deepEqual(await asker.prompts.wait(permit.id), { state: "done" });
    await until(() => link.snapshot().prompt === null, "permission answered");
    const denied = await other.permissions.request(); await until(() => link.snapshot().prompt?.id === denied.id, "second permission prompt");
    check.equal((await link.dismiss(denied.id)).ok, true); check.deepEqual(await other.prompts.wait(denied.id), { state: "cancelled" }); check.deepEqual((await other.apps.self()).permissions, []);

    // Recovery opens the vault with a new password and gives a new key; the old password stops working.
    await link.lock(); await wait(1100);
    const recovered = await link.recover(made.recovery, changed);
    check.equal(recovered.ok, true); check.match(recovered.recovery, key); check.notEqual(recovered.recovery, made.recovery); check.equal(link.recovery(), recovered.recovery); check.equal(link.snapshot().unlocked, true); check.equal(link.secured(), false);
    await link.lock(); await wait(1100); check.deepEqual(await link.unlock(password), { ok: false, code: "locked" }); await wait(1100); check.deepEqual(await link.unlock(changed), { ok: true });
    check.deepEqual(await link.recover("AAAA-BBBB", changed), { ok: false, code: "locked" });
    // The master password changes by the current one and the new one typed twice: a wrong current one is named, the window stays unlocked, the old password stops and the new one opens.
    const renewed = randomBytes(30).toString("base64");
    check.deepEqual(await link.changePassword(changed, renewed, `${renewed}x`), { ok: false, code: "password_mismatch" }); check.deepEqual(await link.changePassword(changed, changed, changed), { ok: false, code: "password_same" });
    await wait(1100); check.deepEqual(await link.changePassword(wrong, renewed, renewed), { ok: false, code: "wrong_password" }); check.deepEqual(await link.changePassword(changed, renewed, renewed), { ok: false, code: "limited" });
    await wait(2100); check.deepEqual(await link.changePassword(changed, renewed, renewed), { ok: true }); check.equal(link.snapshot().unlocked, true);
    await link.lock(); await wait(1100); check.deepEqual(await link.unlock(changed), { ok: false, code: "locked" }); await wait(1100); check.deepEqual(await link.unlock(renewed), { ok: true });
    check.deepEqual(await link.changePassword(renewed, changed, changed), { ok: true }); check.equal(link.snapshot().unlocked, true);
    // Settings follow the service; a change made elsewhere is read on the next turn.
    await manager.settings.set({ ...DEFAULTS, theme: "light", language: "es" });
    await link.refresh(true); check.equal(link.snapshot().settings.theme, "light"); check.equal(link.snapshot().settings.language, "es");
    // A choice made in the window is saved by the service first and then shown; the settings of the service are the ones that count.
    const chosen = { idleMinutes: 15, lockWithLastApp: false, language: "en", theme: "dark" };
    check.deepEqual(await link.saveSettings({ ...chosen, extra: "x" }), { ok: true }); check.deepEqual(four(link.snapshot().settings), chosen); check.deepEqual(four(await manager.settings.get()), chosen);
    check.equal(service.vault.memory.idle, 15 * 60000); check.equal(service.lifecycle.lockWithLastApp, false);
    check.deepEqual(await link.saveSettings({ ...chosen, idleMinutes: 1441 }), { ok: false, code: "invalid" }); check.deepEqual(four(link.snapshot().settings), chosen);
    check.deepEqual(four(await manager.settings.set(DEFAULTS)), DEFAULTS); await link.refresh(true); check.deepEqual(four(link.snapshot().settings), DEFAULTS);
    await link.stop(); check.equal((await service.apps.list()).length >= 5, true);
  }

  // ---- a new vault from an encrypted backup ----------------------------------------------------------------------------------------------------
  {
    const { home, service } = await begin("restore"), link = open(home), asBackup = async (word, entries) => {
      const made = await createEnvelope(word); return { format: "vault-backup", version: 1, envelope: made.state, sealed: await encryptJson(made.key, { entries, chunks: [] }, "backup") };
    };
    const login = newEntry("login"); login.title = "Northwind Mail"; login.fields = [{ id: "username", name: "Username", secret: false, value: "alex" }, { id: "password", name: "Password", secret: true, value: canary }, { id: "website", name: "Website", secret: false, value: "https://northwind.example" }];
    const backup = await asBackup(password, [login]);
    link.start(); await until(() => link.snapshot().phase === "ready", "ready");
    check.deepEqual(await link.restoreBackup(password), { ok: false, code: "no_backup" });
    link.backup.set("backup.vault", backup);
    // A mistake in the backup's password never becomes the master password: no vault is made.
    check.deepEqual(await link.restoreBackup(wrong), { ok: false, code: "wrong_backup_password" }); check.equal((await service.vault.store.envelope()).state, null); check.equal(link.snapshot().created, false);
    link.backup.set("broken.vault", { ...backup, envelope: { format: 1 } }); check.deepEqual(await link.restoreBackup(password), { ok: false, code: "wrong_backup_password" }); check.equal(link.snapshot().created, false);
    link.backup.set("backup.vault", backup);
    const restored = await link.restoreBackup(password);
    check.equal(restored.ok, true); check.equal(restored.restored, true); check.match(restored.recovery, key); check.equal(link.recovery(), restored.recovery);
    check.equal(link.snapshot().created, true); check.equal(link.snapshot().unlocked, true);
    const manager = await as(home, "vault-cli"), rows = await manager.entries.list();
    check.deepEqual(rows.map(row => row.entry.title), ["Northwind Mail"]); check.equal(rows[0].entry.fields.find(field => field.id === "password").value, ""); check.deepEqual(await manager.entries.reveal(rows[0].entry.id, "password", { masterPassword: password }), { value: canary });
    // The backup is used once, and the vault keeps the backup's password as its master password.
    check.deepEqual(await link.restoreBackup(password), { ok: false, code: "no_backup" });
    await link.lock(); await wait(1100); check.deepEqual(await link.unlock(password), { ok: true });
    await link.stop();
  }

  // ---- stand-in clients: what the service cannot be made to do on demand ------------------------------------------------------------------------
  const fake = (overrides = {}) => {
    const calls = [], record = name => (...args) => { calls.push([name, ...args]); return overrides[name]?.(...args) ?? Promise.resolve({ ok: true }); };
    const client = {
      close: async () => { calls.push(["close"]); }, settings: { get: async () => DEFAULTS, set: async value => { calls.push(["settings", value]); return value; } }, status: async () => { calls.push(["status"]); return overrides.status?.() ?? { created: true, unlocked: false, present: 1, idleMs: 0 }; },
      erase: { progress: async () => { throw { code: "operation_missing" }; } },
      runs: { list: async () => [], approve: record("approve"), approveWithHello: record("approveWithHello") },
      ask: { answer: record("askAnswer") },
      prompts: { list: async () => { calls.push(["list"]); return overrides.list?.() ?? []; }, dismiss: record("dismiss") },
      permissions: { importWithPassword: record("importWithPassword"), importWithHello: record("importWithHello") },
      keys: { pickOptions: async id => { calls.push(["pickOptions", id]); return overrides.pickOptions?.(id) ?? { app: { id: "sample", name: "Sample" }, keys: [] }; }, pickApprove: (...args) => { calls.push(["pickApprove", ...args]); return overrides.pickApprove?.(...args) ?? Promise.resolve({ ok: true }); }, pickApproveWithHello: record("pickApproveWithHello") },
      create: record("create"), restore: record("restore"), restoreFromFile: record("restoreFromFile"), unlock: record("unlock"), hello: { unlock: record("helloUnlock"), enable: record("helloEnable"), disable: record("helloDisable") },
    };
    return { client, calls };
  };
  {
    // A pick prompt: its keys are read once for the card on screen (blank until then, and read again after a failure), the answer names the entry and the prompt on hand, and a window that names another prompt gets nothing.
    const id = "00000000-0000-4000-8000-000000000021", entry = "00000000-0000-4000-8000-000000000022", gone = "00000000-0000-4000-8000-000000000023";
    const prompt = { id, kind: "pick", app: { id: "sample", name: "Sample" }, createdAt: "2026-12-10T12:00:00.000Z", expiresAt: new Date(Date.now() + 60000).toISOString(), summary: {} };
    let failing = true, listed = [prompt];
    const keys = [{ id: entry, label: "Synthetic key", allowed: false }, { id: gone, label: "Other key", allowed: true }];
    const { client, calls } = fake({ list: async () => listed, pickOptions: async () => { if (failing) throw { code: "unavailable" }; return { app: { id: "sample", name: "Sample" }, keys }; } });
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().prompt?.id === id, "pick prompt"); check.equal(link.snapshot().prompt.kind, "pick"); check.equal(link.snapshot().prompt.options, null);
    await until(() => calls.filter(call => call[0] === "pickOptions").length >= 2, "the keys are asked again after a failure"); failing = false;
    await until(() => link.snapshot().prompt.options !== null, "the keys arrive"); check.deepEqual(link.snapshot().prompt.options, keys);
    const asked = calls.filter(call => call[0] === "pickOptions").length; await wait(120); check.equal(calls.filter(call => call[0] === "pickOptions").length, asked);
    check.deepEqual(await link.pickApprove("00000000-0000-4000-8000-0000000000aa", entry, "Synthetic key", "pw"), { ok: false, code: "not_found" }); check.equal(calls.some(call => call[0] === "pickApprove"), false);
    check.deepEqual(await link.pickApprove(id, entry, "Synthetic key", "pw"), { ok: true }); check.deepEqual(calls.find(call => call[0] === "pickApprove"), ["pickApprove", id, entry, "Synthetic key", "pw"]);
    check.equal(link.snapshot().prompt, null); listed = [];
    // Windows Hello answers with the handle of the window; a pick prompt is not answered as a key prompt, nor a key prompt as a pick.
    const second = { ...prompt, id: gone, createdAt: "2026-12-10T12:00:01.000Z" }; listed = [second];
    await until(() => link.snapshot().prompt?.id === gone, "second pick prompt"); await until(() => link.snapshot().prompt.options !== null, "its keys");
    check.deepEqual(await link.keyApprove(gone, "pw"), { ok: false, code: "not_found" });
    check.deepEqual(await link.pickApproveWithHello(gone, entry, "Synthetic key"), { ok: true }); check.deepEqual(calls.find(call => call[0] === "pickApproveWithHello").slice(0, 5), ["pickApproveWithHello", gone, entry, "Synthetic key", "1"]);
    // Deny and Close are the dismissal every prompt has.
    listed = [{ ...prompt, id: "00000000-0000-4000-8000-000000000024", createdAt: "2026-12-10T12:00:02.000Z" }];
    await until(() => link.snapshot().prompt?.id === "00000000-0000-4000-8000-000000000024", "third pick prompt"); check.deepEqual(await link.dismiss("00000000-0000-4000-8000-000000000024"), { ok: true });
    check.deepEqual(calls.find(call => call[0] === "dismiss"), ["dismiss", "00000000-0000-4000-8000-000000000024"]);
    await link.stop();
  }
  {
    // A key that changed under the card: the service refuses the answer as no longer pending, and the card gets the keys as they are now.
    const id = "00000000-0000-4000-8000-000000000031", entry = "00000000-0000-4000-8000-000000000032";
    const prompt = { id, kind: "pick", app: { id: "sample", name: "Sample" }, createdAt: "2026-12-10T12:00:00.000Z", expiresAt: new Date(Date.now() + 60000).toISOString(), summary: {} };
    let keys = [{ id: entry, label: "Before", allowed: false }];
    const { client, calls } = fake({ list: async () => [prompt], pickOptions: async () => ({ app: { id: "sample", name: "Sample" }, keys }), pickApprove: async () => { throw { code: "not_pending" }; } });
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().prompt?.options !== null && link.snapshot().prompt?.options !== undefined, "the keys arrive");
    check.deepEqual(link.snapshot().prompt.options.map(option => option.label), ["Before"]); keys = [{ id: entry, label: "After", allowed: false }];
    check.deepEqual(await link.pickApprove(id, entry, "Before", "pw"), { ok: false, code: "not_pending" });
    check.deepEqual(link.snapshot().prompt.options.map(option => option.label), ["After"]); check.deepEqual(calls.find(call => call[0] === "pickApprove"), ["pickApprove", id, entry, "Before", "pw"]);
    await link.stop();
  }
  {
    // A key deleted or emptied under the card: the service answers not found, and the card gets the keys as they are now, without it.
    const id = "00000000-0000-4000-8000-000000000041", gone = "00000000-0000-4000-8000-000000000042", kept = "00000000-0000-4000-8000-000000000043";
    const prompt = { id, kind: "pick", app: { id: "sample", name: "Sample" }, createdAt: "2026-12-10T12:00:00.000Z", expiresAt: new Date(Date.now() + 60000).toISOString(), summary: {} };
    let keys = [{ id: gone, label: "Gone", allowed: false }, { id: kept, label: "Kept", allowed: true }];
    const { client } = fake({ list: async () => [prompt], pickOptions: async () => ({ app: { id: "sample", name: "Sample" }, keys }), pickApprove: async () => { throw { code: "not_found" }; }, pickApproveWithHello: async () => { throw { code: "not_found" }; } });
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().prompt?.options?.length === 2, "the keys arrive"); await wait(30);
    keys = [{ id: kept, label: "Kept", allowed: true }];
    check.deepEqual(await link.pickApprove(id, gone, "Gone", "pw"), { ok: false, code: "not_found" });
    check.deepEqual(link.snapshot().prompt.options.map(option => option.label), ["Kept"]); check.equal(link.snapshot().prompt.id, id);
    keys = [];
    check.deepEqual(await link.pickApproveWithHello(id, kept, "Kept"), { ok: false, code: "not_found" });
    check.deepEqual(link.snapshot().prompt.options, []);
    await link.stop();
  }
  {
    // A typed-secret request: the values go to the service with the prompt on hand, a window naming another prompt gets nothing, and the answered card leaves.
    const id = "00000000-0000-4000-8000-000000000061", elsewhere = "00000000-0000-4000-8000-000000000062";
    const prompt = { id, kind: "entryask", app: { id: "sample", name: "Sample" }, createdAt: "2026-12-10T12:00:00.000Z", expiresAt: new Date(Date.now() + 60000).toISOString(), summary: { kind: "env", name: "Synthetic", note: "", fields: ["A", "B"], exists: true } };
    const { client, calls } = fake({ list: async () => [prompt] });
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().prompt?.id === id, "ask prompt"); check.deepEqual(link.snapshot().prompt, { id, kind: "entryask", app: { id: "sample", name: "Sample" }, secret: "env", name: "Synthetic", note: "", fields: ["A", "B"], exists: true, expiresAt: prompt.expiresAt });
    check.deepEqual(await link.askAnswer(elsewhere, "once", ["1", "2"]), { ok: false, code: "not_found" }); check.equal(calls.some(call => call[0] === "askAnswer"), false);
    check.deepEqual(await link.askAnswer(id, "save", ["1", ""]), { ok: true }); check.deepEqual(calls.find(call => call[0] === "askAnswer"), ["askAnswer", id, "save", ["1", ""]]);
    await link.stop();
  }
  {
    // A request with files: the chosen files stay here, go up in the order of the labels, and are taken back when the answer is refused.
    const id = "00000000-0000-4000-8000-000000000063", other = "00000000-0000-4000-8000-000000000064", folder = await mkdtemp(join(resolve(tmpdir()), "app-ask-"));
    const one = join(folder, "one.pem"), two = join(folder, "two.json"), empty = join(folder, "empty.txt"); await writeFile(one, "first"); await writeFile(two, "second"); await writeFile(empty, "");
    const expiresAt = Date.now() + 60000, prompt = { id, kind: "entryask", app: { id: "sample", name: "Sample" }, createdAt: new Date().toISOString(), expiresAt: new Date(expiresAt).toISOString(), summary: { kind: "doc", name: "Synthetic", note: "", fields: [], files: ["A", "B"], exists: false } };
    let refuse = true; const stored = new Map(), sent = [];
    const { client } = fake({ list: async () => [prompt] });
    client.chunks = { put: async data => ({ ids: data.map(value => { const chunk = randomUUID(); stored.set(chunk, value); return chunk; }) }), remove: async ids => { for (const chunk of ids) stored.delete(chunk); } };
    client.ask = { answer: async (...args) => { sent.push(args); if (refuse) throw { code: "conflict" }; } };
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().prompt?.id === id, "ask prompt with files"); check.deepEqual(link.snapshot().prompt.files, ["A", "B"]);
    const files = createAskFiles(), asked = () => true;
    const second = await files.choose(id, 1, two, expiresAt, asked), first = await files.choose(id, 0, one, expiresAt, asked);
    check.deepEqual(Object.keys(first).sort(), ["id", "name", "size", "type"]); check.deepEqual([first.name, first.size, second.name, second.type], ["one.pem", 5, "two.json", "application/json"]);
    await check.rejects(files.choose(id, 0, empty, expiresAt, asked), error => error.code === "empty");
    await check.rejects(files.choose(id, 0, join(folder, "absent"), expiresAt, asked), error => error.code === "unreadable");
    await check.rejects(files.choose(id, 0, folder, expiresAt, asked), error => error.code === "unreadable");
    await check.rejects(files.choose(id, 0, one, expiresAt, () => false), error => error.code === "locked");
    check.deepEqual(await link.askAnswer(id, "save", [], files), { ok: false, code: "conflict" }); check.equal(stored.size, 0);
    refuse = false; check.deepEqual(await link.askAnswer(id, "save", [], files), { ok: true });
    const [, , values, attached] = sent.at(-1); check.deepEqual(values, []); check.deepEqual(attached.map(file => [file.id, file.name, file.size]), [[first.id, "one.pem", 5], [second.id, "two.json", 6]]);
    check.deepEqual(attached.map(file => file.chunks.map(chunk => Buffer.from(stored.get(chunk), "base64").toString()).join("")), ["first", "second"]);
    // Answered, dropped, replaced, locked and expired: nothing is left to send.
    const gone = () => check.rejects(files.send(client, id, 1, async () => {}), error => error.code === "locked");
    await gone();
    await files.choose(id, 0, one, expiresAt, asked); files.remove(id, 0); await gone();
    await files.choose(id, 0, one, expiresAt, asked); files.follow(id); await files.send(client, id, 1, async () => {});
    await files.choose(id, 0, one, expiresAt, asked); files.follow(other); await gone();
    await files.choose(id, 0, one, expiresAt, asked); files.follow(undefined); await gone();
    await files.choose(id, 0, one, Date.now() + 20, asked); await wait(100); await gone();
    await files.choose(id, 0, one, expiresAt, asked); await files.choose(other, 0, two, expiresAt, asked); await gone(); files.wipe();
    // A file still being read when the vault locks or the request goes is never attached, and the bytes of a replaced file are wiped.
    for (const end of [() => files.follow(undefined), () => files.follow(other), () => files.wipe()]) {
      const reading = files.choose(id, 0, one, expiresAt, asked); end(); await check.rejects(reading, error => error.code === "locked"); await gone();
    }
    const held = []; const allocate = Buffer.alloc; Buffer.alloc = (...args) => { const value = allocate(...args); held.push(value); return value; };
    try { await files.choose(id, 0, one, expiresAt, asked); await files.choose(id, 0, two, expiresAt, asked); } finally { Buffer.alloc = allocate; }
    check.equal(held[0].every(byte => byte === 0), true); check.equal(held[1].subarray(0, 6).toString(), "second");
    await check.rejects(files.choose(id, 0, empty, expiresAt, asked), error => error.code === "empty"); await files.send(client, id, 1, async attached => { check.equal(attached[0].name, "two.json"); });
    check.equal(held[1].every(byte => byte === 0), true);
    // While the files of a request go up, they cannot be replaced or removed: what is stored is what was chosen.
    {
      const nine = join(folder, "nine.bin"), original = randomBytes(9 * 1048576); await writeFile(nine, original);
      // A read that begins before the send and ends during it is refused, and a wipe still ends the send: then another request can choose.
      {
        const sending = createAskFiles(); let release; const gate = new Promise(done => { release = done; });
        const service = { chunks: { put: async data => { await gate; return { ids: data.map(() => randomUUID()) }; }, remove: async () => {} } };
        await sending.choose(id, 0, nine, expiresAt, asked);
        const early = sending.choose(id, 0, one, expiresAt, asked), sent = sending.send(service, id, 1, async () => {}).then(() => "ok", error => error.code);
        await check.rejects(early, error => error.code === "busy");
        sending.wipe(); await sending.choose(other, 0, two, expiresAt, asked); check.equal(sending.remove(other, 0), true);
        release(); check.equal(await sent, "locked"); sending.wipe();
      }
      // Replaced or removed during the upload: refused, and what arrives is what was chosen.
      for (const refused of [false, true]) {
        const sending = createAskFiles(), went = []; let release; const gate = new Promise(done => { release = done; });
        const service = { chunks: { put: async data => { await gate; went.push(...data); return { ids: data.map(() => randomUUID()) }; }, remove: async () => {} } };
        await sending.choose(id, 0, nine, expiresAt, asked);
        const sent = sending.send(service, id, 1, async () => { if (refused) throw { code: "conflict" }; }).then(() => "ok", error => error.code);
        await check.rejects(sending.choose(id, 0, one, expiresAt, asked), error => error.code === "busy"); check.equal(sending.remove(id, 0), false);
        release(); check.equal(await sent, refused ? "conflict" : "ok");
        check.equal(Buffer.concat(went.map(value => Buffer.from(value, "base64"))).equals(original), true);
        // After a refused answer the files can be changed again.
        if (refused) { check.equal(sending.remove(id, 0), true); await sending.choose(id, 0, one, expiresAt, asked); }
        sending.wipe();
      }
    }
    // One entry takes 80 MB of files: the fifth of 20 MB is refused before anything goes up, and replacing one of four is not.
    {
      const twenty = join(folder, "twenty.bin"); await writeFile(twenty, Buffer.alloc(20 * 1048576, 1)); const full = createAskFiles();
      for (let at = 0; at < 4; at++) await full.choose(id, at, twenty, expiresAt, asked);
      await check.rejects(full.choose(id, 4, twenty, expiresAt, asked), error => error.code === "files_size");
      await check.rejects(full.choose(id, 4, one, expiresAt, asked), error => error.code === "files_size");
      await full.choose(id, 3, twenty, expiresAt, asked); await full.choose(id, 3, one, expiresAt, asked); await full.choose(id, 4, one, expiresAt, asked); full.wipe();
    }
    await link.stop(); await rm(folder, { recursive: true, force: true });
  }
  const slow = sleeps => ms => { sleeps.push(ms); return wait(1); };
  {
    // Close the request window only after the service confirms the queue is empty.
    const prompt = id => ({ id, kind: "permission", app: { id: "sample", name: "Sample" }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(), summary: { permission: "import" } });
    const first = prompt("first"), second = prompt("second");
    let queue = [first], drains = 0;
    const reply = Promise.withResolvers();
    const { client, calls } = fake({ list: () => queue, dismiss: async id => { if (id === first.id) { queue = [first, second]; await reply.promise; queue = [second]; } else queue = []; } });
    const link = open("unused", { connect: async () => client, sleep: () => wait(5) });
    link.onDrained(() => { drains++; }); link.start();
    await until(() => link.snapshot().prompt?.id === first.id, "first request");
    const answer = link.dismiss(first.id);
    await until(() => link.snapshot().pending === 2, "second request waiting");
    check.deepEqual(await link.dismiss(first.id), { ok: false, code: "not_pending" });
    check.deepEqual(await link.dismiss(second.id), { ok: false, code: "not_found" });
    check.equal(calls.filter(call => call[0] === "dismiss").length, 1);
    reply.resolve(); check.equal((await answer).ok, true);
    await until(() => link.snapshot().prompt?.id === second.id, "second request arrived during first answer");
    check.equal(drains, 0);
    check.equal((await link.dismiss(second.id)).ok, true);
    await until(() => drains === 1, "confirmed empty queue");
    await link.stop();
  }
  {
    // A window that closes because every request was answered reads, dismisses and answers nothing that arrives after; one the person closes by hand ends the ssh requests it held.
    const ssh = (id, entry) => ({ id, kind: "ssh", app: { id: `ssh-${"a".repeat(32)}`, name: "ssh" }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(), summary: { entry, label: "Server" } });
    const first = ssh("00000000-0000-4000-8000-000000000031", "00000000-0000-4000-8000-000000000032"), late = ssh("00000000-0000-4000-8000-000000000033", "00000000-0000-4000-8000-000000000032");
    let queue = [first], drains = 0;
    const { client, calls } = fake({ list: () => queue, dismiss: async () => { queue = []; } });
    const link = open("unused", { connect: async () => client, sleep: () => wait(5) });
    link.onDrained(() => { drains++; link.closeDrained(); }); link.start();
    await until(() => link.snapshot().prompt?.id === first.id, "ssh request");
    queue = []; await until(() => link.snapshot().pending === 0 && drains === 1, "drained");
    // A request arrives while the window closes: the window does not read it and does not dismiss it.
    queue = [late]; await wait(150); check.equal(link.snapshot().pending, 0);
    await link.stop(); check.equal(calls.filter(call => call[0] === "dismiss").length, 0); check.equal(calls.filter(call => call[0] === "close").length, 1);
    const held = fake({ list: () => [first], dismiss: async () => undefined }), byHand = open("unused", { connect: async () => held.client, sleep: () => wait(5) }); byHand.start();
    await until(() => byHand.snapshot().prompt?.id === first.id, "ssh request again");
    await byHand.stop(); check.deepEqual(held.calls.filter(call => call[0] === "dismiss"), [["dismiss", first.id]]);
  }
  {
    // While the person's proof of the sitting stands, the answer carries none: each kind of request goes to its own call with the id and nothing else.
    const make = (id, kind, extra = {}) => ({ id, kind, app: { id: "sample", name: "Sample" }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(), summary: extra });
    const ids = ["run", "permission", "key", "ssh", "sign", "pick"].map((kind, index) => [kind, `00000000-0000-4000-8000-0000000000${40 + index}`]);
    const entry = "00000000-0000-4000-8000-000000000050";
    let queue = [], valid = true; const record = [];
    const { client, calls } = fake({ status: async () => ({ created: true, unlocked: true, present: 1, idleMs: 0, proofValid: valid }), list: () => queue, pickOptions: async () => ({ app: { id: "sample", name: "Sample" }, keys: [] }) });
    Object.assign(client.runs, { approveHeld: async id => { record.push(["run", id]); return { ok: true }; } });
    Object.assign(client.permissions, { importHeld: async (app, id) => { record.push(["permission", app, id]); return {}; } });
    Object.assign(client.keys, { approveHeld: async id => { record.push(["key", id]); return { ok: true }; }, pickApproveHeld: async (id, key, label) => { record.push(["pick", id, key, label]); return { ok: true }; } });
    client.sshApprove = async (id, proof) => { record.push(["ssh", id, proof]); return { ok: true }; }; client.signing = { approve: async (id, proof) => { record.push(["sign", id, proof]); return { ok: true }; } };
    const link = open("unused", { connect: async () => client, sleep: () => wait(5) }); link.start();
    await until(() => link.snapshot().proof === true, "the proof is told"); valid = false; await until(() => link.snapshot().proof === false, "the proof lapses"); valid = true; await until(() => link.snapshot().proof === true, "the proof is told again");
    const calling = { run: id => link.approveHeld(id), permission: id => link.approveHeld(id), key: id => link.approveHeld(id), ssh: id => link.approveHeld(id), sign: id => link.approveHeld(id), pick: id => link.pickApproveHeld(id, entry, "Synthetic key") };
    for (const [kind, id] of ids) {
      queue = [make(id, kind, kind === "pick" ? {} : kind === "run" ? { project: "p", cwd: "c", commands: [["x"]] } : kind === "permission" ? { permission: "import" } : kind === "sign" ? { name: "n", label: "l", digest: "d" } : { entry: "e", label: "l" })];
      await until(() => link.snapshot().prompt?.id === id, `${kind} request`); check.equal((await calling[kind](id)).ok, true); queue = [];
      await until(() => link.snapshot().prompt === null, `${kind} answered`);
    }
    check.deepEqual(record, [["run", ids[0][1]], ["permission", "sample", ids[1][1]], ["key", ids[2][1]], ["ssh", ids[3][1], {}], ["sign", ids[4][1], {}], ["pick", ids[5][1], entry, "Synthetic key"]]);
    check.equal(calls.some(call => call[0] === "approve" || call[0] === "importWithPassword"), false);
    await link.stop();
  }
  {
    // "Approve all": the requests of the kind on screen that need no choice are answered with one call and one proof; the others stay.
    const make = (id, kind, extra, minutes = 1) => ({ id, kind, app: { id: "sample", name: "Sample" }, createdAt: new Date(Date.now() - (60 - Number(id.slice(-2))) * 1000).toISOString(), expiresAt: new Date(Date.now() + minutes * 60000).toISOString(), summary: extra });
    let counter = 20; const id = number => `00000000-0000-4000-8000-0000000000${number}`, fresh = () => [1, 2, 3].map(() => make(id(++counter), "key", { entry: "e", label: `Key ${counter}` }));
    let keys = [11, 12, 13].map(number => make(id(number), "key", { entry: "e", label: `Key ${number}` })); const late = make(id(14), "key", { entry: "e", label: "late" }, -1), shut = make(id(15), "ssh", { entry: "", label: "" }), pick = make(id(16), "pick", {});
    let queue = [...keys, late, shut, pick]; const sent = []; let failing = false;
    const { client, calls } = fake({ list: () => queue, pickOptions: async () => ({ app: { id: "sample", name: "Sample" }, keys: [] }) });
    client.prompts.approveAll = async (ids, proof) => { sent.push([ids, proof]); return { results: ids.map(item => failing && item === keys[1].id ? { id: item, ok: false, code: "not_pending" } : { id: item, ok: true }) }; };
    const link = open("unused", { connect: async () => client, handle: () => "77", sleep: () => wait(5) }); link.start();
    await until(() => link.snapshot().prompt?.id === keys[0].id, "the first key request");
    // Three keys are on offer; the expired one, the SSH request that unlocks and the pick are not.
    check.equal(link.snapshot().batch, 3);
    check.deepEqual((await link.approveAll(keys.map(item => item.id), { password })).ok, true); check.deepEqual(sent.at(-1), [keys.map(item => item.id), { password }]);
    queue = [late, shut, pick]; link.refresh(); await until(() => link.snapshot().prompt?.id === late.id, "the keys leave"); check.equal(link.snapshot().batch, 0);
    keys = fresh(); queue = [...keys]; failing = true; link.refresh(); await until(() => link.snapshot().batch === 3, "offered again");
    const hello = await link.approveAllWithHello(keys.map(item => item.id)); check.equal(hello.ok, true); check.equal(hello.failed, 1); check.deepEqual(sent.at(-1), [keys.map(item => item.id), { hwnd: "77" }]);
    // One request alone is never a batch; the pick is its own card.
    keys = fresh(); queue = [keys[0]]; link.refresh(); await until(() => link.snapshot().batch === 0 && link.snapshot().prompt?.id === keys[0].id, "one alone"); check.equal((await link.approveAll([keys[1].id])).ok, false);
    // A reviewed request that left refuses the whole answer, with every way of answering; one that arrived after the review is not approved and stays.
    keys = fresh(); queue = [...keys]; failing = false; link.refresh(); await until(() => link.snapshot().batch === 3 && link.snapshot().prompt?.id === keys[0].id, "a list to review");
    const reviewed = keys.map(item => item.id), was = link.snapshot().batchKey, swapped = fresh()[0], count = sent.length;
    queue = [keys[0], keys[1], swapped]; link.refresh(); await until(() => link.snapshot().batchKey !== was, "one replaced by another, the count the same"); check.equal(link.snapshot().batch, 3);
    check.deepEqual(await link.approveAll(reviewed, { password }), { ok: false, code: "review_changed" }); check.deepEqual(await link.approveAllWithHello(reviewed), { ok: false, code: "review_changed" });
    check.deepEqual(await link.approveAll(reviewed), { ok: false, code: "review_changed" }); check.equal(sent.length, count);
    check.equal((await link.approveAll(reviewed.slice(0, 2), { password })).ok, true); check.deepEqual(sent.at(-1), [reviewed.slice(0, 2), { password }]);
    keys = fresh(); queue = [pick, ...keys]; link.refresh(); await until(() => link.snapshot().prompt?.kind === "pick", "the pick first"); check.equal(link.snapshot().batch, 0);
    // Reject all turns each one down with no proof.
    keys = fresh(); queue = [...keys]; link.refresh(); await until(() => link.snapshot().batch === 3, "offered for rejecting"); const before = calls.filter(call => call[0] === "dismiss").length;
    check.deepEqual(await link.rejectAll([keys[0].id, swapped.id]), { ok: false, code: "review_changed" });
    const rejected = await link.rejectAll(keys.map(item => item.id)); check.equal(rejected.ok, true); check.equal(rejected.failed, 0); check.deepEqual(calls.filter(call => call[0] === "dismiss").slice(before).map(call => call[1]), keys.map(item => item.id));
    await link.stop();
  }
  {
    // Asked too often is not "unavailable": the screen stays and the reads slow down.
    let limited = false; const sleeps = [], phases = [], { client } = fake();
    const status = client.status; client.status = async () => { if (limited) throw { code: "rate_limited" }; return status(); };
    const link = open("unused", { connect: async () => client, sleep: slow(sleeps) }); link.onChange(snapshot => phases.push(snapshot.phase)); link.start();
    await until(() => link.snapshot().phase === "ready" || link.snapshot().phase === "locked", "a first state"); const before = link.snapshot().phase; phases.length = 0; sleeps.length = 0; limited = true;
    await until(() => sleeps.includes(16000), "the reads slow down"); check.equal(link.snapshot().phase, before); check.equal(phases.includes("unavailable"), false); check.ok(Math.max(...sleeps) <= 30000);
    limited = false; await link.stop();
  }
  {
    // The prompt loop backs off on errors, up to 30 seconds, and starts over once an answer comes.
    let misses = 0; const sleeps = [], { client, calls } = fake({ list: async () => { if (misses < 8) { misses++; throw { code: "unavailable" }; } return []; } });
    const link = open("unused", { connect: async () => client, sleep: slow(sleeps) }); link.start();
    await until(() => calls.filter(call => call[0] === "list").length >= 10, "backoff");
    for (const wanted of [1000, 2000, 4000, 8000, 16000, 30000]) check.ok(sleeps.includes(wanted), `${wanted}`);
    check.equal(Math.max(...sleeps) <= 30000, true); check.equal(sleeps.filter(ms => ms === 30000).length >= 2, true);
    // Stopping ends both loops and leaves the service.
    await link.stop(); const quiet = calls.length; await wait(60);
    check.equal(calls.length, quiet); check.equal(calls.filter(call => call[0] === "close").length, 1);
  }
  {
    // Vault out of reach: the window is told why, and it comes back by itself.
    let reachable = false, attempts = 0; const { client } = fake();
    const link = open("unused", { connect: async () => { attempts++; if (!reachable) throw { code: "not_installed" }; return client; }, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().phase === "unavailable", "unavailable");
    check.equal(link.snapshot().problem, "not_installed"); check.equal(attempts >= 1, true);
    reachable = true; link.retry();
    await until(() => link.snapshot().phase === "ready", "reachable again"); check.equal(link.snapshot().problem, null);
    await link.stop();
  }
  {
    // A service that fails for other reasons: "unavailable", then ready when it answers.
    let broken = true; const { client } = fake({ status: async () => { if (broken) throw { code: "unavailable" }; return { created: true, unlocked: true, present: 1, idleMs: 0 }; } });
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().phase === "unavailable", "status fails"); check.equal(link.snapshot().problem, "unavailable");
    broken = false; await until(() => link.snapshot().phase === "ready" && link.snapshot().unlocked, "status answers"); await link.stop();
  }
  {
    // The permission is given to the app the prompt names; a window that names another id gets nothing.
    const id = "00000000-0000-4000-8000-000000000009", second = "00000000-0000-4000-8000-000000000010", prompt = (key, createdAt) => ({ id: key, kind: "permission", app: { id: "field-notes", name: "Field Notes" }, createdAt, expiresAt: new Date(Date.now() + 60000).toISOString(), summary: { permission: "import" } });
    const { client, calls } = fake({ list: async () => [prompt(id, "2026-10-09T12:00:00.000Z"), prompt(second, "2026-10-09T12:00:01.000Z")] });
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().prompt?.id === id, "permission prompt");
    check.deepEqual(await link.allowImport("00000000-0000-4000-8000-0000000000aa", "pw"), { ok: false, code: "not_found" }); check.equal(calls.some(call => call[0] === "importWithPassword"), false);
    check.deepEqual(await link.allowImport(id, "pw"), { ok: true }); check.deepEqual(calls.find(call => call[0] === "importWithPassword"), ["importWithPassword", "pw", "field-notes", id]);
    // An answered prompt leaves the screen at once, even while the service still lists it; the next one shows.
    check.equal(link.snapshot().prompt?.id, second); await wait(60); check.equal(link.snapshot().prompt?.id, second);
    check.deepEqual(await link.allowImportWithHello(second), { ok: true }); check.deepEqual(calls.find(call => call[0] === "importWithHello").slice(0, 4), ["importWithHello", "1", "field-notes", second]); check.equal(link.snapshot().prompt, null);
    await link.stop();
  }
  {
    // Windows Hello comes from the status of the service: enabled when its wrapped key exists, available when the helper says so. A status without it means neither.
    let hello = { available: true, enabled: true };
    const { client, calls } = fake({ status: async () => ({ created: true, unlocked: false, present: 1, idleMs: 0, ...hello ? { hello } : {} }) });
    const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start();
    await until(() => link.snapshot().phase === "ready", "ready with hello");
    check.equal(link.snapshot().hello, true); check.equal(link.snapshot().helloAvailable, true);
    hello = { available: false, enabled: true }; await link.refresh(); check.equal(link.snapshot().hello, true); check.equal(link.snapshot().helloAvailable, false);
    hello = { available: true, enabled: false }; await link.refresh(); check.equal(link.snapshot().hello, false); check.equal(link.snapshot().helloAvailable, true);
    hello = undefined; await link.refresh(); check.equal(link.snapshot().hello, false); check.equal(link.snapshot().helloAvailable, false);
    // Turning it on takes the master password and nothing else; turning it off takes nothing.
    check.deepEqual(await link.enableHello("synthetic"), { ok: true }); check.deepEqual(calls.find(call => call[0] === "helloEnable"), ["helloEnable", "synthetic"]);
    check.deepEqual(await link.disableHello(), { ok: true }); check.equal(calls.some(call => call[0] === "helloDisable"), true);
    // The settings go as the four keys, and the service's answer is what shows.
    check.deepEqual(await link.saveSettings({ ...DEFAULTS, theme: "dark" }), { ok: true }); check.deepEqual(calls.find(call => call[0] === "settings")[1], { ...DEFAULTS, theme: "dark" }); check.equal(link.snapshot().settings.theme, "dark");
    await link.stop();
  }
  {
    // A backup whose password opens it: the vault is made first with that password, then the backup is restored into it; a failed restore is reported, not hidden.
    const made = await createEnvelope(password), backup = { format: "vault-backup", version: 1, envelope: made.state, sealed: await encryptJson(made.key, { entries: [], chunks: [] }, "backup") };
    for (const version of [1, 2]) for (const failing of [false, true]) {
      const selected = version === 1 ? backup : { format: "vault-backup", version: 2, envelope: made.state, counts: { entries: 0, chunks: 0 } }, path = join(scratch, "backup.vault"), restore = async () => { if (failing) throw { code: "invalid" }; return { imported: 0, duplicates: 0, skipped: 0 }; };
      const { client, calls } = fake({ create: async () => ({ recovery: "ABCD - EFGH" }), restore, restoreFromFile: restore });
      const link = open("unused", { connect: async () => client, sleep: ms => wait(Math.min(ms, 10)) }); link.start(); await until(() => link.snapshot().phase === "ready", "ready");
      link.backup.set(path, selected);
      check.deepEqual(await link.restoreBackup(wrong), { ok: false, code: "wrong_backup_password" }); check.equal(calls.some(call => call[0] === "create"), false);
      check.deepEqual(await link.restoreBackup(password), { ok: true, recovery: "ABCD - EFGH", restored: !failing });
      check.deepEqual(calls.filter(call => ["create", "restore", "restoreFromFile"].includes(call[0])).map(call => [call[0], call[0] === "create" ? call[1] === password : call[1] === (version === 1 ? selected : path) && call[2] === password]), [["create", true], [version === 1 ? "restore" : "restoreFromFile", true]]);
      check.equal(link.recovery(), "ABCD - EFGH"); await link.stop();
    }
  }
} finally {
  for (const link of links) await link.stop().catch(() => undefined);
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true });
}
