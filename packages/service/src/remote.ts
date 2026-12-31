// Phone approval. Vault pairs with the phone app (a QR or a 12-character code) and mirrors the requests that wait for a person to it, end-to-end encrypted
// through a dumb relay that only holds messages. The phone's passkey (user verification required) is the proof: the Vault checks every assertion itself.
// Wire contract: remote/SPEC (labels in ./protocol/labels.js). Nothing here is reachable while the vault is locked (opening a locked vault from a phone is remote-unlock.ts), and nothing here counts as activity.
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import type { JsonWebKey } from "node:crypto";
import { appendFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { decryptJson, encryptJson, VaultError } from "vault-core";
import type { Sealed } from "vault-core";
import type { AppView, Prompt, RemotePairStart, RemotePairWait, RemotePhone } from "../../client/src/types.ts";
import { atomicJson } from "../../client/src/files.ts";
import { readCapped } from "../../client/src/files.ts";
import { isPromptId, isReason } from "../../client/src/prompts.ts";
import { ServiceError } from "./errors.ts";
import { missingPath } from "./local-path.ts";
import { decode, decodeFirst } from "./cbor.ts";
import * as approvals from "./approvals.ts";
import type { Deps } from "./approvals.ts";
import { allowText, choiceOf } from "./advance.ts";
import type { Advance, Automatic, Choice, Subject } from "./advance.ts";
import { BATCH_CHALLENGE_PREFIX, PAIR_CHALLENGE_PREFIX } from "./protocol/labels.js";
import { b64u, sha256, unb64u, utf8 } from "./protocol/b64u.js";
import { deriveKeys, seal, unseal } from "./protocol/envelope.js";
import { unwrapKey, wrapKey } from "./protocol/unlock.js";
import { RelayLink } from "./remote-relay.ts";
import type { RelaySlot } from "./remote-relay.ts";
import { RemoteUnlock, UnlockFile, unlockRows } from "./remote-unlock.ts";
import type { UnlockClaim, UnlockData, UnlockRow } from "./remote-unlock.ts";
import { CODE_TTL_MS, formatCode, generateCode, slotIdentity, splitCode } from "./protocol/code.js";
import * as spake2 from "./protocol/spake2.js";
import { pushTarget, sendPush } from "./push.ts";
import type { PushTarget } from "./push.ts";

export const REMOTE_ORIGIN = "https://vault.txmska.com";
/** `message` is the relay's body limit in UTF-8 bytes; `mirrors` caps the requests open on the phones and `history` the decided ones kept for replies; `response` caps one relay answer. */
export const REMOTE_LIMITS = { phones: 5, held: 50, recv: 20, message: 16384, mirrors: 200, history: 200, name: 40, backoffMs: 30000, response: 512 * 1024, burstMs: 10000 };
/** The relay drops a message after 10 minutes, so a request that still waits is sent again to each phone before that. */
export const RESEND_MS = 8 * 60 * 1000;
/** How far the clock may be found earlier than at the last check before a phone's confirmation is dropped. */
const CLOCK_SLACK_MS = 5000;
/** Cosmic passkeys use this RP ID: the phone app's RP ID is never it nor one of its parents, so the two credential sets stay apart. */
const COSMIC_RP_ID = "txmska.com";
export type RemoteOptions = { origin?: string; pollMs?: number; pingMs?: number; fetch?: typeof fetch; computer?: string; /** Extra origins a push may go to (tests); the shipped service has none. */ pushOrigins?: readonly string[]; debug?: (event: string, fields?: Record<string, unknown>) => void };
export type Msg = Record<string, unknown>;
type Hash = Buffer;
/** `share` is the phone's half of unlocking (b64u, sent by the phone) and `unlocks` the permission to unlock Vault with it. */
export type Phone = { id: string; pairId: string; secret: string; credentialId: string; jwk: JsonWebKey; signCount: number; name: string; pairedAt: number; lastSeen: number; push?: PushTarget; pushAt?: number; share?: string; unlocks?: true; family?: "phone" | "tablet" };
/** What the device is, for its glyph: set when it pairs, so a rename never changes it. One paired before is a phone, except one still named iPad. */
const familyOf = (phone: Phone) => phone.family ?? (phone.name === "iPad" ? "tablet" as const : "phone" as const);
/** The keys of one relay slot: its id, access token and, for an encrypted slot, the AES key. */
type Slot = RelaySlot & { enc?: CryptoKey };
type Pairing = {
  id: string; link: string; code: string; expiresAt: number; state: RemotePairWait["state"]; phone?: string;
  qr: Slot & { S: Uint8Array }; main?: Slot & { S: Uint8Array };
  code_: { slot: Slot; password: string; phase: "wait" | "pake" | "done"; session?: Awaited<ReturnType<typeof spake2.start>>; finished?: Awaited<ReturnType<typeof spake2.finish>> } | null;
};
/** `local`: the request does not fit in one relay message whole, so it stays on the computer and no phone is shown it. */
type MirrorStatus = "pending" | "deciding" | "accepted" | "denied" | "ended" | "local";
  type Mirror = { id: string; reqJson: string; nonce: string; promptKind: Prompt["kind"]; /** The ssh card that names no key. */ connect?: true; choice?: string; expiresAt: number; status: MirrorStatus; /** When each phone was last sent it. */ sent: Map<string, number>; /** When a phone first had it. */ shownAt?: number };
/** While a request a phone was just shown waits, the relay is asked this often, so the answer is not left lying there; after that, as usual. */
export const FAST_POLL = { everyMs: 500, forMs: 60000 };
export type Described = { kind: string; action: string; detail: string; fields: Record<string, unknown>; choice?: string };
const sha = (x: Uint8Array | string) => createHash("sha256").update(x).digest();
const iso = (time: number) => new Date(time).toISOString();
export const cut = (value: unknown, max: number) => { const s = typeof value === "string" ? value : ""; return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
const whole = (value: unknown) => typeof value === "string" ? value : "";
const object = (value: unknown): value is Msg => !!value && typeof value === "object" && !Array.isArray(value);
const word = (argument: string) => /[\s"]/.test(argument) || !argument ? `"${argument.replace(/"/g, '\\"')}"` : argument;
export const isLocked = (error: unknown) => error instanceof Error && (error.message === "locked" || (error as { code?: string }).code === "locked");
const codeOf = (error: unknown) => error instanceof ServiceError ? error.code : undefined;
const isGone = (error: unknown) => (error as { gone?: boolean } | null)?.gone === true;
const lockedError = () => new ServiceError("locked", 423);
const unlockState = (phone: Phone) => phone.unlocks && phone.share ? "on" as const : phone.share ? "ready" as const : "off" as const;
const isShare = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
/** What one "Approve all" assertion may answer on a phone. */
const BATCH_KINDS = new Set<Prompt["kind"]>(["run", "key", "ssh", "permission", "signcreate", "sign", "app"]);

/** The phone app's origin and RP ID. Https, except on this computer for tests; never Cosmic's RP ID nor a parent of it. */
export function remoteOrigin(value: string) {
  let url: URL; try { url = new URL(value); } catch { throw new ServiceError("invalid"); }
  const host = url.hostname, local = host === "localhost" || host === "127.0.0.1";
  if (url.username || url.password || !host || host.endsWith(".")) throw new ServiceError("invalid");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new ServiceError("invalid");
  if (host === COSMIC_RP_ID || COSMIC_RP_ID.endsWith(`.${host}`)) throw new ServiceError("invalid");
  return { origin: url.origin, rpId: host };
}

/**
 * What the phone shows for a prompt, or null when the prompt stays on the computer (unlock, pick and entryask need typing or choosing there).
 * Every field is sent whole: the phone signs this text, so nothing it signs is shortened. Only `detail`, a summary line that repeats the fields, is cut.
 * Passkeys stay on the computer when there is something to choose there:
 * - passkeycreate with two or more logins that could hold the passkey;
 * - passkeycreate whose one login already holds a passkey for the account (saving would replace it);
 * - passkeyget with no account or with two or more accounts to sign in with.
 * A passkey says whether it is created or used to sign in (`passkey`), so the phone never reads that from the title.
 */
export function describe(prompt: Prompt, computer: string): Described | null {
  const app = prompt.app.name;
  switch (prompt.kind) {
    case "run": {
      const commands = prompt.summary.commands, count = commands.length;
      return { kind: "run", action: `Run ${count} command${count === 1 ? "" : "s"}`, detail: cut(`${app} · ${prompt.summary.project}`, 200), fields: { agent: whole(app), project: whole(prompt.summary.project), folder: whole(prompt.summary.cwd), commands: commands.map(argv => argv.map(word).join(" ")), computer } };
    }
    // The card that unlocks and connects names no key, so it has no target: a phone is shown it once the vault is open.
    case "ssh": return { kind: "ssh", action: "SSH", detail: cut(prompt.summary.entry ? `${app} · ${prompt.summary.label}` : app, 200), fields: { ...prompt.summary.entry ? { target: whole(prompt.summary.label) } : {}, app: whole(app), computer } };
    case "key": return { kind: "key", action: "Use an API key", detail: cut(`${app} · ${prompt.summary.label}`, 200), fields: { caller: whole(app), key: whole(prompt.summary.label), app: whole(app), computer } };
    case "permission": return { kind: "perm", action: "Import passwords", detail: cut(app, 200), fields: { app: whole(app), computer } };
    case "app": return { kind: "app", action: `Allow ${app}`, detail: cut(app, 200), fields: { app: whole(app), reads: prompt.summary.reads, computer } };
    case "signcreate": return { kind: "mk", action: "Create signing key", detail: cut(`${app} · ${prompt.summary.name}`, 200), fields: { caller: whole(app), label: whole(prompt.summary.name), computer } };
    case "sign": return { kind: "sign", action: "Sign file", detail: cut(`${app} · ${prompt.summary.name}`, 200), fields: { caller: whole(app), key: whole(prompt.summary.name), label: whole(prompt.summary.label), sha256: whole(prompt.summary.digest), computer } };
    case "passkeycreate": {
      // A phone can answer only when there is nothing to choose: a new login, or the one login that holds no passkey for the account yet.
      const targets = prompt.summary.targets, choice = !targets.length ? "new" : targets.length === 1 && !targets[0].replaces ? targets[0].entry : null;
      return choice === null ? null : { kind: "passkey", action: "Use a passkey", detail: cut(`${prompt.summary.rpName || prompt.summary.rpId} · ${prompt.summary.userName}`, 200), fields: { site: whole(prompt.summary.rpId), account: whole(prompt.summary.userName), passkey: "create", computer }, choice };
    }
    case "passkeyget": {
      const accounts = prompt.summary.accounts; if (accounts.length !== 1) return null;
      const account = whole(accounts[0].userName || accounts[0].displayName || accounts[0].title);
      return { kind: "passkey", action: "Use a passkey", detail: cut(`${prompt.summary.rpId} · ${account}`, 200), fields: { site: whole(prompt.summary.rpId), account, passkey: "signin", computer }, choice: accounts[0].credentialId };
    }
    default: return null;
  }
}

/** The checks of a registration, in the order of the contract. Returns the credential to keep, or the reason it was refused. */
export function checkRegistration(message: Msg, pairId: string, origin: string, rpIdHash: Hash): { credentialId: string; jwk: JsonWebKey; signCount: number } | { reason: string } {
  let clientData: Msg;
  try { const parsed = JSON.parse(Buffer.from(unb64u(String(message.clientDataJSON)))?.toString("utf8")); if (!object(parsed)) throw new Error("client-data"); clientData = parsed; } catch { return { reason: "client-data" }; }
  const challenge = b64u(sha(utf8(PAIR_CHALLENGE_PREFIX + pairId)));
  if (clientData.type !== "webauthn.create" || clientData.challenge !== challenge || clientData.origin !== origin) return { reason: "client-data" };
  let authData: Buffer;
  try { const attestation = decode(unb64u(String(message.attestationObject))); const value = attestation instanceof Map ? attestation.get("authData") : null; if (!Buffer.isBuffer(value)) throw new Error("attestation"); authData = value; } catch { return { reason: "attestation" }; }
  if (authData.length < 37 || !authData.subarray(0, 32).equals(rpIdHash)) return { reason: "auth-data" };
  const flags = authData[32];
  if (!(flags & 0x01) || !(flags & 0x04) || !(flags & 0x40)) return { reason: "auth-data" };
  const signCount = authData.readUInt32BE(33);
  let credential: Buffer, cose: unknown;
  try {
    if (authData.length < 55) throw new Error("short");
    const length = authData.readUInt16BE(53); if (authData.length < 55 + length) throw new Error("short");
    credential = authData.subarray(55, 55 + length);
    const { value, end } = decodeFirst(authData, 55 + length);
    if (!(flags & 0x80) && end !== authData.length) throw new Error("trailing");
    cose = value;
  } catch { return { reason: "attestation" }; }
  if (typeof message.credentialId !== "string" || !credential.length || b64u(credential) !== message.credentialId) return { reason: "credential" };
  try {
    if (!(cose instanceof Map) || cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1) throw new Error("cose");
    const x = cose.get(-2), y = cose.get(-3);
    if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) throw new Error("cose");
    const jwk = { kty: "EC", crv: "P-256", x: b64u(x), y: b64u(y) }; createPublicKey({ key: jwk, format: "jwk" });
    return { credentialId: message.credentialId, jwk, signCount };
  } catch { return { reason: "key" }; }
}

/** The checks of an approval, after the request is known to be pending: credential, client data, authenticator data, signature, counter. Null when it holds. */
export function checkApproval(message: Msg, mirror: Pick<Mirror, "reqJson">, phone: Phone, origin: string, rpIdHash: Hash): { reason: string } | { signCount: number } {
  if (typeof message.credentialId !== "string" || message.credentialId !== phone.credentialId) return { reason: "credential" };
  let clientBytes: Buffer, clientData: Msg;
  try { clientBytes = Buffer.from(unb64u(String(message.clientDataJSON))); const parsed = JSON.parse(clientBytes.toString("utf8")); if (!object(parsed)) throw new Error("client-data"); clientData = parsed; } catch { return { reason: "client-data" }; }
  if (clientData.type !== "webauthn.get" || clientData.challenge !== b64u(sha(utf8(mirror.reqJson))) || clientData.origin !== origin || clientData.crossOrigin === true) return { reason: "client-data" };
  let authData: Buffer;
  try { authData = Buffer.from(unb64u(String(message.authenticatorData))); } catch { return { reason: "auth-data" }; }
  if (authData.length < 37 || !authData.subarray(0, 32).equals(rpIdHash) || !(authData[32] & 0x01) || !(authData[32] & 0x04)) return { reason: "auth-data" };
  let good = false;
  try { good = verify("sha256", Buffer.concat([authData, sha(clientBytes)]), { key: createPublicKey({ key: phone.jwk, format: "jwk" }), dsaEncoding: "der" }, Buffer.from(unb64u(String(message.signature)))); } catch { good = false; }
  if (!good) return { reason: "signature" };
  const counter = authData.readUInt32BE(33);
  if (counter !== 0 && phone.signCount !== 0 && counter <= phone.signCount) return { reason: "counter" };
  return { signCount: counter };
}

const validPhone = (phone: unknown): phone is Phone => object(phone) && ["id", "pairId", "secret", "credentialId", "name"].every(key => typeof phone[key] === "string") && object(phone.jwk)
  && ["signCount", "pairedAt", "lastSeen"].every(key => Number.isSafeInteger(phone[key]))
  && (phone.family === undefined || phone.family === "phone" || phone.family === "tablet")
  && (phone.share === undefined || isShare(phone.share)) && (phone.unlocks === undefined || phone.unlocks === true)
  && (phone.push === undefined || object(phone.push) && ["endpoint", "p256dh", "auth"].every(key => typeof (phone.push as Msg)[key] === "string") && object(phone.push.key));

/** What the poller needs from the service; `serial` is the service's own queue, the one its routes run in. */
export type RemoteDeps = Deps & { home: string; now: () => number; log: (event: string, fields?: Record<string, unknown>) => void; unlocked: () => boolean; serial: <T>(run: () => Promise<T>) => Promise<T>;
  /** An erase is under way or the service is ending, and nothing unlocks. `unlockedByPhone` is told after a phone opened the vault. */
  erasing: () => boolean; unlockedByPhone: () => void;
  /** How long a phone's confirmation lasts: 0 is none, null until Vault locks. */
  standingMs: () => number | null;
  /** Open to view: false while Vault is locked or closed to view, when a phone may unlock it. */
  viewable: () => boolean;
  /** What is approved in advance, and the duration of "everything" a request offers. */
  advance: () => Advance; allowMinutes: () => number };
export class Remote {
  private d: RemoteDeps;
  readonly origin: string; readonly rpId: string; readonly rpIdHash: Hash;
  private link: RelayLink; readonly pollMs: number; private pingMs: number; readonly computer: string; private debug: (event: string, fields?: Record<string, unknown>) => void;
  private file: string; private unlockFile: UnlockFile;
  /** Unlocking from a phone while the vault is locked. */
  readonly unlocking: RemoteUnlock;
  /** What a phone sent while the vault was locked and only the main key opens, kept until the vault opens. */
  private held = new Map<string, unknown[]>();
  /** The nonces of the requests that were waiting on the phones at a lock: sent again, each is the same text, so the card a phone has still answers it. */
  private nonces = new Map<string, string>();
  /** When each phone last proved itself with its passkey, in memory only; `grant` names that one confirmation. */
  private confirmed = new Map<string, { pairId: string; at: number; seen: number; grant: string }>();
  /** The automatic approvals the phones are still to be told. */
  private outbox: Msg[] = [];
  private phonesList: Phone[] = []; private slots = new Map<string, Slot & { S: Uint8Array }>(); private loaded: number | null = null; private loading: Promise<void> | null = null;
  private pairing: Pairing | null = null;
  private mirrors = new Map<string, Mirror>(); private pinged = new Map<string, number>();
  /** When each phone was last sent a push, so a burst of requests is one notification. */
  private pushed = new Map<string, number>();
  /** The requests that reached a phone too soon after its last push: it is told when the pause ends, if one still waits. */
  private owed = new Map<string, Set<string>>(); private pushOrigins: readonly string[];
  private timer: NodeJS.Timeout | null = null; private running = false; private errors = 0; private stopped = false; private queue: Promise<unknown> = Promise.resolve(); private saving: Promise<unknown> = Promise.resolve();
  /** Each lock starts a new epoch and aborts the relay calls in flight: work begun before it changes nothing after it. */
  private epoch = 0;
  /** What went wrong in the current round (it makes the poller back off), and the phones whose slot the relay no longer knows. */
  private trouble: unknown = null; private closed = new Set<Phone>();
  constructor(deps: RemoteDeps, options: RemoteOptions = {}) {
    this.d = deps;
    const { origin, rpId } = remoteOrigin(options.origin ?? process.env.VAULT_REMOTE_ORIGIN ?? REMOTE_ORIGIN);
    this.origin = origin; this.rpId = rpId; this.rpIdHash = sha(utf8(this.rpId));
    const relay = { url: `${this.origin}/api/relay.php`, fetch: options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args)), limits: REMOTE_LIMITS };
    this.pollMs = options.pollMs ?? 2000; this.pingMs = options.pingMs ?? 20000; this.computer = cut(options.computer ?? hostname(), 60) || "Vault";
    this.file = join(deps.home, "remote.sealed"); this.unlockFile = new UnlockFile(deps.home); this.pushOrigins = options.pushOrigins ?? [];
    // Dropped envelopes go to the debug log only, never to the event log; it is written only when VAULT_REMOTE_DEBUG=1.
    const debugFile = join(deps.home, "logs", "remote-debug.jsonl");
    this.debug = options.debug ?? (process.env.VAULT_REMOTE_DEBUG === "1" ? (event, fields = {}) => { try { appendFileSync(debugFile, `${JSON.stringify({ time: iso(deps.now()), event, ...fields })}\n`, { mode: 0o600 }); } catch { /* debug only */ } } : () => undefined);
    this.link = new RelayLink({ ...relay, allowed: () => this.d.unlocked(), debug: (event, fields) => this.debug(event, fields) });
    // Unlocking has its own link: its calls are the ones made while the vault is locked.
    this.unlocking = new RemoteUnlock({ ...deps, unlockedByPhone: phone => { if (phone) this.confirm(phone); deps.unlockedByPhone(); }, standingFields: phone => this.standingFields(phone), file: this.unlockFile, link: new RelayLink({ ...relay, allowed: () => true, debug: (event, fields) => this.debug(event, fields) }), origin: this.origin, rpIdHash: this.rpIdHash, computer: this.computer, pollMs: this.pollMs, pushOrigins: this.pushOrigins, debug: this.debug,
      hold: (phone, envelope) => this.hold(phone, envelope), proven: (key, claim, counter) => this.proven(key, claim, counter) });
  }
  // ---- the relay ----
  private async phoneSlot(S: Uint8Array): Promise<Slot & { S: Uint8Array }> {
    const keys = await deriveKeys(S), pairId = this.mainId(S); return { pairId, token: keys.accessToken, enc: keys.encKey, S };
  }
  /** The slot of a pairing secret that comes from a code: its id is derived, so both sides agree without the relay. */
  private mainId(S: Uint8Array) { return b64u(sha(utf8(`vault-remote-v1 main|${b64u(S)}`)).subarray(0, 16)); }
  /** Sends one sealed message; throws when the relay does not take it, marked `gone` when the slot no longer exists. */
  private async sendSealed(slot: Slot, to: "phone" | "vault", message: Msg, keep = false) { await this.link.send(slot, to, await seal({ pairId: slot.pairId, encKey: slot.enc }, to, message), keep); }
  private async open_(slot: Slot & { enc?: CryptoKey }, envelope: unknown): Promise<Msg | null> {
    try { const message = await unseal({ pairId: slot.pairId, encKey: slot.enc }, "vault", envelope); return object(message) ? message : null; }
    catch { this.debug("remote_drop", { reason: "decrypt" }); return null; }
  }
  /** Whether a message goes whole in one relay body once sealed. */
  private async fits(slot: Slot, message: Msg) { return Buffer.byteLength(JSON.stringify(await seal({ pairId: slot.pairId, encKey: slot.enc }, "phone", message)), "utf8") <= REMOTE_LIMITS.message; }
  /** Notes a failure of this round: a slot the relay no longer knows takes its phone off the list, anything else makes the poller back off. */
  private note(error: unknown, phone?: Phone) { if (phone && isGone(error)) this.closed.add(phone); else this.trouble ??= error; }
  // ---- the lock, the sealed store and the timer ----
  private ticket() { return this.d.vault.memory.ticket(); }
  private key() { return this.d.vault.memory.get(this.ticket()); }
  /** Throws `locked` when the vault locked since `epoch` began. */
  private live(epoch: number) { if (epoch !== this.epoch || !this.d.unlocked()) throw lockedError(); }
  private serial<T>(run: () => Promise<T>): Promise<T> { const next = this.queue.catch(() => undefined).then(run); this.queue = next; return next; }
  /** A request was announced: a locked vault tells the phones that unlock. */
  wake() { this.unlocking.wake(); }
  /** The vault opened: the sealed phones are read and the poller starts when there is something to watch. */
  opened() { this.unlocking.opened(); void this.load().then(() => this.arm()).catch(() => undefined); }
  /** The vault locked: no relay traffic from here, and nothing readable stays in memory. Slots of an open pairing are closed first, best effort. */
  locked() {
    this.epoch++; this.link.cut();
    this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null;
    const pairing = this.pairing; this.pairing = null; if (pairing && pairing.state === "pending") { for (const slot of [pairing.qr, pairing.main, pairing.code_?.slot]) if (slot) void this.link.close(slot); }
    for (const mirror of this.mirrors.values()) if (mirror.status === "pending") this.nonces.set(mirror.id, mirror.nonce);
    this.phonesList = []; this.slots.clear(); this.mirrors.clear(); this.confirmed.clear(); this.pinged.clear(); this.pushed.clear(); this.owed.clear(); this.closed.clear(); this.outbox = []; this.loaded = null; this.loading = null; this.errors = 0;
    // A lock that leaves requests waiting is what the phones that unlock are told about.
    this.unlocking.wake();
  }
  /** Whether a phone's confirmation stands: it keeps the idle time from locking, as the app's own does. */
  holds() { return [...this.confirmed].some(([id, held]) => !!this.standing({ id, pairId: held.pairId })); }
  /** What a ping says changed, so it goes with the next round. */
  changed() { this.pinged.clear(); }
  /** One automatic approval, for the phones' history: the card they may hold goes with it, and nothing is pushed. */
  automatic(entry: Automatic, createdAt: number, expiresAt: number) {
    if (!this.phonesList.length) return;
    const mirror = this.mirrors.get(entry.id); if (mirror?.status === "pending") mirror.status = "accepted";
    const req = JSON.stringify({ id: entry.id, kind: entry.kind, action: entry.action, detail: entry.detail, fields: entry.fields, createdAt, expiresAt, nonce: "" });
    this.outbox.push({ type: "auto", req, at: Date.parse(entry.at), by: entry.by });
    if (this.outbox.length > 100) this.outbox.shift();
  }
  stop() { this.locked(); this.unlocking.stop(); this.held.clear(); this.nonces.clear(); }
  /** Resolves once every write of the phones' files that began has ended. */
  async settle() { await this.saving.catch(() => undefined); }
  private async load() {
    const ticket = this.ticket(), epoch = this.epoch;
    if (this.loaded === ticket) return;
    if (this.loading) return this.loading;
    const run = (async () => {
      // A quick lock and unlock can overtake a rename still on its way to disk.
      await this.settle();
      const list = await this.readStore(this.d.vault.memory.get(ticket)), slots = new Map<string, Slot & { S: Uint8Array }>();
      for (const phone of list) slots.set(phone.id, { ...await this.phoneSlot(unb64u(phone.secret)), pairId: phone.pairId });
      if (!this.d.vault.memory.current(ticket)) throw lockedError(); this.live(epoch);
      this.phonesList = list; this.slots = slots; this.loaded = ticket; this.stopped = false;
      await this.reconcile().catch(() => this.d.log("remote_unlock_file", { actor: "service", outcome: "failed" }));
    })();
    this.loading = run; try { await run; } finally { if (this.loading === run) this.loading = null; }
  }
  /** The sealed phones. No file is no phone; a file that cannot be read or opened is an error, never an empty list, so nothing writes over it. */
  private async readStore(key: CryptoKey, keep = false): Promise<Phone[]> {
    let text: string;
    try { text = await readCapped(this.file, 1024 * 1024); } catch (error) { if (missingPath(error)) return []; throw new ServiceError("unavailable", 503); }
    try {
      const file = JSON.parse(text) as { version: number; sealed: Sealed }; if (file?.version !== 1) throw new Error("version");
      // A whole file that the current key cannot open was sealed by an earlier vault key (a sync join replaces the key): its phones can never be read again, so it is set aside and pairing starts over, rather than blocking the phones list for good.
      let opened: { phones: unknown };
      try { opened = await decryptJson<{ phones: unknown }>(key, file.sealed, "remote:phones"); }
      catch (error) { if (isLocked(error) || keep) throw error; await rename(this.file, `${this.file}.stale-${this.d.now()}`); this.d.log("remote_store_reset", { actor: "service", outcome: "stale" }); return []; }
      if (!Array.isArray(opened?.phones) || !opened.phones.every(validPhone)) throw new Error("phones");
      return opened.phones;
    } catch (error) { if (isLocked(error)) throw error; throw new ServiceError("unavailable", 503); }
  }
  /**
   * Writes the sealed phones and then what of them a locked vault may read (remote-unlock.json). `granted` is the wrap of a phone being turned on: without it
   * in that file the turn on has not happened, so its failure is the caller's. Any other failure of that file leaves it as it was and is only noted.
   */
  private persist(granted?: { id: string; envelope: number; wrap: UnlockRow["wrap"] }): Promise<unknown> {
    let key: CryptoKey; try { key = this.key(); } catch (error) { return Promise.reject(error); }
    const phones = this.phonesList.map(phone => ({ ...phone, jwk: { ...phone.jwk }, ...phone.push ? { push: { ...phone.push, key: { ...phone.push.key } } } : {} }));
    return this.writing(async () => {
      await this.writeStore(key, phones);
      try { await this.project(phones, granted); }
      catch (error) { if (granted) throw error; this.d.log("remote_unlock_file", { actor: "service", outcome: "failed" }); }
    });
  }
  private writing<T>(run: () => Promise<T>): Promise<T> { const next = this.saving.catch(() => undefined).then(run); this.saving = next; return next; }
  private async writeStore(key: CryptoKey, phones: Phone[]) { const sealed = await encryptJson(key, { phones }, "remote:phones"); await atomicJson(this.file, { version: 1, sealed }); }
  private async project(phones: Phone[], granted?: { id: string; envelope: number; wrap: UnlockRow["wrap"] }) {
    const on = phones.filter(phone => unlockState(phone) === "on");
    if (!on.length) return this.unlockFile.write(null);
    // One that cannot be read has no wrap to keep: turning a phone on starts it over.
    const current = granted ? await this.unlockFile.read().catch(() => null) : await this.unlockFile.read(), envelope = granted?.envelope ?? current?.envelope;
    if (envelope === undefined) return this.unlockFile.write(null);
    const rows = await unlockRows(on, current?.envelope === envelope ? current.phones : [], granted);
    await this.unlockFile.write(rows.length ? { envelope, phones: rows } : null);
  }
  /**
   * `unlocks` holds only while the phone's wrap is there for this envelope: after the file was dropped, the permission is given again from the computer. A row left in the file by a
   * service that ended before it followed the sealed phones goes too.
   */
  private async reconcile() {
    if (!this.phonesList.some(phone => phone.unlocks)) { await this.writing(async () => { if (!this.phonesList.some(phone => phone.unlocks)) await this.unlockFile.write(null); }); return; }
    const data: UnlockData | null = await this.unlockFile.read(), version = (await this.d.vault.store.envelope()).version;
    let changed = false;
    for (const phone of this.phonesList) if (phone.unlocks && !(data?.envelope === version && data.phones.some(row => row.id === phone.id && row.pairId === phone.pairId && row.credentialId === phone.credentialId))) { delete phone.unlocks; changed = true; }
    if (changed || data?.phones.length !== this.phonesList.filter(phone => phone.unlocks).length) await this.persist();
  }
  /**
   * Whether an unlock answer's phone may open the vault with `key`: the sealed phones are read with it and the same phone must be there with the permission.
   * The counter and the time it was seen are written with that key before anything opens.
   */
  private proven(key: CryptoKey, claim: UnlockClaim, counter: number): Promise<"phone" | "counter" | null> {
    return this.writing(async () => {
      const phones = await this.readStore(key, true);
      const phone = phones.find(row => row.id === claim.id && row.pairId === claim.pairId && row.credentialId === claim.credentialId && row.jwk.x === claim.jwk.x && row.jwk.y === claim.jwk.y);
      if (!phone || unlockState(phone) !== "on") return "phone";
      if (counter !== 0 && phone.signCount !== 0 && counter <= phone.signCount) return "counter";
      phone.signCount = counter; phone.lastSeen = this.d.now();
      await this.writeStore(key, phones); return null;
    });
  }
  private hold(phone: string, envelope: unknown) {
    const list = this.held.get(phone) ?? []; if (list.length >= REMOTE_LIMITS.held) return;
    list.push(envelope); this.held.set(phone, list);
  }
  /**
   * The permission is dropped whole, as Windows Hello is when the vault key or its owner changes: the file goes, and each phone is turned on again from the computer. It never throws, since what
   * called it is already done and has its own answer to give: a file that stays opens nothing (its envelope version is over) and goes the next time the vault opens.
   * It runs inside the service's queue, so it never waits for a round of the poller, which may itself be waiting for that queue.
   */
  async dropUnlock() {
    try {
      await this.writing(() => this.unlockFile.write(null)).catch(() => this.d.log("remote_unlock_file", { actor: "service", outcome: "failed" }));
      // Phones that cannot be read now lose the permission when they are next loaded.
      if (!this.d.unlocked()) return;
      await this.load(); if (!this.phonesList.some(phone => phone.unlocks)) return;
      for (const phone of this.phonesList) delete phone.unlocks;
      this.pinged.clear(); await this.persist();
    } catch { /* read again the next time the vault opens */ }
  }
  /** A change of the master password keeps the vault key, so the wraps hold; only the envelope version they are tied to moves on. */
  async carryUnlock(from: number, to: number) {
    await this.writing(async () => { const data = await this.unlockFile.read(); if (data?.envelope === from) await this.unlockFile.write({ envelope: to, phones: data.phones }); });
  }
  /** Whether some phone can unlock, readable while the vault is locked. */
  phoneUnlock() { return this.unlockFile.exists(); }
  async unlockOn(id: unknown, password: string) {
    if (!isPromptId(id)) throw new ServiceError("invalid");
    await this.load(); this.key(); const epoch = this.epoch;
    return this.serial(async () => {
      this.live(epoch);
      const phone = this.phonesList.find(row => row.id === id); if (!phone) throw new ServiceError("not_found", 404);
      if (!phone.share) throw new ServiceError("not_ready", 409);
      try {
        await this.d.vault.auth.withKey(password, async (bytes, version) => {
          const share = unb64u(phone.share!);
          let wrap: UnlockRow["wrap"];
          try {
            wrap = await wrapKey(share, phone.pairId, phone.credentialId, bytes);
            // Only what opens again is kept.
            const back = await unwrapKey(share, phone.pairId, phone.credentialId, wrap); back.fill(0);
          } finally { share.fill(0); }
          this.live(epoch);
          const before = phone.unlocks; phone.unlocks = true;
          try { await this.persist({ id: phone.id, envelope: version, wrap }); }
          catch { if (!before) delete phone.unlocks; await this.persist().catch(() => undefined); this.live(epoch); throw new ServiceError("unavailable", 503); }
          // A file that was tied to another envelope version lost the other phones' wraps.
          await this.reconcile();
        });
      } catch (error) { if (error instanceof VaultError && error.code === "locked") throw new ServiceError("wrong_password", 403); throw error; }
      this.live(epoch); this.pinged.delete(phone.id); this.d.log("remote_unlock_set", { actor: "local", outcome: "on" });
      return { ok: true as const };
    });
  }
  /** Turning off needs no proof: it takes power away. The share stays, so the computer can turn it on again. */
  async unlockOff(id: unknown) {
    if (!isPromptId(id)) throw new ServiceError("invalid");
    await this.load(); this.key(); const epoch = this.epoch;
    return this.serial(async () => {
      this.live(epoch);
      const phone = this.phonesList.find(row => row.id === id); if (!phone) throw new ServiceError("not_found", 404);
      if (phone.unlocks) {
        delete phone.unlocks; try { await this.persist(); } catch (error) { phone.unlocks = true; throw error; }
        this.pinged.delete(phone.id); this.d.log("remote_unlock_set", { actor: "local", outcome: "off" });
      }
      return { ok: true as const };
    });
  }
  private watching() { return this.phonesList.length > 0 || this.pairing?.state === "pending"; }
  private arm(delay = 0) {
    if (this.stopped || this.timer || !this.watching()) return;
    this.timer = setTimeout(() => { this.timer = null; void this.cycle(); }, delay); this.timer.unref();
  }
  private async cycle() {
    if (this.running || this.stopped) return; this.running = true; let failed = false;
    try { this.key(); } catch { this.running = false; return; }
    try { await this.serial(() => this.tick()); } catch { failed = true; }
    this.running = false; this.errors = failed ? this.errors + 1 : 0;
    this.arm(failed ? Math.min(REMOTE_LIMITS.backoffMs, this.pollMs * 2 ** Math.min(this.errors, 10)) : this.interval());
  }
  private interval() {
    const now = this.d.now(), fresh = [...this.mirrors.values()].some(mirror => mirror.status === "pending" && mirror.shownAt !== undefined && now - mirror.shownAt < FAST_POLL.forMs);
    return fresh ? Math.min(this.pollMs, FAST_POLL.everyMs) : this.pollMs;
  }
  /** One round: receive from every phone and from an open pairing, mirror the requests that wait, ping. Throws when the relay fails, so the poller backs off. */
  private async tick() {
    const epoch = this.epoch; this.trouble = null; this.closed.clear();
    // What a phone sent while the vault was locked answers requests that waited since before: they are here again before it is read.
    if (this.held.size) try { await this.mirror(epoch); } catch (error) { this.note(error); }
    for (const phone of [...this.phonesList]) {
      const slot = this.slots.get(phone.id); if (!slot) continue;
      const take = async (envelope: unknown) => { const message = await this.open_(slot, envelope);
        if (message) await this.fromPhone(phone, slot, message, epoch);
        // Closed to view, the phone's unlock comes under the unlock key to the same slot.
        else if (!this.d.viewable()) await this.unlocking.offer(phone.id, envelope);
      };
      try {
        const held = this.held.get(phone.id); while (held?.length) { this.live(epoch); await take(held.shift()); } this.held.delete(phone.id);
        for (const envelope of await this.link.receive(slot)) await take(envelope);
      } catch (error) { this.note(error, phone); }
    }
    try { await this.pairTick(epoch); } catch (error) { this.note(error); }
    try { await this.mirror(epoch); await this.tell(epoch); await this.ping(); } catch (error) { this.note(error); }
    // A slot the relay no longer knows (the phone unpaired itself, or the relay let it lapse) cannot carry anything: its phone leaves the list.
    for (const phone of [...this.closed]) { try { this.live(epoch); await this.forget(phone); this.d.log("remote_unpair", { actor: "remote", outcome: "closed" }); } catch (error) { this.trouble ??= error; } }
    this.closed.clear();
    if (this.trouble) { const trouble = this.trouble; this.trouble = null; throw trouble; }
  }
  private async forget(phone: Phone) {
    if (!this.phonesList.includes(phone)) return;
    this.phonesList = this.phonesList.filter(row => row !== phone); this.slots.delete(phone.id); this.pinged.delete(phone.id); this.pushed.delete(phone.id); this.owed.delete(phone.id); this.held.delete(phone.id); this.confirmed.delete(phone.id);
    for (const mirror of this.mirrors.values()) mirror.sent.delete(phone.id);
    await this.persist();
  }
  private async tell(epoch: number) {
    while (this.outbox.length) {
      const message = this.outbox.shift()!;
      for (const phone of this.phonesList) {
        const slot = this.slots.get(phone.id); if (!slot || !await this.fits(slot, message)) continue;
        this.live(epoch); await this.sendSealed(slot, "phone", message).catch(error => this.note(error, phone));
      }
    }
  }
  // ---- requests mirrored to the phones ----
  private async mirror(epoch: number) {
    if (!this.phonesList.length) return;
    const now = this.d.now(), current = new Map<string, { prompt: Prompt; described: Described }>(), fresh: Mirror[] = [];
    // One being approved in advance still waits for the mirror it has, and gets none.
    for (const prompt of this.d.prompts.pending(true, true)) { const described = describe(prompt, this.computer); if (described) current.set(prompt.id, { prompt, described }); }
    const openCount = () => [...this.mirrors.values()].filter(mirror => mirror.status === "pending" || mirror.status === "deciding" || mirror.status === "local").length;
    for (const [id, entry] of current) {
      let mirror = this.mirrors.get(id);
      // The request an unlock answer is granting is never offered again while the grant runs.
      if (!mirror && (this.unlocking.granting === id || this.d.prompts.taken.has(id))) continue;
      if (!mirror) {
        // Decided requests never hold the place of a new one: only open requests count against the limit.
        if (openCount() >= REMOTE_LIMITS.mirrors) continue;
        const { prompt } = entry, createdAt = Date.parse(prompt.createdAt), expiresAt = Date.parse(prompt.expiresAt), nonce = this.nonces.get(id) ?? b64u(randomBytes(16));
        // A run that cannot start as it stands says so, so the phone never lists it with the ones answered together.
        const described = await this.cannotStart(prompt) ? { ...entry.described, fields: { ...entry.described.fields, apart: "1" } } : entry.described; this.live(epoch);
        // Older phones only show the title and detail. Keep the title within their limit and identify a self-named app by id too.
        const detail = prompt.kind === "app" && prompt.summary.reads === "app" ? `${prompt.app.id} · ${described.detail}` : described.detail;
        const reqJson = JSON.stringify({ id, kind: described.kind, action: cut(described.action, 120), detail, fields: described.fields, createdAt, expiresAt, nonce });
        const slot = this.slots.get(this.phonesList[0].id), fits = !slot || await this.fits(slot, { type: "request", req: reqJson }); this.live(epoch);
        mirror = { id, reqJson, nonce, promptKind: prompt.kind, ...prompt.kind === "ssh" && !prompt.summary.entry ? { connect: true } : {}, ...described.choice !== undefined ? { choice: described.choice } : {}, expiresAt, status: fits ? "pending" : "local", sent: new Map() }; this.mirrors.set(id, mirror);
        if (fits) fresh.push(mirror);
      }
      if (mirror.status !== "pending" || this.d.prompts.taken.has(id)) continue;
      // Again while it waits, before the relay lets go of the earlier copy; a phone that already has it ignores the repeat.
      for (const phone of this.phonesList) if (now - (mirror.sent.get(phone.id) ?? -Infinity) >= RESEND_MS) {
        const slot = this.slots.get(phone.id); if (!slot) continue;
        try { await this.sendSealed(slot, "phone", { type: "request", req: mirror.reqJson }); mirror.sent.set(phone.id, now); mirror.shownAt ??= this.d.now(); } catch (error) { this.note(error, phone); }
      }
    }
    // One that ended while Vault was locked (its approval opened it) has no mirror left to say so: the phones that hold its card are told from its nonce.
    for (const id of [...this.nonces.keys()]) {
      if (id === this.unlocking.granting) continue;
      this.nonces.delete(id);
      if (current.has(id)) continue;
      for (const phone of this.phonesList) { const slot = this.slots.get(phone.id); if (slot) await this.sendSealed(slot, "phone", { type: "result", id, status: "rejected", reason: "replay" }).catch(error => this.note(error, phone)); }
    }
    // A request shown for the first time wakes the phones that asked to be told. It never holds this round.
    for (const phone of this.phonesList) {
      const owed = this.owed.get(phone.id), untold = [...this.mirrors.values()].filter(mirror => mirror.status === "pending" && current.has(mirror.id) && mirror.sent.has(phone.id) && (fresh.includes(mirror) || owed?.has(mirror.id)));
      if (untold.length) this.notify(phone, untold); else this.owed.delete(phone.id);
    }
    // A request that left the queue on the computer (answered, rejected, expired, cancelled) ends on every phone that was shown it.
    for (const [id, mirror] of this.mirrors) {
      if (mirror.status === "pending" && !current.has(id)) { mirror.status = "ended"; await this.result(mirror, null, "rejected", now >= mirror.expiresAt ? "expired" : "replay"); }
      else if (mirror.status === "local" && !current.has(id)) mirror.status = "ended";
      else if (mirror.status !== "pending" && mirror.status !== "deciding" && mirror.status !== "local" && now - mirror.expiresAt > 10 * 60 * 1000) this.mirrors.delete(id);
    }
    // The decided ones are kept for late answers, the oldest going first past the history limit.
    const decided = [...this.mirrors.values()].filter(mirror => mirror.status === "accepted" || mirror.status === "denied" || mirror.status === "ended").sort((a, b) => a.expiresAt - b.expiresAt);
    for (const mirror of decided.slice(0, Math.max(0, decided.length - REMOTE_LIMITS.history))) this.mirrors.delete(mirror.id);
  }
  // ---- notifications ----
  /** One push to a phone for what just arrived: it names this computer and nothing of the request. A failure is only noted; a subscription the service no longer knows is dropped. */
  private notify(phone: Phone, untold: Mirror[]) {
    const target = phone.push, now = this.d.now();
    if (!target) return;
    if (now - (this.pushed.get(phone.id) ?? -Infinity) < REMOTE_LIMITS.burstMs) { this.owed.set(phone.id, new Set(untold.map(mirror => mirror.id))); return; }
    this.owed.delete(phone.id); this.pushed.set(phone.id, now);
    const epoch = this.epoch, expiresAt = Math.max(...untold.map(mirror => mirror.expiresAt)), topic = b64u(sha(utf8(phone.pairId))).slice(0, 32);
    void sendPush(target, { v: 1, computer: this.computer, pair: phone.pairId, ...this.d.advance().takeEnded(phone.id) ? { ended: true } : {} }, { subject: REMOTE_ORIGIN, ttl: (expiresAt - now) / 1000, topic, now, allowed: this.pushOrigins, signal: this.link.signal })
      .then(async status => {
        if (status >= 200 && status < 300) return;
        this.debug("remote_push", { reason: String(status) });
        if ((status === 404 || status === 410) && epoch === this.epoch && phone.push === target) { delete phone.push; await this.persist(); }
      })
      .catch(() => this.debug("remote_push", { reason: "failed" }));
  }
  /** A phone's subscription, sent again when it changes, or its removal. */
  private async subscription(phone: Phone, message: Msg, epoch: number) {
    const target = message.type === "push" ? pushTarget(message, this.pushOrigins) : null;
    if (message.type === "push" && !target) return this.debug("remote_drop", { reason: "push" });
    // The phone says when it chose this: an older choice that the relay delivers again changes nothing.
    const at = message.at, last = phone.pushAt ?? 0; if (typeof at !== "number" || !Number.isSafeInteger(at) || at < last) return this.debug("remote_drop", { reason: "push" });
    if (at === last && JSON.stringify(phone.push ?? null) === JSON.stringify(target)) return;
    const before = phone.push; if (target) phone.push = target; else delete phone.push; phone.pushAt = at;
    try { await this.persist(); this.live(epoch); }
    catch { if (before) phone.push = before; else delete phone.push; if (last) phone.pushAt = last; else delete phone.pushAt; }
  }
  /** Tells the phones that were shown a request how it ended; `except` is the phone that decided it, and `ended` (for display only) what that phone answered. */
  private async result(mirror: Mirror, except: string | null, status: string, reason?: string, ended?: "approved" | "rejected") {
    for (const phone of this.phonesList) {
      if (phone.id === except || !mirror.sent.has(phone.id)) continue; const slot = this.slots.get(phone.id);
      if (slot) await this.sendSealed(slot, "phone", { type: "result", id: mirror.id, status, ...reason ? { reason } : {}, ...ended ? { ended } : {} }).catch(error => this.note(error, phone));
    }
  }
  private async ping() {
    const now = this.d.now();
    for (const phone of this.phonesList) {
      if (now - (this.pinged.get(phone.id) ?? 0) < this.pingMs) continue; const slot = this.slots.get(phone.id); if (!slot) continue;
      const all = this.d.advance().standing();
      this.pinged.set(phone.id, now); await this.sendSealed(slot, "phone", { type: "ping", at: now, unlock: unlockState(phone), ...this.standingFields(phone), allowMinutes: this.d.allowMinutes(), ...all ? { approveAll: { left: all.until === null ? null : Math.max(0, all.until - now) } } : {} }).catch(error => this.note(error, phone));
    }
  }
  // ---- what a phone sends ----
  private async fromPhone(phone: Phone, slot: Slot, message: Msg, epoch: number) {
    if (message.type === "approval") return this.approval(phone, slot, message, epoch);
    if (message.type === "deny") return this.deny(phone, slot, message, epoch);
    if (message.type === "approval-batch") return this.approvalBatch(phone, slot, message, epoch);
    if (message.type === "push" || message.type === "push-off") return this.subscription(phone, message, epoch);
    if (message.type === "unlock-key") return this.unlockKey(phone, message, epoch);
    if (message.type === "unlock-off") return this.unlockForget(phone, epoch);
    // "Stop" takes power away: the sealed message of a paired phone is enough, and a repeat changes nothing.
    if (message.type === "approve-all-stop") return this.d.serial(async () => { this.live(epoch); this.d.advance().stop(); this.changed(); });
    // A second registration, or any other type, is ignored: one registration per pairing.
  }
  /** The phone's share. A new one leaves the wrap made with the old one useless, so the permission is given again. */
  private async unlockKey(phone: Phone, message: Msg, epoch: number) {
    if (!isShare(message.share)) return this.debug("remote_drop", { reason: "unlock" });
    this.pinged.delete(phone.id);
    if (message.share === phone.share) return;
    const before = { share: phone.share, unlocks: phone.unlocks }; phone.share = message.share; delete phone.unlocks;
    try { await this.persist(); this.live(epoch); }
    catch { if (before.share) phone.share = before.share; else delete phone.share; if (before.unlocks) phone.unlocks = true; }
  }
  private async unlockForget(phone: Phone, epoch: number) {
    this.pinged.delete(phone.id); if (!phone.share && !phone.unlocks) return;
    const before = { share: phone.share, unlocks: phone.unlocks }; delete phone.share; delete phone.unlocks;
    try { await this.persist(); this.live(epoch); }
    catch { if (before.share) phone.share = before.share; if (before.unlocks) phone.unlocks = true; }
  }
  // ---- what stands after a phone proved itself ----
  private confirm(phone: { id: string; pairId: string }) {
    if (this.d.standingMs() === 0) return void this.confirmed.delete(phone.id);
    const now = this.d.now(); this.confirmed.set(phone.id, { pairId: phone.pairId, at: now, seen: now, grant: b64u(randomBytes(12)) });
  }
  /** The confirmation of this pairing while it stands, by this computer's clock: its grant and the time left. */
  private standing(phone: { id: string; pairId: string }) {
    const held = this.confirmed.get(phone.id), ms = this.d.standingMs(), now = this.d.now();
    if (!held || held.pairId !== phone.pairId) return null;
    if (ms === 0 || now < held.seen - CLOCK_SLACK_MS || ms !== null && now - held.at >= ms) { this.confirmed.delete(phone.id); return null; }
    held.seen = Math.max(held.seen, now); return { grant: held.grant, left: ms === null ? Number.MAX_SAFE_INTEGER : held.at + ms - now };
  }
  /** What the page is told only to draw its button; the check stays here. */
  private standingFields(phone: { id: string; pairId: string }) { const stands = this.standing(phone); return stands ? { standingFor: stands.left, grant: stands.grant } : {}; }
  /** Before the times change: what already ran out is dropped, so a longer time never revives it. */
  lapse() { for (const [id, held] of [...this.confirmed]) this.standing({ id, pairId: held.pairId }); }
  /** An answer without an assertion: the same confirmation, still standing, over exactly the text the computer sent. */
  private heldFor(phone: Phone, message: Msg, text: string) {
    const stands = this.standing(phone);
    return !!stands && message.grant === stands.grant && message.digest === b64u(sha(utf8(text)));
  }
  private reply(phone: Phone, slot: Slot, id: string | null, status: string, reason?: string) { return this.sendSealed(slot, "phone", { type: "result", id, status, ...reason ? { reason } : {}, ...status === "accepted" ? this.standingFields(phone) : {} }, reason === "locked").catch(error => this.note(error, phone)); }
  private async approval(phone: Phone, slot: Slot, message: Msg, epoch: number) {
    const id = typeof message.id === "string" ? message.id : null, mirror = id ? this.mirrors.get(id) : undefined;
    const refuse = async (reason: string) => { await this.reply(phone, slot, id, "rejected", reason); this.d.log("remote_approval", { outcome: reason, actor: "remote" }); };
    if (!mirror || mirror.status === "local") return refuse("unknown");
    if (mirror.status === "accepted" || mirror.status === "denied" || mirror.status === "deciding") return refuse("replay");
    if (this.d.now() >= mirror.expiresAt) return refuse("expired");
    if (mirror.status !== "pending") return refuse("replay");
    let choice: Choice | null, text = mirror.reqJson;
    try { choice = choiceOf(message.allow); text = allowText(mirror.reqJson, message.allow); } catch { return refuse("invalid"); }
    const standing = message.standing === true;
    // A choice beyond "once" is inside the signed text, so it takes a signature: the standing confirmation never gives it.
    if (standing && (choice || !this.heldFor(phone, message, mirror.reqJson))) return refuse("proof");
    const checked = standing ? { signCount: phone.signCount } : checkApproval(message, { reqJson: text }, phone, this.origin, this.rpIdHash);
    if ("reason" in checked) return refuse(checked.reason);
    if (!this.d.unlocked() || epoch !== this.epoch) return refuse("locked");
    mirror.status = "deciding";
    // The new counter is kept before anything is done: when it cannot be kept, nothing is approved.
    const before = { signCount: phone.signCount, lastSeen: phone.lastSeen }; phone.signCount = checked.signCount; phone.lastSeen = this.d.now();
    try { await this.persist(); this.live(epoch); }
    catch (error) { phone.signCount = before.signCount; phone.lastSeen = before.lastSeen; mirror.status = "pending"; return refuse(isLocked(error) ? "locked" : "failed"); }
    if (!standing) this.confirm(phone);
    // The approval runs in the service's queue, as the approve routes do; only the relay traffic stays outside it.
    let kept = true;
    try {
      await this.d.serial(async () => {
        this.live(epoch);
        let subject: Subject | null = null;
        if (choice) { subject = this.d.advance().subject(mirror.id); await this.d.advance().check(choice, subject); }
        await this.apply(mirror);
        if (choice) kept = await this.d.advance().grant(choice, subject!);
      });
    }
    catch (error) {
      const reason = isLocked(error) ? "locked" : codeOf(error) === "expired" || this.d.now() >= mirror.expiresAt ? "expired" : codeOf(error) === "not_pending" ? "replay" : "failed";
      mirror.status = reason === "replay" || reason === "expired" ? "ended" : "pending";
      return refuse(reason);
    }
    mirror.status = "accepted";
    this.d.log(mirror.promptKind === "run" ? "run_approve" : mirror.promptKind === "permission" ? "app_permission" : mirror.promptKind === "app" ? "app_allow" : "request", { actor: "remote", source: "remote", outcome: "allowed", requestId: mirror.id });
    await this.reply(phone, slot, mirror.id, "accepted", kept ? undefined : "not_saved"); await this.result(mirror, phone.id, "rejected", "replay", "approved");
  }
  /** A run whose project is missing or ambiguous: approving it only ends it, so it is answered on its own card. */
  private async cannotStart(prompt: Prompt) {
    if (prompt.kind !== "run") return false;
    const app = this.d.apps.list().find(row => row.id === "vault-app");
    if (!app) return false;
    try { await this.d.vault.environment(app, prompt.summary.project); return false; }
    catch (error) { return codeOf(error) === "not_found" || codeOf(error) === "conflict"; }
  }
  private async mirroredProblem(id: string) {
    const prompt = this.d.prompts.pending(true).find(row => row.id === id);
    return !!prompt && await this.cannotStart(prompt);
  }
  /**
   * "Approve all": one assertion over the whole list approves every request in it that can be answered together (a run, an API key, an SSH signature, the import permission, a signing key or a
   * signature). A run is among them because the list shows its commands in full, as its own card does; a run that cannot start and a passkey, which is the site's own choice, are never approved
   * here. The challenge is the text of every request in the order sent, so the phone signed exactly this list; each request then goes through its own core, a request that cannot be approved
   * (expired, answered elsewhere) is refused on its own, and the rest still go through.
   */
  private async approvalBatch(phone: Phone, slot: Slot, message: Msg, epoch: number) {
    const ids = Array.isArray(message.ids) && message.ids.length >= 2 && message.ids.length <= approvals.BATCH_MAX && message.ids.every(isPromptId) ? message.ids as string[] : null;
    if (!ids || new Set(ids).size !== ids.length) { this.d.log("remote_approval", { outcome: "invalid", actor: "remote" }); return; }
    const refuse = async (id: string, reason: string) => { await this.reply(phone, slot, id, "rejected", reason); this.d.log("remote_approval", { outcome: reason, actor: "remote" }); };
    // A list takes no choice: one request at a time, so nothing its signature does not cover is applied.
    if (message.allow !== undefined) { for (const id of ids) await refuse(id, "invalid"); return; }
    const listed = ids.map(id => this.mirrors.get(id));
    if (listed.some(mirror => !mirror || mirror.status === "local")) { for (const id of ids) await refuse(id, "unknown"); return; }
    const mirrors = listed as Mirror[], eligible: Mirror[] = [];
    for (const mirror of mirrors) {
      if (mirror.status === "accepted" || mirror.status === "denied" || mirror.status === "deciding") await refuse(mirror.id, "replay");
      else if (this.d.now() >= mirror.expiresAt) await refuse(mirror.id, "expired");
      else if (mirror.status !== "pending") await refuse(mirror.id, "replay");
      else if (!BATCH_KINDS.has(mirror.promptKind) || mirror.connect) await refuse(mirror.id, "invalid");
      else if (mirror.promptKind === "run" && await this.mirroredProblem(mirror.id)) await refuse(mirror.id, "invalid");
      else eligible.push(mirror);
    }
    if (!eligible.length) return;
    const text = BATCH_CHALLENGE_PREFIX + mirrors.map(mirror => mirror.reqJson).join("\n"), standing = message.standing === true;
    if (standing && !this.heldFor(phone, message, text)) { for (const mirror of eligible) await refuse(mirror.id, "proof"); return; }
    const checked = standing ? { signCount: phone.signCount } : checkApproval(message, { reqJson: text }, phone, this.origin, this.rpIdHash);
    if ("reason" in checked) { for (const mirror of eligible) await refuse(mirror.id, checked.reason); return; }
    if (!this.d.unlocked() || epoch !== this.epoch) { for (const mirror of eligible) await refuse(mirror.id, "locked"); return; }
    for (const mirror of eligible) mirror.status = "deciding";
    // The new counter is kept once, before anything is done: when it cannot be kept, nothing is approved.
    const before = { signCount: phone.signCount, lastSeen: phone.lastSeen }; phone.signCount = checked.signCount; phone.lastSeen = this.d.now();
    try { await this.persist(); this.live(epoch); }
    catch (error) { phone.signCount = before.signCount; phone.lastSeen = before.lastSeen; for (const mirror of eligible) { mirror.status = "pending"; await refuse(mirror.id, isLocked(error) ? "locked" : "failed"); } return; }
    if (!standing) this.confirm(phone);
    for (const mirror of eligible) {
      try { await this.d.serial(async () => { this.live(epoch); await this.apply(mirror); }); }
      catch (error) {
        const reason = isLocked(error) ? "locked" : codeOf(error) === "expired" || this.d.now() >= mirror.expiresAt ? "expired" : codeOf(error) === "not_pending" ? "replay" : "failed";
        mirror.status = reason === "replay" || reason === "expired" ? "ended" : "pending"; await refuse(mirror.id, reason); continue;
      }
      mirror.status = "accepted";
      this.d.log(mirror.promptKind === "run" ? "run_approve" : mirror.promptKind === "permission" ? "app_permission" : mirror.promptKind === "app" ? "app_allow" : "request", { actor: "remote", source: "remote", outcome: "allowed", requestId: mirror.id });
      await this.reply(phone, slot, mirror.id, "accepted"); await this.result(mirror, phone.id, "rejected", "replay", "approved");
    }
  }
  /** The same core as the approve route of that kind, with no proof of its own: the verified assertion is the proof. */
  private async apply(mirror: Mirror) {
    const app = this.d.apps.list().find(row => row.id === "vault-app") as AppView | undefined;
    return approvals.approveAs(this.d, mirror.promptKind, mirror.id, app, mirror.choice);
  }
  /** The person's Reject or Deny, as on the card. Only a request still waiting can be turned down: a run already approved and running is never stopped from here. */
  private async deny(phone: Phone, slot: Slot, message: Msg, epoch: number) {
    const id = typeof message.id === "string" ? message.id : null, mirror = id ? this.mirrors.get(id) : undefined;
    if (!mirror || mirror.status === "local") return this.reply(phone, slot, id, "rejected", "unknown");
    if (mirror.status !== "pending") return this.reply(phone, slot, id, "rejected", "replay");
    if (this.d.now() >= mirror.expiresAt) return this.reply(phone, slot, id, "rejected", "expired");
    mirror.status = "deciding";
    try { await this.d.serial(async () => { this.live(epoch); this.d.prompts.dismiss(mirror.id); }); }
    catch (error) {
      const reason = isLocked(error) ? "locked" : this.d.now() >= mirror.expiresAt ? "expired" : "replay";
      mirror.status = reason === "locked" ? "pending" : "ended"; return this.reply(phone, slot, id, "rejected", reason);
    }
    mirror.status = "denied"; phone.lastSeen = this.d.now();
    this.d.log(mirror.promptKind === "run" ? "run_reject" : "prompt_dismiss", { actor: "remote", source: "remote", outcome: "allowed", requestId: mirror.id });
    await this.reply(phone, slot, mirror.id, "denied"); await this.result(mirror, phone.id, "rejected", "replay", "rejected");
    // Only the time the phone was last seen changes here; it is kept best effort, as nothing was approved.
    await this.persist().catch(() => undefined);
  }
  // ---- pairing ----
  private async openFresh(make: () => Promise<Slot>) {
    for (let tries = 0; tries < 5; tries++) { const slot = await make(), result = await this.link.open(slot); if (result.status === 201) return slot; if (result.status !== 409) throw new ServiceError("unavailable", 503); }
    throw new ServiceError("unavailable", 503);
  }
  async pairStart(): Promise<RemotePairStart> {
    await this.load(); this.key(); const epoch = this.epoch;
    return this.serial(async () => {
      this.live(epoch);
      if (this.phonesList.length >= REMOTE_LIMITS.phones) throw new ServiceError("limited", 429);
      await this.endPairing();
      const S = randomBytes(32), pairId = b64u(randomBytes(16)), keys = await deriveKeys(S);
      const qr = { pairId, token: keys.accessToken, enc: keys.encKey, S: new Uint8Array(S) };
      let code = "", slot: Slot | undefined;
      try {
        this.live(epoch);
        const opened = await this.link.open(qr); if (opened.status !== 201) throw new ServiceError("unavailable", 503);
        slot = await this.openFresh(async () => { code = generateCode(); const identity = await slotIdentity(splitCode(code).slot); return { pairId: identity.pairId, token: identity.accessToken }; });
        this.live(epoch);
      } catch (error) {
        await this.link.close(qr); if (slot) await this.link.close(slot);
        this.live(epoch); throw error instanceof ServiceError ? error : new ServiceError("unavailable", 503);
      }
      const expiresAt = this.d.now() + CODE_TTL_MS, id = randomUUID();
      this.pairing = { id, link: `${this.origin}/#p=${pairId}.${b64u(S)}`, code, expiresAt, state: "pending", qr, code_: { slot, password: splitCode(code).password, phase: "wait" } };
      this.stopped = false; this.arm();
      return { id, link: this.pairing.link, code: formatCode(code), computer: this.computer, expiresAt: iso(expiresAt) };
    });
  }
  private async endPairing(state?: Pairing["state"]) {
    const pairing = this.pairing; if (!pairing) return;
    // A paired pairing has nothing left to close: its slot is the phone's now.
    if (pairing.state === "paired") { if (!state) this.pairing = null; return; }
    if (state && pairing.state === "pending") pairing.state = state;
    for (const slot of [pairing.qr, pairing.main, pairing.code_?.slot]) if (slot) await this.link.close(slot);
    pairing.code_ = null; if (pairing.state !== "paired" && state === undefined) this.pairing = null;
  }
  async pairWait(id: unknown): Promise<RemotePairWait> {
    this.key();
    const pairing = this.pairing; if (!isPromptId(id) || !pairing || pairing.id !== id) throw new ServiceError("not_found", 404);
    if (pairing.state === "pending" && this.d.now() >= pairing.expiresAt) await this.serial(async () => { this.key(); if (this.pairing === pairing) await this.endPairing("expired"); });
    return { state: pairing.state, ...pairing.phone !== undefined ? { phone: pairing.phone } : {} };
  }
  async pairCancel(id: unknown) {
    this.key();
    if (!isPromptId(id) || !this.pairing || this.pairing.id !== id) throw new ServiceError("not_found", 404);
    const pairing = this.pairing;
    await this.serial(async () => { this.key(); if (this.pairing === pairing) { await this.endPairing(); this.pairing = null; } }); return { ok: true as const };
  }
  private async pairTick(epoch: number) {
    const pairing = this.pairing; if (!pairing || pairing.state !== "pending") return;
    if (this.d.now() >= pairing.expiresAt) { await this.endPairing("expired"); return; }
    // A pairing slot the relay no longer knows cannot complete: the pairing fails. Any other relay failure goes to the poller, which backs off.
    const take = async (slot: Slot) => { try { return await this.link.receive(slot); } catch (error) { if (isGone(error)) { this.live(epoch); if (this.pairing === pairing) await this.endPairing("failed"); return null; } throw error; } };
    const qrBodies = await take(pairing.qr); if (!qrBodies) return;
    for (const body of qrBodies) { const message = await this.open_(pairing.qr, body); if (message) await this.register(pairing, pairing.qr, message, epoch); if (this.pairing !== pairing || pairing.state !== "pending") return; }
    const code = pairing.code_;
    if (code) { const bodies = await take(code.slot); if (!bodies) return; for (const body of bodies) { if (object(body)) await this.codeStep(pairing, body, epoch); if (pairing.state !== "pending") return; } }
    if (pairing.main) { const bodies = await take(pairing.main); if (!bodies) return; for (const body of bodies) { const message = await this.open_(pairing.main, body); if (message) await this.register(pairing, pairing.main, message, epoch); if (pairing.state !== "pending") return; } }
  }
  /** The code pairing: one SPAKE2 run per code. The first share wins; one wrong confirmation burns the code. */
  private async codeStep(pairing: Pairing, body: Msg, epoch: number) {
    const code = pairing.code_!;
    const burn = async () => { if (epoch !== this.epoch || this.pairing !== pairing) return; pairing.state = "failed"; await this.endPairing(); if (epoch === this.epoch && !this.pairing) this.pairing = pairing; };
    try {
      if (body.type === "pake" && code.phase === "wait" && typeof body.msg === "string") {
        code.session = await spake2.start("vault", code.password); code.finished = await spake2.finish(code.session, unb64u(body.msg)); this.live(epoch);
        code.phase = "pake"; await this.link.send(code.slot, "phone", { type: "pake", msg: b64u(code.session.share) });
      } else if (body.type === "confirm" && code.phase === "pake" && typeof body.mac === "string" && code.finished) {
        if (!code.finished.check(unb64u(body.mac))) return burn();
        const S = new Uint8Array(code.finished.secret), main = await this.phoneSlot(S); this.live(epoch);
        const opened = await this.link.open(main); this.live(epoch);
        if (opened.status !== 201) return burn();
        pairing.main = main; code.phase = "done";
        await this.link.send(code.slot, "phone", { type: "confirm", mac: b64u(code.finished.confirm) });
      }
    } catch (error) { if (isLocked(error) || epoch !== this.epoch) return; return burn(); }
  }
  private async register(pairing: Pairing, slot: Slot & { S: Uint8Array }, message: Msg, epoch: number) {
    if (message.type !== "register") return;
    const fail = async (reason: string) => { await this.sendSealed(slot, "phone", { type: "pair-failed", reason }).catch(error => this.note(error)); this.d.log("remote_register", { outcome: reason }); };
    this.live(epoch);
    // The code's end is checked here, as the registration is taken, not only before the slot was read.
    if (this.d.now() >= pairing.expiresAt) { await fail("expired"); await this.endPairing("expired"); return; }
    if (this.phonesList.length >= REMOTE_LIMITS.phones) return fail("limit");
    const checked = checkRegistration(message, slot.pairId, this.origin, this.rpIdHash);
    if ("reason" in checked) return fail(checked.reason);
    const name = cut(typeof message.name === "string" ? message.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim() : "", REMOTE_LIMITS.name) || "Phone", now = this.d.now();
    const phone: Phone = { id: randomUUID(), pairId: slot.pairId, secret: b64u(slot.S), credentialId: checked.credentialId, jwk: checked.jwk, signCount: checked.signCount, name, pairedAt: now, lastSeen: now, family: /iPad|tablet/i.test(name) ? "tablet" : "phone" };
    this.phonesList.push(phone); this.slots.set(phone.id, slot);
    try { await this.persist(); this.live(epoch); }
    catch (error) { if (epoch !== this.epoch) return; this.phonesList = this.phonesList.filter(row => row !== phone); this.slots.delete(phone.id); return fail(isLocked(error) ? "locked" : "failed"); }
    pairing.state = "paired"; pairing.phone = name;
    await this.sendSealed(slot, "phone", { type: "paired", name: this.computer }).catch(error => this.note(error));
    // The slot that did not pair is closed; the one that did is now the phone's.
    for (const other of [pairing.qr, pairing.main, pairing.code_?.slot]) if (other && other.pairId !== slot.pairId) await this.link.close(other);
    pairing.code_ = null; this.d.log("remote_register", { outcome: "paired" });
  }
  // ---- phones ----
  async phones(): Promise<RemotePhone[]> {
    await this.load(); this.key();
    return this.phonesList.map(phone => ({ id: phone.id, name: phone.name, pairedAt: iso(phone.pairedAt), lastSeen: iso(phone.lastSeen), unlock: unlockState(phone), family: familyOf(phone) }));
  }
  /** The person's own name for a device; two may share one. */
  async rename(id: unknown, value: unknown) {
    if (!isPromptId(id) || !isReason(value) || value.trim().length > REMOTE_LIMITS.name) throw new ServiceError("invalid");
    const name = value.trim();
    await this.load(); this.key(); const epoch = this.epoch;
    return this.serial(async () => {
      this.live(epoch);
      const phone = this.phonesList.find(row => row.id === id); if (!phone) throw new ServiceError("not_found", 404);
      const before = { name: phone.name, family: phone.family };
      phone.family = familyOf(phone); phone.name = name;
      try { await this.persist(); } catch (error) { Object.assign(phone, before); throw error; }
      return { ok: true as const };
    });
  }
  /** Tells the phone, closes its slot and forgets it. */
  async remove(id: unknown) {
    if (!isPromptId(id)) throw new ServiceError("invalid");
    await this.load(); this.key(); const epoch = this.epoch;
    return this.serial(async () => {
      this.live(epoch);
      const phone = this.phonesList.find(row => row.id === id), slot = phone && this.slots.get(phone.id); if (!phone || !slot) throw new ServiceError("not_found", 404);
      await this.sendSealed(slot, "phone", { type: "removed" }).catch(() => undefined);
      await this.link.close(slot); this.live(epoch);
      await this.forget(phone); return { ok: true as const };
    });
  }
}
