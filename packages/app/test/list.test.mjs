import "../../../test/guard.mjs";
import "./dom.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KINDS, newEntry } from "vault-core";
import { Vault } from "../../service/src/vault.ts";
import { createEntries } from "../src/main/entries.ts";
import { accepts } from "../src/main/validate.ts";
import { en, es } from "../src/renderer/i18n.ts";
import { listScreen } from "../src/renderer/list.ts";
import { session, resetSession } from "../src/renderer/session.ts";
import { bridge, view } from "../src/renderer/ui.ts";

export const counts = { checks: 0 };
const check = (ok, message) => { counts.checks++; assert.ok(ok, message); };
const manager = { id: "vault-app", name: "Vault", kind: "cosmic", status: "granted", kinds: [...KINDS], permissions: [] };
const home = await mkdtemp(join(tmpdir(), "service-list-"));
const vault = new Vault(join(home, "store"), Date.now, 600000, () => {}, "https://example.invalid");
const service = { entries: { get: id => vault.get(manager, id), list: () => vault.list(manager), save: (entry, version) => vault.save(manager, entry, version) } };
const app = createEntries({ service: () => service });
let focus, pending, saved, sent, discarded = 0;
async function idle() {
  while (pending) { const work = pending; pending = undefined; await work; await new Promise(resolve => setImmediate(resolve)); }
}
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.assign(window, { innerWidth: 960, innerHeight: 720, addEventListener(k, fn) { if (k === "focus") focus = fn; }, removeEventListener() {}, setInterval() {} });
view.state = () => ({ tour: false });
Object.assign(bridge, {
  entries: () => pending = app.list(),
  entryOpen: ({ id }) => pending = app.open(id),
  entryReveal: ({ id, part }) => pending = app.reveal(id, part),
  entryFavorite: ({ id, favorite }) => pending = app.favorite(id, favorite),
  entrySave: async input => { check(accepts("entrySave", input), "Valid form submission"); sent = input; return saved = await app.save(input.entry, input.expected); },
  entryDiscard: async () => { discarded++; return app.discard(); },
});
try {
  await vault.create(randomUUID());
  for (const scenario of ["deleted", "already pinned", "newer edit", "direct pin"]) {
    const note = newEntry("note"), clean = [], t = scenario === "deleted" ? es : en;
    note.title = "Title"; note.fields = [{ id: "data", name: "Data", value: "initial", secret: false }];
    if (scenario === "deleted") note.fields.push({ id: "shown", name: "Shown", value: randomUUID(), secret: true });
    await vault.save(manager, note, 0);
    view.leave = fn => clean.push(fn);
    Object.assign(session, { selected: note.id, mode: "edit", detailOpen: true, started: true, tipsShown: true });
    const root = listScreen({ t, state: { listWidth: 300 } });
    try {
      await idle(); saved = sent = undefined;
      const title = root.querySelector(".ntitle"), form = root.querySelector(".formpane");
      const status = text => form.querySelector(".slot").all().some(node => node.children.includes(text));
      title.value = "Draft"; await title.fire("input");
      if (scenario === "deleted") {
        const before = discarded, body = form.querySelector("textarea");
        const shown = form.all().filter(node => node.attrs.name === "field-value")[1];
        await shown.closest(".nrow").querySelector("button").fire("click"); await idle();
        check(shown.value === note.fields[1].value, "The form has loaded the revealed value");
        await body.insert("Draft text");
        await vault.remove(manager, note.id, 1); focus(); await idle(); focus(); await idle();
        check(root.querySelector(".ntitle") === title && title.value === "Draft" && discarded === before && !saved, "Focus keeps the open draft");
        check(status("Esta entrada ya no existe. Guardar la crea de nuevo.") && en.entryRecreate === "This entry no longer exists. Save creates it again.", "Deletion appears above the actions");
        await form.fire("submit"); await idle();
        check(saved.ok && sent.expected === 0 && sent.entry.id !== note.id, "Save creates a new entry");
        const [{ entry }] = await vault.list(manager);
        check(entry.title === "Draft" && entry.note === "Draft text" && entry.fields[0].value === "initial", "Reopened draft retains the typed and visible values");
        check(entry.fields[1].value === note.fields[1].value, "Recreation keeps a value revealed before deletion");
        continue;
      }
      if (scenario !== "direct pin") {
        const other = structuredClone(note);
        other.favorite = scenario === "already pinned"; other.fields[0].value = "changed";
        await vault.save(manager, other, 1);
      }
      const rows = root.querySelector(".rows");
      await rows.fire("contextmenu", { target: rows.querySelector(`.erow[data-id="${note.id}"]`), button: 2, clientX: 25, clientY: 40 }); await idle();
      const pin = document.body.all().find(node => node.attrs.role === "menuitemcheckbox");
      check(pin?.attrs["aria-checked"] === "false", "Pin starts from the cached row");
      await pin.fire("click"); await idle();
      await form.fire("submit"); await idle();
      const { entry, version } = await vault.get(manager, note.id);
      if (scenario === "direct pin") {
        check(saved.ok && sent.expected === 2 && entry.favorite && version === 3 && entry.title === "Draft", "Only a direct pin advances the form");
      } else {
        check(sent.expected === 1 && saved.code === "conflict" && status(t.conflict), "The older form hits the normal conflict path");
        check(version === (scenario === "already pinned" ? 2 : 3) && entry.favorite && entry.title === "Title" && entry.fields[0].value === "changed", "Concurrent changes survive the stale save");
      }
    } finally { for (const fn of clean) fn(); resetSession(); }
  }
} finally { app.forget(); vault.memory.lock(); await rm(home, { recursive: true, force: true }); }
