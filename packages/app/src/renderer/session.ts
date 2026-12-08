import type { EntrySummary, Kind } from "../shared/api.js";
import type { Filter } from "./filter.ts";
import { forgetPictures } from "./tile.ts";
/**
 * Where the person is in the open vault: the page, the list with its search and filter, the entry that is open and what is being done to it. It lives as long as
 * the vault stays open; a rebuilt screen (a change of language, say) picks up where it was. No value that is secret is ever in it.
 */
export const session = {
  page: "list" as "list" | "settings" | "sync" | "import",
  /** The page the import or sync page was opened from, which its back button returns to. */
  from: "list" as "list" | "settings",
  entries: [] as EntrySummary[],
  loaded: false,
  search: "",
  filter: "all" as Filter,
  selected: undefined as string | undefined,
  /** The person opened the entry or form, rather than the desktop preview selecting the first row. */
  detailOpen: false,
  mode: "view" as "view" | "edit" | "new",
  kind: undefined as Kind | undefined,
  /** Whether the first list was already shown, so that the first entry opens by itself once and not after the person closed it. */
  started: false,
  /** The tips on screen: none, the first card or the second. */
  tips: 0 as 0 | 1 | 2,
  /** The tips shown on their own for the first time in this run. */
  tipsShown: false,
};
/** The page that a page opened now returns to: the one in view, or, from the import or sync page, the one that page returns to. */
export const origin = (): "list" | "settings" => session.page === "list" || session.page === "settings" ? session.page : session.from;
export function resetSession() {
  forgetPictures();
  session.page = "list"; session.entries = []; session.loaded = false; session.search = ""; session.filter = "all"; session.selected = undefined;
  session.mode = "view"; session.kind = undefined; session.detailOpen = false; session.started = false; session.tips = 0;
}
