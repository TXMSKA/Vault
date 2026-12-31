import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { newEntry } from "vault-core";
import { connect, VaultClientError } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { decode, encode } from "../src/passkey.ts";
import { PassThrough } from "node:stream";
import { passkeyBridge } from "../../cli/src/passkey-bridge.ts";

// Passkeys: a site asks through the bridge (the console), the person answers in Vault, and what comes back verifies as WebAuthn says.
const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-passkey-")), home = join(scratch, "home"), clients = [], services = [];
const password = randomBytes(30).toString("base64");
let checks = 0;
const check = Object.fromEntries(["equal", "deepEqual", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = async (operation, code) => { try { await operation(); } catch (error) { checks++; assert.ok(error instanceof VaultClientError, String(error)); assert.equal(error.code, code); return; } assert.fail(`expected ${code}`); };
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
async function pending(ui, kind) { for (let tries = 0; tries < 50; tries++) { const row = (await ui.prompts.list(true)).find(prompt => prompt.kind === kind); if (row) return row; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error(`no ${kind} prompt`); }
const b64u = bytes => Buffer.from(bytes).toString("base64url");
// Reads authenticator data as a relying party would.
function parseAuthData(bytes) {
  const out = { rpIdHash: bytes.subarray(0, 32), flags: bytes[32], signCount: bytes.readUInt32BE(33) };
  if (out.flags & 0x40) { out.aaguid = bytes.subarray(37, 53); const length = bytes.readUInt16BE(53); out.credentialId = bytes.subarray(55, 55 + length); out.cose = decode(bytes.subarray(55 + length)); }
  return out;
}
const coseToKey = cose => createPublicKey({ key: { kty: "EC", crv: "P-256", x: Buffer.from(cose.get(-2)).toString("base64url"), y: Buffer.from(cose.get(-3)).toString("base64url") }, format: "jwk" });

try {
  // CBOR: what is encoded decodes to the same, in canonical order.
  const sample = new Map([[3, "three"], [1, new Uint8Array([1, 2])], ["id", -7], [2, [true, false, null]]]);
  const round = decode(encode(sample)); check.equal(round.get(3), "three"); check.deepEqual([...round.get(1)], [1, 2]); check.equal(round.get("id"), -7); check.deepEqual(round.get(2), [true, false, null]);
  check.deepEqual([...encode(sample)].slice(0, 2), [0xa4, 0x01]);
  for (const bad of [[0xa1, 0x01], [0x9f], [0xc0, 0x01], [0xf9, 0, 0], [0x01, 0x02]]) assert.throws(() => decode(new Uint8Array(bad))), checks++;

  const service = await startService({ home, idleMs: 1e12, presenceMs: 1e12, prompts: { waitMs: 50 } }); services.push(service);
  const ui = await as("vault-app"), bridge = await as("vault-cli"), lyra = await as("lyra");
  await ui.create(password);
  const login = newEntry("login"); login.title = "Discord";
  for (const field of login.fields) { if (field.id === "username") field.value = "alex.rivera"; if (field.id === "website") field.value = "https://www.discord.com/login"; }
  await ui.entries.save(login, 0);

  // Only the bridge may ask.
  const ask = { rpId: "discord.com", rpName: "Discord", userId: b64u(Buffer.from("user-1")), userName: "alex.rivera", displayName: "Alex", exclude: [] };
  await rejects(() => lyra.passkeys.create(ask), "forbidden");
  await rejects(() => ui.passkeys.create(ask), "forbidden");
  await rejects(() => bridge.passkeys.create({ ...ask, rpId: "not a host" }), "invalid");

  // Create: the card lists the site's logins; the person picks Discord and confirms with the master password.
  const ticket = await bridge.passkeys.create(ask), prompt = await pending(ui, "passkeycreate");
  check.equal(prompt.summary.rpId, "discord.com"); check.deepEqual(prompt.summary.targets.map(target => [target.title, target.username, target.replaces]), [["Discord", "alex.rivera", false]]);
  await rejects(() => bridge.passkeys.approve(prompt.id, login.id, { password }), "forbidden");
  await rejects(() => ui.passkeys.approve(prompt.id, "someone-else", { password }), "invalid");
  const second = await bridge.passkeys.create(ask), prompt2 = (await ui.prompts.list(true)).find(row => row.id === second.id);
  await ui.passkeys.approve(prompt2.id, login.id, { password });
  const made = await bridge.passkeys.wait(second.id); check.equal(made.state, "done");
  const attestation = decode(Buffer.from(made.result.attestation, "base64"));
  check.equal(attestation.get(1), "none"); check.equal(attestation.get(3).size, 0);
  const auth = parseAuthData(Buffer.from(attestation.get(2)));
  check.deepEqual(auth.rpIdHash, createHash("sha256").update("discord.com").digest());
  check.equal(auth.flags & 0x5d, 0x5d); check.equal(auth.signCount, 0); check.equal(b64u(auth.credentialId), made.result.credentialId);
  check.equal(auth.cose.get(1), 2); check.equal(auth.cose.get(3), -7);
  const publicKey = coseToKey(auth.cose);
  // The first card was not answered: dismissing it leaves nothing.
  await ui.prompts.dismiss(prompt.id); check.equal((await bridge.passkeys.wait(ticket.id)).state, "cancelled");

  // The passkey is in the login without its private key, for every app; the service kept the key.
  const row = await ui.entries.get(login.id);
  check.equal(row.entry.passkeys.length, 1); check.equal(row.entry.passkeys[0].userName, "alex.rivera"); check.equal(Object.hasOwn(row.entry.passkeys[0], "privateKey"), false);
  check.equal(JSON.stringify(await ui.entries.list()).includes("privateKey"), false);
  const extension = await as("browser-edge", "app"); await ui.apps.allow("browser-edge"); await extension.present();
  const filled = await extension.getLogin(login.id);
  check.equal(filled.entry.passkeys[0].credentialId, made.result.credentialId);
  check.equal(Object.hasOwn(filled.entry.passkeys[0], "privateKey"), false);
  check.equal(JSON.stringify(await bridge.passkeys.cache()).includes("privateKey"), false); check.equal((await bridge.passkeys.cache()).length, 1);

  // Saving what an app read keeps the key; an app cannot add or change a passkey, only leave it out.
  row.entry.note = "edited"; await ui.entries.save(row.entry, row.version);
  const forged = { ...row.entry.passkeys[0], credentialId: b64u(randomBytes(32)), rpId: "evil.example" };
  let again = await ui.entries.get(login.id); again.entry.passkeys = [again.entry.passkeys[0], forged]; await ui.entries.save(again.entry, again.version);
  again = await ui.entries.get(login.id); check.equal(again.entry.passkeys.length, 1); check.equal(again.entry.passkeys[0].rpId, "discord.com");
  const { passkeys: _, ...without } = again.entry; await ui.entries.save(without, again.version);
  again = await ui.entries.get(login.id); check.equal(again.entry.passkeys.length, 1);

  // Sign-in: the card names the account; the assertion verifies with the public key from the attestation.
  const clientDataHash = createHash("sha256").update("{\"type\":\"webauthn.get\"}").digest();
  const signIn = await bridge.passkeys.get({ rpId: "discord.com", clientDataHash: clientDataHash.toString("base64"), allow: [] }), getPrompt = await pending(ui, "passkeyget");
  check.deepEqual(getPrompt.summary.accounts.map(account => [account.title, account.userName]), [["Discord", "alex.rivera"]]);
  await ui.passkeys.approve(getPrompt.id, made.result.credentialId, { password });
  const signed = await bridge.passkeys.wait(signIn.id); check.equal(signed.state, "done");
  const answer = decode(Buffer.from(signed.result.assertion, "base64")), data = Buffer.from(answer.get(2));
  check.equal(b64u(answer.get(1).get("id")), made.result.credentialId); check.equal(answer.get(1).get("type"), "public-key");
  check.equal(Buffer.from(answer.get(4).get("id")).toString(), "user-1"); check.equal(answer.get(4).get("name"), "alex.rivera");
  check.deepEqual(data.subarray(0, 32), createHash("sha256").update("discord.com").digest()); check.equal(data[32] & 0x40, 0);
  check.ok(verify("sha256", Buffer.concat([data, clientDataHash]), publicKey, Buffer.from(answer.get(3))));
  // Another site has none: the card says so and the bridge gets a cancel.
  const none = await bridge.passkeys.get({ rpId: "github.com", clientDataHash: clientDataHash.toString("base64"), allow: [] }), nonePrompt = await pending(ui, "passkeyget");
  check.deepEqual(nonePrompt.summary.accounts, []);
  await rejects(() => ui.passkeys.approve(nonePrompt.id, made.result.credentialId, { password }), "invalid");
  await ui.prompts.dismiss(nonePrompt.id); check.equal((await bridge.passkeys.wait(none.id)).state, "cancelled");
  await rejects(() => bridge.passkeys.get({ rpId: "discord.com", clientDataHash: "short", allow: [] }), "invalid");

  // A passkey the site already has: excluded, nothing asked.
  check.deepEqual(await bridge.passkeys.create({ ...ask, exclude: [made.result.credentialId] }), { excluded: true });

  // A new passkey for the same account in a new login replaces the old one everywhere.
  const third = await bridge.passkeys.create(ask), prompt3 = await pending(ui, "passkeycreate");
  check.deepEqual(prompt3.summary.targets.map(target => target.replaces), [true]);
  await ui.passkeys.approve(prompt3.id, "new", { password });
  const replaced = await bridge.passkeys.wait(third.id); check.equal(replaced.state, "done");
  const all = (await ui.entries.list()).filter(item => item.entry.passkeys?.length);
  check.equal(all.length, 1); check.equal(all[0].entry.id, replaced.result.entry); check.equal(all[0].entry.title, "Discord");
  check.equal(all[0].entry.fields.find(field => field.id === "website").value, "https://discord.com");
  check.equal((await ui.entries.get(login.id)).entry.passkeys, undefined);

  // What Windows sends: CTAP2 requests as CBOR, answered with the bare CBOR map that webauthn.dll itself encodes (no status byte, "id" before "type").
  const ctapCreate = encode(new Map([[1, randomBytes(32)], [2, new Map([["id", "discord.com"], ["name", "Discord"]])], [3, new Map([["id", Buffer.from("user-2")], ["name", "alex.trabajo"], ["displayName", "Alex T"]])], [4, [new Map([["alg", -7], ["type", "public-key"]])]]]));
  const viaCtap = await bridge.passkeys.create({ request: ctapCreate.toString("base64") }), ctapPrompt = await pending(ui, "passkeycreate");
  check.equal(ctapPrompt.summary.userName, "alex.trabajo"); await ui.passkeys.approve(ctapPrompt.id, "new", { password });
  const ctapMade = await bridge.passkeys.wait(viaCtap.id); check.equal(ctapMade.state, "done"); check.equal(Buffer.from(ctapMade.result.attestation, "base64")[0], 0xa3);
  await rejects(() => bridge.passkeys.create({ request: encode(new Map([[1, randomBytes(32)], [2, new Map([["id", "discord.com"]])], [3, new Map([["id", Buffer.from("u")]])], [4, [new Map([["alg", -257], ["type", "public-key"]])]]])).toString("base64") }), "unsupported");
  await rejects(() => bridge.passkeys.create({ request: "bm90IGNib3I=" }), "invalid");
  const ctapGet = encode(new Map([[1, "discord.com"], [2, clientDataHash], [3, [new Map([["id", Buffer.from(ctapMade.result.credentialId, "base64url")], ["type", "public-key"]])]]]));
  const viaGet = await bridge.passkeys.get({ request: ctapGet.toString("base64") }), getCtap = await pending(ui, "passkeyget");
  check.deepEqual(getCtap.summary.accounts.map(account => account.userName), ["alex.trabajo"]);
  // The bridge gives up (Windows cancelled): the card goes, and the wait says so.
  await bridge.passkeys.cancel(viaGet.id); check.equal((await bridge.passkeys.wait(viaGet.id)).state, "cancelled");
  await rejects(() => lyra.passkeys.cancel(viaGet.id), "forbidden");
  const asserted = Buffer.from(signed.result.assertion, "base64"); check.deepEqual([...asserted.subarray(0, 5)], [0xa4, 0x01, 0xa2, 0x62, 0x69]);
  // The bridge Windows starts: one JSON line in, one out; "cancel" gives the request up.
  const run = async (lines, act) => { const input = new PassThrough(), out = []; const done = passkeyBridge(bridge, input, line => out.push(JSON.parse(line))); for (const line of lines) input.write(line + "\n"); await act?.(input); const code = await done; input.end(); return { code, out }; };
  check.deepEqual((await run([JSON.stringify({ op: "status" })])).out, [{ locked: false }]);
  const cached = (await run([JSON.stringify({ op: "cache" })])).out[0].credentials; check.equal(cached.length, 2); check.equal(JSON.stringify(cached).includes("privateKey"), false);
  check.deepEqual((await run(["not json"])).out, [{ error: "invalid" }]);
  const viaBridge = await run([JSON.stringify({ op: "get", request: ctapGet.toString("base64") })], async () => { const row = await pending(ui, "passkeyget"); await ui.passkeys.approve(row.id, ctapMade.result.credentialId, { password }); });
  check.equal(viaBridge.out[0].state, "done"); check.equal(decode(Buffer.from(viaBridge.out[0].response, "base64")).get(4).get("name"), "alex.trabajo");
  const given = await run([JSON.stringify({ op: "get", request: ctapGet.toString("base64") })], async input => { await pending(ui, "passkeyget"); input.write("cancel\n"); });
  check.deepEqual(given.out, [{ state: "cancelled" }]);
  check.deepEqual((await run([JSON.stringify({ op: "create", request: encode(new Map([[1, randomBytes(32)], [2, new Map([["id", "discord.com"]])], [3, new Map([["id", Buffer.from("user-2")]])], [4, [new Map([["alg", -7], ["type", "public-key"]])]], [5, [new Map([["id", Buffer.from(ctapMade.result.credentialId, "base64url")], ["type", "public-key"]])]]])).toString("base64") })])).out, [{ state: "excluded" }]);
  // A locked vault: with a window to ask in, the request waits for the unlock and goes on; with none it says so at once, as before.
  const locked = async (viaApp, act) => { await ui.lock(); const input = new PassThrough(), out = []; const done = passkeyBridge(bridge, input, line => out.push(JSON.parse(line)), viaApp); input.write(JSON.stringify({ op: "get", request: ctapGet.toString("base64") }) + "\n"); await act?.(input); await done; input.end(); return out; };
  check.deepEqual(await locked(false), [{ error: "locked" }]); check.deepEqual(await ui.prompts.list(true), []);
  const opened = await locked(true, async () => { const card = await pending(ui, "unlock"); check.equal(card.app.id, "vault-cli"); await ui.unlock(password); const row = await pending(ui, "passkeyget"); await ui.passkeys.approve(row.id, ctapMade.result.credentialId, { password }); });
  check.equal(opened.length, 1); check.equal(opened[0].state, "done");
  // Turned down, or given up by Windows: nothing is asked after it and no card stays.
  check.deepEqual(await locked(true, async () => { await ui.prompts.dismiss((await pending(ui, "unlock")).id); }), [{ state: "cancelled" }]); check.deepEqual(await ui.prompts.list(true), []);
  check.deepEqual(await locked(true, async input => { await pending(ui, "unlock"); input.write("cancel\n"); }), [{ state: "cancelled" }]); check.deepEqual(await ui.prompts.list(true), []);
  // The console's requests share one unlock card: a command that already waits on it keeps it when Windows gives up.
  await ui.lock(); const other = await bridge.prompts.unlock("vault get");
  check.deepEqual(await locked(true, async input => { await new Promise(done => setTimeout(done, 300)); input.write("cancel\n"); }), [{ state: "cancelled" }]);
  check.deepEqual((await ui.prompts.list(true)).map(row => row.id), [other.id]); await ui.unlock(password); check.equal((await bridge.prompts.wait(other.id)).state, "done");
  // A wrong master password signs nothing.
  const wrong = await bridge.passkeys.get({ rpId: "discord.com", clientDataHash: clientDataHash.toString("base64"), allow: [] }), wrongPrompt = await pending(ui, "passkeyget");
  await rejects(() => ui.passkeys.approve(wrongPrompt.id, replaced.result.credentialId, { password: "Synthetic wrong password" }), "locked");
  await ui.prompts.dismiss(wrongPrompt.id); check.equal((await bridge.passkeys.wait(wrong.id)).state, "cancelled");
  console.log(`Passkey checks passed: ${checks}.`);
} catch (error) {
  console.error(`Passkey test failed: ${error?.code ?? ""} ${String(error?.stack ?? error).split("\n").slice(0, 4).join(" | ").slice(0, 600)}`);
  process.exitCode = 1;
} finally {
  for (const api of clients) await api.close().catch(() => undefined);
  for (const service of services) await service.shutdown?.().catch(() => undefined);
  await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
}
