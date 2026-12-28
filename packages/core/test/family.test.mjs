// The Key family: which stored kind a window entry takes, and where its main secret and its apps live. No store is opened.
import strict from "node:assert/strict";
import { load } from "./loader.mjs";

const model = load("src/model"), { APPS_FIELD, familyOf, secretId, keyApps, keyValue, settleKey, withKeyApps } = load("src/family");
let checks = 0;
const assert = Object.fromEntries(["equal", "notEqual", "deepEqual"].map(name => [name, (...args) => { checks++; return strict[name](...args); }]));
const secretValue = `synthetic-${Math.random().toString(36).slice(2)}`;
const make = (kind, values = {}, extra = []) => {
  const entry = model.newEntry(kind); entry.title = "Synthetic";
  for (const field of entry.fields) if (field.id in values) field.value = values[field.id];
  entry.fields.push(...extra); return entry;
};
const apiKey = (apps, extra = []) => make("apikey", { key: secretValue, apps }, extra);
const login = (values, apps, extra = []) => { const entry = make("login", values, extra); if (apps !== undefined) entry.fields.push({ id: APPS_FIELD, name: "", value: apps, secret: false }); return entry; };
const ids = entry => entry.fields.map(field => field.id);
const get = (entry, id) => entry.fields.find(field => field.id === id);

// The window family and secret field for each stored kind.
assert.deepEqual(model.KINDS.map(kind => familyOf(kind)), ["key", "card", "note", "note", "key", "note", "env", "key", "ssh", "signing"]);
assert.deepEqual(model.KINDS.map(kind => secretId(kind)), ["password", "key", "key", "key", "key", "key", "key", "key", "privateKey", "privateKey"]);
assert.deepEqual(model.newEntry("ssh").fields.map(f => [f.id, f.secret]), [["privateKey", true], ["publicKey", false], ["fingerprint", false], ["type", false]]);
assert.deepEqual(model.newEntry("signing").fields.map(f => [f.id, f.secret]), [["privateKey", true], ["publicKey", false], ["fingerprint", false], ["history", false]]);
assert.equal(keyValue(login({ password: secretValue })), secretValue); assert.equal(keyValue(apiKey("lyra")), secretValue); assert.equal(keyValue(make("key", { key: secretValue })), secretValue); assert.equal(keyValue(make("note")), "");

// keyApps: a login's `$apps`, an API key's `apps`, nothing else; anything malformed or secret shares with nobody.
assert.deepEqual(keyApps(login({}, "lyra, hivem1nd")), ["lyra", "hivem1nd"]); assert.deepEqual(keyApps(apiKey("lyra,hivem1nd")), ["lyra", "hivem1nd"]); assert.deepEqual(keyApps(apiKey("")), []);
for (const odd of ["Lyra", "ly ra", "lyra,lyra", "lyra,;", "1abc", "a", "x".repeat(41)]) { assert.deepEqual(keyApps(login({}, odd)), [], odd); }
const secretApps = login({}, "lyra"); get(secretApps, APPS_FIELD).secret = true; assert.deepEqual(keyApps(secretApps), []);
// A field of a login that merely carries the name `apps` is an ordinary field, and so is `$apps` on any other kind.
assert.deepEqual(keyApps(make("login", {}, [{ id: "apps", name: "apps", value: "lyra", secret: false }])), []);
for (const kind of ["key", "note", "card", "env", "doc", "custom"]) { const entry = make(kind, {}, [{ id: APPS_FIELD, name: "", value: "lyra", secret: false }, { id: "apps", name: "", value: "lyra", secret: false }]); assert.deepEqual(keyApps(entry), [], kind); }


// settleKey, rule 1: a username or a website makes a login; a blank one (spaces too) does not.
const settled = settleKey(apiKey("lyra", [{ id: "username", name: "", value: "alex", secret: false }]));
assert.equal(settled.kind, "login"); assert.equal(get(settled, "password").value, secretValue); assert.equal(get(settled, "password").secret, true); assert.equal(get(settled, "key"), undefined);
assert.equal(get(settled, APPS_FIELD).value, "lyra"); assert.equal(get(settled, APPS_FIELD).secret, false); assert.equal(get(settled, "apps"), undefined); assert.equal(new Set(ids(settled)).size, ids(settled).length);
const site = settleKey(make("key", { key: secretValue }, [{ id: "website", name: "", value: "https://synthetic.example", secret: false }]));
assert.equal(site.kind, "login"); assert.equal(get(site, "password").value, secretValue); assert.equal(get(site, APPS_FIELD), undefined);
// Rule 2: no username or website but apps: an API key, with the value in `key` and the apps in `apps`.
const toKey = settleKey(login({ username: "  ", website: "", password: secretValue }, "lyra,hivem1nd"));
assert.equal(toKey.kind, "apikey"); assert.equal(get(toKey, "key").value, secretValue); assert.equal(get(toKey, "key").secret, true); assert.equal(get(toKey, "password"), undefined);
assert.equal(get(toKey, "apps").value, "lyra,hivem1nd"); assert.equal(get(toKey, APPS_FIELD), undefined); assert.equal(get(toKey, "username"), undefined); assert.equal(get(toKey, "website"), undefined);
assert.equal(settleKey(make("key", { key: secretValue }, [{ id: "apps", name: "", value: "lyra", secret: false }])).kind, "apikey");
assert.equal(settleKey(make("key", { key: secretValue }, [{ id: APPS_FIELD, name: "", value: "lyra", secret: false }])).kind, "apikey");
// Rule 3: otherwise the kind it has.
const bare = settleKey(login({ password: secretValue }, "")); assert.equal(bare.kind, "login"); assert.equal(get(bare, APPS_FIELD), undefined); assert.equal(get(bare, "username").value, "");
const plain = settleKey(make("key", { key: secretValue, license: "L" }, [{ id: "username", name: "", value: "", secret: false }, { id: "apps", name: "", value: " , ", secret: false }]));
assert.equal(plain.kind, "key"); assert.deepEqual(ids(plain), ["key", "license"]);
const emptyKey = settleKey(apiKey("")); assert.equal(emptyKey.kind, "apikey"); assert.equal(get(emptyKey, "apps").value, "");
// An API key always has `key` and `apps`, even when the entry came in without them.
const rebuilt = settleKey(make("key", {}, [{ id: "apps", name: "", value: "lyra", secret: false }])); assert.equal(rebuilt.kind, "apikey"); assert.deepEqual(ids(rebuilt).sort(), ["apps", "key", "license"]);
// Everything that is not a field stays, and the input is never changed.
const rich = login({ username: "alex", password: secretValue }, "lyra"); rich.note = "synthetic note"; rich.totp = "GEZDGNBVGY3TQOJQ"; rich.recovery = [{ value: "r1", used: true }]; rich.favorite = true; rich.icon = "glyph:bot:#e5a06a";
rich.files = [{ id: "00000000-0000-4000-8000-000000000001", name: "a.txt", type: "text/plain", size: 1, chunks: ["00000000-0000-4000-8000-000000000002"] }]; get(rich, "username").value = "";
const before = structuredClone(rich), moved = settleKey(rich);
assert.deepEqual(rich, before); assert.equal(moved.kind, "apikey"); for (const name of ["id", "title", "note", "totp", "recovery", "favorite", "icon", "files", "updatedAt"]) assert.deepEqual(moved[name], rich[name], name);
// Settling twice is settling once, and an entry outside the family is returned as it is.
for (const entry of [moved, settled, toKey, site, plain, bare]) { assert.deepEqual(settleKey(settleKey(entry)), settleKey(entry)); }
const card = make("card", { number: "4" }); assert.deepEqual(settleKey(card), card); assert.notEqual(settleKey(card), card); assert.deepEqual(withKeyApps(card, ["lyra"]), card);

// The id a secret moves to may be taken: that field gets a fresh id, named by its old id when it has no name, and its value stays.
const taken = login({ password: secretValue }, "lyra", [{ id: "key", name: "", value: "other value", secret: false }]); get(taken, "username").value = "";
const clash = settleKey(taken); assert.equal(clash.kind, "apikey"); assert.equal(get(clash, "key").value, secretValue);
const lodged = clash.fields.find(field => field.value === "other value"); assert.notEqual(lodged.id, "key"); assert.equal(lodged.name, "key"); assert.equal(lodged.secret, false); assert.equal(new Set(ids(clash)).size, ids(clash).length);
const named = login({ password: secretValue }, "lyra", [{ id: "key", name: "Backup key", value: "other value", secret: true }]); get(named, "username").value = "";
assert.equal(settleKey(named).fields.find(field => field.value === "other value").name, "Backup key");
const emptyClash = login({ password: secretValue }, "lyra", [{ id: "key", name: "", value: "", secret: false }]); get(emptyClash, "username").value = ""; assert.deepEqual(ids(settleKey(emptyClash)).filter(id => id === "key"), ["key"]);
// The same going back: a field named `password` in an API key moves aside when the key becomes a login.
const back = settleKey(apiKey("lyra", [{ id: "password", name: "", value: "old password", secret: true }, { id: "username", name: "", value: "alex", secret: false }]));
assert.equal(back.kind, "login"); assert.equal(get(back, "password").value, secretValue); assert.equal(back.fields.some(field => field.value === "old password" && field.id !== "password"), true);
// An ordinary field called `apps` on a login that becomes an API key is kept, not taken for the apps; the same for a different letter case.
const imported = login({ password: secretValue }, "hivem1nd", [{ id: "apps", name: "Apps", value: "ordinary", secret: false }, { id: "Key", name: "", value: "cased", secret: false }]); get(imported, "username").value = "";
const fromImport = settleKey(imported); assert.equal(fromImport.kind, "apikey"); assert.equal(get(fromImport, "apps").value, "hivem1nd"); assert.equal(fromImport.fields.filter(field => field.value === "ordinary").length, 1); assert.equal(fromImport.fields.filter(field => field.value === "cased").length, 1);
assert.equal(new Set(ids(fromImport).map(id => id.toLowerCase())).size, ids(fromImport).length);
// A secret `$apps` is not the apps: it is kept as an ordinary field.
const hiddenApps = make("key", { key: secretValue }, [{ id: APPS_FIELD, name: "", value: "lyra", secret: true }]); const hidden = settleKey(hiddenApps); assert.equal(hidden.kind, "key"); assert.equal(hidden.fields.some(field => field.value === "lyra"), true);

// withKeyApps sets the apps, then settles.
const added = withKeyApps(make("key", { key: secretValue }), ["lyra", "lyra", "hivem1nd"]); assert.equal(added.kind, "apikey"); assert.equal(get(added, "apps").value, "lyra,hivem1nd"); assert.equal(get(added, "key").value, secretValue);
const shared = withKeyApps(login({ username: "alex", password: secretValue }), ["lyra"]); assert.equal(shared.kind, "login"); assert.equal(get(shared, APPS_FIELD).value, "lyra"); assert.deepEqual(keyApps(shared), ["lyra"]);
const none = withKeyApps(shared, []); assert.equal(none.kind, "login"); assert.equal(get(none, APPS_FIELD), undefined); assert.deepEqual(keyApps(none), []);
const lastOut = withKeyApps(apiKey("lyra"), []); assert.equal(lastOut.kind, "apikey"); assert.equal(get(lastOut, "apps").value, "");
const bareLogin = withKeyApps(login({ password: secretValue }), ["lyra"]); assert.equal(bareLogin.kind, "apikey"); assert.equal(get(bareLogin, "key").value, secretValue); assert.deepEqual(keyApps(bareLogin), ["lyra"]);
const input = apiKey("lyra"), copy = structuredClone(input); withKeyApps(input, ["hivem1nd"]); assert.deepEqual(input, copy);
// A key picked while it still has `$apps` of another time loses it.
const stale = withKeyApps(make("key", { key: secretValue }, [{ id: APPS_FIELD, name: "", value: "nova", secret: false }]), ["lyra"]); assert.equal(stale.kind, "apikey"); assert.equal(get(stale, APPS_FIELD), undefined); assert.deepEqual(keyApps(stale), ["lyra"]);

console.log(`Vault families: ${checks} checks passed.`);
