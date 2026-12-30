// The command line where there is no Vault app: the pasted address of a Cosmic sign-in (checked on every system) and, off Windows, what the command
// says about SSH and Windows Hello and what it does with a desktop clipboard. No service is started and nothing leaves this computer.
import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { main } from "../../cli/src/main.ts";
import { pastedCallback, waitForSignIn } from "../../cli/src/signin.ts";
import { linuxClipboard } from "../../cli/src/browse.ts";
import { sshWithoutAgent } from "../../cli/src/ssh.ts";

const windows = process.platform === "win32", scratch = await mkdtemp(join(tmpdir(), "service-console-")), previous = { home: process.env.VAULT_HOME, locale: process.env.LC_ALL };
const out = [], err = [], io = { isTTY: () => true, async ask() { throw new Error("unexpected_test_input"); }, write: text => out.push(text), error: text => err.push(text), out: text => out.push(text), err: text => err.push(text) };
let checks = 0, stage = "pasted address", server;
const check = (actual, expected) => { checks++; assert.deepEqual(actual, expected); };
try {
  process.env.VAULT_HOME = scratch; process.env.LC_ALL = "en";
  const asked = [];
  server = createServer((request, response) => { asked.push(request.url); response.end("ok"); });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const port = server.address().port, redirect = `http://127.0.0.1:${port}/callback`, signIn = `https://site.example.invalid/authorize/?appId=vault&redirectUri=${encodeURIComponent(redirect)}`;
  const good = `${redirect}?code=synthetic-code`;
  check(pastedCallback(`  ${good}\r\n`, signIn), good);
  for (const bad of ["", "synthetic-code", redirect, `http://127.0.0.1:${port + 1}/callback?code=a`, `http://localhost:${port}/callback?code=a`, `https://127.0.0.1:${port}/callback?code=a`,
    `http://127.1:${port}/callback?code=a`, `http://127.0.0.1:${port}/other?code=a`, `http://127.0.0.1:${port}/callback/x?code=a`, `http://user@127.0.0.1:${port}/callback?code=a`,
    `${good}#part`, `${good} and more`, "https://example.invalid/?code=a"]) check(pastedCallback(bad, signIn), undefined);
  for (const other of ["https://site.example.invalid/authorize/", "not an address", signIn.replace("127.0.0.1", "192.0.2.1")]) check(pastedCallback(good, other), undefined);

  stage = "sign-in while the person pastes";
  {
    const lines = ["http://192.0.2.1/callback?code=a", good];
    let arrived; const done = new Promise(resolve => { arrived = resolve; });
    server.removeAllListeners("request"); server.on("request", (request, response) => { asked.push(request.url); response.end("ok"); arrived(); });
    const pasting = { ...io, async line(signal) { if (lines.length) return lines.shift(); return new Promise(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true })); } };
    // On Windows the browser is on the same computer: nothing is read and nothing is sent.
    const wait = windows ? async () => "signed" : async () => { await done; return "signed"; };
    check(await waitForSignIn(pasting, signIn, wait), "signed");
    check(asked, windows ? [] : ["/callback?code=synthetic-code"]);
    check(lines.length, windows ? 2 : 0);
    check(out.some(line => line.includes("synthetic-code")), false);
  }

  stage = "an address the sign-in does not accept can be pasted again, and no proxy ever sees it";
  {
    const cut = `${redirect}?code=`, lines = [cut, good], proxied = []; asked.length = 0; out.length = 0;
    const proxy = createServer((request, response) => { proxied.push(request.url); response.end("proxy"); }); await new Promise(done => proxy.listen(0, "127.0.0.1", done));
    const before = ["HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY", "NO_PROXY", "no_proxy"].map(name => [name, process.env[name]]);
    for (const [name] of before) delete process.env[name];
    process.env.HTTP_PROXY = process.env.http_proxy = `http://127.0.0.1:${proxy.address().port}`; process.env.NODE_USE_ENV_PROXY = "1";
    let arrived; const done = new Promise(resolve => { arrived = resolve; });
    server.removeAllListeners("request"); server.on("request", (request, response) => { asked.push(request.url); if (request.url.endsWith("code=")) response.writeHead(400).end(); else { response.end("ok"); arrived(); } });
    const pasting = { ...io, async line(signal) { if (lines.length) return lines.shift(); return new Promise(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true })); } };
    try { check(await waitForSignIn(pasting, signIn, async () => { await done; return "signed"; }, true), "signed"); }
    finally { for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value; proxy.close(); proxy.closeAllConnections(); }
    check([asked, proxied, lines.length], [["/callback?code=", "/callback?code=synthetic-code"], [], 0]);
    check([out.filter(line => line.includes("did not accept")).length, out.some(line => line.includes("synthetic-code"))], [1, false]);
  }

  stage = "SSH commands without an agent";
  for (const [args, answer] of [[["status"], 0], [["hosts", "a"], 1], [["use", "a", "b"], 1], [["drop", "a", "b"], 1], [["add", "a", "b", "192.0.2.1"], 1], [["add", "a", "b", "192.0.2.1", "u"], 1], [[], undefined], [["keys"], undefined], [["toString"], undefined]]) check(sshWithoutAgent(io, args, false), answer);
  for (const args of [["status", "a"], ["hosts"], ["use", "a"], ["drop", "a"], ["add", "a", "b"]]) { assert.throws(() => sshWithoutAgent(io, args, false), error => error.code === "invalid"); checks++; }
  check(sshWithoutAgent(io, ["status"], true), undefined);

  if (windows) console.log("Skipped on this system: the command line's answers about SSH and Windows Hello, and the desktop clipboard of Linux (other systems only).");
  else {
    stage = "what the command says here";
    out.length = 0; check(await main(["help", "--all"], io), 0); check(out.join("\n").includes("Windows Hello"), false);
    out.length = 0; check(await main(["ssh", "status"], io), 0); check(out.length, 1); check(out[0].includes("not an SSH agent on Linux yet"), true);
    for (const args of [["ssh", "use", "a", "b"], ["ssh", "add", "a", "b", "192.0.2.1"], ["ssh", "hosts", "a"], ["ssh", "drop", "a", "b"]]) {
      err.length = 0; check(await main(args, io), 1); check(err.length, 1); check(err[0].includes("not an SSH agent on Linux yet"), true);
    }

    stage = "clipboard";
    // Stand-ins for wl-copy and wl-paste, which keep the clipboard in a file.
    const held = join(scratch, "clipboard"), script = async (name, body) => { await writeFile(join(scratch, name), `#!/bin/sh\n${body}\n`); await chmod(join(scratch, name), 0o700); };
    await script("wl-copy", `if [ "\${1:-}" = --clear ]; then : > '${held}'; else cat > '${held}'; fi`);
    await script("wl-paste", `cat '${held}'`);
    const env = { PATH: `${scratch}${delimiter}${process.env.PATH}`, WAYLAND_DISPLAY: "synthetic" };
    const clipboard = linuxClipboard(60000, env);
    await clipboard.copy("synthetic value"); check(await readFile(held, "utf8"), "synthetic value");
    await clipboard.close(); check(await readFile(held, "utf8"), "");
    await clipboard.copy("synthetic value"); await writeFile(held, "copied since"); await clipboard.close(); check(await readFile(held, "utf8"), "copied since");
    await assert.rejects(() => linuxClipboard(60000, { PATH: scratch }).copy("synthetic value"), error => error.code === "unavailable"); checks++;
  }
  console.log(`Console checks passed: ${checks}.`);
} catch (error) {
  console.error(`Console test failed at ${stage}: ${error?.name === "AssertionError" ? "assertion" : error?.code ?? error?.name ?? "error"}.`);
  if (error?.stack) console.error(error.stack.split("\n").filter(line => /^\s+at .*console\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
  process.exitCode = 1;
} finally {
  server?.close(); server?.closeAllConnections();
  for (const [name, value] of [["VAULT_HOME", previous.home], ["LC_ALL", previous.locale]]) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
}
