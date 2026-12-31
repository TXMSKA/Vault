import type { PromptView } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { commandLine, visible, visiblePath } from "./text.ts";
import { glyphOf, runProblem } from "./requests.ts";
import type { Context } from "./ui.ts";

/** The ticked requests of the list, in its order: what "Approve n" answers, and nothing else. */
export const pickedAll = (list: readonly PromptView[], picked: ReadonlySet<string>) => list.filter(one => picked.has(one.id)).map(one => one.id);
/** What one request of the list asks, as the card of its own kind names it. */
const asks = (t: Context["t"], prompt: PromptView) => prompt.kind === "run" ? t.runAsk(prompt.commands.length) : prompt.kind === "key" ? t.keyAsk : prompt.kind === "ssh" ? t.sshAsk : prompt.kind === "sign" ? t.signAsk : prompt.kind === "signcreate" ? t.signCreateAsk : prompt.kind === "app" ? t.appAsk(visible(prompt.app.name)) : t.permissionAsk;
/** Who asks, and for what project: the group a long list puts a request in. */
const who = (prompt: PromptView) => prompt.kind === "run" ? `${visible(prompt.app.name)} · ${visible(prompt.project)}` : prompt.kind === "app" && prompt.reads === "app" ? visible(prompt.app.id) : visible(prompt.app.name);
/** What the request names besides who asks: the key of a key, the file and key of a signature. */
const named = (t: Context["t"], prompt: PromptView) => prompt.kind === "app" ? prompt.reads === "agent" ? t.appAgentReads : prompt.reads === "browser" ? t.appBrowserReads : t.appAllReads : prompt.kind === "key" || prompt.kind === "ssh" ? visible(prompt.label) : prompt.kind === "sign" ? visible(prompt.label || prompt.name) : prompt.kind === "signcreate" ? visible(prompt.name) : "";
/** From this many requests on, the list is grouped by who asks, and no row says the name again. */
const GROUPED = 6;
/** Everything the request would do, whole: nothing is cut here, since one answer covers them all. */
function whole(t: Context["t"], prompt: PromptView): Node[] {
  if (prompt.kind === "run") {
    const path = visiblePath(prompt.cwd);
    return [div("commands", ...prompt.commands.map(argv => h("code", { class: "command selectable" }, commandLine(argv)))),
      h("span", { class: "rfolder whole selectable", role: "note", "aria-label": t.runFolder(path) }, icon("folder", 12), h("span", {}, path)), ...runProblem(t, prompt)];
  }
  if (prompt.kind === "sign") return [
    ...prompt.label ? [h("span", { class: "rkey selectable" }, `${t.signingKey}: ${visible(prompt.name)}`)] : [],
    ...prompt.digest ? [h("span", { class: "rdigest whole mono selectable" }, `SHA-256 ${prompt.digest}`)] : [],
  ];
  return [];
}
/**
 * "View all": every request a row with its mark, what it asks, who, what it runs or names in full, and its check. A long list is grouped by who asks; what arrives
 * while it is open joins at the end, under its own heading, so nothing already there moves. `initial` are the requests the list opened with.
 */
export function reviewList(t: Context["t"], list: readonly PromptView[], picked: Set<string>, initial: ReadonlySet<string>, changed: () => void): HTMLElement {
  const opened = list.filter(one => initial.has(one.id)), grouped = opened.length >= GROUPED;
  const row = (prompt: PromptView) => {
    const box = h("input", { type: "checkbox", class: "sr", value: prompt.id }), line = [grouped ? "" : who(prompt), named(t, prompt)].filter(Boolean).join(" · ");
    box.checked = picked.has(prompt.id);
    const label = h("label", { class: `ritem${box.checked ? "" : " off"}` }, div("gi", icon(glyphOf(prompt), 18)),
      div("rt", h("b", {}, asks(t, prompt)), line ? h("span", { class: "rwho rrow" }, line) : null, ...whole(t, prompt)), box, div("ck", icon("check", 14, 3)));
    box.addEventListener("change", () => { if (box.checked) picked.add(prompt.id); else picked.delete(prompt.id); label.classList.toggle("off", !box.checked); changed(); });
    return label;
  };
  const groups = (rows: readonly PromptView[]) => {
    const by = new Map<string, PromptView[]>();
    for (const prompt of rows) by.set(who(prompt), [...by.get(who(prompt)) ?? [], prompt]);
    return [...by].map(([name, some]) => div("rgroup", h("p", { class: "ghead" }, name, h("span", {}, String(some.length))), div("gl", ...some.map(row))));
  };
  const late = list.filter(one => !initial.has(one.id));
  return grouped ? div("rreview grouped", ...groups(opened), ...late.length ? groups(late) : []) : div("rreview", div("gl", ...list.map(row)));
}
