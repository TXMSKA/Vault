import { VaultMemory } from "vault-core";
import { ServiceError } from "./errors.ts";
import { holds } from "./secrets.ts";
/** `requestOnly`: the presence of the app's small request window (started for prompts), which never decides a lock when it goes. */
type Presence = { app: string; until: number; requestOnly: boolean };
/** The one proof the person gave by Vault's own app in this sitting: it holds while the key opened by it is still the current one. */
type Proof = { ticket: number; at: number };
export const DISCONNECTED_MS = 10 * 60 * 1000;
export class Lifecycle {
  memory: VaultMemory; now: () => number; ttl: number; presences = new Map<string, Presence>();
  /** Whether the vault locks when the last app leaves, expires or is revoked; when false, only the idle time locks it. */
  lockWithLastApp = true;
  private absentSince: number;
  private proof: Proof | null = null;
  /** Called when a presence of an app ends, by leaving, expiring or being revoked. */
  onGone?: (app: string) => void;
  constructor(memory: VaultMemory, now = Date.now, ttl = 60000) { this.memory = memory; this.now = now; this.ttl = ttl; this.absentSince = now(); }
  present(app: string, session: string, requestOnly = false) {
    this.check();
    const previous = this.presences.get(session); if (previous && previous.app !== app) throw new ServiceError("forbidden", 403);
    if (!previous && this.presences.size >= 200) throw new ServiceError("limited", 429);
    this.presences.set(session, { app, until: this.now() + this.ttl, requestOnly });
  }
  private gone(presence: Presence) { if (presence.requestOnly && presence.app === "vault-app") this.proof = null; try { this.onGone?.(presence.app); } catch {} }
  leave(app: string, session: string) {
    const previous = this.presences.get(session); if (previous && previous.app !== app) throw new ServiceError("forbidden", 403);
    this.presences.delete(session); if (previous && !this.presences.size) this.absentSince = this.now();
    if (previous) this.gone(previous);
    // Closing a request window never locks the vault; the idle time and Windows lock do.
    if (!this.presences.size && this.lockWithLastApp && !previous?.requestOnly) this.memory.lock();
  }
  revoke(app: string) {
    const hadPresence = this.presences.size > 0, removed: Presence[] = [];
    for (const [session, presence] of this.presences) if (presence.app === app) { this.presences.delete(session); removed.push(presence); }
    if (hadPresence && !this.presences.size) this.absentSince = this.now();
    for (const presence of removed) this.gone(presence);
    if (!this.presences.size && this.lockWithLastApp) this.memory.lock();
  }
  check(hold = true) {
    let expired = false, lastExpiry = this.absentSince, deciding = false; const gone: Presence[] = [];
    for (const [session, presence] of this.presences) if (presence.until <= this.now()) { this.presences.delete(session); gone.push(presence); expired = true; deciding ||= !presence.requestOnly; lastExpiry = Math.max(lastExpiry, presence.until); }
    if (expired && !this.presences.size) this.absentSince = lastExpiry;
    for (const presence of gone) this.gone(presence);
    if (this.memory.expired() || deciding && !this.presences.size && this.lockWithLastApp) this.memory.lock();
    // Only a memory that has not expired is kept alive; touch() cannot revive one that has.
    // A Cosmic password probe passes false so the call itself does not keep the key alive.
    else if (hold && [...this.presences.values()].some(presence => holds(presence.app))) this.memory.touch();
  }
  /** Records that the person proved themselves by Vault's own app (a password or Windows Hello, an unlock or an approval). */
  proved() { try { this.memory.get(this.memory.ticket()); this.proof = { ticket: this.memory.ticket(), at: this.now() }; } catch { this.proof = null; } }
  /** Whether that proof still stands: no lock since, and less than the idle time ago. Without an idle time it stands until a lock. */
  proofValid() {
    const proof = this.proof; if (!proof) return false;
    const idle = this.memory.idle;
    if (!this.memory.current(proof.ticket) || idle !== null && this.now() - proof.at >= idle) { this.proof = null; return false; }
    try { this.memory.get(proof.ticket); return true; } catch { this.proof = null; return false; }
  }
  shouldExit() {
    this.check(); if (this.presences.size || this.now() - this.absentSince < DISCONNECTED_MS) return false;
    try { this.memory.get(this.memory.ticket()); return false; } catch { return true; }
  }
  /** Whether the app has a live presence. */
  has(app: string) { this.check(); return [...this.presences.values()].some(presence => presence.app === app); }
  requirePresence(app: string, hold = true) { this.check(hold); if (![...this.presences.values()].some(presence => presence.app === app)) throw new ServiceError("not_present", 403); }
}
