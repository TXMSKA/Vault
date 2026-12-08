import type { EntryView, Kind } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { entryPane } from "./entry.ts";
import { tile } from "./tile.ts";
import type { EntryPane } from "./entry.ts";
import { counts, FILTERS, pinnedCount, visible } from "./filter.ts";
import type { Filter } from "./filter.ts";
import { formPane } from "./form.ts";
import type { FormPane } from "./form.ts";
import { icon, mark } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { ADD_ORDER, KIND_GLYPH } from "./kinds.ts";
import { listSeparator } from "./list-split.ts";
import { closePopovers, closePopoversIn, openMenu, opened } from "./menu.ts";
import { clearToast, confirm, showToast } from "./overlays.ts";
import { button, heading, iconButton, reason } from "./parts.ts";
import { session } from "./session.ts";
import { openImport } from "./import.ts";
import { tipsCard } from "./tips.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";
const SHORT_TOAST = 5000, UNDO_TOAST = 9000, REFRESH_MS = 15000;
/**
 * The open vault: the list with its search, its filter and its add button on the left, and on the right the entry that is open, the form that adds or edits one, or
 * the empty state. It keeps nothing that is secret: the rows and the open entry come from the main process without secret values, and a value is asked for when
 * the person reveals or copies it.
 */
export function listScreen(context: Context): HTMLElement {
  const { t } = context;
  let pane: EntryPane | undefined, form: FormPane | undefined, token = 0;
  const search = h("input", { type: "text", name: "search", placeholder: t.search, "aria-label": t.search, autocomplete: "off", spellcheck: "false", value: session.search });
  const clearSearch = iconButton("x", t.clearSearch, () => { search.value = ""; typed(); search.focus(); }, 14);
  clearSearch.classList.add("clear");
  const addButton = h("button", { class: "add", type: "button", "aria-label": t.addEntry, title: t.addEntry, "aria-haspopup": "menu", "aria-expanded": "false" }, icon("plus", 18, 2.4));
  const filterName = h("span", {}, ""), count = h("span", { class: "count" }, "");
  const filterButton = h("button", { class: "filter", type: "button", "aria-haspopup": "menu", "aria-expanded": "false" }, filterName, icon("chevronDown", 14));
  const filterRow = div("filterrow", filterButton, div("fill"), count), rows = div("rows");
  const narrow = matchMedia("(width < 560px)");
  const back = button(t.back, { glyph: "arrowLeft", onclick: () => { void guard(returnToList); } });
  back.classList.add("back");
  const content = div("pane"), detail = h("section", { class: "detail", "aria-label": t.entriesLabel }, back, content);
  const aside = h("aside", { class: "list", id: "entry-list", "aria-label": t.entriesLabel }, div("listtop", div("search", icon("search", 16), search, clearSearch), addButton), filterRow, rows);
  const root = div("main", aside, detail);
  aside.after(listSeparator(root, t.resizeList, context.state.listWidth));

  const toastHost = () => narrow.matches && !root.classList.contains("entry-open") ? root : detail;
  const toast = (text: string, glyph: IconName = "check", action?: { label: string; run(): void }, ms = SHORT_TOAST) => { showToast(toastHost(), { text, glyph, action, closeLabel: t.close, ms }); };
  /** A call failed: a locked vault shows the locked screen, anything else is said in a toast. */
  const failure = (code: string) => { if (code === "locked") void view.sync(); else toast(code === "conflict" ? t.conflict : reason(t, code), "circleAlert"); };
  /** Asks before an edit that was started is thrown away. */
  async function guard(next: () => void) {
    if (form?.dirty() && !(await confirm(t, { title: t.discardTitle, body: t.discardBody, yes: t.discard, danger: true, no: t.keepEditing }))) {
      if (document.activeElement === document.body) form?.root.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus();
      return;
    }
    next();
  }

  function paintList() {
    root.classList.toggle("entry-open", session.mode !== "view" || Boolean(session.selected && session.detailOpen));
    const message = root.querySelector(".toast");
    if (message && message.parentElement !== toastHost()) toastHost().append(message);
    const shown = visible(session.entries, session.filter, session.search), searching = session.search.trim().length > 0;
    filterName.textContent = t.filterName(searching ? "results" : session.filter); filterButton.setAttribute("aria-label", t.showLabel(filterName.textContent));
    count.textContent = String(shown.length); clearSearch.hidden = !session.search;
    filterRow.hidden = session.loaded && session.entries.length === 0;
    const current = document.activeElement;
    const focusedId = current instanceof HTMLElement && rows.contains(current) ? current.dataset.id : undefined;
    const pinned = pinnedCount(shown);
    rows.replaceChildren(...shown.length ? shown.flatMap((entry, at) => {
      const on = entry.id === session.selected && session.mode !== "new";
      const row = h("button", { class: `erow${on ? " on" : ""}`, type: "button", "aria-current": on ? "true" : undefined, "data-id": entry.id, onclick: () => { void guard(() => select(entry.id)); } },
        tile(entry, 32), div("rt", h("span", { class: "rname" }, entry.title || "…"), h("span", { class: "rsub" }, t.sub(entry.kind, entry.detail, entry.count))));
      if (entry.favorite) { const star = icon("star", 16); star.classList.add("pin"); star.setAttribute("role", "img"); star.setAttribute("aria-label", t.favourite); star.removeAttribute("aria-hidden"); row.append(star); }
      // The line between the pinned rows and the rest is drawn only when both are shown. It is decoration, no row and no stop: the arrow keys pass over it.
      return at === pinned - 1 && pinned < shown.length && entry.favorite ? [row, div("pinline")] : [row];
    }) : session.loaded && session.entries.length ? [h("p", { class: "none" }, t.noMatches)] : session.loaded && narrow.matches ? [empty()] : []);
    if (focusedId) rows.querySelector<HTMLElement>(`.erow[data-id="${focusedId}"]`)?.focus({ preventScroll: true });
  }
  /** After a star moves the open row, the list follows it: only the list scrolls, and only as far as the row needs. A refresh never does this, so a list the person scrolled stays put. */
  function keepInView() {
    const row = rows.querySelector<HTMLElement>(".erow.on"); if (!row) return;
    const box = rows.getBoundingClientRect(), at = row.getBoundingClientRect();
    if (at.top < box.top) rows.scrollTop -= box.top - at.top; else if (at.bottom > box.bottom) rows.scrollTop += at.bottom - box.bottom;
  }
  function chooseKind(anchor: HTMLElement) {
    if (opened(anchor)) { closePopovers(); return; }
    openMenu(anchor, ADD_ORDER.map(kind => ({ label: t.kindName(kind), glyph: KIND_GLYPH[kind], run: () => { void guard(() => startNew(kind)); } })), { width: 220, label: t.addEntry });
  }
  function startNew(kind: Kind) { session.mode = "new"; session.kind = kind; session.selected = undefined; session.detailOpen = true; paintList(); detail.scrollTop = 0; void paintDetail(); }
  function select(id: string) { session.selected = id; session.mode = "view"; session.kind = undefined; session.detailOpen = true; paintList(); detail.scrollTop = 0; if (narrow.matches) back.focus(); void paintDetail(); }
  function returnToList() {
    const previous = session.selected;
    session.selected = undefined; session.mode = "view"; session.kind = undefined; session.detailOpen = false; session.started = true;
    paintList(); void paintDetail();
    (rows.querySelector<HTMLElement>(`.erow[data-id="${previous}"]`) ?? (previous ? search : addButton)).focus();
  }
  function typed() { session.search = search.value; paintList(); }

  function empty(): HTMLElement {
    const add = button(t.addEntry, { primary: true, glyph: "plus", onclick: () => chooseKind(add) });
    add.setAttribute("aria-haspopup", "menu"); add.setAttribute("aria-expanded", "false");
    const importing = button(t.import, { glyph: "download", onclick: () => { openImport(); } });
    return div("empty", mark(40, "soft"), heading(t.emptyTitle, 18), h("p", { class: "ui14 center" }, t.emptyBody), div("actions gap", importing, add));
  }
  async function paintDetail() {
    const mine = ++token;
    pane?.dispose(); pane = undefined; form?.dispose(); form = undefined; closePopoversIn(root);
    const set = (...nodes: HTMLElement[]) => { if (mine === token) content.replaceChildren(...nodes); };
    if (session.mode === "new" && session.kind) {
      clearToast(root); form = formPane(context, { kind: session.kind, hooks: formHooks }); set(form.root); return;
    }
    if (!session.loaded || (narrow.matches && !root.classList.contains("entry-open"))) { set(); return; }
    if (!session.entries.length) { set(empty()); return; }
    const id = session.selected;
    if (!id) { set(div("choose", h("p", { class: "ui14 center" }, t.chooseEntry))); return; }
    const result = await bridge.entryOpen({ id });
    if (mine !== token) return;
    if (!result.ok) {
      if (result.code === "not_found") { session.selected = undefined; session.mode = "view"; paintList(); set(div("choose", h("p", { class: "ui14 center" }, t.chooseEntry))); }
      else { failure(result.code); set(); }
      return;
    }
    const entry = result.entry;
    if (session.mode === "edit") { clearToast(root); form = formPane(context, { kind: entry.kind, entry, hooks: formHooks }); set(form.root); return; }
    pane = entryPane(context, entry, {
      edit: () => { session.mode = "edit"; session.detailOpen = true; root.classList.add("entry-open"); void paintDetail(); },
      favourite: async favorite => { const answer = await bridge.entryFavorite({ id: entry.id, favorite }); if (answer.ok) { await load(); keepInView(); } else failure(answer.code); },
      toast: (text, glyph) => toast(text, glyph ?? "check"),
      failed: failure,
      changed: () => { void load(); },
    });
    set(pane.root);
  }
  async function remove(entry: EntryView) {
    if (entry.files.length && !(await confirm(t, { title: t.deleteFilesTitle(entry.title), body: t.deleteFilesBody, yes: t.deleteButton, danger: true }))) return;
    const result = await bridge.entryRemove({ id: entry.id, expected: entry.version });
    if (!result.ok) { failure(result.code); return; }
    session.mode = "view"; session.selected = undefined; session.kind = undefined;
    await load();
    const undo = async () => { const restored = await bridge.entryUndo({ id: entry.id }); if (restored.ok) { session.selected = entry.id; session.detailOpen = true; await load(); } else failure(restored.code); };
    toast(t.deleted(entry.title), "trash2", result.undo ? { label: t.undo, run: () => { void undo(); } } : undefined, result.undo ? UNDO_TOAST : SHORT_TOAST);
  }
  const formHooks = {
    cancel: () => { if (session.mode === "new" && narrow.matches) { returnToList(); return; } session.mode = "view"; session.kind = undefined; paintList(); void paintDetail(); },
    saved: async (id: string) => { session.mode = "view"; session.kind = undefined; session.selected = id; await load(); },
    remove: (entry: EntryView) => { void remove(entry); },
    reload: () => { session.mode = "view"; void load(); },
  };
  function previewFirstEntry() {
    if (session.started || !session.loaded || narrow.matches) return;
    session.started = true;
    if (!session.selected && session.mode === "view") session.selected = visible(session.entries, session.filter, session.search)[0]?.id;
  }
  /** Reads the entries again. After a change the open entry is drawn again too; when the window only came back into focus, it is left as it is. */
  async function load(options: { detail: boolean } = { detail: true }) {
    const result = await bridge.entries();
    if (!result.ok) {
      if (result.code === "locked") { await view.sync(); return; }
      if (!session.loaded) failure(result.code);
      return;
    }
    const wasEmpty = session.loaded && session.entries.length === 0;
    session.entries = result.entries; session.loaded = true;
    previewFirstEntry();
    const removed = session.selected && !session.entries.some(entry => entry.id === session.selected);
    if (removed) { session.selected = undefined; session.detailOpen = false; session.mode = "view"; }
    paintList();
    // The empty message and the entry pane are the right pane's two states: when the vault fills or empties from outside, it is drawn again, but never over a form.
    const flipped = wasEmpty !== (session.entries.length === 0) && session.mode === "view";
    if (options.detail || removed || flipped) await paintDetail();
    if (!session.tipsShown) {
      session.tipsShown = true;
      if (view.state().tour) { session.tips = 1; paintTips(); }
    }
  }
  function paintTips() {
    root.querySelector(".tips")?.remove();
    if (!session.tips) return;
    const dismiss = () => { session.tips = 0; paintTips(); void bridge.dismissTour(); };
    root.append(tipsCard(context, session.tips, { more: () => { session.tips = 2; paintTips(); }, done: dismiss }));
  }
  search.addEventListener("input", typed);
  search.addEventListener("keydown", event => {
    if (event.key === "Escape" && search.value) { event.preventDefault(); search.value = ""; typed(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); rows.querySelector<HTMLElement>(".erow")?.focus(); }
  });
  rows.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...rows.querySelectorAll<HTMLElement>(".erow")], at = items.indexOf(document.activeElement as HTMLElement);
    event.preventDefault(); (items[at + (event.key === "ArrowDown" ? 1 : -1)] ?? (event.key === "ArrowUp" ? search : undefined))?.focus();
  });
  addButton.addEventListener("click", () => chooseKind(addButton));
  filterButton.addEventListener("click", () => {
    if (opened(filterButton)) { closePopovers(); return; }
    const number = counts(session.entries);
    openMenu(filterButton, FILTERS.flatMap((filter: Filter) => {
      const item = { label: t.filterName(filter), hint: String(number[filter]), glyph: (filter === "all" ? "layers" : filter === "favourites" ? "star" : KIND_GLYPH[filter]) as IconName, on: !session.search.trim() && session.filter === filter, run: () => { session.filter = filter; session.search = ""; search.value = ""; paintList(); } };
      return filter === "favourites" ? [item, "rule" as const] : [item];
    }), { width: 240, choose: true, label: t.showLabel(t.filterName(session.filter)) });
  });
  const onFocus = () => { if (session.loaded) void load({ detail: false }); };
  const layoutChanged = () => {
    previewFirstEntry();
    paintList();
    if (session.mode === "view" && !session.detailOpen) void paintDetail();
  };
  narrow.addEventListener("change", layoutChanged);
  window.addEventListener("focus", onFocus);
  // What other apps add while the window stays open shows within a quarter of a minute.
  const refresh = window.setInterval(onFocus, REFRESH_MS);
  view.leave(() => { narrow.removeEventListener("change", layoutChanged); window.removeEventListener("focus", onFocus); clearInterval(refresh); pane?.dispose(); form?.dispose(); token++; closePopovers(); });
  paintList(); paintTips(); void paintDetail(); void load();
  return root;
}
