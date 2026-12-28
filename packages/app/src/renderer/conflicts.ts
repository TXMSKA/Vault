import type { SyncConflict } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { familyOf } from "./kinds.ts";
import { dialogBox } from "./overlays.ts";
import { busy, button, link, notice, reason } from "./parts.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

const timeOf = (iso: string, language: string) => { const time = Date.parse(iso); return Number.isNaN(time) ? "" : new Date(time).toLocaleString(language, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); };
export type Conflicts = {
  /** The row of the Account area, or nothing while there are no conflicts. */
  row(): HTMLElement | null;
  count(): number;
  /** Reads the conflicts again. A vault with no sync, or a service that cannot answer, has none. */
  load(): Promise<void>;
  dispose(): void;
};
/**
 * Sync conflicts, as `vault sync conflicts`, `restore` and `dismiss` have them. The row "Conflicts (n)" exists only while there are some; it opens a list where each
 * kept version is restored as a new change or dismissed. `changed` tells the Account area to draw again.
 */
export function conflictsOf(context: Context, hooks: { changed(): void }): Conflicts {
  const { t, state } = context;
  let list: SyncConflict[] = [], disposed = false, reading = 0, open = false;
  async function load() {
    const mine = ++reading, result = await Promise.resolve().then(() => bridge.syncConflicts()).catch(() => undefined);
    if (disposed || mine !== reading) return;
    const next = result?.ok ? result.conflicts : [];
    if (JSON.stringify(next) === JSON.stringify(list)) return;
    list = next; hooks.changed();
  }
  function show() {
    if (open) return; open = true;
    const status = div("slot"), body = div("conflicts-body");
    status.setAttribute("role", "status");
    const close = () => { open = false; view.modal(undefined); void load(); };
    const shut = button(t.close, { primary: true, onclick: close });
    const { root, dialog } = dialogBox({ title: t.conflictsTitle, glyph: "refreshCw", onescape: close }, [body, status], [shut]);
    async function act(item: SyncConflict, restore: boolean) {
      status.replaceChildren();
      const result = await busy(dialog, () => (restore ? bridge.syncConflictRestore({ id: item.id }) : bridge.syncConflictDismiss({ id: item.id })).catch(() => ({ ok: false as const, code: "unavailable" })));
      if (disposed) return;
      if (result.ok) { list = list.filter(row => row.id !== item.id); status.replaceChildren(notice("check", restore ? t.conflictRestored : t.conflictDismissed, "primary")); paint(); hooks.changed(); void load(); }
      else status.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
    }
    function paint() {
      if (!list.length) { body.replaceChildren(h("p", { class: "lead" }, t.conflictsNone)); return; }
      const rows = list.map(item => {
        const name = item.title || (item.kind ? t.kindName(familyOf(item.kind)) : t.conflictVault);
        // The kind says what the entry is; a title of the vault itself needs no kind beside it. The time comes first: it is what tells two versions apart.
        const facts = [timeOf(item.time, state.language ?? "en"), item.title && item.kind ? t.kindName(familyOf(item.kind)) : "", t.conflictDevice(item.deviceId.slice(0, 8))].filter(Boolean).join(" · ");
        return div("conflict-row", div("sigtext", h("strong", { class: "strong", title: name }, name), h("span", { class: "line", title: facts }, facts)),
          ...item.deleted ? [h("span", { class: "badge" }, t.conflictDeleted)] : [],
          div("conflict-actions", button(t.conflictRestore, { label: t.conflictRestoreOf(name), onclick: () => { void act(item, true); } }), button(t.conflictDismiss, { label: t.conflictDismissOf(name), onclick: () => { void act(item, false); } })));
      });
      body.replaceChildren(h("p", { class: "lead" }, t.conflictsBody), div("conflicts-list", ...rows));
    }
    paint(); view.modal(root); queueMicrotask(() => dialog.focus());
  }
  return {
    row() {
      if (!list.length) return null;
      const review = link(t.conflictsReview, show);
      review.setAttribute("data-account-control", "conflicts"); review.setAttribute("aria-label", `${t.conflictsRow(list.length)}: ${t.conflictsReview}`);
      return div("account-row account-conflicts", icon("triangleAlert", 18), h("strong", {}, t.conflictsRow(list.length)), review);
    },
    count: () => list.length,
    load,
    dispose() { disposed = true; },
  };
}
