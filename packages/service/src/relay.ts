import type { SyncOperation } from "vault-core";
import { places } from "./pair-transport.ts";
import type { PairTransport } from "./pair-transport.ts";

export type Owed = { operation: SyncOperation; path: string };
export const RELAY_WAIT_MS = 15 * 60000, OWED_LIMIT = 1000;

// Which owed operations this computer publishes now. Held ones wait for a destination that is unreachable, or for a late folder to deliver on its own.
export async function relayable(pair: PairTransport, owed: Owed[], busy: Set<string>, now: number, first: Map<string, number>): Promise<{ send: Owed[]; keep: Owed[] }> {
  const send: Owed[] = [], keep: Owed[] = [], listed = new Set<string>();
  const list = async (name: string) => { if (!listed.has(name)) { listed.add(name); try { await pair.list(name); } catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error; } } };
  if (owed.length) await list("writers");
  for (const item of owed) {
    const [, deviceId, generationId, directory] = item.path.split("/"); await list(`writers/${deviceId}`); await list(`writers/${deviceId}/${generationId}/${directory}`);
    if (pair.both(item.path)) continue;
    const lacking = places.filter(place => !pair.has(item.path, place));
    if (lacking.some(place => !pair.writable().includes(place))) { keep.push(item); continue; }
    const at = first.get(item.operation.revision) ?? now; first.set(item.operation.revision, at);
    if (lacking.some(place => pair.knows(place, deviceId, generationId)) && now - at < RELAY_WAIT_MS && !busy.has(item.operation.id.toLowerCase())) keep.push(item); else send.push(item);
  }
  return { send, keep };
}
