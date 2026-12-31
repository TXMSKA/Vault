import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { VaultClientError, readCapped } from "../../client/src/index.ts";
import { privateDirectory } from "../../client/src/private.ts";
import { atomicJson, atomicText } from "../../client/src/files.ts";
import { BROWSER_IDS, originOf } from "./browser-ids.ts";

// How a browser finds Vault: a launcher for `vault browser-host` and a manifest that names it, both in <home>/bin beside the `vault` launcher. Windows reads the
// manifest's place from the registry; Linux from a copy in each browser's own folder.
export const HOST_NAME = "com.txmska.vault";
// Opera, Brave and Vivaldi read Chrome's key.
const KEYS = ["Microsoft\\Edge", "Google\\Chrome", "Chromium"].map(browser => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${HOST_NAME}`);
const FOLDERS = ["microsoft-edge", "google-chrome", "chromium", "BraveSoftware/Brave-Browser", "opera", "vivaldi"];

/** What is written outside the home: the registry on Windows, the browsers' folders under `config` on Linux. Tests pass a fake one. */
export type BrowserWriter = {
  platform: NodeJS.Platform;
  registry?: { set(key: string, file: string): Promise<void>; points(key: string, file: string): Promise<boolean>; remove(key: string): Promise<void> };
  config?: string;
};
function reg(args: string[]): Promise<number> {
  const program = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  return new Promise((done, fail) => { execFile(program, args, { windowsHide: true }, error => { if (!error) done(0); else if (typeof error.code === "number") done(error.code); else fail(error); }); });
}

/** The writer of this device; none for a custom VAULT_HOME, which keeps everything inside the home, so tests never touch the real places. */
export function systemWriter(): BrowserWriter | undefined {
  if (process.env.VAULT_HOME) return undefined;
  if (process.platform !== "win32") return { platform: process.platform, config: join(homedir(), ".config") };
  return { platform: "win32", registry: windowsRegistry(reg) };
}
export function windowsRegistry(run: typeof reg): NonNullable<BrowserWriter["registry"]> {
  const must = async (args: string[]) => { if (await run(args) !== 0) throw new VaultClientError("unavailable"); };
  return {
    set: (key, file) => must(["add", key, "/ve", "/t", "REG_SZ", "/d", file, "/f"]),
    // reg compares the value itself, so a path outside the console's code page is never decoded here. With /ve it would find any value.
    points: async (key, file) => await run(["query", key, "/f", file, "/d", "/e"]) === 0,
    // Named values and subkeys can belong to another installation.
    remove: key => must(["delete", key, "/ve", "/f"]),
  };
}
const launcherName = (platform: NodeJS.Platform) => platform === "win32" ? "vault-browser.cmd" : "vault-browser";
export async function registerBrowsers(home: string, node: string, cli: string, write: BrowserWriter | undefined = systemWriter()): Promise<void> {
  const platform = write?.platform ?? process.platform, windows = platform === "win32", bin = join(home, "bin");
  if ((windows ? /["%\r\n]/ : /['\r\n]/).test(node + cli)) throw new VaultClientError("invalid");
  privateDirectory(bin, home);
  const launcher = join(bin, launcherName(platform)), file = join(bin, `${HOST_NAME}.json`);
  if (windows) await atomicText(launcher, `@"${node}" "${cli}" browser-host %*\r\n`);
  else await atomicText(launcher, `#!/bin/sh\nexec '${node}' '${cli}' browser-host "$@"\n`, 0o700);
  const manifest = { name: HOST_NAME, description: "Vault", path: launcher, type: "stdio", allowed_origins: BROWSER_IDS.map(originOf) };
  await atomicJson(file, manifest);
  if (windows) { for (const key of KEYS) await write?.registry?.set(key, file); return; }
  if (write?.config === undefined) return;
  for (const name of FOLDERS) {
    if (!existsSync(join(write.config, name))) continue;
    const folder = join(write.config, name, "NativeMessagingHosts"); await mkdir(folder, { recursive: true });
    await atomicJson(join(folder, `${HOST_NAME}.json`), manifest);
  }
}
/** Takes away only what points at this home's launcher: another installation's registration stays. */
export async function unregisterBrowsers(home: string, write: BrowserWriter | undefined = systemWriter()): Promise<void> {
  if (!write) return;
  const bin = join(home, "bin");
  if (write.platform === "win32") {
    const file = join(bin, `${HOST_NAME}.json`);
    for (const key of KEYS) if (await write.registry?.points(key, file)) await write.registry!.remove(key);
    return;
  }
  if (write.config === undefined) return;
  for (const name of FOLDERS) {
    const file = join(write.config, name, "NativeMessagingHosts", `${HOST_NAME}.json`);
    let path: unknown; try { path = JSON.parse(await readCapped(file, 16384)).path; } catch { continue; }
    if (path === join(bin, launcherName(write.platform))) await rm(file, { force: true });
  }
}
