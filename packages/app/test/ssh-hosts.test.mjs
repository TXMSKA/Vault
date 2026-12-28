import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createSshHosts, hostsOf, readConfig } from "../src/main/ssh-hosts.ts";

export const counts = { checks: 0 };
const check = (value, message) => { assert.ok(value, message); counts.checks++; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); counts.checks++; };
const ANA = "11111111-2222-4333-8444-555555555555", OTHER = "99999999-8888-4777-a666-555555555555";
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK3m9Qx7Lr2vYp8Fh4nTzW Ana Ruiz";
const PIPE = "\\\\.\\pipe\\vault-test-agent", WRITTEN = "//./pipe/vault-test-agent";
const SSH = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe");
const ssh = existsSync(SSH) ? SSH : null;

// Every case gets its own throwaway home: the real ~/.ssh is never read or written.
async function home(config) {
  const root = await mkdtemp(join(tmpdir(), "vault-ssh-hosts-"));
  check(root.toLowerCase() !== homedir().toLowerCase(), "a temporary home");
  if (config !== undefined) { await mkdir(join(root, ".ssh")); await writeFile(join(root, ".ssh", "config"), config, "utf8"); }
  return root;
}
const make = (root, pipe = PIPE) => createSshHosts({ home: root, pipe: () => pipe, ssh, publicKey: async id => { if (id === "00000000-0000-4000-8000-000000000000") throw { code: "not_found" }; return KEY; } });
const configOf = root => readFile(join(root, ".ssh", "config"), "utf8");
const keyOf = (root, id) => join(root, ".ssh", `vault-${id}.pub`);
const code = async (work, expected) => { try { await work; assert.fail("expected a refusal"); } catch (error) { same(error?.code, expected, `refused with ${expected}`); } };

{
  // A config that is not UTF-8 (one Windows-1252 letter in a path) keeps every byte of the person's lines; Vault's own block is written in UTF-8.
  const root = await home(), config = join(root, ".ssh", "config"); await mkdir(join(root, ".ssh"));
  const before = Buffer.concat([Buffer.from("Host box\r\n  HostName 192.0.2.1\r\n  IdentityFile C:/Users/Jos"), Buffer.from([0xe9]), Buffer.from("/key\r\n")]);
  await writeFile(config, before);
  const hosts = make(root, "\\\\.\\pipe\\synthetic-jos\u00e9"); await hosts.use(ANA, "box");
  const used = await readFile(config);
  check(used.includes(before), "the person's lines keep their bytes"); check(used.includes(Buffer.from("IdentityAgent //./pipe/synthetic-jos\u00e9", "utf8")), "Vault's lines are UTF-8");
  await hosts.drop(ANA, "box"); check((await readFile(config)).equals(before), "and go without a trace");
  // A file with NUL bytes (UTF-16) is left alone.
  await writeFile(config, Buffer.from("H\0o\0s\0t\0 \0b\0", "latin1"));
  await code(hosts.add(ANA, "other", "192.0.2.2", ""), "ssh_config"); same((await readFile(config)).length, 12, "nothing written");
  await rm(root, { recursive: true, force: true });
}
// A config like a real one: options for every server first, a server with its own key file, a pattern block and a second server, in CRLF.
const SERVER_CONFIG = ["# My servers", "ServerAliveInterval 30", "", "Host server", "  HostName 192.0.2.10", "  User deploy", "  IdentityFile ~/.ssh/server.pub", "  IdentitiesOnly yes", "", "Host *", "  AddKeysToAgent yes", "", "Host github.com", "  HostName github.com", "  User git", ""].join("\r\n");

{
  // No config yet: no servers, and a new server writes the file with Vault's block on top and the user's block below.
  const root = await home(), hosts = make(root);
  same((await hosts.list(ANA)).hosts, [], "no config, no servers");
  await hosts.add(ANA, "casa", "192.168.1.10", "ana");
  const text = await configOf(root);
  same(text, [`# Vault ${ANA}`, "Host casa", `  IdentityAgent ${WRITTEN}`, `  IdentityFile ~/.ssh/vault-${ANA}.pub`, "  IdentitiesOnly yes", "# Vault end", "", "Host casa", "  HostName 192.168.1.10", "  User ana", ""].join("\n"), "the new server's config");
  same(await readFile(keyOf(root, ANA), "utf8"), KEY + "\n", "the public key next to the config");
  same((await hosts.list(ANA)).hosts, [{ name: "casa", address: "ana@192.168.1.10", here: true }], "the new server uses this key");
  same((await hosts.list(OTHER)).hosts, [{ name: "casa", address: "ana@192.168.1.10", here: false }], "and not another key");
  // Removing takes only Vault's block: the server stays, free for any key, and the key file goes.
  await hosts.drop(ANA, "casa");
  same(await configOf(root), "Host casa\n  HostName 192.168.1.10\n  User ana\n", "the user's block stays");
  check(!existsSync(keyOf(root, ANA)), "the key file goes");
  same((await hosts.list(ANA)).hosts, [{ name: "casa", address: "ana@192.168.1.10", here: false }], "the server is free again");
  await rm(root, { recursive: true, force: true });
}

{
  // A real config: servers without a pattern are listed in order with user and address; the pattern block is not.
  const root = await home(SERVER_CONFIG), hosts = make(root);
  same((await hosts.list(ANA)).hosts, [{ name: "server", address: "deploy@192.0.2.10", here: false }, { name: "github.com", address: "git@github.com", here: false }], "the servers of the config");
  await hosts.use(ANA, "server");
  const text = await configOf(root), lines = text.split("\r\n");
  check(!/[^\r]\n/.test(text), "the file keeps its CRLF");
  same(lines.slice(0, 10), ["# My servers", "ServerAliveInterval 30", "", `# Vault ${ANA}`, "Host server", `  IdentityAgent ${WRITTEN}`, `  IdentityFile ~/.ssh/vault-${ANA}.pub`, "  IdentitiesOnly yes", "# Vault end", ""], "Vault's block under the options for every server and before the first server");
  same(lines.slice(10).join("\r\n"), SERVER_CONFIG.split("\r\n").slice(3).join("\r\n"), "every line the user wrote is still there, unchanged");
  same((await hosts.list(ANA)).hosts.map(host => host.here), [true, false], "only that server uses the key");
  // SSH itself reads Vault's agent and key first for that server.
  if (ssh) {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync(ssh, ["-G", "-F", join(root, ".ssh", "config"), "server"], { encoding: "utf8", windowsHide: true }).split(/\r?\n/);
    check(out.includes(`identityagent ${WRITTEN}`), "ssh resolves Vault's agent");
    same(out.find(line => line.startsWith("identityfile ")), `identityfile ~/.ssh/vault-${ANA}.pub`, "ssh tries Vault's key first");
    check(out.includes("hostname 192.0.2.10") && out.includes("user deploy"), "the user's address and user still apply");
  }
  // Using it again changes nothing; another key on the same server takes its place, and the first key's file goes.
  await hosts.use(ANA, "server"); same((await configOf(root)).split(`# Vault ${ANA}`).length, 2, "one block per server");
  await hosts.use(OTHER, "server");
  same((await hosts.list(ANA)).hosts[0].here, false, "the first key no longer");
  same((await hosts.list(OTHER)).hosts[0].here, true, "the second key now");
  check(!existsSync(keyOf(root, ANA)) && existsSync(keyOf(root, OTHER)), "only the key in use keeps its file");
  // Removing the last one gives the file back byte for byte.
  await hosts.drop(OTHER, "server");
  same(await configOf(root), SERVER_CONFIG, "the config is as it was");
  check(!existsSync(keyOf(root, OTHER)), "no key file left");
  // Removing what is not there is nothing.
  await hosts.drop(ANA, "server"); same(await configOf(root), SERVER_CONFIG, "nothing to remove");
  await rm(root, { recursive: true, force: true });
}

{
  // Refusals: a wrong name, address, user or entry, a server taken or unknown, and no Vault agent.
  const root = await home(SERVER_CONFIG), hosts = make(root);
  for (const name of ["", "a b", "*", "web*", "!x", "a\"b", "a#b", "x".repeat(256)]) await code(hosts.add(ANA, name, "10.0.0.1", ""), "ssh_host_invalid");
  for (const address of ["", "10.0.0.1 x", "a/b", "ana@10.0.0.1", "\"x\"", "fe80::1%eth0", "[::1]"]) await code(hosts.add(ANA, "nuevo", address, ""), "ssh_address_invalid");
  for (const user of ["a b", "a\"b", "x".repeat(65)]) await code(hosts.add(ANA, "nuevo", "10.0.0.1", user), "ssh_user_invalid");
  await code(hosts.add(ANA, "SERVER", "10.0.0.1", ""), "ssh_host_taken");
  await code(hosts.use(ANA, "nadie"), "not_found");
  await code(hosts.use(ANA, "*"), "invalid");
  await code(hosts.list("not-an-id"), "invalid");
  await code(hosts.use("00000000-0000-4000-8000-000000000000", "server"), "not_found");
  await code(make(root, null).use(ANA, "server"), "unavailable");
  same(await configOf(root), SERVER_CONFIG, "no refusal writes");
  check(!existsSync(keyOf(root, ANA)), "no refusal leaves a key file");
  // An IPv6 address, a host name with a trailing dot and a domain user are fine.
  await hosts.add(ANA, "v6", "fe80::1", ""); await hosts.add(ANA, "punto", "example.com.", "CASA\\ana");
  same((await hosts.list(ANA)).hosts.filter(host => host.here).map(host => host.address), ["fe80::1", "CASA\\ana@example.com."], "both added");
  await rm(root, { recursive: true, force: true });
}

if (ssh) {
  // A line above every server that already picks another agent wins in SSH: the change is undone, the file is as it was and no key file stays.
  const before = "IdentityAgent //./pipe/other-agent\nHost server\n  HostName 10.0.0.2\n";
  const root = await home(before), hosts = make(root);
  await code(hosts.use(ANA, "server"), "ssh_order");
  same(await configOf(root), before, "the config goes back");
  check(!existsSync(keyOf(root, ANA)), "the key file goes too");
  await rm(root, { recursive: true, force: true });
}

{
  // Patterns, negations and Match are not servers; a block with two names lists both; a server only Vault names is still listed; a BOM stays.
  const text = "\uFEFFHost a b\n  HostName 10.0.0.3\nHost *.lan !x.lan\n  User z\nMatch host q\n  User q\nHost c\n";
  const root = await home(text), hosts = make(root);
  same((await hosts.list(ANA)).hosts.map(host => `${host.name} ${host.address}`), ["a 10.0.0.3", "b 10.0.0.3", "c c"], "only plain names");
  await hosts.use(ANA, "b");
  check((await configOf(root)).startsWith(`\uFEFF# Vault ${ANA}\nHost b\n`), "the BOM stays first");
  same(hostsOf(readConfig(`# Vault ${ANA}\nHost solo\n  IdentityAgent x\n# Vault end\n`), ANA), [{ name: "solo", address: "solo", here: true }], "a server only Vault names");
  same(hostsOf(readConfig(`# Vault ${ANA}\nHost solo\n`), ANA), [{ name: "solo", address: "solo", here: false }], "a marker with no end is the user's text");
  await hosts.drop(ANA, "b"); same(await configOf(root), text, "and comes back as it was");
  await rm(root, { recursive: true, force: true });
}

{
  // Many servers: all listed, and two changes at once both land.
  const many = Array.from({ length: 60 }, (_, at) => `Host s${at}\n  HostName 10.0.${Math.floor(at / 250)}.${at % 250}\n`).join("");
  const root = await home(many), hosts = make(root);
  same((await hosts.list(ANA)).hosts.length, 60, "sixty servers");
  await Promise.all([hosts.use(ANA, "s5"), hosts.use(OTHER, "s59"), hosts.add(ANA, "nuevo", "10.9.9.9", "")]);
  const listed = (await hosts.list(ANA)).hosts;
  same(listed.filter(host => host.here).map(host => host.name).sort(), ["nuevo", "s5"], "both of this key's changes");
  same((await hosts.list(OTHER)).hosts.filter(host => host.here).map(host => host.name), ["s59"], "and the other key's");
  same(listed.length, 61, "the new one is added once");
  await rm(root, { recursive: true, force: true });
}
