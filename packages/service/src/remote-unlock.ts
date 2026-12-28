// Unlocking a locked Vault from a paired phone. It is the only part of phone approval that works while the vault is locked, and only while a request waits: it asks the
// phones that may unlock, checks an answer's passkey assertion and share, and opens the vault with the key that share unwraps. The master password is never involved.
// What it needs while locked is in remote-unlock.json, which holds no share, vault key, pairing secret or main envelope key.
import { randomBytes, randomUUID } from "node:crypto";
import type { JsonWebKey } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { decryptJson } from "vault-core";
import type { Prompt } from "../../client/src/types.ts";
import { atomicJson, readCapped } from "../../client/src/files.ts";
import { ServiceError } from "./errors.ts";
import { dpapi } from "./hello.ts";
import { missingPath } from "./local-path.ts";
import * as approvals from "./approvals.ts";
import type { Deps } from "./approvals.ts";
import { UNLOCK_CHALLENGE_PREFIX } from "./protocol/labels.js";
import { b64u, sha256, unb64u, utf8 } from "./protocol/b64u.js";
import { deriveKeys, sealUnlock, unsealUnlock } from "./protocol/envelope.js";
import { ephemeral, importUnlockKey, openBox, unlockKeyBytes, unwrapKey } from "./protocol/unlock.js";
import { sendPush } from "./push.ts";
import type { PushTarget } from "./push.ts";
import type { RelayLink, RelaySlot } from "./remote-relay.ts";
import { checkApproval, cut, describe, isLocked, REMOTE_LIMITS, REMOTE_ORIGIN } from "./remote.ts";
import type { Msg, Phone } from "./remote.ts";

/** The largest piece DPAPI takes through the helper; a longer file is protected in several. */
const PIECE = 15000;
type Wrap = { salt: string; iv: string; ct: string };
export type UnlockRow = { id: string; pairId: string; token: string; u: string; credentialId: string; jwk: JsonWebKey; name: string; push?: PushTarget; wrap: Wrap };
/** `envelope` is the version of the store's envelope the wraps hold for. */
export type UnlockData = { envelope: number; phones: UnlockRow[] };
/** What names a phone in the sealed store. */
export type UnlockClaim = { id: string; pairId: string; credentialId: string; jwk: JsonWebKey };

const object = (value: unknown): value is Msg => !!value && typeof value === "object" && !Array.isArray(value);
const validRow = (row: unknown) => object(row) && ["id", "pairId", "token", "u", "credentialId", "name"].every(key => typeof row[key] === "string") && object(row.jwk)
  && object(row.wrap) && ["salt", "iv", "ct"].every(key => typeof (row.wrap as Msg)[key] === "string");

/** The rows of the phones that may unlock: each keeps the wrap it had, and `granted` is the one just made. A phone without a wrap has no row. */
export async function unlockRows(phones: Phone[], kept: UnlockRow[], granted?: { id: string; wrap: Wrap }): Promise<UnlockRow[]> {
  const rows: UnlockRow[] = [];
  for (const phone of phones) {
    const wrap = granted?.id === phone.id ? granted.wrap : kept.find(row => row.id === phone.id && row.pairId === phone.pairId && row.credentialId === phone.credentialId)?.wrap;
    if (!wrap) continue;
    const S = unb64u(phone.secret);
    try { rows.push({ id: phone.id, pairId: phone.pairId, token: (await deriveKeys(S)).accessToken, u: b64u(await unlockKeyBytes(S)), credentialId: phone.credentialId, jwk: phone.jwk, name: phone.name, ...phone.push ? { push: phone.push } : {}, wrap }); }
    finally { S.fill(0); }
  }
  return rows;
}

/** remote-unlock.json: `{ version: 1, data }`, where data is protected with DPAPI on Windows and is the plain JSON elsewhere. It exists only while some phone unlocks. */
export class UnlockFile {
  private home: string; private file: string; private seen: { text: string; data: UnlockData } | null = null;
  constructor(home: string) { this.home = home; this.file = join(home, "remote-unlock.json"); }
  async exists() { try { return (await stat(this.file)).isFile(); } catch { return false; } }
  /** Null when there is no file; one that cannot be read or opened is an error, never an empty list. */
  async read(): Promise<UnlockData | null> {
    let text: string;
    try { text = await readCapped(this.file, 1024 * 1024); } catch (error) { if (missingPath(error)) return null; throw new ServiceError("unavailable", 503); }
    if (this.seen?.text === text) return this.seen.data;
    try {
      const file = JSON.parse(text) as { version: number; data: string }; if (file?.version !== 1 || typeof file.data !== "string") throw new Error("version");
      const data = JSON.parse(await this.open(file.data)) as UnlockData;
      if (!Number.isSafeInteger(data?.envelope) || !Array.isArray(data.phones) || !data.phones.every(validRow)) throw new Error("phones");
      this.seen = { text, data }; return data;
    } catch { throw new ServiceError("unavailable", 503); }
  }
  /** Written only when the content changed; null removes it. */
  async write(data: UnlockData | null) {
    if (!data) { this.seen = null; await rm(this.file, { force: true }); return; }
    const plain = JSON.stringify(data), current = await this.read().catch(() => null);
    if (current && JSON.stringify(current) === plain) return;
    const file = { version: 1, data: await this.protect(plain) };
    await atomicJson(this.file, file); this.seen = { text: JSON.stringify(file), data: JSON.parse(plain) as UnlockData };
  }
  private async protect(plain: string) {
    if (process.platform !== "win32") return plain;
    const bytes = Buffer.from(plain, "utf8"), pieces: string[] = [];
    try { for (let at = 0; at < bytes.length; at += PIECE) pieces.push(Buffer.from(await dpapi(bytes.subarray(at, at + PIECE), false, { home: this.home })).toString("base64")); }
    finally { bytes.fill(0); }
    return pieces.join(".");
  }
  private async open(data: string) {
    if (process.platform !== "win32") return data;
    const pieces: Uint8Array[] = [];
    try { for (const piece of data.split(".")) pieces.push(await dpapi(Buffer.from(piece, "base64"), true, { home: this.home })); return Buffer.concat(pieces).toString("utf8"); }
    finally { for (const piece of pieces) piece.fill(0); }
  }
}

/**
 * What else than an unlock waits behind the unlock request, so whoever holds the phone knows what Reject turns down: its kind and title, and the project, key, file or site it names.
 * It says no more than the computer's own card shows while Vault is locked, and never a value.
 */
export function waiting(prompt: Prompt, computer: string): { waits: string; action: string; what?: string; passkey?: string } | null {
  const summary = prompt.summary as Msg, named = (value: unknown) => { const what = cut(value, 200); return what ? { what } : {}; };
  switch (prompt.kind) {
    case "unlock": case "pick": return null;
    case "ssh": return { waits: "ssh", action: "SSH", ...named(summary.label) };
    case "entryask": return { waits: "ask", action: "Enter details", ...named(summary.name) };
    case "passkeycreate": case "passkeyget": return { waits: "passkey", action: "Use a passkey", ...named(summary.rpId), passkey: prompt.kind === "passkeycreate" ? "create" : "signin" };
    default: { const shown = describe(prompt, computer)!; return { waits: shown.kind, action: shown.action, ...named(summary.project ?? summary.label ?? summary.name) }; }
  }
}

/** The one unlock request open on the phones, for the oldest prompt that waits. */
type Ask = { id: string; prompt: string; connect: boolean; reqJson: string; expiresAt: number; privateKey: CryptoKey; sent: Set<string>; pushed: Set<string> };
export type UnlockDeps = Deps & {
  file: UnlockFile; link: RelayLink; origin: string; rpIdHash: Buffer; computer: string; pollMs: number; pushOrigins: readonly string[];
  now: () => number; log: (event: string, fields?: Record<string, unknown>) => void; debug: (event: string, fields?: Record<string, unknown>) => void;
  unlocked: () => boolean; erasing: () => boolean; unlockedByPhone: () => void; serial: <T>(run: () => Promise<T>) => Promise<T>;
  /** Keeps what only the main key opens until the vault is open. */
  hold: (phone: string, envelope: unknown) => void;
  /** Checks, with the candidate key, that the sealed phones still give this phone the permission, and keeps its counter. Null when it holds. */
  proven: (key: CryptoKey, claim: UnlockClaim, counter: number) => Promise<string | null>;
};

export class RemoteUnlock {
  private d: UnlockDeps; private timer: NodeJS.Timeout | null = null; private running = false; private woken = false; private errors = 0;
  private ask: Ask | null = null; private rows: UnlockRow[] = []; private keys = new Map<string, CryptoKey>(); private pushedAt = new Map<string, number>();
  constructor(deps: UnlockDeps) { this.d = deps; }
  private wanted() { return !this.d.unlocked() && !this.d.erasing() && (this.ask !== null || this.d.prompts.pending(true).length > 0); }
  /** A request was announced, or a lock left some waiting. Nothing happens, and nothing reaches the relay, unless one waits in a locked vault. */
  wake() { this.woken = true; this.errors = 0; if (!this.timer && !this.running && this.wanted()) this.arm(0); }
  private arm(delay: number) { if (this.timer) clearTimeout(this.timer); this.timer = setTimeout(() => { this.timer = null; void this.cycle(); }, delay); this.timer.unref(); }
  /** A round in flight is cut. While Vault erases or ends, nothing starts another. */
  stop() { this.d.link.cut(); if (this.timer) clearTimeout(this.timer); this.timer = null; this.forget(); this.woken = false; }
  private forget() { this.ask = null; this.rows = []; this.keys.clear(); }
  /** The vault opened by another way: the phones that were asked hear that the request is over. */
  opened() {
    const ask = this.ask, rows = this.rows; if (this.timer) clearTimeout(this.timer); this.timer = null; this.woken = false; this.forget();
    if (ask) void this.others(ask, rows, null, "approved").catch(() => undefined);
  }
  private async cycle() {
    if (this.running) return; this.running = true; this.woken = false;
    let again = false, failed = false;
    try { again = await this.tick(); } catch { failed = true; again = this.wanted(); }
    this.running = false; this.errors = failed ? this.errors + 1 : 0;
    if (again || this.woken && this.wanted()) this.arm(failed ? Math.min(REMOTE_LIMITS.backoffMs, this.d.pollMs * 2 ** Math.min(this.errors, 10)) : this.d.pollMs);
  }
  /** One round: end a request whose prompt is gone, open one for the oldest prompt, send it and read the answers. Whether another round is due. */
  private async tick(): Promise<boolean> {
    if (this.d.unlocked() || this.d.erasing()) return false;
    const rows = (await this.d.file.read())?.phones ?? [];
    if (this.d.unlocked() || this.d.erasing()) return false;
    const pending = this.d.prompts.pending(true);
    if (this.ask && !pending.some(prompt => prompt.id === this.ask!.prompt)) {
      const ask = this.ask; this.ask = null;
      await this.others(ask, this.rows, null, this.d.now() >= ask.expiresAt ? "expired" : "replay");
    }
    this.rows = rows;
    if (!rows.length) { this.forget(); return false; }
    if (!this.ask && pending.length) this.ask = await this.request(pending[0]);
    if (!this.ask) return false;
    let trouble: unknown = null;
    for (const row of rows) {
      const ask: Ask | null = this.ask; if (!ask || this.d.unlocked() || this.d.erasing()) break;
      // A slot the relay no longer knows is the phone's own to lose; the list of phones is kept once the vault opens.
      try {
        if (!ask.sent.has(row.id)) { await this.send(row, { type: "request", req: ask.reqJson }); ask.sent.add(row.id); }
        this.notify(row, ask);
        for (const envelope of await this.d.link.receive(this.slot(row))) await this.take(row, envelope);
      } catch (error) { if (!(error as { gone?: boolean }).gone) trouble ??= error; }
    }
    if (trouble) throw trouble;
    return this.wanted();
  }
  private async request(prompt: Prompt): Promise<Ask> {
    const id = randomUUID(), pair = await ephemeral(), app = prompt.app.name, expiresAt = Date.parse(prompt.expiresAt), connect = prompt.kind === "ssh" && !prompt.summary.entry;
    const reason = prompt.kind === "unlock" ? prompt.summary.reason : null, waits = waiting(prompt, this.d.computer);
    const detail = cut([app, reason ?? (waits ? waits.what ?? waits.action : null)].filter(Boolean).join(" · "), 200);
    const reqJson = JSON.stringify({ id, kind: "unlock", action: "Unlock Vault", detail, fields: { app, ...reason ? { reason } : {}, ...waits ?? {}, computer: this.d.computer, epk: pair.publicKey }, createdAt: Date.parse(prompt.createdAt), expiresAt, nonce: b64u(randomBytes(16)) });
    return { id, prompt: prompt.id, connect, reqJson, expiresAt, privateKey: pair.privateKey, sent: new Set(), pushed: new Set() };
  }
  private slot(row: UnlockRow): RelaySlot { return { pairId: row.pairId, token: row.token }; }
  private async unlockKey(row: UnlockRow) {
    let key = this.keys.get(row.u); if (!key) { key = await importUnlockKey(unb64u(row.u)); this.keys.set(row.u, key); }
    return key;
  }
  private async send(row: UnlockRow, message: Msg) { await this.d.link.send(this.slot(row), "phone", await sealUnlock({ pairId: row.pairId, unlockKey: await this.unlockKey(row) }, "phone", message)); }
  private reply(row: UnlockRow, id: string | null, status: string, reason?: string, ended?: "approved" | "rejected") { return this.send(row, { type: "result", id, status, ...reason ? { reason } : {}, ...ended ? { ended } : {} }).catch(() => undefined); }
  /** Tells the phones that were asked how the request ended, but not the one that ended it. */
  private async others(ask: Ask, rows: UnlockRow[], except: string | null, outcome: "approved" | "rejected" | "replay" | "expired") {
    const ended = outcome === "approved" || outcome === "rejected" ? outcome : undefined;
    for (const row of rows) if (row.id !== except && ask.sent.has(row.id)) await this.reply(row, ask.id, "rejected", ended ? "replay" : outcome, ended);
  }
  /** The push of a new request: it names this computer and nothing of the request. */
  private notify(row: UnlockRow, ask: Ask) {
    const now = this.d.now();
    if (!row.push || ask.pushed.has(row.id) || now - (this.pushedAt.get(row.id) ?? -Infinity) < REMOTE_LIMITS.burstMs) return;
    ask.pushed.add(row.id); this.pushedAt.set(row.id, now);
    void sha256(utf8(row.pairId)).then(hash => sendPush(row.push!, { v: 1, computer: this.d.computer, pair: row.pairId }, { subject: REMOTE_ORIGIN, ttl: (ask.expiresAt - now) / 1000, topic: b64u(hash).slice(0, 32), now, allowed: this.d.pushOrigins, signal: this.d.link.signal }))
      .then(status => { if (status < 200 || status >= 300) this.d.debug("remote_push", { reason: String(status) }); })
      .catch(() => this.d.debug("remote_push", { reason: "failed" }));
  }
  private async take(row: UnlockRow, envelope: unknown) {
    let message: unknown;
    try { message = await unsealUnlock({ pairId: row.pairId, unlockKey: await this.unlockKey(row) }, "vault", envelope); }
    catch { if (object(envelope) && envelope.v === 1 && typeof envelope.iv === "string" && typeof envelope.ct === "string") this.d.hold(row.id, envelope); return; }
    if (!object(message)) return;
    if (message.type === "unlock") await this.answer(row, message);
    else if (message.type === "deny") await this.deny(row, message);
  }
  private async answer(row: UnlockRow, message: Msg) {
    const id = typeof message.id === "string" ? message.id : null, ask = this.ask, rows = this.rows;
    const refuse = async (reason: string) => { await this.reply(row, id, "rejected", reason); this.d.log("remote_unlock", { actor: "remote", outcome: reason }); };
    if (!ask || ask.id !== id) return refuse("replay");
    if (this.d.now() >= ask.expiresAt) return refuse("expired");
    let refused: string | null;
    try { refused = await this.d.serial(() => this.open(ask, row, message)); }
    catch (error) { refused = isLocked(error) ? "locked" : "failed"; }
    if (refused) return refuse(refused);
    this.d.log("remote_unlock", { actor: "remote", outcome: "allowed" });
    await this.reply(row, ask.id, "accepted"); await this.others(ask, rows, row.id, "approved");
  }
  /** Runs in the service's queue. Null once the vault is open; otherwise why not, and nothing has changed. */
  private async open(ask: Ask, row: UnlockRow, message: Msg): Promise<string | null> {
    if (this.d.unlocked() || this.ask !== ask) return "replay";
    if (this.d.erasing()) return "locked";
    const ended = () => this.ask !== ask || !this.d.prompts.pending(true).some(prompt => prompt.id === ask.prompt) ? this.d.now() >= ask.expiresAt ? "expired" : "replay" : null;
    let over = ended(); if (over) return over;
    const memory = this.d.vault.memory;
    // A vault whose idle time ran out is locked for good before it opens again, so nothing read under the old key is taken for the new one's.
    if (memory.expired()) memory.lock();
    const ticket = memory.ticket();
    const data = await this.d.file.read(), current = data?.phones.find(item => item.id === row.id && item.pairId === row.pairId && item.credentialId === row.credentialId);
    if (!data || !current) return "phone";
    // The counter is checked below, against the sealed record.
    const checked = checkApproval(message, { reqJson: UNLOCK_CHALLENGE_PREFIX + ask.reqJson }, { credentialId: current.credentialId, jwk: current.jwk, signCount: 0 } as Phone, this.d.origin, this.d.rpIdHash);
    if ("reason" in checked) return checked.reason;
    let share: Uint8Array | null = null, bytes: Uint8Array | null = null;
    try {
      try { share = await openBox(ask.privateKey, ask.reqJson, message); } catch { return "box"; }
      try { bytes = await unwrapKey(share, current.pairId, current.credentialId, current.wrap); } catch { return "share"; }
      if (bytes.length !== 32 || (await this.d.vault.store.envelope()).version !== data.envelope) return "stale";
      const key = await crypto.subtle.importKey("raw", bytes as Uint8Array<ArrayBuffer>, "AES-GCM", false, ["encrypt", "decrypt"]);
      // The key is this vault's only when it opens what the vault holds: a key and its sealed phones put here by somebody else open nothing.
      try { for (const entry of await this.d.vault.store.entries()) await decryptJson(key, entry.sealed, `entry:${entry.id}`); } catch { return "stale"; }
      let kept: string | null; try { kept = await this.d.proven(key, current, checked.signCount); } catch { return "phone"; }
      if (kept) return kept;
      if (this.d.erasing()) return "locked";
      over = ended(); if (over) return over;
      // The request is taken before the vault opens, so what opening does never answers it a second time.
      this.ask = null;
      if (!memory.open(key, ticket)) { this.ask = ask; return "locked"; }
    } finally { share?.fill(0); bytes?.fill(0); }
    // The card that unlocks and connects was what this answer was for: it is granted, so one answer connects. Anything else reaches the phone as its own request.
    if (ask.connect) await approvals.approveSsh(this.d, ask.prompt, approvals.noProof).catch(() => undefined);
    this.d.unlockedByPhone();
    return null;
  }
  private async deny(row: UnlockRow, message: Msg) {
    const id = typeof message.id === "string" ? message.id : null, ask = this.ask, rows = this.rows;
    if (!ask || ask.id !== id) return this.reply(row, id, "rejected", "replay");
    if (this.d.now() >= ask.expiresAt) return this.reply(row, id, "rejected", "expired");
    try { await this.d.serial(async () => { if (this.ask !== ask) throw new ServiceError("not_pending", 409); this.d.prompts.dismiss(ask.prompt); this.ask = null; }); }
    catch { return this.reply(row, id, "rejected", "replay"); }
    this.d.log("prompt_dismiss", { actor: "remote", source: "remote", outcome: "allowed", requestId: ask.prompt });
    await this.reply(row, ask.id, "denied"); await this.others(ask, rows, row.id, "rejected");
    // A phone shown that request before the lock drops its card too: the lock ended what would have told it.
    for (const phone of rows) await this.reply(phone, ask.prompt, "rejected", "replay", "rejected");
  }
}
