import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import * as approvals from "../src/approvals.ts";
import { SshPipe } from "../src/ssh-pipe.ts";
import { startService } from "../src/server.ts";

function uint(n) { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; }
const string = bytes => Buffer.concat([uint(bytes.length), bytes]);
function fields(bytes, count) {
  let at = 0;
  const result = Array.from({ length: count }, () => { const size = bytes.readUInt32BE(at); at += size + 4; return bytes.subarray(at - size, at); });
  assert.equal(at, bytes.length); return result;
}
if (process.platform !== "win32") console.log("Skipped on this system: the SSH agent's protocol and approvals (Vault is an SSH agent on Windows only).");
if (process.platform === "win32") {
  const home = await mkdtemp(join(tmpdir(), "service-ssh-")), pipe = "\\\\.\\pipe\\vault-test-" + randomUUID();
  const holder = new SshPipe(pipe, async () => Buffer.of(5), home);
  const previous = process.env.VAULT_SSH_PIPE, password = randomUUID(), data = randomBytes(128);
  const client = id => connect({ home, app: { id, name: "Synthetic", kind: "cosmic" } });
  let service, api, ordinary, now = Date.now(), stage = "service", added = false;
  async function send(packet) {
    const socket = createConnection(pipe); socket.setTimeout(15000, () => socket.destroy());
    try {
      await once(socket, "connect"); socket.write(string(packet));
      let result = Buffer.alloc(0);
      for await (const chunk of socket) {
        result = Buffer.concat([result, chunk]);
        if (result.length >= 4 && result.length === 4 + result.readUInt32BE()) return result.subarray(4);
      }
      throw new Error("no_response");
    } finally { socket.destroy(); }
  }
  async function prompt(kind) {
    const [row] = await service.prompts.poll(6000);
    assert.equal(row?.kind, kind); assert.ok(row.app.name);
    assert.ok((await api.prompts.list(true)).some(item => item.id === row.id)); return row;
  }
  async function save(title, input) {
    const key = await api.sshKey(input), entry = newEntry("ssh"); entry.title = title;
    entry.fields[0].value = key.privateKey; entry.fields[1].value = "untrusted";
    await api.entries.save(entry, 0);
    const row = await api.entries.get(entry.id), line = row.entry.fields[1].value;
    assert.ok(line === key.publicKey + " " + title);
    return { ...key, id: entry.id, title, line, blob: Buffer.from(line.split(" ")[1], "base64") };
  }
  const packet = (key, flags) => Buffer.concat([Buffer.of(13), string(key.blob), string(data), uint(flags)]);
  const failed = async promise => assert.ok((await promise).equals(Buffer.of(5)));
  async function signature(key, flags, pending = send(packet(key, flags))) {
    const response = await pending; assert.equal(response[0], 14);
    const [algorithm, bytes] = fields(fields(response.subarray(1), 1)[0], 2);
    assert.equal(algorithm.toString(), ["ssh-ed25519", "", "rsa-sha2-256", "", "rsa-sha2-512"][flags]);
    assert.ok(verify(flags ? flags === 2 ? "sha256" : "sha512" : null, data, createPublicKey(key.privateKey), bytes));
  }
  try {
    process.env.VAULT_SSH_PIPE = pipe;
    await holder.start();
    service = await startService({ home, now: () => now, presenceMs: 600000, prompts: { expiresMs: 5000, waitMs: 100 } });
    api = await client("vault-app"); await api.create(password);
    ordinary = await client("nebula"); await assert.rejects(ordinary.sshKey({}), { code: "forbidden" });
    assert.equal((await api.sshStatus()).busy, true);
    holder.close();
    for (let i = 0; i < 10 && (await api.sshStatus({ retry: true })).busy; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal((await api.sshStatus()).busy, false);
    assert.ok((await send(Buffer.of(11))).equals(Buffer.of(12, 0, 0, 0, 0)));
    const ed = await save("Server", {}), rsa = await save("Second", { privateKey: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }) });
    assert.equal((await ordinary.entries.list()).length, 0); await assert.rejects(ordinary.entries.get(ed.id), { code: "not_found" });
    const changed = await api.entries.get(ed.id); changed.entry.fields[0].value = rsa.privateKey;
    await assert.rejects(api.entries.save(changed.entry, changed.version), { code: "invalid" });
    stage = "identities";
    const identities = await send(Buffer.of(11)); assert.equal(identities[0], 12); assert.equal(identities.readUInt32BE(1), 2);
    const list = fields(identities.subarray(5), 4);
    for (const key of [ed, rsa]) assert.ok([0, 2].some(i => list[i].equals(key.blob) && list[i + 1].toString() === key.title));
    stage = "ssh-add";
    const exe = "C:\\Windows\\System32\\OpenSSH\\ssh-add.exe";
    if (existsSync(exe)) {
      const env = { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: home, SSH_AUTH_SOCK: pipe };
      const { stdout } = await promisify(execFile)(exe, ["-L"], { env, cwd: home, windowsHide: true, timeout: 10000 });
      assert.ok(stdout.trim().split(/\r?\n/).sort().join("\n") === [ed.line, rsa.line].sort().join("\n")); added = true;
    }
    stage = "unsupported requests";
    for (const type of [1, 5, 12, 14, 17, 18, 19, 22, 23, 25, 27, 255]) await failed(send(Buffer.of(type)));
    await failed(send(Buffer.of(13))); await failed(send(packet(rsa, 0))); await failed(send(packet(ed, 2)));
    stage = "denial and expiry";
    let pending = send(packet(ed, 0)), row = await prompt("ssh");
    assert.equal(row.summary.label, ed.title); await api.prompts.dismiss(row.id); await failed(pending);
    pending = send(packet(ed, 0)); row = await prompt("ssh"); now += 5001; await failed(pending);
    await assert.rejects(api.sshApprove(row.id, { password }), { code: "not_pending" });
    stage = "close during proof";
    pending = send(packet(ed, 0)); row = await prompt("ssh");
    const pause = Promise.withResolvers(), started = Promise.withResolvers(), auth = service.vault.auth, unlock = auth.unlock;
    auth.unlock = async value => { started.resolve(); await pause.promise; return unlock(value); };
    const proving = assert.rejects(api.sshApprove(row.id, { password }), { code: "not_pending" });
    try { await started.promise; await api.prompts.dismiss(row.id); await failed(pending); }
    finally { pause.resolve(); auth.unlock = unlock; }
    await proving;
    stage = "always covers the program and its key, not another key";
    pending = send(packet(rsa, 2)); row = await prompt("ssh");
    await api.sshApprove(row.id, { password, allow: "always" }); await signature(rsa, 2, pending);
    await signature(rsa, 2);
    // Every connection asks to sign other bytes.
    await signature(rsa, 4);
    pending = send(packet(ed, 0)); row = await prompt("ssh"); await api.prompts.dismiss(row.id); await failed(pending);
    // It stands only while the rule does.
    await api.approvals.revoke((await api.approvals.always()).rules[0].id);
    pending = send(packet(rsa, 2)); row = await prompt("ssh"); await api.prompts.dismiss(row.id); await failed(pending);
    stage = "approval per key";
    for (const key of [ed, rsa]) {
      const flag = key === ed ? 0 : 2;
      pending = send(packet(key, flag)); row = await prompt("ssh"); assert.equal(row.summary.entry, key.id);
      await api.sshApprove(row.id, { password }); await signature(key, flag, pending);
      // The answer covered that connection: the next one with the same program and key asks again.
      pending = send(packet(key, key === ed ? 0 : 4)); row = await prompt("ssh"); assert.equal(row.summary.entry, key.id); await api.prompts.dismiss(row.id); await failed(pending);
    }
    stage = "second executable";
    const program = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = `
      $ErrorActionPreference = "Stop"
      $s = [IO.Pipes.NamedPipeClientStream]::new(".", $env:TEST_PIPE, [IO.Pipes.PipeDirection]::InOut)
      try {
        $s.Connect(3000)
        $request = [Convert]::FromBase64String([Console]::ReadLine())
        $s.Write($request, 0, $request.Length)
        foreach ($b in 0,0,0,1,5) { if ($s.ReadByte() -ne $b) { exit 2 } }
      } finally { $s.Dispose() }`;
    const other = spawn(program, ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, TEST_PIPE: pipe.split("\\").pop() }, windowsHide: true, timeout: 15000, stdio: ["pipe", "ignore", "ignore"] });
    const done = once(other, "exit"); other.stdin.end(string(packet(ed, 0)).toString("base64") + "\n");
    const otherPrompt = await prompt("ssh"); assert.notEqual(otherPrompt.app.id, row.app.id); await api.prompts.dismiss(otherPrompt.id);
    assert.equal((await done)[0], 0);
    stage = "lock invalidates approvals";
    await api.lock(); await api.unlock(password); pending = send(packet(ed, 0)); row = await prompt("ssh"); assert.equal(row.summary.entry, ed.id);
    // The card that named the key ends with the lock and the request comes back as the one that unlocks; the person turns that one down.
    await api.lock(); await new Promise(resolve => setTimeout(resolve, 150));
    row = await prompt("ssh"); assert.deepEqual(row.summary, { entry: "", label: "" }); await api.prompts.dismiss(row.id); await failed(pending);
    stage = "one card when the vault is locked";
    pending = send(Buffer.of(11)); row = await prompt("ssh");
    assert.deepEqual(row.summary, { entry: "", label: "" }); assert.ok(!(await api.prompts.list(true)).some(item => item.kind === "unlock"));
    // A phone has no proof and cannot unlock; a proof the sitting does not hold leaves the card as it was.
    await assert.rejects(approvals.approveSsh(service, row.id, approvals.noProof), { code: "locked" });
    await assert.rejects(api.sshApprove(row.id, {}), { code: "proof_required" });
    assert.deepEqual((await api.prompts.list(true)).filter(item => item.kind === "ssh").map(item => item.id), [row.id]);
    await api.sshApprove(row.id, { password }); assert.ok((await pending).equals(identities));
    assert.equal((await api.status()).unlocked, true); assert.equal((await api.prompts.list(true)).length, 0);
    stage = "the signing that follows needs no second card";
    await signature(ed, 0); assert.equal((await api.prompts.list(true)).length, 0);
    // The one answer covers one signing: the next asks as it does with the vault open, for the same key and for another.
    pending = send(packet(ed, 0)); row = await prompt("ssh"); assert.equal(row.summary.entry, ed.id); await api.prompts.dismiss(row.id); await failed(pending);
    pending = send(packet(rsa, 2)); row = await prompt("ssh"); assert.equal(row.summary.entry, rsa.id); await api.prompts.dismiss(row.id); await failed(pending);
    stage = "the answer lapses";
    await api.lock(); pending = send(Buffer.of(11)); row = await prompt("ssh"); assert.equal(row.summary.entry, "");
    await api.sshApprove(row.id, { password }); assert.ok((await pending).equals(identities));
    now += 30001; pending = send(packet(ed, 0)); row = await prompt("ssh"); assert.equal(row.summary.entry, ed.id); await api.prompts.dismiss(row.id); await failed(pending);
    stage = "the answer is for one program";
    await api.lock(); pending = send(Buffer.of(11)); row = await prompt("ssh");
    await api.sshApprove(row.id, { password }); assert.ok((await pending).equals(identities));
    const stranger = spawn(program, ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, TEST_PIPE: pipe.split("\\").pop() }, windowsHide: true, timeout: 15000, stdio: ["pipe", "ignore", "ignore"] });
    const gone = once(stranger, "exit"); stranger.stdin.end(string(packet(ed, 0)).toString("base64") + "\n");
    const strangerPrompt = await prompt("ssh"); assert.equal(strangerPrompt.summary.entry, ed.id); assert.notEqual(strangerPrompt.app.id, row.app.id); await api.prompts.dismiss(strangerPrompt.id);
    assert.equal((await gone)[0], 0);
    stage = "a lock ends the answer";
    await api.lock(); await api.unlock(password); pending = send(packet(ed, 0)); row = await prompt("ssh"); assert.equal(row.summary.entry, ed.id); await api.prompts.dismiss(row.id); await failed(pending);
    stage = "requests that arrive together share one approval";
    const first = send(packet(rsa, 2)); row = await prompt("ssh"); const second = send(packet(rsa, 4));
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual((await api.prompts.list(true)).filter(item => item.kind === "ssh").map(item => item.id), [row.id]);
    await api.sshApprove(row.id, { password }); await signature(rsa, 2, first); await signature(rsa, 4, second);
    stage = "an answer that came after the server hung up covers the connection that repeats it";
    const { limits } = service.prompts, usual = limits.expiresMs; limits.expiresMs = 600000;
    pending = send(packet(ed, 0)); row = await prompt("ssh"); now += 120000;
    await api.sshApprove(row.id, { password }); await signature(ed, 0, pending);
    await signature(ed, 0); assert.equal((await api.prompts.list(true)).length, 0);
    pending = send(packet(ed, 0)); row = await prompt("ssh"); assert.equal(row.summary.entry, ed.id); await api.prompts.dismiss(row.id); await failed(pending);
    limits.expiresMs = usual;
    stage = "key removed during approval";
    pending = send(packet(ed, 0)); row = await prompt("ssh");
    await api.entries.remove(ed.id, 1); await api.sshApprove(row.id, { password }); await failed(pending);
    stage = "audit";
    const text = await readFile(join(home, "logs", "events.jsonl"), "utf8"), events = text.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.event === "ssh_sign");
    assert.equal(events.length, 29);
    assert.equal(events.filter(row => row.fields.outcome === "allowed").length, 10);
    assert.ok(events.every(row => Date.parse(row.time) && row.fields.program && ["allowed", "denied"].includes(row.fields.outcome)));
    assert.ok(events.some(row => row.fields.label === ed.title && row.fields.outcome === "denied"));
    assert.ok(![data.toString("base64"), password, ...[ed, rsa].flatMap(key => [key.privateKey.split("\n")[1], key.fingerprint, key.blob.toString("base64")])].some(value => text.includes(value)));
    console.log("SSH agent: identities, signatures, approvals, lock and audit passed. ssh-add " + (added ? "verified." : "unavailable."));
  } catch (error) {
    console.error("SSH agent failed at " + stage + ".");
    console.error(error.stack?.split("\n").filter(line => /^\s+at .*ssh-agent\.test\.mjs:\d+:\d+/.test(line)).join("\n"));
    throw new Error("SSH agent check failed");
  } finally {
    if (previous === undefined) delete process.env.VAULT_SSH_PIPE; else process.env.VAULT_SSH_PIPE = previous;
    holder.close(); await ordinary?.close(); await api?.close(); await service?.shutdown(); await rm(home, { recursive: true, force: true });
  }
}
