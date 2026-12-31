import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { VaultMemory } from "vault-core";
import { ServiceError } from "./errors.ts";
import { holds } from "./secrets.ts";
import { isBrowserId } from "../../client/src/agents.ts";
/**
 * `requestOnly`: the presence of the app's small request window (started for prompts), which never decides a lock when it goes.
 * `passive`: a browser, which also does not count as an app still there, so it never keeps Vault open.
 */
type Presence = { app: string; until: number; requestOnly: boolean; passive?: boolean };
/** One confirmation: it holds while the key opened by it is still the current one. `seen` is the latest time it was checked, so a clock set back ends it. */
type Proof = { ticket: number; at: number; seen: number };
/** A console's confirmation, known only by the hash of the random pass its one process holds. */
type Pass = Proof & { hash: Buffer };
/** How far the clock may be found earlier than at the last check before a confirmation is dropped. */
const CLOCK_SLACK_MS = 5000;
/** The console processes that can hold a confirmation at once. */
const PASSES = 8;
const hashOf = (pass: string) => createHash("sha256").update(pass).digest();
export const DISCONNECTED_MS = 10 * 60 * 1000;
export class Lifecycle {
  memory: VaultMemory; now: () => number; ttl: number; presences = new Map<string, Presence>();
  /** Whether the vault locks when the last app leaves, expires or is revoked; when false, only the idle time locks it. */
  lockWithLastApp = true;
  private absentSince: number;
  private proof: Proof | null = null;
  /** How long a confirmation lasts: 0 is none at all, null until Vault locks. */
  private approveMs: number | null = 15 * 60 * 1000;
  private passes = new Map<string, Pass>();
  /** Whether "everything" is being approved in advance: it keeps the vault serving, so no app that goes locks it. */
  kept?: () => boolean;
  /** Whether a phone's confirmation stands: like the app's, it keeps the idle time from locking. */
  phoneHolds?: () => boolean;
  /** The person closed Vault's app (not a request window, and not an app that only stopped answering). */
  onClosed?: () => void;
  /** A lock for the last app that "everything" put off. */
  private putOff = false;
  /** Called when a presence of an app ends, by leaving, expiring or being revoked. */
  onGone?: (app: string) => void;
  constructor(memory: VaultMemory, now = Date.now, ttl = 60000) {
    this.memory = memory; this.now = now; this.ttl = ttl; this.absentSince = now();
    // While a confirmation stands the idle time closes Vault to view instead of locking it; a lock by hand, by Windows, by sleep or by the last app closing still locks.
    memory.holds = () => !!this.proof && this.stands(this.proof) || !!this.kept?.() || !!this.phoneHolds?.();
  }
  /** Whether any app that counts for the lock is there. */
  private counted() { return [...this.presences.values()].some(presence => !presence.passive); }
  present(app: string, session: string, requestOnly = false, passive = false) {
    this.check();
    const previous = this.presences.get(session); if (previous && previous.app !== app) throw new ServiceError("forbidden", 403);
    if (!previous && this.presences.size >= 200) throw new ServiceError("limited", 429);
    this.presences.set(session, { app, until: this.now() + this.ttl, requestOnly, ...passive ? { passive } : {} }); if (!passive) this.putOff = false;
  }
  /** The lock for the last app, unless "everything" holds: then it waits for its end. */
  private lastGone() { if (this.kept?.()) this.putOff = true; else this.memory.lock(); }
  /** "Everything" ended with the vault open: a lock it put off applies now, and so does an idle time that ran out meanwhile. */
  settle() {
    if (this.putOff && !this.counted() && this.lockWithLastApp) this.memory.lock();
    this.putOff = false; this.check(false);
  }
  private gone(presence: Presence) { try { this.onGone?.(presence.app); } catch {} }
  leave(app: string, session: string, passive = false) {
    const previous = this.presences.get(session); if (previous && previous.app !== app) throw new ServiceError("forbidden", 403);
    this.presences.delete(session); if (previous) this.passes.delete(session); if (previous && !this.presences.size) this.absentSince = this.now();
    if (previous && previous.app === "vault-app" && !previous.requestOnly) this.onClosed?.();
    if (previous) this.gone(previous);
    // Closing a request window never locks the vault; the idle time and Windows lock do.
    if (!passive && !this.counted() && this.lockWithLastApp && !previous?.requestOnly) this.lastGone();
  }
  revoke(app: string) {
    const hadPresence = this.presences.size > 0, removed: Presence[] = [];
    for (const [session, presence] of this.presences) if (presence.app === app) { this.presences.delete(session); this.passes.delete(session); removed.push(presence); }
    if (hadPresence && !this.presences.size) this.absentSince = this.now();
    for (const presence of removed) this.gone(presence);
    if (!isBrowserId(app) && !this.counted() && this.lockWithLastApp) this.lastGone();
  }
  check(hold = true) {
    let expired = false, lastExpiry = this.absentSince, deciding = false; const gone: Presence[] = [];
    for (const [session, presence] of this.presences) if (presence.until <= this.now()) { this.presences.delete(session); this.passes.delete(session); gone.push(presence); expired = true; deciding ||= !presence.requestOnly; lastExpiry = Math.max(lastExpiry, presence.until); }
    if (expired && !this.presences.size) this.absentSince = lastExpiry;
    for (const presence of gone) this.gone(presence);
    const last = deciding && !this.counted() && this.lockWithLastApp;
    if (this.memory.expired()) this.memory.lock();
    else if (last) this.lastGone();
    // Only a memory that has not expired is kept alive; touch() cannot revive one that has.
    // A Cosmic password probe passes false so the call itself does not keep the key alive.
    else if (hold && [...this.presences.values()].some(presence => holds(presence.app))) this.memory.touch();
  }
  /** A new length applies to the confirmation that stands; one that already ran out stays out. */
  setApprove(ms: number | null) {
    this.proofValid(); for (const session of [...this.passes.keys()]) this.passed(session);
    this.approveMs = ms;
    if (ms === 0) { this.proof = null; this.passes.clear(); }
  }
  /** Records that the person proved themselves by Vault's own app (a password or Windows Hello, an unlock or an approval). */
  proved() { this.proof = this.confirmation(); }
  private confirmation(): Proof | null {
    if (this.approveMs === 0) return null;
    try { const ticket = this.memory.ticket(), at = this.now(); this.memory.get(ticket); return { ticket, at, seen: at }; } catch { return null; }
  }
  /** No lock since it, its time not over, and a clock that did not go back. */
  private stands(proof: Proof) {
    const now = this.now();
    if (!this.memory.current(proof.ticket) || now < proof.seen - CLOCK_SLACK_MS || this.approveMs !== null && now - proof.at >= this.approveMs) return false;
    proof.seen = Math.max(proof.seen, now); return true;
  }
  /** Whether the confirmation still stands. It counts from when it was given; using it does not extend it. */
  proofValid() {
    const proof = this.proof; if (!proof) return false;
    if (this.stands(proof)) try { this.memory.get(proof.ticket); return true; } catch {}
    this.proof = null; return false;
  }
  /** A console that just proved the person gets a pass of its own, tied to its presence; none when a confirmation does not last. */
  issuePass(session: string): string | undefined {
    const given = this.confirmation(); if (!given || this.presences.get(session)?.app !== "vault-cli") return;
    this.passes.delete(session); for (const old of [...this.passes.keys()].slice(0, Math.max(0, this.passes.size - PASSES + 1))) this.passes.delete(old);
    const pass = randomBytes(32).toString("base64url"); this.passes.set(session, { ...given, hash: hashOf(pass) }); return pass;
  }
  private passed(session: string) {
    const held = this.passes.get(session); if (!held) return null;
    if (this.presences.get(session)?.app === "vault-cli" && this.stands(held)) try { this.memory.get(held.ticket); return held; } catch {}
    this.passes.delete(session); return null;
  }
  /** Whether this process's pass is the one it was given and still stands. */
  usePass(session: string, pass: string) { const held = this.passed(session); return !!held && timingSafeEqual(held.hash, hashOf(pass)); }
  shouldExit() {
    this.check(); if (this.presences.size || this.now() - this.absentSince < DISCONNECTED_MS) return false;
    try { this.memory.get(this.memory.ticket()); return false; } catch { return true; }
  }
  /** Whether the app has a live presence. */
  has(app: string) { this.check(); return [...this.presences.values()].some(presence => presence.app === app); }
  requirePresence(app: string, hold = true) { this.check(hold); if (![...this.presences.values()].some(presence => presence.app === app)) throw new ServiceError("not_present", 403); }
}
