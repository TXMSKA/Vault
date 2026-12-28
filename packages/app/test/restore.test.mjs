import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { KINDS, newEntry } from "vault-core";
import { Vault } from "../../service/src/vault.ts";
import { createLink, DEFAULTS } from "../dist/main/link.js";
import { counts } from "./units.test.mjs";

const check = value => { counts.checks++; assert.ok(value); };
const home = await mkdtemp(join(tmpdir(), "service-restore-")), password = randomUUID();
const make = name => new Vault(join(home, name, "store"), Date.now, 600000, () => {});
const manager = { id: "vault-app", kind: "cosmic", kinds: [...KINDS] };
try {
  const source = make("source"), path = join(home, "copy.vault");
  await source.create(randomUUID());
  for (const title of ["Work", "Personal", "Control"]) {
    const entry = newEntry("login"); entry.title = title; entry.note = randomUUID();
    entry.fields.find(f => f.id === "username").value = title === "Control" ? "other" : "same";
    entry.fields.find(f => f.id === "website").value = "https://example.invalid";
    await source.save(manager, entry, 0);
  }
  await source.exportToFile(password, path);
  const header = JSON.parse((await readFile(path, "utf8")).split("\n")[0]), legacy = await source.export(password);
  check(header.counts.entries === 3);
  for (const backup of [header, legacy, { ...header, counts: { ...header.counts, entries: 4 } }]) {
    const target = make(randomUUID());
    const service = {
      create: word => target.create(word), restoreFromFile: (file, word) => target.restoreFromFile(manager, file, word),
      restore: (file, word) => target.restore(manager, file, word), status: async () => ({ created: true, unlocked: true }),
      prompts: { list: async () => [] }, settings: { get: async () => DEFAULTS }, erase: { progress: async () => undefined }, async close() {},
    };
    const link = createLink({ connect: async () => service, handle: () => "1" });
    try {
      link.start(); await link.refresh(); link.backup.set(path, backup);
      const result = await link.restoreBackup(password);
      check(result.ok && result.restored === (backup === header || backup === legacy));
      const rows = await target.list(manager);
      check(rows.length === 3);
      for (const { entry } of await source.list(manager)) check(rows.some(r => r.entry.id === entry.id && r.entry.title === entry.title && r.entry.note === entry.note));
      // The same backup merged into the vault that is open, as `vault restore` does: every entry is a duplicate, the wrong password changes nothing, and a second try has no backup left.
      link.backup.set(path, backup); check((await link.restoreInto(randomUUID())).code === "wrong_backup_password");
      const merged = await link.restoreInto(password); check(merged.ok && merged.counts.imported === 0 && merged.counts.duplicates === 3 && merged.counts.skipped === 0);
      check((await link.restoreInto(password)).code === "no_backup"); check((await target.list(manager)).length === 3);
    } finally { await link.stop(); target.memory.lock(); }
  }
  source.memory.lock();
} finally { await rm(home, { recursive: true, force: true }); }
