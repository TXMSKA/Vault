import { openSync, syncPatterns, SYNC_BLOB_CAP, VaultError } from "vault-core";
import type { SyncBatch, SyncCheckpoint, SyncEntry, SyncOperation } from "vault-core";
import { places } from "./pair-transport.ts";
import type { PairTransport, Place } from "./pair-transport.ts";

const MISSING_LIMIT = 200;
type Own = { datasetId: string; deviceId: string; generationId: string; sequence: number };
type Inventory = { batches: Map<number, string>; envelopes: Map<number, string>; blobs: Set<string>; checkpoints: Map<number, string[]> };
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const chunks = (operations: SyncOperation[]) => operations.flatMap(op => op.record === "entry" && op.value ? (op.value as SyncEntry).chunks : []);
class Stop extends Error {}
// A copy that does not open is no source: what it would have supplied is treated as missing, so the round publishes a numbered checkpoint instead.
const opened = async <T>(open: () => Promise<T>): Promise<T> => { try { return await open(); } catch (error) { if (error instanceof SyntaxError || error instanceof VaultError && ["invalid", "limited"].includes(error.code)) throw Object.assign(new Error("damaged"), { code: "ENOENT" }); throw error; } };

// Brings each writable destination level with this computer's own writer directory in the other one, byte for byte. True when a numbered checkpoint has to be published instead.
export async function catchUp(pair: PairTransport, c: Own, key: CryptoKey): Promise<boolean> {
  const own = `writers/${c.deviceId}/${c.generationId}`, address = (type: "batch" | "checkpoint" | "blob" | "envelope", sequence: number, packageId: string) => ({ datasetId: c.datasetId, deviceId: c.deviceId, generationId: c.generationId, type, sequence, packageId });
  const inventory = async (place: Place): Promise<Inventory> => {
    const list = async (name: string) => { try { return await pair.parts[place]!.list(`${own}/${name}`); } catch (error) { pair.out.add(place); pair.problems.set(place, error); throw new Stop(); } };
    const result: Inventory = { batches: new Map(), envelopes: new Map(), blobs: new Set(), checkpoints: new Map() }, groups = new Map<string, { sequence: number; parts: number; names: string[] }>();
    for (const name of await list("batches")) { const m = syncPatterns.batch.exec(name); if (m) result.batches.set(Number(m[1]), name); }
    for (const name of await list("envelopes")) { const m = syncPatterns.batch.exec(name); if (m) result.envelopes.set(Number(m[1]), name); }
    for (const name of await list("blobs")) { const m = syncPatterns.blob.exec(name); if (m) result.blobs.add(m[1]); }
    for (const name of await list("checkpoints")) { const m = syncPatterns.checkpoint.exec(name); if (!m) continue; const group = groups.get(`${m[1]}-${m[2]}`) ?? { sequence: Number(m[1]), parts: Number(m[4]), names: [] }; group.names.push(name); groups.set(`${m[1]}-${m[2]}`, group); }
    for (const group of groups.values()) if (group.names.length === group.parts && new Set(group.names.map(name => syncPatterns.checkpoint.exec(name)![3])).size === group.parts) result.checkpoints.set(group.sequence, group.names);
    return result;
  };
  const fetch = async (from: Place, path: string, cap?: number) => { try { return await pair.parts[from]!.read(path, cap); } catch (error) { if (missing(error)) throw error; pair.out.add(from); pair.problems.set(from, error); throw new Stop(); } };
  const put = async (to: Place, path: string, bytes: string) => { try { await pair.parts[to]!.write(path, bytes); } catch (error) { pair.dropped.add(to); pair.problems.set(to, error); throw new Stop(); } };
  const level = async (to: Place, from: Place): Promise<boolean> => {
    const target = await inventory(to), source = await inventory(from), top = Math.max(-1, ...target.checkpoints.keys());
    if (top < 0) return c.sequence > 0 || source.checkpoints.size > 0 || source.batches.size > 0;
    const blobs = async (ids: string[]) => { for (const id of ids) { if (target.blobs.has(id)) continue; const path = `${own}/blobs/${id}.vsync`, bytes = await fetch(from, path, SYNC_BLOB_CAP); await opened(() => openSync(key, address("blob", 0, id), bytes)); await put(to, path, bytes); target.blobs.add(id); } };
    const envelope = async (sequence: number) => { const name = source.envelopes.get(sequence); if (!name || target.envelopes.has(sequence)) return; const path = `${own}/envelopes/${name}`, bytes = await fetch(from, path, 4096), m = syncPatterns.batch.exec(name)!; await opened(async () => { const v = JSON.parse(bytes); return openSync(key, address("envelope", sequence, m[2]), JSON.stringify({ format: v.format, version: v.version, sealed: v.sealed })); }); await put(to, path, bytes); target.envelopes.set(sequence, name); };
    const missingBatches: number[] = []; for (let sequence = top + 1; sequence <= c.sequence; sequence++) if (!target.batches.has(sequence)) missingBatches.push(sequence);
    if (missingBatches.length > MISSING_LIMIT) return true;
    for (const sequence of missingBatches) {
      const name = source.batches.get(sequence);
      if (name) { const path = `${own}/batches/${name}`, bytes = await fetch(from, path), batch = await opened(() => openSync(key, address("batch", sequence, syncPatterns.batch.exec(name)![2]), bytes)) as SyncBatch; await blobs(chunks(batch.operations)); await put(to, path, bytes); await envelope(sequence); continue; }
      const parts = source.checkpoints.get(sequence); if (!parts) return true;
      const held: [string, string][] = [], wanted: string[] = [];
      for (const part of parts) { const path = `${own}/checkpoints/${part}`, bytes = await fetch(from, path), m = syncPatterns.checkpoint.exec(part)!, value = await opened(() => openSync(key, address("checkpoint", sequence, m[2]), bytes)) as SyncCheckpoint; wanted.push(...chunks([...value.records, ...(value.kept ?? []).map(item => item.operation)])); held.push([path, bytes]); }
      await blobs(wanted); for (const [path, bytes] of held) await put(to, path, bytes);
    }
    for (let sequence = top + 1; sequence <= c.sequence; sequence++) if (target.batches.has(sequence)) await envelope(sequence);
    return false;
  };
  let numbered = false;
  for (const to of pair.writable()) {
    const from = places.find(place => place !== to)!; if (!pair.reachable().includes(from)) continue;
    try { if (await level(to, from)) numbered = true; }
    catch (error) { if (missing(error)) numbered = true; else if (!(error instanceof Stop)) throw error; }
  }
  return numbered;
}
