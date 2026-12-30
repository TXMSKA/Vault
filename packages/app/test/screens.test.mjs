import "../../../test/guard.mjs";
import "./dom.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { newEntry } from "vault-core";
import { Vault } from "../../service/src/vault.ts";
import { toView } from "../src/main/prompts.ts";
import { accountSection } from "../src/renderer/account.ts";
import { eraseConfirmation } from "../src/renderer/erase.ts";
import { en, es } from "../src/renderer/i18n.ts";
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
import { request } from "../src/renderer/requests.ts";
import { bridge, view } from "../src/renderer/ui.ts";
import { counts } from "./units.test.mjs";

const check = value => { counts.checks++; assert.ok(value); };
const turn = () => new Promise(resolve => setImmediate(resolve));
const clock = Date.now, interval = globalThis.setInterval, clean = [];
view.leave = fn => clean.push(fn);
const context = { t: en, state: { language: "en", waiting: 1, hello: false, requestWindow: false } };
try {
  let now = clock(), reads = 0, entries = 1;
  Date.now = () => now;
  bridge.erasePreview = async () => ({ ok: true, preview: {
    entries, hello: false, apps: [], cosmic: { sync: false, signedIn: false }, local: { isDefault: true },
    word: "DELETE", expiresAt: now + 300000, challenge: String(++reads),
  } });
  const calls = [];
  bridge.eraseStart = async input => { calls.push(input); return { ok: false, code: "erase_changed" }; };
  const page = eraseConfirmation(context, "settings"); page.isConnected = true; await turn();
  const form = page.querySelector("form"), word = form.all().find(x => x.attrs.name === "erase-word"), submit = form.all().find(x => x.attrs.type === "submit");
  check(submit.disabled);
  now += 301000;
  await word.insert("DE"); await word.insert("LETE"); await turn();
  check(!submit.disabled && reads === 2 && word.value === "DELETE" && !calls.length);
  now += 301000;
  await form.fire("submit"); await turn();
  check(calls.length === 1 && calls[0].challenge === "3" && calls[0].word === "DELETE");
  entries++; now += 301000;
  await word.insert("DELETE"); await turn();
  check(submit.disabled && word.value === "" && form.all().some(node => node.children.includes(en.eraseChanged)));
  check(form.all().some(node => node.children.includes(en.eraseEntries(entries))));
  await word.insert("DELETE"); entries++; now += 301000;
  await form.fire("submit"); await turn();
  check(calls.length === 1 && word.value === "" && submit.disabled);
  Date.now = clock;

  let refresh, missing = false;
  globalThis.setInterval = (fn, delay) => { check(delay === 15000); refresh = fn; };
  bridge.accountStatus = async () => ({ ok: true, account: { signedIn: false, sync: false, problem: null } });
  bridge.localStatus = async () => ({ ok: true, local: { isDefault: false, path: "QA", state: missing ? "missing" : "ready", problem: missing ? "local_missing" : null } });
  bridge.localChange = async () => ({ ok: false, code: "local_missing" });
  const section = accountSection(context);
  globalThis.setInterval = interval;
  const warning = () => section.all().some(x => x.attrs["data-state"] === "local_missing");
  await turn(); check(!warning()); missing = true;
  await section.all().find(x => x.attrs["data-account-control"] === "local").fire("click"); await turn();
  check(warning()); missing = false; refresh(); await turn(); check(!warning());
  // A rejected destination can leave the current folder ready throughout.
  await section.all().find(x => x.attrs["data-account-control"] === "local").fire("click"); await turn();
  check(warning()); refresh(); await turn(); check(!warning());

  const privateValue = randomUUID();
  const entriesForPick = Array.from({ length: 8 }, (_, i) => {
    const entry = newEntry("apikey"); entry.title = i < 4 ? "Shared title" : "Café " + i;
    entry.fields.find(f => f.id === "key").value = privateValue;
    entry.fields.push({ id: "username", name: "", value: i ? privateValue : "user", secret: i !== 0 },
      { id: "website", name: "", value: "https://example.invalid/" + privateValue, secret: i > 1 });
    return { entry };
  });
  const vault = Object.create(Vault.prototype); vault.rows = async () => entriesForPick;
  const options = await vault.pickOptions("fixture");
  check(!JSON.stringify(options).includes(privateValue));
  const prompt = toView({ kind: "pick", id: randomUUID(), app: { id: "fixture", name: "QA" }, expiresAt: new Date(clock() + 60000).toISOString() }, undefined, options);
  for (const t of [en, es]) {
    const dialog = request({ ...context, t }, prompt); clean.push(() => dialog.dispose());
    const rows = () => dialog.root.all().filter(x => x.attrs.name === "pick");
    const names = new Set();
    for (const [i, detail] of ["user", "example.invalid", t.kindName("apikey"), t.kindName("apikey") + " (2)"].entries()) {
      const row = rows().find(r => r.value === entriesForPick[i].entry.id), label = row.attrs["aria-label"];
      check(row.parentElement.querySelector(".rsub").children.includes(detail));
      check(label.includes("Shared title") && label.includes(detail)); names.add(label);
    }
    check(names.size === 4 && dialog.root.querySelectorAll(".rsub").length === 4);
    await dialog.root.all().find(x => x.attrs.name === "search").insert("cafe"); check(rows().length === 4);
  }
} finally {
  Date.now = clock; globalThis.setInterval = interval;
  for (const fn of clean) fn();
}
