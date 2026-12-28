import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SshPipe } from "../src/ssh-pipe.ts";

if (process.platform !== "win32") console.log("Skipped on this system: the SSH agent's named pipe (Windows only).");
if (process.platform === "win32") {
  const home = await mkdtemp(join(tmpdir(), "service-ssh-pipe-")), pipe = "\\\\.\\pipe\\vault-test-" + randomUUID();
  const sockets = [], calls = [], large = Buffer.alloc(1024 * 1024, 12);
  let timedOut = false;
  const frame = data => { const size = Buffer.alloc(4); size.writeUInt32BE(data.length); return Buffer.concat([size, Buffer.from(data)]); };
  const connect = async () => {
    const socket = createConnection(pipe); sockets.push(socket);
    socket.setTimeout(10000, () => { timedOut = true; socket.destroy(); });
    await once(socket, "connect");
    return socket;
  };
  const receive = async (socket, expected) => {
    const chunks = []; let count = 0;
    for await (const bytes of socket.iterator({ destroyOnReturn: false })) {
      count += bytes.length; chunks.push(bytes);
      if (count >= expected.length) break;
    }
    assert.ok(Buffer.concat(chunks).equals(expected));
  };
  const held = Promise.withResolvers(), waiting = Promise.withResolvers();
  const left = [], all = Promise.withResolvers(), talking = Promise.withResolvers(), asked = new Set(); let asking = 0;
  const answer = async (path, app, packet, gone) => {
    if (packet[0] === 15) { asked.add(packet[1]); asking++; await Promise.race([all.promise, once(gone, "abort").then(() => { left.push(gone.aborted); })]); asking--; return Buffer.of(6); }
    calls.push(path.toLowerCase() === process.execPath.toLowerCase() && !!app.trim());
    if (packet[0] === 11) { waiting.resolve(); await held.promise; return large; }
    if (packet[0] === 13) return Buffer.from(packet);
    if (packet[0] === 16) { talking.resolve(); await once(gone, "abort"); left.push(true); return Buffer.of(6); }
    throw new Error();
  };
  const first = new SshPipe(pipe, answer, home), second = new SshPipe(pipe, answer, home);
  try {
    await Promise.all([first.start(), first.start()]); assert.equal(first.busy, false);
    await second.start(); assert.equal(second.busy, true);
    // A retry while another program still holds the name never says "free" in between: the status read during it is the same as before (the service retries every ten seconds).
    const retry = second.start(); assert.equal(second.busy, true); await retry; assert.equal(second.busy, true);
    // Inspect the actual kernel object's DACL through a second client's handle.
    const inspect = `
      $ErrorActionPreference = "Stop"
      $client = [System.IO.Pipes.NamedPipeClientStream]::new(".", "${pipe.split("\\").pop()}", [System.IO.Pipes.PipeDirection]::InOut)
      try {
        $client.Connect(2000)
        $rules = $client.GetAccessControl().GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
        $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
        if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $user -or $rules[0].AccessControlType -ne "Allow") { exit 2 }
      } finally { $client.Dispose() }`;
    const shell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    assert.equal(spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", inspect], { windowsHide: true, stdio: "ignore", timeout: 10000 }).status, 0);
    const a = await connect();
    a.write(frame([11]));
    await Promise.race([waiting.promise, once(a, "close")]); assert.equal(calls.length, 1);
    // Clients that connect and leave at once, from several at a time, end nothing: the same helper serves, the waiting client keeps waiting.
    const serving = first.child; let taken = 0;
    const poke = () => new Promise(done => { const socket = createConnection(pipe, () => { taken++; socket.destroy(); }); socket.on("error", () => {}); socket.on("close", done); });
    await Promise.all(Array.from({ length: 8 }, async () => { for (let i = 0; i < 40; i++) await poke(); }));
    assert.ok(taken >= 200); assert.equal(first.child, serving); assert.equal(serving.exitCode, null); assert.equal(a.destroyed, false);
    const b = await connect(), packet = frame(Buffer.alloc(256 * 1024, 13));
    b.write(packet.subarray(0, 2)); b.write(Buffer.concat([packet.subarray(2), frame([14])]));
    await receive(b, Buffer.concat([packet, frame([5])]));
    held.resolve(); await receive(a, frame(large));
    const closed = once(b, "close"); b.write(Buffer.from([0, 4, 0, 1])); await closed;
    assert.deepEqual(calls, [true, true, true]);
    const released = once(a, "close"); first.close(); await released;
    await second.start(); assert.equal(second.busy, false);
    const c = await connect(); c.write(frame([13])); await receive(c, frame([13]));
    // More clients than slots: 32 wait for an answer at once, the rest wait their turn, and the name stays taken all along. A client that connects and says nothing is one of the 32.
    const until = async (ready, what) => { for (let i = 0; i < 200 && !ready(); i++) await new Promise(done => setTimeout(done, 50)); assert.ok(ready(), what); };
    const helper = second.child, silent = await connect(), crowd = Array.from({ length: 40 }, () => createConnection(pipe)); sockets.push(...crowd);
    for (const [i, socket] of crowd.entries()) { socket.on("error", () => {}); socket.write(frame([15, i])); }
    // The client of before holds a slot too, as an open connection that asks nothing.
    await until(() => asking === 30, "30 requests at once"); await new Promise(done => setTimeout(done, 600)); assert.equal(asking, 30);
    const outsider = new SshPipe(pipe, answer, home); await outsider.start(); assert.equal(outsider.busy, true); outsider.close();
    // Ten that leave tell the service so within a moment, and give their places to ten others. One more client is connected to the next instance without a slot: only those the service heard count.
    const leaving = crowd.filter((socket, i) => asked.has(i)).slice(0, 10); assert.equal(leaving.length, 10); for (const socket of leaving) socket.destroy();
    await until(() => left.length === 10 && asking === 30, "the ones that left are replaced");
    all.resolve(); await Promise.all(crowd.filter(socket => !leaving.includes(socket)).map(socket => receive(socket, frame([6]))));
    // A client whose process is killed while it waits is noticed the same way, and so is one killed in silence: every place comes back.
    const asker = `const s = require("node:net").connect(process.argv[1], () => { if (process.argv[2]) s.write(Buffer.from([0, 0, 0, 1, 16])); console.log("in"); }); setInterval(() => {}, 1000);`;
    const killed = async talks => { const child = spawn(process.execPath, ["-e", asker, pipe, ...talks ? ["1"] : []], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }); await once(child.stdout, "data"); return child; };
    for (const socket of [...crowd, silent, c]) socket.destroy();
    const talker = await killed(true); await talking.promise; const end = once(talker, "exit"); talker.kill(); await end; await until(() => left.length === 11, "the killed client");
    for (let i = 0; i < 3; i++) { const mute = await killed(false), over = once(mute, "exit"); mute.kill(); await over; }
    const again = await Promise.all(Array.from({ length: 32 }, () => connect())); for (const socket of again) socket.write(frame([13])); await Promise.all(again.map(socket => receive(socket, frame([13]))));
    assert.equal(second.child, helper); assert.equal(helper.exitCode, null);
    // Nothing of this keeps the helper busy: with no client asking it uses no processor.
    const spent = () => Number(spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${helper.pid}).TotalProcessorTime.TotalMilliseconds`], { windowsHide: true, encoding: "utf8", timeout: 20000 }).stdout.trim().replace(",", "."));
    const cpu = spent(); await new Promise(done => setTimeout(done, 2000)); assert.ok(spent() - cpu < 500);
    assert.equal(timedOut, false);
    console.log("SSH pipe: ACL, contention, retry, process identity, concurrent clients, clients that leave at once, more clients than slots, clients that end while they wait and framing passed.");
  } finally {
    held.resolve(); all.resolve();
    for (const socket of sockets) socket.destroy();
    first.close(); second.close(); await rm(home, { recursive: true, force: true });
  }
}
