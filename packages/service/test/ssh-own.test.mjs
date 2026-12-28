import "../../../test/guard.mjs";
import "./privacy-fixture.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { newEntry } from "vault-core";
import { connect } from "../../client/src/index.ts";
import { SshPipe } from "../src/ssh-pipe.ts";
import { startService } from "../src/server.ts";

// Vault's own pipe listens beside the standard one: while another program holds the standard pipe, a host named to the own pipe still reaches Vault's keys.
if (process.platform !== "win32") console.log("Skipped on this system: Vault's own SSH channel (Vault is an SSH agent on Windows only).");
if (process.platform === "win32") {
  const home = await mkdtemp(join(tmpdir(), "service-ssh-own-")), id = randomUUID();
  const standard = "\\\\.\\pipe\\vault-test-standard-" + id, own = "\\\\.\\pipe\\vault-test-own-" + id;
  const other = new SshPipe(standard, async () => Buffer.of(5), home);
  const before = { pipe: process.env.VAULT_SSH_PIPE, own: process.env.VAULT_SSH_OWN_PIPE };
  let service, api;
  async function send(pipe, packet) {
    const socket = createConnection(pipe); socket.setTimeout(15000, () => socket.destroy());
    try {
      await once(socket, "connect"); const size = Buffer.alloc(4); size.writeUInt32BE(packet.length); socket.write(Buffer.concat([size, packet]));
      let result = Buffer.alloc(0);
      for await (const chunk of socket) { result = Buffer.concat([result, chunk]); if (result.length >= 4 && result.length === 4 + result.readUInt32BE()) return result.subarray(4); }
      throw new Error("no_response");
    } finally { socket.destroy(); }
  }
  try {
    process.env.VAULT_SSH_PIPE = standard; process.env.VAULT_SSH_OWN_PIPE = own;
    await other.start();
    service = await startService({ home });
    api = await connect({ home, app: { id: "vault-app", name: "Synthetic", kind: "cosmic" } }); await api.create(randomUUID());
    let status = await api.sshStatus();
    for (let i = 0; i < 40 && status.own === null; i++) { await new Promise(resolve => setTimeout(resolve, 50)); status = await api.sshStatus({ retry: true }); }
    assert.deepEqual(status, { busy: true, own: own.replace(/\\/g, "/") });
    const key = await api.sshKey({}), entry = newEntry("ssh"); entry.title = "Own"; entry.fields[0].value = key.privateKey; await api.entries.save(entry, 0);
    const identities = await send(own, Buffer.of(11)); assert.equal(identities[0], 12); assert.equal(identities.readUInt32BE(1), 1);
    assert.ok((await send(standard, Buffer.of(11))).equals(Buffer.of(5)));
    const exe = "C:\\Windows\\System32\\OpenSSH\\ssh-add.exe";
    if (existsSync(exe)) {
      const env = { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: home, SSH_AUTH_SOCK: status.own };
      const { stdout } = await promisify(execFile)(exe, ["-L"], { env, cwd: home, windowsHide: true, timeout: 10000 });
      assert.ok(stdout.trim().endsWith(" Own"));
    }
    other.close();
    for (let i = 0; i < 40 && (await api.sshStatus({ retry: true })).busy; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(await api.sshStatus(), { busy: false, own: own.replace(/\\/g, "/") });
    console.log("SSH own pipe: beside a held standard pipe, listing, ssh-add and release passed.");
  } finally {
    other.close(); await api?.close(); await service?.shutdown();
    if (before.pipe === undefined) delete process.env.VAULT_SSH_PIPE; else process.env.VAULT_SSH_PIPE = before.pipe;
    if (before.own === undefined) delete process.env.VAULT_SSH_OWN_PIPE; else process.env.VAULT_SSH_OWN_PIPE = before.own;
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}
