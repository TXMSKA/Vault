import "../../../test/guard.mjs";
import "./dom.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../../service/dist/service/src/vault.js";
import { onePassword } from "../../service/dist/service/src/onepassword.js";
import { formPane } from "../src/renderer/form.ts";
import { bridge, view } from "../src/renderer/ui.ts";
import { en as english, es as spanish } from "../src/renderer/i18n.ts";
import { KINDS, familyOf as storedFamily, keyApps, newEntry } from "vault-core";
import { present, stored, detailOf, appName } from "../dist/main/families.js";
import { createEntries } from "../dist/main/entries.js";
import { accepts } from "../dist/main/validate.js";
import { ALWAYS, CHIPS, FAMILIES, KIND_GLYPH, KIND_TINT, chipsFor, familyOf, plan, fieldTitle, ordered } from "../dist/renderer/kinds.js";
import { en, es } from "../dist/renderer/i18n.js";
import { counts } from "./units.test.mjs";

// The window families and the stored kinds: what the window is shown, what it sends back, and what is saved from it. Every value is synthetic.
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "doesNotMatch", "ok"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const STAMP = "2026-12-01T10:00:00.000Z", LATER = "2026-12-02T10:00:00.000Z";
const secretValue = "synthetic-secret-value-61c5", note = "synthetic note text", code = "GEZDGNBVGY3TQOJQ";
const file = (name = "a.pdf", type = "application/pdf") => ({ id: randomUUID(), name, type, size: 9, chunks: ["c1"] });
const entry = (kind, fields, extra = {}) => ({ ...newEntry(kind), kind, title: `Synthetic ${kind}`, updatedAt: STAMP, fields, ...extra });
const f = (id, value, secret = false, name = "") => ({ id, name, secret, value });
const samples = {
  login: entry("login", [f("username", "ana@example.com"), f("password", secretValue, true), f("website", "https://mail.example.com")], { note, totp: code }),
  loginApps: entry("login", [f("username", "ana@example.com"), f("password", secretValue, true), f("website", "https://mail.example.com"), f("$apps", "lyra,hivem1nd")]),
  key: entry("key", [f("key", secretValue, true), f("license", "LIC-1", true), f("passphrase", "phrase", true, "Passphrase")]),
  apikey: entry("apikey", [f("key", secretValue, true), f("apps", "lyra")], { note }),
  apikeyOwn: entry("apikey", [f("key", secretValue, true), f("apps", "lyra,some-app")]),
  card: entry("card", [f("bank", "Atlas Bank"), f("number", "4111 1111 1111 1111", true), f("expiry", "09/29"), f("securityCode", "123", true), f("holder", "Ana Ruiz"), f("pin", "0000", true)], { files: [file("scan.png", "image/png")] }),
  note: entry("note", [], { note }),
  doc: entry("doc", [], { note, files: [file("contract.pdf"), file("annex.txt", "text/plain")] }),
  custom: entry("custom", [f("a", "public", false, "Code"), f("b", secretValue, true, "Pin"), f("c", "", true, "Empty")], { note }),
  env: entry("env", [f("API_TOKEN", secretValue, true, "API_TOKEN"), f("DEBUG", "1", true, "DEBUG")]),
};
/** What the window sends for an entry it opened and did not change: every field by its stored id, a secret one without its value, the apps, the files. */
const unchanged = (view, extra = {}) => ({
  id: view.id, kind: view.kind, title: view.title, favorite: view.favorite, fields: view.fields.map(item => item.secret ? { id: item.id, name: item.name, secret: true } : { id: item.id, name: item.name, secret: false, value: item.value }),
  ...view.kind === "key" ? { apps: view.apps } : {}, ...view.kind !== "env" ? { files: view.files.map(item => item.id) } : {}, ...extra,
});
const same = a => ({ ...a, updatedAt: "" });
{
  const home = await mkdtemp(join(tmpdir(), "app-form-")), vault = new Vault(join(home, "store"), Date.now, 600000, () => {}, "https://example.invalid");
  const manager = { id: "vault-app", name: "Vault", kind: "cosmic", status: "granted", kinds: KINDS, permissions: [] };
  const service = { entries: { get: id => vault.get(manager, id), save: (item, version) => vault.save(manager, item, version) } };
  const entries = createEntries({ service: () => service }), field = (item, id) => item.fields.find(f => f.id === id);
  let sent, saved;
  view.state = () => ({ shortNotice: false });
  bridge.entryDiscard = async () => entries.discard();
  bridge.entrySave = payload => {
    sent = payload; check.ok(accepts("entrySave", payload));
    return entries.save(payload.entry, payload.expected);
  };
  async function edit(old, t = english) {
    await vault.save(manager, old, 0);
    const opened = await entries.open(old.id); check.ok(opened.ok);
    const pane = formPane({ t }, { entry: opened.entry, kind: opened.entry.kind, hooks: { saved(id) { saved = id; } } });
    const input = name => pane.root.all().find(el => el.attrs.name === name);
    const change = async (name, value) => { input(name).value = value; await input(name).fire("input"); };
    await change("title", old.title + " edited");
    return { input, change, root: pane.root, pane, async submit(ok = true) {
      sent = saved = undefined; await pane.root.fire("submit");
      if (!ok) { check.equal(sent, undefined); check.equal(saved, undefined); return; }
      check.equal(saved, old.id);
      return (await vault.get(manager, saved)).entry;
    } };
  }
  try {
    await vault.create(randomUUID());
    for (const sample of Object.values(samples)) {
      const old = { ...structuredClone(sample), note, totp: code };
      if (old.kind === "card") field(old, "expiry").value = "12/2029";
      if (old.kind === "custom") old.fields.push(f("undrawn", ""), f("one", "First\nSecond", false, "Label"), f("two", "Other", false, "Label"));
      for (const item of old.files) item.chunks = (await vault.putChunks(manager, [Buffer.alloc(item.size).toString("base64")])).ids;
      const back = await (await edit(old)).submit();
      check.deepEqual(same(back), same({ ...old, title: old.title + " edited" }), old.kind);
      for (const hidden of [secretValue, note, code]) check.equal(JSON.stringify(sent).includes(hidden), false);
    }
    {
      // Line breaks in a value that is not secret: the form shows them in a text area, a save that did not touch them returns the stored bytes, and an edit keeps them.
      const raw = "\tone\r\n\r\n  two\rthree\n", old = entry("login", [f("username", "ana\r\nruiz\n"), f("password", secretValue, true), f("own", raw, false, "Plain")]);
      let form = await edit(old); check.deepEqual([form.input("username").tag, form.input("username").value], ["textarea", "ana\nruiz\n"]); check.deepEqual([form.input("field-value").tag, form.input("field-value").value], ["textarea", "\tone\n\n  two\nthree\n"]);
      check.deepEqual(same(await form.submit()), same({ ...old, title: old.title + " edited" }), "untouched line breaks are stored as they were");
      const again = { ...structuredClone(old), id: randomUUID() }; form = await edit(again); await form.change("field-value", form.input("field-value").value + "four");
      const back = await form.submit(); check.equal(field(back, "own").value, "\tone\n\n  two\nthree\nfour"); check.equal(field(back, "username").value, "ana\r\nruiz\n");
    }
    {
      // The entry was deleted elsewhere while the form was open: what the person had shown and did not touch is created again as it was stored.
      const crlf = "one\r\ntwo\rthree\n", old = entry("key", [f("key", crlf, true), f("own", `${crlf}four`, true, "Own")], { note: `note\r\n${crlf}` }), form = await edit(old);
      bridge.entryReveal = ({ id, part }) => entries.reveal(id, part);
      for (const eye of form.root.all().filter(el => el.attrs["aria-label"] === english.reveal)) await eye.fire("click", { detail: 1 });
      const shown = () => [form.input("key"), form.input("field-value"), form.input("note")].every(input => input.value.endsWith("one\ntwo\nthree\n") || input.value.endsWith("three\nfour"));
      for (let n = 0; n < 500 && !shown(); n++) await new Promise(done => setTimeout(done, 10));
      check.equal(form.input("key").value, "one\ntwo\nthree\n");
      form.pane.removed(); sent = undefined; await form.root.fire("submit");
      check.deepEqual([sent.expected, sent.entry.fields.find(x => x.id === "key").value === crlf, sent.entry.fields.find(x => x.id === "own").value === `${crlf}four`, sent.entry.note === `note\r\n${crlf}`], [0, true, true, true], "a value created again changed its line breaks");
    }
    const items = [{ categoryUuid: "004", overview: { title: "Identity" }, details: { sections: [{ fields: [
      { id: "address", title: "Address", value: { address: { street: "First", city: "Second" } } }, { id: "otp", title: "OTP", value: { totp: code } },
    ] }] } }];
    const { entries: [imported] } = await onePassword({ entries: [{ name: "export.data" }], read: async () => Buffer.from(JSON.stringify({ accounts: [{ vaults: [{ items }] }] })) });
    check.equal(field(imported, "address").value, "First\nSecond"); check.ok(imported.totp);
    check.deepEqual(same(await (await edit(imported)).submit()), same({ ...imported, title: imported.title + " edited" }));

    const names = await edit(entry("custom", [f("one", "a", false, "First"), f("two", "b", false, "Second")]));
    await names.change("field-name", "second"); await names.submit(false); check.equal(document.activeElement, names.input("field-name"));
    await names.change("field-name", "First");
    await names.root.querySelectorAll(".nchip").find(el => el.children.includes(english.fieldLabel("other"))).fire("click");
    await document.activeElement.insert("FIRST"); await names.submit(false);
    const kept = await edit({ ...samples.login, id: randomUUID() });
    for (const name of ["totp", "note", "password"]) { await kept.change(name, "replacement"); await kept.change(name, ""); }
    const unmodified = await kept.submit();
    check.equal(unmodified.note === note && unmodified.totp === code && field(unmodified, "password").value === secretValue, true);
    const login = await edit({ ...samples.login, id: randomUUID() });
    await login.change("website", "   ");
    for (const name of ["totp", "note"]) await login.input(name).closest(".nrow").querySelectorAll("button").at(-1).fire("click");
    const back = await login.submit(); check.equal(field(back, "website"), undefined); check.equal(back.note, ""); check.equal(back.totp, "");

    for (const [keys, result] of [["427", "04/27"], ["12/2029", "12/29"], ["2029-12", "12/29"], ["1229", "12/29"]]) {
      const card = await edit({ ...newEntry("card"), title: "Expiry" });
      for (const key of keys === "427" ? keys : [keys]) await card.input("expiry").insert(key);
      for (const key of "weißa") await card.input("holder").insert(key);
      const reopened = await card.submit(); check.equal(field(reopened, "expiry").value, result); check.equal(field(reopened, "holder").value, "WEISSA");
    }
    const paste = await edit(entry("card", [f("pin", "0000", true)]));
    for (const [id, length] of [["number", 20], ["securityCode", 5], ["pin", 13]]) await paste.input(id).insert("0".repeat(length));
    await paste.submit(false);
    for (const id of ["number", "securityCode", "pin"]) check.equal(paste.input(id).closest(".nrow").querySelector(".nerr").textContent, english.badValue(id));
    for (const t of [english, spanish]) {
      const limit = await edit({ ...samples.login, id: randomUUID(), fields: [...samples.login.fields, f("own", "x", false, "Label")] }, t);
      for (const [id, max] of [["title", 500], ["field-name", 100], ["field-value", 32000], ["password", 32000], ["note", 32000], ["totp", 8192]]) {
        await limit.change(id, "a".repeat(max + 1)); await limit.submit(false);
        check.equal(document.activeElement, limit.input(id)); check.equal(limit.input(id).getAttribute("aria-invalid"), "true");
        check.equal(limit.input(id).closest(".nrow").querySelector(".nerr").textContent, t === english ? `${max} characters max` : `Máximo ${max} caracteres`);
        await limit.change(id, "a".repeat(max));
      }
      check.equal((await limit.submit()).title.length, 500);
    }
    const full = await edit(entry("card", Array.from({ length: 100 }, (_, at) => f(`extra${at}`, ""))));
    await full.change("holder", "Name"); await full.submit(false);
    check.equal(full.input("holder").closest(".nrow").querySelector(".nerr").textContent, english.maxFields(100));
    await full.change("holder", ""); check.equal((await full.submit()).fields.length, 100);
    const apps = await edit(entry("apikey", [f("key", secretValue, true), f("apps", Array.from({ length: 20 }, (_, at) => `app-${at}`).join(","))]));
    const toggle = apps.root.querySelector(".napp");
    await toggle.fire("click"); await apps.submit(false);
    check.equal(toggle.closest(".nrow").querySelector(".nerr").textContent, english.maxApps(20));
    await toggle.fire("click"); check.equal(keyApps(await apps.submit()).length, 20);
  } finally { entries.forget(); vault.memory.lock(); await rm(home, { recursive: true, force: true }); }
}
{
  // ---- the family of every stored kind, in the window and in the service --------------------------------------------------------------------------
  check.deepEqual(KINDS.map(kind => [kind, storedFamily(kind), familyOf(kind)]), [["login", "key", "key"], ["card", "card", "card"], ["doc", "note", "note"], ["note", "note", "note"], ["key", "key", "key"], ["custom", "note", "note"], ["env", "env", "env"], ["apikey", "key", "key"], ["ssh", "ssh", "ssh"], ["signing", "signing", "signing"]]);
  check.deepEqual([...FAMILIES], ["key", "card", "note", "env", "ssh", "signing"]); check.deepEqual(Object.keys(KIND_GLYPH), [...FAMILIES]); check.deepEqual(Object.keys(KIND_TINT), [...FAMILIES]);

  // ---- present and stored: each of the stored samples goes to the window and comes back with nothing lost -------------------------------------
  for (const [name, old] of Object.entries(samples)) {
    const { view, summary } = present(old, 4);
    check.equal(JSON.stringify([view, summary]).includes(secretValue), false, `${name}: no secret value reaches the window`);
    check.equal(view.fields.some(item => item.id === "$apps" || item.id === "apps" && old.kind === "apikey"), false, `${name}: the field of the apps is not a field of the window`);
    check.deepEqual([view.kind, summary.kind, summary.version, view.main], [storedFamily(old.kind), storedFamily(old.kind), 4, old.kind === "login" ? "password" : "key"], name);
    check.deepEqual(view.apps, keyApps(old), name);
    const back = stored(unchanged(view), old, LATER, old.files);
    check.deepEqual(same(back), same(old), `${name} comes back as it was`);
    check.equal(back.updatedAt, LATER); check.notEqual(back.recovery, old.recovery); check.notEqual(back.files, old.files);
    // Nothing the window never held is sent: no secret value, no note, no code key.
    const sent = JSON.stringify(unchanged(view)); for (const hidden of [secretValue, note, code]) check.equal(sent.includes(hidden), false, `${name}: hidden values are not sent`);
  }
  // A note the window did not mention, the code key, the recovery codes and the icon stay.
  { const old = { ...samples.login, recovery: [{ value: "recovery-1", used: false }], icon: "glyph:mail:#83aee6" }, back = stored(unchanged(present(old, 1).view), old, LATER);
    check.deepEqual([back.note, back.totp, back.recovery, back.icon], [note, code, old.recovery, old.icon]);
    check.deepEqual([stored({ ...unchanged(present(old, 1).view), note: "", totp: "" }, old, LATER).note, stored({ ...unchanged(present(old, 1).view), totp: "" }, old, LATER).totp], ["", ""]); }

  // ---- what the row of the list says ---------------------------------------------------------------------------------------------------------------
  check.deepEqual([detailOf(samples.login), detailOf(entry("login", [f("website", "https://mail.example.com/x"), f("password", "x", true)])), detailOf(samples.apikey), detailOf(samples.apikeyOwn), detailOf(entry("apikey", [f("key", "x", true), f("apps", "hivem1nd")])), detailOf(samples.key), detailOf(entry("login", [f("password", "x", true)]))],
    ["ana@example.com", "mail.example.com", "Lyra", "Lyra, some-app", "ONEM1ND", "", ""]);
  check.deepEqual([appName("lyra"), appName("hivem1nd"), appName("other")], ["Lyra", "ONEM1ND", "other"]);
  check.deepEqual([detailOf(samples.card), detailOf(samples.note), detailOf(samples.doc), detailOf(entry("doc", [], { files: [file("README", "text/plain")] })), detailOf(samples.env), detailOf(entry("env", [])), detailOf(entry("note", [], { files: [file("a.pdf"), file("b.pdf"), file("c.pdf")] }))], ["Atlas Bank", "", "2", "", "2", "", "3"]);
  check.deepEqual([present(samples.env, 1).summary.count, present(samples.doc, 1).summary.count, present(samples.note, 1).summary.count, present(samples.card, 1).summary.count, present(samples.custom, 1).summary.count], [2, 2, 0, 0, 0]);

  // ---- a Key moves between a login, a key and an API key without the window ever holding its value -----------------------------------------------
  {
    const old = samples.apikey, view = present(old, 1).view;
    // Giving it a username makes it a login: the same value under `password`, and the apps in `$apps`.
    const login = stored({ ...unchanged(view), fields: [{ id: "key", name: "", secret: true }, { id: "username", name: "", secret: false, value: "ana" }] }, old, LATER);
    check.deepEqual([login.kind, login.fields.map(item => [item.id, item.value, item.secret])], ["login", [["password", secretValue, true], ["username", "ana", false], ["$apps", "lyra", false]]]);
    check.equal(JSON.stringify(unchanged(view)).includes(secretValue), false);
    // Taking the username away, with the apps still there, makes it an API key again with the same value.
    const view2 = present(login, 2).view; check.deepEqual([view2.main, view2.apps, view2.fields.map(item => item.id)], ["password", ["lyra"], ["password", "username"]]);
    const back = stored({ ...unchanged(view2), fields: [{ id: "password", name: "", secret: true }] }, login, LATER);
    check.deepEqual([back.kind, back.fields.map(item => [item.id, item.value, item.secret])], ["apikey", [["key", secretValue, true], ["apps", "lyra", false]]]);
    // A new Key starts as a `key`: a site makes it a login, apps without a site an API key, neither leaves a key.
    const input = { id: randomUUID(), kind: "key", title: "T", favorite: false, fields: [{ id: "key", name: "", secret: true, value: "v1" }] };
    check.deepEqual([stored(input, undefined, LATER).kind, stored({ ...input, apps: ["lyra"] }, undefined, LATER).kind, stored({ ...input, fields: [...input.fields, { id: "website", name: "", secret: false, value: "https://x.example" }] }, undefined, LATER).kind, stored({ ...input, fields: [...input.fields, { id: "website", name: "", secret: false, value: "" }] }, undefined, LATER).kind], ["key", "apikey", "login", "key"]);
    // A website given and then taken away, with the apps given to Lyra: an API key with the value it had.
    const site = stored({ ...input, fields: [...input.fields, { id: "website", name: "", secret: false, value: "https://x.example" }] }, undefined, LATER), sv = present(site, 1).view;
    const given = stored({ ...unchanged(sv), fields: [{ id: "password", name: "", secret: true }], apps: ["lyra"] }, site, LATER);
    check.deepEqual([sv.main, given.kind, given.fields.map(item => [item.id, item.value])], ["password", "apikey", [["key", "v1"], ["apps", "lyra"]]]);
    // A Key with no secret may be saved.
    const empty = stored({ ...input, fields: [{ id: "key", name: "", secret: true, value: "" }] }, undefined, LATER); check.deepEqual([empty.kind, empty.fields.map(item => [item.id, item.value])], ["key", [["key", ""]]]);
  }

  // ---- the apps: kept, added, removed; an app this window does not know is kept ---------------------------------------------------------------------
  {
    const view = present(samples.loginApps, 1).view, apps = input => keyApps(stored(input, samples.loginApps, LATER));
    check.deepEqual(view.apps, ["lyra", "hivem1nd"]);
    check.deepEqual([apps(unchanged(view)), apps({ ...unchanged(view), apps: ["lyra"] }), apps({ ...unchanged(view), apps: [] }), apps({ ...unchanged(view), apps: ["hivem1nd", "lyra", "some-app"] })], [["lyra", "hivem1nd"], ["lyra"], [], ["hivem1nd", "lyra", "some-app"]]);
    const left = { ...unchanged(view), apps: undefined }; delete left.apps; check.deepEqual(apps(left), ["lyra", "hivem1nd"], "left out, the apps stay");
    check.equal(stored({ ...unchanged(view), apps: [] }, samples.loginApps, LATER).fields.some(item => item.id === "$apps"), false, "a login with no app has no field of apps");
    const own = present(samples.apikeyOwn, 1).view; check.deepEqual(own.apps, ["lyra", "some-app"]);
    check.deepEqual(keyApps(stored(unchanged(own), samples.apikeyOwn, LATER)), ["lyra", "some-app"]);
    check.deepEqual(keyApps(stored({ ...unchanged(own), apps: ["some-app"] }, samples.apikeyOwn, LATER)), ["some-app"]);
    const removed = stored({ ...unchanged(own), apps: [] }, samples.apikeyOwn, LATER); check.deepEqual([removed.kind, keyApps(removed), removed.fields.find(item => item.id === "key").value], ["apikey", [], secretValue]);
    // Only the list of apps shares a Key: a field the window sends under the id of the apps is an ordinary field and shares with nobody.
    const plainLogin = entry("login", [f("username", "ana"), f("password", secretValue, true), f("apps", "lyra", false, "Apps")]);
    check.deepEqual([keyApps(plainLogin), present(plainLogin, 1).view.apps, present(plainLogin, 1).view.fields.map(item => item.id)], [[], [], ["username", "password", "apps"]]);
    const plainBack = stored(unchanged(present(plainLogin, 1).view), plainLogin, LATER); check.deepEqual([plainBack.kind, keyApps(plainBack), plainBack.fields.map(item => item.id)], ["login", [], ["username", "password", "apps"]]);
    const hostile = (kind, id) => stored({ id: randomUUID(), kind: "key", title: "T", favorite: false, fields: [{ id: "key", name: "", secret: true, value: "v" }, { id, name: "", secret: false, value: "hacked-app" }] }, kind, LATER);
    for (const [old, id] of [[undefined, "$apps"], [undefined, "apps"], [samples.apikey, "$apps"], [samples.apikey, "apps"], [samples.login, "$apps"], [samples.key, "apps"]]) {
      const out = hostile(old, id); check.deepEqual(keyApps(out), old ? keyApps(old) : [], `${id}: sharing is the window's list of apps, never a field`);
      check.equal(out.fields.some(item => item.value === "hacked-app"), true, "the field is not lost");
    }
  }

  // ---- a field the window left out is gone, one it sent stays ---------------------------------------------------------------------------------------
  {
    const old = samples.card, view = present(old, 1).view, input = unchanged(view);
    const out = stored({ ...input, fields: input.fields.filter(item => item.id !== "bank" && item.id !== "pin") }, old, LATER);
    check.deepEqual(out.fields.map(item => item.id), ["number", "expiry", "securityCode", "holder"]);
    check.deepEqual(stored({ ...input, fields: [...input.fields, { id: "extra", name: "Extra", secret: false, value: "x" }] }, old, LATER).fields.map(item => item.id).slice(-1), ["extra"]);
    check.equal(stored({ ...input, fields: input.fields.map(item => item.id === "number" ? { ...item, value: "5555" } : item) }, old, LATER).fields.find(item => item.id === "number").value, "5555");
    const env = stored({ ...unchanged(present(samples.env, 1).view), fields: [{ id: "DEBUG", name: "DEBUG", secret: true }] }, samples.env, LATER); check.deepEqual(env.fields.map(item => [item.id, item.value]), [["DEBUG", "1"]]);
    const login = stored({ ...unchanged(present(samples.login, 1).view), fields: [{ id: "password", name: "", secret: true }, { id: "username", name: "", secret: false, value: "" }, { id: "website", name: "", secret: false, value: "" }] }, samples.login, LATER);
    check.deepEqual([login.kind, login.fields.map(item => item.id)], ["login", ["password", "username", "website"]]);
    const dropped = stored({ ...unchanged(present(samples.login, 1).view), fields: [{ id: "password", name: "", secret: true }] }, samples.login, LATER); check.deepEqual([dropped.kind, dropped.fields.map(item => item.id)], ["login", ["password"]]);
  }

  // ---- notes: a note that gains files is a document, one that has none stays a note ------------------------------------------------------------------
  {
    const n = input => ({ id: randomUUID(), kind: "note", title: "T", favorite: false, fields: [], ...input }), kinds = [samples.note, samples.doc, samples.custom].map(old => old.kind);
    check.deepEqual([stored(n({}), undefined, LATER).kind, stored(n({}), undefined, LATER, [file()]).kind], ["note", "doc"]);
    check.deepEqual([stored(n({}), samples.note, LATER, []).kind, stored(n({}), samples.note, LATER, [file()]).kind, stored(n({}), samples.doc, LATER, []).kind, stored(n({}), samples.doc, LATER).kind, stored(n({}), samples.custom, LATER, [file()]).kind, stored(n({}), samples.custom, LATER, []).kind], ["note", "doc", "doc", "doc", "custom", "custom"]);
    check.deepEqual(kinds, ["note", "doc", "custom"]);
    check.deepEqual([stored({ id: randomUUID(), kind: "card", title: "T", favorite: false, fields: [] }, undefined, LATER).kind, stored({ id: randomUUID(), kind: "env", title: "T", favorite: false, fields: [] }, undefined, LATER).kind], ["card", "env"]);
  }

  // ---- files on a Key, a card and a note, never on an environment ---------------------------------------------------------------------------------
  {
    const rows = new Map(), chunks = new Map(), client = { entries: {
      get: async id => { const row = rows.get(id); if (!row) throw { code: "not_found" }; return structuredClone(row); },
      save: async (entry, expected) => { rows.set(entry.id, { entry: structuredClone(entry), version: expected + 1 }); return { version: expected + 1 }; },
      remove: async id => { rows.delete(id); return { ok: true }; },
    }, chunks: { put: async data => ({ ids: data.map(value => { const id = randomUUID(); chunks.set(id, value); return id; }) }), remove: async ids => { for (const id of ids) chunks.delete(id); return { ok: true }; }, get: async () => ({ data: [] }) } };
    const { writeFile, mkdtemp, rm } = await import("node:fs/promises"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
    const folder = await mkdtemp(join(tmpdir(), "app-families-")), source = join(folder, "synthetic.pdf"); await writeFile(source, "synthetic bytes");
    try {
      const entries = createEntries({ service: () => client, clipboard: { copy: async () => {} }, openUrl: async () => {} });
      for (const kind of ["key", "card", "note"]) {
        const attached = await entries.attach(source), id = randomUUID();
        check.deepEqual(await entries.save({ id, kind, title: kind, favorite: false, fields: [], files: [attached.file.id] }, 0), { ok: true, version: 1 }, kind);
        check.deepEqual([rows.get(id).entry.files.map(item => item.name), rows.get(id).entry.kind], [["synthetic.pdf"], kind === "key" ? "key" : kind === "card" ? "card" : "doc"], kind);
        // Taking the file away: the window sends the list without it.
        check.deepEqual(await entries.save({ id, kind, title: kind, favorite: false, fields: [], files: [] }, 1), { ok: true, version: 2 }, kind); check.deepEqual(rows.get(id).entry.files, []);
      }
      const attached = await entries.attach(source); check.deepEqual(await entries.save({ id: randomUUID(), kind: "env", title: "With a file", favorite: false, fields: [], files: [attached.file.id] }, 0), { ok: true, version: 1 });
      check.deepEqual(await entries.save({ id: randomUUID(), kind: "env", title: "e", favorite: false, fields: [{ id: "A", name: "A", secret: true, value: "1" }] }, 0), { ok: true, version: 1 });
      // A note that gains a file is a document in the service; a Key saved as it was keeps its stored kind.
      const noteId = randomUUID(); await entries.save({ id: noteId, kind: "note", title: "n", favorite: false, fields: [], note: "text" }, 0); check.equal(rows.get(noteId).entry.kind, "note");
      const second = await entries.attach(source); await entries.save({ id: noteId, kind: "note", title: "n", favorite: false, fields: [], files: [second.file.id] }, 1); check.deepEqual([rows.get(noteId).entry.kind, rows.get(noteId).entry.note, rows.get(noteId).entry.files.length], ["doc", "text", 1]);
      // The family of the open entry may not change: a login saved as a card is refused.
      const loginRow = samples.login; rows.set(loginRow.id, { entry: structuredClone(loginRow), version: 1 });
      check.deepEqual(await entries.save({ ...unchanged(present(loginRow, 1).view), kind: "card" }, 1), { ok: false, code: "invalid" });
      check.deepEqual(await entries.save(unchanged(present(loginRow, 1).view), 1), { ok: true, version: 2 }); check.deepEqual(same(rows.get(loginRow.id).entry), same({ ...loginRow, updatedAt: "" }));
      // Deleting an entry with files still offers no Undo; one without does.
      check.deepEqual(await entries.remove(noteId, 2), { ok: true, undo: false });
      // Nor does a signing key: what the window reads of it has no private half to put back.
      const signingId = randomUUID(); rows.set(signingId, { entry: { ...structuredClone(loginRow), id: signingId, kind: "signing", fields: [], files: [] }, version: 1 });
      check.deepEqual(await entries.remove(signingId, 1), { ok: true, undo: false });
      entries.forget();
    } finally { await rm(folder, { recursive: true, force: true }); }
  }

  // ---- what the bridge accepts from the window: five kinds, the apps of a Key ---------------------------------------------------------------------
  {
    const base = { id: randomUUID(), title: "T", favorite: false, fields: [] };
    // A signing key is never made by the window: only an edit of a stored one, which carries no fields, no files and no code key.
    for (const kind of FAMILIES) check.equal(accepts("entrySave", { entry: { ...base, kind, ...kind === "ssh" ? { ssh: {} } : {} }, expected: 0 }), kind !== "signing", kind);
    for (const kind of KINDS) check.equal(accepts("entrySave", { entry: { ...base, kind, ...kind === "ssh" ? { ssh: {} } : {} }, expected: 0 }), FAMILIES.includes(kind) && kind !== "signing", kind);
    check.equal(accepts("entrySave", { entry: { ...base, kind: "signing", note: "n" }, expected: 3 }), true);
    for (const extra of [{ fields: [{ id: "publicKey", name: "", secret: false, value: "x" }] }, { files: [] }, { totp: "" }]) check.equal(accepts("entrySave", { entry: { ...base, kind: "signing", ...extra }, expected: 3 }), false);
    check.equal(accepts("entrySave", { entry: { ...base, kind: "key", apps: ["lyra", "some-app"] }, expected: 0 }), true);
    check.equal(accepts("entrySave", { entry: { ...base, kind: "card", apps: [] }, expected: 0 }), false);
  }

  // ---- the chips, in the order of the family, and the rows a form starts with -----------------------------------------------------------------------
  {
    const view = (kind, extra) => ({ id: randomUUID(), kind, title: "T", favorite: false, version: 1, updatedAt: STAMP, fields: [], main: "key", apps: [], note: { filled: false }, totp: false, files: [], icon: null, ...extra });
    const fv = (id, filled = true, over = {}) => ({ id, name: "", secret: false, filled, short: false, value: filled ? "x" : "", ...over });
    const have = slots => new Set(slots.flatMap(slot => slot.row === "known" ? [slot.id] : slot.row === "own" || slot.row === "main" || slot.row === "pair" || slot.row === "text" ? [] : [slot.row]));
    const chips = (family, entryView) => chipsFor(family, have(plan(family, entryView)));
    check.deepEqual(Object.fromEntries(FAMILIES.map(family => [family, CHIPS[family]])), { key: ["username", "website", "totp", "apps", "file", "note", "other"], card: ["bank", "pin", "file", "note", "other"], note: ["file", "other"], env: ["value", "file"], ssh: ["totp", "note", "other"], signing: ["note"] });
    check.deepEqual([...ALWAYS].sort(), ["file", "other", "value"]);
    // New: Key has a username, the main secret and a website; its chips are what is left. Card, note and environment start with their own rows.
    check.deepEqual(plan("key"), [{ row: "known", id: "username" }, { row: "main", id: "key" }, { row: "known", id: "website" }]);
    check.deepEqual(chips("key"), ["totp", "apps", "file", "note", "other"]);
    check.deepEqual(plan("card"), [{ row: "known", id: "holder" }, { row: "known", id: "number" }, { row: "pair" }]); check.deepEqual(chips("card"), ["bank", "pin", "file", "note", "other"]);
    check.deepEqual(plan("note"), [{ row: "text" }]); check.deepEqual(chips("note"), ["file", "other"]);
    check.deepEqual(plan("env"), [{ row: "own" }]); check.deepEqual(chips("env"), ["value", "file"]);
    check.deepEqual(plan("env", view("env", { fields: [fv("A", true, { secret: true })], files: [{ id: "f1", name: "a.json", type: "application/json", size: 1 }] })), [{ row: "own", id: "A" }, { row: "file", id: "f1" }]);
    // Edit: an empty username or website is a chip, not a row; the apps, the code key and the note are rows only when the entry has them.
    const apikey = view("key", { main: "key", fields: [fv("key", true, { secret: true })], apps: ["lyra"] });
    check.deepEqual(plan("key", apikey), [{ row: "main", id: "key" }, { row: "apps" }]); check.deepEqual(chips("key", apikey), ["username", "website", "totp", "file", "note", "other"]);
    const login = view("key", { main: "password", fields: [fv("username"), fv("password", true, { secret: true }), fv("website", false), fv("bank", true, { name: "Bank" }), fv("zzz", false, { name: "Nothing" }), fv("empty", false)], totp: true, note: { filled: true }, files: [{ id: "f1", name: "a.pdf", type: "application/pdf", size: 1 }] });
    check.deepEqual(plan("key", login), [{ row: "known", id: "username" }, { row: "main", id: "password" }, { row: "totp" }, { row: "own", id: "bank" }, { row: "own", id: "zzz" }, { row: "file", id: "f1" }, { row: "note" }]);
    check.deepEqual(chips("key", login), ["website", "apps", "file", "other"]);
    const card = view("card", { fields: [fv("number", true, { secret: true }), fv("holder"), fv("pin", true, { secret: true }), fv("securityCode", true, { secret: true }), fv("licence", true, { name: "Licence" })] });
    check.deepEqual(plan("card", card), [{ row: "known", id: "holder" }, { row: "known", id: "number" }, { row: "pair" }, { row: "known", id: "pin" }, { row: "own", id: "licence" }]); check.deepEqual(chips("card", card), ["bank", "file", "note", "other"]);
    const note = view("note", { fields: [fv("b", true, { name: "B" }), fv("a", true, { name: "A" })], files: [{ id: "f1", name: "a", type: "", size: 1 }, { id: "f2", name: "b", type: "", size: 1 }] });
    check.deepEqual(plan("note", note), [{ row: "text" }, { row: "file", id: "f1" }, { row: "file", id: "f2" }, { row: "own", id: "b" }, { row: "own", id: "a" }]);
    const env = view("env", { fields: [fv("B", true, { secret: true }), fv("A", false, { secret: true })] }); check.deepEqual(plan("env", env), [{ row: "own", id: "B" }, { row: "own", id: "A" }]); check.deepEqual(plan("env", view("env")), []);
    // The chip of a row that is taken away comes back in its place, and the chips of File, Other and Value never leave.
    check.deepEqual(chipsFor("key", new Set(["username", "website", "totp", "apps", "note", "file", "other"])), ["file", "other"]); check.deepEqual(chipsFor("key", new Set()), CHIPS.key);
    // Known fields come first in the reading view, in the order of the family; labels say what the Key's main secret is whichever id it has.
    const reading = view("key", { main: "password", fields: [fv("website"), fv("zzz", true, { name: "Mine" }), fv("password", true, { secret: true }), fv("username")] });
    check.deepEqual(ordered(reading).map(item => item.id), ["username", "password", "website", "zzz"]);
    check.deepEqual(ordered(view("card", { fields: [fv("pin"), fv("zzz"), fv("number"), fv("holder")] })).map(item => item.id), ["holder", "number", "pin", "zzz"]);
    check.deepEqual(reading.fields.map(item => fieldTitle(en, reading, item)), ["Website", "Mine", "Password or key", "Username"]); check.deepEqual(reading.fields.map(item => fieldTitle(es, reading, item)), ["Sitio web", "Mine", "Clave", "Usuario"]);
    check.deepEqual([fieldTitle(en, { kind: "key" }, { id: "key", name: "" }), fieldTitle(en, { kind: "key" }, { id: "password", name: "" }), fieldTitle(en, { kind: "note" }, { id: "password", name: "" })], ["Password or key", "Password or key", "password"]);
  }
}
