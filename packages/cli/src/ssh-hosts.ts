// Copied from packages/app/src/main/ssh-hosts.ts (the app's SSH config editor) so that the console edits the same file the same way without importing the app. Keep the two in step.
import { execFile } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
export type SshHost = { name: string; address: string; here: boolean };

/**
 * The servers of the user's SSH config, and the ones that reach a Vault key through Vault's own agent.
 *
 * Vault never edits a block the user wrote. Using a key on a server adds one block of Vault's own, between a marker line and an end line, before the first
 * Host or Match of the file, so that its agent and key come first (SSH takes the first value it reads). A new server is that block plus a plain block at the
 * end of the file with its address and user, which stays the user's. Removing takes Vault's block away and nothing else.
 */
const MARK = /^# Vault ([0-9a-f-]{36})$/i, END = "# Vault end";
const ENTRY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A server name for SSH: one word, no pattern signs, no quotes or comment sign. */
const NAME = /^[A-Za-z0-9._-]{1,255}$/;
/** A host name, IPv4 or IPv6 address. No zone after "%": SSH reads "%" as the start of a token. */
const ADDRESS = /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.?|[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*)$/;
const USER = /^[A-Za-z0-9._@\\-]{1,64}$/;

type Line = { text: string; keyword: string; args: string[] };
type Vault = { id: string; host: string; start: number; end: number };

/** A config line's keyword in lower case and its arguments, quotes taken off; a comment or blank line has none. */
function parse(text: string): Line {
  const body = text.trim();
  if (!body || body.startsWith("#")) return { text, keyword: "", args: [] };
  const match = /^([A-Za-z]+)\s*(?:=\s*|\s+)(.*)$/.exec(body) ?? /^([A-Za-z]+)()$/.exec(body);
  if (!match) return { text, keyword: "", args: [] };
  const args: string[] = []; const rest = match[2]; let word = "", quoted = false, any = false;
  for (const char of rest) {
    if (char === "\"") { quoted = !quoted; any = true; continue; }
    if (!quoted && /\s/.test(char)) { if (any || word) args.push(word); word = ""; any = false; continue; }
    word += char; any = true;
  }
  if (any || word) args.push(word);
  return { text, keyword: match[1].toLowerCase(), args };
}

/** The config read into lines, with its line ending, and Vault's blocks found. */
export function readConfig(text: string) {
  const bom = text.startsWith("﻿"), body = bom ? text.slice(1) : text;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.length ? body.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const parsed = lines.map(parse), vault: Vault[] = [];
  for (let index = 0; index < lines.length; index++) {
    const mark = MARK.exec(lines[index].trim()); if (!mark) continue;
    const end = lines.findIndex((line, at) => at > index && line.trim() === END); if (end < 0) continue;
    const host = parsed.slice(index + 1, end).find(line => line.keyword === "host");
    if (host?.args.length === 1) vault.push({ id: mark[1].toLowerCase(), host: host.args[0], start: index, end });
    index = end;
  }
  return { bom, eol, lines, parsed, vault };
}
type Config = ReturnType<typeof readConfig>;
const inVault = (config: Config, index: number) => config.vault.some(block => index >= block.start && index <= block.end);

/** The servers of the config in their order: each Host block of the user's that names servers without a pattern, then servers only Vault's blocks name. */
export function hostsOf(config: Config, id: string): SshHost[] {
  const seen = new Map<string, SshHost>();
  let current: { names: string[]; hostName?: string; user?: string } | undefined;
  const flush = () => {
    if (!current) return;
    for (const name of current.names) if (!seen.has(name)) seen.set(name, { name, address: `${current.user ? `${current.user}@` : ""}${current.hostName ?? name}`, here: false });
    current = undefined;
  };
  config.parsed.forEach((line, index) => {
    if (inVault(config, index)) return;
    if (line.keyword === "host" || line.keyword === "match") {
      flush();
      if (line.keyword === "host" && line.args.length && line.args.every(name => NAME.test(name))) current = { names: line.args };
      return;
    }
    if (current && line.keyword === "hostname" && current.hostName === undefined) current.hostName = line.args[0];
    if (current && line.keyword === "user" && current.user === undefined) current.user = line.args[0];
  });
  flush();
  for (const block of config.vault) if (!seen.has(block.host)) seen.set(block.host, { name: block.host, address: block.host, here: false });
  // A server is this key's when the first of Vault's blocks for it is this key's: SSH reads that one.
  for (const host of seen.values()) host.here = config.vault.find(block => block.host === host.name)?.id === id.toLowerCase();
  return [...seen.values()];
}

/** The text of the config without Vault's blocks for `host`, and the blank line each one left. */
function without(config: Config, keep: (block: Vault) => boolean): string[] {
  const drop = new Set<number>();
  for (const block of config.vault) {
    if (keep(block)) continue;
    for (let at = block.start; at <= block.end; at++) drop.add(at);
    if (config.lines[block.end + 1]?.trim() === "") drop.add(block.end + 1);
  }
  return config.lines.filter((_, at) => !drop.has(at));
}
const write = (config: Config, lines: string[]) => (config.bom ? "﻿" : "") + (lines.length ? lines.join(config.eol) + config.eol : "");
/** Where Vault's block goes: before the first Host, Match or block of Vault's, so the options above it stay for every server and Vault's come before the user's blocks. */
const firstBlock = (lines: string[]) => { const at = lines.findIndex(line => { const keyword = parse(line).keyword; return keyword === "host" || keyword === "match" || MARK.test(line.trim()); }); return at < 0 ? lines.length : at; };
const keyFile = (id: string) => `vault-${id.toLowerCase()}.pub`;
const block = (id: string, host: string, pipe: string) => [`# Vault ${id.toLowerCase()}`, `Host ${host}`, `  IdentityAgent ${pipe}`, `  IdentityFile ~/.ssh/${keyFile(id)}`, "  IdentitiesOnly yes", END, ""];

export type SshHostsOptions = {
  /** The user's home folder; the config is its `.ssh/config`. */
  home: string;
  /** Vault's own agent pipe, as the service reports it, or null while Vault has none. */
  pipe(): string | null;
  /** The public key of an SSH entry, or a thrown `{ code }` when the entry is no SSH key. */
  publicKey(id: string): Promise<string>;
  /** `ssh.exe`, to read back what SSH resolves for a server, or null to skip that check. */
  ssh?: string | null;
};

/** What the agent of `host` resolves to after a change, read from `ssh -G`; null when ssh could not say. */
function resolvedAgent(ssh: string, config: string, host: string): Promise<string | null | "broken"> {
  return new Promise(resolve => {
    execFile(ssh, ["-G", "-F", config, host], { windowsHide: true, timeout: 10000 }, (error, stdout) => {
      if (error) { resolve((error as { code?: unknown }).code === 255 ? "broken" : null); return; }
      const line = stdout.split(/\r?\n/).find(item => item.toLowerCase().startsWith("identityagent "));
      resolve(line ? line.slice("identityagent ".length).trim() : "");
    });
  });
}

export function createSshHosts(options: SshHostsOptions) {
  const folder = join(options.home, ".ssh"), file = join(folder, "config");
  let queue: Promise<unknown> = Promise.resolve();
  /** One change at a time, so two clicks never write over each other. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work, work); queue = next.catch(() => undefined); return next; };
  // A config that is not UTF-8 is read and written byte for byte (latin1), with Vault's own lines as UTF-8 bytes; one with a zero byte is not text Vault can edit.
  let encoding: "utf8" | "latin1" = "utf8";
  const load = async () => {
    let bytes: Buffer;
    try { bytes = await readFile(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; bytes = Buffer.alloc(0); }
    if (bytes.includes(0)) throw { code: "ssh_config" };
    encoding = isUtf8(bytes) ? "utf8" : "latin1"; return bytes.toString(encoding);
  };
  const inFile = (text: string) => Buffer.from(text, "utf8").toString(encoding);
  const pipeText = () => { const pipe = options.pipe(); if (!pipe) throw { code: "unavailable" }; return pipe.replaceAll("\\", "/"); };
  const entry = (id: string) => { if (!ENTRY.test(id)) throw { code: "invalid" }; };
  async function save(before: string, after: string, check?: string) {
    await mkdir(folder, { recursive: true });
    const temp = `${file}.vault-${process.pid}`;
    await writeFile(temp, after, encoding); await rename(temp, file);
    if (!check || !options.ssh) return;
    const agent = await resolvedAgent(options.ssh, file, check);
    if (agent === null || agent === pipeText()) return;
    // Another line of the config picks this server's agent, or the config no longer reads: the file goes back as it was.
    await writeFile(temp, before, encoding); await rename(temp, file);
    throw { code: agent === "broken" ? "ssh_config" : "ssh_order" };
  }
  async function keyOut(id: string) {
    const key = (await options.publicKey(id)).trim(); if (!/^ssh-[a-z0-9-]+ [A-Za-z0-9+/=]+/.test(key)) throw { code: "not_found" };
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, keyFile(id)), key + "\n", "utf8");
  }
  /** The key file goes once no block of Vault's still names it. */
  async function keyGone(config: Config, id: string) {
    if (config.vault.some(item => item.id === id.toLowerCase())) return;
    await rm(join(folder, keyFile(id)), { force: true });
  }
  /** A change that did not stay takes the key file it wrote with it, unless a block of Vault's already named it. */
  async function guarded(id: string, work: () => Promise<void>) {
    try { await work(); } catch (error) { await keyGone(readConfig(await load()), id).catch(() => undefined); throw error; }
  }
  return {
    list: (id: string) => serial(async () => { entry(id); return { hosts: hostsOf(readConfig(await load()), id) }; }),
    use: (id: string, host: string) => serial(async () => {
      entry(id); if (!NAME.test(host)) throw { code: "invalid" };
      const before = await load(), config = readConfig(before), pipe = pipeText();
      if (!hostsOf(config, id).some(item => item.name === host)) throw { code: "not_found" };
      await keyOut(id);
      // A server reaches one Vault key: another key's block for it goes.
      const others = config.vault.filter(item => item.host === host).map(item => item.id);
      const lines = without(config, item => item.host !== host);
      lines.splice(firstBlock(lines), 0, ...block(id, host, inFile(pipe)));
      await guarded(id, () => save(before, write(config, lines), host));
      for (const other of others) if (other !== id.toLowerCase()) await keyGone(readConfig(await load()), other);
      return {};
    }),
    add: (id: string, host: string, address: string, user: string) => serial(async () => {
      entry(id);
      if (!NAME.test(host)) throw { code: "ssh_host_invalid" };
      if (!ADDRESS.test(address)) throw { code: "ssh_address_invalid" };
      if (user && !USER.test(user)) throw { code: "ssh_user_invalid" };
      const before = await load(), config = readConfig(before), pipe = pipeText();
      if (hostsOf(config, id).some(item => item.name.toLowerCase() === host.toLowerCase())) throw { code: "ssh_host_taken" };
      await keyOut(id);
      const lines = [...config.lines];
      lines.splice(firstBlock(lines), 0, ...block(id, host, inFile(pipe)));
      if (lines.length && lines[lines.length - 1].trim() !== "") lines.push("");
      lines.push(`Host ${host}`, `  HostName ${address}`, ...(user ? [`  User ${user}`] : []));
      await guarded(id, () => save(before, write(config, lines), host));
      return {};
    }),
    drop: (id: string, host: string) => serial(async () => {
      entry(id); if (!NAME.test(host)) throw { code: "invalid" };
      const before = await load(), config = readConfig(before);
      if (!config.vault.some(item => item.id === id.toLowerCase() && item.host === host)) return {};
      await save(before, write(config, without(config, item => !(item.id === id.toLowerCase() && item.host === host))));
      await keyGone(readConfig(await load()), id);
      return {};
    }),
  };
}
