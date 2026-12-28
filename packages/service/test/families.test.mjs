// A login can be shared with apps like an API key: the stored kinds do not change, and only the app that manages the vault changes who an entry is shared with.
import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { APPS_FIELD, KINDS, newEntry, encryptJson, keyApps, settleKey, withKeyApps } from "vault-core";
import { connect } from "../../client/dist/index.js";
import { startService } from "../src/server.ts";
import { Vault, selectCosmicLogin } from "../src/vault.ts";
import { parseText } from "../src/imports.ts";
import { keepassXml, zip } from "./import-fixtures.mjs";

const parent = resolve(tmpdir()), scratch = await mkdtemp(join(parent, "service-families-")), services = [], clients = [];
const password = randomBytes(30).toString("base64"), valueA = randomBytes(30).toString("base64"), valueB = randomBytes(30).toString("base64"), valueC = randomBytes(30).toString("base64");
let checks = 0, stage = "start", clock = 1000000, now = 2000000;
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "ok"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));
const rejects = async (operation, code) => { checks++; let found = "nothing"; try { await operation(); } catch (error) { found = error?.code ?? error?.name; } assert.equal(found, code); };
const outcome = async operation => { try { await operation(); return "done"; } catch (error) { return error?.code ?? error?.name; } };
const view = (id, kinds) => ({ id, name: `Synthetic ${id}`, kind: "cosmic", status: "granted", kinds, permissions: [] });
const ordinary = KINDS.filter(kind => kind !== "apikey"), manager = view("vault-app", [...KINDS]), nebula = view("nebula", ordinary), horizon = view("horizon", ["login"]);
const field = (entry, id) => entry.fields.find(item => item.id === id);
const login = (title, apps, values = {}) => {
  const entry = newEntry("login"); entry.title = title; entry.updatedAt = new Date(clock).toISOString();
  for (const item of entry.fields) if (item.id in values) item.value = values[item.id];
  if (apps !== undefined) entry.fields.push({ id: APPS_FIELD, name: "", value: apps, secret: false }); return entry;
};
const apiKey = (title, key, apps, extra = []) => { const entry = newEntry("apikey"); entry.title = title; entry.updatedAt = new Date(clock).toISOString(); field(entry, "key").value = key; field(entry, "apps").value = apps; entry.fields.push(...extra); return entry; };
const site = "https://synthetic.example";
const make = async name => { const vault = new Vault(join(scratch, name, "store"), () => clock, 1e12, () => {}); await vault.create(password); return vault; };
const stored = async (vault, id) => (await vault.rows()).find(row => row.entry.id === id);
const add = (vault, entry, app = manager) => vault.save(app, entry, 0);
const change = async (vault, entry, app = manager) => vault.save(app, entry, (await stored(vault, entry.id)).version);
// An entry written straight into the store, the way an older version, a sync or an import may have left it.
const plant = async (vault, entry) => { const { key } = vault.key(); await vault.store.save(entry.id, await encryptJson(key, entry, `entry:${entry.id}`), 0, []); };
const tokens = () => { let value; return { async get() { return value; }, async set(token) { value = token; } }; };
const as = async (home, id, kind = "cosmic") => { const api = await connect({ home, app: { id, name: `Synthetic ${id}`, kind }, tokens: tokens() }); clients.push(api); return api; };
const noSecrets = (value, ...secrets) => check.equal(secrets.some(secret => JSON.stringify(value).includes(secret)), false);
const written = async (name, data) => { const path = join(scratch, name); await writeFile(path, data, { mode: 0o600 }); return path; };
try {
  stage = "what a save is held to";
  const vault = await make("rules");
  const rich = apiKey("Synthetic rich", valueA, "lyra", [{ id: "label", name: "Label", value: "no website here", secret: false }, { id: "memo", name: "Memo", value: "text", secret: false }]);
  await add(vault, rich); check.equal(field((await stored(vault, rich.id)).entry, "label").value, "no website here");
  const bareKey = apiKey("Synthetic bare", valueA, ""); bareKey.fields = bareKey.fields.filter(item => item.id !== "apps"); await rejects(() => add(vault, bareKey), "invalid");
  const openKey = apiKey("Synthetic open", valueA, "lyra"); field(openKey, "key").secret = false; await rejects(() => add(vault, openKey), "invalid");
  const hiddenApps = apiKey("Synthetic hidden apps", valueA, "lyra"); field(hiddenApps, "apps").secret = true; await rejects(() => add(vault, hiddenApps), "invalid");
  for (const apps of ["Lyra", "ly ra", "lyra,lyra", "lyra,;", "x".repeat(41)]) { await rejects(() => add(vault, apiKey("Synthetic odd", valueA, apps)), "invalid"); await rejects(() => add(vault, login("Synthetic odd login", apps)), "invalid"); }
  const shared = login("Synthetic shared", "lyra, hivem1nd", { website: site, username: "alex-shared", password: valueA }); await add(vault, shared);
  check.deepEqual(keyApps((await stored(vault, shared.id)).entry), ["lyra", "hivem1nd"]);
  const onNote = newEntry("note"); onNote.title = "Synthetic note"; onNote.fields.push({ id: APPS_FIELD, name: "", value: "lyra", secret: false }); await rejects(() => add(vault, onNote), "invalid");
  const onCard = newEntry("card"); onCard.fields.push({ id: APPS_FIELD, name: "", value: "", secret: false }); await rejects(() => add(vault, onCard), "invalid");
  const secretApps = login("Synthetic secret apps", "lyra"); field(secretApps, APPS_FIELD).secret = true; await rejects(() => add(vault, secretApps), "invalid");
  const onKey = newEntry("key"); onKey.fields.push({ id: APPS_FIELD, name: "", value: "lyra", secret: false }); await rejects(() => add(vault, onKey), "invalid");

  stage = "a stored entry with an odd apps field still opens";
  // The save check is not the read check: what is stored with an odd `$apps` opens, shares with nobody and never makes the vault unreadable.
  const odd = login("Synthetic odd stored", "Not An App,,lyra", { username: "odd", password: valueB }), twice = login("Synthetic twice", "lyra,lyra", { username: "twice", password: valueB }), secretStored = login("Synthetic secret stored", "lyra", { username: "secret", password: valueB });
  field(secretStored, APPS_FIELD).secret = true;
  const onNoteStored = newEntry("note"); onNoteStored.title = "Synthetic stored on a note"; onNoteStored.fields.push({ id: APPS_FIELD, name: "", value: "lyra", secret: false });
  const imported = login("Synthetic imported apps", undefined, { password: valueB, username: "alex" }); imported.fields.push({ id: "apps", name: "apps", value: "lyra", secret: false });
  const planted = [odd, twice, secretStored, onNoteStored, imported]; for (const entry of planted) await plant(vault, entry);
  const held = await vault.rows(); check.equal(held.length, 2 + planted.length);
  for (const entry of planted) { check.deepEqual(keyApps((await stored(vault, entry.id)).entry), []); check.deepEqual(await vault.sharedWith(manager, entry), []); }
  check.deepEqual((await vault.pickOptions("lyra")).map(row => row.label), ["Synthetic rich", "Synthetic shared"]);
  check.ok((await vault.list(nebula)).some(row => row.entry.id === odd.id));
  await change(vault, imported); check.deepEqual(keyApps((await stored(vault, imported.id)).entry), []);
  // Saving the odd entry again is refused for the field, and the vault stays readable.
  await rejects(() => change(vault, odd), "invalid"); check.equal((await vault.rows()).length, held.length);

  stage = "only the app that manages changes who an entry is shared with";
  const shop = login("Synthetic shop", "lyra", { website: site, username: "alex", password: valueA }), plain = login("Synthetic plain", undefined, { website: site, username: "sam", password: valueB });
  await add(vault, shop); await add(vault, plain);
  const edited = async (app, entry, patch) => { const next = structuredClone((await stored(vault, entry.id)).entry); patch(next); await change(vault, next, app); return (await stored(vault, entry.id)).entry; };
  const kept = entry => check.deepEqual(keyApps(entry), ["lyra"]);
  // Dropped, altered, altered to something that is not valid: the stored value wins.
  kept(await edited(nebula, shop, entry => { entry.title = "Synthetic shop 2"; entry.fields = entry.fields.filter(item => item.id !== APPS_FIELD); }));
  check.equal((await stored(vault, shop.id)).entry.title, "Synthetic shop 2");
  kept(await edited(nebula, shop, entry => { field(entry, APPS_FIELD).value = "hivem1nd,nova"; }));
  kept(await edited(nebula, shop, entry => { field(entry, APPS_FIELD).value = "NOT AN APP"; }));
  kept(await edited(horizon, shop, entry => { entry.fields = entry.fields.filter(item => item.id !== APPS_FIELD); }));
  kept(await edited(nebula, shop, entry => { field(entry, APPS_FIELD).secret = true; })); check.equal(field((await stored(vault, shop.id)).entry, APPS_FIELD).secret, false);
  // Added to a login that has none, and on a new entry: nothing is added.
  check.deepEqual(keyApps(await edited(nebula, plain, entry => { entry.fields.push({ id: APPS_FIELD, name: "", value: "lyra", secret: false }); })), []); check.equal(field((await stored(vault, plain.id)).entry, APPS_FIELD), undefined);
  const fresh = login("Synthetic fresh", "lyra", { website: site, username: "fresh-one" }); await add(vault, fresh, nebula); check.equal(field((await stored(vault, fresh.id)).entry, APPS_FIELD), undefined);
  const viaHorizon = login("Synthetic fresh 2", "lyra", { website: site, username: "fresh-two" }); await add(vault, viaHorizon, horizon); check.equal(field((await stored(vault, viaHorizon.id)).entry, APPS_FIELD), undefined);
  // A field that only has the name `apps` is an ordinary field for them, and stays one.
  const named = await edited(nebula, plain, entry => { entry.fields.push({ id: "apps", name: "apps", value: "lyra", secret: false }); }); check.equal(field(named, "apps").value, "lyra"); check.deepEqual(keyApps(named), []);
  // A shared login cannot be turned into another kind; one nobody shares can.
  const before = structuredClone((await stored(vault, shop.id)).entry);
  const asNote = structuredClone(before); asNote.kind = "note"; asNote.fields = asNote.fields.filter(item => item.id !== APPS_FIELD); await rejects(() => change(vault, asNote, nebula), "not_found");
  const asKey = structuredClone(before); asKey.kind = "key"; await rejects(() => change(vault, asKey, nebula), "not_found");
  const asApi = structuredClone(before); asApi.kind = "apikey"; asApi.fields = [{ id: "key", name: "", value: valueA, secret: true }, { id: "apps", name: "", value: "", secret: false }]; await rejects(() => change(vault, asApi, nebula), "not_found");
  check.deepEqual((await stored(vault, shop.id)).entry, before);
  const plainNote = structuredClone((await stored(vault, plain.id)).entry); plainNote.kind = "note"; await change(vault, plainNote, nebula); check.equal((await stored(vault, plain.id)).entry.kind, "note");
  // The manager changes it: the control of all of the above.
  const changed = await edited(manager, shop, entry => { field(entry, APPS_FIELD).value = "lyra,hivem1nd"; }); check.deepEqual(keyApps(changed), ["lyra", "hivem1nd"]);
  const unshared = await edited(manager, shop, entry => { entry.fields = entry.fields.filter(item => item.id !== APPS_FIELD); }); check.deepEqual(keyApps(unshared), []);
  await change(vault, { ...unshared, fields: [...unshared.fields, { id: APPS_FIELD, name: "", value: "lyra", secret: false }] }); kept((await stored(vault, shop.id)).entry);

  stage = "what another app receives";
  const trace = value => JSON.stringify(value);
  for (const [name, value] of [["list", await vault.list(nebula)], ["get", await vault.get(nebula, shop.id)], ["login", await vault.login(nebula, shop.id)], ["horizon list", await vault.list(horizon, site)], ["horizon login", await vault.login(horizon, shop.id)], ["summaries", await vault.summaries(nebula)]]) check.equal(trace(value).includes("$apps"), false, name);
  check.ok((await vault.list(nebula)).some(row => row.entry.id === shop.id)); check.ok((await vault.list(horizon, site)).some(row => row.entry.id === shop.id));
  for (const value of [await vault.list(manager), await vault.get(manager, shop.id), await vault.login(manager, shop.id)]) check.ok(trace(value).includes("$apps"));
  // An API key stays hidden from every app that does not manage, by kind, whatever else it holds.
  const hidden = apiKey("Synthetic hidden key", valueC, "lyra", [{ id: "username", name: "", value: "alex", secret: false }]); await add(vault, hidden);
  await rejects(() => vault.get(nebula, hidden.id), "not_found"); await rejects(() => vault.login(nebula, hidden.id), "not_found"); await rejects(() => vault.save(nebula, hidden, 1), "not_found"); await rejects(() => vault.save(nebula, apiKey("Synthetic new key", valueC, ""), 0), "not_found");
  check.equal((await vault.list(nebula)).some(row => row.entry.kind === "apikey"), false); noSecrets(await vault.list(nebula), valueC);
  // Also when the app's own kinds name the API key: it is the manager's, not the kinds', that decides.
  const wide = view("nebula", [...KINDS]); await rejects(() => vault.get(wide, hidden.id), "not_found"); await rejects(() => vault.save(wide, hidden, 1), "not_found"); check.equal((await vault.list(wide)).some(row => row.entry.kind === "apikey"), false);
  // The Cosmic password selection reads a login that is shared.
  check.deepEqual(selectCosmicLogin([(await stored(vault, shop.id)).entry], "alex", site), { status: "available", password: valueA });

  stage = "an import never brings sharing in";
  const book = items => JSON.stringify({ encrypted: false, folders: [], items });
  const bw = (name, address = `https://${name.toLowerCase().replaceAll(" ", "-")}.example.test`, secret = valueB) => ({ organizationId: null, folderId: null, reprompt: 0, favorite: false, collectionIds: null, deletedDate: null, passwordHistory: null, notes: null, id: randomUUID(), type: 1, name, fields: [{ name: "$apps", value: "lyra,hivem1nd", type: 0 }, { name: "$APPS", value: "lyra", type: 0 }, { name: "apps", value: "lyra", type: 0 }], login: { uris: [{ match: null, uri: address }], username: "mallory", password: secret } });
  const only = async (vault2, title) => { const rows = (await vault2.rows()).filter(row => row.entry.title === title); check.equal(rows.length, 1); return rows[0].entry; };
  const clean = async (vault2, title, named = true) => {
    const entry = await only(vault2, title);
    check.equal(entry.fields.some(item => item.id.toLowerCase() === APPS_FIELD), false, title); check.deepEqual(keyApps(entry), []); if (named) { check.equal(field(entry, "apps").value, "lyra"); check.equal(field(entry, "apps").secret, false); }
    check.deepEqual(await vault2.pickOptions("lyra"), []); check.deepEqual(await vault2.sharedWith(manager, entry), []);
  };
  // Each route that takes whole entries: the older text route, and a file through preview and commit (text and archive).
  const text = await make("import-text"); check.equal((await text.import(manager, parseText("bitwarden", book([bw("Crafted JSON")])).parsed)).imported, 1); await clean(text, "Crafted JSON");
  const filed = await make("import-file");
  const crafted = { "Crafted JSON": await written("crafted.json", book([bw("Crafted JSON")])), "Crafted Zip": await written("crafted.zip", zip([["data.json", book([bw("Crafted Zip")])]])),
    "Crafted CSV": await written("crafted.csv", `folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\r\n,0,login,Crafted CSV,,"$apps: lyra\r\n$Apps: hivem1nd\r\napps: lyra",0,https://csv.example.test,mallory,${valueB},\r\n`) };
  for (const [title, path] of Object.entries(crafted)) { const preview = await filed.importer.preview(manager, path, "auto", null); check.ok(preview.session); await filed.importer.commit(manager, preview.session, { rest: "keep", items: {} }); await clean(filed, title); }
  const xml = await filed.importer.preview(manager, await written("crafted.xml", keepassXml().replace("<String><Key>Custom</Key>", "<String><Key>$apps</Key><Value>lyra</Value></String><String><Key>Custom</Key>")), "auto", null); await filed.importer.commit(manager, xml.session, { rest: "keep", items: {} });
  const keepass = await only(filed, "KeePass Ñ"); check.equal(keepass.fields.some(item => item.id.toLowerCase() === APPS_FIELD), false); check.deepEqual(keyApps(keepass), []); check.equal(field(keepass, "Custom").value, "valor");
  // A parsed file built by something other than the readers is held to the same at the write, and an API key never comes in.
  const direct = await make("import-direct");
  const forged = login("Forged login", "lyra,hivem1nd", { website: "https://forged.example.test", username: "mallory", password: valueB }), forgedKey = apiKey("Forged key", valueC, "lyra");
  const forging = await direct.import(manager, { entries: [forged, forgedKey], blobs: new Map(), unmapped: [] }); check.equal(forging.imported, 1); check.equal(forging.skipped, 1);
  await clean(direct, "Forged login", false); check.equal((await direct.rows()).some(row => row.entry.kind === "apikey"), false);
  // A replacement keeps what the entry it replaces was shared with, and an import equal to what is stored is still a duplicate when the stored one is shared.
  const target = (await only(direct, "Forged login")); await change(direct, { ...target, fields: [...target.fields, { id: APPS_FIELD, name: "", value: "hivem1nd", secret: false }] });
  const same = await direct.importer.preview(manager, await written("same.json", book([{ ...bw("Forged login", "https://forged.example.test"), fields: [] }])), "auto", null);
  check.equal(same.same, 1); check.equal(same.fresh, 0); check.deepEqual(same.conflicts, []);
  const replacing = await direct.importer.preview(manager, await written("replace.json", book([bw("Forged login", "https://forged.example.test", valueC)])), "auto", null);
  check.equal(replacing.conflicts.length, 1); await direct.importer.commit(manager, replacing.session, { rest: "replace", items: {} });
  const swapped = await only(direct, "Forged login"); check.equal(field(swapped, "password").value, valueC); check.deepEqual(keyApps(swapped), ["hivem1nd"]); check.equal(swapped.fields.filter(item => item.id === APPS_FIELD).length, 1);

  stage = "an export and a restore keep what is shared";
  const copy = await make("restore"), backup = await vault.export(password), result = await copy.restore(manager, backup, password);
  const original = (await vault.rows()).map(row => row.entry).sort((x, y) => x.id.localeCompare(y.id)), restored = (await copy.rows()).map(row => row.entry).sort((x, y) => x.id.localeCompare(y.id));
  check.deepEqual([result.imported, result.duplicates], [original.length, 0]);
  check.deepEqual(restored.map(entry => [entry.id, entry.kind, entry.title, entry.fields]), original.map(entry => [entry.id, entry.kind, entry.title, entry.fields]));
  check.deepEqual(keyApps(restored.find(entry => entry.id === shop.id)), ["lyra"]); check.deepEqual(keyApps(restored.find(entry => entry.id === rich.id)), ["lyra"]); check.equal(field(restored.find(entry => entry.id === rich.id), "label").value, "no website here");
  check.equal(field(restored.find(entry => entry.id === odd.id), APPS_FIELD).value, "Not An App,,lyra");

  stage = "approval, revocation and the permission follow the entry between kinds";
  const home = join(scratch, "service"); await mkdir(home, { recursive: true });
  const service = await startService({ home, now: () => now, idleMs: 1e9, presenceMs: 1e12, prompts: { waitMs: 5 } }); services.push(service);
  const ui = await as(home, "vault-app"), cli = await as(home, "vault-cli"), lyra = await as(home, "lyra"), hive = await as(home, "hivem1nd"), web = await as(home, "nebula"), hz = await as(home, "horizon");
  await ui.apps.allow("lyra"); await ui.apps.allow("hivem1nd"); await ui.create(password);
  const mail = login("Synthetic mail", "lyra", { website: site, username: "alex", password: valueA }); await ui.entries.save(mail, 0);
  const version = async id => (await ui.entries.get(id)).version, read = async id => (await ui.entries.get(id)).entry, save = async entry => ui.entries.save(entry, await version(entry.id));
  const permissions = async api => (await api.apps.self()).permissions, code = async operation => (await operation().then(() => "read", error => error)).code ?? "read";
  check.deepEqual(await lyra.keys.list(), [{ id: mail.id, label: "Synthetic mail" }]); check.deepEqual(await hive.keys.list(), []); noSecrets(await lyra.keys.list(), valueA);
  let ask; check.equal(await lyra.keys.read(mail.id).then(() => "read", error => { ask = error.prompt; return error.code; }), "key_approval_required");
  await ui.keys.approve(ask, password); check.equal((await lyra.keys.read(mail.id)).key, valueA); check.deepEqual(await permissions(lyra), [`key:${mail.id}`]);
  // A login without a username or website that keeps its app is an API key: the id is the same, so the approval stays and the value is the same.
  const toKey = structuredClone(await read(mail.id)); field(toKey, "username").value = ""; field(toKey, "website").value = "";
  await save(settleKey(toKey)); const keyed = await read(mail.id); check.equal(keyed.kind, "apikey"); check.deepEqual(keyApps(keyed), ["lyra"]);
  check.equal((await lyra.keys.read(mail.id)).key, valueA); check.deepEqual(await permissions(lyra), [`key:${mail.id}`]); check.deepEqual(service.prompts.pending(), []);
  check.ok((await ui.keys.usage()).some(row => row.entry === mail.id && row.app === "lyra"));
  check.equal(await code(() => web.entries.get(mail.id)), "not_found"); check.equal((await web.entries.list()).some(row => row.entry.id === mail.id), false);
  // And back to a login, with the app still listed.
  const toLogin = structuredClone(await read(mail.id)); toLogin.fields.push({ id: "username", name: "", value: "alex", secret: false }, { id: "website", name: "", value: site, secret: false }); await save(settleKey(toLogin));
  const again = await read(mail.id); check.equal(again.kind, "login"); check.deepEqual(keyApps(again), ["lyra"]); check.equal((await lyra.keys.read(mail.id)).key, valueA); check.deepEqual(await permissions(lyra), [`key:${mail.id}`]);
  check.equal(JSON.stringify((await web.entries.get(mail.id)).entry).includes("$apps"), false);
  // An app that does not manage cannot take the app away, and nothing is revoked by its save.
  const bare = structuredClone((await web.entries.get(mail.id)).entry); bare.fields = bare.fields.filter(item => item.id !== APPS_FIELD); bare.title = "Synthetic mail 2"; await web.entries.save(bare, await version(mail.id));
  check.equal((await read(mail.id)).title, "Synthetic mail 2"); check.deepEqual(keyApps(await read(mail.id)), ["lyra"]); check.equal((await lyra.keys.read(mail.id)).key, valueA); check.deepEqual(await permissions(lyra), [`key:${mail.id}`]);
  const byOrigin = await hz.logins(site); check.equal(JSON.stringify(byOrigin).includes("$apps"), false); check.ok(byOrigin.some(row => row.entry.id === mail.id)); check.equal(JSON.stringify(await web.getLogin(mail.id)).includes("$apps"), false);
  // The manager takes the app away: the approval goes with it, and giving it back asks again.
  await save(withKeyApps(await read(mail.id), [])); check.deepEqual(keyApps(await read(mail.id)), []); check.equal((await read(mail.id)).kind, "login"); check.deepEqual(await permissions(lyra), []); check.deepEqual(await lyra.keys.list(), []);
  check.equal(await code(() => lyra.keys.read(mail.id)), "not_found");
  await save(withKeyApps(await read(mail.id), ["lyra"])); check.equal(await code(() => lyra.keys.read(mail.id)), "key_approval_required");
  // The revoke route does the same on a login, and on an API key.
  await ui.keys.approve(service.prompts.pending()[0].id, password); check.deepEqual(await permissions(lyra), [`key:${mail.id}`]);
  await ui.keys.revoke("lyra", mail.id); check.deepEqual(keyApps(await read(mail.id)), []); check.equal((await read(mail.id)).kind, "login"); check.deepEqual(await permissions(lyra), []);
  const lone = apiKey("Synthetic lone", valueB, "lyra"); await ui.entries.save(lone, 0); await ui.keys.revoke("lyra", lone.id); check.equal((await read(lone.id)).kind, "apikey"); check.equal(field(await read(lone.id), "apps").value, "");

  stage = "picking a key";
  const keyKind = newEntry("key"); keyKind.title = "Synthetic ssh"; field(keyKind, "key").value = valueC; keyKind.fields.push({ id: "public-key", name: "Public key", value: "ssh-ed25519 synthetic", secret: false });
  const emptyKey = newEntry("key"); emptyKey.title = "Synthetic empty key"; const sharedLogin = login("Synthetic team login", "hivem1nd", { website: site, username: "team", password: valueB }), freeLogin = login("Synthetic free login", undefined, { website: site, username: "free", password: valueB });
  const lonely = newEntry("note"); lonely.title = "Synthetic note"; lonely.note = valueB; const pickable = apiKey("Synthetic pickable", valueA, "");
  for (const entry of [keyKind, emptyKey, sharedLogin, freeLogin, lonely, pickable]) await ui.entries.save(entry, 0);
  const ticket = await lyra.keys.pick(), options = await ui.keys.pickOptions(ticket.id); noSecrets(options, valueA, valueB, valueC);
  check.deepEqual(options.keys.map(row => [row.label, row.allowed]), [["Synthetic lone", false], ["Synthetic pickable", false], ["Synthetic ssh", false], ["Synthetic team login", false]]);
  await ui.keys.pickApprove(ticket.id, keyKind.id, "Synthetic ssh", password);
  const turned = await read(keyKind.id); check.equal(turned.kind, "apikey"); check.deepEqual(keyApps(turned), ["lyra"]); check.equal(field(turned, "key").value, valueC); check.equal(field(turned, "public-key").value, "ssh-ed25519 synthetic");
  check.equal((await lyra.keys.read(keyKind.id)).key, valueC); check.deepEqual(service.prompts.pending(), []);
  const second = await lyra.keys.pick(); await ui.keys.pickApprove(second.id, sharedLogin.id, "Synthetic team login", password);
  const teamed = await read(sharedLogin.id); check.equal(teamed.kind, "login"); check.deepEqual(keyApps(teamed), ["hivem1nd", "lyra"]); check.equal(field(teamed, "username").value, "team"); check.equal(field(teamed, "password").value, valueB); check.equal((await lyra.keys.read(sharedLogin.id)).key, valueB);
  const third = await lyra.keys.pick();
  for (const [entry, label] of [[freeLogin, "Synthetic free login"], [emptyKey, "Synthetic empty key"], [lonely, "Synthetic note"]]) check.equal(await outcome(() => ui.keys.pickApprove(third.id, entry.id, label, password)), "not_found");
  check.deepEqual(keyApps(await read(freeLogin.id)), []); await lyra.keys.pickCancel(third.id);

  stage = "a sync to a second place";
  const folder = join(scratch, "shared"), homeB = join(scratch, "service-b"); await mkdir(folder); await mkdir(homeB, { recursive: true });
  const peer = await startService({ home: homeB, now: () => now, idleMs: 1e9, presenceMs: 1e12 }); services.push(peer); const other = await as(homeB, "vault-app");
  // A pulse the server starts by itself must never overlap one the test asks for.
  for (const engine of [service.sync, peer.sync]) { const pulse = engine.pulse; let tail = Promise.resolve(); engine.pulse = function (...args) { const run = tail.then(() => pulse.apply(this, args)); tail = run.catch(() => {}); return run; }; }
  const pulse = async api => { now += 1000; return api.sync.now(); };
  await ui.sync.setup(folder); await other.sync.join(folder, { password }); for (const api of [ui, other, ui, other]) await pulse(api);
  const there = (await other.entries.list()).map(row => row.entry), here = (await ui.entries.list()).map(row => row.entry);
  check.equal(there.length, here.length);
  for (const entry of here) check.deepEqual(there.find(item => item.id === entry.id)?.fields, entry.fields);
  check.deepEqual(keyApps(there.find(entry => entry.id === sharedLogin.id)), ["hivem1nd", "lyra"]); check.deepEqual(keyApps(there.find(entry => entry.id === keyKind.id)), ["lyra"]); check.equal(there.find(entry => entry.id === lone.id).kind, "apikey");
  console.log(`Vault key families service: ${checks} checks passed.`);
} catch (error) {
  console.error(`Vault key families service failed at ${stage}.`, error?.name, error?.code); if (error?.stack && error.name !== "AssertionError") console.error(error.stack.split("\n").filter(line => /(families.test|src)/.test(line)).slice(0, 4).join("\n")); if (error?.name === "AssertionError") console.error(error.stack.split("\n").filter(line => /families\.test\.mjs/.test(line)).slice(0, 2).join("\n")); throw new Error("key families check failed");
} finally {
  for (const api of clients) await api.close().catch(() => undefined); for (const service of services) await service.shutdown().catch(() => undefined);
  assert.equal(dirname(scratch), parent); await rm(scratch, { recursive: true, force: true });
}
