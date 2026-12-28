// Runs scripts/install.sh on Linux against a server on this computer that stands in for the releases, with a temporary HOME: an install, an update
// over it that keeps the data, an update that fails at each step or is interrupted, two at once, redirects with curl and with wget, an archive that
// does not match its sum, a script cut short and an uninstall. Needs the archive npm run dist:linux makes.
import "./guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tar } from "../scripts/tar.mjs";

if (process.platform !== "linux") { console.log("Skipped on this system: the Linux install (install.sh runs on Linux only)."); process.exit(0); }
const { connect, findService } = await import("../packages/client/src/index.ts");
const { newEntry } = await import("../packages/core/dist/index.js");

const root = fileURLToPath(new URL("../", import.meta.url)), archiveName = "vault-linux-x64.tar.gz";
const built = join(root, "build", "release-linux", archiveName), script = readFileSync(join(root, "scripts", "install.sh"), "utf8").replace(/\r\n/g, "\n");
if (!existsSync(built)) { console.error("There is no Linux archive. Run npm run dist:linux first."); process.exit(1); }
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, archive = readFileSync(built);
const sumsOf = data => `${createHash("sha256").update(data).digest("hex")}  ${archiveName}\n`;
const scratch = await mkdtemp(join(tmpdir(), "vault-linux-install-")), home = join(scratch, "home of 50% $x \"é\""), temp = join(scratch, "tmp");
const data = join(home, ".local", "share", "Cosmic", "apps", "Vault"), program = join(home, ".local", "share", "vault-app"), command = join(home, ".local", "bin", "vault");
const requests = [];
let served = archive, tamper = false, redirect = "", checks = 0, stage = "start", server;
const check = (actual, expected, label) => { checks++; assert.deepEqual(actual, expected, label); };

// The programs under test see the temporary HOME and nothing of the person's own folders, and are not told they run in a test, so that they use
// the folders a person's copy would.
const env = (extra = {}) => {
  const base = { PATH: process.env.PATH, HOME: home, TMPDIR: temp, LC_ALL: "en", VAULT_SSH_PIPE: "", VAULT_SSH_OWN_PIPE: "" };
  return { ...base, ...extra };
};
// Never spawnSync: the server the script downloads from runs in this process.
const run = (file, args, { input, extra, started } = {}) => new Promise((done, fail) => {
  const child = spawn(file, args, { cwd: scratch, env: env(extra), stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", chunk => { out += chunk; }); child.stderr.on("data", chunk => { err += chunk; });
  const limit = setTimeout(() => child.kill("SIGKILL"), 120000);
  child.once("error", fail); child.once("close", code => { clearTimeout(limit); done({ code, out, err }); });
  child.stdin.on("error", () => {}); child.stdin.end(input); started?.(child);
});

try {
  await mkdir(home); await mkdir(temp);
  server = createServer((request, response) => {
    requests.push(request.url);
    // As GitHub answers: the release's address sends to another one, which holds the file.
    if (redirect && !request.url.startsWith("/file/")) { response.writeHead(302, { location: { file: `${fixture}/file${request.url}`, loop: `${fixture}${request.url}`, other: `https://127.0.0.1:${server.address().port}${request.url}` }[redirect] }).end(); return; }
    const match = /^(?:\/file)?\/(?:latest\/download|download\/v[0-9A-Za-z.-]+)\/(SHA256SUMS\.txt|vault-linux-x64\.tar\.gz)$/.exec(request.url);
    if (!match) { response.writeHead(404).end(); return; }
    response.end(match[1] === "SHA256SUMS.txt" ? sumsOf(served) : tamper ? Buffer.concat([served, Buffer.from("changed")]) : served);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const fixture = `http://127.0.0.1:${server.address().port}`;
  // As `curl ... | sh` runs it: the script is the standard input of sh.
  const install = (args = [], extra = {}) => run("sh", ["-s", "--", ...args], { input: script, extra: { VAULT_INSTALL_FIXTURE: fixture, ...extra } });

  stage = "a script cut short runs nothing";
  const text = script.trimEnd();
  for (const cut of [0.2, 0.5, 0.9]) await run("sh", [], { input: script.slice(0, Math.floor(script.length * cut)), extra: { VAULT_INSTALL_FIXTURE: fixture } });
  for (let at = text.lastIndexOf("{ vault_install"); at < text.length; at++) await run("sh", [], { input: text.slice(0, at), extra: { VAULT_INSTALL_FIXTURE: fixture } });
  check([requests.length, await readdir(home), await readdir(temp)], [0, [], []]);

  stage = "refusals";
  for (const [args, extra] of [[["1.0"], {}], [["1.0.0; true"], {}], [[], { VAULT_INSTALL_FIXTURE: "http://192.0.2.1:80" }], [[], { VAULT_INSTALL_FIXTURE: `${fixture}@192.0.2.1` }], [[], { XDG_DATA_HOME: "relative" }], [[], { XDG_DATA_HOME: join(home, "it's") }], [[], { VAULT_HOME: join(home, ".local", "share") }]]) check((await install(args, extra)).code, 1);
  check([requests.length, await readdir(home)], [0, []]);

  stage = "install";
  let result = await install();
  check(result.code, 0, result.err); check(result.out.includes("vault create --kit"), true); check(result.out.includes(".local/bin is not on PATH"), true);
  check((await lstat(command)).isSymbolicLink(), true); check(await readdir(temp), []);
  result = await run(command, ["status"]); check([result.code, result.out.trim()], [0, "Vault is not created."], result.err);

  stage = "a vault in the installed copy";
  let token;
  const tokens = { async get() { return token; }, async set(value) { token = value; } }, open = () => connect({ home: data, app: { id: "vault-app", name: "Synthetic", kind: "cosmic" }, tokens });
  const password = `Synthetic ${randomUUID()} master`;
  let api = await open(); await api.create(password);
  const entry = newEntry("login"); entry.title = "Synthetic kept"; await api.entries.save(entry, 0); await api.close();
  const before = (await findService(data)).pid;

  stage = "update over it, to a version by name";
  result = await install([version]);
  check(result.code, 0, result.err); check(requests.includes(`/download/v${version}/${archiveName}`), true);
  check((() => { try { process.kill(before, 0); return true; } catch { return false; } })(), false);
  check([existsSync(`${program}.new`), existsSync(`${program}.old`)], [false, false]);
  result = await run(command, ["status"]); check([result.code, result.out.trim()], [0, "Vault is locked."], result.err);
  api = await open(); await api.unlock(password); check((await api.entries.list()).map(row => row.entry.title), ["Synthetic kept"]); await api.close();

  stage = "an archive that does not match its sum";
  await writeFile(join(program, "marker"), "x"); tamper = true;
  result = await install(); tamper = false;
  check([result.code, result.err.includes("does not match its SHA-256 sum")], [1, true]); check([existsSync(join(program, "marker")), existsSync(`${program}.new`), await readdir(temp)], [true, false, []]);
  result = await run(command, ["status"]); check(result.code, 0, result.err);

  // From here to the uninstall the archives hold a small program in Vault's place, which does what each case needs: `install` and `uninstall` keep the
  // record a real copy keeps, and one of them fails or takes its time.
  const small = async (name, body = "") => {
    const from = join(scratch, `small-${name}`), main = join(from, "lib", "cli", "src", "main.js"), node = join(from, "node"); await mkdir(join(main, ".."), { recursive: true });
    await writeFile(main, name); await writeFile(node, `#!/bin/sh\n[ "$1" = --version ] && exit 0\nrecord=$XDG_DATA_HOME/Cosmic/apps/Vault\n${body}\ncase $2 in\n  install) mkdir -p "$record"; printf %s ${name} > "$record/install.json" ;;\n  uninstall) rm -f "$record/install.json" ;;\nesac\n`);
    return tar([node, main], from);
  };
  const place = join(scratch, "small data"), other = join(place, "vault-app"), record = join(place, "Cosmic", "apps", "Vault", "install.json"), at = { XDG_DATA_HOME: place };
  const contents = path => existsSync(path) ? readFileSync(path, "utf8") : "", state = async () => [contents(join(other, "lib", "cli", "src", "main.js")), contents(record), (await readdir(place)).sort(), await readdir(temp)];
  const whole = (name, registered = name) => [name, registered, ["Cosmic", "vault-app"], []];
  const good = await small("good"), better = await small("better"), broken = await small("broken", '[ "$2" = install ] && exit 1'), slow = await small("slow", '[ "$2" = install ] && sleep 3'), stuck = await small("stuck", '[ "$2" = uninstall ] && exit 1');

  stage = "an update whose install fails puts the old copy and its command back";
  served = good; result = await install([], at); check([result.code, await state()], [0, whole("good")], result.err);
  served = broken; result = await install([], at); check([result.code, result.err.includes("is back as it was"), await state()], [1, true, whole("good")], result.err);

  stage = "an interrupted update does the same";
  served = slow; result = await run("sh", ["-s"], { input: script, extra: { VAULT_INSTALL_FIXTURE: fixture, ...at }, started: child => { const seen = setInterval(() => { if (existsSync(`${other}.old`) && existsSync(other)) { clearInterval(seen); child.kill("SIGTERM"); } }, 20); child.once("close", () => clearInterval(seen)); } });
  check([result.code, await state()], [143, whole("good")], result.err);

  stage = "a copy left aside by a run that was killed";
  await rename(other, `${other}.old`); await rm(record); served = broken;
  result = await install([], at); check([result.code, await state()], [1, whole("good")], result.err);
  await rename(other, `${other}.old`); await rm(record); served = better;
  result = await install([], at); check([result.code, await state()], [0, whole("better")], result.err);

  stage = "two at once";
  served = slow; { const both = await Promise.all([install([], at), install([], at)]), codes = both.map(one => one.code).sort(); check([codes[0], codes[1] === 0 || both.some(one => one.err.includes("another run")), await state()], [0, true, whole("slow")], both.map(one => one.err).join("")); }
  await mkdir(`${other}.lock`); result = await install([], at); check([result.code, result.err.includes(`${other}.lock`), existsSync(`${other}.lock`)], [1, true, true]); await rm(`${other}.lock`, { recursive: true });

  stage = "an installed copy that does not stop";
  served = stuck; result = await install([], at); check(result.code, 0, result.err);
  served = good; result = await install([], at); check([result.code, await state()], [1, whole("stuck")], result.err);

  stage = "links";
  const linked = join(scratch, "linked"); await symlink(place, linked);
  result = await install([], { XDG_DATA_HOME: linked }); check([result.code, result.err.includes("real folder only"), await state()], [1, true, whole("stuck")]);
  await rename(other, join(scratch, "moved")); await symlink(join(scratch, "moved"), other);
  result = await install([], at); check([result.code, result.err.includes("is a link"), (await lstat(other)).isSymbolicLink()], [1, true, true]); await rm(other); await rm(join(scratch, "moved"), { recursive: true }); await rm(record);

  // The same with wget alone: a folder that holds only what the script uses stands in for PATH.
  const tools = join(scratch, "tools"), find = name => (process.env.PATH ?? "").split(":").map(folder => join(folder, name)).find(path => existsSync(path)); await mkdir(tools);
  for (const name of ["sh", "uname", "getconf", "ldd", "grep", "id", "tar", "gzip", "sha256sum", "wget", "mktemp", "sed", "tail", "tr", "cut", "mkdir", "rm", "mv", "readlink", "dirname", "printf"]) { const path = find(name); if (path) await symlink(path, join(tools, name)); }
  const downloaders = [["curl", process.env.PATH, find("curl")], ["wget", tools, find("wget")]];
  for (const [name, PATH, there] of downloaders) {
    stage = `redirects with ${name}`;
    if (!there) { console.log(`Skipped on this system: the install with ${name}, which is not installed.`); continue; }
    for (redirect of ["", "file"]) { await rm(place, { recursive: true, force: true }); result = await install([], { ...at, PATH }); check([result.code, await state()], [0, whole("good")], result.err); }
    for (redirect of ["loop", "other"]) { result = await install([], { ...at, PATH }); check([result.code, result.err.includes("could not be downloaded"), await state()], [1, true, whole("good")], result.err); }
    redirect = "";
  }
  served = archive;

  stage = "a link called vault that belongs to another program";
  await rm(command); await writeFile(join(scratch, "another"), "x"); await symlink(join(scratch, "another"), command);
  result = await install(); check([result.code, result.out.includes("to PATH to use vault"), readFileSync(command, "utf8")], [0, true, "x"], result.err);
  await rm(command); result = await install(); check([result.code, (await lstat(command)).isSymbolicLink()], [0, true], result.err);

  stage = "uninstall";
  result = await run(command, ["uninstall", "--remove-data"]); check([result.code, result.err.includes("A terminal is required")], [1, true]);
  result = await run(command, ["uninstall"]); check([result.code, result.out], [0, "Vault is uninstalled. Your data was kept.\n"], result.err);
  check([await lstat(command).then(() => true, () => false), existsSync(data), await findService(data)], [false, true, undefined]);

  stage = "a folder of that name that is not Vault";
  await rm(program, { recursive: true, force: true }); await mkdir(program); await writeFile(join(program, "kept"), "x");
  result = await install(); check([result.code, result.err.includes("is not a copy of Vault"), existsSync(join(program, "kept"))], [1, true, true]);
  console.log(`Linux install: ${checks} checks passed.`);
} catch (error) {
  console.error(`Linux install failed at ${stage}: ${error?.name === "AssertionError" ? `${error.message.split("\n")[0]} got ${JSON.stringify(error.actual)}` : error?.code ?? error?.message}.`);
  process.exitCode = 1;
} finally {
  server?.close(); server?.closeAllConnections();
  // A service left by a failure is ended here, so nothing of this test keeps running.
  const left = await findService(data).catch(() => undefined);
  if (left) try { process.kill(left.pid); } catch {}
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
}
