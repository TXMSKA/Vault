import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { loadListWidth } from "../dist/main/list-width.js";
import { DEFAULT_SIZE, fitSize, isWindowSize, loadWindowSize } from "../dist/main/window-size.js";
import { mkdtemp, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import { createReopen, quitWhenIdle, showsUnreached, UNREACHED_MS } from "../dist/main/quit.js";
import { SHAPES, accepts } from "../dist/main/validate.js";
import { CSP, ORIGIN, resolveRequest, serve } from "../dist/main/protocol.js";
import { route, toView } from "../dist/main/prompts.js";
import { createSync, quantumConfig } from "../dist/main/sync.js";
import { readBackup, writeKit, kitName } from "../dist/main/files.js";
import { resolveLanguage, THEME } from "../dist/main/theme.js";
import { parseArgs } from "../dist/main/args.js";
import { codeOf } from "../dist/main/link.js";
import { createEntries } from "../dist/main/entries.js";
import { clockLeft, commandLine, commandsShown, keyLines, minutesLeft, pathCuts, shortNames, SHORT_VALUE, visible, visiblePath, withoutBuild } from "../dist/renderer/text.js";
import { COLOURS, contrast, GLYPHS, shades, worn } from "../dist/renderer/tile.js";
import { pinnedCount, rebased, visible as visibleEntries } from "../dist/renderer/filter.js";
import { FAMILIES } from "../dist/renderer/kinds.js";
import { REQUEST_WIDTH, bringToFront, enterRequestShape, entersRequestMode, leaveRequestShape, requestSize } from "../dist/main/request-window.js";
import { en, es } from "../dist/renderer/i18n.js";
import { draw, fold, matching, PICK_LIST_HEIGHT, PICK_ROWS } from "../dist/renderer/pick.js";
import { recoveryKit } from "../../client/dist/index.js";
import { runInNewContext } from "node:vm";

// The window's pure parts: what the bridge accepts, what the protocol serves, which prompt shows, the kit and the words. Every value is synthetic.
export const counts = { checks: 0 };
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "doesNotMatch", "ok", "rejects"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const scratch = await mkdtemp(join(resolve(tmpdir()), "app-units-"));
const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e", other = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const password = "synthetic-long-password-1", short = "too short";
try {
  const layoutFolder = join(scratch, "layout");
  const layout = await loadListWidth(layoutFolder);
  check.equal(layout.get(), 300);
  await Promise.all([layout.save(420), layout.save(336)]);
  check.equal((await loadListWidth(layoutFolder)).get(), 336);
  for (const invalid of ["junk", "42", "null", '"300"']) {
    await writeFile(join(layoutFolder, "list-width.json"), invalid);
    check.equal((await loadListWidth(layoutFolder)).get(), 300);
  }
  // The full window's size is kept between starts; a missing, broken or out-of-range file opens at 920 by 640, and a size is fitted to the screen.
  const sized = await loadWindowSize(layoutFolder);
  check.deepEqual(sized.get(), DEFAULT_SIZE);
  await Promise.all([sized.save({ width: 1200, height: 800, maximized: false }), sized.save({ width: 1000, height: 700, maximized: true })]);
  check.deepEqual((await loadWindowSize(layoutFolder)).get(), { width: 1000, height: 700, maximized: true });
  for (const invalid of ["junk", "null", "[]", '{"width":1000,"height":700}', '{"width":359,"height":700,"maximized":false}', '{"width":1000,"height":335,"maximized":false}', '{"width":1000.5,"height":700,"maximized":false}', '{"width":1000,"height":700,"maximized":"no"}', '{"width":1000,"height":700,"maximized":false,"x":1}']) {
    await writeFile(join(layoutFolder, "window-size.json"), invalid);
    check.deepEqual((await loadWindowSize(layoutFolder)).get(), DEFAULT_SIZE, invalid);
  }
  check.equal(isWindowSize({ width: 360, height: 336, maximized: false }), true);
  await sized.save({ width: 100, height: 100, maximized: false }); check.deepEqual(sized.get(), { width: 1000, height: 700, maximized: true }, "a size under the minimum is not kept");
  check.deepEqual(fitSize({ width: 2400, height: 1600, maximized: false }, { width: 1920, height: 1040 }), { width: 1920, height: 1040 });
  check.deepEqual(fitSize({ width: 1000, height: 700, maximized: false }, { width: 1920, height: 1040 }), { width: 1000, height: 700 });
  check.deepEqual(fitSize({ width: 1000, height: 700, maximized: false }, { width: 300, height: 300 }), { width: 360, height: 336 });
  check.equal(accepts("setListWidth", { width: 240 }), true);
  for (const width of [239, null, 300.5, "300", Infinity]) check.equal(accepts("setListWidth", { width }), false);
  check.equal(accepts("setListWidth", { width: 300, extra: true }), false);
  { const id = "00000000-0000-4000-8000-000000000001"; check.equal(accepts("approveAllHeld", { ids: [id] }), true); check.equal(accepts("approveAll", { ids: [id], password: "synthetic" }), true); for (const ids of [[], ["../.."], id, Array(65).fill(id), undefined]) check.equal(accepts("approveAllWithHello", { ids }), false); check.equal(accepts("approveAll", { password: "synthetic" }), false); }
  for (const call of ["entryAttach", "entryPaste", "entryDiscard"]) { check.equal(accepts(call, undefined), true); check.equal(accepts(call, {}), false); }
  check.equal(accepts("entryAttachDropped", { path: "C:\\synthetic.keystore" }), true);
  for (const path of ["", "x".repeat(4097), "x\0y", 1]) check.equal(accepts("entryAttachDropped", { path }), false);
  check.equal(accepts("entryAttachDropped", { file: "x" }), false);
  check.equal(accepts("entryDownload", { id: uuid, file: other }), true);
  for (const value of [{ id: uuid }, { id: uuid, file: "x" }, { id: "x", file: other }, { id: uuid, file: other, path: "x" }]) check.equal(accepts("entryDownload", value), false);
  const document = { id: uuid, kind: "note", title: "Synthetic", favorite: false, fields: [] };
  // The window speaks in five families; a stored kind is not one of them, and only a Key carries apps.
  for (const kind of ["key", "card", "note", "env"]) check.equal(accepts("entrySave", { entry: { ...document, kind, fields: kind === "env" ? [] : [] }, expected: 0 }), true, kind);
  for (const kind of ["login", "doc", "custom", "apikey", "", 1]) check.equal(accepts("entrySave", { entry: { ...document, kind }, expected: 0 }), false, String(kind));
  for (const apps of [[], ["lyra"], ["lyra", "hivem1nd", "some-app"]]) check.equal(accepts("entrySave", { entry: { ...document, kind: "key", apps }, expected: 0 }), true);
  for (const apps of [null, "lyra", ["Lyra"], ["a"], ["lyra", "lyra"], [1], Array.from({ length: 21 }, (_, at) => `app-${at}`)]) check.equal(accepts("entrySave", { entry: { ...document, kind: "key", apps }, expected: 0 }), false);
  for (const kind of ["card", "note", "env"]) check.equal(accepts("entrySave", { entry: { ...document, kind, apps: ["lyra"] }, expected: 0 }), false, "Only a Key has apps");
  for (const files of [[], [other], Array(50).fill(other)]) check.equal(accepts("entrySave", { entry: { ...document, files }, expected: 0 }), true);
  for (const files of [null, "x", ["x"], Array(51).fill(other)]) check.equal(accepts("entrySave", { entry: { ...document, files }, expected: 0 }), false);
  const envInput = { ...document, kind: "env", fields: [{ id: "EXAMPLE", name: "EXAMPLE", secret: true, value: "é".repeat(7) }] };
  check.equal(accepts("entrySave", { entry: envInput, expected: 0, shortNotice: "hide" }), true, "A short environment save can carry the notice preference");
  check.equal(accepts("entrySave", { entry: envInput, expected: 0, shortNotice: "confirm" }), true);
  for (const value of [undefined, "é".repeat(8), ""]) {
    check.equal(accepts("entrySave", { entry: { ...envInput, fields: [{ ...envInput.fields[0], value }] }, expected: 0, shortNotice: "hide" }), false);
  }
  check.equal(accepts("entrySave", { entry: document, expected: 0, shortNotice: "hide" }), false);
  for (const icon of ["", "glyph:bot:#e5a06a", "glyph:letter:#000000"]) check.equal(accepts("entrySave", { entry: { ...document, icon }, expected: 0 }), true);
  for (const icon of [null, "bot", "glyph:bot:orange", "image:PHN2Zz4=", "x".repeat(40000)]) check.equal(accepts("entrySave", { entry: { ...document, icon }, expected: 0 }), false);
  // Every icon and colour of the picker has a name of its own in both languages, and is seen on its square, as is any colour a person picks.
  for (const t of [en, es]) { check.equal(new Set(GLYPHS.map(name => t.glyphName(name))).size, 24); check.equal(GLYPHS.some(name => t.glyphName(name) === t.iconLabel), false); check.equal(new Set(COLOURS.map((_, at) => t.colourName(at))).size, COLOURS.length); }
  for (const colour of [...COLOURS, "#000000", "#0000ff", "#400000", "#7f7f7f", "#ffffff"]) { const { ground, ink } = shades(colour); check.equal(contrast(ink, ground) >= 4.5, true, colour); }
  check.deepEqual([worn(null), worn(""), worn("glyph:bot:#e5a06a"), worn("image:abcd")], [undefined, undefined, { glyph: "bot", colour: "#e5a06a" }, { picture: "abcd" }]);
  check.equal(accepts("entrySave", { entry: envInput, expected: 0, shortNotice: "other" }), false);
  check.equal(accepts("hideShortNotice", undefined), false);
  // ---- the bridge's arguments: exactly the keys of the call, each one within its cap -------------------------------------------------------
  const accountCalls = ["accountStatus", "accountDisconnect", "localStatus", "localChange", "localRetry", "localDefault", "localChooseJoin", "localCancelJoin", "localJoin", "syncSignIn", "syncSignInOpen", "syncWait", "syncCancel", "syncEnable", "syncJoin", "syncNow", "syncAcceptance", "syncAcceptanceOpen", "syncAcceptanceWait"];
  const bridge = ["state", "onState", "create", "chooseBackup", "restoreBackup", "restoreInto", "unlock", "unlockWithHello", "recover", "lock", "saveRecoverySheet", "printRecoverySheet", "finishSetup", "approveRun", "approveRunWithHello", "allowAll", "allowAllWithHello", "stopAllowAll", "automaticApprovals", "approvalRules", "revokeApprovalRule", "allowImport", "allowImportWithHello", "dismissPrompt", "askAnswer", "askChoose", "askDropped", "askRemove", "pickApprove", "pickApproveWithHello", "entries", "entryOpen", "entryReveal", "entryCopy", "entryCopySelection", "entryCode", "entryCopyCode", "entryOpenSite", "entryFavorite", "entrySave", "entryRemove", "entryUndo", "saveSettings", "enableHello", "changePassword", "disableHello", "dismissTour", "cancelClose", "confirmClose", "interact", "retry", "minimize", "toggleMaximize", "installUpdate", "checkUpdate", "close", ...accountCalls, "exportBackup", "exportCancel", "keyApprove", "keyApproveWithHello", "keyRevoke", "keyUsage", "remotePairStart", "remotePairWait", "remotePairCancel", "remotePhones", "remotePhoneRemove", "remotePhoneRename", "syncConflicts", "syncConflictRestore", "syncConflictDismiss", "apps", "appAllow", "appRevoke", "importEnv", "fitRequest", "openVault"];
  const preload = await readFile(new URL("../dist/preload/preload.cjs", import.meta.url), "utf8");
  let exposed, filePath = "", invoked = [];
  const dropped = {};
  runInNewContext(preload, { exports: {}, require: name => { check.equal(name, "electron"); return { contextBridge: { exposeInMainWorld: (_name, value) => { exposed = value; } }, ipcRenderer: { invoke: async (...args) => { invoked.push(args); return { ok: true }; } }, webUtils: { getPathForFile: file => { check.equal(file, dropped); return filePath; } } }; } });
  check.equal((await exposed.entryAttachDropped(dropped)).code, "invalid"); check.equal(invoked.length, 0);
  filePath = "C:\\synthetic.keystore"; await exposed.entryAttachDropped(dropped); check.equal(invoked[0][0], "vault:entryAttachDropped"); check.equal(invoked[0][1].path, filePath);
  filePath = ""; check.equal((await exposed.importDropped(dropped)).code, "invalid"); check.equal(invoked.length, 1);
  filePath = "C:/synthetic.1pux"; await exposed.importDropped(dropped); check.equal(invoked[1][0], "vault:importDropped"); check.equal(invoked[1][1].path, filePath);
  // The update check takes nothing and answers a result: one channel, no payload, and it is not one of the silent calls.
  await exposed.checkUpdate(); check.deepEqual(invoked.at(-1), ["vault:checkUpdate", undefined]); check.equal(SHAPES.checkUpdate, null);
  check.equal(accepts("checkUpdate", undefined), true); check.equal(accepts("checkUpdate", {}), false); check.equal(accepts("checkUpdate", null), false);
  check.match(await readFile(new URL("../src/main/ipc.ts", import.meta.url), "utf8"), /SILENT = new Set<Call>\(\[(?:(?!checkUpdate)[^\]])*\]\)/);
  // The preload stands alone, so its channels are written out there and the main process knows them from SHAPES: they must be the same set.
  const named = [...preload.matchAll(/call\("([A-Za-z]+)"/g)].map(match => match[1]).sort();
  check.deepEqual(named, Object.keys(SHAPES).sort());
  for (const name of bridge) check.ok(preload.includes(`${name}:`) || preload.includes(`${name}(`), name);
  check.equal([...preload.matchAll(/ipcRenderer\.(invoke|on|removeListener|send|sendSync)\(/g)].map(match => match[1]).sort().join(), "invoke,on,removeListener");
  check.match(preload, /Object\.freeze\(bridge\)/); check.doesNotMatch(preload, /require\((?!"electron")/);
  check.deepEqual(quantumConfig({}), { api: "https://quantum.txmska.com", site: "https://cosmic.txmska.com" }); check.deepEqual(quantumConfig({ VAULT_QUANTUM_API: "http://127.0.0.1:1", VAULT_QUANTUM_SITE: "http://127.0.0.1:2" }), { api: "http://127.0.0.1:1", site: "http://127.0.0.1:2" });
  check.equal(accepts("keyApprove", { id: crypto.randomUUID(), password: "x" }), true); check.equal(accepts("keyApprove", { id: "nope", password: "x" }), false); check.equal(accepts("keyApproveWithHello", { id: crypto.randomUUID() }), true);
  // The pick answers take the prompt, the chosen entry (both ids), the label the card showed and, for the password, the password; nothing else.
  check.equal(accepts("pickApprove", { id: uuid, entry: other, label: "Key", password: "x" }), true); check.equal(accepts("pickApprove", { id: uuid, entry: "nope", label: "Key", password: "x" }), false); check.equal(accepts("pickApprove", { id: uuid, label: "Key", password: "x" }), false); check.equal(accepts("pickApprove", { id: uuid, entry: other, label: "Key", password: "" }), false); check.equal(accepts("pickApprove", { id: uuid, entry: other, label: "Key", password: "x", extra: 1 }), false);
  check.equal(accepts("pickApprove", { id: uuid, entry: other, password: "x" }), false); check.equal(accepts("pickApprove", { id: uuid, entry: other, label: "x".repeat(501), password: "x" }), false); check.equal(accepts("pickApprove", { id: uuid, entry: other, label: 1, password: "x" }), false);
  check.equal(accepts("pickApproveWithHello", { id: uuid, entry: other, label: "Key" }), true); check.equal(accepts("pickApproveWithHello", { id: uuid, entry: other }), false); check.equal(accepts("pickApproveWithHello", { id: uuid, label: "Key" }), false); check.equal(accepts("pickApproveWithHello", { id: uuid, entry: other, label: "Key", password: "x" }), false);
  // The typed-secret answer takes the prompt, `once` or `save`, and one to 32 values of at most 64 KiB, empty ones included; nothing else.
  check.equal(accepts("askAnswer", { id: uuid, action: "once", values: [""] }), true); check.equal(accepts("askAnswer", { id: uuid, action: "save", values: ["a", "b"] }), true);
  check.equal(accepts("askAnswer", { id: uuid, action: "save", values: ["x".repeat(65536)] }), true); check.equal(accepts("askAnswer", { id: uuid, action: "save", values: ["x".repeat(65537)] }), false);
  check.equal(accepts("askAnswer", { id: uuid, action: "save", values: [] }), true); check.equal(accepts("askAnswer", { id: uuid, action: "save", values: Array(33).fill("") }), false); check.equal(accepts("askAnswer", { id: uuid, action: "save", values: [1] }), false);
  check.equal(accepts("askDropped", { id: uuid, index: 0, path: "C:/synthetic.pem" }), true);
  for (const input of [{ id: uuid, index: 0 }, { id: uuid, index: 0, path: "" }, { id: uuid, index: 32, path: "C:/a" }, { id: "nope", index: 0, path: "C:/a" }]) check.equal(accepts("askDropped", input), false);
  for (const call of ["askChoose", "askRemove"]) {
    check.equal(accepts(call, { id: uuid, index: 0 }), true); check.equal(accepts(call, { id: uuid, index: 31 }), true);
    for (const input of [{ id: uuid, index: 32 }, { id: uuid, index: -1 }, { id: uuid, index: 0.5 }, { id: "nope", index: 0 }, { id: uuid }, { id: uuid, index: 0, path: "C:/synthetic" }]) check.equal(accepts(call, input), false);
  }
  check.equal(accepts("askAnswer", { id: uuid, action: "keep", values: ["a"] }), false); check.equal(accepts("askAnswer", { id: "nope", action: "once", values: ["a"] }), false); check.equal(accepts("askAnswer", { id: uuid, action: "once" }), false); check.equal(accepts("askAnswer", { id: uuid, action: "once", values: ["a"], password: "x" }), false);
  check.equal(accepts("keyRevoke", { app: "lyra", entry: crypto.randomUUID() }), true); check.equal(accepts("keyRevoke", { app: "Lyra!", entry: crypto.randomUUID() }), false); check.equal(accepts("keyRevoke", { app: "lyra" }), false); check.equal(accepts("keyUsage", undefined), true); check.equal(accepts("keyUsage", {}), false);
  // The request window: its height is a whole number the window reports; nothing else crosses.
  check.equal(accepts("fitRequest", { id: uuid, height: 380 }), true); check.equal(accepts("fitRequest", { id: uuid, height: 1 }), true);
  for (const height of [300.5, -1, 0, 1e9, "300", null, NaN]) check.equal(accepts("fitRequest", { id: uuid, height }), false);
  check.equal(accepts("fitRequest", { id: uuid, height: 300, extra: 1 }), false); check.equal(accepts("fitRequest", { height: 300 }), false); check.equal(accepts("fitRequest", undefined), false);
  check.equal(accepts("openVault", undefined), true); check.equal(accepts("openVault", {}), false);
  // The request window opens only for a start for requests that nobody opened, hidden, with a request that can be drawn.
  const base = { promptsOnly: true, openedByHand: false, visible: false, hasPrompt: true };
  check.equal(entersRequestMode(base), true);
  for (const change of [{ promptsOnly: false }, { openedByHand: true }, { visible: true }, { hasPrompt: false }]) check.equal(entersRequestMode({ ...base, ...change }), false);
  check.equal(REQUEST_WIDTH, 440);
  // The request window stays above the others while it has that shape; the full window is only brought there, on a stand-in window.
  {
    const calls = [], stand = new Proxy({}, { get: (_target, name) => (...args) => { calls.push(["setAlwaysOnTop", "show", "focus"].includes(name) ? [name, ...args] : [name]); } });
    const front = () => calls.filter(([name]) => ["setAlwaysOnTop", "show", "focus"].includes(name));
    enterRequestShape(stand, { width: 440, height: 300 }); check.deepEqual(front(), [["setAlwaysOnTop", true]]);
    calls.length = 0; leaveRequestShape(stand, { width: 920, height: 640 }); check.deepEqual(front(), [["setAlwaysOnTop", false]]);
    calls.length = 0; bringToFront(stand); check.deepEqual(calls, [["setAlwaysOnTop", true], ["show"], ["focus"], ["setAlwaysOnTop", false]]);
  }
  check.deepEqual(requestSize(344, { width: 1920, height: 1040 }), { width: 440, height: 380 });
  check.deepEqual(requestSize(10, { width: 1920, height: 1040 }), { width: 440, height: 136 });
  check.deepEqual(requestSize(4000, { width: 1920, height: 1040 }), { width: 440, height: 1040 });
  check.deepEqual(requestSize(344, { width: 400, height: 1040 }), { width: 400, height: 380 });
  check.deepEqual(requestSize(343.6, { width: 1920, height: 1040 }), { width: 440, height: 380 });
  // The commands shown: the first three, and how many stay hidden behind "+N more".
  for (const [count, shown, hidden] of [[1, 1, 0], [3, 3, 0], [4, 3, 1], [10, 3, 7]]) { const list = Array.from({ length: count }, (_, i) => ["c" + i]); const got = commandsShown(list); check.equal(got.shown.length, shown); check.equal(got.hidden, hidden); check.deepEqual(got.shown, list.slice(0, shown)); }
  check.deepEqual(commandsShown(Array.from({ length: 10 }, () => ["x"]), Infinity).hidden, 0);
  const disconnect = { removeCopies: false, signOut: true };
  check.equal(accepts("accountDisconnect", disconnect), true);
  for (const bad of [{ removeCopies: "no", signOut: true }, { removeCopies: false }, { ...disconnect, path: "C:/example" }, { ...disconnect, email: "ana.ruiz@example.com" }, { ...disconnect, file: "example" }]) check.equal(accepts("accountDisconnect", bad), false);
  for (const call of ["syncJoin", "localJoin"]) {
    check.equal(accepts(call, { password: "x" }), true);
    check.equal(accepts(call, { recovery: "ABCD" }), true);
    for (const bad of [{ password: "", recovery: "ABCD" }, { password: "" }, {}, { password: "x", selection: uuid }, { password: "x", via: "folder" }, { recovery: "x", path: "C:/example" }, { recovery: "x", url: "https://example.invalid/" }, { recovery: "x", name: "Example" }]) check.equal(accepts(call, bad), false);
  }
  for (const call of accountCalls.filter(name => !["localJoin", "syncJoin", "accountDisconnect"].includes(name))) {
    check.equal(accepts(call, undefined), true, call);
    for (const bad of [{}, { id: uuid }, { revision: 1 }, { path: "C:/example" }, { name: "Example" }, { url: "https://example.invalid/" }]) check.equal(accepts(call, bad), false, call);
  }
  for (const call of ["syncStatus", "syncChooseFolder", "syncSetup", "syncMove", "syncLeave", "syncSignOut"]) {
    check.equal(accepts(call, undefined), false);
    check.equal(Object.hasOwn(exposed, call), false);
  }
  {
    const opened = [], calls = [], polls = [];
    let url = "https://cosmic.example.invalid/", flow = "flow-root", refreshed = 0, blocked = false;
    const source = { signedIn: true, email: "ana.ruiz@example.com", displayName: "Ana Ruiz", sync: true, storage: null, lastSynced: null, computers: 2, pending: 2, conflicts: 0, problem: "sync_acceptance_required", managedSync: true, storageStale: false };
    const quantum = {
      acceptance: async () => { calls.push("acceptance"); if (blocked) throw { code: "invalid" }; return { url, id: flow }; },
      poll: (id, signal) => new Promise(resolve => { polls.push({ id, signal }); signal.addEventListener("abort", () => resolve({ account: "late@example.invalid" }), { once: true }); polls.at(-1).finish = resolve; }),
      cancelAcceptance: async id => { calls.push(`cancel:${id}`); return { ok: true }; },
    };
    const sync = createSync({ allowed: () => true, service: () => ({ account: { status: async () => source }, sync: { now: async () => { calls.push("now"); throw new Error("acceptance must not retry sync"); }, quantum } }), quantum: () => undefined, openUrl: async value => { opened.push(value); }, chooseFolder: async () => undefined, refresh: async () => { refreshed++; } });
    const account = (await sync.accountStatus()).account;
    check.equal(account.problem, "sync_acceptance_required"); check.equal(account.managedSync, true); check.equal(account.computers, 2);
    check.deepEqual(opened, []);
    check.equal((await sync.acceptance()).ok, true); check.deepEqual(opened, ["https://cosmic.example.invalid/"]); check.equal(calls.filter(item => item === "acceptance").length, 1);
    check.equal((await sync.openAcceptance()).ok, true); check.deepEqual(opened, ["https://cosmic.example.invalid/", "https://cosmic.example.invalid/"]); check.equal(calls.filter(item => item === "acceptance").length, 1);
    const spin = async until => { for (let i = 0; i < 20 && !until(); i++) await Promise.resolve(); check.equal(until(), true); };
    let early; const waiting = sync.acceptanceWait().then(result => { early = result; return result; });
    await spin(() => polls.length === 1); check.equal(polls[0].id, "flow-root");
    sync.foreground(false); await spin(() => polls[0].signal.aborted); for (let i = 0; i < 5; i++) await Promise.resolve();
    check.equal(early, undefined); check.equal(polls.length, 1); check.equal(refreshed, 0);
    sync.foreground(true); await spin(() => polls.length === 2); check.equal(early, undefined); check.equal(polls[1].id, "flow-root");
    source.problem = null; polls[1].finish({ account: source.email });
    check.deepEqual(await waiting, { ok: true });
    const accepted = (await sync.accountStatus()).account;
    check.equal(accepted.problem, null); check.equal(accepted.pending, 2); check.equal(refreshed, 1); check.equal(calls.includes("now"), false); check.equal(source.pending, 2);
    url = "https://cosmic.example.invalid/es/"; flow = "flow-es"; check.equal((await sync.acceptance()).ok, true); check.equal(opened.at(-1), "https://cosmic.example.invalid/es/");
    const second = sync.acceptanceWait(); await spin(() => polls.length === 3); check.equal(polls[2].id, "flow-es");
    check.equal((await sync.cancel()).ok, true); check.equal((await second).code, "cancelled"); check.equal(calls.includes("cancel:flow-es"), true); check.equal((await sync.openAcceptance()).code, "not_found");
    const openedBefore = opened.length;
    for (const [badUrl, badId] of [["javascript:alert(1)", "bad-script"], ["https://person@example.invalid/es/", "bad-user"], ["file:///C:/synthetic", "bad-file"]]) { url = badUrl; flow = badId; check.equal((await sync.acceptance()).code, "invalid", badId); check.equal(calls.includes(`cancel:${badId}`), true, badId); }
    check.equal(opened.length, openedBefore);
    blocked = true; check.equal((await sync.acceptance()).code, "invalid"); check.equal(opened.length, openedBefore);
    source.managedSync = false; source.problem = "sync_plan_required"; check.equal((await sync.accountStatus()).account.managedSync, false);
    source.problem = "sync_signin_required"; check.equal((await sync.accountStatus()).account.problem, "sync_signin_required"); check.equal(opened.length, openedBefore);
  }
  {
    const opened = [], calls = [];
    let finish, chosen, picker, allowed = true, refreshed = 0, joinFails = false, cosmicSync = false;
    let folder = { path: "C:/example/Vault", isDefault: true, revision: 1, state: "ready", problem: null };
    const client = {
      account: { status: async () => ({ signedIn: true, sync: cosmicSync }), disconnect: async input => { calls.push(["disconnect", input]); cosmicSync = false; return { signedIn: false, sync: cosmicSync }; } },
      local: {
        status: async () => folder,
        inspect: async (path, purpose) => {
          calls.push(["inspect", path, purpose]);
          return { path, selection: uuid };
        },
        change: async (selection, revision) => { calls.push(["change", selection, revision]); folder = { ...folder, path: chosen, isDefault: false, revision: 2 }; },
        default: async revision => { calls.push(["default", revision]); folder = { ...folder, path: "C:/example/Vault", isDefault: true, revision: 3, state: "ready" }; },
        retry: async revision => { calls.push(["retry", revision]); return folder; },
        join: async (selection, input) => { calls.push(["join", selection, Object.hasOwn(input, "password")]); if (joinFails) throw { code: "locked" }; },
      },
      sync: { setupQuantum: async () => { calls.push(["setup"]); cosmicSync = true; }, quantum: {
        signIn: async () => { calls.push(["signIn"]); return { url: "https://cosmic.example.invalid/authorize/", id: uuid }; },
        wait: async () => new Promise(resolve => { finish = resolve; }),
        signOut: async () => { calls.push(["signOut"]); },
      } },
    };
    const sync = createSync({ allowed: () => allowed, service: () => client, quantum: () => quantumConfig({}), openUrl: async value => { opened.push(value); }, chooseFolder: async () => picker ?? chosen, refresh: async () => { refreshed++; } });
    check.deepEqual(await sync.localChange(), { ok: false, code: "cancelled" });
    check.deepEqual(await sync.localChooseJoin(), { ok: false, code: "cancelled" });
    check.deepEqual(calls, []);
    const pick = Promise.withResolvers();
    picker = pick.promise;
    const moving = sync.localChange();
    check.equal((await sync.enable()).code, "busy");
    pick.resolve(undefined);
    check.equal((await moving).code, "cancelled");
    picker = undefined;
    chosen = "C:/example/External";
    // With Cosmic sync on nothing is refused: the folder changes, and the account side is left as it was.
    cosmicSync = true;
    const withSync = await sync.localChange();
    check.equal(withSync.ok, true); check.equal(withSync.local.path, chosen); check.equal(withSync.local.isDefault, false);
    check.equal(cosmicSync, true);
    check.deepEqual(calls.splice(0), [["inspect", chosen, "move"], ["change", uuid, 1]]);
    // Returning to the default folder with sync on: the folder returns, Cosmic is not touched.
    folder = { ...folder, state: "missing" };
    const backHome = await sync.localDefault();
    check.equal(backHome.ok, true); check.equal(backHome.local.isDefault, true); check.equal(cosmicSync, true);
    check.deepEqual(calls.splice(0), [["default", 2]]);
    // Turning sync on with an external folder: the folder stays, only the sync starts.
    cosmicSync = false; folder = { path: chosen, isDefault: false, revision: 4, state: "ready", problem: null };
    const turnedOn = await sync.enable();
    check.equal(turnedOn.ok, true); check.equal(turnedOn.account.sync, true);
    check.deepEqual(calls.splice(0), [["setup"]]);
    check.equal((await sync.localStatus()).local.path, chosen); check.equal((await sync.localStatus()).local.isDefault, false);
    // Turning sync off with an external folder: the folder stays in use.
    const turnedOff = await sync.disconnect({ removeCopies: true, signOut: false });
    check.equal(turnedOff.ok, true); check.equal(turnedOff.account.sync, false);
    check.deepEqual(calls.splice(0), [["disconnect", { removeCopies: true, signOut: false }]]);
    check.equal((await sync.localStatus()).local.path, chosen); check.equal((await sync.localStatus()).local.isDefault, false);
    folder = { path: "C:/example/Vault", isDefault: true, revision: 1, state: "ready", problem: null }; cosmicSync = false; refreshed = 0; calls.length = 0;
    check.equal((await sync.localChange()).local.path, chosen);
    check.deepEqual(calls, [["inspect", chosen, "move"], ["change", uuid, 1]]);
    check.equal((await sync.localDefault()).code, "local_changed");
    folder = { ...folder, state: "missing" };
    check.equal((await sync.localRetry()).local.state, "missing");
    check.deepEqual(calls.at(-1), ["retry", 2]);
    check.equal((await sync.localDefault()).local.isDefault, true);
    check.deepEqual(calls.at(-1), ["default", 2]);
    check.deepEqual(await sync.localChooseJoin(), { ok: true, name: join("example", "External") });
    check.deepEqual(calls.at(-1), ["inspect", chosen, "join"]);
    check.equal((await sync.localCancelJoin()).ok, true);
    check.equal((await sync.localJoin({ password: "x" })).code, "no_folder");
    check.equal((await sync.localChooseJoin()).ok, true);
    joinFails = true;
    check.equal((await sync.localJoin({ password: "x" })).code, "locked");
    check.deepEqual(calls.slice(-2), [["join", uuid, true], ["inspect", chosen, "join"]]); // the same folder is kept for another try
    check.equal((await sync.localJoin({ recovery: "ABCD" })).code, "locked");
    joinFails = false;
    check.deepEqual(await sync.localJoin({ recovery: "ABCD" }), { ok: true });
    check.deepEqual(calls.at(-1), ["join", uuid, false]);
    check.equal(refreshed, 1);
    check.equal((await sync.localJoin({ password: "x" })).code, "no_folder");

    const deep = resolve("synthetic", "ancestor", "OneDrive", "Vault");
    chosen = deep;
    check.deepEqual(await sync.localChooseJoin(), { ok: true, name: join("OneDrive", "Vault") });
    const atRoot = join(parse(deep).root, "Vault");
    chosen = atRoot;
    check.deepEqual(await sync.localChooseJoin(), { ok: true, name: "Vault" });
    chosen = undefined;
    check.deepEqual(await sync.localChooseJoin(), { ok: false, code: "cancelled" });
    joinFails = true;
    check.equal((await sync.localJoin({ password: "x" })).code, "locked");
    check.deepEqual(calls.at(-1), ["inspect", atRoot, "join"]);
    joinFails = false;
    check.deepEqual(await sync.localJoin({ password: "x" }), { ok: true });
    const latePick = Promise.withResolvers();
    picker = latePick.promise;
    const picking = sync.localChooseJoin();
    check.equal((await sync.localChooseJoin()).code, "busy");
    check.equal((await sync.localCancelJoin()).ok, true);
    latePick.resolve(deep);
    check.equal((await picking).code, "cancelled");
    check.equal((await sync.localJoin({ password: "x" })).code, "no_folder");
    picker = undefined;
    check.equal((await sync.disconnect(disconnect)).ok, true);
    check.deepEqual(calls.at(-1), ["disconnect", disconnect]);
    check.equal((await sync.openSignIn()).code, "not_found");
    check.equal((await sync.signIn()).ok, true);
    const waiting = sync.wait();
    check.equal((await sync.openSignIn()).ok, true);
    check.deepEqual(opened, Array(2).fill("https://cosmic.example.invalid/authorize/"));
    check.equal(calls.filter(([call]) => call === "signIn").length, 1);
    check.equal((await sync.cancel()).ok, true);
    finish({ account: "ana.ruiz@example.com" });
    check.equal((await waiting).code, "cancelled");
    check.deepEqual(calls.at(-1), ["signOut"]);
    allowed = false;
    const before = calls.length;
    for (const [call, input] of [["accountStatus"], ["disconnect", disconnect], ["localStatus"], ["localChange"], ["localRetry"], ["localDefault"], ["localChooseJoin"], ["localCancelJoin"], ["localJoin", { password: "x" }], ["signIn"], ["openSignIn"], ["wait"], ["cancel"], ["enable"], ["join", { password: "x" }], ["now"], ["acceptance"], ["openAcceptance"], ["acceptanceWait"]]) {
      check.deepEqual(await sync[call](input), { ok: false, code: "not_found" }, call);
    }
    check.equal(calls.length, before);
  }
  for (const call of ["interact", "retry", "minimize", "toggleMaximize", "installUpdate", "checkUpdate", "close", "state", "chooseBackup", "unlockWithHello", "lock", "saveRecoverySheet", "printRecoverySheet", "finishSetup", "entries", "disableHello", "dismissTour", "cancelClose", "confirmClose"]) { check.equal(accepts(call, undefined), true); check.equal(accepts(call, {}), false); check.equal(accepts(call, null), false); check.equal(accepts(call, { password }), false); }
  check.equal(accepts("create", { password }), true); check.equal(accepts("create", { password: short }), false); check.equal(accepts("create", { password: "x".repeat(129) }), false); check.equal(accepts("create", { password: "x".repeat(128) }), true);
  check.equal(accepts("unlock", { password: "x" }), true); check.equal(accepts("unlock", { password: "" }), false); check.equal(accepts("unlock", { password: "x".repeat(129) }), false); check.equal(accepts("unlock", { password: `a${"\0"}b` }), false);
  check.equal(accepts("unlock", { password, extra: 1 }), false); check.equal(accepts("unlock", {}), false); check.equal(accepts("unlock", { pass: password }), false); check.equal(accepts("unlock", undefined), false);
  check.equal(accepts("unlock", { password: 1 }), false); check.equal(accepts("unlock", { password: ["a"] }), false); check.equal(accepts("unlock", { password: { toString: () => "a" } }), false); check.equal(accepts("unlock", [password]), false); check.equal(accepts("unlock", password), false);
  check.equal(accepts("unlock", Object.create({ password })), false); check.equal(accepts("unlock", Object.create(null)), false); check.equal(accepts("unlock", new (class { password = "x" })()), false);
  check.equal(accepts("recover", { recovery: "ABCD-EFGH", password }), true); check.equal(accepts("recover", { recovery: "", password }), false); check.equal(accepts("recover", { recovery: "x".repeat(129), password }), false); check.equal(accepts("recover", { recovery: "ABCD", password: short }), false);
  check.equal(accepts("restoreBackup", { password }), true); check.equal(accepts("restoreBackup", { password: short }), false); check.equal(accepts("restoreBackup", { file: "C:\\x.vault", password }), false);
  for (const call of ["approveRunWithHello", "approveRunWithHello", "allowImportWithHello", "dismissPrompt"]) { check.equal(accepts(call, { id: uuid }), true); check.equal(accepts(call, { id: other.toUpperCase() }), true); check.equal(accepts(call, { id: "not-an-id" }), false); check.equal(accepts(call, { id: `${uuid} ` }), false); check.equal(accepts(call, { id: uuid, password }), false); check.equal(accepts(call, {}), false); }
  for (const call of ["approveRun", "allowImport"]) { check.equal(accepts(call, { id: uuid, password }), true); check.equal(accepts(call, { id: uuid }), false); check.equal(accepts(call, { id: uuid, password: "" }), false); check.equal(accepts(call, { id: "../x", password }), false); check.equal(accepts(call, { id: uuid, password, app: "nova" }), false); }
  for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "", "Create", "create ", "vault:create"]) check.equal(accepts(name, undefined), false);
  check.equal(accepts(Symbol.iterator.toString(), undefined), false);

  // ---- the protocol: plain names under the app's folder, nothing else ------------------------------------------------------------------------
  const root = join(scratch, "renderer"); await mkdir(join(root, "fonts"), { recursive: true });
  await writeFile(join(root, "index.html"), "<!doctype html><title>x</title>"); await writeFile(join(root, "app.css"), "body{}"); await writeFile(join(root, "main.js"), "export {}"); await writeFile(join(root, "fonts", "inter.woff2"), "font"); await writeFile(join(root, "secret.txt"), "no"); await writeFile(join(scratch, "outside.html"), "outside");
  const found = address => resolveRequest(root, address);
  check.deepEqual(found(`${ORIGIN}/`), { file: join(root, "index.html"), type: "text/html; charset=utf-8" }); check.equal(found(`${ORIGIN}/index.html`).file, join(root, "index.html")); check.equal(found(`${ORIGIN}/app.css`).type, "text/css; charset=utf-8");
  check.equal(found(`${ORIGIN}/main.js`).type, "text/javascript; charset=utf-8"); check.equal(found(`${ORIGIN}/fonts/inter.woff2`).type, "font/woff2"); check.equal(found(`${ORIGIN}/fonts/inter.woff2`).file, join(root, "fonts", "inter.woff2"));
  for (const bad of [`${ORIGIN}/../outside.html`, `${ORIGIN}/fonts/../../outside.html`, `${ORIGIN}/%2e%2e/outside.html`, `${ORIGIN}/%2E%2E%2Foutside.html`, `${ORIGIN}/fonts/%2e%2e/index.html`, `${ORIGIN}/..%5Coutside.html`, `${ORIGIN}/fonts\\..\\index.html`, `${ORIGIN}/fonts//inter.woff2`, `${ORIGIN}//index.html`,
    `${ORIGIN}/./index.html`, `${ORIGIN}/fonts/./inter.woff2`, `${ORIGIN}/.hidden.html`, `${ORIGIN}/index.html?x=1`, `${ORIGIN}/index.html#x`, `${ORIGIN}/index.html?`, `${ORIGIN}:80/index.html`, `app://other/index.html`, `app://vault.evil/index.html`, `app://user@vault/index.html`, `app://vault:1/index.html`, `APP://VAULT/index.html`,
    "http://vault/index.html", "file:///index.html", `${ORIGIN}`, "app:index.html", "app:///index.html", "", "not a url", `${ORIGIN}/secret.txt`, `${ORIGIN}/secret`, `${ORIGIN}/fonts/`, `${ORIGIN}/fonts`, `${ORIGIN}/index.html/`, `${ORIGIN}/a/b/c/d/e.html`, `${ORIGIN}/index.html%00.css`, `${ORIGIN}/index.html%20`, `${ORIGIN}/ind%65x.html`,
    `${ORIGIN}/C:/Windows/win.ini`, `${ORIGIN}/c%3A/x.html`, `${ORIGIN}/index.html:stream.css`, `${ORIGIN}/a b.html`, `${ORIGIN}/${"a".repeat(65)}.html`]) check.equal(found(bad), undefined, bad);
  const served = await serve(root, { url: `${ORIGIN}/app.css`, method: "GET" });
  check.equal(served.status, 200); check.equal(await served.text(), "body{}"); check.equal(served.headers.get("content-type"), "text/css; charset=utf-8"); check.equal(served.headers.get("content-security-policy"), CSP); check.equal(served.headers.get("x-content-type-options"), "nosniff"); check.equal(served.headers.get("cache-control"), "no-store");
  for (const [request, status] of [[{ url: `${ORIGIN}/app.css`, method: "POST" }, 405], [{ url: `${ORIGIN}/app.css`, method: "HEAD" }, 405], [{ url: `${ORIGIN}/nothing.css`, method: "GET" }, 404], [{ url: `${ORIGIN}/../outside.html`, method: "GET" }, 404], [{ url: `${ORIGIN}/secret.txt`, method: "GET" }, 404]]) { const answer = await serve(root, request); check.equal(answer.status, status); check.equal(answer.headers.get("content-security-policy"), CSP); }
  try { const { symlink } = await import("node:fs/promises"); await symlink(join(scratch, "outside.html"), join(root, "link.html")); check.equal((await serve(root, { url: `${ORIGIN}/link.html`, method: "GET" })).status, 404); } catch (error) { if (error.code !== "EPERM" && error.code !== "EACCES") throw error; }
  // The policy: nothing inline, nothing remote, no frame, no form.
  for (const part of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "connect-src 'none'", "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) check.ok(CSP.includes(part), part);
  check.doesNotMatch(CSP, /unsafe|\*|data:|blob:|https?:/);
  const page = await readFile(new URL("../dist/renderer/index.html", import.meta.url), "utf8");
  check.doesNotMatch(page, /<script(?![^>]*\ssrc=)|\son\w+=|style=|javascript:/i); check.match(page, /Content-Security-Policy/); check.ok(page.includes(CSP.replace(/; frame-ancestors 'none'$/, "")));
  const css = await readFile(new URL("../dist/renderer/app.css", import.meta.url), "utf8");
  check.doesNotMatch(css, /@import|url\((?!fonts\/)|https?:\/\//);
  check.equal(parseArgs(["--agent"]).agent, true); check.equal(parseArgs(["--quit"]).quit, true); check.equal(parseArgs(["--agent"]).quit, false); check.equal(parseArgs([]).quit, false); check.equal(parseArgs(["--agent"]).prompts, false); check.equal(parseArgs(["--prompts"]).agent, false);
  check.equal(parseArgs(["--prompts"]).prompts, true); check.equal(parseArgs(["C:\\app", "--prompts", "--x"]).prompts, true); check.equal(parseArgs([]).prompts, false); check.equal(parseArgs(["--prompt", "prompts"]).prompts, false);
  const wanted = "0f9a2c4e-1b3d-4e5f-8a6b-7c8d9e0f1a2b";
  check.equal(parseArgs(["C:\\app", `--entry=${wanted.toUpperCase()}`]).entry, wanted);
  for (const argv of [[], ["--entry"], ["--entry", wanted], ["--entry=not-a-uuid"], [`--entry=${wanted}x`], [`--entry=${wanted}`, "--prompts"], [`--entry=${wanted}`, "--quit"], [`--entry=${wanted}`, "--agent"]]) check.equal(parseArgs(argv).entry, undefined);

  // ---- which prompt shows --------------------------------------------------------------------------------------------------------------------
  const app = { id: "claude-code", name: "Claude Code" };
  const unlock = (id, createdAt, reason = null) => ({ id, kind: "unlock", app, createdAt, expiresAt: "2026-10-09T12:05:00.000Z", summary: { reason } });
  const run = (id, createdAt) => ({ id, kind: "run", app, createdAt, expiresAt: "2026-10-09T12:05:00.000Z", summary: { project: "sprout", cwd: "C:\\code\\sprout", commands: [["npm", "run", "db:seed"]] } });
  const permission = (id, createdAt) => ({ id, kind: "permission", app: { id: "field-notes", name: "Field Notes" }, createdAt, expiresAt: "2026-10-09T12:05:00.000Z", summary: { permission: "import" } });
  const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"];
  const list = [permission(ids[2], "2026-10-09T12:00:03.000Z"), unlock(ids[0], "2026-10-09T12:00:01.000Z", "sync"), run(ids[1], "2026-10-09T12:00:02.000Z")];
  let routed = route(list, new Set(), { created: true, unlocked: false });
  check.equal(routed.shown.id, ids[0]); check.deepEqual(routed.fresh, [ids[0], ids[1], ids[2]]);
  routed = route(list, new Set([ids[0]]), { created: true, unlocked: false }); check.deepEqual(routed.fresh, [ids[1], ids[2]]);
  // Open vault: an unlock prompt is stale and the next one in age shows. A run waits for the person whether the vault is locked or not.
  routed = route(list, new Set(ids), { created: true, unlocked: true }); check.equal(routed.shown.id, ids[1]); check.deepEqual(routed.fresh, []);
  check.equal(route([unlock(ids[0], "2026-10-09T12:00:01.000Z")], new Set(), { created: true, unlocked: true }).shown, undefined);
  check.equal(route([], new Set(), { created: true, unlocked: false }).shown, undefined);
  // A pick prompt is shown like the others; its view carries the keys once they are read (titles cut, no values) and none before.
  {
    const pick = { id: ids[0], kind: "pick", app: { id: "field-notes", name: "Field Notes" }, createdAt: "2026-10-09T12:00:00.000Z", expiresAt: "2026-10-09T12:05:00.000Z", summary: {} };
    check.equal(route([pick], new Set(), { created: true, unlocked: true }).shown.id, ids[0]);
    check.deepEqual(toView(pick), { id: ids[0], kind: "pick", app: { id: "field-notes", name: "Field Notes" }, options: null, expiresAt: "2026-10-09T12:05:00.000Z" });
    check.deepEqual(toView(pick, undefined, []).options, []);
    const view = toView(pick, undefined, [{ id: ids[1], label: "x".repeat(600), allowed: true, value: "synthetic-extra" }, { id: ids[2], label: "Second", allowed: false }]);
    check.deepEqual(view.options.map(option => [option.id, option.label.length, option.allowed, Object.keys(option).join()]), [[ids[1], 500, true, "id,label,allowed"], [ids[2], 6, false, "id,label,allowed"]]);
    // The cap is above the most entries a vault holds (4096), so a search never misses a key.
    check.equal(toView(pick, undefined, Array.from({ length: 6000 }, (_, index) => ({ id: ids[0], label: `Key ${index}`, allowed: false }))).options.length, 5000);
    check.equal(toView(pick, undefined, Array.from({ length: 4096 }, (_, index) => ({ id: ids[0], label: `Key ${index}`, allowed: false }))).options.length, 4096);
  }
  // Before the vault exists nothing can be answered, but the window still comes forward for what is new.
  routed = route(list, new Set(), { created: false, unlocked: false }); check.equal(routed.shown, undefined); check.equal(routed.fresh.length, 3);
  check.equal(route(list, new Set(), { created: true, unlocked: false }).shown.id, ids[0]);
  check.deepEqual(list.map(prompt => prompt.id), [ids[2], ids[0], ids[1]]);
  // The view carries the asking app's name and id, the reason, and for a run what only the run list knows; long text is cut.
  check.deepEqual(toView(unlock(ids[0], "x", "sync"), undefined), { id: ids[0], kind: "unlock", app, reason: "sync", expiresAt: "2026-10-09T12:05:00.000Z" });
  check.equal(toView(unlock(ids[0], "x")).reason, null);
  check.deepEqual(toView(permission(ids[2], "x")), { id: ids[2], kind: "permission", app: { id: "field-notes", name: "Field Notes" }, permission: "import", expiresAt: "2026-10-09T12:05:00.000Z" });
  check.deepEqual(toView({ ...permission(ids[2], "x"), kind: "app", summary: { reads: "browser" } }), { id: ids[2], kind: "app", app: { id: "field-notes", name: "Field Notes" }, reads: "browser", expiresAt: "2026-10-09T12:05:00.000Z" });
  { const id = "00000000-0000-4000-8000-000000000001"; check.equal(accepts("remotePhoneRename", { id, name: "Tablet" }), true); for (const value of [{ id }, { id, name: "" }, { id, name: "x".repeat(41) }, { id: "nope", name: "Tablet" }, { id, name: "Tablet", family: "phone" }]) check.equal(accepts("remotePhoneRename", value), false); }
  check.deepEqual(toView(run(ids[1], "x"), { short: ["DEBUG"], problem: "missing" }), { id: ids[1], kind: "run", app, project: "sprout", cwd: "C:\\code\\sprout", commands: [["npm", "run", "db:seed"]], short: ["DEBUG"], problem: "missing", expiresAt: "2026-10-09T12:05:00.000Z" });
  check.deepEqual([toView(run(ids[1], "x")).short, toView(run(ids[1], "x")).problem, toView(run(ids[1], "x"), { short: null }).short], [null, null, null]);
  const long = { ...run(ids[1], "x"), app: { id: "i".repeat(60), name: "n".repeat(200) }, summary: { project: "p".repeat(600), cwd: "c".repeat(5000), commands: Array.from({ length: 12 }, () => Array.from({ length: 70 }, () => "a".repeat(9000))) } };
  const cut = toView(long); check.equal(cut.app.id.length, 40); check.equal(cut.app.name.length, 120); check.equal(cut.project.length, 500); check.equal(cut.cwd.length, 4096); check.equal(cut.commands.length, 10); check.equal(cut.commands[0].length, 64); check.equal(cut.commands[0][0].length, 8192);
  check.equal(toView(unlock(ids[0], "x", "r".repeat(300))).reason.length, 120);

  // ---- a start for prompts closes itself after 30 seconds, unless somebody is there --------------------------------------------------------------
  const clock = () => { const timers = new Map(); let next = 1; return { timers, set(run, ms) { timers.set(next, { run, ms }); return next++; }, clear(id) { timers.delete(id); } }; };
  {
    const fake = clock(); let quits = 0, pending = 0; const idle = quitWhenIdle({ pending: () => pending, quit: () => { quits++; }, timers: fake });
    check.equal(fake.timers.size, 0); idle.arm(); idle.arm(); check.equal(fake.timers.size, 1); check.equal([...fake.timers.values()][0].ms, 30000);
    [...fake.timers.values()][0].run(); check.equal(quits, 1);
    // A touch before the time is up keeps it open for good; so does a prompt that waits when the time is up.
    const second = clock(); const touched = quitWhenIdle({ pending: () => 0, quit: () => { quits++; }, timers: second }); touched.arm(); touched.interact(); check.equal(second.timers.size, 0); touched.arm(); check.equal(second.timers.size, 0); check.equal(quits, 1);
    const third = clock(); pending = 1; const waiting = quitWhenIdle({ pending: () => pending, quit: () => { quits++; }, timers: third }); waiting.arm(); [...third.timers.values()][0].run(); check.equal(quits, 1);
    const late = clock(); const afterwards = quitWhenIdle({ pending: () => 0, quit: () => { quits++; }, timers: late }); afterwards.arm(); const timer = [...late.timers.values()][0]; afterwards.interact(); check.equal(late.timers.size, 0); timer.run(); check.equal(quits, 1);
  }

  // ---- a start by hand that finds Vault leaving is kept for its end, and one for requests that never reached the service shows itself ----------------
  {
    let started = 0, refused = false; const reopen = createReopen({ refused: () => refused, relaunch: () => { started++; } });
    reopen.ended(); check.equal(started, 0); reopen.press(); reopen.press(); check.equal(started, 0); reopen.ended(); reopen.ended(); check.equal(started, 1);
    // Close from the icon or an update, before or after the press, never bring Vault back.
    reopen.press(); refused = true; reopen.ended(); check.equal(started, 1); refused = false; reopen.ended(); check.equal(started, 1);
    const state = { late: true, reached: false, phase: "unavailable", openedByHand: false, visible: false };
    check.equal(UNREACHED_MS, 8000); check.equal(showsUnreached(state), true);
    for (const change of [{ late: false }, { reached: true }, { phase: "starting" }, { phase: "ready" }, { openedByHand: true }, { visible: true }]) check.equal(showsUnreached({ ...state, ...change }), false);
  }

  // ---- the language and the theme of the window -----------------------------------------------------------------------------------------------
  check.deepEqual([resolveLanguage("system", "es-419"), resolveLanguage("system", "es"), resolveLanguage("system", "ES-ar"), resolveLanguage("system", "en-US"), resolveLanguage("system", "fr"), resolveLanguage("system", "est"), resolveLanguage("en", "es"), resolveLanguage("es", "en-US")], ["es", "es", "es", "en", "en", "en", "en", "es"]);
  check.equal(THEME, "dark");
  check.deepEqual([codeOf({ code: "locked" }), codeOf({ code: "unavailable" }), codeOf(new Error("x")), codeOf({ code: "Not Valid" }), codeOf({ code: 5 }), codeOf(null), codeOf(undefined), codeOf({ code: "a".repeat(60) })], ["locked", "unavailable", "unavailable", "unavailable", "unavailable", "unavailable", "unavailable", "unavailable"]);

  // ---- the recovery kit: the same text as vault create --kit, saved once and never over a file ---------------------------------------------------
  const key = "ABCD - EFGH - JKLM - NPQR - STUV - WXYZ";
  const expected = `VAULT\nRecovery kit / Kit de recuperación\n\nRecovery key / Clave de recuperación:\n${key}\n\nKeep this kit offline in a safe place. It can replace your master password.\nGuardar este kit fuera de línea en un lugar seguro. Permite reemplazar la contraseña maestra.\n\nMaster password / Contraseña maestra: ______________________________\n`;
  check.equal(recoveryKit(key), expected);
  const kit = join(scratch, "kit.txt");
  check.equal(await writeKit(kit, key), "saved"); check.equal(await readFile(kit, "utf8"), expected);
  check.equal(await writeKit(kit, "SOMETHING ELSE"), "exists"); check.equal(await readFile(kit, "utf8"), expected);
  check.equal(await writeKit(join(scratch, "plain"), key), "saved"); check.equal(await readFile(join(scratch, "plain.txt"), "utf8"), expected); check.equal(await writeKit(join(scratch, "plain"), key), "exists");
  check.equal(await writeKit(join(scratch, "missing", "kit.txt"), key), "failed"); await assert.rejects(() => stat(join(scratch, "missing"))); counts.checks++;
  if (process.platform !== "win32") check.equal((await stat(kit)).mode & 0o777, 0o600);
  check.deepEqual([kitName("C:\\Users\\a\\kit"), kitName("C:\\Users\\a\\kit.TXT"), kitName("/tmp/kit.txt")], ["kit.txt", "kit.TXT", "kit.txt"]);
  // The recovery key is shown in groups of four, three to a line, whatever separators the service uses.
  check.deepEqual(keyLines(key), ["ABCD-EFGH-JKLM", "NPQR-STUV-WXYZ"]); check.deepEqual(keyLines("abcdefghjklmnpqrstuvwxyz"), ["ABCD-EFGH-JKLM", "NPQR-STUV-WXYZ"]); check.deepEqual(keyLines(""), []); check.deepEqual(keyLines("ABCDE"), ["ABCD-E"]);
  // A backup is the older JSON object or the first-line header of a streamed file, each with exactly its keys.
  const backup = { format: "vault-backup", version: 1, envelope: {}, sealed: { iv: "x", data: "y" } };
  for (const [name, content, ok] of [["good", JSON.stringify(backup), true], ["pretty", JSON.stringify(backup, null, 2), true], ["extra", JSON.stringify({ ...backup, extra: 1 }), false], ["missing", JSON.stringify({ format: "vault-backup", version: 1, envelope: {} }), false], ["format", JSON.stringify({ ...backup, format: "other" }), false], ["version", JSON.stringify({ ...backup, version: 2 }), false], ["array", "[]", false], ["null", "null", false], ["text", "not json", false], ["empty", "", false]]) {
    await writeFile(join(scratch, `${name}.vault`), content); const read = await readBackup(join(scratch, `${name}.vault`)); check.equal(read !== undefined, ok, name);
  }
  const header = { format: "vault-backup", version: 2, envelope: {}, counts: { entries: 1, chunks: 640 } };
  for (const [name, value, ok] of [["stream", header, true], ["stream-extra", { ...header, extra: 1 }, false], ["stream-counts", { ...header, counts: { entries: 1, chunks: -1 } }, false], ["stream-count-extra", { ...header, counts: { ...header.counts, extra: 1 } }, false], ["stream-format", { ...header, format: "other" }, false]]) {
    await writeFile(join(scratch, `${name}.vault`), `${JSON.stringify(value)}\n{"entry":{}}\n`); const read = await readBackup(join(scratch, `${name}.vault`)); check.equal(read !== undefined, ok, name);
  }
  const streamed = join(scratch, "large-stream.vault"), stream = await open(streamed, "wx");
  try { await stream.writeFile(`${JSON.stringify(header)}\n`); await stream.writeFile(Buffer.from([255])); await stream.truncate(9 * 1024 * 1024); } finally { await stream.close(); }
  check.deepEqual(await readBackup(streamed), header);
  check.equal(await readBackup(join(scratch, "absent.vault")), undefined);

  // ---- what a request may disguise, and the words of the window ------------------------------------------------------------------------------------
  const bidi = String.fromCharCode(0x202e), zero = String.fromCharCode(0x200b), bom = String.fromCharCode(0xfeff), bell = String.fromCharCode(7), del = String.fromCharCode(0x7f), nel = String.fromCharCode(0x85), line = String.fromCharCode(0x2028);
  check.equal(visible("plain text, accents: á é ñ ü ¿"), "plain text, accents: á é ñ ü ¿");
  check.equal(visible(`a${bidi}b${zero}c${bom}d${bell}e${del}f${nel}g${line}h`), "a\\u202eb\\u200bc\\ufeffd\\u0007e\\u007ff\\u0085g\\u2028h");
  check.equal(commandLine(["npx", "prisma", "migrate", "deploy"]), "npx prisma migrate deploy"); check.equal(commandLine(["node", "-e", "console.log(1)"]), 'node -e "console.log(1)"'); check.equal(commandLine(["echo", "", "a b", 'say "hi"']), 'echo "" "a b" "say \\"hi\\""');
  check.equal(commandLine(["run", `x${bidi}y`]), "run x\\u202ey"); check.equal(commandLine(["run", `a b${bidi}`]), 'run "a b\\u202e"');
  check.equal(visible("a\u2060b"), "a\\u2060b", "Invisible separators stay readable");
  check.equal(visible("a\\u2060b"), "a\\\\u2060b", "Literal slashes stay distinct from displayed escapes");
  // A run's folder keeps single separators; one with a hidden character is shown with every escape, separators doubled, so an escape cannot pass for a folder.
  check.equal(visiblePath("C:\\Users\\alex\\code\\sprout"), "C:\\Users\\alex\\code\\sprout"); check.equal(visiblePath("/home/alex/sprout"), "/home/alex/sprout");
  check.equal(visiblePath(`C:\\work\\a${bidi}b`), "C:\\\\work\\\\a\\u202eb");
  // A long folder is cut from its first folders; the last folder stays whole.
  check.deepEqual(pathCuts("C:\\a\\b\\c\\last"), ["C:\\a\\b\\c\\last", "C:\\a\\b\\\u2026\\last", "C:\\a\\\u2026\\last", "C:\\\u2026\\last", "\u2026\\last"]);
  check.deepEqual(pathCuts("/home/alex/sprout/web"), ["/home/alex/sprout/web","/home/alex/\u2026/web", "/home/\u2026/web", "/\u2026/web", "\u2026/web"]);
  check.deepEqual(pathCuts("C:\\sprout"), ["C:\\sprout"]); check.equal(pathCuts("C:\\a\\b\\").at(-1), "\u2026\\b");
  const now = Date.parse("2026-10-09T12:00:00.000Z");
  check.deepEqual([minutesLeft("2026-10-09T12:09:00.000Z", now), minutesLeft("2026-10-09T12:08:01.000Z", now), minutesLeft("2026-10-09T12:00:01.000Z", now), minutesLeft("2026-10-09T12:00:00.000Z", now), minutesLeft("2026-10-09T11:59:00.000Z", now)], [9, 9, 1, 0, 0]);
  // The time left is a countdown in minutes and seconds, rounded up to the second.
  check.deepEqual([clockLeft("2026-10-09T12:10:00.000Z", now), clockLeft("2026-10-09T12:09:59.000Z", now), clockLeft("2026-10-09T12:09:58.100Z", now), clockLeft("2026-10-09T12:00:01.000Z", now), clockLeft("2026-10-09T12:00:00.000Z", now), clockLeft("2026-10-09T11:59:00.000Z", now), clockLeft("2026-10-09T13:00:00.000Z", now)], ["10:00", "09:59", "09:59", "00:01", "00:00", "00:00", "60:00"]);
  // A value under 8 characters is short; the names of the short ones come in the order of the rows, and only for values the person typed.
  check.equal(SHORT_VALUE, 8);
  check.deepEqual(shortNames([{ name: "DEBUG", value: "1" }, { name: "TOKEN", value: "12345678" }, { name: "PORT", value: "1234567" }, { name: "EMPTY", value: "" }]), ["DEBUG", "PORT"]);
  check.deepEqual(shortNames([{ name: "A", value: "ééééééé" }, { name: "B", value: "éééééééé" }]), ["A"]);
  check.deepEqual(shortNames([{ name: "A", value: "😀".repeat(7) }, { name: "B", value: "😀".repeat(8) }]), ["A"]);
  check.deepEqual(shortNames([]), []);
  // Both languages say the same things, impersonally; Spanish has no voseo or tuteo.
  // The acceptance wait body is the owner's sentence, so that one string addresses the person.
  check.deepEqual(Object.keys(en).sort(), Object.keys(es).sort());
  // An option is named, not explained: no line under a choice, a menu entry or a setting that only says again what its name says. What stays gives a fact.
  for (const name of ["createChoiceLine", "restoreChoiceLine", "joinChoiceLine", "kindLine", "menuSettingsLine", "menuTipsLine", "importMenuLine", "importSettingLine", "idleLine", "lastAppLine", "languageLine", "themeLine"]) { check.equal(name in en, false, name); check.equal(name in es, false, name); }
  for (const old of ["viaAccountLine", "viaFolderLine", "syncPageTitle", "moveToAccount", "syncOn", "syncLine"]) {
    check.equal(old in en, false); check.equal(old in es, false);
  }
  check.equal(es.connectCosmic, "Conectar tu cuenta Cosmic");
  const { accountUsage } = await import("../dist/renderer/account-state.js");
  for (const [language, words] of [["en", en], ["es", es]]) {
    for (const [used, tone] of [[0, "normal"], [50, "normal"], [75, "normal"], [75.001, "high"], [89.9, "high"], [90, "full"], [100, "full"], [120, "full"]]) {
      const usage = accountUsage({ used, pool: 100 }, words, language);
      check.ok(Math.abs(usage.percent - Math.min(100, used)) < 1e-10); check.equal(usage.tone, tone);
      if (used >= 100) check.equal(usage.full, words.storageFree("0 B", "100 B"));
    }
    check.equal(accountUsage({ used: 5, pool: 0 }, words, language).full, words.storageNone);
    check.equal(accountUsage({ used: 5, pool: 0 }, words, language).percent, null);
    check.equal(accountUsage({ used: 5, pool: null }, words, language).full, words.storageUsed("5 B"));
    check.equal(accountUsage({ used: 5, pool: null }, words, language).percent, null);
    check.equal(accountUsage(null, words, language).full, words.storageUnavailable);
  }
  check.equal(accountUsage({ used: 1.8e9, pool: 5e9 }, es, "es").full, "3,2 GB libres de 5 GB");
  check.equal(accountUsage({ used: 1.8e9, pool: 5e9 }, es, "es").compact, "3,2 GB libres");
  for (const name of Object.keys(en)) check.equal(typeof en[name], typeof es[name], name);
  const strings = dictionary => Object.entries(dictionary).flatMap(([name, value]) => typeof value === "string" ? [[name, value]] : [[name, value("Claude Code", 2)], [name, value("sprout", 1)], [name, value(1)], [name, value("a", "b")]]);
  for (const [name, text] of strings(es)) {
    if (name !== "acceptingBody" && !(name === "connectCosmic" && text === "Conectar tu cuenta Cosmic")) check.doesNotMatch(text, /\b(vos|tu|tus|ti|contigo|sos|tenés|podés|querés|tené|elegí|escribí|guardá|ingresá|usá|abrí|confirmá|intentá|esperá|cerrá|probá|volvé|elegís|escribís|usás|ingresás|guardás|intentás|confirmás|abrís|verificá|revisá|hacé|ponés)\b/i, name);
    check.ok(!/\b\w+(?:á|í)\b(?=[.,:;]?\s|$)/.test(text.replace(/\b(está|aquí|así|allí|ahí|colón|menú|atrás|Windows|sí|dí|vía|día|días)\b/gi, "")) || /(^| )(Cómo|Qué)\b/.test(text), `${name}: ${text}`);
  }
  for (const [name, text] of strings(en)) { check.doesNotMatch(text, /—|–/, name); check.ok(text.length > 0, name); }
  for (const [name, text] of strings(es)) check.doesNotMatch(text, /—|–/, name);
  check.deepEqual([en.runAsk(1), en.runAsk(2), es.runAsk(1), es.runAsk(2)], ["Run 1 command", "Run 2 commands", "Ejecutar 1 comando", "Ejecutar 2 comandos"]);
  check.deepEqual([en.permissionAsk, en.keyAsk, en.unlockAsk, es.permissionAsk, es.keyAsk, es.unlockAsk], ["Import passwords", "Use an API key", "Unlock Vault", "Importar contraseñas", "Usar una clave de API", "Desbloquear Vault"]);
  check.deepEqual([en.permissionNote, es.permissionNote, en.keyNote("Lyra"), es.keyNote("Lyra")], ["It can add passwords until its access is revoked.", "Podrá agregar contraseñas hasta que se revoque su acceso.", "Lyra reads it on each request and keeps no copy.", "Lyra la lee en cada pedido y no guarda copia."]);
  // The pick card's words, in both languages; the app is named in the not-allowed tooltip and in the one line under the list.
  check.deepEqual([en.pickAsk, es.pickAsk, en.pickSearch, es.pickSearch, en.pickNoKeys, es.pickNoKeys, en.pickNoKeysBody, es.pickNoKeysBody, en.close, es.close],
    ["Choose key", "Elegir clave", "Search", "Buscar", "Vault has no API keys.", "Vault no tiene claves de API.", "Keys added in Vault appear here.", "Las claves que se agreguen en Vault aparecen aquí.", "Close", "Cerrar"]);
  check.deepEqual([en.pickNotAllowed("Lyra"), es.pickNotAllowed("Lyra"), en.pickAdds("Lyra"), es.pickAdds("Lyra")], ["Not allowed for Lyra yet", "Aún no permitida para Lyra", "Once allowed, Lyra is added to this key and keeps no copy.", "Al permitirla, Lyra se suma a esta clave y no guarda copia."]);
  // What the pick card draws: nothing is chosen beforehand (even with one key), the search ignores case and accents, a chosen key stays chosen while the search hides it, and Allow needs a key.
  {
    const key = (id, label, allowed) => ({ id, label, allowed }), none = [], one = [key("a", "OpenAI (work)", true)];
    const few = [one[0], key("b", "Gemini (personal)", true), key("c", "Anthropic (personal)", false)], many = Array.from({ length: 15 }, (_, index) => key(`k${index}`, `Clave ${index} (équipe)`, index % 2 === 0));
    check.deepEqual(draw(null, undefined, ""), { loading: true, empty: false, rows: [], picked: undefined, adds: false, canAllow: false });
    check.deepEqual(draw(none, undefined, ""), { loading: false, empty: true, rows: [], picked: undefined, adds: false, canAllow: false });
    for (const options of [one, few, many]) { const view = draw(options, undefined, ""); check.equal(view.loading, false); check.equal(view.empty, false); check.equal(view.rows.length, options.length); check.equal(view.picked, undefined); check.equal(view.adds, false); check.equal(view.canAllow, false); }
    check.equal(PICK_LIST_HEIGHT, 5 * 38 + 4 * 4); check.equal(PICK_ROWS, 6); check.equal(draw(many, undefined, "").rows.length > PICK_ROWS, true); check.equal(draw(few, undefined, "").rows.length > PICK_ROWS, false);
    // A key the app is already allowed for leaves the reserved line empty; one it is not allowed for fills it; the order given is kept.
    check.deepEqual([draw(few, "a", "").adds, draw(few, "c", "").adds, draw(few, "c", "").canAllow, draw(few, "c", "").picked.label], [false, true, true, "Anthropic (personal)"]);
    check.deepEqual(draw(few, "zzz", "").picked, undefined);
    check.deepEqual(matching(few, "PERSONAL").map(option => option.id), ["b", "c"]); check.deepEqual(matching(few, "  gem ").map(option => option.id), ["b"]); check.deepEqual(matching(few, "").map(option => option.id), ["a", "b", "c"]); check.deepEqual(matching(few, "nothing"), []);
    check.deepEqual(matching(many, "equipe").length, 15); check.deepEqual(matching(many, "ÉQUIPE").length, 15); check.deepEqual(matching(many, "clave 1").map(option => option.id), ["k1", "k10", "k11", "k12", "k13", "k14"]); check.equal(fold("Árbol Ñandú"), "arbol nandu");
    // A search that matches nothing draws no rows and no message; the key chosen before stays chosen and Allow stays on.
    const hidden = draw(few, "c", "nothing"); check.deepEqual([hidden.rows.length, hidden.picked.id, hidden.canAllow, hidden.adds, hidden.empty], [0, "c", true, true, false]);
  }
  check.deepEqual([en.queueOf(1, 3), es.queueOf(1, 3), en.moreCommands(5), es.moreCommands(5)], ["1 of 3", "1 de 3", "+5 more", "+5 más"]);
  check.deepEqual([en.runFolder("C:/sprout"), es.runFolder("C:/sprout")], ["Folder: C:/sprout", "Carpeta: C:/sprout"]);
  for (const name of ["runNote", "shortNote", "minutes", "runTitle", "permissionTitle", "runValues", "runShort", "covers", "permissionBody", "permissionApp", "runProject", "keyTitle", "keyBody", "keyApp"]) { check.equal(name in en, false, name); check.equal(name in es, false, name); }
  check.deepEqual([en.shortTitle(1), en.shortTitle(2), es.shortTitle(1), es.shortTitle(2)], ["Value under 8 characters", "Values under 8 characters", "Valor menor a 8 caracteres", "Valores menores a 8 caracteres"]);
  check.deepEqual([en.shortBody(["DEBUG"]), en.shortBody(["DEBUG", "PORT"]), en.shortBody(["A", "B", "C"]), es.shortBody(["DEBUG"]), es.shortBody(["DEBUG", "PORT"]), es.shortBody(["A", "B", "C"])],
    ["Vault cannot guarantee that DEBUG is hidden in command output.", "Vault cannot guarantee that DEBUG and PORT are hidden in command output.", "Vault cannot guarantee that A, B and C are hidden in command output.",
      "Vault no puede garantizar que DEBUG se oculte en la salida de los comandos.", "Vault no puede garantizar que DEBUG y PORT se oculten en la salida de los comandos.", "Vault no puede garantizar que A, B y C se oculten en la salida de los comandos."]);
  check.deepEqual([en.shortMark, es.shortMark, en.dontShowAgain, es.dontShowAgain], ["Value under 8 characters", "Valor menor a 8 caracteres", "Don't show again", "No volver a mostrar"]);
  for (const text of [en.shortTitle(2), en.shortBody(["A"]), es.shortBody(["A"]), es.shortTitle(2)]) check.doesNotMatch(text, /mask|enmascar|tapa|cover|cubr/i);
  check.equal(en.expires(9), "Expires in 9 minutes."); check.equal(en.expires(1), "Expires in 1 minute."); check.equal(es.expires(9), "Vence en 9 minutos.");
  // Import counts agree in number in both languages.
  check.deepEqual([en.importApplyRest(1), en.importApplyRest(2)], ["Use this choice for the remaining conflict", "Use this choice for the 2 remaining conflicts"]);
  check.deepEqual([es.importApplyRest(1), es.importApplyRest(2)], ["Aplicar esta elección al conflicto restante", "Aplicar esta elección a los 2 conflictos restantes"]);
  check.deepEqual([en.importEarlier, es.importEarlier, en.importInVault, es.importInVault], ["Earlier in the file", "Antes en el archivo", "In Vault", "En Vault"]);
  check.deepEqual([es.importSkipped(1), es.importSkipped(2)], ["1 ya estaba en Vault", "2 ya estaban en Vault"]);
  // Pinned entries stay at the top of every result; each group keeps the order received (newest first), and the split is stable between two reloads.
  {
    const row = (id, kind, favorite, text = id) => ({ id, kind, favorite, search: text });
    const rows = [row("a", "key", false), row("b", "card", true), row("c", "key", true), row("d", "note", false), row("e", "key", false)];
    const ids = result => result.map(entry => entry.id);
    check.deepEqual(ids(visibleEntries(rows, "all", "")), ["b", "c", "a", "d", "e"]); check.equal(pinnedCount(visibleEntries(rows, "all", "")), 2);
    check.deepEqual(ids(visibleEntries(visibleEntries(rows, "all", ""), "all", "")), ["b", "c", "a", "d", "e"]);
    const plain = rows.map(entry => ({ ...entry, favorite: false })); check.deepEqual(ids(visibleEntries(plain, "all", "")), ids(plain)); check.equal(pinnedCount(visibleEntries(plain, "all", "")), 0);
    const every = rows.map(entry => ({ ...entry, favorite: true })); check.deepEqual(ids(visibleEntries(every, "all", "")), ids(every)); check.equal(pinnedCount(visibleEntries(every, "all", "")), every.length);
    // Another client can pin with an edit in the very next version.
    const base = { version: 4, favorite: false }, pinned = { version: 5, favorite: true };
    check.deepEqual(rebased(base, { ...pinned, wrote: true, from: 4 }), pinned);
    check.deepEqual(rebased(base, { ...pinned, wrote: true, from: 5, version: 6 }), base);
    const controller = createEntries({ service: () => ({ entries: { get: async () => ({ entry: { favorite: true }, version: 5 }) } }) });
    const already = await controller.favorite(uuid, true);
    check.deepEqual(already, { ok: true, wrote: false, from: 5, version: 5 });
    check.deepEqual(rebased(base, { ...already, favorite: true }), base);
    check.deepEqual(rebased(pinned, { version: 6, favorite: false, wrote: true, from: 5 }), { version: 6, favorite: false });
    check.deepEqual(ids(visibleEntries(rows, "key", "")), ["c", "a", "e"]); check.equal(pinnedCount(visibleEntries(rows, "key", "")), 1);
    check.deepEqual(ids(visibleEntries(rows, "all", "a")), ["a"]);
    check.deepEqual(ids(visibleEntries([row("x", "key", false, "mail north"), row("y", "card", true, "north card"), row("z", "note", false, "none")], "all", " North ")), ["y", "x"]);
    check.deepEqual(ids(visibleEntries(rows, "pinned", "")), ["b", "c"]); check.equal(pinnedCount(visibleEntries(rows, "pinned", "")), 2);
    const afterDelete = rows.filter(entry => entry.id !== "c");
    check.deepEqual(ids(visibleEntries(afterDelete, "all", "")), ["b", "a", "d", "e"]);
    check.equal(pinnedCount(visibleEntries(afterDelete, "key", "")), 0);
    check.deepEqual([pinnedCount([]), ids(visibleEntries([], "all", ""))], [0, []]);
    check.deepEqual([en.pin, en.pinned, es.pin, es.pinned], ["Pin", "Pinned", "Destacar", "Destacada"]);
    check.deepEqual([en.filterName("pinned"), es.filterName("pinned")], ["Pinned", "Destacadas"]);
    check.deepEqual([en.open, es.open, en.edit, es.edit, en.deleteButton, es.deleteButton], ["Open", "Abrir", "Edit", "Editar", "Delete", "Eliminar"]);
    // Nothing is called a favourite any more: the words are Pin and Pinned, and the star marks them.
    for (const name of ["favourite", "addFavourite", "removeFavourite"]) { check.equal(name in en, false, name); check.equal(name in es, false, name); }
    for (const [, text] of [...strings(en), ...strings(es)]) check.equal(/favou?rit/i.test(text), false, text);
  }
  // The list, the entries and the menu: the words the board gives, in both languages.
  check.equal(en.copied("Password"), "Password copied. It clears in 30 seconds."); check.equal(es.copied("Contraseña"), "Copiado: contraseña. Se borra en 30 segundos."); check.equal(es.copied("FIRST", true), "Copiado: FIRST. Se borra en 30 segundos."); check.equal(en.copyField("FIRST", true), "Copy FIRST"); check.equal(es.copyField("FIRST", true), "Copiar FIRST"); check.equal(en.deleted("Northwind Mail"), "Northwind Mail deleted."); check.equal(es.deleted("Northwind Mail"), "Se eliminó Northwind Mail.");
  // The menu: Lock, Sync and the generator are rows of it, and what the old rows said is gone from both languages.
  for (const name of ["lockNow", "menuApps", "menuExport", "menuTips", "inCommandLine", "updateReady"]) { check.equal(name in en, false, name); check.equal(name in es, false, name); }
  check.deepEqual([en.lock, en.syncTitle, en.menuGenerator, en.menuUpdate], ["Lock", "Sync", "Generator", "Update"]);
  check.deepEqual([es.lock, es.syncTitle, es.menuGenerator, es.menuUpdate], ["Bloquear", "Sincronización", "Generador", "Actualizar"]);
  check.deepEqual([en.updateChecking, en.updateCurrent, en.updateDownloading, en.updateNone, en.copyHint], ["Checking", "Up to date", "Downloading", "No answer", "Copy"]);
  check.deepEqual([es.updateChecking, es.updateCurrent, es.updateDownloading, es.updateNone, es.copyHint], ["Buscando", "Al día", "Descargando", "Sin respuesta", "Copiar"]);
  // The menu hint is the version without its build.
  check.deepEqual(["1.2.0 beta (build 3)", "1.0.0", "1.1.0 beta", "", "1.0.0-rc.1 (build 2)x", "1.2.0 beta (build 12)"].map(withoutBuild), ["1.2.0 beta", "1.0.0", "1.1.0 beta", "", "1.0.0-rc.1 (build 2)x", "1.2.0 beta"]);
  // No menu row, icon or rule is left over from the old title bar and menu.
  {
    const icons = await readFile(new URL("../src/renderer/icons.ts", import.meta.url), "utf8"), css = await readFile(new URL("../src/renderer/app.css", import.meta.url), "utf8");
    for (const name of ["layoutGrid", "lightbulb"]) check.equal(icons.includes(`${name}:`), false, name);
    check.match(icons, /circleArrowUp: `<circle cx="12" cy="12" r="10"\/><path d="m16 12-4-4-4 4"\/><path d="M12 16V8"\/>`/);
    // The star marks a pinned entry and is also one of the glyphs a person can pick for an entry; the Lucide pin is gone from the set.
    check.equal(/\n\s+pin: `/.test(icons), false); check.match(icons, /\n\s+star: `<path d="M11\.525/);
    // The icon picker offers every glyph of the list, the star with its name in both languages, and draws each one from the same icon set.
    const picker = await readFile(new URL("../src/renderer/tile.ts", import.meta.url), "utf8");
    check.equal(GLYPHS.includes("star"), true); check.equal(new Set(GLYPHS).size, GLYPHS.length);
    check.deepEqual([en.glyphName("star"), es.glyphName("star")], ["Star", "Estrella"]);
    check.match(picker, /const glyphs = GLYPHS\.map\(name => h\("button",[^\n]*t\.glyphName\(name\)[^\n]*icon\(name, 18\)\)\);/);
    check.match(css, /\.erow:hover, \.erow\.ctx \{ background: var\(--hover\); \}/); check.match(css, /\.menu-item\.danger > \.icon, \.menu-item\.danger \.name \{ color: var\(--error\); \}/);
    for (const selector of [".menu-item.tall", ".menu-item.off", ".menu-item .line", ".tool.update"]) check.equal(css.includes(selector), false, selector);
  }
  // The window has five kinds, in the order of the menu and the filter, named in both languages.
  check.deepEqual(["all", "pinned", "key", "card", "note", "env", "ssh", "results"].map(name => en.filterName(name)), ["All entries", "Pinned", "Keys", "Cards", "Notes", "Environment", "SSH", "Results"]);
  check.deepEqual(["all", "pinned", "key", "card", "note", "env", "ssh", "results"].map(name => es.filterName(name)), ["Todas", "Destacadas", "Claves", "Tarjetas", "Notas", "Entornos", "SSH", "Resultados"]);
  check.deepEqual(FAMILIES.map(kind => en.kindName(kind)), ["Key", "Card", "Note", "Environment", "SSH", "Signing"]); check.deepEqual(FAMILIES.map(kind => es.kindName(kind)), ["Clave", "Tarjeta", "Nota", "Entorno", "SSH", "Firma"]);
  check.deepEqual(FAMILIES.map(kind => en.newTitle(kind)), ["New key", "New card", "New note", "New environment", "SSH", "Signing"]); check.deepEqual(FAMILIES.map(kind => es.newTitle(kind)), ["Nueva clave", "Nueva tarjeta", "Nueva nota", "Nuevo entorno", "SSH", "Firma"]);
  check.deepEqual([en.sub("env", "", 6), en.sub("env", "", 1), en.sub("note", "PDF", 1), en.sub("note", "3", 3), en.sub("card", "", 0), en.sub("card", "Atlas Bank", 0), en.sub("note", "", 0), en.sub("key", "alex", 0), en.sub("key", "", 0), en.sub("key", "Lyra, ONEM1ND", 0), es.sub("env", "", 6), es.sub("note", "PDF", 1), es.sub("note", "2", 2), es.sub("key", "", 0)],
    ["Environment · 6 values", "Environment · 1 value", "Note · PDF", "Note · 3 files", "Card", "Card · Atlas Bank", "Note", "alex", "Key", "Lyra, ONEM1ND", "Entorno · 6 valores", "Nota · PDF", "Nota · 2 archivos", "Clave"]);
  // The words of the form: labels of both main secrets, the chips, the placeholders. Nothing says "Opcional" and no string of the old forms is left.
  check.deepEqual([en.fieldLabel("password"), en.fieldLabel("key"), es.fieldLabel("password"), es.fieldLabel("key")], ["Password or key", "Password or key", "Clave", "Clave"]);
  check.deepEqual(["username", "website", "totp", "apps", "bank", "pin", "file", "note", "other", "value"].map(id => es.fieldLabel(id)), ["Usuario", "Sitio web", "Clave 2FA", "Apps", "Banco", "PIN", "Archivo", "Nota", "Otro", "Valor"]);
  check.deepEqual(["username", "website", "totp", "apps", "bank", "pin", "file", "note", "other", "value"].map(id => en.fieldLabel(id)), ["Username", "Website", "2FA key", "Apps", "Bank", "PIN", "File", "Note", "Other", "Value"]);
  check.deepEqual([es.fieldPlaceholder("keyName"), en.fieldPlaceholder("keyName"), es.fieldPlaceholder("username"), en.fieldPlaceholder("username"), es.fieldPlaceholder("key"), en.fieldPlaceholder("key"), es.fieldPlaceholder("noteText"), en.fieldPlaceholder("noteText"), es.fieldNameHolder, en.fieldNameHolder],
    ["Correo, banco, trabajo", "Mail, bank, work", "nombre@correo.com", "name@example.com", "Escribir, pegar o generar", "Type, paste or generate", "Escribir", "Write", "Nombre", "Name"]);
  check.deepEqual([en.addRow("Website"), es.addRow("Sitio web"), en.removeRow("Website"), es.removeRow("Sitio web")], ["Add Website", "Agregar Sitio web", "Remove Website", "Quitar Sitio web"]);
  for (const t of [en, es]) for (const gone of ["projectHint", "unchangedHint", "dropFile", "keptEncrypted", "valuesLabel", "addValue", "removeValue", "fieldsLabel", "addField", "lyraCanUse", "onem1ndCanUse", "noApps", "hiddenOn", "hiddenOff"]) check.equal(gone in t, false, gone);
  for (const [, text] of strings(es)) check.equal(/Opcional/i.test(text), false); for (const [, text] of strings(en)) check.equal(/Optional/i.test(text), false);
  check.deepEqual([en.fieldLabel("securityCode"), es.fieldLabel("username"), en.fieldLabel("unheard"), en.copyField("One-time code"), es.copyField("Contraseña"), en.secondsLeft(18), en.kb(84000), en.kb(12), es.kb(3 * 1048576), es.kb(1.2 * 1048576)], ["Security code", "Usuario", "unheard", "Copy one-time code", "Copiar contraseña", "18", "82 KB", "12 B", "3,0 MB", "1,2 MB"]);
  check.deepEqual([en.showLabel("Logins"), es.showLabel("Notas")], ["Show: Logins", "Mostrar: Notas"]);
  check.equal(en.lockedAsks("Field Notes", "field-notes"), "Field Notes (field-notes) asks to unlock Vault.");
  // Spanish says dispositivo, with the gender that word takes. English says device.
  check.equal(en.acceptInBrowser, "Accept"); check.equal(es.acceptInBrowser, "Aceptar");
  check.equal(en.acceptingBody, "Your Cosmic account page opened in your browser. Vault continues in this window once you accept.");
  check.equal(es.acceptingBody, "La página de la cuenta de Cosmic se abrió en el navegador. Vault continúa en esta ventana después de la aceptación.");
  for (const old of ["thisComputer", "otherComputer", "computers"]) { check.equal(old in en, false); check.equal(old in es, false); }
  check.equal(es.turnOffBody.endsWith("este dispositivo."), true); check.equal(en.turnOffBody.endsWith("this device."), true);
  for (const [, text] of strings(es)) check.equal(/\bcomputadoras?\b|\bequipos?\b/i.test(text), false);
  // Every control that answers a hover also answers a press, and a dialog box that only holds the focus draws no ring of its own.
  {
    const css = await readFile(new URL("../src/renderer/app.css", import.meta.url), "utf8");
    for (const selector of [".btn:active", ".btn.primary:active", ".ib:active", ".v-back:active", ".v-update:active", ".v-quiet:active", ".v-go:active", ".v-nav:active", ".v-dots:active", ".v-dlock:active", ".wc:active", ".add:active", ".erow:active", ".filter:active", ".menu-item:active", ".toast-action:active", ".small:active", ".dropzone:active", ".select:active", ".toggle:active"]) check.ok(css.includes(selector), selector);
    check.match(css, /\.dialog:focus-visible \{ outline: none; \}/);
  }
} finally { await rm(scratch, { recursive: true, force: true }); }
