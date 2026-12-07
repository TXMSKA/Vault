import { app, clipboard, ClipboardItem, dialog, Menu, protocol, screen, session, shell } from "electron";
import type { BrowserWindow, WebContents } from "electron";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, resolveHome } from "vault-client";
import { filename } from "vault-core";
import { readVersion } from "./version.js";
import type { AppState, ImportChoice, ImportMapping, ImportSource, Result } from "../shared/api.js";
import { parseArgs } from "./args.ts";
import { createClipboard, windowsClipboard } from "./clipboard.ts";
import type { ClipboardPort } from "./clipboard.ts";
import { createEntries } from "./entries.ts";
import { createImports } from "./imports.ts";
import { createSync, quantumConfig } from "./sync.ts";
import { kitName, readBackup, writeKit } from "./files.ts";
import { registerIpc, STATE_CHANNEL } from "./ipc.ts";
import type { Handlers } from "./ipc.ts";
import { createLink, IDENTITY } from "./link.ts";
import { loadListWidth } from "./list-width.ts";
import type { Link } from "./link.ts";
import { dataFolder } from "./paths.ts";
import { SCHEME } from "./protocol.ts";
import { quitWhenIdle } from "./quit.ts";
import { BACKGROUND, resolveLanguage, THEME } from "./theme.ts";
import { createShortNotice, hasShortEnvironmentValue } from "./short-notice.ts";
import { createTour } from "./tour.ts";
import { createUpdates } from "./update.ts";
import type { UpdateText, UpdaterPort } from "./update.ts";
import { entersRequestMode, requestSize } from "./request-window.ts";
import { fitSize, loadWindowSize } from "./window-size.ts";
import { createWindow, enterRequestShape, leaveRequestShape, resizeRequest, secureSession } from "./window.ts";
export const PARTITION = "vault-app";
function nativeHelper() {
  const root = app.isPackaged ? join(dirname(process.execPath), "lib") : fileURLToPath(new URL("../../..", import.meta.url));
  return join(root, "helper", "bin", "vault-helper.exe");
}
function clearWindowsClipboard(marker: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const helper = execFile(nativeHelper(), ["clipboard-clear"], { windowsHide: true, timeout: 60000, maxBuffer: 128 }, error => {
      if (error) reject(new Error("clipboard unavailable")); else resolve();
    });
    helper.stdin?.on("error", () => {});
    helper.stdin?.end(`${JSON.stringify({ marker })}\n`);
  });
}
/** What the app asks of the operating system's dialogs and printers; a test replaces them, since nobody is there to answer. */
export type Platform = {
  saveFile(window: BrowserWindow): Promise<string | undefined>;
  openFile(window: BrowserWindow): Promise<string | undefined>;
  chooseAttachment(window: BrowserWindow): Promise<string | undefined>;
  chooseImport(window: BrowserWindow): Promise<string | undefined>;
  saveAttachment(window: BrowserWindow, name: string): Promise<string | undefined>;
  chooseFolder(window: BrowserWindow): Promise<string | undefined>;
  print(contents: WebContents): Promise<Result>;
  clipboard: ClipboardPort;
  /** Opens a website in the person's browser. */
  openUrl(url: string): Promise<void>;
  /** Asks whether to install a downloaded update now or later. */
  askUpdate(window: BrowserWindow, text: UpdateText): Promise<"install" | "later">;
};
export const systemPlatform: Platform = {
  async saveFile(window) {
    const answer = await dialog.showSaveDialog(window, { defaultPath: join(homedir(), "Vault recovery kit.txt"), filters: [{ name: "Text", extensions: ["txt"] }], properties: ["showOverwriteConfirmation"] });
    return answer.canceled ? undefined : answer.filePath;
  },
  async openFile(window) {
    const answer = await dialog.showOpenDialog(window, { filters: [{ name: "Vault backup", extensions: ["vault", "json"] }, { name: "All files", extensions: ["*"] }], properties: ["openFile"] });
    return answer.canceled ? undefined : answer.filePaths[0];
  },
  async chooseAttachment(window) {
    const answer = await dialog.showOpenDialog(window, { filters: [{ name: "All files", extensions: ["*"] }], properties: ["openFile"] });
    return answer.canceled ? undefined : answer.filePaths[0];
  },
  async chooseImport(window) {
    const answer = await dialog.showOpenDialog(window, { filters: [{ name: "Password exports", extensions: ["1pux", "csv", "json", "xml", "zip", "txt"] }, { name: "All files", extensions: ["*"] }], properties: ["openFile"] });
    return answer.canceled ? undefined : answer.filePaths[0];
  },
  async saveAttachment(window, name) {
    const answer = await dialog.showSaveDialog(window, { defaultPath: join(homedir(), "Downloads", filename(name)), properties: ["showOverwriteConfirmation"] });
    return answer.canceled ? undefined : answer.filePath;
  },
  async chooseFolder(window) {
    const answer = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
    return answer.canceled ? undefined : answer.filePaths[0];
  },
  clipboard: process.platform === "win32"
    ? windowsClipboard(formats => clipboard.write([new ClipboardItem(formats)]), clearWindowsClipboard)
    : { readText: () => clipboard.readText(), writeText: text => clipboard.writeText(text), clear: () => clipboard.clear() },
  openUrl: url => shell.openExternal(url),
  async askUpdate(window, text) {
    const options = { type: "info" as const, title: "Vault", message: text.message, detail: text.detail, buttons: [text.install, text.later], defaultId: 0, cancelId: 1, noLink: true };
    const answer = window.isDestroyed() || !window.isVisible() ? await dialog.showMessageBox(options) : await dialog.showMessageBox(window, options);
    return answer.response === 0 ? "install" : "later";
  },
  print: contents => new Promise(done => contents.print({ silent: false, printBackground: true, pageSize: "A4", margins: { marginType: "none" } }, (printed, reason) => done(printed ? { ok: true } : { ok: false, code: /cancel/i.test(reason) ? "cancelled" : "print_failed" }))),
};
/**
 * `clipboardMs` is for tests only, so that the 30 seconds a copied value stays on the clipboard need not be waited out; the app itself never sets it.
 * `noUpdates` is for tests only too: it keeps the update check off (it is off in a development checkout anyway); the app itself never sets it.
 * `updater` is for tests only as well: it stands in for electron-updater and makes the check run as in an installed copy; the app itself never sets it.
 */
export type StartOptions = { argv?: string[]; env?: NodeJS.ProcessEnv; platform?: Partial<Platform>; clipboardMs?: number; noUpdates?: boolean; updater?: () => Promise<UpdaterPort> };
export type Running = { window: BrowserWindow; link: Link; compose(): AppState; stop(): Promise<void> };
/**
 * Does what Electron needs before it is ready: one instance per vault home, the sandbox for every page, the scheme the page is served on.
 * Answers the function that opens the window, or nothing when another instance already runs (it was told to come forward).
 */
export function prepare(options: StartOptions = {}): (() => Promise<Running>) | undefined {
  const args = parseArgs(options.argv ?? process.argv.slice(1)), home = resolveHome(options.env ?? process.env), platform: Platform = { ...systemPlatform, ...options.platform };
  // The browser's own files live in a folder of their own inside the vault home, so that removing the home's data takes them too; never in a folder the service owns.
  if (!app.isReady()) app.setPath("userData", dataFolder(home));
  if (options.clipboardMs !== undefined && (!Number.isSafeInteger(options.clipboardMs) || options.clipboardMs < 1)) throw new Error("invalid");
  if (!app.requestSingleInstanceLock()) { app.quit(); return undefined; }
  app.enableSandbox();
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
  return () => run(args.prompts, home, platform, options.clipboardMs, options.noUpdates === true, options.env ?? process.env, options.updater);
}
/** Prepares, then opens the window once Electron is ready. */
export async function start(options: StartOptions = {}): Promise<Running | undefined> { return prepare(options)?.(); }
async function run(promptsOnly: boolean, home: string, platform: Platform, clipboardMs: number | undefined, noUpdates: boolean, env: NodeJS.ProcessEnv, testUpdater?: () => Promise<UpdaterPort>): Promise<Running> {
  await app.whenReady();
  app.setAppUserModelId("com.txmska.vault"); Menu.setApplicationMenu(null);
  const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "..", "renderer"), icon = join(here, "..", "..", "..", "..", "assets", "icon", "vault-icon-512.png");
  secureSession(session.fromPartition(PARTITION), root);
  // The full window opens at the size the person last gave it, fitted to the main screen, and maximised again if it was.
  const windowSize = await loadWindowSize(app.getPath("userData"));
  const fittedSize = () => fitSize(windowSize.get(), screen.getPrimaryDisplay().workArea);
  let maximizeOnShow = windowSize.get().maximized;
  const window = createWindow({ preload: join(here, "..", "preload", "preload.cjs"), partition: PARTITION, background: BACKGROUND.surface, size: fittedSize(), ...existsSync(icon) ? { icon } : {} });
  const handle = () => { const bytes = window.getNativeWindowHandle(); return (bytes.length >= 8 ? bytes.readBigUInt64LE(0) : BigInt(bytes.readUInt32LE(0))).toString(); };
  const link = createLink({ connect: () => connect({ app: IDENTITY, home }), handle });
  const tour = createTour(app.getPath("userData")); await tour.load();
  const shortNotice = createShortNotice(app.getPath("userData")); await shortNotice.load();
  const listWidth = await loadListWidth(app.getPath("userData")), versionText = await readVersion(join(here, "..", "..", "package.json"));
  const copied = createClipboard(platform.clipboard, clipboardMs === undefined ? {} : { ms: clipboardMs });
  const entries = createEntries({ service: () => link.service(), clipboard: copied, openUrl: platform.openUrl });
  const imports = createImports({ service: () => link.service() });
  const sync = createSync({ service: () => link.service(), quantum: () => quantumConfig(env), openUrl: platform.openUrl, chooseFolder: () => platform.chooseFolder(window), refresh: () => link.refresh() });
  sync.foreground(window.isFocused());
  const idle = promptsOnly ? quitWhenIdle({ pending: () => link.snapshot().pending, quit: () => app.quit() }) : undefined;
  // Updates are checked once the window has been shown, so a start only for prompts never asks about an update nobody opened Vault for.
  const updates = createUpdates({
    updater: testUpdater ?? (async () => (await import("electron-updater")).default.autoUpdater as unknown as UpdaterPort),
    packaged: app.isPackaged || testUpdater !== undefined, disabled: noUpdates,
    language: () => resolveLanguage(link.snapshot().settings.language, app.getLocale()),
    ask: text => platform.askUpdate(window, text),
    changed: () => { push(); },
  });
  const reveal = () => {
    if (window.isDestroyed()) return; if (window.isMinimized()) window.restore();
    if (maximizeOnShow && !requestWindow) { maximizeOnShow = false; window.maximize(); }
    window.show(); window.focus(); void updates.start();
  };
  let sent = "", closing = false, force = false, open = false;
  // The request window: a start for requests that nobody opened shows only the request card, and closes once the last request is answered or expired.
  let requestWindow = false, openedByHand = false, requestShown = false, requestHeight = 0, deferredArrival = false, requestTimer: NodeJS.Timeout | undefined;
  const workArea = () => screen.getDisplayMatching(window.getBounds()).workArea;
  // Before the Windows setting is available, wait out the maximum Windows double-click interval.
  const maxWindowsDoubleClickMs = 5000;
  let doubleClickMs = process.platform === "win32" ? maxWindowsDoubleClickMs : 500;
  const compose = (): AppState => {
    const snapshot = link.snapshot();
    return {
      phase: snapshot.phase, problem: snapshot.problem, created: snapshot.created, unlocked: snapshot.unlocked, hello: snapshot.hello, helloAvailable: snapshot.helloAvailable, settings: snapshot.settings,
      tour: tour.pending(), listWidth: listWidth.get(), doubleClickMs, closing, prompt: snapshot.prompt, waiting: snapshot.pending, requestWindow, shortNotice: shortNotice.shows(),
      language: resolveLanguage(snapshot.settings.language, app.getLocale()), theme: THEME, computer: hostname(), version: versionText, maximized: window.isMaximized(), update: updates.ready(),
    };
  };
  const push = () => {
    if (window.isDestroyed()) return;
    const state = compose(), key = JSON.stringify(state);
    if (key !== sent) { sent = key; if (!window.webContents.isLoading()) window.webContents.send(STATE_CHANNEL, state); }
  };
  let readingMouseSettings = false;
  const refreshMouseSettings = () => {
    if (process.platform !== "win32" || readingMouseSettings) return;
    readingMouseSettings = true;
    const helper = execFile(nativeHelper(), ["double-click-time"], { windowsHide: true, timeout: 60000, maxBuffer: 128 }, (error, stdout) => {
      readingMouseSettings = false;
      const ms = Number(/^\{"ms":([1-9]\d{0,3})\}\n$/.exec(stdout)?.[1]);
      if (!error && ms >= 1 && ms <= maxWindowsDoubleClickMs) { doubleClickMs = ms; push(); }
    });
    helper.stdin?.on("error", () => {});
    helper.stdin?.end("{}\n");
  };
  refreshMouseSettings();
  // Nothing deleted can be put back, and no list is kept, once the vault is locked.
  // The window in the shape of the request window is shown once the card has told its height, or after a short wait if it does not.
  const showRequest = () => { if (requestShown || window.isDestroyed()) return; requestShown = true; if (requestTimer) { clearTimeout(requestTimer); requestTimer = undefined; } reveal(); };
  const enterRequest = () => {
    requestWindow = true; requestShown = false; requestHeight = 0;
    enterRequestShape(window, requestSize(300, workArea()));
    requestTimer = setTimeout(showRequest, 1500); requestTimer.unref(); push();
  };
  const leaveRequest = () => { if (!requestWindow) return; requestWindow = false; requestShown = true; if (requestTimer) { clearTimeout(requestTimer); requestTimer = undefined; } if (!window.isDestroyed()) leaveRequestShape(window, fittedSize()); push(); };
  // A request arrives: the small window when nobody opened Vault, else the full window as before. Before the service has said whether a vault exists, nothing can be drawn, so the choice waits.
  const arrived = () => {
    if (window.isDestroyed() || requestWindow) return;
    const snapshot = link.snapshot();
    if (!openedByHand && !window.isVisible() && snapshot.phase !== "ready") { deferredArrival = true; return; }
    if (entersRequestMode({ promptsOnly, openedByHand, visible: window.isVisible(), hasPrompt: snapshot.prompt !== null })) enterRequest(); else reveal();
  };
  link.onChange(snapshot => {
    if (open && !snapshot.unlocked) { entries.forget(); imports.forget(); } open = snapshot.unlocked;
    if (deferredArrival && snapshot.phase === "ready") { deferredArrival = false; if (snapshot.pending > 0) arrived(); }
    push();
  });
  link.onArrival(arrived);
  link.onDrained(() => { if (requestWindow && !window.isDestroyed()) window.close(); });
  window.on("maximize", push); window.on("unmaximize", push);
  // The size the person gives the full window is kept a moment after they stop resizing; the request window's own shape is never kept.
  let sizeTimer: NodeJS.Timeout | undefined;
  const keepSize = () => {
    if (requestWindow || window.isDestroyed() || window.isMinimized() || !window.isVisible()) return;
    if (sizeTimer) clearTimeout(sizeTimer);
    sizeTimer = setTimeout(saveSize, 400); sizeTimer.unref();
  };
  function saveSize() {
    sizeTimer = undefined; if (requestWindow || window.isDestroyed() || window.isMinimized()) return;
    const maximized = window.isMaximized(), bounds = maximized ? window.getNormalBounds() : window.getBounds();
    void windowSize.save({ width: bounds.width, height: bounds.height, maximized }).catch(() => {});
  }
  window.on("resize", keepSize); window.on("maximize", keepSize); window.on("unmaximize", keepSize);
  // A resize in the last moment before the window closes is kept too.
  window.on("close", () => { if (sizeTimer) { clearTimeout(sizeTimer); saveSize(); } });
  window.on("focus", () => { sync.foreground(true); refreshMouseSettings(); void link.refresh(); }); window.on("blur", () => { sync.foreground(false); });
  app.on("second-instance", (_event, argv) => { if (parseArgs(argv).prompts) return; openedByHand = true; idle?.interact(); leaveRequest(); reveal(); });
  // Closing while the recovery key is on screen and was neither saved nor printed asks first; the window shows the question and answers it.
  // A close the person confirmed passes once.
  window.on("close", event => {
    if (force) { force = false; return; }
    if (link.recovery() === undefined || link.secured()) return;
    event.preventDefault(); closing = true; push();
  });
  // A call that finds the vault locked tells the window at once instead of at the next turn.
  const read = async <T extends object>(work: Promise<Result<T>>) => { const result = await work; if (!result.ok && result.code === "locked") void link.refresh(); return result; };
  const handlers: Handlers = {
    state: () => compose(),
    create: ({ password }) => link.create(password),
    chooseBackup: async () => {
      const file = await platform.openFile(window); if (!file) return { ok: false, code: "cancelled" };
      const backup = await readBackup(file); if (!backup) return { ok: false, code: "invalid_backup" };
      link.backup.set(file, backup); return { ok: true, name: basename(file) };
    },
    restoreBackup: ({ password }) => link.restoreBackup(password),
    unlock: ({ password, id }) => id ? link.unlockPrompt(id, password) : requestWindow ? { ok: false, code: "not_found" } : link.unlock(password),
    unlockWithHello: input => input ? link.unlockPromptWithHello(input.id) : requestWindow ? { ok: false, code: "not_found" } : link.unlockWithHello(),
    recover: ({ recovery, password }) => link.recover(recovery, password),
    lock: () => link.lock(),
    saveRecoverySheet: async (): Promise<Result<{ name: string }>> => {
      const recovery = link.recovery(); if (!recovery) return { ok: false, code: "no_recovery" };
      const file = await platform.saveFile(window); if (!file) return { ok: false, code: "cancelled" };
      const outcome = await writeKit(file, recovery);
      if (outcome === "saved") link.secure();
      return outcome === "saved" ? { ok: true, name: kitName(file) } : { ok: false, code: outcome === "exists" ? "exists" : "save_failed" };
    },
    printRecoverySheet: async () => {
      if (!link.recovery()) return { ok: false, code: "no_recovery" };
      const result = await platform.print(window.webContents); if (result.ok) link.secure(); return result;
    },
    finishSetup: () => { link.release(); closing = false; push(); return { ok: true }; },
    approveRun: ({ id, password }) => link.approveRun(id, password),
    approveRunWithHello: ({ id }) => link.approveRunWithHello(id),
    allowImport: ({ id, password }) => link.allowImport(id, password),
    allowImportWithHello: ({ id }) => link.allowImportWithHello(id),
    dismissPrompt: ({ id }) => link.dismiss(id),
    keyApprove: ({ id, password }) => link.keyApprove(id, password),
    keyApproveWithHello: ({ id }) => link.keyApproveWithHello(id),
    keyRevoke: ({ app, entry }) => link.keyRevoke(app, entry),
    keyUsage: () => link.keyUsage(),
    entries: () => read(entries.list()),
    entryOpen: ({ id }) => read(entries.open(id)),
    entryReveal: ({ id, part }) => read(entries.reveal(id, part)),
    entryCopy: ({ id, part }) => read(entries.copy(id, part)),
    entryCode: ({ id }) => read(entries.code(id)),
    entryCopyCode: ({ id }) => read(entries.copyCode(id)),
    entryCopySelection: ({ text }) => link.snapshot().unlocked ? read(entries.copySelection(text)) : { ok: false, code: "locked" },
    entryOpenSite: ({ id }) => read(entries.openSite(id)),
    entryFavorite: ({ id, favorite }) => read(entries.favorite(id, favorite)),
    entrySave: async ({ entry, expected, shortNotice: consent }) => {
      if (shortNotice.shows() && !consent && hasShortEnvironmentValue(entry)) return { ok: false, code: "invalid" };
      const result = await read(entries.save(entry, expected));
      if (result.ok && consent === "hide") { await shortNotice.hide(); push(); }
      return result;
    },
    entryRemove: ({ id, expected }) => read(entries.remove(id, expected)),
    entryUndo: ({ id }) => read(entries.undo(id)),
    entryAttach: async () => {
      if (!link.snapshot().unlocked) return { ok: false, code: "locked" };
      const path = await platform.chooseAttachment(window); if (!path) return { ok: false, code: "cancelled" };
      return link.snapshot().unlocked ? read(entries.attach(path)) : { ok: false, code: "locked" };
    },
    entryAttachDropped: ({ path }) => link.snapshot().unlocked ? read(entries.attach(path)) : { ok: false, code: "locked" },
    entryDownload: ({ id, file }) => read(entries.download(id, file, name => platform.saveAttachment(window, name))),
    entryDiscard: () => entries.discard(),
    importChoose: async () => {
      if (!link.snapshot().unlocked) return { ok: false, code: "locked" };
      const path = await platform.chooseImport(window); if (!path) return { ok: false, code: "cancelled" };
      return imports.choose(path, basename(path));
    },
    importDropped: ({ path }) => link.snapshot().unlocked ? imports.choose(path, basename(path)) : { ok: false, code: "locked" },
    importPreview: ({ source, mapping }) => read(imports.preview(source as ImportSource, mapping as ImportMapping | null)),
    importDetail: ({ session, index, reveal }) => read(imports.detail(session, index, reveal)),
    importCommit: ({ session, rest, items }) => read(imports.commit(session, rest as ImportChoice, items as Record<string, ImportChoice>)),
    importCancel: ({ session }) => read(imports.cancel(session)),
    syncStatus: () => read(sync.status()),
    syncSignIn: () => read(sync.signIn()),
    syncWait: () => read(sync.wait()),
    syncCancel: () => sync.cancel(),
    syncChooseFolder: () => sync.chooseFolder(),
    syncSetup: ({ via }) => read(sync.setup(via)),
    syncJoin: input => read(sync.join(input.via, "password" in input ? { password: input.password } : { recovery: input.recovery })),
    syncMove: () => read(sync.move()),
    syncNow: () => read(sync.now()),
    syncLeave: ({ remove, signOut }) => read(sync.leave(remove, signOut)),
    syncSignOut: () => read(sync.signOut()),
    syncAcceptance: () => read(sync.acceptance()),
    syncAcceptanceWait: () => read(sync.acceptanceWait()),
    syncAcceptanceOpen: () => read(sync.openAcceptance()),
    saveSettings: next => link.saveSettings(next),
    setListWidth: async ({ width }) => { const saved = listWidth.save(width); push(); await saved; return { ok: true }; },
    enableHello: ({ password }) => link.enableHello(password),
    disableHello: () => link.disableHello(),
    dismissTour: async () => { await tour.dismiss(); push(); return { ok: true }; },
    fitRequest: ({ id, height }) => {
      if (!requestWindow || window.isDestroyed() || link.snapshot().prompt?.id !== id) return { ok: false, code: "not_found" };
      if (height !== requestHeight) { requestHeight = height; resizeRequest(window, requestSize(height, workArea())); }
      showRequest(); return { ok: true };
    },
    openVault: () => { if (!requestWindow) return { ok: false, code: "not_found" }; openedByHand = true; idle?.interact(); leaveRequest(); reveal(); return { ok: true }; },
    cancelClose: () => { closing = false; push(); },
    confirmClose: () => { force = true; closing = false; push(); window.close(); },
    interact: () => { idle?.interact(); },
    retry: () => { link.retry(); },
    minimize: () => { window.minimize(); },
    installUpdate: () => updates.offerAgain(),
    toggleMaximize: () => { if (window.isMaximized()) window.unmaximize(); else window.maximize(); },
    close: () => { window.close(); },
  };
  const unregister = registerIpc(() => window.isDestroyed() ? undefined : window.webContents, handlers);
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= (async () => { idle?.interact(); updates.stop(); unregister(); await Promise.all([copied.close(), listWidth.flush(), shortNotice.flush(), windowSize.flush()]); entries.forget(); imports.forget(); await link.stop(); })();
  // Quitting leaves the service first, so Vault locks as its settings say when this was the last app.
  app.on("before-quit", event => { event.preventDefault(); void stop().finally(() => app.exit(0)); });
  window.on("closed", () => app.quit()); app.on("window-all-closed", () => app.quit());
  window.once("ready-to-show", () => { if (!promptsOnly) reveal(); });
  await window.loadURL(`app://vault/`);
  link.start(); idle?.arm();
  return { window, link, compose, stop };
}
