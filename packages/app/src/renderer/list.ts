import type { EntryView, Family } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { entryPane } from "./entry.ts";
import { tile } from "./tile.ts";
import type { EntryPane } from "./entry.ts";
import { counts, FILTERS, known, pinnedCount, visible } from "./filter.ts";
import type { Filter } from "./filter.ts";
import { formPane } from "./form.ts";
import type { FormPane } from "./form.ts";
import { icon, mark } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { ADD_ORDER, hasSite, KIND_GLYPH, KIND_TINT } from "./kinds.ts";
import { listSeparator } from "./list-split.ts";
import { closePopovers, closePopoversIn, openMenu, opened } from "./menu.ts";
import type { MenuItem } from "./menu.ts";
import { clearToast, confirm, SHORT_TOAST, showToast } from "./overlays.ts";
import { heading, iconButton, reason } from "./parts.ts";
import { session } from "./session.ts";
import { openImport } from "./import.ts";
import { bridge, fadeEdges, view } from "./ui.ts";
import { copyButton } from "./copied.ts";
import { allowedText, allowedShort, dock } from "./dock.ts";
import { generatorPage } from "./generator-page.ts";
import { house } from "./house-words.ts";
import { openPairing } from "./phones.ts";
import type { Context } from "./ui.ts";
const UNDO_TOAST = 9000, REFRESH_MS = 15000;
/**
 * The open vault: the list with its search, its filter and its add button on the left, and on the right the entry that is open, the form that adds or edits one, or
 * the empty state. It keeps nothing that is secret: the rows and the open entry come from the main process without secret values, and a value is asked for when
 * the person reveals or copies it.
 */
export function listScreen(context: Context): HTMLElement {
  const { t } = context, words = house(context.state.language);
  let generating: { root: HTMLElement; dispose(): void } | undefined, latest = context.state;
  let pane: EntryPane | undefined, form: FormPane | undefined, token = 0;
  /** The row whose menu is open (it keeps the hover look), the count that drops an answer a newer right click replaced, and when a key last opened a menu. */
  let menuFor: string | undefined, menuToken = 0, keyedAt = 0;
  const search = h("input", { type: "text", name: "search", placeholder: words.find, "aria-label": t.search, autocomplete: "off", spellcheck: "false", value: session.search });
  const clearSearch = iconButton("x", t.clearSearch, () => { search.value = ""; typed(); search.focus(); }, 14);
  clearSearch.classList.add("clear");
  const hint = h("kbd", { class: "v-kbd", "aria-hidden": "true" }, "Ctrl F");
  const addButton = h("button", { class: "add", type: "button", "aria-label": t.addEntry, title: t.addEntry, "aria-haspopup": "menu", "aria-expanded": "false" }, icon("plus", 18, 2.4));
  const filterName = h("span", {}, ""), count = h("span", { class: "count" }, "");
  const filterButton = h("button", { class: "filter", type: "button", "aria-haspopup": "menu", "aria-expanded": "false" }, filterName, icon("chevronDown", 14));
  const filterRow = div("filterrow", filterButton, div("fill"), count), rows = div("rows"), fade = fadeEdges(rows);
  const narrow = matchMedia("(width < 504px)");
  const content = div("pane"), detail = h("section", { class: "detail", "aria-label": t.entriesLabel }, content);
  const allowed = div("v-allowed");
  let foot = dock({ state: context.state, t }, section());
  const aside = h("aside", { class: "list", id: "entry-list", "aria-label": t.entriesLabel }, div("listtop", div("search", icon("search", 16), search, hint, clearSearch), addButton), allowed, filterRow, rows, foot);
  const root = div("main", aside, detail);
  aside.after(listSeparator(root, t.resizeList, context.state.listWidth));

  const toastHost = () => narrow.matches && !root.classList.contains("entry-open") ? root : detail;
  const toast = (text: string, glyph: IconName = "check", action?: { label: string; run(): void }, ms = SHORT_TOAST) => { showToast(toastHost(), { text, glyph, action, closeLabel: t.close, ms }); };
  /** A call failed: a locked vault shows the locked screen, anything else is said in a toast. */
  const failure = (code: string) => { if (code === "locked") void view.sync(); else toast(code === "conflict" ? t.conflict : code.startsWith("ssh_") ? t.sshError(code) : reason(t, code), "circleAlert"); };
  /** Asks before an edit that was started is thrown away. */
  async function guard(next: () => void) {
    // An edit on its way to the vault is not thrown away: the answer comes first, and only one that failed is asked about.
    const saving = form?.saving();
    if (saving) await saving;
    if (form?.dirty() && !(await confirm(t, { title: t.discardTitle, body: t.discardBody, yes: t.discard, danger: true, no: t.keepEditing }))) {
      if (document.activeElement === document.body) form?.root.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus();
      return;
    }
    next();
  }

  function section() { return session.page === "generator" ? "generator" : "entries"; }
  /** The dock, the line that says everything is being approved, and what was drawn for the section, follow the state. */
  let drawn = section(), shape = "";
  function paintFoot(state = latest) {
    latest = state;
    const until = allowedText(state), next = `${section()}|${state.update}|${until ?? ""}`;
    if (next === shape) return;
    shape = next;
    const fresh = dock({ state, t }, section()); foot.replaceWith(fresh); foot = fresh;
    allowed.hidden = !until;
    allowed.replaceChildren(...until ? [icon("shield", 16), h("span", { title: until }, h("b", {}, `${allowedShort(state).lead} `), allowedShort(state).until), h("button", { class: "v-quiet", type: "button", onclick: () => { void bridge.stopAllowAll().then(async result => { if (!result.ok) failure(result.code); await view.sync(); }); } }, words.stopAllow)] : []);
  }
  function syncSection() {
    paintFoot();
    if (drawn === section()) return;
    drawn = section(); paintList(); detail.scrollTop = 0; void paintDetail();
  }
  function paintList() {
    menuToken++; // a menu still being asked for belongs to rows that are about to be drawn again
    const generator = session.page === "generator";
    root.classList.toggle("generating", generator);
    root.classList.toggle("entry-open", !generator && (session.mode !== "view" || Boolean(session.selected && session.detailOpen)));
    view.back(narrow.matches && root.classList.contains("entry-open") ? () => { void guard(returnToList); } : undefined);
    hint.hidden = !!search.value;
    const message = root.querySelector(".toast");
    // Moved to the other pane, the notice stays where it is without coming in again.
    if (message && message.parentElement !== toastHost()) { message.classList.add("swap"); toastHost().append(message); }
    session.filter = known(session.filter);
    const shown = visible(session.entries, session.filter, session.search), searching = session.search.trim().length > 0;
    filterName.textContent = t.filterName(searching ? "results" : session.filter); filterButton.setAttribute("aria-label", t.showLabel(filterName.textContent));
    count.textContent = String(shown.length); clearSearch.hidden = !session.search;
    filterRow.hidden = session.loaded && session.entries.length === 0;
    const current = document.activeElement;
    const focusedId = current instanceof HTMLElement && rows.contains(current) ? current.dataset.id : undefined;
    const pinned = pinnedCount(shown);
    rows.replaceChildren(...shown.length ? shown.flatMap((entry, at) => {
      const on = !generator && entry.id === session.selected && session.mode !== "new";
      const row = h("button", { class: `erow${on ? " on" : ""}${entry.id === menuFor ? " ctx" : ""}`, type: "button", "aria-current": on ? "true" : undefined, "data-id": entry.id, onclick: () => { void guard(() => select(entry.id)); } },
        tile(entry, 32), div("rt", h("span", { class: "rname", title: entry.title }, entry.title || "…"), h("span", { class: "rsub", title: t.sub(entry.kind, entry.detail, entry.count) }, t.sub(entry.kind, entry.detail, entry.count))));
      if (entry.favorite) { const pin = icon("star", 16); pin.classList.add("pin"); pin.setAttribute("role", "img"); pin.setAttribute("aria-label", t.pinned); pin.removeAttribute("aria-hidden"); row.append(pin); }
      // The copy of the main secret sits beside the row, not inside it, and takes the star's place while the row is pointed at or focused.
      const wrap = div("v-row", row), field = entry.copy;
      if (field) {
        const label = entry.kind === "card" ? words.copyNumber : entry.kind === "ssh" ? words.copyPublic : words.copyKey;
        wrap.append(copyButton({ key: `${entry.id}|f:${field}`, label: `${label}: ${entry.title}`, className: "v-rowcopy", words, run: async () => {
          const result = await bridge.entryCopy({ id: entry.id, part: `f:${field}` });
          if (!result.ok) failure(result.code);
          return result.ok;
        } }));
      }
      // The line between the pinned rows and the rest is drawn only when both are shown. It is decoration, no row and no stop: the arrow keys pass over it.
      return at === pinned - 1 && pinned < shown.length && entry.favorite ? [wrap, div("pinline")] : [wrap];
    }) : session.loaded && session.entries.length ? [h("p", { class: "none" }, t.noMatches)] : session.loaded && narrow.matches ? [empty()] : []);
    if (focusedId) rows.querySelector<HTMLElement>(`.erow[data-id="${focusedId}"]`)?.focus({ preventScroll: true });
    fade();
  }
  /** After a pin moves the open row, the list follows it: only the list scrolls, and only as far as the row needs. A refresh never does this, so a list the person scrolled stays put. */
  function keepInView() {
    const row = rows.querySelector<HTMLElement>(".erow.on"); if (!row) return;
    const box = rows.getBoundingClientRect(), at = row.getBoundingClientRect();
    // The fade is 24px at each end, so a row is kept clear of it.
    if (at.top < box.top + 24) rows.scrollTop -= box.top + 24 - at.top; else if (at.bottom > box.bottom - 24) rows.scrollTop += at.bottom - box.bottom + 24;
  }
  function chooseKind(anchor: HTMLElement) {
    if (opened(anchor)) { closePopovers(); return; }
    openMenu(anchor, ADD_ORDER.map(kind => ({ label: t.kindName(kind), tile: { glyph: KIND_GLYPH[kind], tint: KIND_TINT[kind] }, run: () => { void guard(() => startNew(kind)); } })), { width: 220, label: t.addEntry });
  }
  /** The menu of a row, opened at a point of the window: Open (only for an entry with a website), Edit, Pin and Delete. It does not change the open entry. */
  async function rowMenu(id: string, x: number, y: number) {
    const mine = ++menuToken;
    // Until the menu is open, Escape or a press anywhere else cancels the request (the list drawing again and a newer request do too, through the count).
    const cancel = (event: Event) => { if (event.type === "pointerdown" || (event as KeyboardEvent).key === "Escape") { if (menuToken === mine) menuToken++; } };
    document.addEventListener("pointerdown", cancel, true); document.addEventListener("keydown", cancel, true);
    const result = await bridge.entryOpen({ id }).finally(() => { document.removeEventListener("pointerdown", cancel, true); document.removeEventListener("keydown", cancel, true); });
    if (mine !== menuToken) return;
    if (!result.ok) { failure(result.code); if (result.code === "not_found") void load({ detail: false }); return; }
    const entry = result.entry, anchor = rows.querySelector<HTMLElement>(`.erow[data-id="${id}"]`); if (!anchor) return;
    const items: MenuItem[] = [
      ...hasSite(entry) ? [{ label: t.open, glyph: "externalLink" as const, run: () => { void bridge.entryOpenSite({ id }).then(answer => { if (!answer.ok) failure(answer.code); }); } }] : [],
      ...([[entry.main, words.copyKey, "keyRound"], ["username", words.copyUser, "userRound"]] as const).flatMap(([part, label, glyph]) =>
        entry.kind === "key" && entry.fields.some(field => field.id === part && field.filled) ? [{ label, glyph, run: () => { void bridge.entryCopy({ id, part: `f:${part}` }).then(answer => { if (answer.ok) toast(t.copied(label === words.copyKey ? t.fieldLabel(part) : t.fieldLabel("username"))); else failure(answer.code); }); } }] : []),
      { label: t.edit, glyph: "pencil", run: () => { void guard(() => { session.page = "list"; drawn = "entries"; session.selected = id; session.mode = "edit"; session.kind = undefined; session.detailOpen = true; paintFoot(); paintList(); detail.scrollTop = 0; void paintDetail(); }); } },
      { label: t.pin, glyph: "star", check: entry.favorite, run: () => { void setPinned(id, !entry.favorite); } },
      "rule",
      { label: t.deleteButton, glyph: "trash2", danger: true, run: () => { void remove(entry); } },
    ];
    // The row keeps its hover look while its menu is open, and gets the focus back when it closes (the list may have been drawn again meanwhile, so it is looked up by its id).
    const onclose = () => { if (menuFor === id) menuFor = undefined; const row = rows.querySelector<HTMLElement>(`.erow[data-id="${id}"]`); row?.classList.remove("ctx"); if (row) row.focus({ preventScroll: true }); else if (!document.activeElement || document.activeElement === document.body) search.focus({ preventScroll: true }); };
    openMenu(anchor, items, { width: 220, flush: true, label: entry.title || t.entriesLabel, at: { x, y }, onclose });
    menuFor = id; anchor.classList.add("ctx");
  }
  /** A generated password a new entry starts with, held only until its form takes it. */
  let preset: string | undefined;
  function startNew(kind: Family) { session.page = "list"; drawn = "entries"; session.mode = "new"; session.kind = kind; session.selected = undefined; session.detailOpen = true; paintFoot(); paintList(); detail.scrollTop = 0; void paintDetail(); }
  function select(id: string) { session.page = "list"; drawn = "entries"; session.selected = id; session.mode = "view"; session.kind = undefined; session.detailOpen = true; paintFoot(); paintList(); detail.scrollTop = 0; if (narrow.matches) document.querySelector<HTMLElement>(".v-back")?.focus(); void paintDetail(); }
  function returnToList() {
    const previous = session.selected;
    session.selected = undefined; session.mode = "view"; session.kind = undefined; session.detailOpen = false; session.started = true;
    paintList(); void paintDetail();
    (rows.querySelector<HTMLElement>(`.erow[data-id="${previous}"]`) ?? (previous ? search : addButton)).focus();
  }
  function typed() { session.search = search.value; paintList(); }

  function empty(): HTMLElement {
    const start = (glyph: IconName, title: string, line: string | undefined, run: (button: HTMLElement) => void) => {
      const control: HTMLElement = h("button", { class: "v-s v-go", type: "button", onclick: () => run(control) }, div("v-gi", icon(glyph, 18)), div("v-tx", h("strong", {}, title), line ? h("span", {}, line) : null), icon("chevronRight", 16));
      return control;
    };
    const add = start("plus", words.emptyAdd, undefined, control => chooseKind(control));
    add.setAttribute("aria-haspopup", "menu"); add.setAttribute("aria-expanded", "false");
    return div("empty v-empty", div("v-calm", icon("key", 28)), heading(words.emptyStart, 24),
      div("v-card", add, start("download", words.importRow, words.emptyImportLine, () => { openImport(); }), start("smartphone", words.emptyPair, words.emptyPairLine, () => { openPairing(context); })));
  }
  async function paintDetail() {
    const mine = ++token;
    pane?.dispose(); pane = undefined; form?.dispose(); form = undefined; generating?.dispose(); generating = undefined; closePopoversIn(root);
    const set = (...nodes: HTMLElement[]) => { if (mine === token) content.replaceChildren(...nodes); };
    if (session.page === "generator") {
      clearToast(root); generating = generatorPage(context, password => { preset = password; startNew("key"); }); set(generating.root); return;
    }
    if (session.mode === "new" && session.kind) {
      clearToast(root); const password = preset; preset = undefined; form = formPane(context, { kind: session.kind, preset: password, hooks: formHooks }); set(form.root); return;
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
    pane = entryPane({ t, state: view.state() }, entry, {
      edit: () => { session.mode = "edit"; session.detailOpen = true; root.classList.add("entry-open"); void paintDetail(); },
      pin: favorite => setPinned(entry.id, favorite),
      toast: (text, glyph) => toast(text, glyph ?? "check"),
      failed: failure,
      changed: () => { void load(); },
    });
    set(pane.root);
  }
  /** Pins or unpins an entry. The open entry is drawn again (unless it is being edited) and the list follows it; another entry only changes in the list. */
  async function setPinned(id: string, favorite: boolean) {
    const answer = await bridge.entryFavorite({ id, favorite });
    if (!answer.ok) { failure(answer.code); return; }
    const open = id === session.selected;
    if (open && session.mode === "edit") form?.rebase({ ...answer, favorite });
    await load({ detail: open && session.mode === "view" });
    if (open) keepInView();
  }
  /** Deletes an entry, asking first when it cannot come back: one with files, or a signing key. Deleting one that is not the open entry leaves the open entry and its form as they are. */
  async function remove(entry: EntryView) {
    const lasting = entry.files.length ? t.deleteFilesBody : entry.kind === "signing" ? t.deleteSigningBody : undefined;
    if (lasting && !(await confirm(t, { title: t.deleteFilesTitle(entry.title), body: lasting, yes: t.deleteButton, danger: true }))) return;
    const result = await bridge.entryRemove({ id: entry.id, expected: entry.version });
    if (!result.ok) { failure(result.code); return; }
    const own = entry.id === session.selected, reread = own ? undefined : { detail: false };
    if (own) { session.mode = "view"; session.selected = undefined; session.kind = undefined; }
    await load(reread);
    const undo = async () => { const restored = await bridge.entryUndo({ id: entry.id }); if (restored.ok) { if (own) { session.selected = entry.id; session.detailOpen = true; } await load(reread); } else failure(restored.code); };
    toast(t.deleted(entry.title), "trash2", result.undo ? { label: t.undo, run: () => { void undo(); } } : undefined, result.undo ? UNDO_TOAST : SHORT_TOAST);
  }
  const formHooks = {
    cancel: () => { if (session.mode === "new" && narrow.matches) { returnToList(); return; } session.mode = "view"; session.kind = undefined; paintList(); void paintDetail(); },
    saved: async (id: string) => { session.mode = "view"; session.kind = undefined; session.selected = id; await load(); },
    remove: (entry: EntryView) => { void remove(entry); },
    reload: () => { session.mode = "view"; void load(); },
    copied: () => toast(t.copiedSelection, "check"),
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
    const before = session.entries.find(entry => entry.id === session.selected);
    session.entries = result.entries; session.loaded = true;
    // A signing key gains a row each time an app signs with it: an open one is drawn again so its table of signatures stays true.
    const after = session.entries.find(entry => entry.id === session.selected);
    const resigned = session.mode === "view" && !!before && !!after && after.version !== before.version && (before.kind === "signing" && after.kind === "signing" || before.passkey || after.passkey);
    previewFirstEntry();
    const removed = session.selected && !session.entries.some(entry => entry.id === session.selected);
    if (removed && session.mode === "edit" && form) {
      session.kind = form.removed(); session.selected = undefined; session.mode = "new";
      paintList(); return;
    }
    if (removed) { session.selected = undefined; session.detailOpen = false; session.mode = "view"; }
    paintList();
    // The empty message and the entry pane are the right pane's two states: when the vault fills or empties from outside, it is drawn again, but never over a form.
    const flipped = wasEmpty !== (session.entries.length === 0) && session.mode === "view";
    // A form opened while the list was on its way keeps what was typed in it.
    const editing = !!form && session.mode !== "view";
    if (!editing && (options.detail || removed || flipped || resigned)) await paintDetail();
    // The first list of a new vault is where the first-open flag of the main process ends.
    if (!session.tourDone && view.state().tour) { session.tourDone = true; void bridge.dismissTour(); }
  }
  search.addEventListener("input", typed);
  search.addEventListener("keydown", event => {
    if (event.key === "Escape" && search.value) { event.preventDefault(); search.value = ""; typed(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); rows.querySelector<HTMLElement>(".erow")?.focus(); }
  });
  rows.addEventListener("contextmenu", event => {
    const row = (event.target as Element).closest<HTMLElement>(".erow"); if (!row?.dataset.id) return;
    event.preventDefault();
    // The key already opened it, at the row: only an event with no mouse button (the one the key itself makes) is dropped. A right click always opens its menu.
    if (event.button !== 2 && Date.now() - keyedAt < 500) return;
    void rowMenu(row.dataset.id, event.clientX, event.clientY);
  });
  rows.addEventListener("keydown", event => {
    const focused = (event.target as Element).closest<HTMLElement>(".erow");
    if (focused?.dataset.id && (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) {
      event.preventDefault(); keyedAt = Date.now();
      const box = focused.getBoundingClientRect(); void rowMenu(focused.dataset.id, box.left + 24, box.top + box.height / 2); return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...rows.querySelectorAll<HTMLElement>(".erow")], at = items.indexOf(document.activeElement as HTMLElement);
    event.preventDefault(); (items[at + (event.key === "ArrowDown" ? 1 : -1)] ?? (event.key === "ArrowUp" ? search : undefined))?.focus();
  });
  addButton.addEventListener("click", () => chooseKind(addButton));
  filterButton.addEventListener("click", () => {
    if (opened(filterButton)) { closePopovers(); return; }
    const number = counts(session.entries);
    openMenu(filterButton, FILTERS.flatMap((filter: Filter) => {
      const item = { label: t.filterName(filter), hint: String(number[filter]), glyph: (filter === "all" ? "layers" : filter === "pinned" ? "star" : filter === "passkey" ? "passkey" : KIND_GLYPH[filter]) as IconName, on: !session.search.trim() && session.filter === filter, run: () => { session.filter = filter; session.search = ""; search.value = ""; paintList(); } };
      return filter === "pinned" ? [item, "rule" as const] : [item];
    }), { width: 240, choose: true, label: t.showLabel(t.filterName(session.filter)) });
  });
  view.watch(state => { latest = state; syncSection(); pane?.sshStatus(state.sshBusy, state.sshOwn); });
  view.guard = next => { void guard(next); };
  view.commands = {
    // The entry the session already names, asked for from outside the window.
    open: () => { const id = session.selected; if (id) select(id); },
    search: () => { void guard(() => { if (narrow.matches && root.classList.contains("entry-open")) returnToList(); search.focus(); }); },
    add: () => { void guard(() => { if (narrow.matches && root.classList.contains("entry-open")) returnToList(); chooseKind(addButton); }); },
  };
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
  view.leave(() => { narrow.removeEventListener("change", layoutChanged); window.removeEventListener("focus", onFocus); clearInterval(refresh); menuToken++; pane?.dispose(); form?.dispose(); generating?.dispose(); token++; closePopovers(); });
  paintFoot(); paintList(); void paintDetail(); void load();
  return root;
}
