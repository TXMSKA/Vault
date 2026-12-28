import { join } from "node:path";
import { rename } from "node:fs/promises";
import { readCapped, atomicJson } from "../../client/src/files.ts";
import { appIdPattern } from "../../client/src/paths.ts";
import type { Apps } from "./secrets.ts";
import type { Vault } from "./vault.ts";
import { object, ServiceError } from "./errors.ts";

/** A permission a pick approval is granting before it saves the entry: ids only, no value. Alone it exposes nothing, because the app is not yet in the entry's apps. */
export type PickRecord = { app: string; entry: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const same = (a: PickRecord, b: PickRecord) => a.app === b.app && a.entry.toLowerCase() === b.entry.toLowerCase();
const permission = (record: PickRecord) => `key:${record.entry.toLowerCase()}` as const;

/**
 * The journal of permissions a pick approval has granted and not yet committed, in `secrets/pick.json`.
 * The commit point of an approval is the save of the entry with the app in its apps; a record whose app is in the entry's apps is a pick that finished.
 */
export class PickJournal {
  records: PickRecord[] = []; private filename = ""; private writing: Promise<unknown> = Promise.resolve();
  /** An unreadable file is moved aside and reported: a leftover permission is harmless without the entry's apps. */
  async load(home: string, note: (outcome: string) => void) {
    this.filename = join(home, "secrets", "pick.json");
    try {
      const value = object(JSON.parse(await readCapped(this.filename, 512 * 1024)), "records,version"), list = value.records;
      if (value.version !== 1 || !Array.isArray(list) || list.length > 1000) throw new ServiceError("invalid");
      this.records = list.map((row: unknown): PickRecord => {
        const r = object(row, "app,entry");
        if (typeof r.app !== "string" || !appIdPattern.test(r.app) || typeof r.entry !== "string" || !uuid.test(r.entry)) throw new ServiceError("invalid");
        return { app: r.app, entry: r.entry.toLowerCase() };
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      this.records = []; note("unreadable"); await rename(this.filename, `${this.filename}.bad-${Date.now()}`).catch(() => undefined);
    }
  }
  has(record: PickRecord) { return this.records.some(row => same(row, record)); }
  async drain() { await this.writing.catch(() => undefined); }
  private flush() { return this.writing = this.writing.catch(() => undefined).then(() => atomicJson(this.filename, { version: 1, records: this.records })); }
  /** At shutdown: waits, for at most `ms`, for the write in flight, so an old service never writes after the next one has the lock. */
  async settle(ms = 3000) { let timer: NodeJS.Timeout | undefined; try { await Promise.race([this.writing.catch(() => undefined), new Promise(done => { timer = setTimeout(done, ms); })]); } finally { clearTimeout(timer); } }
  /** Written before the permission is granted; if it cannot be written nothing was granted. */
  async add(record: PickRecord) {
    const before = this.records; this.records = [...before.filter(row => !same(row, record)), record];
    try { await this.flush(); } catch (error) { this.records = before; throw error; }
  }
  /** Out of memory at once; a record that stays on disk is harmless, because recovery keeps the permission of a key the app is listed in. */
  drop(record: PickRecord) { this.records = this.records.filter(row => !same(row, record)); return this.flush().catch(() => undefined); }
  /** The approval failed before its commit: take back the permission it granted. If that fails the record stays and recovery takes it back later. */
  async undo(apps: Apps, record: PickRecord) { try { await apps.revoke(record.app, permission(record)); await this.drop(record); } catch { /* stays recorded */ } }
  /**
   * Rule: needs no vault key to start, but the decision needs the entry, so it is taken only while the vault is open (each open, and before an approval for the same app and entry).
   * A record whose app is in the entry's apps is a pick that finished: the record is dropped and the permission kept. Any other record (not listed, or the entry gone) is revoked.
   * While the vault is locked nothing is decided and the record waits for the next open; meanwhile the permission alone shows and reads nothing.
   * Always called inside the service's serial queue, so it never interleaves with a key read, a grant or an approval.
   */
  async recover(apps: Apps, vault: Vault, only?: PickRecord) {
    for (const record of this.records.filter(row => !only || same(row, only))) {
      let listed: boolean; try { listed = await vault.listed(record.app, record.entry); } catch { return; }
      if (listed) await this.drop(record); else await this.undo(apps, record);
    }
  }
}
