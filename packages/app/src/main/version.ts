import { readFile } from "node:fs/promises";
const SHAPE = /^(\d+\.\d+\.\d+)(?:-([0-9A-Za-z.-]{1,32}))?$/, BETA_BUILD = /^beta\.([1-9]\d{0,8})$/;
/**
 * The version as the person reads it. The package files carry "1.0.0-beta.N", which semver orders as beta.1 < beta.2 < 1.0.0, so the updater sees each
 * build as newer; it is shown as "1.0.0 beta (build N)". A plain "1.0.0-beta" is "1.0.0 beta". Anything that is not a version is nothing.
 */
export function versionLabel(version: unknown): string {
  const parts = typeof version === "string" ? SHAPE.exec(version) : null;
  if (!parts) return "";
  const pre = parts[2], build = pre === undefined ? null : BETA_BUILD.exec(pre);
  if (build) return `${parts[1]} beta (build ${build[1]})`;
  return pre === "beta" ? `${parts[1]} beta` : pre ? `${parts[1]}-${pre}` : parts[1]!;
}
/** The label of the package.json at `file`, or nothing when it cannot be read. */
export async function readVersion(file: URL | string): Promise<string> {
  try { return versionLabel((JSON.parse(await readFile(file, "utf8")) as { version?: unknown }).version); } catch { return ""; }
}
