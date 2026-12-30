import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { atomicJson, readCapped } from "../../client/src/files.ts";
import { DEFAULT_SETTINGS, DEFAULT_TIMING, isConfirmMinutes, isPhoneMinutes, isRequestMinutes, isSettings, isSettingsChange } from "../../client/src/settings.ts";
import type { ConfirmMinutes, ComputerSettings, Settings as Choices, SettingsView, Timing } from "../../client/src/types.ts";
import { ServiceError } from "./errors.ts";

/** The most other computers kept: a sync directory holds no more writers. */
const COMPUTERS = 64;
const FILE_CAP = 32768;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PREFERENCE_KEYS = ["idleMinutes", "lockWithLastApp", "language", "theme", "phoneMinutes", "requestMinutes", "allowMinutes"] as const;
/**
 * Each preference the computers share is a synced record of its own, so a computer that has not seen a change never takes it back by changing another one.
 * A computer's own record has that computer's id.
 */
const PREFERENCE_IDS = new Map<string, Preference>(PREFERENCE_KEYS.map((key, index) => [`5e771465-9a2b-4c1d-8e3f-00000000000${index + 1}`, key]));

export type Values = Choices & Timing;
type Preference = typeof PREFERENCE_KEYS[number];
type Shared = { value: Values[Preference] };
type Other = { id: string; name: string; approveMinutes: ConfirmMinutes };
/** What this computer may publish: `changed` is when the person changed it here and it is not yet in the sync; `always` is published even before anybody changes it. */
export type SyncedRecord = { id: string; value: Shared | { name: string; approveMinutes: ConfirmMinutes }; changed?: number; always: boolean; own: boolean };
/** A settings record as the sync holds it now; `value` is null for a computer that left. */
export type SyncedRow = { id: string; time: number; value: unknown };

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const computerName = (value: unknown): value is string => typeof value === "string" && !!value && value.length <= 60;
const preference = (key: Preference, value: unknown): value is Shared => object(value) && Object.keys(value).join() === "value" && (key === "phoneMinutes" ? isPhoneMinutes(value.value)
  : key === "requestMinutes" || key === "allowMinutes" ? isRequestMinutes(value.value) : isSettings({ ...DEFAULT_SETTINGS, [key]: value.value }));
/** Whether a decrypted settings record has the shape its id asks for. */
export function isSyncedValue(recordId: string, value: unknown) {
  const key = PREFERENCE_IDS.get(recordId);
  return key ? preference(key, value) : object(value) && Object.keys(value).sort().join() === "approveMinutes,name" && computerName(value.name) && isConfirmMinutes(value.approveMinutes);
}
/** Never is the longest time there is. */
const rank = (minutes: ConfirmMinutes) => minutes === null ? Infinity : minutes;
const stamps = (value: unknown) => Object.fromEntries(Object.entries(object(value) ? value : {}).filter(([key, time]) => uuid.test(key) && Number.isSafeInteger(time) && (time as number) >= 0).slice(0, COMPUTERS + PREFERENCE_IDS.size + 1)) as Record<string, number>;

/**
 * The person's choices, kept in <home>/settings.json with the last values applied, so a locked start has them. A missing or unreadable file means the
 * defaults, and a file of the four earlier choices takes the default times; the next change writes a good one.
 */
export class Settings {
  filename: string; private now: () => number;
  value: Values = { ...DEFAULT_SETTINGS, ...DEFAULT_TIMING };
  /** This computer's name, as phones are shown it; the server sets it. */
  name = "Vault";
  private computerId: string = randomUUID(); private stored = false;
  private others = new Map<string, Other>(); private changed: Record<string, number> = {}; private times: Record<string, number> = {};
  private writes: Promise<unknown> = Promise.resolve();
  /** Told before the values change and after, so the service applies them to what is running. */
  onChange?: (when: "before" | "after") => void;
  constructor(home: string, now: () => number = Date.now) { this.filename = join(home, "settings.json"); this.now = now; }
  async load() {
    let file: unknown;
    try { file = JSON.parse(await readCapped(this.filename, FILE_CAP)); } catch { return; }
    if (!object(file)) return;
    const { idleMinutes, lockWithLastApp, language, theme } = file, four = { idleMinutes, lockWithLastApp, language, theme };
    if (!isSettings(four)) return;
    this.value = {
      ...four,
      approveMinutes: isConfirmMinutes(file.approveMinutes) ? file.approveMinutes : DEFAULT_TIMING.approveMinutes,
      phoneMinutes: isPhoneMinutes(file.phoneMinutes) ? file.phoneMinutes : DEFAULT_TIMING.phoneMinutes,
      requestMinutes: isRequestMinutes(file.requestMinutes) ? file.requestMinutes : DEFAULT_TIMING.requestMinutes,
      allowMinutes: isRequestMinutes(file.allowMinutes) ? file.allowMinutes : DEFAULT_TIMING.allowMinutes,
    };
    if (typeof file.computerId === "string" && uuid.test(file.computerId)) { this.computerId = file.computerId; this.stored = true; }
    for (const row of Array.isArray(file.computers) ? file.computers.slice(0, COMPUTERS) : [])
      if (object(row) && typeof row.id === "string" && uuid.test(row.id) && computerName(row.name) && isConfirmMinutes(row.approveMinutes)) this.others.set(row.id, { id: row.id, name: row.name, approveMinutes: row.approveMinutes });
    this.changed = stamps(file.changed); this.times = stamps(file.times);
  }
  get(): SettingsView {
    const own: ComputerSettings = { id: this.computerId, name: this.name, approveMinutes: this.value.approveMinutes, own: true };
    return { ...this.value, computers: [own, ...[...this.others.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)).map(row => ({ ...row, own: false }))] };
  }
  get idleMs() { return this.value.idleMinutes * 60000; }
  get requestMs() { return this.value.requestMinutes * 60000; }
  /** How long this computer's confirmation lasts, and a phone's; null is until Vault locks. */
  get approveMs() { return this.value.approveMinutes === null ? null : this.value.approveMinutes * 60000; }
  get phoneMs() { const minutes = this.value.phoneMinutes === "computer" ? this.value.approveMinutes : this.value.phoneMinutes; return minutes === null ? null : minutes * 60000; }

  /** Whether a change of the times lets a confirmation or a request last longer, which asks for a proof; "never" asks for the master password. */
  loosens(change: Partial<Timing>, computer = this.computerId): "no" | "longer" | "never" {
    let longer = false, never = false;
    const note = (from: number, to: number) => { if (to > from) { longer = true; if (to === Infinity) never = true; } };
    if (change.approveMinutes !== undefined) {
      const current = computer === this.computerId ? this.value.approveMinutes : this.others.get(computer)?.approveMinutes;
      if (current !== undefined) note(rank(current), rank(change.approveMinutes));
    }
    if (change.requestMinutes !== undefined) note(this.value.requestMinutes, change.requestMinutes);
    const phone = change.phoneMinutes, before = this.value.phoneMinutes;
    if (phone === null && before !== null) return "never";
    if (phone !== undefined && phone !== before) {
      // "As the computer" means the time of whichever computer a request comes from: the shortest of them going in, the longest coming out.
      const all = [this.value.approveMinutes, ...[...this.others.values()].map(row => row.approveMinutes)].map(rank);
      note(before === "computer" ? Math.min(...all) : rank(before), phone === "computer" ? Math.max(...all) : rank(phone));
    }
    return never ? "never" : longer ? "longer" : "no";
  }

  /** Every value is validated; the file is replaced atomically before the new choices count. */
  async save(value: unknown): Promise<SettingsView> {
    if (!isSettingsChange(value)) throw new ServiceError("invalid");
    return this.queued(async () => {
      const next: Values = { ...this.value, ...value }, changed = { ...this.changed };
      for (const [recordId, key] of PREFERENCE_IDS) if (next[key] !== this.value[key]) this.mark(changed, recordId);
      if (next.approveMinutes !== this.value.approveMinutes) this.mark(changed, this.computerId);
      await this.write(next, this.others, changed, this.times);
      return this.get();
    });
  }
  /** The time of another computer, or of this one; it reaches the other one with the next round of sync. */
  async setComputer(computer: unknown, approveMinutes: unknown): Promise<SettingsView> {
    if (typeof computer !== "string" || !isConfirmMinutes(approveMinutes)) throw new ServiceError("invalid");
    if (computer === this.computerId) { const { idleMinutes, lockWithLastApp, language, theme } = this.value; return this.save({ idleMinutes, lockWithLastApp, language, theme, approveMinutes }); }
    return this.queued(async () => {
      const row = this.others.get(computer); if (!row) throw new ServiceError("not_found", 404);
      if (row.approveMinutes === approveMinutes) return this.get();
      const changed = { ...this.changed }; this.mark(changed, computer);
      await this.write(this.value, new Map(this.others).set(computer, { ...row, approveMinutes }), changed, this.times);
      return this.get();
    });
  }
  // A change made here is newer than what was last taken from the sync, whatever the other computer's clock said.
  private mark(changed: Record<string, number>, recordId: string) { changed[recordId] = Math.max(this.now(), (this.times[recordId] ?? 0) + 1); }

  /** What this computer publishes. Its id is written before it first leaves the computer, so it never changes. */
  async records(): Promise<SyncedRecord[]> {
    return this.queued(async () => {
      if (!this.stored) await this.write(this.value, this.others, this.changed, this.times);
      return [
        ...[...PREFERENCE_IDS].map(([recordId, key]) => ({ id: recordId, value: { value: this.value[key] }, changed: this.changed[recordId], always: true, own: false })),
        { id: this.computerId, value: { name: this.name, approveMinutes: this.value.approveMinutes }, changed: this.changed[this.computerId], always: true, own: true },
        ...[...this.others.values()].filter(row => this.changed[row.id] !== undefined).map(row => ({ id: row.id, value: { name: row.name, approveMinutes: row.approveMinutes }, changed: this.changed[row.id], always: false, own: false })),
      ];
    });
  }
  /**
   * Takes what the sync holds after a round: the newest wins, with nothing to resolve. A change made here and not yet published stays unless the record is newer,
   * and a computer whose record is gone leaves the list.
   */
  async adopt(rows: SyncedRow[]) {
    return this.queued(async () => {
      const value = { ...this.value }, others = new Map(this.others), changed = { ...this.changed }, times = { ...this.times };
      const held = (recordId: string): unknown => {
        const shared = PREFERENCE_IDS.get(recordId); if (shared) return { value: value[shared] };
        if (recordId === this.computerId) return { name: this.name, approveMinutes: value.approveMinutes };
        const other = others.get(recordId); return other ? { name: other.name, approveMinutes: other.approveMinutes } : null;
      };
      const same = (a: unknown, b: unknown) => object(a) && object(b) && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, item]) => b[key] === item);
      for (const row of rows) {
        const pending = changed[row.id];
        if (pending !== undefined && !same(held(row.id), row.value) && row.time < pending) continue;
        delete changed[row.id]; times[row.id] = row.time;
        if (row.value === null) { others.delete(row.id); continue; }
        if (!isSyncedValue(row.id, row.value)) continue;
        const shared = PREFERENCE_IDS.get(row.id); if (shared) { Object.assign(value, { [shared]: (row.value as Shared).value }); continue; }
        const computer = row.value as Omit<Other, "id">;
        if (row.id === this.computerId) value.approveMinutes = computer.approveMinutes;
        else if (others.has(row.id) || others.size < COMPUTERS) others.set(row.id, { id: row.id, name: computer.name, approveMinutes: computer.approveMinutes });
      }
      const listed = new Set(rows.map(row => row.id));
      for (const recordId of [...others.keys()]) if (!listed.has(recordId) && changed[recordId] === undefined) others.delete(recordId);
      const written = (values: Values, rest: Map<string, Other>, pending: object, seen: object) => JSON.stringify([values, [...rest.values()], pending, seen]);
      if (written(this.value, this.others, this.changed, this.times) !== written(value, others, changed, times)) await this.write(value, others, changed, times);
    });
  }
  /** A computer that left the sync knows no other one. */
  async forget() {
    return this.queued(async () => {
      if (!this.others.size && !Object.keys(this.times).length) return;
      const changed = Object.fromEntries(Object.entries(this.changed).filter(([recordId]) => PREFERENCE_IDS.has(recordId) || recordId === this.computerId));
      await this.write(this.value, new Map(), changed, {});
    });
  }
  private queued<T>(run: () => Promise<T>): Promise<T> { const next = this.writes.catch(() => undefined).then(run); this.writes = next; return next; }
  private async write(value: Values, others: Map<string, Other>, changed: Record<string, number>, times: Record<string, number>) {
    await atomicJson(this.filename, { ...value, computerId: this.computerId, computers: [...others.values()], changed, times });
    this.onChange?.("before");
    this.value = value; this.others = others; this.changed = changed; this.times = times; this.stored = true;
    this.onChange?.("after");
  }
}
