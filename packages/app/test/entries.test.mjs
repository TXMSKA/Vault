import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CHUNK_BYTES, MAX_FILE_BYTES, newEntry } from "vault-core";
import * as clipboardModule from "../dist/main/clipboard.js";
const { createClipboard, CLIPBOARD_MS } = clipboardModule;
import { createEntries, detailOf, merge, summarize, viewOf, UNDO_MS } from "../dist/main/entries.js";
import { dataFolder, SERVICE_FOLDERS } from "../dist/main/paths.js";
import { DEFAULTS, IDLE_MINUTES, isSettings, LANGUAGES, THEMES, toService } from "../dist/main/settings.js";
import { base32, hotp, parseKey, totp } from "../dist/main/totp.js";
import { createTour } from "../dist/main/tour.js";
import { createShortNotice } from "../dist/main/short-notice.js";
import { SHAPES, accepts } from "../dist/main/validate.js";
import { IDLE_CHOICES, LANGUAGE_CHOICES, withChoice } from "../dist/renderer/choices.js";
import { counts as entryCounts, FILTERS, visible } from "../dist/renderer/filter.js";
import { alphabets, clampLength, DEFAULT_GENERATOR, generate, LENGTH_MAX, LENGTH_MIN, LOWER, NUMBERS, randomBelow, SYMBOLS, UPPER } from "../dist/renderer/generator.js";
import { codeGroups, initial } from "../dist/renderer/text.js";
import { en, es } from "../dist/renderer/i18n.js";
import { counts } from "./units.test.mjs";

// The entries side of the app: what the window may see of an entry, one-time codes, the clipboard, the generator, the settings and the tour.
// Every value is synthetic and every folder is a temporary one.
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "doesNotMatch", "ok", "rejects"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const wait = ms => new Promise(done => setTimeout(done, ms));
const scratch = await mkdtemp(join(resolve(tmpdir()), "app-entries-"));
const canary = randomBytes(18).toString("base64"), note = `private-note-${randomBytes(9).toString("hex")}`, secret32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", recoveryCode = `recovery-${randomBytes(9).toString("hex")}`;
const login = (title = "Northwind Mail", stamp = "2026-10-09T12:00:00.000Z") => {
  const entry = newEntry("login"); entry.title = title; entry.updatedAt = stamp; entry.note = note; entry.totp = secret32; entry.recovery = [{ value: recoveryCode, used: false }];
  entry.fields = [{ id: "username", name: "Username", secret: false, value: "alex.rivera" }, { id: "password", name: "Password", secret: true, value: canary }, { id: "website", name: "Website", secret: false, value: "https://northwind.example/login" }];
  return entry;
};
const secrets = [canary, note, secret32, recoveryCode];
const clean = (value, label) => { const text = JSON.stringify(value); for (const hidden of secrets) check.equal(text.includes(hidden), false, label); };
try {
  // Files are batched, claimed in order, wiped after a save and written through a private temporary file.
  {
    const rows = new Map(), chunks = new Map(), puts = [], removed = [], gets = [], bytes = randomBytes(64 * CHUNK_BYTES + 13), source = join(scratch, "synthetic.keystore"), target = join(scratch, "download.keystore");
    let failSave = false, failPut = 0, failGet = false;
    const client = { entries: {
      get: async id => { const row = rows.get(id); if (!row) throw { code: "not_found" }; return structuredClone(row); },
      save: async (entry, expected) => { if (failSave) throw { code: "conflict" }; rows.set(entry.id, { entry: structuredClone(entry), version: expected + 1 }); return { version: expected + 1 }; },
    }, chunks: {
      put: async data => { puts.push(data.length); if (failPut && puts.length === failPut) throw { code: "unavailable" }; const ids = data.map(value => { const id = randomUUID(); chunks.set(id, value); return id; }); return { ids }; },
      get: async (entry, ids) => { gets.push(ids.length); if (failGet) throw { code: "unavailable" }; return { data: ids.map(id => chunks.get(id)) }; },
      remove: async ids => { removed.push(...ids); for (const id of ids) chunks.delete(id); return { ok: true }; },
    } };
    const entries = createEntries({ service: () => client, clipboard: { copy: async () => {} }, openUrl: async () => {} });
    const document = newEntry("doc"), input = { id: document.id, kind: "note", title: "Synthetic document", favorite: false, fields: [] };
    await writeFile(source, bytes);
    const attached = await entries.attach(source); check.equal(attached.ok, true); check.deepEqual([attached.file.name, attached.file.size, attached.file.type], ["synthetic.keystore", bytes.length, "application/octet-stream"]);
    check.deepEqual(Object.keys(attached.file).sort(), ["id", "name", "size", "type"]);
    check.deepEqual(await entries.save({ ...input, files: [attached.file.id] }, 0), { ok: true, version: 1 }); check.deepEqual(puts, [64, 1]);
    const stored = rows.get(input.id).entry.files[0]; check.equal(stored.chunks.length, 65);
    check.deepEqual(await entries.save({ ...input, files: [attached.file.id] }, 1), { ok: true, version: 2 }); check.deepEqual(puts, [64, 1]);
    check.deepEqual(await entries.save(input, 2), { ok: true, version: 3 }); check.equal(rows.get(input.id).entry.files[0].id, attached.file.id);
    const chooseTarget = async () => target;
    await writeFile(target, "replace this"); check.deepEqual(await entries.download(input.id, attached.file.id, chooseTarget), { ok: true }); check.deepEqual(gets, [64, 1]);
    const downloaded = await readFile(target); try { check.equal(createHash("sha256").update(downloaded).digest("hex") === createHash("sha256").update(bytes).digest("hex"), true); } finally { downloaded.fill(0); }
    check.deepEqual(await entries.download(input.id, randomUUID(), chooseTarget), { ok: false, code: "not_found" });
    failGet = true; check.deepEqual(await entries.download(input.id, attached.file.id, chooseTarget), { ok: false, code: "unavailable" }); failGet = false;
    const readEntry = client.entries.get;
    client.entries.get = async id => { const row = await readEntry(id); entries.forget(); return row; };
    await writeFile(target, "keep this");
    try { check.deepEqual(await entries.download(input.id, attached.file.id, chooseTarget), { ok: false, code: "locked" }); }
    finally { client.entries.get = readEntry; }
    check.deepEqual(await entries.download(input.id, attached.file.id, async () => { entries.forget(); return target; }), { ok: false, code: "locked" });
    check.deepEqual(await entries.download(input.id, attached.file.id, async () => undefined), { ok: false, code: "cancelled" });
    check.equal(await readFile(target, "utf8"), "keep this"); await writeFile(target, bytes);
    check.equal((await readdir(scratch)).some(name => name.endsWith(".tmp")), false); check.equal((await readFile(target)).equals(bytes), true);
    const second = await entries.attach(source); check.equal(second.ok, true);
    check.deepEqual(await entries.save({ ...input, files: [second.file.id, attached.file.id] }, 3), { ok: true, version: 4 }); check.deepEqual(rows.get(input.id).entry.files.map(file => file.id), [second.file.id, attached.file.id]);
    check.deepEqual(await entries.save({ ...input, files: [second.file.id] }, 4), { ok: true, version: 5 }); check.deepEqual(rows.get(input.id).entry.files.map(file => file.id), [second.file.id]);
    check.deepEqual(await entries.save({ ...input, files: [] }, 5), { ok: true, version: 6 }); check.deepEqual(rows.get(input.id).entry.files, []);
    const failed = await entries.attach(source); failSave = true;
    check.deepEqual(await entries.save({ ...input, files: [failed.file.id] }, 6), { ok: false, code: "conflict" }); failSave = false;
    check.equal(removed.length, 65); check.equal(removed.every(id => !chunks.has(id)), true);
    check.deepEqual(await entries.save({ ...input, files: [failed.file.id] }, 6), { ok: false, code: "not_found" });
    const partial = await entries.attach(source); failPut = puts.length + 2;
    check.deepEqual(await entries.save({ ...input, files: [partial.file.id] }, 6), { ok: false, code: "unavailable" }); failPut = 0; check.equal(removed.length, 129);
    const pending = await entries.attach(source); check.deepEqual(await entries.save({ ...input, id: crypto.randomUUID(), kind: "env", title: "Synthetic project", files: [pending.file.id] }, 0), { ok: true, version: 1 });
    check.deepEqual(await entries.save({ ...input, files: [pending.file.id] }, 6), { ok: false, code: "not_found" });
    const allocate = Buffer.alloc; let heldBytes;
    Buffer.alloc = (...args) => { const value = allocate(...args); if (args[0] === bytes.length + 1) heldBytes = value; return value; };
    let discarded; try { discarded = await entries.attach(source); } finally { Buffer.alloc = allocate; }
    check.equal(heldBytes.subarray(0, bytes.length).equals(bytes), true); entries.discard(); check.equal(heldBytes.every(byte => byte === 0), true);
    check.deepEqual(await entries.save({ ...input, files: [discarded.file.id] }, 6), { ok: false, code: "not_found" });
    const forgotten = await entries.attach(source); entries.forget(); check.deepEqual(await entries.save({ ...input, files: [forgotten.file.id] }, 6), { ok: false, code: "not_found" });
    const empty = join(scratch, "empty.txt"); await writeFile(empty, ""); check.deepEqual(await entries.attach(empty), { ok: false, code: "too_large" }); check.deepEqual(await entries.attach(scratch), { ok: false, code: "invalid" });
    const large = join(scratch, "large.txt"), handle = await open(large, "w"); try { await handle.truncate(MAX_FILE_BYTES + 1); } finally { await handle.close(); } check.deepEqual(await entries.attach(large), { ok: false, code: "too_large" });
    await writeFile(source, "x"); for (let i = 0; i < 50; i++) check.equal((await entries.attach(source)).ok, true);
    check.deepEqual(await entries.attach(source), { ok: false, code: "limited" }); entries.discard(); check.equal((await entries.attach(source)).ok, true); entries.forget(); bytes.fill(0);
    check.deepEqual([en.downloadFile("x"), es.removeFile("x"), en.fileTooLarge, es.fileTooLarge], ["Save x", "Quitar x", "The file is larger than 20 MB", "El archivo supera los 20 MB"]);
  }
  // ---- what the window may see: no secret value in a row or an open entry ---------------------------------------------------------------------
  {
    const entry = login(), view = viewOf(entry, 3), row = summarize(entry, 3);
    clean(view, "view"); clean(row, "row");
    check.deepEqual(view.fields.map(field => [field.id, field.secret, field.filled, field.value]), [["username", false, true, "alex.rivera"], ["password", true, true, null], ["website", false, true, "https://northwind.example/login"]]);
    check.deepEqual([view.note, view.totp, view.files, view.version], [{ filled: true }, true, [], 3]);
    check.deepEqual([view.kind, view.main, view.apps], ["key", "password", []]);
    check.deepEqual(row, { id: entry.id, kind: "key", title: "Northwind Mail", favorite: false, version: 3, updatedAt: "2026-10-09T12:00:00.000Z", detail: "alex.rivera", count: 0, search: "northwind mail\nalex.rivera\nhttps://northwind.example/login", icon: null, passkey: false, copy: "password" });
    // A login with passkeys: the window gets each one's site, account and day, never a key; a save that keeps only some drops the rest, and one that says nothing keeps them all.
    const keyed = { ...entry, passkeys: [1, 2].map(n => ({ credentialId: `cred-${n}`, rpId: "northwind.example", rpName: "Northwind", userId: `u${n}`, userName: `alex${n}`, displayName: "Alex", signCount: 0, created: "2026-12-21T10:00:00.000Z" })) };
    check.deepEqual(viewOf(keyed, 1).passkeys, [{ id: "cred-1", site: "northwind.example", user: "alex1", created: "2026-12-21T10:00:00.000Z" }, { id: "cred-2", site: "northwind.example", user: "alex2", created: "2026-12-21T10:00:00.000Z" }]);
    check.equal(summarize(keyed, 1).passkey, true); check.equal(JSON.stringify(viewOf(keyed, 1)).includes("privateKey"), false);
    const keptInput = { id: entry.id, kind: "key", title: "Northwind Mail", favorite: false, fields: [] };
    check.deepEqual(merge(keyed, { ...keptInput, passkeys: ["cred-2"] }, "2026-12-21T11:00:00.000Z").passkeys.map(item => item.credentialId), ["cred-2"]);
    check.equal(Object.hasOwn(merge(keyed, keptInput, "2026-12-21T11:00:00.000Z"), "passkeys"), false);
    const worn = { ...entry, icon: "glyph:mail:#83aee6" }; check.deepEqual([view.icon, viewOf(worn, 1).icon, summarize(worn, 1).icon], [null, worn.icon, worn.icon]);
    // A field is secret as its own flag says, whatever its name; an empty secret field says it holds nothing.
    const odd = newEntry("custom"); odd.title = "Gate"; odd.fields = [{ id: "a", name: "Code", secret: false, value: "public-1234" }, { id: "b", name: "Pin", secret: true, value: "hidden-5678" }, { id: "c", name: "Empty", secret: true, value: "" }];
    const shown = viewOf(odd, 1);
    check.deepEqual(shown.fields.map(field => [field.value, field.filled]), [["public-1234", true], [null, true], [null, false]]); check.equal(JSON.stringify([shown, summarize(odd, 1)]).includes("hidden-5678"), false); check.equal(summarize(odd, 1).search.includes("public-1234"), true);
    check.deepEqual([summarize(odd, 1).count, detailOf(odd), shown.kind, shown.main], [0, "", "note", "key"]);
    // An environment value under 8 characters is flagged for the window, as a boolean and nothing else; no other kind and no empty value is.
    const shorts = newEntry("env"); shorts.title = "sprout"; shorts.fields = [{ id: "DATABASE_URL", name: "DATABASE_URL", secret: true, value: "postgres://x" }, { id: "PORT", name: "PORT", secret: true, value: "80" }, { id: "DEBUG", name: "DEBUG", secret: true, value: "1234567" }, { id: "EDGE", name: "EDGE", secret: true, value: "12345678" }, { id: "EMPTY", name: "EMPTY", secret: true, value: "" }];
    check.deepEqual(viewOf(shorts, 1).fields.map(field => [field.id, field.short]), [["DATABASE_URL", false], ["PORT", true], ["DEBUG", true], ["EDGE", false], ["EMPTY", false]]);
    check.equal(JSON.stringify(viewOf(shorts, 1)).includes('"80"'), false);
    check.deepEqual(viewOf(odd, 1).fields.map(field => field.short), [false, false, false]); check.equal(viewOf(login(), 1).fields.some(field => field.short), false);
    // A username kept secret by its flag is not a username to show; the card shows its bank, never the digits that end its number.
    const hiddenName = login(); hiddenName.fields[0].secret = true; check.equal(detailOf(hiddenName), "northwind.example");
    const card = newEntry("card"); card.title = "Atlas Card"; card.fields = [{ id: "bank", name: "", secret: false, value: "Riverbank" }, { id: "number", name: "", secret: true, value: "4111 1111 1111 zz48" }]; card.fields.push({ id: "holder", name: "", secret: false, value: "A. Rivera" });
    check.equal(detailOf(card), "Riverbank"); clean(summarize(card, 1), "card"); check.equal(JSON.stringify([viewOf(card, 1), summarize(card, 1)]).includes("zz48"), false);
    card.fields[0].value = " "; check.equal(detailOf(card), "A. Rivera");
    const document = newEntry("doc"); document.files = [{ id: newEntry("doc").id, name: "Lease contract.pdf", type: "application/pdf", size: 84000, chunks: ["chunk-zz-marker"] }];
    check.deepEqual([detailOf(document), summarize(document, 1).count, viewOf(document, 1).files], ["PDF", 1, [{ id: document.files[0].id, name: "Lease contract.pdf", type: "application/pdf", size: 84000 }]]); check.equal(JSON.stringify(viewOf(document, 1)).includes("chunk-zz-marker"), false);
    document.files[0].name = "README"; check.equal(detailOf(document), "");
    const project = newEntry("env"); project.title = "sprout"; project.fields = [{ id: "DATABASE_URL", name: "DATABASE_URL", secret: true, value: canary }, { id: "DEBUG", name: "DEBUG", secret: true, value: "1" }];
    check.equal(JSON.stringify([viewOf(project, 1), summarize(project, 1)]).includes(canary), false); check.deepEqual([summarize(project, 1).count, viewOf(project, 1).fields.map(field => field.id)], [2, ["DATABASE_URL", "DEBUG"]]);
    check.equal(detailOf(login()), "alex.rivera"); const noName = login(); noName.fields[0].value = ""; check.equal(detailOf(noName), "northwind.example"); noName.fields[2].value = "not a url"; check.equal(detailOf(noName), "not a url");
    check.equal(summarize({ ...login(), title: "x".repeat(2000), fields: [{ id: "u", name: "", secret: false, value: "y".repeat(5000) }] }, 1).search.length, 600);
  }

  // ---- what a save keeps: a secret the window never held, the note, the key, the files and the recovery codes ---------------------------------------
  {
    const old = login(); old.files = [{ id: newEntry("doc").id, name: "a.txt", type: "text/plain", size: 1, chunks: ["c1"] }]; old.fields.push({ id: "bank", name: "Bank", secret: false, value: "Riverbank" });
    const input = { id: old.id, kind: "key", title: "Northwind Mail 2", favorite: true, fields: [{ id: "username", name: "Username", secret: false, value: "new.name" }, { id: "password", name: "Password", secret: true }, { id: "website", name: "Website", secret: false, value: "" }] };
    const next = merge(old, input, "2026-10-10T00:00:00.000Z");
    check.deepEqual(next.fields.map(field => [field.id, field.value]), [["username", "new.name"], ["password", canary], ["website", ""]]);
    check.deepEqual([next.title, next.favorite, next.note, next.totp, next.updatedAt, next.recovery, next.files], ["Northwind Mail 2", true, note, secret32, "2026-10-10T00:00:00.000Z", old.recovery, old.files]);
    check.notEqual(next.recovery, old.recovery); check.notEqual(next.files[0].chunks, old.files[0].chunks);
    // An icon the window does not mention stays; one it sends replaces it, and an empty one is passed on for the service to take it away.
    const faced = { ...old, icon: "glyph:mail:#83aee6" }; check.deepEqual([undefined, "glyph:bot:#e5a06a", ""].map(icon => merge(faced, { ...input, ...icon === undefined ? {} : { icon } }, "2026-10-10T00:00:00.000Z").icon), [faced.icon, "glyph:bot:#e5a06a", ""]); check.equal(Object.hasOwn(next, "icon"), false);
    // A value sent replaces the one kept, and the note and key follow when they are sent.
    const replaced = merge(old, { ...input, fields: [{ id: "password", name: "Password", secret: true, value: "new-value" }], note: "", totp: "" }, "2026-10-10T00:00:00.000Z");
    check.deepEqual([replaced.fields.find(field => field.id === "password").value, replaced.note, replaced.totp], ["new-value", "", ""]);
    // Every entry has exactly the fields it was sent: one left out is gone, and one sent is kept.
    check.deepEqual(merge(old, { ...input, fields: [...input.fields, { id: "bank", name: "Bank", secret: false }] }, "2026-10-10T00:00:00.000Z").fields.map(field => [field.id, field.value]), [["username", "new.name"], ["password", canary], ["website", ""], ["bank", "Riverbank"]]);
    const custom = newEntry("custom"); custom.fields = [{ id: "one", name: "One", secret: true, value: "v1" }, { id: "two", name: "Two", secret: false, value: "v2" }];
    check.deepEqual(merge(custom, { id: custom.id, kind: "note", title: "T", favorite: false, fields: [{ id: "two", name: "Two", secret: false, value: "v2b" }] }, "2026-10-10T00:00:00.000Z").fields, [{ id: "two", name: "Two", secret: false, value: "v2b" }]);
    check.deepEqual(merge(undefined, { id: custom.id, kind: "note", title: "T", favorite: false, fields: [{ id: "x", name: "X", secret: true }] }, "2026-10-10T00:00:00.000Z"), { id: custom.id, kind: "note", title: "T", favorite: false, fields: [{ id: "x", name: "X", secret: true, value: "" }], note: "", totp: "", recovery: [], files: [], updatedAt: "2026-10-10T00:00:00.000Z" });
  }

  // ---- one-time codes: RFC 4226 and RFC 6238, and the keys people store -------------------------------------------------------------------------
  {
    const ascii = Buffer.from("12345678901234567890");
    check.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(counter => hotp(ascii, counter)), ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"]);
    for (const [seconds, code] of [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]]) {
      check.equal(hotp(ascii, Math.floor(seconds / 30), 8), code, `RFC 6238 at ${seconds}`); check.equal(totp(ascii, seconds * 1000).code, code.slice(2), `six digits at ${seconds}`);
    }
    check.deepEqual([totp(ascii, 59000).remaining, totp(ascii, 60000).remaining, totp(ascii, 89999).remaining, totp(ascii, 0).remaining, totp(ascii, 30000).remaining], [1, 30, 1, 30, 30]);
    check.equal(totp(ascii, 59999).code, totp(ascii, 30000).code); check.notEqual(totp(ascii, 60000).code, totp(ascii, 59999).code);
    check.equal(base32(secret32).toString(), "12345678901234567890"); check.equal(base32("gezd gnbv-GY3TQOJQ GEZDGNBVGY3TQOJQ====").toString(), "12345678901234567890");
    for (const bad of ["", "   ", "0189", "GEZD!", "ÁBC", "a b c 1"]) check.equal(base32(bad), undefined, bad);
    check.equal(parseKey(` ${secret32.toLowerCase()} `).toString(), "12345678901234567890");
    const address = (query, label = "Northwind:alex") => `otpauth://totp/${label}?${query}`;
    check.equal(parseKey(address(`secret=${secret32}&issuer=Northwind`)).toString(), "12345678901234567890");
    check.equal(parseKey(address(`secret=${secret32}&algorithm=SHA1&digits=6&period=30`)).toString(), "12345678901234567890");
    for (const query of [`secret=${secret32}&algorithm=SHA256`, `secret=${secret32}&digits=8`, `secret=${secret32}&period=60`, "issuer=x", "secret=", "secret=0189"]) check.equal(parseKey(address(query)), undefined, query);
    check.equal(parseKey(`otpauth://hotp/x?secret=${secret32}`), undefined); check.equal(parseKey("otpauth://"), undefined); check.equal(parseKey(`https://x.example/?secret=${secret32}`), undefined);
    check.equal(codeGroups("284913"), "284 913"); check.equal(codeGroups("12"), "12");
  }

  // ---- the clipboard: a copied value is cleared when its time is up, but only if it is still there ------------------------------------------------
  {
    const timers = () => { const set = new Map(); let next = 1; return { set, api: { set(run, ms) { set.set(next, { run, ms }); return next++; }, clear(id) { set.delete(id); } } }; };
    const port = () => { const state = { text: "mine", writes: [], clears: 0, broken: false }; return { state, port: { async readText() { if (state.broken) throw new Error("x"); return state.text; }, async writeText(text) { state.text = text; state.writes.push(text); }, clear() { state.clears++; state.text = ""; } } }; };
    check.equal(CLIPBOARD_MS, 30000);
    {
      check.equal(typeof clipboardModule.windowsClipboard === "function", true, "Windows copies require a protected clipboard adapter");
      const clock = timers(), writes = [], clears = [];
      let busy = true;
      const board = clipboardModule.windowsClipboard(async formats => { writes.push(formats); }, async marker => {
        clears.push(marker);
        if (busy) throw new Error("clipboard busy");
      });
      const clip = createClipboard(board, { timers: clock.api });
      await clip.copy("sample text");
      const native = name => `electron application/osclipboard;format="${name}"`;
      const written = writes[0], marker = await written[native("ExcludeClipboardContentFromMonitorProcessing")].text();
      check.equal(writes.length === 1 && written["text/plain"] === "sample text" && /^[0-9a-f]{32}$/.test(marker), true);
      for (const name of ["CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"]) {
        const bytes = new Uint8Array(await written[native(name)].arrayBuffer());
        check.equal(bytes.length === 4 && bytes.every(byte => byte === 0), true);
      }
      [...clock.set.values()][0].run(); await wait(5);
      check.equal(clip.pending() && clears[0] === marker && clock.set.size === 1, true, "expiry retries a busy clipboard");
      busy = false;
      [...clock.set.values()][0].run(); await wait(5);
      check.equal(!clip.pending() && clears.length === 2 && clears[1] === marker, true);
    }
    {
      const clock = timers(), board = port(), clip = createClipboard(board.port, { timers: clock.api });
      let release;
      board.port.writeText = async text => { await new Promise(done => { release = done; }); board.state.text = text; };
      const write = clip.copy("queued");
      await wait(5);
      const flush = clip.flush();
      release();
      await Promise.all([write, flush]);
      check.equal(board.state.text === "" && !clip.pending(), true, "quit waits for a copy already in progress");
    }
    {
      const clock = timers(), board = port(), clip = createClipboard(board.port, { timers: clock.api });
      await clip.copy("first"); check.deepEqual([board.state.text, clock.set.size, [...clock.set.values()][0].ms, clip.pending()], ["first", 1, 30000, true]);
      [...clock.set.values()][0].run(); await wait(5); check.deepEqual([board.state.text, board.state.clears, clip.pending()], ["", 1, false]);
    }
    {
      // Something else was copied meanwhile: it is not touched.
      const clock = timers(), board = port(), clip = createClipboard(board.port, { timers: clock.api });
      await clip.copy("first"); board.state.text = "something the person copied"; [...clock.set.values()][0].run(); await wait(5);
      check.deepEqual([board.state.text, board.state.clears], ["something the person copied", 0]);
    }
    {
      // A newer copy takes over the timer; the first one never clears the second, even when they are the same text.
      const clock = timers(), board = port(), clip = createClipboard(board.port, { timers: clock.api, ms: 1234 });
      await clip.copy("first"); const early = [...clock.set.keys()][0]; await clip.copy("second");
      check.deepEqual([clock.set.size, clock.set.has(early), [...clock.set.values()][0].ms, board.state.text], [1, false, 1234, "second"]);
      await clip.copy("second"); check.equal(clock.set.size, 1); [...clock.set.values()][0].run(); await wait(5); check.deepEqual([board.state.text, board.state.clears], ["", 1]);
    }
    {
      // Quitting clears at once under the same rule; a clipboard that cannot be read is left alone.
      const clock = timers(), board = port(), clip = createClipboard(board.port, { timers: clock.api });
      await clip.copy("kept"); await clip.flush(); check.deepEqual([board.state.text, board.state.clears, clock.set.size, clip.pending()], ["", 1, 0, false]);
      await clip.flush(); check.equal(board.state.clears, 1);
      await clip.copy("other"); board.state.text = "changed"; await clip.flush(); check.deepEqual([board.state.text, board.state.clears], ["changed", 1]);
      await clip.copy("again"); board.state.broken = true; await clip.flush(); check.equal(board.state.clears, 1);
    }
    {
      const clock = timers(), board = port(), write = board.port.writeText;
      board.port.writeText = text => text === "failed" ? Promise.reject(new Error("clipboard unavailable")) : write(text);
      const clip = createClipboard(board.port, { timers: clock.api });
      await Promise.all(["first", "second", "last"].map(value => clip.copy(value)));
      await assert.rejects(clip.copy("failed"), /clipboard unavailable/);
      check.deepEqual([board.state.text, clock.set.size], ["last", 1], "A failed copy preserves the previous expiry");
      [...clock.set.values()][0].run(); await wait(5);
      check.deepEqual([board.state.text, board.state.clears], ["", 1]);
    }
    {
      // With the real timer: a short time, as the test option of the main process sets it.
      const board = port(), clip = createClipboard(board.port, { ms: 40 });
      await clip.copy("brief"); check.equal(board.state.text, "brief"); await wait(200); check.deepEqual([board.state.text, board.state.clears], ["", 1]);
    }
  }

  // ---- the controller: lists and views without secrets, reveal and copy fetch again, saves use the version --------------------------------------------
  {
    const rows = new Map(), deleted = new Map(), seen = { calls: [], quiet: [] }, shut = []; let locked = false, now = Date.parse("2026-10-09T12:00:00.000Z");
    const gate = () => { if (locked) throw { code: "locked" }; };
    const client = { entries: {
      list: async () => { gate(); seen.calls.push("list"); return [...rows.values()].map(row => structuredClone(row)); },
      get: async (id, options) => { gate(); seen.calls.push("get"); seen.quiet.push(options?.quiet === true); const row = rows.get(id); if (!row) throw { code: "not_found" }; return structuredClone(row); },
      save: async (entry, expected) => { gate(); seen.calls.push("save"); const row = rows.get(entry.id); if ((row?.version ?? 0) !== expected) throw { code: "conflict" }; const version = (row?.version ?? deleted.get(entry.id) ?? 0) + 1; rows.set(entry.id, { entry: structuredClone(entry), version }); return { version }; },
      remove: async (id, expected) => { gate(); seen.calls.push("remove"); const row = rows.get(id); if (!row) throw { code: "not_found" }; if (row.version !== expected) throw { code: "conflict" }; deleted.set(id, expected); rows.delete(id); return { ok: true }; },
    } };
    const board = { text: "", clears: 0 }, opened = [];
    const clipboard = createClipboard({ readText: async () => board.text, writeText: async text => { board.text = text; }, clear() { board.clears++; board.text = ""; } }, { ms: 10 });
    const entries = createEntries({ service: () => client, clipboard, openUrl: async url => { opened.push(url); }, now: () => now, undoMs: 80 });
    const one = login("Northwind Mail", "2026-10-09T10:00:00.000Z"), two = login("Riverbank", "2026-10-09T11:00:00.000Z");
    one.totp = secret32; two.totp = ""; rows.set(one.id, { entry: one, version: 4 }); rows.set(two.id, { entry: two, version: 1 });

    const listed = await entries.list();
    check.equal(listed.ok, true); clean(listed, "list"); check.deepEqual(listed.entries.map(row => row.title), ["Riverbank", "Northwind Mail"]); check.deepEqual(listed.entries.map(row => row.version), [1, 4]);
    // Opening answers from what the list read; nothing is asked of the service, and the view has no secret value.
    const before = seen.calls.length, opened1 = await entries.open(one.id);
    check.equal(seen.calls.length, before); clean(opened1, "open"); check.equal(opened1.entry.version, 4); check.equal(opened1.entry.fields.find(field => field.id === "password").value, null);
    check.deepEqual(await entries.open("00000000-0000-4000-8000-000000000000"), { ok: false, code: "not_found" });
    // Reveal and copy ask the service again, for that one value.
    const getsBefore = seen.calls.filter(call => call === "get").length;
    check.deepEqual(await entries.reveal(one.id, "f:password"), { ok: true, value: canary }); check.deepEqual(await entries.reveal(one.id, "f:username"), { ok: true, value: "alex.rivera" }); check.deepEqual(await entries.reveal(one.id, "note"), { ok: true, value: note });
    check.equal(seen.calls.filter(call => call === "get").length, getsBefore + 3);
    for (const part of ["f:nothing", "f:", "totp", "f:totp", "", "password"]) check.deepEqual(await entries.reveal(one.id, part), { ok: false, code: "not_found" }, part);
    const blank = login(); blank.note = ""; blank.fields[1].value = ""; rows.set(blank.id, { entry: blank, version: 1 });
    check.deepEqual(await entries.reveal(blank.id, "note"), { ok: false, code: "not_found" }); check.deepEqual(await entries.reveal(blank.id, "f:password"), { ok: false, code: "not_found" }); rows.delete(blank.id);
    const copied = await entries.copy(one.id, "f:password");
    check.deepEqual(copied, { ok: true }); check.equal(board.text, canary); clean(copied, "copy"); await wait(120); check.deepEqual([board.text, board.clears], ["", 1]);
    // Part of a revealed value, selected in the window, goes through the same clipboard and the same 30 second clear.
    const partial = await entries.copySelection("part of a value"); check.deepEqual(partial, { ok: true }); check.equal(board.text, "part of a value"); clean(partial, "copy selection"); await wait(120); check.deepEqual([board.text, board.clears], ["", 2]);
    // The code is made here from the stored key; only the code and its seconds come out.
    now = 59000; const code = await entries.code(one.id);
    check.deepEqual(code, { ok: true, code: totp(Buffer.from("12345678901234567890"), 59000).code, remaining: 1 }); clean(code, "code"); check.equal(code.code, "287082");
    // Only the code tick reads quietly (it is not the person's activity); copying a code still counts.
    seen.quiet.length = 0; await entries.code(one.id); check.deepEqual(seen.quiet, [true]); seen.quiet.length = 0; await entries.copyCode(one.id); check.deepEqual(seen.quiet, [false]); seen.quiet.length = 0; await entries.copy(one.id, "f:password"); await entries.reveal(one.id, "f:password"); check.deepEqual(seen.quiet.every(quiet => quiet === false), true);
    check.deepEqual(await entries.copyCode(one.id), { ok: true }); check.equal(board.text, "287082");
    check.deepEqual(await entries.code(two.id), { ok: false, code: "not_found" }); check.deepEqual(await entries.copyCode(two.id), { ok: false, code: "not_found" });
    const badKey = login(); badKey.totp = "this is not base32!"; rows.set(badKey.id, { entry: badKey, version: 1 }); check.deepEqual(await entries.code(badKey.id), { ok: false, code: "invalid_code_key" }); rows.delete(badKey.id);
    now = Date.parse("2026-10-09T12:00:00.000Z");
    // Only a web address opens; the address comes from the entry, never from the window.
    check.deepEqual(await entries.openSite(one.id), { ok: true }); check.deepEqual(opened, ["https://northwind.example/login"]);
    for (const site of ["javascript:alert(1)", "file:///c:/windows/win.ini", "ftp://x.example", "https://user:pw@x.example/", "not a url", ""]) { const odd = login(); odd.fields[2].value = site; rows.set(odd.id, { entry: odd, version: 1 }); check.deepEqual(await entries.openSite(odd.id), { ok: false, code: "invalid" }, site); rows.delete(odd.id); }
    check.equal(opened.length, 1);
    // A failure to read the entry says what happened (gone, locked, too many calls), never "invalid", which is kept for an address that is not a web address.
    check.deepEqual(await entries.openSite(randomUUID()), { ok: false, code: "not_found" });
    // A favourite changes that and nothing else.
    check.deepEqual(await entries.favorite(one.id, true), { ok: true, wrote: true, from: 4, version: 5 }); check.deepEqual([rows.get(one.id).entry.favorite, rows.get(one.id).entry.updatedAt, rows.get(one.id).entry.fields[1].value], [true, "2026-10-09T10:00:00.000Z", canary]);
    check.deepEqual(await entries.favorite(one.id, true), { ok: true, wrote: false, from: 5, version: 5 });

    // Saving: a new entry, then changes against the version that was seen.
    const created = { id: "5c1f0e3a-8a39-4b6d-9d57-3a1f2d6b7c10", kind: "note", title: "Home Wi-Fi", favorite: false, fields: [], note: "network and key" };
    check.deepEqual(await entries.save(created, 0), { ok: true, version: 1 }); check.equal(rows.get(created.id).entry.note, "network and key"); check.equal(rows.get(created.id).entry.updatedAt, "2026-10-09T12:00:00.000Z");
    check.deepEqual(await entries.save(created, 0), { ok: false, code: "conflict" });
    const edit = { id: one.id, kind: "key", title: "Northwind Mail", favorite: true, fields: [{ id: "username", name: "Username", secret: false, value: "alex.r" }, { id: "password", name: "Password", secret: true }, { id: "website", name: "Website", secret: false, value: "https://northwind.example" }] };
    check.deepEqual(await entries.save(edit, 4), { ok: false, code: "conflict" }); check.equal(rows.get(one.id).entry.fields[0].value, "alex.rivera");
    check.deepEqual(await entries.save({ ...edit, kind: "card" }, 5), { ok: false, code: "invalid" });
    check.deepEqual(await entries.save(edit, 5), { ok: true, version: 6 }); const saved = rows.get(one.id).entry;
    check.deepEqual([saved.fields[0].value, saved.fields[1].value, saved.note, saved.totp, saved.recovery[0].value, saved.updatedAt], ["alex.r", canary, note, secret32, recoveryCode, "2026-10-09T12:00:00.000Z"]);
    check.deepEqual(await entries.save({ ...edit, id: "00000000-0000-4000-8000-000000000001" }, 3), { ok: false, code: "not_found" });
    // Two environments never share a project name.
    const projectA = { id: "0a1f0e3a-8a39-4b6d-9d57-3a1f2d6b7c11", kind: "env", title: "sprout", favorite: false, fields: [{ id: "TOKEN", name: "TOKEN", secret: true, value: "1234" }] };
    check.deepEqual(await entries.save(projectA, 0), { ok: true, version: 1 }); await entries.list();
    check.deepEqual(await entries.save({ ...projectA, id: "0a1f0e3a-8a39-4b6d-9d57-3a1f2d6b7c12" }, 0), { ok: false, code: "project_taken" }); check.equal(rows.has("0a1f0e3a-8a39-4b6d-9d57-3a1f2d6b7c12"), false);
    check.deepEqual(await entries.save({ ...projectA, title: "sprout 2" }, 1), { ok: true, version: 2 });

    // Deleting keeps the entry for a while, whole, so that it can come back; a document's files go with it and cannot.
    check.deepEqual(await entries.remove(one.id, 5), { ok: false, code: "conflict" }); check.equal(rows.has(one.id), true);
    check.deepEqual(await entries.remove(one.id, 6), { ok: true, undo: true }); check.equal(rows.has(one.id), false);
    check.deepEqual(await entries.undo(two.id), { ok: false, code: "not_found" });
    check.deepEqual(await entries.undo(one.id), { ok: true }); check.deepEqual([rows.get(one.id).entry.fields[1].value, rows.get(one.id).entry.totp, rows.get(one.id).version], [canary, secret32, 7]);
    check.deepEqual(await entries.undo(one.id), { ok: false, code: "not_found" });
    check.deepEqual(await entries.remove(one.id, 7), { ok: true, undo: true }); await wait(160); check.deepEqual(await entries.undo(one.id), { ok: false, code: "not_found" });
    rows.set(one.id, { entry: one, version: 1 });
    check.deepEqual(await entries.remove(one.id, 1), { ok: true, undo: true }); entries.forget(); check.deepEqual(await entries.undo(one.id), { ok: false, code: "not_found" });
    const withFiles = newEntry("doc"); withFiles.title = "Lease"; withFiles.files = [{ id: newEntry("doc").id, name: "lease.pdf", type: "application/pdf", size: 9, chunks: ["c1"] }]; rows.set(withFiles.id, { entry: withFiles, version: 2 });
    check.deepEqual(await entries.remove(withFiles.id, 2), { ok: true, undo: false }); check.deepEqual(await entries.undo(withFiles.id), { ok: false, code: "not_found" });
    check.equal(UNDO_MS > 9000, true);

    // A vault that locks answers locked, and with no service there is nothing to ask.
    locked = true; for (const result of [await entries.list(), await entries.reveal(two.id, "note"), await entries.save(created, 1), await entries.remove(two.id, 1)]) check.deepEqual(result, { ok: false, code: "locked" });
    const alone = createEntries({ service: () => undefined, clipboard, openUrl: async () => undefined }); check.deepEqual(await alone.list(), { ok: false, code: "unavailable" });
    const odd = createEntries({ service: () => ({ entries: { list: async () => { throw new Error("secret detail"); } } }), clipboard, openUrl: async () => undefined }); check.deepEqual(await odd.list(), { ok: false, code: "unavailable" });
    void shut;
  }

  // ---- the bridge accepts exactly what the entries calls take ---------------------------------------------------------------------------------------
  {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e", entry = { id, kind: "key", title: "Northwind Mail", favorite: false, fields: [{ id: "username", name: "Username", secret: false, value: "alex" }, { id: "password", name: "", secret: true }], note: "n", totp: "t" };
    check.equal(accepts("entries", undefined), true); check.equal(accepts("entries", {}), false);
    for (const call of ["entryOpen", "entryCode", "entryCopyCode", "entryOpenSite", "entryUndo"]) { check.equal(accepts(call, { id }), true); check.equal(accepts(call, { id: "x" }), false); check.equal(accepts(call, { id, extra: 1 }), false); check.equal(accepts(call, {}), false); }
    for (const call of ["entryReveal", "entryCopy"]) {
      for (const part of ["note", "f:password", "f:A", `f:${"x".repeat(100)}`]) check.equal(accepts(call, { id, part }), true, part);
      for (const part of ["", "f:", "f", "name", "note ", "F:password", `f:${"x".repeat(101)}`, "f:a\0b", 5, null, ["note"]]) check.equal(accepts(call, { id, part }), false, String(part));
      check.equal(accepts(call, { id }), false); check.equal(accepts(call, { part: "note" }), false); check.equal(accepts(call, { id, part: "note", extra: 1 }), false);
    }
    check.equal(accepts("entryCopySelection", { text: "part" }), true); for (const text of ["", "x".repeat(32001), "a b", 5, null]) check.equal(accepts("entryCopySelection", { text }), false); check.equal(accepts("entryCopySelection", { text: "p", extra: 1 }), false); check.equal(accepts("entryCopySelection", {}), false);
    check.equal(accepts("entryFavorite", { id, favorite: true }), true); check.equal(accepts("entryFavorite", { id, favorite: "yes" }), false); check.equal(accepts("entryFavorite", { id }), false);
    for (const call of ["entryRemove"]) { check.equal(accepts(call, { id, expected: 3 }), true); for (const expected of [-1, 1.5, "3", null, Infinity, 2 ** 60]) check.equal(accepts(call, { id, expected }), false, String(expected)); }
    check.equal(accepts("entrySave", { entry, expected: 0 }), true); check.equal(accepts("entrySave", { entry, expected: 7 }), true); check.equal(accepts("entrySave", { entry }), false); check.equal(accepts("entrySave", { entry, expected: 0, extra: 1 }), false);
    const bad = patch => accepts("entrySave", { entry: { ...entry, ...patch }, expected: 1 });
    check.equal(bad({ note: undefined, totp: undefined }), true); check.equal(bad({ note: "x".repeat(32000) }), true); check.equal(bad({ note: "x".repeat(32001) }), false); check.equal(bad({ totp: "x".repeat(8193) }), false); check.equal(bad({ title: "x".repeat(501) }), false); check.equal(bad({ title: "" }), true);
    check.equal(bad({ kind: "folder" }), false); check.equal(bad({ id: "not-an-id" }), false); check.equal(bad({ favorite: 1 }), false); check.equal(bad({ extra: 1 }), false); check.equal(bad({ fields: "none" }), false); check.equal(bad({ fields: Array.from({ length: 101 }, (_, n) => ({ id: `f${n}`, name: "", secret: false, value: "" })) }), false);
    check.equal(bad({ fields: Array.from({ length: 100 }, (_, n) => ({ id: `f${n}`, name: "", secret: false, value: "" })) }), true);
    for (const field of [{ id: "", name: "", secret: false }, { id: "a".repeat(101), name: "", secret: false }, { id: "a", name: "n".repeat(101), secret: false }, { id: "a", name: "", secret: "no" }, { id: "a", name: "", secret: false, value: 5 }, { id: "a", name: "", secret: false, value: "x".repeat(32001) }, { id: "a", name: "" }, { id: "a", name: "", secret: false, extra: 1 }, "a", null, []]) check.equal(bad({ fields: [field] }), false, JSON.stringify(field));
    check.equal(bad({ fields: [{ id: "a", name: "", secret: true }] }), true); check.equal(bad({ title: "a\0b" }), false);
    check.equal(accepts("entrySave", { entry: Object.create({ ...entry }), expected: 0 }), false); check.equal(accepts("entrySave", { entry: [entry], expected: 0 }), false);
    const settings = { idleMinutes: 15, lockWithLastApp: false, language: "es", theme: "light" };
    check.equal(accepts("saveSettings", settings), true); check.equal(accepts("saveSettings", { ...settings, extra: 1 }), false); check.equal(accepts("saveSettings", { ...settings, idleMinutes: 1441 }), false); check.equal(accepts("saveSettings", { ...settings, theme: "blue" }), false); check.equal(accepts("saveSettings", { ...settings, lockWithLastApp: "yes" }), false); check.equal(accepts("saveSettings", { idleMinutes: 15 }), false); check.equal(accepts("saveSettings", undefined), false); check.equal(accepts("saveSettings", [settings]), false);
    check.equal(accepts("enableHello", { password: "x" }), true); check.equal(accepts("enableHello", { password: "" }), false); check.equal(accepts("enableHello", { password: "x".repeat(129) }), false); check.equal(accepts("enableHello", {}), false);
    for (const call of ["disableHello", "dismissTour", "cancelClose", "confirmClose"]) { check.equal(accepts(call, undefined), true); check.equal(accepts(call, {}), false); check.equal(accepts(call, { password: "x" }), false); }
    const session = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", columns = { title: -1, website: 0, username: 1, password: 2, notes: 3, totp: 99 };
    for (const source of ["auto", "1password", "bitwarden", "chrome", "firefox", "apple", "keepass", "csv"]) check.equal(accepts("importPreview", { source, mapping: null }), true, source);
    check.equal(accepts("importPreview", { source: "csv", mapping: columns }), true); check.equal(accepts("importChoose", undefined), true); check.equal(accepts("importChoose", {}), false); check.equal(accepts("importDropped", { path: "C:\synthetic.1pux" }), true); check.equal(accepts("importDropped", { path: "" }), false);
    for (const bad of [{ source: "lastpass", mapping: null }, { source: "csv" }, { source: "csv", mapping: { ...columns, password: 100 } }, { source: "csv", mapping: { ...columns, password: 1.5 } }, { source: "csv", mapping: { ...columns, extra: 1 } }, { source: "csv", mapping: { title: 0 } }, { source: "csv", mapping: [] }, { source: "csv", mapping: null, path: "x" }]) check.equal(accepts("importPreview", bad), false, JSON.stringify(bad));
    check.equal(accepts("importDetail", { session, index: 0, reveal: false }), true); for (const bad of [{ session: "x", index: 0, reveal: false }, { session, index: -1, reveal: false }, { session, index: 0.5, reveal: false }, { session, index: 0, reveal: "yes" }, { session, index: 0 }]) check.equal(accepts("importDetail", bad), false);
    check.equal(accepts("importCommit", { session, rest: "keep", items: { 0: "both", 12: "replace" } }), true); check.equal(accepts("importCommit", { session, rest: "keep", items: {} }), true);
    for (const bad of [{ session, rest: "nope", items: {} }, { session, rest: "keep", items: { 0: "nope" } }, { session, rest: "keep", items: { x: "keep" } }, { session, rest: "keep", items: [] }, { session, rest: "keep", items: Object.fromEntries(Array.from({ length: 10001 }, (_, n) => [n, "keep"])) }, { session, rest: "keep" }]) check.equal(accepts("importCommit", bad), false);
    check.equal(accepts("importCancel", { session }), true); check.equal(accepts("importCancel", { session: "x" }), false);
    check.equal(Object.keys(SHAPES).length, 131); check.equal(accepts("passkeyApprove", { id: "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", choice: "new", password: "x" }), true); check.equal(accepts("passkeyApproveWithHello", { id: "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", choice: "" }), false); check.equal(accepts("entryPaste", undefined), true); check.equal(accepts("entryPaste", {}), false);
  }

  // ---- the settings the window offers are the ones the service takes ------------------------------------------------------------------------------------
  {
    check.deepEqual([...IDLE_CHOICES], [...IDLE_MINUTES]); check.deepEqual([...LANGUAGE_CHOICES], [...LANGUAGES]);
    check.deepEqual([...IDLE_MINUTES], [1, 5, 15, 30, 60, 240]); check.equal(DEFAULTS.idleMinutes, 5); check.equal(DEFAULTS.lockWithLastApp, true);
    for (const idleMinutes of IDLE_CHOICES) for (const language of LANGUAGE_CHOICES) for (const theme of THEMES) for (const lockWithLastApp of [true, false]) { const value = { idleMinutes, lockWithLastApp, language, theme }; check.equal(isSettings(value), true); check.equal(accepts("saveSettings", value), true); }
    // One choice changes one value, whatever else the settings object carried; the service gets exactly four keys.
    const start = { idleMinutes: 5, lockWithLastApp: true, language: "system", theme: "system" };
    check.deepEqual(withChoice(start, "idleMinutes", 240), { ...start, idleMinutes: 240 }); check.deepEqual(withChoice(start, "language", "es"), { ...start, language: "es" }); check.deepEqual(withChoice(start, "theme", "light"), { ...start, theme: "light" }); check.deepEqual(withChoice(start, "lockWithLastApp", false), { ...start, lockWithLastApp: false });
    check.deepEqual(withChoice({ ...start, extra: 1 }, "theme", "dark"), { ...start, theme: "dark" }); check.deepEqual(start, { idleMinutes: 5, lockWithLastApp: true, language: "system", theme: "system" });
    check.deepEqual(toService({ ...start, extra: 1, theme: "dark" }), { ...start, theme: "dark" }); check.deepEqual(Object.keys(toService({ ...start, extra: 1 })).sort(), ["idleMinutes", "language", "lockWithLastApp", "theme"]);
    for (const wrong of [{ ...start, idleMinutes: 0 }, { ...start, idleMinutes: 2.5 }, { ...start, idleMinutes: 1441 }, { ...start, idleMinutes: "5" }, { ...start, language: "fr" }, { ...start, theme: "auto" }, { ...start, lockWithLastApp: 1 }, { idleMinutes: 5 }, { ...start, extra: 1 }, [], null, "x", Object.create(start)]) check.equal(isSettings(wrong), false);
    // Every choice has words in both languages.
    for (const dictionary of [en, es]) {
      for (const minutes of IDLE_CHOICES) check.ok(dictionary.idleChoice(minutes).length > 0); for (const code of LANGUAGE_CHOICES) check.ok(dictionary.languageChoice(code).length > 0);
    }
    check.deepEqual(IDLE_CHOICES.map(minutes => en.idleChoice(minutes)), ["1 minute", "5 minutes", "15 minutes", "30 minutes", "1 hour", "4 hours"]); check.deepEqual(IDLE_CHOICES.map(minutes => es.idleChoice(minutes)), ["1 minuto", "5 minutos", "15 minutos", "30 minutos", "1 hora", "4 horas"]);
    check.deepEqual(LANGUAGE_CHOICES.map(code => en.languageChoice(code)), ["System", "English", "Español"]);
    // A theme chosen in an older version stays stored as it was; the settings screen offers no theme.
    check.equal("themeChoice" in en || "themeTitle" in es, false);
  }

  // ---- the generator: its length, its switches, and fair random numbers ---------------------------------------------------------------------------------------
  {
    check.deepEqual(DEFAULT_GENERATOR, { length: 20, symbols: true, numbers: true, uppercase: true }); check.deepEqual([LENGTH_MIN, LENGTH_MAX], [8, 64]);
    check.deepEqual([clampLength(20), clampLength(3), clampLength(500), clampLength(7.6), clampLength(Number.NaN), clampLength(Infinity), clampLength(-5)], [20, 8, 64, 8, 20, 20, 8]);
    const has = (text, set) => [...text].some(char => set.includes(char));
    for (const symbols of [true, false]) for (const numbers of [true, false]) for (const uppercase of [true, false]) {
      const options = { length: 24, symbols, numbers, uppercase }, allowed = alphabets(options).join("");
      for (let i = 0; i < 25; i++) {
        const password = generate(options);
        check.equal(password.length, 24); check.equal([...password].every(char => allowed.includes(char)), true); check.equal(has(password, LOWER), true);
        check.equal(has(password, UPPER), uppercase); check.equal(has(password, NUMBERS), numbers); check.equal(has(password, SYMBOLS), symbols);
      }
    }
    check.deepEqual(alphabets({ length: 20, symbols: false, numbers: false, uppercase: false }), [LOWER]);
    for (const length of [8, 9, 20, 33, 64]) check.equal(generate({ ...DEFAULT_GENERATOR, length }).length, length);
    check.equal(generate({ ...DEFAULT_GENERATOR, length: 1 }).length, 8); check.equal(generate({ ...DEFAULT_GENERATOR, length: 1000 }).length, 64); check.equal(generate(DEFAULT_GENERATOR).length, 20);
    check.equal(new Set(Array.from({ length: 50 }, () => generate(DEFAULT_GENERATOR))).size, 50);
    // With a stand-in for the random numbers the result is what the algorithm says: one of each set, the rest from all of them, then a shuffle.
    check.equal(generate({ length: 8, symbols: false, numbers: false, uppercase: false }, () => 0), "aaaaaaaa");
    check.equal(generate({ length: 8, symbols: true, numbers: true, uppercase: true }, limit => limit - 1).length, 8);
    const asked = []; generate({ length: 8, symbols: false, numbers: true, uppercase: false }, limit => { asked.push(limit); return 0; });
    check.deepEqual(asked.slice(0, 2), [26, 10]); check.equal(asked.slice(2, 8).every(limit => limit === 36), true); check.deepEqual(asked.slice(8), [8, 7, 6, 5, 4, 3, 2]);
    const draws = new Array(6).fill(0); for (let i = 0; i < 6000; i++) draws[randomBelow(6)]++;
    check.equal(draws.every(count => count > 850 && count < 1150), true); check.equal(randomBelow(1), 0);
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 33]) assert.throws(() => randomBelow(bad), RangeError); counts.checks += 5;
  }

  // ---- the list: what a search and a filter show, and what the menu counts --------------------------------------------------------------------------------
  {
    const row = (title, kind, extra = {}) => ({ id: title, kind, title, favorite: false, version: 1, updatedAt: "", detail: "", count: 0, search: title.toLowerCase(), ...extra });
    const list = [row("Northwind Mail", "key", { favorite: true, search: "northwind mail\nalex.rivera@northwind.example" }), row("Northside Gym", "key", { search: "northside gym\nalex.rivera" }), row("Atlas Card", "card"), row("Home Wi-Fi", "note", { favorite: true }), row("Sprout", "env")];
    // Pinned entries are at the top; each group keeps the order received.
    check.deepEqual(visible(list, "all", "").map(entry => entry.title), ["Northwind Mail", "Home Wi-Fi", "Northside Gym", "Atlas Card", "Sprout"]);
    check.deepEqual(visible(list, "pinned", "").map(entry => entry.title), ["Northwind Mail", "Home Wi-Fi"]); check.deepEqual(visible(list, "card", "").map(entry => entry.title), ["Atlas Card"]); check.deepEqual(visible(list, "key", "").map(entry => entry.title), ["Northwind Mail", "Northside Gym"]);
    // A filter of an older version (a stored kind) is everything.
    for (const old of ["login", "doc", "custom", "apikey", "", "nonsense"]) check.deepEqual(visible(list, old, "").map(entry => entry.title), ["Northwind Mail", "Home Wi-Fi", "Northside Gym", "Atlas Card", "Sprout"], old);
    // A search looks through every entry, whatever the filter, over names, usernames and websites, word by word.
    check.deepEqual(visible(list, "card", "north").map(entry => entry.title), ["Northwind Mail", "Northside Gym"]); check.deepEqual(visible(list, "all", "  NORTH  alex.rivera@ ").map(entry => entry.title), ["Northwind Mail"]); check.deepEqual(visible(list, "all", "zzz"), []);
    check.deepEqual(visible(list, "env", "   ").map(entry => entry.title), ["Sprout"]);
    const number = entryCounts(list); check.deepEqual(number, { all: 5, pinned: 2, key: 2, passkey: 0, card: 1, note: 1, env: 1, ssh: 0, signing: 0 }); check.deepEqual(visible(list.map(entry => ({ ...entry, passkey: entry.title === "Home Wi-Fi" })), "passkey", "").map(entry => entry.title), ["Home Wi-Fi"]); check.deepEqual(Object.keys(number), [...FILTERS]);
    check.deepEqual([initial("northwind"), initial("  élan"), initial(""), initial("😀 smile"), initial("ß")], ["N", "É", "?", "😀", "SS"]);
  }

  // ---- the short-value dialog: "Don't show again" is kept on this device, in the app's own folder -------------------------------------------------------------
  {
    const folder = join(scratch, "home", "app-short"), notice = createShortNotice(folder);
    await notice.load(); check.equal(notice.shows(), true); await notice.hide(); check.equal(notice.shows(), false);
    check.equal(JSON.parse(await readFile(join(folder, "short-notice.json"), "utf8")).hidden, true);
    const again = createShortNotice(folder); check.equal(again.shows(), true); await again.load(); check.equal(again.shows(), false);
    await writeFile(join(folder, "short-notice.json"), "not json"); const broken = createShortNotice(folder); await broken.load(); check.equal(broken.shows(), true);
    await writeFile(join(folder, "short-notice.json"), JSON.stringify({ hidden: "yes" })); await broken.load(); check.equal(broken.shows(), true);
    await writeFile(join(scratch, "file-short"), "x"); const stuck = createShortNotice(join(scratch, "file-short", "app")); await stuck.load(); await stuck.hide(); check.equal(stuck.shows(), false);
  }

  // ---- the first-open tips: dismissed once, kept in the app's own folder ----------------------------------------------------------------------------------
  {
    const folder = join(scratch, "home", "app"), tips = createTour(folder);
    await tips.load(); check.equal(tips.pending(), true); await tips.dismiss(); check.equal(tips.pending(), false);
    check.equal(JSON.parse(await readFile(join(folder, "tour.json"), "utf8")).dismissed, true);
    const again = createTour(folder); check.equal(again.pending(), true); await again.load(); check.equal(again.pending(), false);
    await writeFile(join(folder, "tour.json"), "not json"); const broken = createTour(folder); await broken.load(); check.equal(broken.pending(), true);
    await writeFile(join(folder, "tour.json"), JSON.stringify({ dismissed: "yes" })); await broken.load(); check.equal(broken.pending(), true);
    await writeFile(join(folder, "tour.json"), JSON.stringify([true])); await broken.load(); check.equal(broken.pending(), true);
    // A folder that cannot be written still counts for this run.
    await writeFile(join(scratch, "file"), "x"); const stuck = createTour(join(scratch, "file", "app")); await stuck.load(); await stuck.dismiss(); check.equal(stuck.pending(), false);
    // The app's folder is inside the home, beside the service's own and not one of them.
    const home = join(scratch, "vault-home");
    check.equal(dataFolder(home), join(home, "app")); check.equal(dirname(dataFolder(home)), home); check.equal(SERVICE_FOLDERS.includes("app"), false);
    check.deepEqual([...SERVICE_FOLDERS].sort(), ["bin", "logs", "run", "secrets", "store", "sync"]);
    await mkdir(dataFolder(home), { recursive: true }); await rm(home, { recursive: true, force: true });
  }
} finally { await rm(scratch, { recursive: true, force: true }); }
