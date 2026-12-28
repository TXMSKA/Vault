import type { EnvImportCount, ImportChoice, ImportMapping, ImportPreview, ImportResult, ImportSide, ImportSource, ImportUnmapped, Kind } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { FAMILIES, familyOf, fieldTitle } from "./kinds.ts";
import { closePopovers, openMenu, opened } from "./menu.ts";
import { busy, button, checkbox, choice, field, iconButton, notice, reason } from "./parts.ts";
import { origin, session } from "./session.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";
import type { Dictionary } from "./i18n.ts";

/** A .env file is not an export from another manager: it is saved into one environment entry, as `vault import <file> --from dotenv --project <name>` does. */
type Source = ImportSource | "dotenv";
const SOURCES: Source[] = ["auto", "1password", "bitwarden", "chrome", "firefox", "apple", "keepass", "csv", "dotenv"];
const PARTS = ["title", "website", "username", "password", "notes", "totp"] as const;
const LISTED = 8;
type Step = "start" | "map" | "summary" | "conflicts" | "working" | "done";
/** Where the person is in an import; it lasts while the page stays open and starts over each time it opens. */
const progress = {
  step: "start" as Step, source: "auto" as Source, file: "", project: "", env: undefined as { project: string; counts: EnvImportCount } | undefined, preview: undefined as ImportPreview | undefined, mapping: null as ImportMapping | null,
  at: 0, choices: new Map<number, ImportChoice>(), rest: undefined as ImportChoice | undefined, result: undefined as ImportResult | undefined, reveal: false,
};
const restart = () => {
  progress.step = "start"; progress.source = "auto"; progress.file = ""; progress.project = ""; progress.env = undefined; progress.preview = undefined; progress.mapping = null; progress.at = 0; progress.choices = new Map(); progress.rest = undefined; progress.result = undefined; progress.reveal = false;
};
/** Opens the import page from the list or from the settings, always at its first step. Where it already is, nothing changes. */
export function openImport() {
  if (session.page === "import") return;
  restart(); session.from = origin();
  if (session.from === "settings") session.settingsAnchor = "data";
  session.page = "import"; view.redraw();
}

const failureText = (t: Dictionary, code: string) => reason(t, code, {
  wrong_format: t.importWrongFormat, encrypted_export: t.importEncrypted, invalid: t.importEmptyFile, too_large: t.importTooLarge, vault_full: t.importFull,
  not_found: t.importNotFound, conflict: t.importNotFound, locked: t.importLocked, no_file: t.importFirst, mapping: t.importMapNeed,
});
const dots = "••••••••";

/** The list of what did not come across, by name and why: a few at first, every one when the person asks. */
function unmappedList(t: Dictionary, items: ImportUnmapped[], total: number): HTMLElement {
  const box = div("alert", icon("triangleAlert", 18)), body = div("ubody"); let all = false;
  const draw = () => {
    const rows = all ? items : items.slice(0, LISTED);
    const lines: HTMLElement[] = rows.map(item => div("ulist", h("span", { class: "uname" }, item.name || "-"), h("span", { class: "dim" }, t.importWhy(item.reason))));
    if (total > rows.length) lines.push(h("span", { class: "dim" }, t.importMore(total - rows.length)));
    if (items.length > LISTED) lines.push(button(all ? t.importShowFewer : t.importShowAll(items.length), { onclick: () => { all = !all; draw(); } }));
    body.replaceChildren(h("strong", { class: "strong" }, t.importUnmappedTitle(total)), ...lines);
  };
  draw(); box.append(body); return box;
}
const countRow = (label: string, value: string) => div("setting", div("scopy", h("strong", { class: "strong" }, label)), h("span", { class: "value" }, value));

/** The page behind Settings, Import: the source and the file, the columns of a generic CSV, a summary, each conflict, then the result. */
export function importScreen(context: Context): HTMLElement {
  const { t } = context;
  const content = div("syncbody"), status = div("slot");
  let disposed = false;
  view.leave(() => { disposed = true; const open = progress.preview?.session; if (open && progress.step !== "done") void bridge.importCancel({ session: open }); });
  const show = (...nodes: (HTMLElement | false | null | undefined)[]) => { if (!disposed) content.replaceChildren(...nodes.filter((node): node is HTMLElement => !!node)); };
  const fail = (code: string, fields?: Record<string, string>) => status.replaceChildren(notice("circleAlert", code === "vault_full" && fields?.entries && fields.limit ? t.importFullCount(Number(fields.entries), Number(fields.held ?? 0), Number(fields.limit)) : failureText(t, code), "error"));
  const sourceName = (source: string) => t.importSourceName(source);

  async function read(mapping: ImportMapping | null) {
    status.replaceChildren();
    const result = await busy(content, () => bridge.importPreview({ source: progress.source as ImportSource, mapping }));
    if (!result.ok) { fail(result.code, result.fields); return; }
    progress.preview = result.preview; progress.at = 0; progress.choices = new Map(); progress.rest = undefined;
    if (result.preview.columns) { progress.mapping = result.preview.mapping; progress.step = "map"; } else progress.step = "summary";
    draw();
  }
  /** The .env file goes straight into its environment entry: nothing is previewed, as in the command line. */
  async function readEnv(project: ReturnType<typeof field>) {
    status.replaceChildren(); project.error();
    const name = progress.project.trim();
    if (!name) { project.error(t.importEnvProjectFirst); project.input.focus(); return; }
    progress.step = "working"; draw();
    const result = await bridge.importEnv({ project: name }).catch(() => ({ ok: false as const, code: "unavailable" }));
    if (disposed) return;
    if (!result.ok) { progress.step = "start"; draw(); fail(result.code); return; }
    progress.env = { project: name, counts: result.counts }; progress.step = "done"; draw();
  }
  async function dismiss() { const open = progress.preview?.session; progress.preview = undefined; if (open) await bridge.importCancel({ session: open }); }

  function startView(): HTMLElement {
    const label = h("span", { class: "grow" }, sourceName(progress.source));
    const line = h("span", { class: "hint" }, t.importSourceLine(progress.source)); line.hidden = !line.textContent;
    const select = h("button", { class: "select wide", type: "button", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": `${t.importSourceLabel}: ${sourceName(progress.source)}` }, label, icon("chevronDown", 16));
    select.addEventListener("click", () => {
      if (opened(select)) { closePopovers(); return; }
      openMenu(select, SOURCES.map(source => ({ label: sourceName(source), on: source === progress.source, run: () => {
        const env = (source === "dotenv") !== (progress.source === "dotenv");
        progress.source = source; label.textContent = sourceName(source); line.textContent = t.importSourceLine(source); line.hidden = !line.textContent; select.setAttribute("aria-label", `${t.importSourceLabel}: ${sourceName(source)}`);
        if (env) draw();
      } })), { width: 360, align: "left", choose: true, label: t.importSourceLabel });
    });
    const choose = async (file?: File) => {
      status.replaceChildren(); const result = await (file ? bridge.importDropped(file) : bridge.importChoose());
      if (result.ok) { progress.file = result.name; draw(); } else if (result.code !== "cancelled") fail(result.code, result.fields);
    };
    const zone = h("button", { class: `dropzone${progress.file ? " chosen" : ""}`, type: "button", "aria-label": `${t.importFileLabel}: ${progress.file || t.importDrop}`, onclick: () => { void choose(); } },
      icon(progress.file ? "fileText" : "upload", 20), h("span", { class: progress.file ? "strong" : "" }, progress.file || t.importDrop), h("span", { class: "hint" }, t.importDropHint));
    zone.addEventListener("dragover", event => { event.preventDefault(); zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", event => { event.preventDefault(); zone.classList.remove("over"); const file = event.dataTransfer?.files[0]; if (file) void choose(file); });
    const env = progress.source === "dotenv", project = env ? field({ label: t.importEnvProject, name: "project", hint: t.importEnvProjectHint, value: progress.project, t }) : undefined;
    project?.input.addEventListener("input", () => { progress.project = project.input.value; });
    const next = button(env ? t.importStart : t.continue, { primary: true, glyph: env ? "download" : undefined, onclick: () => { if (!progress.file) { fail("no_file"); return; } if (project) void readEnv(project); else void read(null); } });
    return div("syncstep", h("p", { class: "lead" }, t.importIntro), div("fg", h("span", { class: "label" }, t.importSourceLabel), select, line), div("fg", h("span", { class: "label" }, t.importFileLabel), zone), project?.root, status, div("fill"), div("actions", div("fill"), next));
  }
  function mapView(): HTMLElement {
    const columns = progress.preview!.columns!, mapping = { ...progress.mapping! };
    const rows = PARTS.map(part => {
      const select = h("select", { class: "pickbox", "aria-label": t.importMapPart(part) }, h("option", { value: "-1" }, t.importMapNone), ...columns.map((name, index) => h("option", { value: String(index) }, t.importColumn(index + 1, name))));
      select.value = String(mapping[part]);
      select.addEventListener("change", () => { mapping[part] = Number(select.value); });
      return div("setting", div("scopy", h("strong", { class: "strong" }, t.importMapPart(part))), select);
    });
    const next = button(t.continue, { primary: true, onclick: () => {
      const used = Object.values(mapping).filter(index => index >= 0);
      if (mapping.password < 0 || mapping.website < 0 && mapping.username < 0 || new Set(used).size !== used.length) { fail("mapping"); return; }
      progress.mapping = mapping; void read(mapping);
    } });
    return div("syncstep", h("h2", { class: "h h18" }, t.importMapTitle), h("p", { class: "lead" }, t.importMapBody), div("syncrows", ...rows), status, div("fill"), div("actions", button(t.back, { onclick: () => { void dismiss(); progress.step = "start"; status.replaceChildren(); draw(); } }), div("fill"), next));
  }
  function summaryView(): HTMLElement {
    const p = progress.preview!, families = FAMILIES.map(family => [family, (Object.entries(p.kinds) as [Kind, number][]).reduce((total, [kind, count]) => total + (familyOf(kind) === family ? count : 0), 0)] as const), rows = families.filter(([, count]) => count).map(([family, count]) => countRow(t.filterName(family), String(count)));
    if (p.files) rows.push(countRow(t.filesLabel, t.importAttachments(p.files)));
    if (p.same) rows.push(countRow(t.importSame(p.same), ""));
    if (p.conflicts.length) rows.push(countRow(t.importConflicts(p.conflicts.length), ""));
    const empty = !p.fresh && !p.conflicts.length;
    const back = button(t.back, { onclick: () => { void dismiss(); progress.step = "start"; draw(); } });
    const go = empty ? button(t.importDone, { primary: true, onclick: () => { void dismiss(); leave(); } })
      : p.conflicts.length ? button(t.importReview, { primary: true, onclick: () => { progress.at = 0; progress.step = "conflicts"; draw(); } })
      : button(t.importStart, { primary: true, glyph: "download", onclick: () => { void commit("keep"); } });
    return div("syncstep", h("p", { class: "lead" }, `${t.importRead(p.file)} ${p.detected ? t.importDetected(sourceName(p.source)) : ""}`.trim()), h("h2", { class: "h h18" }, t.importSummaryTitle),
      rows.length ? div("syncrows", ...rows) : null, empty ? notice("info", t.importNothing) : null, p.unmappedTotal ? unmappedList(t, p.unmapped, p.unmappedTotal) : null, status, div("fill"), div("actions", back, div("fill"), go));
  }
  function side(title: string, data: ImportSide, kind: Kind): HTMLElement {
    const lines = data.lines.map(line => {
      const label = line.id === "note" ? t.noteLabel : line.id === "totp" ? t.oneTimeCode : fieldTitle(t, { kind: familyOf(kind) }, { id: line.id, name: line.name });
      const value = line.empty ? h("span", { class: "dim" }, t.importEmptyValue) : h("span", { class: `value selectable${line.secret ? " mono" : ""}` }, line.value === null ? dots : line.value);
      return div(`sline${line.differs ? " differs" : ""}`, h("span", { class: "label" }, label), value, line.differs ? h("span", { class: "dim" }, t.importDiffers) : null);
    });
    if (data.files.length) lines.push(div("sline", h("span", { class: "label" }, t.filesLabel), h("span", { class: "value" }, data.files.join(", "))));
    return div("side", h("strong", { class: "strong" }, title), h("span", { class: "dim" }, data.title), ...lines);
  }
  function conflictView(): HTMLElement {
    const p = progress.preview!, total = p.conflicts.length, row = p.conflicts[progress.at];
    const panel = div("sides");
    let pick: ImportChoice = progress.choices.get(row.index) ?? "keep";
    const load = async () => {
      const result = await bridge.importDetail({ session: p.session, index: row.index, reveal: progress.reveal });
      if (disposed || progress.step !== "conflicts") return;
      if (!result.ok) { fail(result.code, result.fields); return; }
      panel.replaceChildren(side(row.inFile ? t.importEarlier : t.importInVault, result.existing, row.kind), side(t.importInFile, result.incoming, row.kind));
    };
    const reveal = checkbox(progress.reveal ? t.importHide : t.importShow, progress.reveal, on => { progress.reveal = on; draw(); });
    const options = ([["keep", t.importKeepVault, t.importKeepVaultLine], ["both", t.importKeepBoth, t.importKeepBothLine], ["replace", t.importUseFile, t.importUseFileLine]] as const)
      .map(([value, title, line]) => choice("conflict", value, title, line, pick === value, () => { pick = value; for (const other of options) other.root.classList.toggle("on", other.input.checked); }));
    const remaining = total - progress.at - 1, every = checkbox(t.importApplyRest(remaining), false, () => undefined);
    const last = remaining === 0;
    const settle = () => { progress.choices.set(row.index, pick); };
    const next = button(last ? t.importStart : t.importNext, { primary: true, glyph: last ? "download" : undefined, onclick: () => {
      settle();
      if (last) { void commit("keep"); return; }
      if (every.input.checked) { void commit(pick); return; }
      progress.at++; progress.reveal = false; draw();
    } });
    const back = button(progress.at ? t.importPrevious : t.back, { onclick: () => { settle(); progress.reveal = false; if (progress.at) { progress.at--; } else progress.step = "summary"; draw(); } });
    void load();
    return div("syncstep tight", div("head", div("titles", h("h2", { class: "h h18" }, t.importConflictOf(progress.at + 1, total)), h("span", { class: "kind" }, `${t.kindName(familyOf(row.kind))}: ${row.title}`)), reveal.root),
      h("p", { class: "lead" }, t.importConflictBody), panel, div("choices row", ...options.map(option => option.root)), remaining > 0 ? every.root : null, status, div("fill"), div("actions", back, div("fill"), next));
  }
  async function commit(rest: ImportChoice) {
    const p = progress.preview!; progress.step = "working"; status.replaceChildren(); draw();
    const items: Record<string, ImportChoice> = {}; for (const [index, how] of progress.choices) items[String(index)] = how;
    const result = await bridge.importCommit({ session: p.session, rest, items });
    if (disposed) return;
    if (!result.ok) { progress.step = p.conflicts.length ? "conflicts" : "summary"; draw(); fail(result.code, result.fields); return; }
    progress.result = result.result; progress.step = "done"; draw();
  }
  function leave() { restart(); session.page = session.from; view.redraw(); }
  function workingView(): HTMLElement {
    return div("syncwait", div("waiticon", icon("download", 22)), h("h2", { class: "h h20" }, t.importWorking), status);
  }
  function envDoneView(): HTMLElement {
    const { project, counts } = progress.env!;
    const rows = [t.importEnvAdded(counts.added), t.importEnvReplaced(counts.replaced), t.importEnvUnchanged(counts.unchanged), t.importEnvKept(counts.kept), t.importEnvSkipped(counts.skipped)].map(text => countRow(text, ""));
    return div("syncstep", div("account", icon("check", 18), div("acopy", h("strong", { class: "strong" }, t.importEnvTitle(project)), h("span", { class: "line" }, t.importRead(progress.file)))), div("syncrows", ...rows), notice("info", t.importEnvFile(progress.file)),
      div("fill"), div("actions", button(t.importAgain, { onclick: () => { restart(); draw(); } }), div("fill"), button(t.importDone, { primary: true, onclick: leave })));
  }
  function doneView(): HTMLElement {
    if (progress.env) return envDoneView();
    const r = progress.result!, p = progress.preview!, rows = [countRow(t.importAdded(r.imported), "")];
    if (r.replaced) rows.push(countRow(t.importReplaced(r.replaced), ""));
    if (r.kept) rows.push(countRow(t.importKept(r.kept), ""));
    if (r.duplicates) rows.push(countRow(t.importSkipped(r.duplicates), ""));
    if (r.files) rows.push(countRow(t.importFiles(r.files), ""));
    const lost = [...p.unmapped, ...r.unmapped], total = p.unmappedTotal + r.unmapped.length;
    return div("syncstep", div("account", icon("check", 18), div("acopy", h("strong", { class: "strong" }, t.importDoneTitle), h("span", { class: "line" }, t.importRead(p.file)))), div("syncrows", ...rows), total ? unmappedList(t, lost, total) : null,
      div("fill"), div("actions", button(t.importAgain, { onclick: () => { restart(); draw(); } }), div("fill"), button(t.importDone, { primary: true, onclick: leave })));
  }
  function draw() {
    closePopovers();
    show(progress.step === "start" ? startView() : progress.step === "map" ? mapView() : progress.step === "summary" ? summaryView() : progress.step === "conflicts" ? conflictView() : progress.step === "working" ? workingView() : doneView());
  }
  const back = iconButton("arrowLeft", t.backToList, () => { void dismiss(); leave(); }, 18);
  draw();
  return div("view page syncpage", div("sectionhead", back, h("h1", { class: "h h18" }, t.importTitle)), content);
}
