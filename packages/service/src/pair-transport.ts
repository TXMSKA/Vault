import { SYNC_BLOB_CAP, SYNC_PACKAGE_CAP, VaultError } from "vault-core";
import { ServiceError } from "./errors.ts";
import { copyProblem } from "./quantum.ts";
import type { SyncTransport } from "./sync.ts";

export type Place = "folder" | "cosmic";
export const places: Place[] = ["folder", "cosmic"];
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
// A copy that is absent or damaged only rules that copy out; any other failure rules the whole destination out of the round.
const damaged = (error: unknown) => missing(error) || error instanceof VaultError && ["invalid", "limited"].includes(error.code) || error instanceof ServiceError && error.code === "local_changed";

// The folder and Cosmic as one transport. `out` and `problems` belong to the engine, so a round restarted without a destination keeps leaving it out.
export class PairTransport implements SyncTransport {
  readonly dropped = new Set<Place>();
  readonly touched = new Set<Place>();
  required: Place | null = null;
  private lists = new Map<string, Partial<Record<Place, Set<string>>>>();
  private made = new Map<string, Set<Place>>();
  readonly key: string; readonly parts: Record<Place, SyncTransport | null>; readonly out: Set<Place>; readonly problems: Map<Place, unknown>; readonly readOnly: Set<Place>;
  private own: string; private authentic: (path: string, bytes: string) => Promise<boolean>;
  // `own` is the directory of this computer's writer; `authentic` says whether bytes open as the package of that path.
  constructor(key: string, parts: Record<Place, SyncTransport | null>, out: Set<Place>, problems: Map<Place, unknown>, readOnly: Set<Place>, own: string, authentic: (path: string, bytes: string) => Promise<boolean>) { this.key = key; this.parts = parts; this.out = out; this.problems = problems; this.readOnly = readOnly; this.own = own; this.authentic = authentic; }
  reachable(): Place[] { return places.filter(place => this.parts[place] && !this.out.has(place)); }
  writable(): Place[] { return this.reachable().filter(place => !this.readOnly.has(place) && !this.dropped.has(place)); }
  private fail(place: Place, error: unknown) { this.problems.set(place, error); this.out.add(place); if (error instanceof ServiceError && copyProblem(error.code)) throw error; if (this.touched.has(place)) throw new ServiceError("sync_changed", 503); }
  async list(name: string, allowMissingRoot = false): Promise<string[]> {
    const found = new Map<Place, string[]>(); let failure: unknown;
    for (const place of this.reachable()) {
      try { found.set(place, await this.parts[place]!.list(name, allowMissingRoot)); this.touched.add(place); }
      catch (error) { failure = error; this.fail(place, error); }
    }
    if (!found.size) throw failure ?? new ServiceError("sync_unavailable", 503);
    this.lists.set(name, Object.fromEntries([...found].map(([place, names]) => [place, new Set(names)])));
    return [...new Set([...found.values()].flat())].sort();
  }
  // Every readable copy of a package, folder first. The caller keeps the first that authenticates.
  async *copies(name: string, cap?: number, note: (error: unknown) => void = () => {}): AsyncGenerator<string> {
    for (const place of this.reachable()) {
      let bytes: string;
      try { bytes = await this.parts[place]!.read(name, cap); this.touched.add(place); }
      catch (error) { note(error); if (!damaged(error)) this.fail(place, error); continue; }
      yield bytes;
    }
  }
  async read(name: string, cap?: number): Promise<string> {
    let failure: unknown;
    for await (const bytes of this.copies(name, cap, error => { failure ??= error; })) return bytes;
    throw failure ?? Object.assign(new Error("missing"), { code: "ENOENT" });
  }
  beginCommit(required: Place | null) { this.dropped.clear(); this.made.clear(); this.required = required; }
  // The same bytes under the same name in every writable destination. One that fails is left out for the rest of the commit; the commit needs one that took every package.
  async write(name: string, bytes: string, dataset = false): Promise<boolean> {
    let created = false, confirmed = 0, failure: unknown;
    for (const place of this.writable()) {
      try {
        if (await this.put(place, name, bytes, dataset)) { created = true; this.made.set(name, (this.made.get(name) ?? new Set()).add(place)); }
        confirmed++; this.touched.add(place);
      } catch (error) { failure = error; this.problems.set(place, error); if (place === this.required || error instanceof ServiceError && copyProblem(error.code)) throw error; this.dropped.add(place); }
    }
    // Nothing was writable: a destination kept read-only for want of a plan is why, and the engine answers that with its read-only round.
    if (!confirmed) throw failure ?? new ServiceError(this.readOnly.has("cosmic") && this.reachable().includes("cosmic") ? "sync_plan_required" : "sync_unavailable", this.readOnly.has("cosmic") ? 403 : 503);
    return created;
  }
  // A copy of this computer's own package that does not open is a damaged one: it is removed and the good bytes written once. One that opens and differs is a real conflict.
  private async put(place: Place, name: string, bytes: string, dataset: boolean): Promise<boolean> {
    const part = this.parts[place]!;
    try { return await part.write(name, bytes, dataset); }
    catch (error) {
      if (!(error instanceof VaultError && error.code === "conflict") || name === "dataset.vsync" || !name.startsWith(this.own)) throw error;
      let held: string | null = null;
      try { held = await part.read(name, name.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP); } catch (failure) { if (!damaged(failure)) throw error; }
      if (held !== null && await this.authentic(name, held)) throw error;
      try { await part.remove(name); } catch (failure) { if (!missing(failure)) throw failure; }
      return part.write(name, bytes);
    }
  }
  // A package this commit created is withdrawn only where it was created. Anything else is garbage of a destination that took the whole commit.
  async remove(name: string, dataset = false): Promise<void> {
    const only = this.made.get(name);
    for (const place of only ? [...only] : this.writable()) {
      try { await this.parts[place]!.remove(name, dataset); }
      catch (error) { if (!missing(error) && !(only && (this.dropped.has(place) || this.out.has(place)))) throw error; }
    }
  }
  has(path: string, place: Place) { const at = path.lastIndexOf("/"); return this.lists.get(path.slice(0, at))?.[place]?.has(path.slice(at + 1)) === true; }
  both(path: string) { return places.every(place => this.has(path, place)); }
  listed(place: Place, name: string): string[] | undefined { const names = this.lists.get(name)?.[place]; return names && [...names]; }
  knows(place: Place, deviceId: string, generationId: string) { return this.lists.get(`writers/${deviceId}`)?.[place]?.has(generationId) === true; }
}
