import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { newEntry } from "vault-core";
import { VaultClientError } from "../../client/src/index.ts";
import type { Client, Entry } from "../../client/src/types.ts";
import { copy, windows } from "./copy.ts";
import { proven } from "./proof.ts";
import { findEntry } from "./refs.ts";
import { visible } from "./run.ts";
import { createSshHosts } from "./ssh-hosts.ts";
import { parseFlags } from "./opts.ts";
import type { CliIO } from "./main.ts";
const KEY = ["privateKey", "publicKey", "fingerprint", "type"] as const;
const field = (entry: Entry, id: string) => entry.fields.find(item => item.id === id)?.value ?? "";
/** The servers of the person's SSH config, edited as the app edits them. `VAULT_SSH_CONFIG_HOME` puts that config in another folder, for tests. */
async function hosts(api: Client) {
  const status = await api.sshStatus();
  // Servers only need setting when another program is the SSH agent and Vault answers on its own channel, as in the app.
  if (!status.busy) throw new VaultClientError("ssh_native");
  if (!status.own) throw new VaultClientError("ssh_busy");
  return createSshHosts({
    home: process.env.VAULT_SSH_CONFIG_HOME || homedir(), pipe: () => status.own,
    ssh: process.env.VAULT_SSH_CONFIG_HOME ? null : process.platform === "win32" ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\OpenSSH\\ssh.exe` : null,
    publicKey: async id => { const { entry } = await api.entries.get(id); const key = entry.kind === "ssh" ? entry.fields.find(item => item.id === "publicKey" && !item.secret)?.value : undefined; if (!key) throw { code: "not_found" }; return key; },
  });
}
/** What the SSH files and commands throw is `{ code }`; the console keeps one kind of error. */
const wrapped = async <T>(work: () => Promise<T>): Promise<T> => { try { return await work(); } catch (error) { if (error instanceof VaultClientError) throw error; const code = (error as { code?: unknown } | null)?.code; throw new VaultClientError(typeof code === "string" ? code : "failure"); } };
async function sshEntry(api: Client, ref: string) {
  const row = await findEntry(api, ref); if (row.entry.kind !== "ssh") throw new VaultClientError("not_ssh"); return row.entry;
}
async function save(api: Client, io: CliIO, title: string, key: { privateKey: string; publicKey: string; fingerprint: string; type: string }) {
  if (!title.trim() || title.length > 200) throw new VaultClientError("invalid");
  const entry = newEntry("ssh"); entry.title = title.trim(); entry.fields = KEY.map(id => ({ id, name: "", secret: id === "privateKey", value: key[id] }));
  await proven(io, proof => api.entries.save(entry, 0, proof));
  io.write(copy(`SSH key "${visible(entry.title)}" was saved (${key.type}). Fingerprint: ${key.fingerprint}`, `Se guardó la clave SSH "${visible(entry.title)}" (${key.type}). Huella: ${key.fingerprint}`));
  io.write(copy(`The public key:\n${key.publicKey}`, `La clave pública:\n${key.publicKey}`));
}
/** How many words follow each command that depends on the SSH agent. */
const AGENT_WORDS: Record<string, readonly number[]> = { status: [0], hosts: [1], use: [2], drop: [2], add: [3, 4] };
/** Off Windows Vault is not an SSH agent, so what depends on one says so in one line and does nothing else; keys are listed, made and imported as everywhere. Nothing when the command is another. */
export function sshWithoutAgent(io: CliIO, args: string[], agent = windows): number | undefined {
  const [sub = "", ...rest] = args, words = Object.hasOwn(AGENT_WORDS, sub) ? AGENT_WORDS[sub] : undefined;
  if (agent || !words) return undefined;
  if (!words.includes(rest.length)) throw new VaultClientError("invalid");
  const line = copy("Vault is not an SSH agent on Linux yet, so it serves no key to ssh. vault ssh keys, generate and import work.", "En Linux, Vault todavía no es un agente SSH, así que no entrega claves a ssh. Las órdenes vault ssh keys, generate e import sí funcionan.");
  if (sub === "status") { io.write(line); return 0; }
  io.error(line); return 1;
}
export async function runSsh(api: Client, io: CliIO, args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "status" && !rest.length) {
    const { busy, own } = await api.sshStatus();
    io.write(!busy ? copy("Vault's SSH agent is the SSH agent of this device.", "El agente SSH de Vault es el agente SSH de este dispositivo.") : own ? copy("Another program is the SSH agent, so Vault answers on its own channel. Servers must be set to use it: vault ssh use <key> <server>.", "Otro programa es el agente SSH, así que Vault responde por un canal propio. Cada servidor debe configurarse para usarlo: vault ssh use <clave> <servidor>.") : copy("Another program is already the SSH agent and Vault's own channel is not available. Turn the other agent off to use Vault for SSH.", "Otro programa ya hace de agente SSH y el canal propio de Vault no está disponible. Hay que apagar el otro agente para usar Vault con SSH."));
    return 0;
  }
  if (sub === "keys" && !rest.length) {
    const rows = (await api.entries.list()).filter(row => row.entry.kind === "ssh");
    if (!rows.length) io.write(copy("No SSH keys. Make one with: vault ssh generate <name>", "No hay claves SSH. Para crear una: vault ssh generate <nombre>"));
    for (const { entry } of rows) io.write(`${entry.id} | ${visible(entry.title)} | ${field(entry, "type")} | ${field(entry, "fingerprint")}`);
    return 0;
  }
  if (sub === "generate" && rest.length === 1) { await save(api, io, rest[0], await wrapped(() => api.sshKey({}))); return 0; }
  if (sub === "import") {
    const parsed = parseFlags(rest, { switches: ["--passphrase"] }); if (parsed.positional.length !== 2) throw new VaultClientError("invalid");
    const [title, file] = parsed.positional, privateKey = await readFile(resolve(file), "utf8").catch(() => { throw new VaultClientError("invalid"); });
    // A key with a passphrase asks for it, hidden, when --passphrase is given or the service says one is needed.
    let passphrase = parsed.on.has("--passphrase") ? await io.ask(copy("Key passphrase: ", "Frase de contraseña de la clave: ")) : undefined, made;
    try { made = await api.sshKey({ privateKey, ...passphrase === undefined ? {} : { passphrase } }); }
    catch (error) {
      if (!(error instanceof VaultClientError) || error.code !== "ssh_passphrase" || passphrase !== undefined) throw error;
      passphrase = await io.ask(copy("Key passphrase: ", "Frase de contraseña de la clave: ")); made = await api.sshKey({ privateKey, passphrase });
    }
    await save(api, io, title, made); return 0;
  }
  if (sub === "hosts" && rest.length === 1) {
    const entry = await sshEntry(api, rest[0]), list = await wrapped(async () => (await (await hosts(api)).list(entry.id)).hosts);
    if (!list.length) io.write(copy("The SSH config has no servers.", "La configuración SSH no tiene servidores."));
    for (const host of list) io.write(`${host.name} | ${visible(host.address)} | ${host.here ? copy("uses this key", "usa esta clave") : "-"}`);
    return 0;
  }
  if (sub === "use" && rest.length === 2) {
    const entry = await sshEntry(api, rest[0]); await wrapped(async () => (await hosts(api)).use(entry.id, rest[1]));
    io.write(copy(`This key is now used on ${visible(rest[1])}. Connecting to it will use Vault's key.`, `Esta clave ya se usa en ${visible(rest[1])}. Al conectarse se va a usar la clave de Vault.`)); return 0;
  }
  if (sub === "add" && (rest.length === 3 || rest.length === 4)) {
    const entry = await sshEntry(api, rest[0]); await wrapped(async () => (await hosts(api)).add(entry.id, rest[1], rest[2], rest[3] ?? ""));
    io.write(copy(`Server ${visible(rest[1])} was added to the SSH config and this key is now used on it.`, `Se agregó el servidor ${visible(rest[1])} a la configuración SSH y esta clave ya se usa en él.`)); return 0;
  }
  if (sub === "drop" && rest.length === 2) {
    const entry = await sshEntry(api, rest[0]); await wrapped(async () => (await hosts(api)).drop(entry.id, rest[1]));
    io.write(copy(`This key is no longer used on ${visible(rest[1])}. The server stays in the SSH config.`, `Esta clave ya no se usa en ${visible(rest[1])}. El servidor sigue en la configuración SSH.`)); return 0;
  }
  throw new VaultClientError("invalid");
}
