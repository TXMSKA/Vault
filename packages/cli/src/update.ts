import { readFile } from "node:fs/promises";
import { VaultClientError } from "../../client/src/index.ts";
import { copy, windows } from "./copy.ts";
import type { CliIO } from "./main.ts";
// Where the updates come from: the releases of Vault's repository (packages/app/src/main/update.ts), published by a person. `vault update` only reads them: it never downloads or installs.
const RELEASES = "https://api.github.com/repos/TXMSKA/Vault/releases?per_page=20";
const SHAPE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]{1,32}))?$/, BETA_BUILD = /^beta\.([1-9]\d{0,8})$/;
type Version = { core: [number, number, number]; pre?: string };
const parse = (value: unknown): Version | undefined => { const parts = typeof value === "string" ? SHAPE.exec(value) : null; return parts ? { core: [Number(parts[1]), Number(parts[2]), Number(parts[3])], ...parts[4] === undefined ? {} : { pre: parts[4] } } : undefined; };
/** The version as the person reads it, as the app shows it: "1.0.0 beta (build 3)". */
export function versionLabel(value: unknown): string {
  const version = parse(value); if (!version) return "";
  const core = version.core.join("."), build = version.pre === undefined ? null : BETA_BUILD.exec(version.pre);
  return build ? `${core} beta (build ${build[1]})` : version.pre === "beta" ? `${core} beta` : version.pre ? `${core}-${version.pre}` : core;
}
/** Semver order: the numbers first, a version with a pre-release before the same one without, pre-release words by their numbers. */
export function compare(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  if (a.pre === b.pre) return 0; if (a.pre === undefined) return 1; if (b.pre === undefined) return -1;
  const left = a.pre.split("."), right = b.pre.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i] === undefined) return -1; if (right[i] === undefined) return 1;
    const x = /^\d+$/.test(left[i]) ? Number(left[i]) : left[i], y = /^\d+$/.test(right[i]) ? Number(right[i]) : right[i];
    if (x === y) continue; if (typeof x === "number" && typeof y === "number") return x < y ? -1 : 1; if (typeof x === "number") return -1; if (typeof y === "number") return 1; return x < y ? -1 : 1;
  }
  return 0;
}
/** The version this copy of Vault carries: the package file next to the console in a development copy, or the one of the installed layout. */
export async function installedVersion(): Promise<string> {
  for (const file of ["../package.json", "../../package.json", "../../../package.json"]) {
    try { const version = (JSON.parse(await readFile(new URL(file, import.meta.url), "utf8")) as { version?: unknown }).version; if (parse(version)) return version as string; } catch { /* the next place */ }
  }
  throw new VaultClientError("unavailable");
}
/** The newest published version, a pre-release included (Vault is published as 1.0.0-beta.N before 1.0.0); nothing when the releases cannot be read. `VAULT_UPDATE_URL` points the check elsewhere, for tests. */
export async function latestPublished(): Promise<string | undefined> {
  try {
    const response = await fetch(process.env.VAULT_UPDATE_URL || RELEASES, { redirect: "error", signal: AbortSignal.timeout(8000), headers: { Accept: "application/vnd.github+json", "User-Agent": "vault-cli" } });
    if (!response.ok) return undefined;
    const list = await response.json() as unknown; if (!Array.isArray(list)) return undefined;
    const found = list.flatMap((item: { tag_name?: unknown; draft?: unknown }) => item && item.draft !== true && parse(item.tag_name) ? [item.tag_name as string] : []);
    return found.sort((a, b) => compare(parse(b)!, parse(a)!))[0];
  } catch { return undefined; }
}
export async function runUpdate(io: CliIO, installed = installedVersion, latest = latestPublished): Promise<number> {
  const mine = await installed(), shown = versionLabel(mine);
  io.write(copy(`Installed version: ${shown}.`, `Versión instalada: ${shown}.`));
  const newest = await latest();
  if (newest === undefined) { io.write(copy("Vault could not check for a newer version now. Check the connection and try again later.", "Vault no pudo comprobar si hay una versión nueva. Revisar la conexión y volver a intentar más tarde.")); return 1; }
  if (compare(parse(newest)!, parse(mine)!) > 0) io.write(!windows ? copy(`A newer version is published: ${versionLabel(newest)}. To install it, run install.sh again (curl -fsSL https://github.com/TXMSKA/Vault/releases/latest/download/install.sh | sh); this command only checks.`, `Hay una versión nueva publicada: ${versionLabel(newest)}. Para instalarla, ejecutar install.sh otra vez (curl -fsSL https://github.com/TXMSKA/Vault/releases/latest/download/install.sh | sh); este comando solo comprueba.`) : copy(`A newer version is published: ${versionLabel(newest)}. The Vault app downloads it and asks before installing it; this command only checks.`, `Hay una versión nueva publicada: ${versionLabel(newest)}. La app de Vault la descarga y pregunta antes de instalarla; este comando solo comprueba.`));
  else io.write(copy("This is the newest published version.", "Esta es la última versión publicada."));
  return 0;
}
