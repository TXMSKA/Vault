import fs from "node:fs";
import promises from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { syncBuiltinESMExports } from "node:module";

process.env.NODE_ENV = "test";
const bases = process.platform === "win32"
  ? [process.env.LOCALAPPDATA, join(homedir(), "AppData", "Local")]
  : [process.env.XDG_DATA_HOME, join(homedir(), ".local", "share")];
export const defaultRoots = bases.filter(Boolean).map(base => resolve(base, "Cosmic"));
function guard(value) {
  if (value instanceof URL) value = fileURLToPath(value);
  if (Buffer.isBuffer(value)) value = value.toString();
  if (typeof value !== "string") return;
  const candidate = resolve(value);
  if (candidate.split(/[\\/]/).some(part => /^onedrive(?: - .*)?$/i.test(part))) throw new Error("test_cloud_root");
  for (const root of defaultRoots) {
    const inside = relative(root, candidate);
    if (!inside || !inside.startsWith("..") && !isAbsolute(inside)) throw new Error("test_default_root");
  }
}
// Every folder a test makes in the temporary folder goes when its process ends. A run that is stopped leaves its list behind, and the next run
// deletes what that list names.
const disk = { ...fs }, made = [], lists = join(resolve(tmpdir()), "vault-test-folders"), list = join(lists, `${process.pid}.txt`);
const own = folder => typeof folder === "string" && dirname(folder) === dirname(lists) && /-[A-Za-z0-9]{6}$/.test(basename(folder));
function remove(folder) {
  try { if (own(folder) && disk.lstatSync(folder).isDirectory()) disk.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); return true; }
  catch (error) { return error.code === "ENOENT"; }
}
function note(folder) {
  if (!own(folder = resolve(String(folder)))) return;
  made.push(folder); try { disk.mkdirSync(lists, { recursive: true }); disk.appendFileSync(list, `${folder}\n`); } catch {}
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };
for (const name of (() => { try { return disk.readdirSync(lists); } catch { return []; } })()) {
  const pid = Number(/^(\d+)\.txt$/.exec(name)?.[1]); if (!pid || alive(pid)) continue;
  const file = join(lists, name); try { if (disk.readFileSync(file, "utf8").split("\n").filter(Boolean).map(remove).every(Boolean)) disk.rmSync(file, { force: true }); } catch {}
}
process.on("exit", () => { if (made.length && made.map(remove).every(Boolean)) try { disk.rmSync(list, { force: true }); disk.rmdirSync(lists); } catch {} });
// Guard OS access as well as path resolution, including explicitly supplied defaults.
// Test workers preload this fixture so a missing VAULT_HOME cannot reach real data.
for (const name of ["access", "appendFile", "chmod", "chown", "copyFile", "cp", "exists", "link", "lstat", "mkdir", "mkdtemp", "open", "opendir", "readFile", "readdir", "readlink", "realpath", "rename", "rm", "rmdir", "stat", "truncate", "unlink", "watch", "writeFile", "createReadStream", "createWriteStream"]) {
  const wrap = original => function (...args) { guard(args[0]); if (["copyFile", "cp", "link", "rename"].includes(name)) guard(args[1]); return original.apply(this, args); };
  if (typeof fs[name] === "function") fs[name] = wrap(fs[name]);
  if (typeof fs[`${name}Sync`] === "function") {
    const original = fs[`${name}Sync`], wrapped = wrap(original);
    if (original.native) wrapped.native = wrap(original.native);
    fs[`${name}Sync`] = wrapped;
  }
  if (typeof promises[name] === "function") promises[name] = wrap(promises[name]);
}
{
  const sync = fs.mkdtempSync, later = promises.mkdtemp;
  fs.mkdtempSync = (...args) => { const folder = sync(...args); note(folder); return folder; };
  promises.mkdtemp = async (...args) => { const folder = await later(...args); note(folder); return folder; };
}
syncBuiltinESMExports();
