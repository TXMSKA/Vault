import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { createConnection } from "node:net";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { main } from "../../cli/src/main.ts";
import { generate } from "../../cli/src/generate.ts";
import { qrLines, encodeQr } from "../../cli/src/qr.ts";
import { compare, versionLabel, runUpdate } from "../../cli/src/update.ts";
import { pairPhone } from "../../cli/src/phones.ts";
import { startService } from "../src/server.ts";
import { SshPipe } from "../src/ssh-pipe.ts";
import { startRelay } from "../../../remote/relay/mock.mjs";

// The console does what the app does, and every command that grants power or reveals or destroys data takes the person's own proof, at the service too:
// the master password typed hidden in a terminal, or Windows Hello. An agent, and a program that only holds the console's token, has neither.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-cli-commands-"));
const master = `Synthetic ${randomBytes(12).toString("hex")} master`, wrong = `Synthetic ${randomBytes(12).toString("hex")} wrong`;
const previous = { VAULT_HOME: process.env.VAULT_HOME, LC_ALL: process.env.LC_ALL, VAULT_SSH_CONFIG_HOME: process.env.VAULT_SSH_CONFIG_HOME, VAULT_SSH_PIPE: process.env.VAULT_SSH_PIPE, VAULT_SSH_OWN_PIPE: process.env.VAULT_SSH_OWN_PIPE, VAULT_UPDATE_URL: process.env.VAULT_UPDATE_URL };
const original = childProcess.spawn, clock = { time: 1_700_000_000_000 };
let checks = 0, service, relay, update, hello = { available: false };
const check = (value, expected) => { try { assert.deepEqual(value, expected); } catch (error) { console.error(JSON.stringify({ value, expected }).slice(0, 600)); throw error; } checks++; };
const ok = (value) => { assert.ok(value); checks++; };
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
/** One command in a fake terminal: the answers are what is typed at each hidden prompt, in order. */
async function run(args, answers = [], { tty = true, signal } = {}) {
  if (process.env.CLI_TEST_TRACE) console.error(args.join(" ").slice(0, 80));
  const queue = [...answers], out = [], err = [], asked = [];
  const io = { isTTY: () => tty, ask: async label => { asked.push(label); if (!queue.length) throw Object.assign(new Error("unexpected prompt"), { code: "unexpected_prompt" }); return queue.shift(); }, write: text => out.push(text), error: text => err.push(text), out: text => out.push(text), err: text => err.push(text), ...signal ? { signal } : {} };
  const code = await main(args, io); checks++; if (process.env.CLI_TEST_TRACE && code) console.error(JSON.stringify(err));
  return { code, out, err, asked, left: queue.length };
}
const clients = [];
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic", options = {}) => { const api = await connect({ home: scratch, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens(), ...options }); clients.push(api); return api; };
try {
  stubHelper(); process.env.VAULT_HOME = scratch; process.env.LC_ALL = "en"; process.env.VAULT_SSH_CONFIG_HOME = join(scratch, "ssh-home");
  relay = await startRelay({ port: 0, limits: { rateMax: 1000 } });
  service = await startService({ home: scratch, now: () => clock.time, idleMs: 1e12, presenceMs: 1e12, remote: { origin: relay.url, pollMs: 15, pingMs: 1e9, computer: "Test PC" } });
  const owner = await as("vault-app"), cli = await as("vault-cli"), agent = await as("claude-code", "agent"), stranger = await as("synthetic-app", "app", { waitForAccess: false });
  hello = { available: process.platform === "win32" }; await owner.create(master); await owner.status(); await new Promise(done => setTimeout(done, 300));

  // ---- the service: the console shows the person's proof; an agent is refused everywhere that is not a run ----
  await rejects(() => agent.status(), "pending"); await owner.apps.allow("claude-code");
  const text = newEntry("note"); text.title = "Synthetic note"; await owner.entries.save(text, 0);
  const sealed = [["apps.allow", c => c.apps.allow("synthetic-app")], ["hello.disable", c => c.hello.disable()], ["entries.save", c => c.entries.save(text, 1)], ["entries.remove", c => c.entries.remove(text.id, 1)], ["chunks.get", c => c.chunks.get(text.id, [randomUUID()])], ["pairStart", c => c.remote.pairStart()], ["erase.start", c => c.erase.start({ challenge: randomUUID(), word: "DELETE", removeCopies: false })]];
  for (const [name, call] of sealed) { await rejects(() => call(cli), "proof_required"); await rejects(() => call(agent), "forbidden"); await rejects(() => call(stranger), "pending"); }
  // A proof is no way for the window to skip its own: the window sends none, and one it sends is refused.
  await rejects(() => owner.entries.save(text, 1, { masterPassword: master }), "invalid");
  check((await owner.entries.save({ ...text, note: "from the window" }, 1)).version, 2);
  check((await cli.entries.save({ ...text, note: "from the console" }, 2, { masterPassword: master })).version, 3);
  // The routes that only give a person's own window or console a look stay closed to agents.
  for (const call of [c => c.remote.phones(), c => c.remote.pairWait(randomUUID()), c => c.prompts.list(true), c => c.erase.preview(), c => c.sshStatus(), c => c.apps.list()]) await rejects(() => call(agent), "forbidden");
  check((await cli.remote.phones()), []); ok((await cli.prompts.list(true)).length >= 0); ok((await cli.sshStatus()) !== undefined);

  // ---- vault apps allow: the person's proof, typed in a terminal ----
  await stranger.present().catch(() => undefined);
  let result = await run(["apps", "allow", "synthetic-app"], [master], { tty: false }); check([result.code, result.err[0].includes("terminal is required")], [1, true]); check((await owner.apps.list()).find(app => app.id === "synthetic-app").status, "pending");
  result = await run(["apps", "allow", "synthetic-app"], [wrong]); check([result.code, result.err], [1, ["That master password is wrong. Nothing was changed."]]); check((await owner.apps.list()).find(app => app.id === "synthetic-app").status, "pending");
  clock.time += 31000;
  result = await run(["apps", "allow", "synthetic-app"], [master]); check([result.code, result.out, result.asked.length], [0, ["synthetic-app can now use Vault."], 1]); check((await owner.apps.list()).find(app => app.id === "synthetic-app").status, "granted");
  process.env.LC_ALL = "es"; result = await run(["apps", "revoke", "synthetic-app"]); check([result.code, result.out, result.asked], [0, ["synthetic-app ya no puede usar Vault."], []]);
  result = await run(["apps", "allow", "synthetic-app"], [master]); check(result.out, ["synthetic-app ya puede usar Vault."]); process.env.LC_ALL = "en";
  result = await run(["apps", "revoke", "synthetic-app"]); check(result.out, ["synthetic-app can no longer use Vault."]);

  // ---- vault generate: the app's generator, its bounds and its defaults ----
  result = await run(["generate"]); check([result.code, result.out.length, result.out[0].length, /[a-z]/.test(result.out[0]) && /[A-Z]/.test(result.out[0]) && /[0-9]/.test(result.out[0]) && /[!@#$%^&*\-_=+?]/.test(result.out[0])], [0, 1, 20, true]);
  result = await run(["generate", "--length", "12", "--no-symbols", "--no-numbers"]); check([result.out[0].length, /^[A-Za-z]{12}$/.test(result.out[0])], [12, true]);
  result = await run(["generate", "--length=64", "--no-uppercase"]); check([result.out[0].length, /^[a-z0-9!@#$%^&*\-_=+?]{64}$/.test(result.out[0])], [64, true]);
  for (const args of [["generate", "--length", "7"], ["generate", "--length", "65"], ["generate", "--length", "x"], ["generate", "extra"], ["generate", "--bogus"]]) check((await run(args)).code, 2);
  check(generate({ length: 8, symbols: true, numbers: true, uppercase: true }, limit => limit - 1).length, 8);

  // ---- vault add, edit, list and rm: the kinds of the app, secrets typed hidden, the proof asked before anything is saved ----
  result = await run(["add", "key", "Synthetic mail", "--field", "username=alex", "--field", "website=https://mail.test", "--secret", "password", "--favorite"], ["synthetic-password-1", master]);
  check([result.code, result.out.length, result.out[0].startsWith('Entry added (key): "Synthetic mail". Id: ')], [0, 1, true]); check(result.asked.map(label => label.split(":")[0]), ["Password", process.platform === "win32" ? "Master password, or press Enter to use Windows Hello" : "Master password"]);
  const mail = (await owner.entries.list()).find(row => row.entry.title === "Synthetic mail");
  check([mail.entry.kind, mail.entry.favorite, mail.entry.fields.find(field => field.id === "password").value, mail.entry.fields.find(field => field.id === "username").value], ["login", true, "synthetic-password-1", "alex"]);
  check(result.out[0].endsWith(mail.entry.id), true);
  result = await run(["add", "key", "Synthetic nope", "--field", "password=synthetic-on-the-line"]); check([result.code, result.err[0].includes("hidden")], [1, true]); check((await owner.entries.list()).some(row => row.entry.title === "Synthetic nope"), false);
  result = await run(["add", "key", "Synthetic generated", "--generate", "password", "--length", "30", "--no-symbols"], [master]); check(result.code, 0);
  const generated = (await owner.entries.list()).find(row => row.entry.title === "Synthetic generated").entry; check([generated.kind, /^[A-Za-z0-9]{30}$/.test(generated.fields.find(field => field.id === "key").value)], ["key", true]);
  result = await run(["add", "card", "Synthetic card", "--field", "holder=Alex", "--secret", "number", "--secret", "securityCode"], ["4111111111111111", "123", master]); check(result.code, 0);
  const card = (await owner.entries.list()).find(row => row.entry.title === "Synthetic card").entry; check([card.kind, card.fields.find(field => field.id === "number").secret, card.fields.find(field => field.id === "number").value], ["card", true, "4111111111111111"]);
  result = await run(["add", "note", "Synthetic memo", "--note", "remember the milk"], [master]); check(result.code, 0);
  check((await owner.entries.list()).find(row => row.entry.title === "Synthetic memo").entry.note, "remember the milk");
  result = await run(["add", "env", "synthetic-project", "--secret", "API_TOKEN", "--secret", "REGION"], ["token-value", "eu-1", master]); check(result.code, 0);
  const project = (await owner.entries.list()).find(row => row.entry.title === "synthetic-project").entry; check(project.fields.map(field => [field.id, field.secret, field.value]), [["API_TOKEN", true, "token-value"], ["REGION", true, "eu-1"]]);
  result = await run(["add", "env", "synthetic-project", "--secret", "OTHER"], ["x", master]); check([result.code, result.err[0].includes("already exists")], [1, true]);
  for (const args of [["add"], ["add", "key"], ["add", "login", "x"], ["add", "key", "x", "--bogus", "1"], ["add", "env", "x"], ["add", "note", "x", "--apps", "a"]]) check((await run(args)).code, 2);
  result = await run(["add", "key", "Synthetic untyped", "--secret", "password"], ["pw"], { tty: false }); check([result.code, result.err[0].includes("terminal is required")], [1, true]);
  // The proof comes last: nothing is saved when it fails or when nobody types it.
  result = await run(["add", "key", "Synthetic unproven", "--secret", "password"], ["pw", wrong]); check([result.code, result.err], [1, ["That master password is wrong. Nothing was changed."]]); check((await owner.entries.list()).some(row => row.entry.title === "Synthetic unproven"), false);
  clock.time += 31000;
  // list shows ids, kinds and titles, never a secret value.
  result = await run(["list"]); check(result.code, 0); ok(result.out.some(line => line.startsWith(mail.entry.id) && line.includes("key | * Synthetic mail | alex")));
  assert.equal(result.out.join("\n").includes("synthetic-password-1") || result.out.join("\n").includes("4111111111111111") || result.out.join("\n").includes("token-value"), false); checks++;
  result = await run(["list", "mail"]); check(result.out.length, 1); result = await run(["list", "--kind", "card"]); check(result.out.length, 1); result = await run(["list", "nothing-matches"]); check(result.out, ["No entries match."]);
  // edit keeps what it is not told to change, secrets included.
  result = await run(["edit", "Synthetic mail", "--title", "Synthetic mail 2", "--field", "website=https://mail2.test", "--no-favorite"], [master]); check([result.code, result.out], [0, ['Entry updated (key): "Synthetic mail 2".']]);
  let edited = (await owner.entries.get(mail.entry.id)).entry; check([edited.title, edited.favorite, edited.fields.find(field => field.id === "password").value, edited.fields.find(field => field.id === "website").value], ["Synthetic mail 2", false, "synthetic-password-1", "https://mail2.test"]);
  result = await run(["edit", mail.entry.id, "--secret", "password"], ["synthetic-password-2", master]); check(result.code, 0);
  edited = (await owner.entries.get(mail.entry.id)).entry; check([edited.title, edited.fields.find(field => field.id === "password").value], ["Synthetic mail 2", "synthetic-password-2"]);
  result = await run(["edit", mail.entry.id], []); check(result.code, 2); result = await run(["edit", "no such entry", "--favorite"], []); check([result.code, result.err[0]], [1, "Entry or field not found."]);
  const twin = newEntry("note"); twin.title = "Synthetic twin"; const twin2 = newEntry("note"); twin2.title = "synthetic twin"; await owner.entries.save(twin, 0); await owner.entries.save(twin2, 0);
  result = await run(["edit", "Synthetic twin", "--favorite"], [master]); check([result.code, result.err[0].includes("More than one entry")], [1, true]);
  process.env.LC_ALL = "es"; result = await run(["edit", "Synthetic twin", "--favorite"], [master]); check(result.err[0].includes("Hay más de una entrada"), true);
  result = await run(["edit", mail.entry.id, "--favorite"], [master]); check(result.out, [`Entrada actualizada (clave): "Synthetic mail 2".`]); process.env.LC_ALL = "en";
  // rm asks a typed yes and then the proof.
  result = await run(["rm", "Synthetic memo"], ["n"]); check([result.code, result.err, (await owner.entries.list()).some(row => row.entry.title === "Synthetic memo")], [1, ["Cancelled. Nothing was changed."], true]);
  result = await run(["rm", "Synthetic memo"], ["y", master]); check([result.code, result.out], [0, ['"Synthetic memo" was deleted.']]); check((await owner.entries.list()).some(row => row.entry.title === "Synthetic memo"), false);
  result = await run(["rm", "Synthetic card"], ["y"], { tty: false }); check(result.code, 1);

  // ---- vault file get: an attachment, after the proof ----
  const bytes = randomBytes(70000), { ids } = await owner.chunks.put([bytes.subarray(0, 32768).toString("base64"), bytes.subarray(32768, 65536).toString("base64"), bytes.subarray(65536).toString("base64")]);
  const document = newEntry("doc"); document.title = "Synthetic document"; document.files = [{ id: randomUUID(), name: "keystore.bin", type: "application/octet-stream", size: bytes.length, chunks: ids }]; await owner.entries.save(document, 0);
  const downloads = join(scratch, "downloads"); await mkdir(downloads);
  result = await run(["file", "get", "Synthetic document", "keystore.bin", join(downloads, "copy.bin")], [wrong]); check([result.code, result.err], [1, ["That master password is wrong. Nothing was changed."]]); check((await readFile(join(downloads, "copy.bin")).catch(() => "missing")), "missing");
  clock.time += 31000;
  result = await run(["file", "get", "Synthetic document", "keystore.bin", join(downloads, "copy.bin")], [master]); check([result.code, result.out[0].startsWith('Attachment "keystore.bin" was saved to ')], [0, true]); assert.deepEqual(await readFile(join(downloads, "copy.bin")), bytes); checks++;
  result = await run(["file", "get", document.id, "keystore.bin", downloads], [master]); check(result.code, 0); assert.deepEqual(await readFile(join(downloads, "keystore.bin")), bytes); checks++;
  result = await run(["file", "get", document.id, "keystore.bin", downloads], [master]); check([result.code, result.err[0].includes("already exists")], [1, true]);
  result = await run(["file", "get", document.id, "missing.bin", downloads], [master]); check(result.code, 1); check((await run(["file", "get", document.id])).code, 2); check((await run(["file", "get", document.id, "keystore.bin", join(downloads, "x.bin")], [], { tty: false })).code, 1);

  // ---- vault ssh: keys, and the servers of the SSH config ----
  result = await run(["ssh", "generate", "Synthetic deploy key"], [master]); check(result.code, 0); ok(result.out[0].startsWith('SSH key "Synthetic deploy key" was saved (')); ok(result.out[1].includes("ssh-ed25519 "));
  const deploy = (await owner.entries.list()).find(row => row.entry.title === "Synthetic deploy key").entry; check([deploy.kind, deploy.fields.map(field => field.id)], ["ssh", ["privateKey", "publicKey", "fingerprint", "type"]]);
  const pem = join(scratch, "imported.pem"), pair = generateKeyPairSync("ed25519"); await writeFile(pem, pair.privateKey.export({ type: "pkcs8", format: "pem" }));
  result = await run(["ssh", "import", "Synthetic imported key", pem], [master]); check(result.code, 0);
  result = await run(["ssh", "keys"]); check(result.out.length, 2); ok(result.out.every(line => line.split(" | ").length === 4 && line.includes("SHA256:")));
  result = await run(["ssh", "import", "Synthetic broken", join(scratch, "missing.pem")]); check(result.code, 2);
  await writeFile(join(scratch, "bad.pem"), "not a key"); result = await run(["ssh", "import", "Synthetic broken", join(scratch, "bad.pem")]); check([result.code, result.err[0]], [1, "This is not a valid private key."]);
  result = await run(["ssh", "hosts", "Synthetic deploy key"]); check([result.code, result.err[0].includes(process.platform === "win32" ? "already this device's SSH agent" : "not an SSH agent on Linux yet")], [1, true]);
  result = await run(["ssh", "status"]); check(result.code, 0); ok(result.out[0].includes("SSH agent"));
  check((await run(["ssh"])).code, 2); check((await run(["ssh", "use", "Synthetic deploy key"])).code, 2);
  result = await run(["edit", "Synthetic deploy key", "--secret", "privateKey"], ["x"]); check(result.code, 2);
  result = await run(["edit", "Synthetic deploy key", "--favorite"], [master]); check(result.code, 0);

  // ---- vault keys revoke ----
  const apiKey = newEntry("apikey"); apiKey.title = "Synthetic service key"; apiKey.fields.find(field => field.id === "key").value = "synthetic-api-key"; apiKey.fields.find(field => field.id === "apps").value = "lyra"; await owner.entries.save(apiKey, 0);
  await as("lyra"); await owner.apps.allow("lyra");
  result = await run(["keys", "revoke", "Synthetic service key", "lyra"]); check([result.code, result.out], [0, ['lyra can no longer read the key "Synthetic service key".']]);
  check((await run(["keys", "revoke", "Synthetic service key"])).code, 2); check((await run(["keys", "revoke", "No such", "lyra"])).code, 1);

  // ---- vault phones: pairing needs the proof, draws a QR and a code, and Ctrl+C cancels it ----
  result = await run(["phones"]); check([result.code, result.out], [0, ["No phones are paired. Pair one with: vault phones pair"]]);
  result = await run(["phones", "pair"], [], { tty: false }); check([result.code, result.err[0].includes("terminal is required")], [1, true]);
  result = await run(["phones", "pair"], [wrong]); check([result.code, result.err[0]], [1, "That master password is wrong. Nothing was changed."]);
  clock.time += 31000;
  const stop = new AbortController(); setTimeout(() => stop.abort(), 400);
  result = await run(["phones", "pair"], [master], { signal: stop.signal }); check(result.code, 1);
  const shown = result.out.join("\n"); ok(/Code: [0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/.test(shown)); ok(shown.includes(`Address: ${relay.url}`)); ok(shown.includes("\u2580") || shown.includes("\u2588") || shown.includes("\u2584")); ok(shown.includes("Pairing cancelled. No phone was paired."));
  check(result.out.filter(line => line.startsWith("\u001b[30;47m")).length >= 10, true);
  assert.equal(service.remote.pairing, null); checks++;
  // The list of phones is read before a code is made: when it cannot be read, no pairing is left open.
  const asked = [], unread = { remote: { phones: async () => { asked.push("phones"); throw Object.assign(new Error("unavailable"), { code: "unavailable" }); }, pairStart: async () => { asked.push("start"); throw new Error("started"); } } };
  await rejects(pairPhone(unread, { write() {}, error() {}, ask: async () => master, isTTY: () => true }), "unavailable"); check(asked, ["phones"]);
  result = await run(["phones", "rename", randomUUID(), "Studio"]); check([result.code, result.err[0]], [1, "No paired device has that id."]);
  result = await run(["phones", "remove", randomUUID()]); check([result.code, result.err[0]], [1, "Entry or field not found."]);
  check((await run(["phones", "remove"])).code, 2); check((await run(["phones", "bogus"])).code, 2);
  process.env.LC_ALL = "es"; clock.time += 1;
  result = await run(["phones", "rename", randomUUID(), "Estudio"]); check([result.code, result.err[0]], [1, "No hay un dispositivo vinculado con ese id."]);
  result = await run(["phones"]); check(result.out, ["No hay celulares vinculados. Para vincular uno: vault phones pair"]); process.env.LC_ALL = "en";
  // The QR is the app's encoder over the same link, drawn two rows to a line.
  const matrix = encodeQr("https://example.test/#p=abc"); check(qrLines(matrix).length, Math.ceil((matrix.size + 4) / 2));

  // ---- vault approve: key and permission requests besides runs, with one proof ----
  await owner.apps.allow("lyra");
  const asker = await as("synthetic-asker", "app"); await owner.apps.allow("synthetic-asker"); await asker.present();
  const ticket = await asker.permissions.request();
  result = await run(["approve", "--terminal"], ["y", master]); check(result.code, 0); ok(result.out[0].startsWith("Synthetic synthetic-asker asks for permission to import entries into Vault.")); ok(result.out.at(-1).includes("can now import entries into Vault."));
  check((await owner.apps.list()).find(app => app.id === "synthetic-asker").permissions, ["import"]);
  const second = await as("synthetic-asker2", "app"); await owner.apps.allow("synthetic-asker2"); await second.present();
  const again = await second.permissions.request(); result = await run(["approve", "--terminal"], ["n"]); check([result.code, result.out.at(-1)], [0, "Request from Synthetic synthetic-asker2 rejected."]);
  check((await second.prompts.wait(again.id)).state, "cancelled");
  result = await run(["approve", "--terminal"]); check(result.out, ["No requests are waiting."]);
  void ticket;

  // ---- vault settings: friendly names, Windows Hello, and the language of the setting ----
  // A longer time before Vault locks, or no lock with the last app, takes the person's proof; a shorter one never does.
  result = await run(["settings", "set", "idle", "15"], [master]); check([result.code, result.out, result.asked.length], [0, ["The setting idle is now 15."], 1]); check((await owner.settings.get()).idleMinutes, 15);
  result = await run(["settings", "set", "last-app", "false"], [master]); check([result.code, result.asked.length], [0, 1]); check((await owner.settings.get()).lockWithLastApp, false);
  check((await run(["settings", "set", "theme", "dark"])).code, 2);
  if (process.platform !== "win32") { result = await run(["settings", "set", "hello", "on"]); check([result.code, result.err[0].includes("master password only")], [1, true]); }
  result = await run(["settings", "set", "hello", "off"]); check([result.code, result.out], [0, [process.platform === "win32" ? "Windows Hello does not unlock Vault now." : "Only the master password unlocks Vault on this device."]]);
  check((await run(["settings", "set", "hello", "maybe"])).code, 2);
  await owner.settings.set({ ...(await owner.settings.get()), language: "es" }); process.env.LC_ALL = "en";
  result = await run(["settings", "set", "idle", "5"]); check(result.out, ["El ajuste idle ahora es 5."]);
  result = await run(["help", "--all"]); ok(result.out[0].includes("Vault\n  vault status: consultar el estado")); ok(result.out[0].includes("vault phones pair: vincular"));
  await owner.settings.set({ ...(await owner.settings.get()), language: "system" });
  result = await run(["help", "--all"]); const help = result.out[0];
  for (const line of ["vault phones pair:", "vault add <key|card|note|env> <title>", "vault edit <entry>", "vault rm <entry>:", "vault generate [--length 8-64]", "vault ssh status:", "vault ssh add <key> <server> <address> [user]:", "vault keys revoke <entry> <app>:", "vault file get <entry> <name> <destination>:", "vault erase:", "vault update:", "vault sync switch --quantum:", "--prefer file|vault", "vault local status:"]) ok(help.includes(line));
  ok(!/[\u2014\u2013]/.test(help));
  // Every command line of the help has its description.
  for (const line of help.split("\n").filter(line => line.startsWith("  vault "))) ok(/: \S/.test(line));
  if (process.platform !== "win32") console.log("Skipped on this system: Windows Hello turned on and off from the console (needs Windows Hello).");
  if (process.platform === "win32") {
    result = await run(["settings", "set", "hello", "on"], [master]); check([result.code, result.out], [0, ["Windows Hello now unlocks Vault."]]); check((await owner.status()).hello, { available: true, enabled: true });
    result = await run(["settings"]); ok(result.out.some(line => line.startsWith("hello | on |")));

    result = await run(["settings", "set", "hello", "off"], [""]); check([result.code, result.out], [0, ["Windows Hello no longer unlocks Vault. The master password is needed to unlock it."]]); check((await owner.status()).hello, { available: true, enabled: false });
    // Windows Hello is a proof too: Enter at the prompt uses it.
    await owner.hello.enable(master); result = await run(["apps", "allow", "synthetic-app"], [""]); check([result.code, result.out], [0, ["synthetic-app can now use Vault."]]);
  }

  // ---- vault import --prefer, and a CSV whose columns are not known ----
  const csv = join(scratch, "logins.csv"), same = newEntry("login"); same.title = "Synthetic imported"; same.fields.find(field => field.id === "username").value = "alex"; same.fields.find(field => field.id === "website").value = "https://imp.test"; same.fields.find(field => field.id === "password").value = "old-password"; await owner.entries.save(same, 0);
  await writeFile(csv, "name,url,username,password,note\nSynthetic imported,https://imp.test,alex,new-password,\n");
  result = await run(["import", csv, "--from", "chrome", "--prefer", "vault"], [master]); check(result.code, 0); const kept = (await owner.entries.get(same.id)).entry; check(kept.fields.find(field => field.id === "password").value, "old-password");
  result = await run(["import", csv, "--prefer", "file"], [master]); check(result.code, 0); ok(result.out[0].includes("replaced Vault's version of 1 conflicting with the file's"));
  check((await owner.entries.get(same.id)).entry.fields.find(field => field.id === "password").value, "new-password");
  check((await run(["import", csv, "--prefer", "both"])).code, 2); check((await run(["import", csv, "--bogus", "x"])).code, 2);
  const odd = join(scratch, "odd.csv"); await writeFile(odd, "alpha,beta,gamma\n1,2,3\n");
  result = await run(["import", odd]); check([result.code, result.err[0].includes("does not recognise the columns"), result.err[0].includes("Columns found: alpha, beta, gamma.")], [1, true, true]);
  process.env.LC_ALL = "es"; result = await run(["import", odd]); check([result.code, result.err[0].includes("Columnas encontradas: alpha, beta, gamma.")], [1, true]); process.env.LC_ALL = "en";

  // ---- vault update: the installed version and the newest published, read only ----
  check([versionLabel("1.0.0-beta.3"), versionLabel("v1.2.3"), versionLabel("1.0.0-beta"), versionLabel("nope")], ["1.0.0 beta (build 3)", "1.2.3", "1.0.0 beta", ""]);
  check([compare({ core: [1, 0, 0], pre: "beta.3" }, { core: [1, 0, 0], pre: "beta.10" }), compare({ core: [1, 0, 0] }, { core: [1, 0, 0], pre: "beta.10" }), compare({ core: [1, 0, 1], pre: "beta.1" }, { core: [1, 0, 0] })], [-1, 1, 1]);
  const published = [{ tag_name: "v1.0.0-beta.900", draft: false }, { tag_name: "v1.0.0-beta.901", draft: true }, { tag_name: "v1.0.0-beta.4" }];
  update = createServer((request, response) => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(published)); }); update.listen(0, "127.0.0.1"); await once(update, "listening");
  process.env.VAULT_UPDATE_URL = `http://127.0.0.1:${update.address().port}/releases`;
  result = await run(["update"]); check(result.code, 0); ok(result.out[0].startsWith("Installed version: ")); ok(result.out[1].startsWith("A newer version is published: 1.0.0 beta (build 900).")); ok(result.out[1].includes("only checks"));
  published.shift(); result = await run(["update"]); check([result.code, result.out[1]], [0, "This is the newest published version."]);
  process.env.LC_ALL = "es"; result = await run(["update"]); check(result.out[1], "Esta es la última versión publicada."); process.env.LC_ALL = "en";
  process.env.VAULT_UPDATE_URL = "http://127.0.0.1:9/none"; result = await run(["update"]); check([result.code, result.out[1].includes("could not check")], [1, true]);
  check((await run(["update", "now"])).code, 2);
  assert.equal(await runUpdate({ write() {} }, async () => "1.0.0-beta.3", async () => "v1.0.0"), 0); checks++;

  // ---- vault erase: the typed word and the proof, then the same erase as the app ----
  check((await run(["erase"], [], { tty: false })).code, 1);
  result = await run(["erase"], ["nope"]); check([result.code, result.err, (await owner.status()).created], [1, ["Cancelled. Nothing was changed."], true]);
  const word = (await owner.erase.preview()).word; result = await run(["erase"], [word, wrong]); check([result.code, result.err[0]], [1, "That master password is wrong. Nothing was changed."]); check((await owner.status()).created, true);
  clock.time += 31000;
  result = await run(["erase"], [word, master]); check(result.code, 0); ok(result.out.includes("Vault was erased.")); ok(result.out.some(line => line.includes("vault files were deleted")));
  check((await owner.status()).created, false);
  console.log(`CLI commands: ${checks} checks passed.`);
} catch (error) {
  console.error(`CLI commands failed: ${error?.code ?? error?.message ?? "assertion"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /cli-commands\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  childProcess.spawn = original; syncBuiltinESMExports();
  for (const api of clients) await api.close().catch(() => undefined);
  await service?.shutdown().catch(() => undefined); await relay?.close?.().catch(() => undefined); update?.close();
  for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  await new Promise(done => setTimeout(done, 200)); await rm(scratch, { recursive: true, force: true });
}
void SshPipe; void createConnection;
