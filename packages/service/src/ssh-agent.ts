import { createHash, sign } from "node:crypto";
import type { Entry, VaultLogger } from "vault-core";
import type { PromptApp, PromptTicket } from "../../client/src/types.ts";
import type { Prompts } from "./prompts.ts";
import type { Vault } from "./vault.ts";

const failure = Buffer.of(5);
/** How long after the unlock-and-connect answer the same program's signing goes through without a card. */
const CONNECT_MS = 30000;
/** A server hangs up on a program that has not signed in by then (OpenSSH's own limit), so an answer that took longer reaches a connection that is already closed. */
const LATE_MS = 120000;
/** How long the program has to connect again on an answer that came late. */
const AGAIN_MS = 300000;
/** The most times one request starts when locks keep undoing it. */
const ROUNDS = 3;
function uint(n: number) { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; }
function string(value: string | Buffer) { const bytes = Buffer.from(value); return Buffer.concat([uint(bytes.length), bytes]); }
function parse(packet: Buffer) {
  let offset = 1;
  const read = () => { const size = packet.readUInt32BE(offset); offset += 4; const start = offset; offset += size; return packet.subarray(start, offset); };
  const blob = read(), data = read(), flags = packet.readUInt32BE(offset);
  if (offset + 4 !== packet.length || !blob.length) throw new Error("invalid");
  return { blob, data, flags };
}
const field = (entry: Entry, id: string) => entry.fields.find(item => item.id === id)!.value;
const publicBlob = (entry: Entry) => Buffer.from(field(entry, "publicKey").split(" ")[1], "base64");
type Serial = <T>(run: () => Promise<T>) => Promise<T>;

/** The service queue protects reads and signing, but must stay free while the person answers. */
export function sshAgent(vault: Vault, prompts: Prompts, serial: Serial, log: VaultLogger, available: () => boolean) {
  /** Programs whose one "unlock and connect" answer is still good, by path, until the time given; it ends with its first signing request, after the window, or at a lock. */
  const connects = new Map<string, number>();
  /** The one connection a late answer still owes, by program and key, until the time given. */
  const owed = new Map<string, number>();
  const locked = () => { connects.clear(); owed.clear(); };
  /** How many live requests wait on each card, by its id. */
  const sharing = new Map<string, number>();
  /** The person's answer. A lock is none, and one that came after the answer undoes it: both throw `locked`. When the last program that waits on the card goes, the card goes with it. */
  async function approved(app: PromptApp, { id }: PromptTicket, gone?: AbortSignal) {
    sharing.set(id, (sharing.get(id) ?? 0) + 1);
    try {
      while (!prompts.stopped && !gone?.aborted) {
        const { state } = await prompts.wait(app, id, undefined, gone);
        if (prompts.endedByLock(id)) throw new Error("locked");
        if (state !== "pending") return state === "done";
      }
      return false;
    } finally {
      const left = sharing.get(id)! - 1;
      if (left) sharing.set(id, left); else { sharing.delete(id); if (gone?.aborted) prompts.sshGone(id); }
    }
  }
  async function request(path: string, program: string, packet: Buffer, gone?: AbortSignal) {
    const signing = packet[0] === 13;
    if (!available() || !signing && !(packet.length === 1 && packet[0] === 11)) return failure;
    const app = { id: "ssh-" + createHash("sha256").update(path).digest("hex").slice(0, 32), name: program };
    let label = "", allowed = false;
    try {
      const ask = signing ? parse(packet) : null;
      for (let round = 1; ; round++) try {
        // A request that finds the vault shut opens one card, with no key named, that unlocks it and connects: the proof it takes is the unlock, and the program's signing that follows needs no second card.
        const asked = prompts.now(), late = () => prompts.now() - asked >= LATE_MS;
        if (!prompts.hooks.unlocked()) {
          if (!await approved(app, prompts.ssh(app, { entry: "", label: "" }), gone)) return failure;
          connects.set(path, prompts.now() + (late() ? AGAIN_MS : CONNECT_MS));
        }
        const until = connects.get(path), connected = until !== undefined && prompts.now() < until;
        if (signing || !connected) connects.delete(path);
        const { ticket } = vault.key(false);
        async function entries() {
          vault.check(ticket);
          return (await vault.rows(false)).map(row => row.entry).filter(entry => entry.kind === "ssh");
        }
        if (!ask) return await serial(async () => {
          const keys = await entries(); vault.check(ticket);
          return Buffer.concat([Buffer.of(12), uint(keys.length), ...keys.flatMap(entry => [string(publicBlob(entry)), string(entry.title)])]);
        });
        const key = await serial(async () => {
          const found = (await entries()).find(entry => publicBlob(entry).equals(ask.blob));
          if (found) return { entry: found.id, label: found.title, rsa: field(found, "type").startsWith("RSA ") };
        });
        if (!key) return failure;
        label = key.label;
        if (key.rsa ? ask.flags !== 2 && ask.flags !== 4 : ask.flags !== 0) return failure;
        vault.check(ticket);
        // An answer covers this connection and those that wait on the same card; the next one asks again, unless a choice in advance answers it or this answer came too late to be of use.
        const grant = JSON.stringify([path, key.entry, ask.blob.toString("base64")]), again = owed.get(grant); owed.delete(grant);
        if (!connected && !(again !== undefined && prompts.now() < again) && !await approved(app, prompts.ssh(app, { entry: key.entry, label }), gone)) return failure;
        vault.check(ticket); if (late()) owed.set(grant, prompts.now() + AGAIN_MS);
        return await serial(async () => {
          // Re-read after the prompt so a deleted, renamed or replaced key cannot use an earlier answer.
          const entry = (await entries()).find(entry => entry.id === key.entry && entry.title === label && publicBlob(entry).equals(ask.blob));
          if (!entry || !available()) return failure;
          vault.check(ticket);
          const hash = ask.flags === 2 ? "256" : "512", algorithm = key.rsa ? "rsa-sha2-" + hash : "ssh-ed25519";
          const bytes = sign(key.rsa ? "sha" + hash : null, ask.data, field(entry, "privateKey"));
          vault.check(ticket); allowed = true;
          return Buffer.concat([Buffer.of(14), string(Buffer.concat([string(algorithm), string(bytes)]))]);
        });
      } catch (error) {
        // A lock landed somewhere on the way: the request starts again, as one that finds the vault shut, with no key and no answer from before.
        if (!(error instanceof Error && error.message === "locked") || round >= ROUNDS || prompts.stopped || gone?.aborted || !available()) throw error;
      }
    } catch { return failure; }
    finally {
      if (signing) try { log("ssh_sign", { program, label, outcome: allowed ? "allowed" : "denied" }); }
      catch { vault.memory.lock(); return failure; }
    }
  }
  return { request, locked };
}
