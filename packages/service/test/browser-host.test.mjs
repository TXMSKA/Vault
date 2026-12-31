import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { newEntry, totp } from "vault-core";
import { startService } from "../src/server.ts";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { browserHost } from "../../cli/src/browser-host.ts";
import { registerBrowsers, unregisterBrowsers, windowsRegistry } from "../../cli/src/browsers.ts";
import { BROWSER_IDS } from "../../cli/src/browser-ids.ts";
import { install, stopService, uninstall } from "../../cli/src/install.ts";

// The program between the browser and Vault. Every value is synthetic, every home is a temporary folder, and the clipboard, the app and the registry are fakes.
const here = fileURLToPath(new URL(".", import.meta.url));
const scratch = await mkdtemp(join(resolve(tmpdir()), "service-host-")), services = [], clients = [], processes = [], hosts = [];
const previousHome = process.env.VAULT_HOME, previousLocale = process.env.LC_ALL;
process.env.LC_ALL = "en";
const password = randomBytes(30).toString("base64"), secret = () => `synthetic-${randomBytes(12).toString("hex")}`;
const TOTP = "JBSWY3DPEHPK3PXP", secrets = [password, TOTP];
let checks = 0, stage = "setup";
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "rejects", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (test, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(25)) { const found = await test(); if (found) return found; } throw new Error("timeout"); };
const frame = value => { const body = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)), head = Buffer.alloc(4); head.writeUInt32LE(body.length); return Buffer.concat([head, body]); };
/** Reads the frames of a host's output into `answers`. */
function reader(answers) {
  let held = Buffer.alloc(0);
  return chunk => {
    held = Buffer.concat([held, chunk]);
    while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
      const length = held.readUInt32LE(0); assert.ok(length <= 1024 * 1024); answers.push(JSON.parse(held.subarray(4, 4 + length).toString("utf8"))); held = held.subarray(4 + length);
    }
  };
}
const errors = [];
function talk(input, answers) {
  let next = 1;
  const answered = async (id, ms) => { const found = await until(() => answers.find(answer => answer.id === id && answer.more !== true), ms); if (found.error) errors.push(found); return found; };
  const ask = (op, fields = {}) => { const id = next++; input.write(frame({ id, op, ...fields })); return id; };
  return { ask, answered, call: async (op, fields, ms) => answered(ask(op, fields), ms) };
}
/** A host in this process: what it is sent and what it answers. */
function open(home, options = {}) {
  const input = new PassThrough(), answers = [], launched = [];
  const done = browserHost(["chrome-extension://testextension/", "--parent-window=0"], { home, input, output: reader(answers), ids: ["testextension"], launch: (app, args) => launched.push([app, args]), ...options });
  const host = { input, answers, launched, done, ...talk(input, answers), close: () => { input.end(); return done; }, events: () => answers.filter(answer => answer.event === "state").map(answer => answer.state) };
  hosts.push(host); return host;
}
function start(script, args = [], home) {
  const child = spawn(process.execPath, ["--max-old-space-size=2048", join(here, script), ...args], { env: { ...process.env, VAULT_HOME: home }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const answers = [], output = [], problems = []; processes.push(child);
  child.stdout.on("data", chunk => { output.push(chunk); });
  child.stderr.on("data", chunk => { problems.push(chunk); });
  child.stdout.on("data", reader(answers));
  const exited = new Promise(done => child.once("exit", code => done(code)));
  return { child, answers, output, problems, exited, ...talk(child.stdin, answers) };
}
const record = async (home, extra = {}) => { await mkdir(home, { recursive: true }); await writeFile(join(home, "install.json"), JSON.stringify({ version: 1, command: process.execPath, args: [join(here, "..", "src", "main.ts")], ...extra })); };
const marks = async home => (await readdir(join(home, "run", "hosts")).catch(() => [])).map(Number);
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (home, id, kind = "cosmic", options = {}) => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens(), ...options }); clients.push(api); return api; };
const rejects = (operation, code) => check.rejects(operation, error => error instanceof VaultClientError && error.code === code);
const fields = (entry, values) => { for (const field of entry.fields) if (field.id in values) field.value = values[field.id]; return entry; };
const login = (title, website, values = {}) => { const entry = fields(newEntry("login"), { username: "synthetic-user", password: secret(), website, ...values }); entry.title = title; secrets.push(entry.fields.find(field => field.id === "password").value); return entry; };
const value = (entry, id) => entry.fields.find(field => field.id === id).value;

try {
  stage = "a caller that is not the extension";
  for (const args of [[], ["chrome-extension://other/"], ["chrome-extension://testextension"], ["https://testextension/"]]) {
    const answers = []; check.equal(await browserHost(args, { home: scratch, input: new PassThrough(), output: reader(answers), ids: ["testextension"] }), 2); check.equal(answers.length, 0);
  }
  {
    const child = spawn(process.execPath, [join(here, "..", "..", "cli", "src", "main.ts"), "browser-host", "chrome-extension://unknown/"], { env: { ...process.env, VAULT_HOME: join(scratch, "stranger") }, windowsHide: true });
    processes.push(child); const said = []; child.stdout.on("data", chunk => said.push(chunk)); child.stderr.on("data", chunk => said.push(chunk)); child.stdin.end();
    check.equal(await new Promise(done => child.once("exit", done)), 2); check.equal(said.length, 0);
  }

  stage = "no installation, then no vault";
  const home = join(scratch, "home"), appFile = join(scratch, "Vault-app");
  await writeFile(appFile, "");
  process.env.VAULT_HOME = home;
  {
    const early = open(join(scratch, "empty"));
    const hello = await early.call("hello", { browser: "edge" });
    check.deepEqual([hello.ok, hello.state, hello.language], [true, "none", "en"]); check.match(hello.version, /^\d+\.\d+\.\d+/);
    check.equal((await early.call("connect")).error, "none"); check.equal((await early.call("logins")).error, "none");
    check.equal(existsSync(join(scratch, "empty")), false);
    check.equal(await early.close(), 0);
  }
  await record(home, { app: appFile });
  let ahead = 0;
  const service = await startService({ home, now: () => Date.now() + ahead, presenceMs: 1e12, idleMs: 24 * 3600000 }); services.push(service);
  const cards = () => service.prompts.pending(true).filter(prompt => prompt.kind === "app");
  const person = await as(home, "vault-app");
  const edge = open(home);
  check.equal((await edge.call("hello", { browser: "edge" })).state, "none");
  check.equal((await edge.call("hello", { browser: "chrome" })).error, "invalid");
  await person.create(password);

  stage = "not allowed yet";
  check.equal((await edge.call("hello", { browser: "edge" })).state, "ask");
  for (const [op, extra] of [["logins", {}], ["fill", { entry: randomUUID(), url: "https://example.com" }], ["reveal", { entry: randomUUID(), field: "password" }], ["save", { title: "", username: "", password: "synthetic-x", url: "https://example.com" }], ["unlock", {}], ["pictures", { ids: [] }]])
    check.equal((await edge.call(op, extra)).error, "pending");
  check.equal(cards().length, 0);

  stage = "denied card";
  const refusal = edge.ask("connect");
  const card = await until(() => cards().find(prompt => prompt.app.id === "browser-edge"));
  await person.prompts.dismiss(card.id);
  check.equal((await edge.answered(refusal)).error, "denied");
  check.equal(await edge.close(), 0);

  stage = "allowed";
  // One host at a time runs in this process: its mark is named by the process. The others are processes of their own.
  const clipCommand = [process.execPath, join(here, "browser-clip-fixture.mjs"), join(scratch, "clip.log"), "400"];
  let elapsed = 0;
  const host = open(home, { now: () => 1000 * 1000 * 1000 * 1000 + 7000 + elapsed, clip: clipCommand });
  check.equal((await host.call("hello", { browser: "chrome" })).state, "ask");
  const asking = host.ask("connect");
  const second = await until(() => cards().find(prompt => prompt.app.id === "browser-chrome"));
  await person.apps.approve(second.id, { password });
  check.equal((await host.answered(asking)).ok, true);
  check.equal((await host.call("connect")).ok, true);
  await until(() => host.events().includes("ready"));
  check.equal((await host.call("hello", { browser: "chrome" })).state, "ready");

  stage = "logins";
  const picture = n => `image:UklGR${"A".repeat(6)}XRUJQ${"A".repeat(n)}`;
  const same = login("B same", "https://example.com/signin", {}); same.totp = TOTP; same.icon = "glyph:bot:#e5a06a";
  const alike = login("A same", "example.com"), under = login("A under", "https://example.com", { username: "other-user" }), sibling = login("Sibling", "https://pay.example.com"), elsewhere = login("Elsewhere", "https://example.org");
  under.fields.find(field => field.id === "website").value = "https://example.com";
  const deeper = login("Parent", "https://example.net"); elsewhere.icon = picture(12);
  for (const entry of [same, alike, sibling, elsewhere, deeper]) await person.entries.save(entry, 0);
  const note = newEntry("note"); note.title = "Not a login"; note.note = "synthetic-note"; secrets.push("synthetic-note"); await person.entries.save(note, 0);
  {
    const answer = await host.call("logins", { url: "https://www.example.com/apps?token=1#x" });
    check.deepEqual(answer.here.map(row => [row.title, row.match]), [["A same", "same"], ["B same", "same"], ["Sibling", "related"]]);
    check.deepEqual(answer.all.map(row => row.title), ["A same", "B same", "Elsewhere", "Parent", "Sibling"]);
    const first = answer.all.find(row => row.id === same.id);
    check.deepEqual(first, { id: same.id, version: 1, title: "B same", username: "synthetic-user", website: "https://example.com/signin", icon: same.icon, hasCode: true });
    const pictured = answer.all.find(row => row.id === elsewhere.id);
    check.deepEqual([pictured.picture, "icon" in pictured, pictured.hasCode], [true, false, false]);
    for (const hidden of secrets) check.equal(JSON.stringify(answer).includes(hidden), false);
    const under = await host.call("logins", { url: "https://login.example.net/" });
    check.deepEqual(under.here.map(row => [row.title, row.match]), [["Parent", "under"]]);
    check.deepEqual((await host.call("logins")).here, []);
  }

  stage = "pictures";
  const pictured = [];
  for (let i = 0; i < 26; i++) { const entry = login(`Pictured ${i}`, "https://pictures.example"); entry.icon = picture(31000); await person.entries.save(entry, 0); pictured.push(entry); }
  {
    const id = host.ask("pictures", { ids: [...pictured.map(entry => entry.id), same.id, note.id, randomUUID()] });
    const last = await host.answered(id), parts = host.answers.filter(answer => answer.id === id);
    check.ok(parts.length >= 2); check.deepEqual(parts.map(part => part.more), [...parts.slice(1).map(() => true), false]);
    check.ok(parts.every(part => JSON.stringify(part).length < 701000)); check.equal(last.ok, true);
    check.deepEqual(Object.keys(Object.assign({}, ...parts.map(part => part.pictures))).sort(), pictured.map(entry => entry.id).sort());
    check.equal((await host.call("pictures", { ids: Array.from({ length: 41 }, () => randomUUID()) })).error, "invalid");
  }

  stage = "fill and code";
  ahead += 61000;
  {
    const filled = await host.call("fill", { entry: same.id, url: "https://example.com/other/page" });
    check.deepEqual([filled.username, filled.password], ["synthetic-user", value(same, "password")]);
    check.equal((await host.call("fill", { entry: same.id, url: "https://login.example.com" })).ok, true);
    for (const url of ["https://example.org", "https://pay.example.com.evil.test", "http://example.com/signin", "not an address"]) {
      for (const op of ["fill", "code"]) {
        const refused = await host.call(op, { entry: same.id, url });
        check.deepEqual([refused.error, refused.site, "password" in refused, "code" in refused], ["other_site", "example.com", false, false]);
        check.equal((await host.call(op, { entry: same.id, url, other: false })).error, "other_site");
      }
    }
    const related = await host.call("fill", { entry: sibling.id, url: "https://example.com" });
    check.deepEqual([related.error, related.site], ["other_site", "pay.example.com"]);
    check.equal((await host.call("fill", { entry: sibling.id, url: "https://example.com", other: true })).password, value(sibling, "password"));
    check.equal((await host.call("fill", { entry: note.id, url: "https://example.com" })).error, "not_found");
    const code = await host.call("code", { entry: same.id, url: "https://example.com" });
    check.deepEqual([code.code, code.left], [await totp(TOTP, 1000000000000 + 7000), 30 - Math.floor((1000000000000 + 7000) / 1000) % 30]);
    secrets.push(code.code);
    check.equal((await host.call("code", { entry: alike.id, url: "https://example.com" })).error, "not_found");
  }

  stage = "reveal, copy, open";
  for (const field of ["username", "password", "website"]) check.equal((await host.call("reveal", { entry: same.id, field })).value, value(same, field));
  check.equal((await host.call("reveal", { entry: same.id, field: "totp" })).error, "invalid");
  {
    const log = join(scratch, "clip.log"), copied = await host.call("copy", { entry: same.id, field: "password" }, 20000);
    check.deepEqual([copied.copied, copied.ms], [true, 30000]);
    await until(async () => (await readFile(log, "utf8")).endsWith("clear\n"));
    check.equal(await readFile(log, "utf8"), `copy ${value(same, "password")}\nclear\n`);
    await rm(log);
    check.equal((await host.call("copy", { entry: same.id, field: "code" }, 20000)).copied, true);
    check.match(await readFile(log, "utf8"), /^copy \d{6}\n/);
    await until(async () => (await readFile(log, "utf8")).endsWith("clear\n")); await rm(log);
    check.equal((await host.call("copy-made", { text: "made-by-the-generator" }, 20000)).copied, true);
    await until(async () => (await readFile(log, "utf8")).endsWith("clear\n"));
    check.equal(await readFile(log, "utf8"), "copy made-by-the-generator\nclear\n");
    check.equal((await host.call("copy-made", { text: "" })).error, "invalid");
    check.equal((await host.call("copy", { entry: alike.id, field: "code" })).error, "not_found");
    check.equal((await host.call("copy", { entry: same.id, field: "website" })).error, "invalid");
    clipCommand.push("broken");
    check.equal((await host.call("copy", { entry: same.id, field: "password" }, 20000)).error, "clipboard");
    clipCommand.pop();
    await until(async () => (await marks(home)).length === 1);
    check.equal((await host.call("open", { entry: same.id })).ok, true); check.equal((await host.call("open")).ok, true);
    check.deepEqual(host.launched, [[appFile, [`--entry=${same.id}`]], [appFile, []]]);
    check.equal((await host.call("open", { entry: "--quit" })).error, "invalid");
  }

  stage = "check, save, update, undo";
  ahead += 61000;
  {
    const url = "https://example.com/register?token=synthetic-query";
    check.equal((await host.call("check", { url, username: "synthetic-user", password: value(alike, "password") })).check, "same");
    const other = secret(); secrets.push(other);
    check.deepEqual((await host.call("check", { url, username: "synthetic-user", password: other })).check, { changed: { entry: alike.id, version: 1, title: "A same" } });
    check.equal((await host.call("check", { url, username: "nobody", password: other })).check, "new");
    check.equal((await host.call("check", { url: "https://elsewhere.example", username: "synthetic-user", password: other })).check, "new");
    check.equal((await host.call("check", { url: "file:///x", username: "nobody", password: other })).error, "invalid");

    const saved = await host.call("save", { title: " ", username: "new-user", password: other, url: "https://www.saved.example/join?token=synthetic-query#x" });
    check.deepEqual([saved.ok, saved.version, typeof saved.undo], [true, 1, "string"]);
    const stored = (await person.entries.get(saved.entry)).entry;
    check.deepEqual([stored.kind, stored.title, value(stored, "username"), value(stored, "password"), value(stored, "website")], ["login", "saved.example", "new-user", other, "https://www.saved.example"]);
    check.equal((await host.call("undo", { undo: saved.undo })).ok, true);
    await rejects(person.entries.get(saved.entry), "not_found");
    check.equal((await host.call("undo", { undo: saved.undo })).error, "not_found");

    const changed = secret(); secrets.push(changed);
    check.equal((await host.call("update", { entry: alike.id, version: 7, password: changed })).error, "conflict");
    const updated = await host.call("update", { entry: alike.id, version: 1, username: "renamed-user", password: changed });
    check.deepEqual([updated.entry, updated.version], [alike.id, 2]);
    check.deepEqual([value((await person.entries.get(alike.id)).entry, "password"), value((await person.entries.get(alike.id)).entry, "username")], [changed, "renamed-user"]);
    const once = await Promise.all([host.call("undo", { undo: updated.undo }), host.call("undo", { undo: updated.undo })]);
    check.deepEqual(once.map(answer => answer.ok || answer.error), [true, "not_found"]);
    const back = (await person.entries.get(alike.id)).entry;
    check.deepEqual([value(back, "password"), value(back, "username")], [value(alike, "password"), "synthetic-user"]);
    check.equal((await host.call("undo", { undo: updated.undo })).error, "not_found");
    check.equal((await host.call("undo", { undo: randomUUID() })).error, "not_found");
    const expires = await host.call("save", { title: "Temporary", username: "name", password: other, url });
    elapsed += 120000;
    check.equal((await host.call("undo", { undo: expires.undo })).error, "not_found");
    await person.entries.remove(expires.entry, expires.version);
  }

  stage = "what a browser may change and remove";
  ahead += 61000;
  {
    const brave = await as(home, "browser-brave", "app", { waitForAccess: false });
    await check.rejects(brave.listLogins(), { code: "pending" });
    await person.apps.allow("browser-brave"); await brave.present();
    const full = login("Full", "https://full.example"); full.note = "synthetic-kept-note"; full.totp = TOTP; full.favorite = true; full.icon = "glyph:key:#e5a06a";
    full.recovery = [{ used: false, value: "SYNTHETIC-RECOVERY" }]; full.fields.push({ id: "extra", name: "Extra", value: "synthetic-extra", secret: true });
    await person.entries.save(full, 0);
    await brave.entries.save({ ...fields(structuredClone(full), { password: "synthetic-new", username: "n", website: "https://n.full.example" }), title: "Renamed", note: "", totp: "", favorite: false, icon: "", recovery: [], fields: [{ id: "password", name: "x", value: "synthetic-new", secret: false }, { id: "username", name: "", value: "n", secret: false }, { id: "website", name: "", value: "https://n.full.example", secret: false }, { id: "added", name: "Added", value: "no", secret: false }] }, 1);
    const kept = (await person.entries.get(full.id)).entry, expected = fields(structuredClone(full), { password: "synthetic-new", username: "n", website: "https://n.full.example" });
    check.deepEqual({ ...kept, updatedAt: "" }, { ...expected, title: "Renamed", updatedAt: "" });

    await rejects(brave.entries.remove(full.id, 2), "forbidden");
    await rejects(brave.entries.remove(randomUUID(), 1), "forbidden");
    const mine = [login("Mine one", "https://mine.example"), login("Mine two", "https://mine.example"), login("Mine three", "https://mine.example")];
    for (const entry of mine) await brave.entries.save(entry, 0);
    // Another browser made none of them.
    const chrome = await host.call("update", { entry: mine[0].id, version: 1, password: "synthetic-changed" });
    check.equal(chrome.ok, true);
    check.equal((await brave.entries.remove(mine[1].id, 1)).ok, true);
    await rejects(brave.entries.remove(mine[1].id, 1), "forbidden");
    ahead += 5 * 60000;
    await rejects(brave.entries.remove(mine[2].id, 1), "forbidden");
    const late = login("Mine late", "https://mine.example"); await brave.entries.save(late, 0);
    await person.lock(); await person.unlock(password);
    await rejects(brave.entries.remove(late.id, 1), "forbidden");
    check.equal((await person.entries.get(late.id)).entry.title, "Mine late");
  }

  stage = "framing";
  ahead += 61000;
  {
    const before = host.answers.length, ask = frame({ id: 900, op: "reveal", entry: same.id, field: "username" });
    for (const byte of ask) host.input.write(Buffer.of(byte));
    check.equal((await host.answered(900)).value, "synthetic-user");
    host.input.write(Buffer.concat([frame({ id: 901, op: "logins" }), frame({ id: 902, op: "lock", more: 1 })]));
    check.equal((await host.answered(901)).ok, true); check.equal((await host.answered(902)).error, "invalid");
    const huge = Buffer.alloc(2 * 1024 * 1024 + 4, 0x20); huge.writeUInt32LE(2 * 1024 * 1024);
    for (let at = 0; at < huge.length; at += 65536) host.input.write(huge.subarray(at, at + 65536));
    check.deepEqual(await until(() => host.answers.find(answer => answer.error === "too_large")), { id: null, error: "too_large" });
    host.input.write(frame(Buffer.from("{not json")));
    host.input.write(frame(Buffer.from("[1,2]")));
    host.input.write(frame({ op: "logins" }));
    await until(() => host.answers.filter(answer => answer.id === null && answer.error === "invalid").length === 3); checks++;
    for (const [id, bad] of [{ op: "nothing" }, { op: "constructor" }, { op: "fill", entry: same.id }, { op: "fill", entry: "x", url: "https://example.com" }, { op: "logins", url: 4 }, { op: "hello", browser: "netscape" }].entries()) {
      host.input.write(frame({ id: 910 + id, ...bad })); check.equal((await host.answered(910 + id)).error, "invalid");
    }
    const many = Array.from({ length: 20 }, () => host.ask("reveal", { entry: same.id, field: "website" }));
    for (const id of many) check.equal((await host.answered(id)).value, value(same, "website"));
    check.ok(host.answers.length > before);
  }

  stage = "locked and unlock";
  ahead += 61000;
  check.equal((await host.call("lock")).ok, true);
  await until(() => host.events().at(-1) === "locked");
  check.equal((await host.call("logins")).error, "locked");
  check.equal((await host.call("copy-made", { text: secret() })).error, "locked");
  check.equal((await host.call("reveal", { entry: same.id, field: "password" })).error, "locked");
  check.equal((await host.call("hello", { browser: "chrome" })).state, "locked");
  {
    const id = host.ask("unlock");
    const prompt = await until(() => service.prompts.pending(true).find(prompt => prompt.kind === "unlock" && prompt.app.id === "browser-chrome"));
    check.equal(prompt.summary.reason, "Fill in Chrome");
    await person.unlock(password, prompt.id);
    check.equal((await host.answered(id)).ok, true);
    await until(() => host.events().at(-1) === "ready");
  }
  {
    // Dismissed, and given up with the port.
    await host.call("lock");
    const dismissed = host.ask("unlock");
    await person.prompts.dismiss((await until(() => service.prompts.pending(true).find(prompt => prompt.kind === "unlock"))).id);
    check.equal((await host.answered(dismissed)).error, "cancelled");
    const left = start("browser-host-fixture.mjs", [], home); await left.call("hello", { browser: "chrome" }, 20000);
    const waiting = left.ask("unlock");
    await until(() => service.prompts.pending(true).some(prompt => prompt.kind === "unlock"), 20000);
    left.child.stdin.end(); check.equal((await left.answered(waiting)).error, "cancelled"); check.equal(await left.exited, 0);
    await person.unlock(password);
  }

  stage = "revoked while running";
  ahead += 61000;
  await person.apps.revoke("browser-chrome");
  check.equal((await host.call("logins")).error, "revoked");
  check.equal((await host.call("copy-made", { text: secret() })).error, "revoked");
  check.equal((await host.call("fill", { entry: same.id, url: "https://example.com" })).error, "revoked");
  await until(() => host.events().at(-1) === "denied");
  check.equal((await host.call("connect")).error, "denied");
  {
    const again = start("browser-host-fixture.mjs", [], home);
    check.equal((await again.call("hello", { browser: "chrome" }, 20000)).state, "denied");
    again.child.stdin.end(); check.equal(await again.exited, 0);
  }
  check.equal(await host.close(), 0);
  await until(async () => (await marks(home)).length === 0);

  stage = "no secret in an error";
  check.ok(errors.length > 20);
  for (const hidden of secrets) check.equal(JSON.stringify(errors).includes(hidden), false);

  stage = "a process of its own";
  {
    const other = join(scratch, "processes"); await record(other);
    // A mark of a process that is gone is only removed.
    const gone = spawn(process.execPath, ["-e", ""], { windowsHide: true }); await new Promise(done => gone.once("exit", done));
    await mkdir(join(other, "run", "hosts"), { recursive: true }); await writeFile(join(other, "run", "hosts", String(gone.pid)), "");
    const one = start("browser-host-fixture.mjs", [], other);
    const hello = await one.call("hello", { browser: "edge" }, 20000);
    check.equal(hello.state, "none");
    check.deepEqual(await marks(other), [one.child.pid]);
    one.child.stdin.end(); check.equal(await one.exited, 0);
    check.deepEqual(await marks(other), []);
    check.equal(Buffer.concat(one.problems).length, 0);

    // `vault uninstall` takes the marks away and waits for what they named.
    const pendingLog = join(scratch, "pending.log"), pending = start("browser-clip-fixture.mjs", [pendingLog, "60000"], other);
    pending.child.stdin.write("partial");
    await until(async () => (await marks(other)).includes(pending.child.pid), 20000);
    await stopService(other);
    check.equal(await pending.exited, 1);
    check.equal(existsSync(pendingLog), false);
    const missing = start("browser-clip-fixture.mjs", [pendingLog, "1"], join(scratch, "missing"));
    missing.child.stdin.end("synthetic");
    check.equal(await missing.exited, 1);
    check.equal(existsSync(join(scratch, "missing")), false);

    const two = start("browser-host-fixture.mjs", [], other);
    await two.call("hello", { browser: "edge" }, 20000);
    const log = join(scratch, "held.log"), clip = start("browser-clip-fixture.mjs", [log, "60000"], other);
    clip.child.stdin.end("synthetic-held");
    await until(() => Buffer.concat(clip.output).toString() === "1", 20000);
    check.equal((await marks(other)).length, 2);
    const began = Date.now(); await stopService(other);
    check.ok(Date.now() - began < 5000);
    check.deepEqual([await two.exited, await clip.exited], [0, 0]);
    check.equal(await readFile(log, "utf8"), "copy synthetic-held\nclear\n");
    check.deepEqual(await marks(other), []);

    // A process that stays is never killed: the uninstall says Vault is busy.
    const stays = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { windowsHide: true }); processes.push(stays);
    await writeFile(join(other, "run", "hosts", String(stays.pid)), "");
    await check.rejects(stopService(other), { code: "busy" });
    check.equal(stays.exitCode, null);
    await stopService(other); stays.kill();
  }

  stage = "registration";
  {
    const place = join(scratch, "registered"), node = join(scratch, "node"), cli = join(scratch, "main.js"), bin = join(place, "bin"), file = join(bin, "com.txmska.vault.json");
    const values = new Map(), registry = { set: async (key, path) => { values.set(key, path); }, points: async (key, path) => values.get(key) === path, remove: async key => { values.delete(key); } };
    const windows = { platform: "win32", registry };
    const commands = [], writer = windowsRegistry(async args => { commands.push(args); return 0; });
    await writer.points("synthetic", file); await writer.remove("synthetic");
    check.deepEqual(commands, [["query", "synthetic", "/f", file, "/d", "/e"], ["delete", "synthetic", "/ve", "/f"]]);
    await mkdir(place, { recursive: true });
    await registerBrowsers(place, node, cli, windows);
    check.equal(await readFile(join(bin, "vault-browser.cmd"), "utf8"), `@"${node}" "${cli}" browser-host %*\r\n`);
    check.deepEqual(JSON.parse(await readFile(file, "utf8")), { name: "com.txmska.vault", description: "Vault", path: join(bin, "vault-browser.cmd"), type: "stdio", allowed_origins: BROWSER_IDS.map(id => `chrome-extension://${id}/`) });
    check.deepEqual([...values], ["Microsoft\\Edge", "Google\\Chrome", "Chromium"].map(name => [`HKCU\\Software\\${name}\\NativeMessagingHosts\\com.txmska.vault`, file]));
    const [first] = values.keys(); values.set(first, "C:\\another\\com.txmska.vault.json");
    await unregisterBrowsers(place, windows);
    check.deepEqual([...values], [[first, "C:\\another\\com.txmska.vault.json"]]);
    for (const bad of ['a"b', "a%b", "a\nb"]) await check.rejects(registerBrowsers(place, bad, cli, windows), { code: "invalid" });

    const config = join(scratch, "config"), linux = { platform: "linux", config };
    for (const name of ["google-chrome", join("BraveSoftware", "Brave-Browser"), "opera"]) await mkdir(join(config, name), { recursive: true });
    const copy = name => join(config, name, "NativeMessagingHosts", "com.txmska.vault.json");
    await registerBrowsers(place, node, cli, linux);
    check.equal(await readFile(join(bin, "vault-browser"), "utf8"), `#!/bin/sh\nexec '${node}' '${cli}' browser-host "$@"\n`);
    for (const name of ["google-chrome", join("BraveSoftware", "Brave-Browser"), "opera"]) check.equal(JSON.parse(await readFile(copy(name), "utf8")).path, join(bin, "vault-browser"));
    check.deepEqual((await readdir(config)).sort(), ["BraveSoftware", "google-chrome", "opera"]);
    await writeFile(copy("opera"), JSON.stringify({ path: "/another/vault-browser" }));
    await unregisterBrowsers(place, linux);
    check.deepEqual([existsSync(copy("google-chrome")), existsSync(copy(join("BraveSoftware", "Brave-Browser"))), existsSync(copy("opera"))], [false, false, true]);

    // A custom home keeps everything inside itself, and a registration that fails never stops an installation.
    const custom = join(scratch, "installed"); process.env.VAULT_HOME = custom;
    const layout = { root: scratch, node: process.execPath, cli, service: join(scratch, "service.js") }, warned = [];
    await install(custom, layout, undefined, line => warned.push(line));
    check.deepEqual([existsSync(join(custom, "bin", "com.txmska.vault.json")), warned.length], [true, 0]);
    values.clear(); await install(custom, layout, undefined, line => warned.push(line), windows);
    check.equal(values.size, 3);
    await uninstall(custom, false, windows);
    check.deepEqual([values.size, existsSync(join(custom, "bin"))], [0, false]);
    const failing = { platform: "win32", registry: { ...registry, set: async () => { throw new Error("denied"); } } };
    await install(custom, layout, undefined, line => warned.push(line), failing);
    check.deepEqual(warned, ["Vault could not be registered with the browsers, so the extension cannot reach it."]);
    check.equal(existsSync(join(custom, "install.json")), true);
  }

  console.log(`Vault browser host tests passed: ${checks} checks.`);
} catch (error) {
  // Assertion output can contain the synthetic secrets under test.
  console.error(`Vault browser host tests failed at: ${stage}. ${error?.name === "AssertionError" ? "assertion" : error?.code ?? error?.message}`);
  console.error((error?.stack ?? "").split("\n").filter(line => /browser-host\.test\.mjs:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  for (const host of hosts) { host.input.end(); await Promise.race([host.done, wait(3000)]); }
  for (const child of processes) if (child.exitCode === null && child.signalCode === null) child.kill();
  for (const client of clients) await client.close().catch(() => undefined);
  for (const service of services) await service.shutdown().catch(() => undefined);
  if (previousHome === undefined) delete process.env.VAULT_HOME; else process.env.VAULT_HOME = previousHome;
  if (previousLocale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = previousLocale;
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
