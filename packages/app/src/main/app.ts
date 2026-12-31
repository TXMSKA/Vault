import { app, autoUpdater, clipboard, ClipboardItem, dialog, Menu, powerMonitor, protocol, screen, session, shell } from "electron";
import type { BrowserWindow, WebContents } from "electron";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, resolveHome } from "vault-client";
import { familyOf, filename } from "vault-core";
import { readVersion } from "./version.js";
import type { AppState, ImportChoice, ImportMapping, ImportSource, Result } from "../shared/api.js";
import { parseArgs } from "./args.ts";
import { createClipboard, windowsClipboard } from "./clipboard.ts";
import type { ClipboardPort } from "./clipboard.ts";
import { createEntries } from "./entries.ts";
import { createAskFiles } from "./ask-files.ts";
import { createExport } from "./export.ts";
import { createImports } from "./imports.ts";
import { browserPage, createSync, quantumConfig } from "./sync.ts";
import { kitName, readBackup, writeKit } from "./files.ts";
import { registerIpc, STATE_CHANNEL } from "./ipc.ts";
import type { Handlers } from "./ipc.ts";
import { codeOf, createLink, IDENTITY } from "./link.ts";
import { loadListWidth } from "./list-width.ts";
import type { Link } from "./link.ts";
import { dataFolder } from "./paths.ts";
import { startAgent, stopAgent } from "./tray.ts";
import { SCHEME } from "./protocol.ts";
import { createReopen, quitWhenIdle, showsUnreached, UNREACHED_MS } from "./quit.ts";
import { BACKGROUND, resolveLanguage, THEME } from "./theme.ts";
import { createShortNotice, hasShortEnvironmentValue } from "./short-notice.ts";
import { createSshHosts } from "./ssh-hosts.ts";
import { createUnlockMemory } from "./unlock-memory.ts";
import { createTour } from "./tour.ts";
import { createUpdates } from "./update.ts";
import { createPasskeyProvider } from "./passkeys.ts";
import type { UpdateText, UpdaterPort } from "./update.ts";
import { bringToFront, enterRequestShape, entersRequestMode, leaveRequestShape, requestSize } from "./request-window.ts";
import { fitSize, loadWindowSize } from "./window-size.ts";
import { createWindow, resizeRequest, secureSession } from "./window.ts";
export const PARTITION = "vault-app";
function nativeHelper() {
  const root = app.isPackaged ? join(dirname(process.execPath), "lib") : fileURLToPath(new URL("../../..", import.meta.url));
  return join(root, "helper", "bin", "vault-helper.exe");
}
/** Vault's Windows passkey provider, beside the helper. */
function passkeyHelper() { return join(dirname(nativeHelper()), "vault-passkey.exe"); }
/** The Microsoft Store package: Windows updates it, and only it can be a passkey provider. */
const fromStore = process.windowsStore === true;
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
  /** Where to write the encrypted copy; the suggested name is "Vault backup.vault". */
  saveBackup(window: BrowserWindow): Promise<string | undefined>;
  openFile(window: BrowserWindow): Promise<string | undefined>;
  chooseAttachment(window: BrowserWindow): Promise<string | undefined>;
  chooseImport(window: BrowserWindow): Promise<string | undefined>;
  saveAttachment(window: BrowserWindow, name: string): Promise<string | undefined>;
  chooseFolder(window: BrowserWindow): Promise<string | undefined>;
  print(contents: WebContents): Promise<Result>;
  clipboard: ClipboardPort;
  /** The text on the clipboard, read only when the person presses Paste. */
  pasteText(): Promise<string>;
  /** Opens a website in the person's browser. */
  openUrl(url: string): Promise<void>;
  /** Asks whether to install a downloaded update now or later. */
  askUpdate(window: BrowserWindow, text: UpdateText): Promise<"install" | "later">;
  /** Calls `listener` when Windows locks or the computer goes to sleep; the answer stops listening. */
  systemLocks(listener: () => void): () => void;
  /** Takes Vault's icon out of the notification area, after a --quit that really closed Vault. */
  stopAgent(): void;
};
export const systemPlatform: Platform = {
  stopAgent,
  systemLocks(listener) {
    powerMonitor.on("lock-screen", listener); powerMonitor.on("suspend", listener);
    return () => { powerMonitor.off("lock-screen", listener); powerMonitor.off("suspend", listener); };
  },
  async saveFile(window) {
    const answer = await dialog.showSaveDialog(window, { defaultPath: join(homedir(), "Vault recovery kit.txt"), filters: [{ name: "Text", extensions: ["txt"] }], properties: ["showOverwriteConfirmation"] });
    return answer.canceled ? undefined : answer.filePath;
  },
  async saveBackup(window) {
    const answer = await dialog.showSaveDialog(window, { defaultPath: join(homedir(), "Vault backup.vault"), filters: [{ name: "Vault backup", extensions: ["vault"] }, { name: "All files", extensions: ["*"] }] });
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
    const answer = await dialog.showOpenDialog(window, { filters: [{ name: "Password exports", extensions: ["1pux", "csv", "json", "xml", "zip", "txt", "env"] }, { name: "All files", extensions: ["*"] }], properties: ["openFile"] });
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
  pasteText: () => clipboard.readText(),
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
  // Close from the icon in the notification area when no Vault is open: there is nothing to close.
  if (args.quit) { platform.stopAgent(); app.quit(); return undefined; }
  app.enableSandbox();
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
  return () => run(args.prompts, args.entry, home, platform, options.clipboardMs, options.noUpdates === true, options.env ?? process.env, options.updater);
}
/** Prepares, then opens the window once Electron is ready. */
export async function start(options: StartOptions = {}): Promise<Running | undefined> { return prepare(options)?.(); }
async function run(promptsOnly: boolean, firstEntry: string | undefined, home: string, platform: Platform, clipboardMs: number | undefined, noUpdates: boolean, env: NodeJS.ProcessEnv, testUpdater?: () => Promise<UpdaterPort>): Promise<Running> {
  await app.whenReady();
  app.setAppUserModelId("com.txmska.vault"); Menu.setApplicationMenu(null); startAgent();
  const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "..", "renderer"), icon = join(here, "..", "..", "..", "..", "assets", "icon", "vault-icon-512.png");
  secureSession(session.fromPartition(PARTITION), root);
  // The full window opens at the size the person last gave it, fitted to the main screen, and maximised again if it was.
  const windowSize = await loadWindowSize(app.getPath("userData"));
  const fittedSize = () => fitSize(windowSize.get(), screen.getPrimaryDisplay().workArea);
  let maximizeOnShow = windowSize.get().maximized;
  const window = createWindow({ preload: join(here, "..", "preload", "preload.cjs"), partition: PARTITION, background: BACKGROUND.surface, size: fittedSize(), ...existsSync(icon) ? { icon } : {} });
  const handle = () => { const bytes = window.getNativeWindowHandle(); return (bytes.length >= 8 ? bytes.readBigUInt64LE(0) : BigInt(bytes.readUInt32LE(0))).toString(); };
  // A start only for requests whose window nobody opened is a request-only presence: when it leaves, the vault does not lock.
  const requestOnly = () => promptsOnly && !openedByHand && (requestWindow || window.isDestroyed() || !window.isVisible());
  const unlockMemory = createUnlockMemory(app.getPath("userData")); await unlockMemory.load();
  const link = createLink({ connect: () => connect({ app: IDENTITY, home, requestOnly }), handle, unlockedWith: how => unlockMemory.set(how) });
  // A window the person opened asks Windows at once when that is how they last unlocked; one that opened by itself, or after a lock, never does.
  let helloDue = !promptsOnly;
  const tour = createTour(app.getPath("userData")); await tour.load();
  const shortNotice = createShortNotice(app.getPath("userData")); await shortNotice.load();
  const listWidth = await loadListWidth(app.getPath("userData")), versionText = await readVersion(join(here, "..", "..", "package.json"));
  const copied = createClipboard(platform.clipboard, clipboardMs === undefined ? {} : { ms: clipboardMs });
  const entries = createEntries({ service: () => link.service(), clipboard: copied, openUrl: platform.openUrl });
  const imports = createImports({ service: () => link.service() }), askFiles = createAskFiles();
  /** The request on screen, when it is this one, is not expired and asks for a file at that place. */
  const askedFile = (id: string, index: number) => { const { prompt, unlocked } = link.snapshot(); return unlocked && prompt?.kind === "entryask" && prompt.id === id && index < (prompt.files?.length ?? 0) && Date.now() < Date.parse(prompt.expiresAt) ? prompt : undefined; };
  const askRefused = (id: string, index: number) => askedFile(id, index) ? undefined : { ok: false as const, code: link.snapshot().unlocked ? "not_found" : "locked" };
  /** A file for one label of the request on screen, chosen in the dialog or dropped on its row: the same checks either way. */
  const askTake = async (id: string, index: number, path: string) => {
    const asked = askedFile(id, index); if (!asked) return askRefused(id, index)!;
    try { return { ok: true as const, file: await askFiles.choose(id, index, path, Date.parse(asked.expiresAt), () => !!askedFile(id, index)) }; }
    catch (error) { return { ok: false as const, code: codeOf(error) }; }
  };
  const exporter = createExport({ service: () => link.service(), unlocked: () => link.snapshot().unlocked, handle, choose: () => platform.saveBackup(window) });
  const sync = createSync({
    allowed: () => !requestWindow && (!promptsOnly || openedByHand) && !eraseInFront(),
    service: () => link.service(), quantum: () => quantumConfig(env), openUrl: platform.openUrl,
    chooseFolder: () => platform.chooseFolder(window), refresh: () => link.refresh(),
  });
  sync.foreground(window.isFocused());
  const idle = promptsOnly ? quitWhenIdle({ pending: () => link.snapshot().pending, quit: () => app.quit() }) : undefined;
  // Updates are checked once the window has been shown, so a start only for prompts never asks about an update nobody opened Vault for.
  const updates = createUpdates({
    updater: testUpdater ?? (async () => (await import("electron-updater")).default.autoUpdater as unknown as UpdaterPort),
    packaged: app.isPackaged || testUpdater !== undefined, disabled: noUpdates || fromStore,
    language: () => resolveLanguage(link.snapshot().settings.language, app.getLocale()),
    ask: text => platform.askUpdate(window, text),
    changed: () => { push(); },
  });
  const reveal = () => {
    if (window.isDestroyed()) return; if (window.isMinimized()) window.restore();
    if (maximizeOnShow && !requestWindow) { maximizeOnShow = false; window.maximize(); }
    // The request window is above the others already.
    if (requestWindow) { window.show(); window.focus(); } else bringToFront(window);
    void updates.start();
  };
  let sent = "", closing = false, force = false, open = false, sshBusy = false, sshOwn: string | null = null, sshCheck = 0;
  async function checkSsh(retry: boolean) {
    const service = link.service(); if (!service) return;
    const ticket = ++sshCheck;
    try {
      const { busy, own } = await service.sshStatus({ retry });
      if (ticket === sshCheck && (busy !== sshBusy || (own ?? null) !== sshOwn)) { sshBusy = busy; sshOwn = own ?? null; push(); }
    } catch { /* The service may still be starting. */ }
  }
  // The servers of the SSH config that reach a key through Vault's own agent. VAULT_SSH_CONFIG_HOME puts that config in another folder, for tests.
  const sshHosts = createSshHosts({
    home: process.env.VAULT_SSH_CONFIG_HOME || homedir(), pipe: () => sshOwn,
    ssh: join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe"),
    publicKey: async id => {
      const service = link.service(); if (!service) throw { code: "unavailable" };
      const { entry } = await service.entries.get(id);
      const key = familyOf(entry.kind) === "ssh" ? entry.fields.find(field => field.id === "publicKey" && !field.secret)?.value : undefined;
      if (!key) throw { code: "not_found" }; return key;
    },
  });
  const hostCall = async <T extends object>(work: () => Promise<T>): Promise<Result<T>> => {
    if (!link.snapshot().unlocked) return { ok: false, code: "locked" };
    try { return { ok: true, ...(await work()) } as Result<T>; } catch (error) { return read(Promise.resolve({ ok: false, code: codeOf(error) } as Result<T>)); }
  };
  // The request window: a start for requests that nobody opened shows only the request card, and closes once the last request is answered or expired.
  let requestWindow = false, openedByHand = false, requestShown = false, requestHeight = 0, deferredArrival = false, requestTimer: NodeJS.Timeout | undefined;
  const eraseInFront = (snapshot = link.snapshot()) => snapshot.erase?.checking || !!(snapshot.erase?.operation && "phase" in snapshot.erase.operation);
  const workArea = () => screen.getDisplayMatching(window.getBounds()).workArea;
  // The entry an `--entry` argument asked for. The window gets it once Vault is open, and takes each asking once, by its number.
  let asked: { id: string; seq: number } | undefined = firstEntry ? { id: firstEntry, seq: 1 } : undefined;
  const compose = (): AppState => {
    const snapshot = link.snapshot();
    return {
      phase: snapshot.phase, problem: snapshot.problem, created: snapshot.created, unlocked: snapshot.unlocked, hello: snapshot.hello, helloAvailable: snapshot.helloAvailable, proofValid: snapshot.proof, settings: snapshot.settings,
      ...asked && snapshot.unlocked ? { openEntry: asked } : {},
      ...(snapshot.erase ? { erase: snapshot.erase } : {}), ...snapshot.approveAll ? { approveAll: snapshot.approveAll } : {}, ...snapshot.lifetime ? { lifetime: snapshot.lifetime } : {}, ...snapshot.serving ? { serving: true as const } : {},
      ...snapshot.helloWait ? { helloWait: snapshot.helloWait } : {}, ...snapshot.phoneUnlock ? { phoneUnlock: true as const } : {}, ...snapshot.phoneWait ? { phoneWait: true as const } : {},
      ...helloDue && !requestWindow && snapshot.phase === "ready" && snapshot.created && !snapshot.unlocked && snapshot.hello && !snapshot.prompt && unlockMemory.last() === "hello" ? { askHello: true as const } : {},
      tour: tour.pending(), listWidth: listWidth.get(), closing, prompt: snapshot.prompt, waiting: snapshot.pending, batch: snapshot.batch, ...snapshot.batchKey ? { batchKey: snapshot.batchKey } : {}, requestWindow, shortNotice: shortNotice.shows(), sshBusy, sshOwn,
      language: resolveLanguage(snapshot.settings.language, app.getLocale()), theme: THEME, computer: hostname(), version: versionText, maximized: window.isMaximized(), update: updates.label(), passkeys: passkeyProvider.state(),
    };
  };
  const passkeyProvider = createPasskeyProvider({ exe: passkeyHelper(), packaged: fromStore, changed: () => { push(); } });
  const push = () => {
    if (window.isDestroyed()) return;
    const state = compose(), key = JSON.stringify(state);
    if (key !== sent) { sent = key; if (!window.webContents.isLoading()) window.webContents.send(STATE_CHANNEL, state); }
  };
  // Nothing deleted can be put back, and no list is kept, once the vault is locked.
  // The window in the shape of the request window is shown once the card has told its height, or after a short wait if it does not.
  const showRequest = () => { if (requestShown || window.isDestroyed()) return; requestShown = true; if (requestTimer) { clearTimeout(requestTimer); requestTimer = undefined; } reveal(); };
  const enterRequest = () => {
    requestWindow = true; requestShown = false; requestHeight = 0;
    enterRequestShape(window, requestSize(300, workArea()));
    requestTimer = setTimeout(showRequest, 1500); requestTimer.unref(); push();
  };
  const leaveRequest = () => { if (!requestWindow) return; requestWindow = false; requestShown = true; if (requestTimer) { clearTimeout(requestTimer); requestTimer = undefined; } if (!window.isDestroyed()) leaveRequestShape(window, fittedSize()); void link.service()?.present().catch(() => undefined); push(); };
  // A request arrives: the small window when nobody opened Vault, else the full window as before. Before the service has said whether a vault exists, nothing can be drawn, so the choice waits.
  const arrived = () => {
    if (window.isDestroyed() || requestWindow) return;
    const snapshot = link.snapshot();
    if (!openedByHand && !window.isVisible() && snapshot.phase !== "ready") { deferredArrival = true; return; }
    if (entersRequestMode({ promptsOnly, openedByHand, visible: window.isVisible(), hasPrompt: snapshot.prompt !== null })) enterRequest(); else reveal();
  };
  async function openEraseApproval(id: string): Promise<Result> {
    const snapshot = link.snapshot(), service = link.service(), site = quantumConfig(env)?.site;
    if (!service || !site || snapshot.erase?.checking || snapshot.erase?.operation?.state !== "approval" || snapshot.erase.operation.id !== id)
      return { ok: false, code: "operation_missing" };
    try {
      const { approveUrl, expiresAt } = await service.erase.approval(id);
      const current = link.snapshot().erase;
      if (current?.checking || current?.operation?.state !== "approval" || current.operation.id !== id || Date.now() >= expiresAt)
        return { ok: false, code: "operation_missing" };
      await platform.openUrl(browserPage(approveUrl, site));
      return { ok: true };
    } catch (error) { return { ok: false, code: codeOf(error) }; }
  }
  // A start for requests that cannot reach the service says so in the full window, which has Try again; the request follows there once the service answers.
  let late = false, reached = false;
  const showUnreached = () => {
    if (window.isDestroyed() || stopping || !showsUnreached({ late, reached, phase: link.snapshot().phase, openedByHand, visible: window.isVisible() })) return;
    openedByHand = true; idle?.interact(); reveal();
  };
  let erased = "", browserApproval = "";
  link.onChange(snapshot => {
    if (snapshot.unlocked || snapshot.helloWait || snapshot.prompt || snapshot.phoneWait) helloDue = false;
    askFiles.follow(snapshot.unlocked ? snapshot.prompt?.id : undefined);
    const operation = snapshot.erase?.operation;
    const eraseStage = operation && operation.state !== "cancelled" ? `${operation.id}|${operation.state === "complete"}` : undefined;
    if (eraseStage && erased !== eraseStage) {
      erased = eraseStage;
      entries.forget(); imports.forget(); sync.forgetErase(); exporter.cancel(); void copied.flush(true);
      closing = false;
    }
    if (eraseInFront(snapshot) && requestWindow) { leaveRequest(); reveal(); }
    if (operation?.state === "approval" && !snapshot.erase?.checking && browserApproval !== operation.id) {
      browserApproval = operation.id; void openEraseApproval(operation.id);
    }
    if (!open && snapshot.unlocked) void checkSsh(false);
    if (open && !snapshot.unlocked) { entries.forget(); imports.forget(); sync.forgetJoin(); exporter.locked(); } open = snapshot.unlocked;
    if (deferredArrival && snapshot.phase === "ready") { deferredArrival = false; if (snapshot.pending > 0) arrived(); }
    if (snapshot.phase === "ready") reached = true;
    showUnreached();
    push();
  });
  link.onArrival(arrived);
  // The prompt loop stops only once the window is really gone, so requests that arrive while it quits are left for the next start, never cancelled.
  let drainClose = false;
  link.onDrained(() => { if (requestWindow && !window.isDestroyed() && (link.recovery() === undefined || link.secured())) { drainClose = true; window.close(); } });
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
  window.on("focus", () => { sync.foreground(true); void checkSsh(true); void link.refresh(); void passkeyProvider.refresh(); if (link.snapshot().unlocked) passkeyProvider.sync(); });
  void passkeyProvider.start(); window.on("blur", () => { sync.foreground(false); });
  // Close from the icon is the window's own close button: it asks first when the recovery key is neither saved nor printed, and the icon stays until Vault closes.
  let quitAsked = false;
  const quit = () => {
    quitAsked = true; if (going()) { platform.stopAgent(); return; }
    if (link.recovery() !== undefined && !link.secured()) reveal(); window.close();
  };
  // From the moment the window is gone until the service has been left, Vault still holds its single-instance lock: an icon pressed then is remembered and opens a fresh Vault.
  let installing = false; autoUpdater.on("before-quit-for-update", () => { installing = true; });
  const going = () => window.isDestroyed() || stopping !== undefined;
  const reopen = createReopen({ refused: () => quitAsked || installing, relaunch: () => app.relaunch({ args: process.argv.slice(1).filter(arg => !["--prompts", "--quit"].includes(arg) && !arg.startsWith("--entry=")) }) });
  app.on("second-instance", (_event, argv) => {
    if (parseArgs(argv).quit) { quit(); return; } if (parseArgs(argv).prompts) return;
    if (going()) { reopen.press(); return; }
    if (!window.isVisible() || window.isMinimized()) helloDue = true;
    const wanted = parseArgs(argv).entry; if (wanted) asked = { id: wanted, seq: (asked?.seq ?? 0) + 1 };
    openedByHand = true; idle?.interact(); leaveRequest(); reveal(); push();
  });
  // Closing while the recovery key is on screen and was neither saved nor printed asks first; the window shows the question and answers it.
  // A close the person confirmed passes once. A close that passes takes the window away at once: left to the page, it takes a moment more, and an icon pressed in it would bring forward a window that then closes.
  window.on("close", event => {
    event.preventDefault();
    if (force || link.recovery() === undefined || link.secured()) { force = false; window.destroy(); return; }
    closing = true; push();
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
    restoreInto: ({ password }) => read(link.restoreInto(password)),
    unlock: ({ password, id }) => id ? link.unlockPrompt(id, password) : requestWindow ? { ok: false, code: "not_found" } : link.unlock(password),
    unlockWithHello: input => input ? link.unlockPromptWithHello(input.id) : requestWindow ? { ok: false, code: "not_found" } : link.unlockWithHello(),
    recover: ({ recovery, password }) => link.recover(recovery, password),
    lock: () => { helloDue = false; return link.lock(); },
    stopHello: () => link.stopHello(),
    unlockWithPhone: () => requestWindow ? { ok: false, code: "not_found" } : link.unlockWithPhone(),
    stopPhoneUnlock: () => link.stopPhone(),
    allowAll: ({ minutes, password }) => requestWindow ? { ok: false, code: "not_found" } : link.allowAll(minutes, password),
    allowAllWithHello: ({ minutes }) => requestWindow ? { ok: false, code: "not_found" } : link.allowAllWithHello(minutes),
    stopAllowAll: () => link.stopAllowAll(),
    automaticApprovals: () => read(link.automaticApprovals()),
    approvalRules: () => read(link.approvalRules()),
    revokeApprovalRule: ({ id }) => read(link.revokeApprovalRule(id)),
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
    finishSetup: () => { link.release(); closing = false; quitAsked = false; push(); return { ok: true }; },
    approveRun: ({ id, password, allow }) => link.approveRun(id, password, allow),
    approveRunWithHello: ({ id, allow }) => link.approveRunWithHello(id, allow),
    approveHeld: ({ id }) => link.approveHeld(id),
    approveAll: ({ ids, password }) => link.approveAll(ids, { password }),
    approveAllHeld: ({ ids }) => link.approveAll(ids),
    approveAllWithHello: ({ ids }) => link.approveAllWithHello(ids),
    rejectAll: ({ ids }) => link.rejectAll(ids),
    batchPrompts: async () => ({ ok: true, prompts: link.batchViews() }),
    pickApproveHeld: ({ id, entry, label }) => link.pickApproveHeld(id, entry, label),
    allowImport: ({ id, password, allow }) => link.allowImport(id, password, allow),
    allowImportWithHello: ({ id, allow }) => link.allowImportWithHello(id, allow),
    dismissPrompt: ({ id }) => link.dismiss(id),
    askAnswer: ({ id, action, values }) => link.askAnswer(id, action, values, askFiles),
    askChoose: async ({ id, index }) => {
      const refused = askRefused(id, index); if (refused) return refused;
      const path = await platform.chooseAttachment(window); return path ? askTake(id, index, path) : { ok: false, code: "cancelled" };
    },
    askDropped: ({ id, index, path }) => askTake(id, index, path),
    askRemove: ({ id, index }) => { if (!askedFile(id, index)) return { ok: false, code: "not_found" }; return askFiles.remove(id, index) ? { ok: true } : { ok: false, code: "busy" }; },
    keyApprove: ({ id, password, allow }) => link.keyApprove(id, password, allow),
    keyApproveWithHello: ({ id, allow }) => link.keyApproveWithHello(id, allow),
    passkeyApprove: ({ id, choice, password }) => link.passkeyApprove(id, choice, password),
    passkeyApproveWithHello: ({ id, choice }) => link.passkeyApproveWithHello(id, choice),
    pickApprove: ({ id, entry, label, password }) => link.pickApprove(id, entry, label, password),
    pickApproveWithHello: ({ id, entry, label }) => link.pickApproveWithHello(id, entry, label),
    keyRevoke: ({ app, entry }) => link.keyRevoke(app, entry),
    keyUsage: () => link.keyUsage(),
    remotePairStart: () => link.remotePairStart(),
    remotePairWait: ({ id }) => link.remotePairWait(id),
    remotePairCancel: ({ id }) => link.remotePairCancel(id),
    remotePhones: () => link.remotePhones(),
    remotePhoneRemove: ({ id }) => link.remotePhoneRemove(id),
    remotePhoneRename: ({ id, name }) => link.remotePhoneRename(id, name),
    remotePhoneUnlock: ({ id, password }) => link.remotePhoneUnlock(id, password),
    syncConflicts: () => read(link.syncConflicts()),
    syncConflictRestore: ({ id }) => read(link.syncConflictRestore(id)),
    syncConflictDismiss: ({ id }) => read(link.syncConflictDismiss(id)),
    apps: () => read(link.apps()),
    appAllow: ({ id }) => read(link.appAllow(id)),
    appRevoke: ({ id }) => read(link.appRevoke(id)),
    entries: () => read(entries.list()),
    entryOpen: ({ id }) => read(entries.open(id)),
    entryReveal: ({ id, part }) => read(entries.reveal(id, part)),
    entryCopy: ({ id, part }) => read(entries.copy(id, part)),
    entryCode: ({ id }) => read(entries.code(id)),
    entryCopyCode: ({ id }) => read(entries.copyCode(id)),
    entryCodeUri: ({ id }) => read(entries.codeUri(id)),
    entryCopySelection: ({ text }) => link.snapshot().unlocked ? read(entries.copySelection(text)) : { ok: false, code: "locked" },
    entryOpenSite: ({ id }) => read(entries.openSite(id)),
    sshHosts: ({ id }) => hostCall(() => sshHosts.list(id)),
    sshHostUse: ({ id, host }) => hostCall(() => sshHosts.use(id, host)),
    sshHostAdd: ({ id, host, address, user }) => hostCall(() => sshHosts.add(id, host, address, user)),
    sshHostDrop: ({ id, host }) => hostCall(() => sshHosts.drop(id, host)),
    entryFavorite: ({ id, favorite }) => read(entries.favorite(id, favorite)),
    entrySave: async ({ entry, expected, shortNotice: consent }) => {
      if (shortNotice.shows() && !consent && hasShortEnvironmentValue(entry)) return { ok: false, code: "invalid" };
      const result = await read(entries.save(entry, expected)); if (result.ok) passkeyProvider.sync();
      if (result.ok && consent === "hide") { await shortNotice.hide(); push(); }
      return result;
    },
    entryRemove: async ({ id, expected }) => { const result = await read(entries.remove(id, expected)); if (result.ok) passkeyProvider.sync(); return result; },
    entryUndo: async ({ id }) => { const result = await read(entries.undo(id)); if (result.ok) passkeyProvider.sync(); return result; },
    passkeySettings: async () => { await platform.openUrl("ms-settings:passkeys-advancedoptions"); return { ok: true }; },
    entryAttach: async () => {
      if (!link.snapshot().unlocked) return { ok: false, code: "locked" };
      const path = await platform.chooseAttachment(window); if (!path) return { ok: false, code: "cancelled" };
      return link.snapshot().unlocked ? read(entries.attach(path)) : { ok: false, code: "locked" };
    },
    // The private key of an SSH import: the window cannot read the clipboard itself, so Paste asks for it here, and only an unlocked vault gets it.
    entryPaste: async () => {
      if (!link.snapshot().unlocked) return { ok: false, code: "locked" };
      const text = await platform.pasteText().catch(() => "");
      return !link.snapshot().unlocked ? { ok: false, code: "locked" } : text.length > 128000 ? { ok: false, code: "invalid" } : { ok: true, text };
    },
    entryAttachDropped: ({ path }) => link.snapshot().unlocked ? read(entries.attach(path)) : { ok: false, code: "locked" },
    entryDownload: ({ id, file }) => read(entries.download(id, file, name => platform.saveAttachment(window, name))),
    entryDiscard: () => entries.discard(),
    importChoose: async () => {
      if (!link.snapshot().unlocked) return { ok: false, code: "locked" };
      const path = await platform.chooseImport(window); if (!path) return { ok: false, code: "cancelled" };
      return link.snapshot().unlocked ? imports.choose(path, basename(path)) : { ok: false, code: "locked" };
    },
    importDropped: ({ path }) => link.snapshot().unlocked ? imports.choose(path, basename(path)) : { ok: false, code: "locked" },
    importPreview: ({ source, mapping }) => read(imports.preview(source as ImportSource, mapping as ImportMapping | null)),
    importDetail: ({ session, index, reveal }) => read(imports.detail(session, index, reveal)),
    importCommit: ({ session, rest, items }) => read(imports.commit(session, rest as ImportChoice, items as Record<string, ImportChoice>)),
    importEnv: ({ project }) => read(imports.env(project)),
    importCancel: ({ session }) => read(imports.cancel(session)),
    exportBackup: input => exporter.run(input),
    erasePreview: () => requestWindow ? { ok: false, code: "not_found" } : link.erasePreview(),
    eraseStart: input => requestWindow ? { ok: false, code: "not_found" } : link.eraseStart(input),
    eraseControl: ({ id, action }) => link.eraseControl(id, action),
    eraseOpen: ({ id }) => openEraseApproval(id),
    exportCancel: () => exporter.cancel(),
    accountStatus: () => read(sync.accountStatus()),
    accountDisconnect: input => read(sync.disconnect(input)),
    localStatus: () => read(sync.localStatus()),
    localChange: () => read(sync.localChange()),
    localRetry: () => read(sync.localRetry()),
    localDefault: () => read(sync.localDefault()),
    localChooseJoin: () => read(sync.localChooseJoin()),
    localCancelJoin: () => sync.localCancelJoin(),
    localJoin: input => read(sync.localJoin(input)),
    syncSignIn: () => read(sync.signIn()),
    syncSignInOpen: () => read(sync.openSignIn()),
    syncWait: () => read(sync.wait()),
    syncCancel: () => sync.cancel(),
    syncEnable: () => read(sync.enable()),
    syncJoin: input => read(sync.join(input)),
    syncNow: () => read(sync.now()),
    syncAcceptance: () => read(sync.acceptance()),
    syncAcceptanceWait: () => read(sync.acceptanceWait()),
    syncAcceptanceOpen: () => read(sync.openAcceptance()),
    saveSettings: next => link.saveSettings(next),
    saveComputer: input => link.saveComputer(input),
    setListWidth: async ({ width }) => { const saved = listWidth.save(width); push(); await saved; return { ok: true }; },
    enableHello: ({ password }) => link.enableHello(password),
    changePassword: ({ current, next, confirm }) => link.changePassword(current, next, confirm),
    disableHello: () => link.disableHello(),
    dismissTour: async () => { await tour.dismiss(); push(); return { ok: true }; },
    fitRequest: ({ id, height }) => {
      if (!requestWindow || window.isDestroyed() || link.snapshot().prompt?.id !== id) return { ok: false, code: "not_found" };
      if (height !== requestHeight) { requestHeight = height; resizeRequest(window, requestSize(height, workArea())); }
      showRequest(); return { ok: true };
    },
    openVault: () => { if (!requestWindow) return { ok: false, code: "not_found" }; openedByHand = true; idle?.interact(); leaveRequest(); reveal(); return { ok: true }; },
    cancelClose: () => { closing = false; quitAsked = false; push(); },
    confirmClose: () => { force = true; closing = false; push(); window.close(); },
    interact: () => { idle?.interact(); },
    retry: () => { link.retry(); },
    minimize: () => { window.minimize(); },
    installUpdate: () => updates.offerAgain(),
    checkUpdate: () => updates.checkNow(),
    toggleMaximize: () => { if (window.isMaximized()) window.unmaximize(); else window.maximize(); },
    close: () => { window.close(); },
  };
  const unregister = registerIpc(() => window.isDestroyed() ? undefined : window.webContents, handlers);
  let stopping: Promise<void> | undefined;
  // A resize still waiting for its delay is kept too: a quit inside it would otherwise leave the size before it. With none pending nothing is written.
  // When Windows locks or the computer sleeps, an open vault locks with it.
  const unwatchLocks = platform.systemLocks(() => { void link.systemLock(); });
  const stop = () => stopping ??= (async () => { unwatchLocks(); idle?.interact(); updates.stop(); exporter.cancel(); unregister(); if (sizeTimer) { clearTimeout(sizeTimer); saveSize(); } await Promise.all([copied.close(), listWidth.flush(), shortNotice.flush(), windowSize.flush(), unlockMemory.flush()]); entries.forget(); imports.forget(); askFiles.wipe(); await link.stop(); })();
  // Quitting leaves the service first, so Vault locks as its settings say when this was the last app.
  app.on("before-quit", event => { event.preventDefault(); void stop().finally(() => { reopen.ended(); app.exit(0); }); });
  window.on("closed", () => { if (quitAsked) platform.stopAgent(); if (drainClose) link.closeDrained(); app.quit(); }); app.on("window-all-closed", () => app.quit());
  window.once("ready-to-show", () => { if (!promptsOnly) reveal(); });
  await window.loadURL(`app://vault/`);
  link.start(); idle?.arm();
  if (promptsOnly) setTimeout(() => { late = true; showUnreached(); }, UNREACHED_MS).unref();
  return { window, link, compose, stop };
}
