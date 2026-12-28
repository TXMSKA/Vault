import { VaultClientError } from "../../client/src/index.ts";
import type { Client, EntryRow } from "../../client/src/types.ts";
/** The entry a person names: its id, or its exact title (any letter case) when one entry has it. Several with the title is `ambiguous`; none is `not_found`. */
export async function findEntry(api: Client, ref: string): Promise<EntryRow> {
  const rows = await api.entries.list(), lower = ref.toLowerCase();
  const byId = rows.find(row => row.entry.id.toLowerCase() === lower); if (byId) return byId;
  const named = rows.filter(row => row.entry.title.toLowerCase() === lower);
  if (named.length > 1) throw new VaultClientError("ambiguous");
  if (!named.length) throw new VaultClientError("not_found");
  return named[0];
}
