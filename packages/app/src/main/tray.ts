import { app, Menu, nativeImage, powerMonitor, Tray } from "electron";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureRunning, lockRunning, resolveHome, statusRunning } from "vault-client";
import { parseArgs } from "./args.ts";
import { IDENTITY } from "./link.ts";
import { dataFolder } from "./paths.ts";
import { resolveLanguage } from "./theme.ts";

let icon: Tray | undefined;
/** How often the icon asks the running service whether "everything" is being approved, for its tooltip. */
const TOOLTIP_MS = 15000;
/** Starts Vault again with these arguments, apart from this process. An open Vault takes them through its single-instance lock. */
const launch = (...args: string[]) => { const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" }); child.on("error", () => {}); child.unref(); };
/**
 * The part of Vault that Windows starts at sign-in (--agent), and that an opened Vault starts too. It makes sure the service runs and keeps Vault's icon in the
 * notification area for as long as it lives: a click opens Vault, "Close" in its menu asks Vault to close. It has a lock of its own, apart from the
 * window's, so there is one icon at most and an open Vault is not brought forward by it. It leaves when a second --agent says --quit: Vault says so once it
 * really closes, so the icon stays while Vault stays open to ask something, and uninstalling says so before it deletes the home.
 * It also locks an open vault when Windows locks or the computer sleeps, whether or not a window of Vault is open.
 * `ports` is for tests only, which have no notification area and cannot lock Windows.
 */
export type AgentPorts = { tray?: (image: Electron.NativeImage) => Tray; power?: Pick<Electron.PowerMonitor, "on"> };
export async function runAgent(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv, ports: AgentPorts = {}): Promise<void> {
  const home = resolveHome(env), leaving = parseArgs(argv).quit;
  app.setPath("userData", join(dataFolder(home), "agent"));
  // An agent started only to say --quit starts nothing.
  const running = leaving ? Promise.resolve() : ensureRunning(home).catch(() => {});
  if (!app.requestSingleInstanceLock() || leaving) { await running; app.exit(0); return; }
  app.on("second-instance", (_event, args) => { if (parseArgs(args).quit) { icon?.destroy(); icon = undefined; app.exit(0); } });
  await app.whenReady();
  app.setAppUserModelId("com.txmska.vault");
  // No window ever opens here, so closing one never ends this process.
  app.on("window-all-closed", () => {});
  // Vault's language as the app resolves it, read at each opening of the menu from the settings file, which needs no unlock.
  const spanish = () => {
    let setting: "system" | "en" | "es" = "system";
    try { const value = (JSON.parse(readFileSync(join(home, "settings.json"), "utf8").slice(0, 4096)) as { language?: unknown }).language; if (value === "en" || value === "es") setting = value; } catch { /* The system's language. */ }
    return resolveLanguage(setting, app.getLocale()) === "es";
  };
  // Vault's own logo, copied beside this file by the build; Windows draws it at 16 px, or more on a scaled screen.
  const logo = nativeImage.createFromPath(join(dirname(fileURLToPath(import.meta.url)), "vault-icon.png"));
  const image = logo.isEmpty() ? await app.getFileIcon(process.execPath) : logo.resize({ width: 32, height: 32, quality: "best" });
  icon = ports.tray ? ports.tray(image) : new Tray(image);
  icon.setToolTip("Vault");
  icon.on("click", () => launch());
  icon.on("right-click", () => icon?.popUpContextMenu(Menu.buildFromTemplate([{ label: spanish() ? "Cerrar" : "Close", click: () => launch("--quit") }])));
  // Windows locked or the device sleeps: said to the service, which only closes to view while "everything" stands.
  const lock = () => { void lockRunning(home, IDENTITY, undefined, undefined, true).catch(() => {}); }, power = ports.power ?? powerMonitor;
  const tooltip = async () => {
    const all = (await statusRunning(home, IDENTITY).catch(() => undefined))?.approveAll, es = spanish();
    const time = all?.until ? new Date(all.until).toTimeString().slice(0, 5) : null;
    icon?.setToolTip(!all ? "Vault" : `Vault\n${time ? es ? `Permitir todo, hasta las ${time}` : `Allow everything until ${time}` : es ? "Permitir todo, hasta reiniciar" : "Allow everything until restart"}`);
  };
  setInterval(() => { void tooltip(); }, TOOLTIP_MS).unref();
  power.on("lock-screen", lock); power.on("suspend", lock);
  await running;
}
/** An opened Vault puts its icon in the notification area when the installed app runs; tests and development runs leave the taskbar alone. */
export const startAgent = () => { if (app.isPackaged) launch("--agent"); };
/** Tells the icon in the notification area to leave, once Vault has really closed. */
export const stopAgent = () => { if (app.isPackaged) launch("--agent", "--quit"); };
