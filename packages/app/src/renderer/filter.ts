import type { EntrySummary, Family, PinResult } from "../shared/api.js";
/** What the list shows: everything, the pinned entries, or one family. */
export type Filter = "all" | "pinned" | "passkey" | Family;
export const FILTERS: readonly Filter[] = ["all", "pinned", "key", "passkey", "card", "note", "env", "ssh", "signing"];
/** A filter this version offers; anything else, such as a kind of an older version, is everything. */
export const known = (filter: string): Filter => (FILTERS as readonly string[]).includes(filter) ? filter as Filter : "all";
/** The entries that show for a filter and a search, pinned first. A search looks through every entry, whatever the filter says. Each group keeps the order received. */
export function visible(entries: readonly EntrySummary[], filter: Filter | string, search: string): EntrySummary[] {
  const wanted = known(filter);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? entries.filter(entry => words.every(word => entry.search.includes(word)))
    : entries.filter(entry => wanted === "all" || (wanted === "pinned" ? entry.favorite : wanted === "passkey" ? entry.passkey : entry.kind === wanted));
  return [...shown.filter(entry => entry.favorite), ...shown.filter(entry => !entry.favorite)];
}
/** A pin that only read a newer version must leave the form's conflict check intact. */
export function rebased(base: { version: number; favorite: boolean }, next: PinResult & { favorite: boolean }) {
  return next.wrote && next.from === base.version ? { version: next.version, favorite: next.favorite } : base;
}
/** How many rows at the top of a result are pinned. */
export function pinnedCount(shown: readonly EntrySummary[]): number { return shown.filter(entry => entry.favorite).length; }
/** The number behind each line of the filter menu. */
export function counts(entries: readonly EntrySummary[]): Record<Filter, number> {
  const result = Object.fromEntries(FILTERS.map(filter => [filter, 0])) as Record<Filter, number>;
  for (const entry of entries) { result.all++; if (entry.favorite) result.pinned++; if (entry.passkey) result.passkey++; if (Object.hasOwn(result, entry.kind)) result[entry.kind]++; }
  return result;
}
