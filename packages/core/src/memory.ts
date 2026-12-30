import { IDLE_MS } from "./model.js";

/** A generation invalidates async decrypts/uploads as soon as lock starts. */
export class VaultMemory {
  private generation = 0;
  private key: CryptoKey | null = null;
  private activity = 0;
  /** Called after a key is opened, so the service can answer whoever waits for an unlock. */
  onOpen?: () => void;
  /** Called after the key is removed, so the service can discard decrypted working data. */
  onLock?: () => void;
  /** While it answers true the vault does not lock for lack of use, and is closed to view from then on. It must not read the key: the idle check asks it. */
  holds?: () => boolean;
  private veiled = false;
  /**
   * The idle time ran out while `holds` answered true: the key stays to answer requests and nothing is to be shown from it, until the person opens the vault
   * again. Once it no longer holds, the vault is expired and locks.
   */
  get closed() { return !this.expired() && this.veiled; }
  constructor(private clock = Date.now, private idleMs: number | null = IDLE_MS) {
    if (idleMs !== null && (!Number.isSafeInteger(idleMs) || idleMs < 0)) throw new Error("invalid");
  }
  /** Closes to view at once, as the idle time does; a vault nothing holds is left as it is. */
  veil() { if (this.key && this.holds?.()) this.veiled = true; }
  get idle() { return this.idleMs; }
  /** Takes effect at once, also for a key that is already open. */
  setIdle(idleMs: number | null) {
    if (idleMs !== null && (!Number.isSafeInteger(idleMs) || idleMs < 0)) throw new Error("invalid");
    this.idleMs = idleMs;
  }
  ticket() { return this.generation; }
  current(ticket: number) { return ticket === this.generation; }
  open(key: CryptoKey, ticket: number) {
    if (!this.current(ticket)) return false;
    this.key = key; this.activity = this.clock(); this.veiled = false;
    try { this.onOpen?.(); } catch {}
    return true;
  }
  touch() {
    if (this.expired()) return false;
    if (!this.veiled) this.activity = this.clock();
    return !!this.key;
  }
  expired() {
    if (!this.key || !this.veiled && (this.idleMs === null || this.clock() - this.activity < this.idleMs)) return false;
    if (!this.holds?.()) return true;
    this.veiled = true; return false;
  }
  get(ticket: number): CryptoKey {
    if (!this.current(ticket) || !this.key || this.expired()) throw new Error("locked");
    return this.key;
  }
  lock() { this.generation++; this.key = null; this.activity = 0; this.veiled = false; try { this.onLock?.(); } catch {} }
}
