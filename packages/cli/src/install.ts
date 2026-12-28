import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findService, readCapped, VaultClientError } from "../../client/src/index.ts";
import { serviceEnv } from "../../client/src/paths.ts";
import { atomicJson } from "../../client/src/files.ts";
import { prepareHome } from "../../client/src/private.ts";
import { installLauncher, removeLauncher } from "./launcher.ts";

const windows = process.platform === "win32", isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
// Linux keeps a process that ended in its list until its parent asks for it (state Z), which a parent that is busy, or a container without an init, may never do.
const ended = (pid: number) => { try { return process.platform === "linux" && /\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return !ended(pid); } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; } };

/** An installed copy keeps Node beside `lib/`, the compiled CLI and service under `lib/`, on Windows the helper too, and the app beside Node when there is one. */
export type Layout = { root: string; node: string; cli: string; service: string; helper?: string; app?: string };
/** The installed copy this module runs from, or nothing in a development checkout, which has none of these files. */
export function layout(source = import.meta.url): Layout | undefined {
  const root = resolve(fileURLToPath(source), "../../../.."), lib = join(root, "lib");
  const found = { root, node: join(root, windows ? "node.exe" : "node"), cli: join(lib, "cli", "src", "main.js"), service: join(lib, "service", "src", "main.js") }, helper = join(lib, "helper", "bin", "vault-helper.exe"), app = join(root, "Vault.exe");
  if (![found.node, found.cli, found.service].every(isFile) || windows && !isFile(helper)) return undefined;
  return { ...found, ...windows ? { helper } : {}, ...windows && isFile(app) ? { app } : {} };
}
/** The app named by --app: an existing file, whatever the folder it is called from. */
export function appFile(value: string): string {
  const path = resolve(value); if (!isFile(path)) throw new VaultClientError("invalid"); return path;
}
/** Records the installed copy for the client, then puts the launcher on the Path. Returns the folder still to add to the Path by hand, or null. */
export async function install(home: string, place: Layout, app = place.app): Promise<string | null> {
  prepareHome(home);
  await atomicJson(join(home, "install.json"), { version: 1, command: place.node, args: [place.service], ...place.helper ? { helper: place.helper } : {}, ...app ? { app } : {} });
  return installLauncher(home, place.cli, place.node);
}
/** Ends the background service when one answers for its recorded process, and waits until that process is gone. */
export async function stopService(home: string): Promise<void> {
  const record = await findService(home); if (!record) return;
  try { process.kill(record.pid); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw new VaultClientError("busy", { cause: error }); }
  for (let i = 0; i < 100; i++) { if (!alive(record.pid)) return; await pause(50); }
  throw new VaultClientError("busy");
}
/** Starts the app of this home to say --quit to its notification-area process, which holds the lock of <home>/app/agent, or to its window, which holds the one of <home>/app: nothing else can receive it. */
const askToLeave = (...args: string[]) => (app: string, home: string) => {
  const env = serviceEnv(home); delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(app, args, { detached: true, stdio: "ignore", windowsHide: true, env }); child.on("error", () => {}); child.unref();
};
/** Ends the notification-area process of this home and waits until it lets go of its files. A lock file Windows still holds cannot be removed. */
export const stopAgent = (home: string, leave = askToLeave("--agent", "--quit")): Promise<void> => letGo(home, join(home, "app", "agent", "lockfile"), leave);
/** Closes an open window of this home, which may stay to ask something: then nothing is deleted and the person is told to close it. */
export const stopWindow = (home: string, leave = askToLeave("--quit")): Promise<void> => letGo(home, join(home, "app", "lockfile"), leave).catch(() => { throw new VaultClientError("window_open"); });
async function letGo(home: string, held: string, leave: (app: string, home: string) => void): Promise<void> {
  const free = () => rm(held, { force: true }).then(() => true, () => false);
  if (await free()) return;
  let app: unknown; try { app = JSON.parse(await readCapped(join(home, "install.json"), 16384)).app; } catch { /* Without a record there is no app to ask. */ }
  if (typeof app === "string" && isFile(app)) leave(app, home);
  for (let i = 0; i < 100; i++) { await pause(100); if (await free()) return; }
  throw new VaultClientError("busy");
}
/** Stops the service, takes the launcher and its Path entry away and forgets the installation; the data stays unless `wipe` deletes the whole data folder. Returns the folder still to remove from the Path by hand, or null. */
export async function uninstall(home: string, wipe: boolean): Promise<string | null> {
  if (wipe && dirname(home) === home) throw new VaultClientError("invalid");
  if (wipe) await stopWindow(home);
  await stopService(home);
  if (wipe) await stopAgent(home);
  const manual = await removeLauncher(home);
  await rm(join(home, "install.json"), { force: true });
  if (wipe) await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  return manual;
}
