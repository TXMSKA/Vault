import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { CHECK_EVERY_MS, FEED, FIRST_CHECK_MS, configureUpdater, createUpdates, updateText, updatesEnabled } from "../dist/main/update.js";
import { readVersion, versionLabel } from "../dist/main/version.js";
import { counts } from "./units.test.mjs";

// The update decisions, without Electron: updates run only in an installed copy, only from the releases and never to an older version (a beta build is not a pre-release to skip: 1.0.0 beta builds and 1.0.0 follow each other),
// they are checked 10 seconds after the start and every 6 hours, and a downloaded update is installed only when the person says so.
const check = Object.fromEntries(["equal", "notEqual", "deepEqual", "match", "doesNotMatch", "ok"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const settle = () => new Promise(done => setImmediate(done));
const clock = () => {
  const list = [];
  return { list, after: (run, ms) => { const timer = { run, ms, kind: "after", cleared: false }; list.push(timer); return timer; }, every: (run, ms) => { const timer = { run, ms, kind: "every", cleared: false }; list.push(timer); return timer; }, clear: timer => { timer.cleared = true; } };
};
const fake = () => {
  const handlers = {}, updater = {
    autoDownload: false, autoInstallOnAppQuit: true, allowPrerelease: true, allowDowngrade: true, feed: undefined, checks: 0, installs: [], failing: false, result: undefined, handlers,
    setFeedURL(feed) { this.feed = feed; }, on(event, listener) { handlers[event] = listener; },
    async checkForUpdates() { this.checks++; if (this.failing) throw new Error("offline"); return this.result; },
    quitAndInstall(silent, runAfter) { this.installs.push([silent, runAfter]); },
  };
  return updater;
};
const open = (overrides = {}) => {
  const updater = fake(), timers = clock(), asked = []; let language = "en", answer = "later";
  const updates = createUpdates({ updater: async () => updater, packaged: true, language: () => language, ask: async text => { asked.push(text); if (answer === "throw") throw new Error("no dialog"); return answer; }, timers, ...overrides });
  return { updater, timers, asked, updates, say: value => { answer = value; }, speak: value => { language = value; } };
};

// ---- who updates: an installed copy only ------------------------------------------------------------------------------------------------------------
check.equal(updatesEnabled({ packaged: true }), true); check.equal(updatesEnabled({ packaged: true, disabled: false }), true);
check.equal(updatesEnabled({ packaged: false }), false); check.equal(updatesEnabled({ packaged: false, disabled: false }), false);
check.equal(updatesEnabled({ packaged: true, disabled: true }), false); check.equal(updatesEnabled({ packaged: false, disabled: true }), false);
{
  let loaded = 0;
  for (const options of [{ packaged: false }, { packaged: true, disabled: true }]) {
    const { timers, updates } = open({ ...options, updater: async () => { loaded++; return fake(); } });
    check.equal(await updates.start(), false); check.equal(timers.list.length, 0); updates.stop();
  }
  check.equal(loaded, 0); // electron-updater is not even loaded
}

// ---- what the updater is told ---------------------------------------------------------------------------------------------------------------------
check.deepEqual({ ...FEED }, { provider: "github", owner: "TXMSKA", repo: "Vault" });
check.equal(FIRST_CHECK_MS, 10000); check.equal(CHECK_EVERY_MS, 6 * 60 * 60 * 1000);
{
  const { updater, timers, updates } = open();
  check.equal(await updates.start(), true);
  check.deepEqual(updater.feed, FEED); check.equal(updater.autoDownload, true); check.equal(updater.autoInstallOnAppQuit, false); check.equal(updater.allowPrerelease, true); check.equal(updater.allowDowngrade, false);
  check.equal(await updates.start(), true); check.equal(timers.list.length, 1); // a second start changes nothing
  check.deepEqual(timers.list.map(timer => [timer.kind, timer.ms]), [["after", 10000]]); check.equal(updater.checks, 0);
  timers.list[0].run(); await settle();
  check.equal(updater.checks, 1); check.deepEqual(timers.list.map(timer => [timer.kind, timer.ms]), [["after", 10000], ["every", 21600000]]);
  timers.list[1].run(); timers.list[1].run(); await settle(); check.equal(updater.checks, 3);
  updater.failing = true; timers.list[1].run(); await settle(); check.equal(updater.checks, 4); // a failed check (offline) is not an error anyone sees
  updater.handlers.error(new Error("offline")); // nor is an error the updater reports
  updates.stop(); check.deepEqual(timers.list.map(timer => timer.cleared), [false, true]); check.equal(await updates.start(), false); // the first timer had run; only the repeating one is left to clear
  const early = open(); await early.updates.start(); early.updates.stop(); check.equal(early.timers.list[0].cleared, true);
  const direct = fake(); configureUpdater(direct); check.deepEqual([direct.autoDownload, direct.autoInstallOnAppQuit, direct.allowPrerelease, direct.allowDowngrade], [true, false, true, false]);
}
{
  const broken = open({ updater: async () => { throw new Error("no updater"); } });
  check.equal(await broken.updates.start(), false); check.equal(broken.timers.list.length, 0);
}

// ---- a downloaded update: asked once per version in a run, installed only on the answer ------------------------------------------------------------
{
  const { updater, asked, updates, say, speak } = open();
  await updates.start();
  say("later"); updater.handlers["update-downloaded"]({ version: "0.2.0" }); await settle();
  check.equal(asked.length, 1); check.deepEqual(updater.installs, []); // later: nothing installs, and nothing installs when Vault quits (autoInstallOnAppQuit is off)
  updater.handlers["update-downloaded"]({ version: "0.2.0" }); await settle(); check.equal(asked.length, 1); // the same version is not asked again in this run
  say("install"); speak("es"); updater.handlers["update-downloaded"]({ version: "0.2.1" }); await settle();
  check.equal(asked.length, 2); check.deepEqual(updater.installs, [[true, true]]); // quit, install silently, open again
  check.equal(asked[1].install, "Instalar ahora"); check.equal(asked[0].install, "Install now");
  updater.handlers["update-downloaded"]({ version: "0.2.1" }); await settle(); check.equal(asked.length, 2); check.equal(updater.installs.length, 1);
}
{
  // While the question is open, another update does not stack a second one.
  let release; const gate = new Promise(done => { release = done; });
  const { updater, asked, updates } = open({ ask: async text => { asked.push(text); await gate; return "later"; } });
  await updates.start(); updater.handlers["update-downloaded"]({ version: "1.0.0" }); updater.handlers["update-downloaded"]({ version: "1.0.1" }); await settle();
  check.equal(asked.length, 1); release(); await settle();
}
{
  const { updater, asked, updates, say } = open();
  await updates.start(); say("throw"); updater.handlers["update-downloaded"]({ version: "0.3.0" }); await settle();
  check.equal(asked.length, 1); check.deepEqual(updater.installs, []); // a dialog that cannot show installs nothing
  updater.handlers["update-downloaded"](undefined); await settle(); // an event without a version is asked about without one
  check.equal(asked.length, 2); check.doesNotMatch(asked[1].message, /undefined/);
}
// ---- a downloaded update stays marked in the title bar, and its mark asks the question again ------------------------------------------------------------
{
  let changes = 0;
  const { updater, asked, updates, say } = open({ changed: () => { changes++; } });
  check.equal(updates.ready(), false); await updates.offerAgain(); check.equal(asked.length, 0); // nothing waits: nothing is asked
  await updates.start(); check.equal(updates.ready(), false);
  say("later"); updater.handlers["update-downloaded"]({ version: "1.0.1-beta.1" }); await settle();
  check.equal(updates.ready(), true); check.equal(changes, 1); check.equal(asked.length, 1); check.deepEqual(updater.installs, []);
  updater.handlers["update-downloaded"]({ version: "1.0.1-beta.1" }); await settle(); check.equal(changes, 1); check.equal(asked.length, 1); // the same version changes nothing
  await updates.offerAgain(); check.equal(asked.length, 2); check.equal(asked[1].message, "A new version of Vault is ready: 1.0.1 beta (build 1)"); check.deepEqual(updater.installs, []); check.equal(updates.ready(), true);
  say("install"); await updates.offerAgain(); check.equal(asked.length, 3); check.deepEqual(updater.installs, [[true, true]]);
  updater.handlers["update-downloaded"]({ version: "1.0.1-beta.2" }); await settle(); check.equal(changes, 2); // a newer download is marked too
  updates.stop(); check.equal(updates.ready(), false); await updates.offerAgain(); check.equal(asked.length, 4);
}
{
  // The mark does not open a second question over one already open.
  let release; const gate = new Promise(done => { release = done; });
  const { updater, asked, updates } = open({ ask: async text => { asked.push(text); await gate; return "later"; } });
  await updates.start(); updater.handlers["update-downloaded"]({ version: "1.0.1-beta.1" }); await settle();
  void updates.offerAgain(); await settle(); check.equal(asked.length, 1); release(); await settle();
}
// ---- the menu's check: what it answers, and a download that fails is never an unhandled rejection --------------------------------------------------------
{
  const { updater, updates } = open(), notStarted = await updates.checkNow();
  check.deepEqual(notStarted, { ok: false, code: "unavailable" }); check.equal(updater.checks, 0); // before start nothing is asked of the updater
  await updates.start();
  updater.result = { isUpdateAvailable: true, downloadPromise: Promise.resolve([]) };
  check.deepEqual(await updates.checkNow(), { ok: true, found: true }); check.equal(updater.checks, 1);
  updater.result = { isUpdateAvailable: false, downloadPromise: null };
  check.deepEqual(await updates.checkNow(), { ok: true, found: false });
  updater.result = null; // electron-updater answers null when it is inactive
  check.deepEqual(await updates.checkNow(), { ok: false, code: "unavailable" });
  updater.result = undefined; check.deepEqual(await updates.checkNow(), { ok: false, code: "unavailable" });
  updater.result = { isUpdateAvailable: "yes" }; check.deepEqual(await updates.checkNow(), { ok: true, found: false }); // only a true answer is a found update
  updater.failing = true; check.deepEqual(await updates.checkNow(), { ok: false, code: "unavailable" }); updater.failing = false;
  check.equal(updater.installs.length, 0); // a check never installs, and never asks
  updates.stop(); updater.result = { isUpdateAvailable: true }; const checks = updater.checks;
  check.deepEqual(await updates.checkNow(), { ok: false, code: "unavailable" }); check.equal(updater.checks, checks); // after stop nothing is asked either
}
{
  // A download that fails after a check, from the menu or from the timer, has its rejection handled here: nobody else waits for it.
  const unhandled = []; const listen = reason => { unhandled.push(reason); }; process.on("unhandledRejection", listen);
  try {
    const { updater, timers, updates } = open(); await updates.start();
    let attached = 0; const download = () => { const promise = Promise.reject(new Error("download failed")), catcher = promise.catch.bind(promise); promise.catch = handler => { attached++; return catcher(handler); }; return promise; };
    updater.result = { isUpdateAvailable: true, downloadPromise: download() };
    check.deepEqual(await updates.checkNow(), { ok: true, found: true }); check.equal(attached, 1);
    updater.result = { isUpdateAvailable: true, downloadPromise: download() }; timers.list[0].run(); await settle(); check.equal(attached, 2);
    updater.result = { isUpdateAvailable: true, downloadPromise: download() }; timers.list[1].run(); await settle(); check.equal(attached, 3);
    await new Promise(done => setTimeout(done, 20)); check.deepEqual(unhandled, []);
    updates.stop();
  } finally { process.off("unhandledRejection", listen); }
  // The label of a waiting update is its version as the person reads it, and nothing while none waits.
  const { updater, updates } = open(); check.equal(updates.label(), null); await updates.start(); check.equal(updates.label(), null);
  updater.handlers["update-downloaded"]({ version: "1.2.0-beta.3" }); await settle(); check.equal(updates.label(), "1.2.0 beta (build 3)");
  updater.handlers["update-downloaded"]({ version: "garbage" }); await settle(); check.equal(updates.label(), ""); // not a version: waiting, with no label to show
  updates.stop(); check.equal(updates.label(), null);
}

// ---- the question: impersonal, in both languages, with the version only when it is a version -------------------------------------------------------------
const english = updateText("en", "0.2.0"), spanish = updateText("es", "0.2.0");
check.deepEqual(english, { message: "A new version of Vault is ready: 0.2.0", detail: "The version is already downloaded. Installing it closes Vault and opens it again. If later is chosen, the question comes back the next time Vault starts.", install: "Install now", later: "Later" });
check.deepEqual(spanish, { message: "Hay una versión nueva de Vault: 0.2.0", detail: "La versión ya está descargada. Al instalarla, Vault se cierra y se vuelve a abrir. Si se elige más tarde, la pregunta vuelve en el próximo inicio de Vault.", install: "Instalar ahora", later: "Más tarde" });
for (const version of ["", "latest", "1.0", "<b>x</b>", "1.2.3\nInstall", "1.2.3-" + "a".repeat(40), "https://example.com/x", "v1.2.3"]) { check.equal(updateText("en", version).message, "A new version of Vault is ready"); check.equal(updateText("es", version).message, "Hay una versión nueva de Vault"); }
check.equal(updateText("en", "1.2.3-rc.1").message, "A new version of Vault is ready: 1.2.3-rc.1");
// ---- the version as the person reads it: 1.0.0 beta (build N); the package files carry 1.0.0-beta.N so that each build is newer than the one before ------
check.equal(updateText("en", "1.0.0-beta").message, "A new version of Vault is ready: 1.0.0 beta"); check.equal(updateText("es", "1.0.0-beta").message, "Hay una versión nueva de Vault: 1.0.0 beta");
check.equal(updateText("en", "1.0.0-beta.2").message, "A new version of Vault is ready: 1.0.0 beta (build 2)"); check.equal(updateText("es", "1.0.0-beta.12").message, "Hay una versión nueva de Vault: 1.0.0 beta (build 12)");
check.equal(versionLabel("1.0.0-beta.1"), "1.0.0 beta (build 1)"); check.equal(versionLabel("1.0.1-beta.1"), "1.0.1 beta (build 1)"); check.equal(versionLabel("1.0.0"), "1.0.0"); check.equal(versionLabel("1.0.0-beta"), "1.0.0 beta"); check.equal(versionLabel("1.0.0-beta.0"), "1.0.0-beta.0");
check.equal(versionLabel("1.0.0-beta.x"), "1.0.0-beta.x"); check.equal(versionLabel("garbage"), ""); check.equal(versionLabel(undefined), ""); check.equal(versionLabel("1.0.0-beta.1\n"), "");
{
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")), root = JSON.parse(await readFile(new URL("../../../package.json", import.meta.url), "utf8"));
  check.equal(manifest.version, "1.2.0-beta.1"); check.equal(root.version, "1.2.0-beta.1"); check.equal("buildNumber" in manifest, false); check.equal("buildNumber" in root, false);
  check.equal(await readVersion(new URL("../package.json", import.meta.url)), "1.2.0 beta (build 1)"); check.equal(await readVersion(new URL("../missing.json", import.meta.url)), "");
  for (const name of ["core", "client", "service", "cli"]) check.equal(JSON.parse(await readFile(new URL(`../../${name}/package.json`, import.meta.url), "utf8")).version, manifest.version);
}

// ---- the steps an installed copy takes, through electron-updater's own comparison and release choice (nothing is published, nothing is downloaded) ------
{
  const { NsisUpdater } = createRequire(import.meta.url)("electron-updater"), { HttpError } = createRequire(import.meta.url)("builder-util-runtime");
  const atom = tags => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${tags.map(tag => `<entry><id>x/${tag}</id><link rel="alternate" href="https://github.com/TXMSKA/Vault/releases/tag/${tag}"/><title>${tag}</title><content>No content.</content></entry>`).join("")}</feed>`;
  const installed = version => { const updater = new NsisUpdater(undefined, { version, name: "Vault", isPackaged: true, appUpdateConfigPath: "x", userDataPath: "x", baseCachePath: "x", whenReady: async () => undefined, quit() {}, relaunch() {} }); configureUpdater(updater); return updater; };
  // What the releases hold: a beta tag publishes beta.yml and a plain tag latest.yml, as electron-builder names the channel file from the version.
  const found = async (version, tags, latest) => {
    const updater = installed(version); updater.setFeedURL(FEED); const provider = await updater.clientPromise;
    provider.httpRequest = async url => String(url).endsWith(".atom") ? atom(tags) : JSON.stringify({ tag_name: latest });
    provider.executor = { request: async options => { const [, tag, channel] = /download\/(v[^/]+)\/(\w+)\.yml/.exec(`${options.path}`); if (channel !== (tag.includes("-") ? tag.split("-")[1].split(".")[0] : "latest")) throw new HttpError(404); return `version: ${tag.slice(1)}\nfiles:\n  - url: Vault-Setup-x64.exe\n    sha512: aaaa\npath: Vault-Setup-x64.exe\nsha512: aaaa\nreleaseDate: '2026-12-01T00:00:00.000Z'\n`; } };
    const info = await provider.getLatestVersion(); return { version: info.version, newer: await updater.isUpdateAvailable(info) };
  };
  check.deepEqual(await found("0.2.1", ["v1.0.0-beta.1", "v0.2.1"], "v0.2.1"), { version: "1.0.0-beta.1", newer: true }); // 0.2.x to 1.0.0 beta
  check.deepEqual(await found("1.0.0-beta.1", ["v1.0.0-beta.2", "v1.0.0-beta.1", "v0.2.1"], "v0.2.1"), { version: "1.0.0-beta.2", newer: true }); // build 1 to build 2
  check.deepEqual(await found("1.0.0-beta.2", ["v1.0.0", "v1.0.0-beta.2", "v1.0.0-beta.1"], "v1.0.0"), { version: "1.0.0", newer: true }); // 1.0.0 beta to 1.0.0
  check.deepEqual(await found("1.0.0-beta.1", ["v1.0.1-beta.1", "v1.0.0-beta.1", "v0.2.1"], "v1.0.1-beta.1"), { version: "1.0.1-beta.1", newer: true }); // 1.0.0 beta to 1.0.1 beta
  check.deepEqual(await found("1.0.1-beta.1", ["v1.0.1-beta.1", "v1.0.0-beta.1"], "v1.0.1-beta.1"), { version: "1.0.1-beta.1", newer: false });
  check.deepEqual(await found("1.0.0-beta.2", ["v1.0.0-beta.2", "v1.0.0-beta.1"], "v1.0.0-beta.2"), { version: "1.0.0-beta.2", newer: false }); // nothing newer: nothing offered
  check.deepEqual(await found("1.0.0", ["v1.0.0", "v1.0.0-beta.2"], "v1.0.0"), { version: "1.0.0", newer: false }); // 1.0.0 never goes back to a beta
  check.equal((await found("1.0.0", ["v1.0.0-beta.9", "v1.0.0"], "v1.0.0")).newer, false);
}
for (const text of [...Object.values(english), ...Object.values(spanish)]) check.doesNotMatch(text, /—|–/);
for (const text of Object.values(spanish)) {
  check.doesNotMatch(text, /\b(vos|tu|tus|ti|contigo|sos|tenés|podés|querés|tené|elegí|escribí|guardá|ingresá|usá|abrí|confirmá|intentá|esperá|cerrá|probá|volvé|elegís|escribís|usás|ingresás|guardás|intentás|confirmás|abrís|verificá|revisá|hacé|ponés|te|le|les)\b/i);
  check.ok(!/\b\w+(?:á|í)\b(?=[.,:;]?\s|$)/.test(text.replace(/\b(está|aquí|así|sí|vía)\b/gi, "")), text);
}
for (const text of Object.values(english)) check.doesNotMatch(text, /\b(you|your|we|our)\b/i);

// ---- the files that make these decisions real ------------------------------------------------------------------------------------------------------
const config = await readFile(new URL("../electron-builder.yml", import.meta.url), "utf8"), main = await readFile(new URL("../src/main/main.ts", import.meta.url), "utf8"), app = await readFile(new URL("../src/main/app.ts", import.meta.url), "utf8");
check.match(config, /^publish:\r?\n  provider: github\r?\n  owner: TXMSKA\r?\n  repo: Vault\r?$/m); check.equal(FEED.owner, "TXMSKA"); check.equal(FEED.repo, "Vault");
check.match(config, /^appId: com\.txmska\.vault$/m); check.match(app, /setAppUserModelId\("com\.txmska\.vault"\)/);
for (const line of ["oneClick: false", "perMachine: false", "allowElevation: false", "createDesktopShortcut: false", "createStartMenuShortcut: true", "menuCategory: Cosmic", "deleteAppDataOnUninstall: false", "artifactName: Vault-Setup-x64.exe", "asar: true", "productName: Vault"]) check.match(config, new RegExp(`^\\s*${line}\\r?$`, "m"), line);
check.doesNotMatch(main, /noUpdates/); check.match(main, /start\(\)\.catch/); // production never turns the update check off
check.doesNotMatch(app, /noUpdates: true|noUpdates = true/); // the app itself sets it nowhere
check.doesNotMatch(main, /updater/); // nor does production stand anything in for electron-updater
