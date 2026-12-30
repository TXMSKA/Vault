import type { EntrySummary, Family } from "../shared/api.js";
import type { Filter } from "./filter.ts";
import { forgetPictures } from "./tile.ts";
export type SettingsAnchor = "account" | "security" | "phones" | "apps" | "data" | "general";
/**
 * Where the person is in the open vault: the page, the list with its search and filter, the entry that is open and what is being done to it. It lives as long as
 * the vault stays open; a rebuilt screen (a change of language, say) picks up where it was. No value that is secret is ever in it.
 */
export const session = {
  page: "list" as "list" | "generator" | "settings" | "import" | "export",
  /** The page the import was opened from, which its back button returns to. */
  from: "list" as "list" | "settings",
  settingsAnchor: "account" as SettingsAnchor,
  /** In one column, whether a category is open over the list of categories. */
  settingsOpen: false,
  accountIssue: undefined as string | undefined,
  /** Where the export page of an open vault returns to, and what it does once the copy is saved; the page that opened it sets both. */
  export: undefined as { back(): void; saved(): void } | undefined,
  /** The copy was just saved: Settings says so once, where the export started. */
  saved: false,
  entries: [] as EntrySummary[],
  loaded: false,
  search: "",
  filter: "all" as Filter,
  selected: undefined as string | undefined,
  /** The person opened the entry or form, rather than the desktop preview selecting the first row. */
  detailOpen: false,
  mode: "view" as "view" | "edit" | "new",
  kind: undefined as Family | undefined,
  /** Whether the first list was already shown, so that the first entry opens by itself once and not after the person closed it. */
  started: false,
  /** The first-open flag of the main process was already dismissed by the first list of this run. */
  tourDone: false,
  /** The list asked for while the vault was opening, so that the list is drawn as soon as both are ready. */
};
/** The page in view or the one the import page returns to. */
export const origin = (): "list" | "settings" => session.page === "settings" ? "settings" : session.page === "list" || session.page === "generator" ? "list" : session.from;
export function resetSession() {
  forgetPictures();
  session.page = "list"; session.from = "list"; session.entries = []; session.loaded = false; session.search = ""; session.filter = "all"; session.selected = undefined;
  session.mode = "view"; session.kind = undefined; session.detailOpen = false; session.started = false; session.settingsOpen = false; session.settingsAnchor = "account"; session.accountIssue = undefined; session.export = undefined; session.saved = false;
}
