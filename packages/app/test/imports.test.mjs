import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { createImports } from "../dist/main/imports.js";
import { codeOf } from "../dist/main/link.js";

export const counts = { checks: 0 };
const check = Object.fromEntries(["equal", "deepEqual", "ok"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const calls = []; let live = true;
const service = { importer: {
  preview: async (path, source, mapping) => { calls.push(["preview", path, source, mapping]); if (path.endsWith("bad")) throw { code: "wrong_format" }; return { session: `session-${calls.length}`, source: "chrome", columns: null }; },
  detail: async (session, index, reveal) => { calls.push(["detail", session, index, reveal]); return { existing: { title: "a", lines: [], files: [] }, incoming: { title: "b", lines: [], files: [] } }; },
  commit: async (session, resolution) => { calls.push(["commit", session, resolution]); return { imported: 1, duplicates: 0, skipped: 0, replaced: 0, kept: 0, files: 0, unmapped: [] }; },
  cancel: async session => { calls.push(["cancel", session]); return { ok: true }; },
} };
const imports = createImports({ service: () => live ? service : undefined });
// The window names no path: the main process keeps the file the person chose and reads nothing of it.
check.deepEqual(await imports.preview("auto", null), { ok: false, code: "no_file" });
check.deepEqual(imports.choose("C:/synthetic/export.csv", "export.csv"), { ok: true, name: "export.csv" });
let first = await imports.preview("chrome", null); check.equal(first.ok, true); check.deepEqual(calls[0], ["preview", "C:/synthetic/export.csv", "chrome", null]);
const second = await imports.preview("csv", { title: -1, website: 0, username: 1, password: 2, notes: -1, totp: -1 }); check.equal(second.ok, true);
check.deepEqual(calls.slice(1, 3).map(call => call[0]), ["cancel", "preview"]); check.equal(calls[1][1], first.preview.session);
check.equal((await imports.detail(second.preview.session, 3, false)).ok, true); check.deepEqual(calls.at(-1), ["detail", second.preview.session, 3, false]);
const done = await imports.commit(second.preview.session, "keep", { 3: "both" }); check.equal(done.ok, true); check.equal(done.result.imported, 1); check.deepEqual(calls.at(-1)[2], { rest: "keep", items: { 3: "both" } });
check.deepEqual(await imports.preview("auto", null), { ok: false, code: "no_file" });
imports.choose("C:/synthetic/bad", "bad"); check.deepEqual(await imports.preview("auto", null), { ok: false, code: "wrong_format" });
check.deepEqual(await imports.cancel("session-x"), { ok: true });
imports.choose("C:/synthetic/export.csv", "export.csv"); await imports.preview("auto", null); imports.forget(); check.deepEqual(await imports.preview("auto", null), { ok: false, code: "no_file" });
live = false; check.deepEqual(await imports.detail("s", 0, false), { ok: false, code: "unavailable" });
check.equal(codeOf({ code: "vault_full" }), "vault_full");
