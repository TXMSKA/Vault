import type { FileView, PromptView } from "../shared/api.js";
import { reformat, SHAPES } from "./card-format.ts";
import { familyOf, KIND_GLYPH } from "./kinds.ts";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { busy, button, field, heading, iconButton, link, notice, reason } from "./parts.ts";
import { allowRow } from "./allow.ts";
import { house } from "./house-words.ts";
import { pickedAll, reviewList } from "./review.ts";
import { calm, DECELERATE, leave } from "./motion.ts";
import { clockLeft, COMMANDS_SHOWN, commandLine, commandsShown, minutesLeft, pathCuts, visible, visiblePath } from "./text.ts";
import { draw, PICK_ROWS } from "./pick.ts";
import { attemptUnlock } from "./unlock.ts";
import { bridge, fadeEdges, flow, view } from "./ui.ts";
import type { Context } from "./ui.ts";
export type Dialog = { root: HTMLElement; updateWaiting(count: number, batch?: number, batchKey?: string): void; dispose(): void };
/** How many requests of the last "Approve all" could not be approved: the card that takes the place of the batch says so once. */
let batchFailures = 0;
/** The last request was approved and its "Always" rule could not be saved: the card that follows says so. */
let ruleLost = false;
/** One card (or the list) takes the place of another: the old one goes in OUT, then the new one comes in, whole at MOVE, so two texts are never read one over the other; and how long after that the new one still takes no answer. */
const MOVE = 240, OUT = 80, GUARD = 230;
/** The card just taken down, kept until the one that follows is made; and the change of card under way, which a redraw of the same card goes on with. */
let departing: { id: string; shown?: { node: HTMLElement; box: DOMRect }; list?: { prompts: PromptView[]; picked: Set<string>; initial: Set<string>; rows?: ReturnType<typeof rowsOf> } } | undefined;
let moving: { id: string; since: number } | undefined;
/** Whether this page can move things: not in the headless tests. */
const moves = (node: Element) => typeof (node as HTMLElement).animate === "function" && typeof (node as HTMLElement).getBoundingClientRect === "function";
/** The parts of a card that travel: all of it, its foot too, which stands at another height on a card of another size. */
const travelling = (dialog: HTMLElement) => [...dialog.children].flatMap(part => part.classList.contains("rdock") ? [...part.children] : [part]) as HTMLElement[];
/** What comes in from one side (1 the right, -1 the left), 16 px and a fade; with less motion only the fade. `elapsed` goes on with a change already under way. */
function arrive(parts: HTMLElement[], side: number, elapsed = 0) {
  const still = calm();
  for (const part of parts) part.animate(still ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateX(${16 * side}px)` }, { opacity: 1, transform: "translateX(0)" }], { duration: MOVE - OUT, delay: OUT - elapsed, easing: DECELERATE, fill: "backwards" });
}
/** A still copy of the card that goes fades whole, box and all, over the new card, whose content comes in after it: the two are of other sizes. */
function depart(node: HTMLElement, box: DOMRect) {
  // Only what was in the window: a card taller than it keeps its foot where it stood.
  const seen = typeof innerHeight === "number" && typeof DOMRect === "function" ? new DOMRect(box.left, box.top, box.width, Math.min(box.height, innerHeight - box.top)) : box;
  leave(node, 46, copy => {
    for (const input of copy.querySelectorAll("input")) if (input.type !== "checkbox" && input.type !== "radio" && input.type !== "file") input.value = "";
    return [copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: OUT, easing: "ease-out", fill: "forwards" })];
  }, seen);
}
/** The rows of the list by request, with where each stands now from the corner of its card, which changes size, and so place, with them. */
const rowsOf = (dialog: HTMLElement) => {
  const card = moves(dialog) ? dialog.getBoundingClientRect() : undefined, inCard = (box: DOMRect) => new DOMRect(box.left - card!.left, box.top - card!.top, box.width, box.height);
  return new Map([...dialog.querySelectorAll?.<HTMLElement>(".ritem") ?? []].map(row => [row.querySelector("input")!.value, { row, box: card && moves(row) ? inCard(row.getBoundingClientRect()) : undefined }] as const));
};
/** The list was drawn again: a request that ended fades where it stood and then the others slide into its room; one that arrived comes from above, at the list's end. */
function reflowRows(dialog: HTMLElement, before: ReturnType<typeof rowsOf>) {
  const now = rowsOf(dialog), still = calm(); let gone = false;
  for (const [id, was] of before) if (!now.has(id) && was.box) {
    gone = true; const card = dialog.getBoundingClientRect(), { left, top, width, height } = was.box;
    leave(was.row, 46, copy => [copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: OUT, easing: "ease-out", fill: "forwards" })], new DOMRect(card.left + left, card.top + top, width, height));
  }
  for (const [id, { row, box }] of now) {
    if (!box) continue;
    const was = before.get(id)?.box;
    if (!was) row.animate(still ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "translateY(0)" }], { duration: 200, easing: DECELERATE, fill: "backwards" });
    else if (!still && Math.abs(was.top - box.top) >= 1) row.animate([{ transform: `translateY(${was.top - box.top}px)` }, { transform: "translateY(0)" }], { duration: 200, delay: gone ? OUT : 0, easing: DECELERATE, fill: "backwards" });
  }
}
/** The requests of an "Approve all" leave one after another: the first leaves as the window drops the card, the others as copies of it that go 70 ms apart. The request window only closes as a window. */
function cascade(root: HTMLElement, count: number) {
  for (let step = 1; step < Math.min(count, 7); step++) leave(root, 40, (copy, still) => {
    copy.style.background = "none";
    return [copy.animate(still ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.96)" }], { duration: 150, delay: step * 70, easing: "ease-out", fill: "both" })];
  });
}
const ASK_ROWS = 4;
/** The fields a login, a card and a key are known by, as the service fills them from a label of the same name, and the ones of them that are hidden. */
const ASK_KNOWN: Record<string, readonly string[]> = { login: ["username", "password", "website"], card: ["bank", "number", "expiry", "securityCode", "holder", "pin"], key: ["key", "license"] };
const ASK_HIDDEN = new Set(["password", "number", "securityCode", "pin", "key", "license"]);
// With a request card up, a file dropped anywhere but on one of its file rows does nothing: the window never opens it.
for (const type of ["dragover", "drop"] as const) globalThis.addEventListener?.(type, event => {
  if (!event.dataTransfer?.types.includes("Files") || !document.querySelector(".dialog.request")) return;
  if (event.target instanceof Element && event.target.closest(".askdrop")) return;
  event.preventDefault(); event.dataTransfer.dropEffect = "none";
});
export const GLYPH: Record<PromptView["kind"], IconName> = { run: "squareTerminal", permission: "download", key: "keyRound", ssh: "server", pick: "keyRound", unlock: "lock", signcreate: "signature", sign: "signature", passkeycreate: "passkey", passkeyget: "passkey", entryask: "key", app: "layers" };
/** The mark of a request: a new app's says what it is, an agent, a browser or a program. */
export const glyphOf = (prompt: PromptView): IconName => prompt.kind === "app" && prompt.reads !== "app" ? prompt.reads === "agent" ? "bot" : "globe" : GLYPH[prompt.kind];

/**
 * A request that waits for the person: a ring that empties with the time it has, what is asked and who asks, the things it names as their own rows, Reject and
 * Approve side by side, and, with more waiting, one thin row with its place and "View all". Over the open window it is a dialog; in the request window it is the
 * whole window. Approving takes Windows Hello when it is set up, or the master password; on a locked vault the same proof unlocks and approves in one.
 * A pick request asks which API key the app may read: a list as tall as its rows (five show, more scroll) with one thin row per key, a search only from six keys, one line under the list, and Close alone when Vault has none.
 */
// While Windows Hello asks, the answer keeps its colour and shows a turning ring and "Waiting" in place of its icon and word; `resume` puts them back.
function waitOn(button: HTMLButtonElement, text: string): () => void {
  const before = [...(button.childNodes ?? (button as unknown as { children: Node[] }).children)]; button.classList.toggle("waiting", true);
  button.replaceChildren(h("span", { class: "spin", "aria-hidden": "true" }), h("span", {}, text));
  return () => { button.classList.toggle("waiting", false); button.replaceChildren(...before); };
}
/** The label of a signature on one line, cut in its middle when it does not fit, so its start and its extension stay; the whole label is its tooltip. */
function fileLine(label: string): HTMLElement {
  const text = visible(label), where = h("span", {}, text), line = h("p", { class: "rfile selectable", title: text }, where);
  const fit = () => {
    where.textContent = text; if (where.scrollWidth <= where.clientWidth) return;
    let low = 1, high = text.length - 1;
    while (low < high) { const keep = Math.ceil((low + high) / 2), head = Math.ceil(keep / 2); where.textContent = `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`; if (where.scrollWidth <= where.clientWidth) low = keep; else high = keep - 1; }
    const head = Math.ceil(low / 2); where.textContent = `${text.slice(0, head)}…${text.slice(text.length - (low - head))}`;
  };
  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : undefined; observer?.observe(line);
  return line;
}
/** The folder of a run under its commands. A path too long for the row loses its first folders to "…"; the last folder stays whole and the full path is in the tooltip. */
function folderLine(t: Context["t"], cwd: string): { folder: HTMLElement; observer?: ResizeObserver } {
  const path = visiblePath(cwd), cuts = cwd === path ? pathCuts(path) : [path], where = h("span", {}, path);
  const folder = h("div", { class: "rfolder selectable", role: "note", title: path, "aria-label": t.runFolder(path) }, div("gi", icon("folder", 18)), where, h("small", {}, t.folder));
  const fit = () => { for (const cut of cuts) { where.textContent = cut; if (where.scrollWidth <= where.clientWidth) return; } };
  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : undefined; observer?.observe(folder);
  return { folder, observer };
}
/** A row for one thing a request names: its mark, its name and what it is. */
const row = (glyph: IconName, title: string, sub: string) => div("it", div("gi", icon(glyph, 18)), div("itx", h("b", { class: "selectable", title }, title), h("span", {}, sub)));
/** Facts side by side, each under its own name; a single one takes the whole width, so no value sits far from its name. */
const cells = (...facts: (readonly [string, string, string?])[]) => div("cells", ...facts.map(([name, value, whole]) => div("cell", h("span", {}, name), h("b", { class: "selectable", title: whole ?? value }, value))));
/** What Vault will sign: the file the program names, the key, and the SHA-256 of the bytes, so it can be checked against the file. */
function signedFile(t: Context["t"], label: string, digest: string, key: string): Node[] {
  const sum = digest ? h("div", { class: "cell rdigest selectable", title: digest, "aria-label": `SHA-256 ${digest}` }, h("span", { class: "rdl" }, "SHA-256"), h("span", { class: "mono" }, `${digest.slice(0, 8)}…${digest.slice(-6)}`)) : null;
  return [div("it", div("gi", icon("fileText", 18)), div("itx", fileLine(label), h("span", {}, t.file))),
    div("cells", div("cell", h("span", {}, t.signingKey), h("b", { class: "selectable", title: key }, key)), ...sum ? [sum] : [])];
}
/** A project that is missing or named twice is said under the commands. */
export function runProblem(t: Context["t"], run: Extract<PromptView, { kind: "run" }>): HTMLElement[] {
  return run.problem ? [div("lines", notice("circleAlert", run.problem === "missing" ? t.runMissing(visible(run.project)) : t.runAmbiguous(visible(run.project)), "error"))] : [];
}
/** The asking app as the card names it: the name and its id, but a program that reached the SSH agent has only a hash for an id, so its name stands alone. */
const shown = (id: string, name: string) => id.startsWith("ssh-") ? name : `${name} (${visible(id)})`;
/** The time a request has as a ring around its mark; it empties as the time passes. */
function ring(glyph: IconName): { root: HTMLElement; left(share: number): void } {
  const NS = "http://www.w3.org/2000/svg", length = 2 * Math.PI * 26.5;
  const circle = (name: string) => { const one = document.createElementNS(NS, "circle"); for (const [key, value] of [["class", name], ["cx", "28"], ["cy", "28"], ["r", "26.5"]]) one.setAttribute(key, value); return one; };
  const art = document.createElementNS(NS, "svg"), arc = circle("r1");
  art.setAttribute("viewBox", "0 0 56 56"); art.setAttribute("aria-hidden", "true"); arc.setAttribute("stroke-dasharray", String(length)); art.append(circle("r0"), arc);
  return { root: div("rtile", art, icon(glyph, 22)), left(share) { arc.setAttribute("stroke-dashoffset", String(length * (1 - Math.min(1, Math.max(0, share))))); } };
}
/** The requests that take no choice of how long: a pick, a typed secret, a passkey, a plain unlock, and a card with nothing to allow. */
const quickless = (prompt: PromptView, empty: boolean) => empty || prompt.kind === "ssh" && !prompt.entry || prompt.kind === "pick" || prompt.kind === "entryask" || prompt.kind === "unlock" || prompt.kind === "passkeycreate" || prompt.kind === "passkeyget" || prompt.kind === "run" && prompt.problem !== null || prompt.kind === "app";
export function request({ state, t }: Context, prompt: PromptView): Dialog {
  const ask = prompt.kind === "entryask" ? prompt : undefined;
  let hello = state.hello && !flow.helloOff && !ask, limit = COMMANDS_SHOWN;
  // "Approve all" first lists every request it would answer; `reviewing` holds that list while it is on screen, `hold` the height of the card it replaced, which the list keeps.
  // `read` names the reviewed list the person has seen to its end: only that list can be approved.
  let revision = 0, reviewing: PromptView[] | undefined, crossing = false, seenEnd = false;
  // The requests of the list the person leaves ticked, and how long the answer of this one request lasts; "once" is not sent.
  let picked = new Set<string>(), initial = new Set<string>(), allow: string | undefined;
  // Vault locked when the card was drawn: the proof unlocks and approves in one, and the answer says so.
  let shut = state.unlocked === false;
  /** Vault is known to be open: an SSH card that was to unlock it is then an ordinary connection. */
  const open = () => built ? !shut : state.unlocked === true;
  const run = prompt.kind === "run" ? prompt : undefined, key = prompt.kind === "key" || prompt.kind === "ssh" ? prompt : undefined, pick = prompt.kind === "pick" ? prompt : undefined, unlock = prompt.kind === "unlock" ? prompt : undefined;
  const signing = prompt.kind === "signcreate" || prompt.kind === "sign" ? prompt : undefined, signLabel = prompt.kind === "sign" ? prompt.label : undefined, digest = prompt.kind === "sign" ? prompt.digest : "";
  // A site's passkey: the logins it may go to, or the passkeys that can sign in, as a list with one chosen from the start.
  const passkey = prompt.kind === "passkeycreate" || prompt.kind === "passkeyget" ? prompt : undefined;
  let chosen = prompt.kind === "passkeycreate" ? prompt.targets[0]?.entry ?? "new" : prompt.kind === "passkeyget" ? prompt.accounts[0]?.id : undefined;
  const name = visible(prompt.app.name), titleId = "dialog-title", inWindow = state.requestWindow;
  const title = ask ? ask.secret === "env" ? t.askEnv : ask.secret === "apikey" ? t.askKey : t.askEntry(ask.secret) : passkey ? prompt.kind === "passkeycreate" ? t.passkeySaveAsk : t.passkeySignInAsk : signing ? prompt.kind === "sign" ? t.signAsk : t.signCreateAsk : run ? t.runAsk(run.commands.length) : key?.kind === "ssh" ? key.entry === "" ? t.sshUnlockAsk : t.sshAsk : key ? t.keyAsk : pick ? t.pickAsk : unlock ? t.unlockAsk : prompt.kind === "app" ? t.appAsk(name) : t.permissionAsk;
  // Who asks, and the project or site it is for. What has a row of its own in the card is not said again here.
  const subtitle = (): string => ask ? `${name} · ${visible(ask.name)}` : run ? `${name} · ${visible(run.project)}` : key?.kind === "ssh" && key.entry === "" && shut ? t.sshWants(name)
    : unlock ? `${shown(prompt.app.id, name)}${unlock.reason !== null ? ` · ${visible(unlock.reason)}` : ""}` : prompt.kind === "permission" ? shown(prompt.app.id, name)
    : prompt.kind === "app" ? prompt.reads === "agent" ? t.appAgentSub : prompt.reads === "browser" ? t.appBrowserSub : visible(prompt.app.id) : name;
  // The time left is a chip in the head that counts down by the second ("10:00", "09:59") in the mono font, so the digits do not shift; it is read in full
  // ("Expires in 10 minutes."). Once the request expires the chip goes and the card says so above the answers.
  const countdown = h("span", {}), chip = h("div", { class: "rcount rtime mono", role: "timer" }, countdown), late = div("slot");
  const clock = ring(ask ? KIND_GLYPH[familyOf(ask.secret)] : glyphOf(prompt)), whole = state.lifetime ?? (state.settings?.requestMinutes ?? 15) * 60000;
  const queue = h("span", { class: "rqueue" });
  // The values the person types and the files they choose live as long as the card: drawing the card again keeps them.
  // A field of the kind goes under the form's own word, and is typed and checked as in the form.
  const typed = ask ? ask.fields.map(label => {
    const id = ASK_KNOWN[ask.secret]?.find(known => known.toLowerCase() === label.toLowerCase()), shape = id ? SHAPES[id] : undefined, secret = !id || ASK_HIDDEN.has(id);
    const words = id && t.fieldLabel(id) !== id ? t.fieldLabel(id) : visible(label);
    const one = field({ label: words, name: label, secret, reveal: secret, mono: secret, placeholder: t.askValue, lines: !shape, t });
    const caption = one.root.querySelector(".label"); caption?.setAttribute("title", words); if (ask.secret === "env") caption?.classList.add("mono");
    if (shape?.typed) one.input.addEventListener("input", () => reformat(one.input, shape.typed!));
    if (shape?.numeric) one.input.inputMode = "numeric";
    return Object.assign(one, { id, shape });
  }) : [];
  // The file stays in the main process: the card only knows its id, name and size.
  let askSlot: HTMLElement | undefined;
  const picks = (ask?.files ?? []).map((label, index) => {
    const captionId = `askfile-${index}`, errorId = `askfile-error-${index}`, box = div("askdrop"), below = div("askerror"), words = visible(label);
    below.id = errorId; below.setAttribute("aria-live", "polite");
    const root = div("fg", h("span", { class: "label", id: captionId, title: words }, words), box, below);
    root.setAttribute("role", "group"); root.setAttribute("aria-labelledby", captionId);
    const one: { root: HTMLElement; box: HTMLElement; file?: FileView; refused?: string; paint(waiting?: string): void } = {
      root, box,
      paint(waiting) {
        const file = one.file;
        if (expired) one.refused = undefined;
        box.classList.toggle("chosen", !!file); box.classList.toggle("refused", !!one.refused); box.classList.toggle("expired", expired); box.toggleAttribute("aria-busy", !!waiting);
        below.replaceChildren(...one.refused ? [notice("circleAlert", one.refused, "error")] : []);
        const action = (control: HTMLButtonElement) => { control.disabled = expired; if (one.refused) control.setAttribute("aria-describedby", errorId); return control; };
        if (waiting) { box.replaceChildren(...file ? [icon("fileText", 16)] : [], h("span", { class: "asktext", role: "status" }, waiting)); return; }
        if (!file) { box.replaceChildren(h("span", { class: "asktext", "data-hint": "" }, t.askDropHere), action(h("button", { class: "btn askbtn", type: "button", "data-act": "choose", "aria-label": t.askChooseFile(words) }, icon("folderOpen", 16), t.askChoose))); fit(); return; }
        const change = iconButton("folderOpen", t.askChangeFile, () => { void take("change"); }), remove = iconButton("x", t.removeFile(file.name), () => { void drop(); });
        change.dataset.act = "change"; remove.dataset.act = "remove";
        box.replaceChildren(icon("fileText", 16), h("span", { class: "askname", title: file.name }, file.name), h("span", { class: "asksize" }, t.kb(file.size)), action(change), action(remove));
      },
    };
    // The hint keeps one line: the whole one, the short one on a narrow card, or none.
    function fit() {
      const hint = box.querySelector<HTMLElement>("[data-hint]"); if (!hint) return;
      for (const words of [t.askDropHere, t.askDropShort, ""]) { hint.textContent = words; if (hint.scrollWidth <= hint.clientWidth) break; }
    }
    if (typeof ResizeObserver === "function") new ResizeObserver(fit).observe(box);
    const focus = (act: string) => box.querySelector<HTMLElement>(`[data-act="${act}"]`)?.focus();
    const idle = () => { tick(); return !expired && !dialog.hasAttribute("aria-busy"); };
    /** A refusal of this file is said under its row and leaves the file already chosen; what ends the whole card is said at its foot. */
    const refuse = (code: string) => {
      if (code === "cancelled") return;
      if (code === "too_large" || code === "empty" || code === "unreadable" || code === "invalid" || code === "several" || code === "files_size") one.refused = code === "several" ? t.askOneFile : code === "files_size" ? t.askFilesSize : code === "empty" ? t.askFileEmpty : code === "too_large" ? t.fileTooLarge : t.fileUnreadable;
      else askSlot?.replaceChildren(notice("circleAlert", failure(code), "error"));
    };
    /** From the system dialog, or a file dropped on this row. */
    async function take(from: "choose" | "change", file?: File) {
      if (!idle()) return;
      askSlot?.replaceChildren(); one.refused = undefined; one.paint(file ? t.askReadingFile : t.askWaitingFile);
      const input = { id: prompt.id, index };
      const result = await busy(dialog, () => file ? bridge.askDropped(input, file) : bridge.askChoose(input));
      if (disposed) return;
      tick(); if (result.ok) one.file = result.file; else refuse(result.code);
      one.paint(); ready(); focus(one.file ? "change" : from);
    }
    async function drop() {
      if (!idle()) return;
      const result = await busy(dialog, () => bridge.askRemove({ id: prompt.id, index }));
      if (disposed) return;
      one.file = undefined; one.refused = undefined; if (!result.ok) refuse(result.code);
      one.paint(); ready(); focus("choose");
    }
    // The whole empty row opens the dialog; its button is the one tab stop, and its click arrives here too.
    box.addEventListener("click", () => { if (!one.file) void take("choose"); });
    const over = (event: DragEvent, on: boolean) => { if (!event.dataTransfer?.types.includes("Files")) return; event.preventDefault(); box.classList.toggle("over", on && !expired); };
    box.addEventListener("dragenter", event => over(event, true));
    box.addEventListener("dragover", event => over(event, true));
    box.addEventListener("dragleave", event => { if (!box.contains(event.relatedTarget as Node | null)) box.classList.remove("over"); });
    box.addEventListener("drop", event => {
      over(event, false); const files = event.dataTransfer?.files; if (!files?.length || !idle()) return;
      if (files.length > 1) { one.refused = undefined; refuse("several"); one.paint(); focus(one.file ? "change" : "choose"); return; }
      void take(one.file ? "change" : "choose", files[0]);
    });
    return one;
  });
  const askRows = [...typed, ...picks];
  const askList = ask ? div(askRows.length > ASK_ROWS ? "askfields scroll" : "askfields", ...askRows.map(one => one.root)) : undefined, fadeAsk = askList && askRows.length > ASK_ROWS ? fadeEdges(askList) : undefined;
  // Only an API key or an environment without files hands its values over without keeping them.
  const onceToo = !!ask && (ask.secret === "apikey" || ask.secret === "env") && !ask.files;
  /** What is saved, one value per label, or nothing when a value of the kind is not good: its field says so. */
  const values = (): string[] | undefined => {
    let bad: HTMLInputElement | undefined;
    const list = typed.map(one => {
      const raw = one.input.value; if (!one.shape || !raw.trim()) return raw;
      const value = one.shape.saved(raw); if (value !== undefined) return value;
      one.error(t.badValue(one.id!)); bad ??= one.input; return raw;
    });
    if (bad) { bad.focus(); return undefined; }
    return list;
  };
  // The rows are drawn once their state exists.
  let footer: HTMLElement, other: HTMLElement | null, answer: HTMLButtonElement;
  let once: HTMLButtonElement | undefined;
  let expired = false, built = false, query = "", pickedId: string | undefined, disposed = false;
  for (const one of picks) one.paint();
  // While the person's proof of this sitting stands (an unlock or an earlier approval), a request is answered with one click: no password, no Windows Hello.
  // A proof that lapsed before the click (the service says `proof_required`) puts the usual way back.
  let lapsed = false;
  // The title the person saw for the key chosen; the service refuses the answer when the key has another title by then.
  const pickedLabel = () => pick?.options?.find(option => option.id === pickedId)?.label ?? "";
  let fitFolder: ResizeObserver | undefined;
  // The count of requests that Approve all would answer: it changes while the card stays (a request arrives, or one is answered elsewhere), so the bar is drawn once and follows it.
  let batchNow = state.batch, keyNow = state.batchKey, refreshAll: (() => void) | undefined, reflow: (() => void) | undefined;
  const canSave = () => picks.every(one => one.file);
  const ready = () => { if (answer) answer.disabled = expired || !canSave(); fadeAsk?.(); };
  const updateWaiting = (count: number, batch = state.batch, batchKey = state.batchKey) => {
    // A lock wipes the chosen files in the main process, so their rows go back to choosing.
    if (picks.some(one => one.file) && !view.state().unlocked) { for (const one of picks) { one.file = undefined; one.paint(); } ready(); }
    queue.hidden = count < 2; queue.textContent = count > 1 ? t.queueOf(1, count) : "";
    if (footer) footer.hidden = queue.hidden && batch < 2;
    // Vault opened or locked under the card (from the phone, from a console): the card says what its answer does now.
    if (built && view.state && !dialog.hasAttribute("aria-busy")) { const next = view.state().unlocked === false; if (next !== shut) { shut = next; build(); } }
    if (batch !== batchNow || batchKey !== keyNow) {
      batchNow = batch; keyNow = batchKey; refreshAll?.(); queueMicrotask(() => reflow?.());
      // The list under review changes with the requests: one that came or left is seen before it is approved.
      if (reviewing && !dialog.hasAttribute("aria-busy")) void reload();
    }
  };
  updateWaiting(state.waiting);
  const tick = () => {
    if (!expired) {
      const now = Date.now(), minutes = minutesLeft(prompt.expiresAt, now);
      const left = Date.parse(prompt.expiresAt) - now;
      // The ring and the chip say the same time: the request's own, or in the list the soonest of its requests.
      const soonest = reviewing ? Math.min(...reviewing.map(one => Date.parse(one.expiresAt))) : 0;
      clock.left(left / whole); dialog?.classList.toggle("urg", (reviewing ? soonest - now : left) < 30000);
      if (reviewing) { countdown.textContent = clockLeft(new Date(soonest).toISOString(), now).replace(/^0(?=\d)/, ""); }
      else if (minutes > 0) countdown.textContent = clockLeft(prompt.expiresAt, now).replace(/^0(?=\d)/, "");
      if (minutes > 0) chip.setAttribute("aria-label", t.expires(minutes));
      if (minutes <= 0) { expired = true; chip.hidden = true; late.replaceChildren(notice("clock", t.expires(0))); for (const one of picks) one.paint(); }
    }
    if (expired) { if (once) once.disabled = true; if (answer) answer.disabled = true; }
  };
  const root = div("scrim"), dialog: HTMLFormElement = h("form", { class: pick ? "dialog request pick" : "dialog request", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, novalidate: true, tabindex: "-1", onsubmit: (event: Event) => event.preventDefault() });
  root.append(dialog);
  // While one card takes another's place, and a moment after, an answer is not taken: a press meant for the card that left lands on nothing.
  let heldUntil = 0;
  const hold = (event: Event) => {
    if (!heldUntil || performance.now() >= heldUntil) return;
    if (event.type === "submit" || (event.target as Element | null)?.closest?.(".answers")) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  dialog.addEventListener("submit", hold, true); dialog.addEventListener("click", hold, true);
  // The foot stays in view, so in a window shorter than its card it covers the card's end: the answer waits until the end of what is asked has stood above it.
  // Where nothing is laid out (the headless tests) there is nothing to cover.
  const laid = typeof ResizeObserver !== "undefined" && typeof dialog.getBoundingClientRect === "function";
  let shownEnd = !laid, look: (() => void) | undefined;
  /** Whether the end of `text` is above the foot now. A card not yet on screen has shown nothing. */
  const above = (text: Element | null | undefined) => {
    const foot = dialog.querySelector?.<HTMLElement>(".rdock");
    if (!laid || !foot || !text?.getBoundingClientRect) return true;
    return dialog.isConnected && foot.getBoundingClientRect().height > 0 && text.getBoundingClientRect().bottom <= foot.getBoundingClientRect().top + 1;
  };
  const resized = laid ? new ResizeObserver(() => look?.()) : undefined;
  if (laid) { resized!.observe(root); resized!.observe(dialog); root.addEventListener("scroll", () => look?.(), true); root.addEventListener("animationend", () => look?.()); }
  tick(); const timer = setInterval(tick, 1000);
  // In the request window the card tells the window how tall it is, so the window is exactly as tall as the card.
  let reported = 0;
  const report = () => {
    if (!inWindow || !dialog.isConnected) return;
    const height = Math.min(4000, Math.ceil(dialog.getBoundingClientRect().height));
    if (height > 0 && height !== reported) { reported = height; void bridge.fitRequest({ id: prompt.id, height }); }
  };
  const observer = inWindow && typeof ResizeObserver !== "undefined" ? new ResizeObserver(report) : undefined; observer?.observe(dialog);
  /** Reads the list again: what ended leaves it, what arrived is added at its end unticked, so nothing under the pointer moves. `refused` is for an answer the main process turned down because the list changed. */
  async function reload(refused = false) {
    const current = ++revision;
    const result = await bridge.batchPrompts(); if (!reviewing || current !== revision || disposed) return;
    if (result.ok && result.prompts.length > 1) {
      const now = new Map(result.prompts.map(one => [one.id, one])), kept = reviewing.filter(one => now.has(one.id)).map(one => now.get(one.id)!), known = new Set(kept.map(one => one.id));
      const changed = kept.length !== reviewing.length || kept.length !== result.prompts.length;
      reviewing = [...kept, ...result.prompts.filter(one => !known.has(one.id))];
      if (changed || refused) build(refused ? t.reviewGone : undefined);
    } else { reviewing = undefined; build(refused ? t.reviewGone : undefined); }
  }
  const failure = (code: string) => reason(t, code, { unlock_wait: t.unlockInProgress, no_answer: t.helloNoAnswer, unreadable: t.fileUnreadable, files_full: t.askFilesFull, files_size: t.askFilesSize, locked: ask ? t.lockedTitle : hello ? t.helloFailed : t.passwordWrong, expired: t.requestExpired, not_pending: t.requestAnswered, not_found: t.requestAnswered, exists: t.signExists, unavailable: hello ? t.helloUnavailable : t.unavailable });
  function build(first?: string) {
    // Windows Hello is only offered while it is set up; a failure that says it is not set up takes it away for the session.
    // A choice beyond "once" always takes a proof given now.
    const quick = state.proofValid && !lapsed && !unlock && !ask && !passkey && !shut && !(allow && !reviewing);
    const canHello = state.hello && !flow.helloOff && !ask && !quick; if (!canHello) hello = false;
    // Vault with no API keys has nothing to pick, so a pick card then offers Close alone.
    const empty = pick?.options?.length === 0 || prompt.kind === "passkeyget" && prompt.accounts.length === 0;
    const password = !ask && !empty && !quick && !hello ? field({ name: "password", placeholder: t.masterPassword, mono: true, secret: true, reveal: true, autocomplete: "current-password", t }) : undefined;
    password?.input.setAttribute("aria-label", t.masterPassword);
    // With Windows Hello, one line under the text says how the answer is confirmed and, while Windows asks, where: the line is always there, so the card
    // keeps its height, and its words cross-fade.
    const confirmLine = () => notice("info", t.helloConfirm, "primary");
    const slot = div("slot", ...first ? [notice("circleAlert", first, "error")] : []), waiting = div("slot");
    const swapLine = (next?: HTMLElement) => {
      const was = waiting.firstElementChild; if (was) leave(was, 50, copy => [copy.animate([{ opacity: 0 }], { duration: 100, easing: "ease-out", fill: "forwards" })]);
      if (next) { next.classList.add("arrive"); waiting.replaceChildren(next); } else waiting.replaceChildren();
    };
    const who = subtitle();
    const head = reviewing ? div("rhead rall-head", iconButton("arrowLeft", t.back, () => { revision++; reviewing = undefined; crossing = true; build(); }), div("rtitles", heading(t.requestsTitle(reviewing.length), 20, titleId)), div("rchips", chip))
      : div("rhead", clock.root, div("rtitles", heading(key?.kind === "ssh" && key.entry === "" && open() ? t.sshAsk : title, 18, titleId), h("p", { class: "rwho one selectable", title: who }, who)),
      div("rchips", chip));
    // A title cut on a narrow card says its whole text on hover, and only then.
    const headline = head.querySelector<HTMLElement>("h1")!;
    if (typeof ResizeObserver === "function") new ResizeObserver(() => { if (headline.scrollWidth > headline.clientWidth) headline.title = headline.textContent ?? ""; else headline.removeAttribute("title"); }).observe(headline);
    let body: Node | null = null, syncPick: (() => void) | undefined, searchBox: HTMLInputElement | undefined;
    // The pick card's search, list and one line of text. The search is in the card only when the list overflows (six keys or more), and then it stays while typing. The list is
    // drawn again when the search changes; choosing only marks the rows, so the focus stays on the one chosen. The one line says what Allow does for the key chosen.
    // The passkey card's list: the site's logins and "New entry", or the accounts that can sign in. A line under it says when the passkey replaces one.
    function passkeyBody(): Node {
      const create = prompt.kind === "passkeycreate" ? prompt : undefined, accounts = prompt.kind === "passkeyget" ? prompt.accounts : [];
      const warn = div("slot"), rows = new Map<string, HTMLElement>();
      const site = create ? cells([t.site, visible(create.site)], [t.account, visible(create.user)]) : prompt.kind === "passkeyget" ? accounts.length === 1 ? cells([t.site, visible(prompt.site)], [t.account, visible(accounts[0].user), visible(`${accounts[0].user} · ${accounts[0].title}`)]) : cells([t.site, visible(prompt.site)]) : null;
      const replacing = () => !!create && create.targets.some(target => target.replaces && (chosen === "new" || target.entry === chosen));
      const mark = () => { for (const [id, row] of rows) row.classList.toggle("on", id === chosen); warn.replaceChildren(...replacing() ? [notice("triangleAlert", t.passkeyReplaces)] : []); };
      // With no login of the site to go to, the card only says where the passkey goes.
      if (create && !create.targets.length) { mark(); return div("rbody", site, h("p", { class: "rtext" }, t.passkeyGoesNew), warn); }
      // One account to sign in with is already named in its cell.
      if (!create && accounts.length === 1) return div("rbody", site);
      const options = create ? [...create.targets.map(target => ({ id: target.entry, label: target.title, sub: target.user })), { id: "new", label: t.passkeyNewEntry, sub: "" }]
        : accounts.map(account => ({ id: account.id, label: account.user, sub: account.title }));
      const list = h("div", { class: "pickrows pkrows", role: "radiogroup", "aria-label": title }, ...options.map(option => {
        const input = h("input", { type: "radio", class: "sr", name: "passkey", value: option.id, onchange: () => { chosen = option.id; mark(); } });
        input.checked = option.id === chosen;
        const row = h("label", { class: "choice" }, input, div("ring", div("dot")), div("rt", h("strong", { class: "strong", title: visible(option.label) }, visible(option.label)), option.sub ? h("span", { class: "rsub", title: visible(option.sub) }, visible(option.sub)) : null));
        rows.set(option.id, row); return row;
      }));
      const fade = fadeEdges(list); queueMicrotask(fade); mark();
      return div("rbody", site, list, warn);
    }
    function pickBody(): Node {
      const options = pick!.options, search = options !== null && options.length >= PICK_ROWS ? field({ name: "search", placeholder: t.pickSearch, glyph: "search", value: query, t }) : undefined;
      const titles = new Map<string, number>();
      for (const option of options ?? []) titles.set(option.label, (titles.get(option.label) ?? 0) + 1);
      searchBox = search?.input;
      const list = h("div", { class: search ? "pickrows searching" : "pickrows", role: "radiogroup", "aria-label": t.pickAsk }), note = h("p", { class: "rtext", "aria-live": "polite" }, t.keyNote(name)), rows = new Map<string, HTMLElement>(), fade = fadeEdges(list);
      const typed = () => search ? query : "";
      const mark = () => {
        for (const [id, row] of rows) row.classList.toggle("on", id === pickedId);
        const view = draw(options, pickedId, typed());
        note.textContent = view.adds ? t.pickAdds(name) : t.keyNote(name);
        if (answer) answer.disabled = !canAnswer();
      };
      const fill = () => {
        const view = draw(options, pickedId, typed()); rows.clear();
        // A search that hides the chosen key clears the choice; clearing the search does not bring it back.
        if (pickedId !== undefined && !view.rows.some(option => option.id === pickedId)) pickedId = undefined;
        const seen = new Map<string, number>();
        list.replaceChildren(...view.rows.length === 0 && options !== null && options.length > 0 ? [h("p", { class: "none" }, t.pickNoMatch)] : view.rows.map(option => {
          const input = h("input", { type: "radio", class: "sr", name: "pick", value: option.id, onchange: () => { pickedId = option.id; mark(); } });
          input.checked = option.id === pickedId;
          const warn = option.allowed ? null : h("span", { class: "warn", role: "img", "aria-label": t.pickNotAllowed(name), title: t.pickNotAllowed(name) }, icon("triangleAlert", 14));
          const label = visible(option.label);
          let detail = "";
          if (titles.get(option.label)! > 1) {
            detail = option.detail ? visible(option.detail) : t.kindName(option.kind ?? "key");
            const pair = JSON.stringify([label, detail]), number = (seen.get(pair) ?? 0) + 1;
            seen.set(pair, number);
            if (number > 1) detail += ` (${number})`;
            input.setAttribute("aria-label", [label, detail, ...option.allowed ? [] : [t.pickNotAllowed(name)]].join(", "));
          }
          const row = h("label", { class: "choice" }, input, div("ring", div("dot")), div("rt", h("strong", { class: "strong" }, label), detail && h("span", { class: "rsub", title: detail }, detail)), warn);
          rows.set(option.id, row); return row;
        }));
        mark(); fade();
      };
      search?.input.addEventListener("input", () => { query = search.input.value; fill(); });
      // Enter in the search never answers the card: it would approve with Windows Hello before anything was chosen.
      search?.input.addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); });
      syncPick = fill;
      return div("rbody", ...search ? [search.root] : [], list, note);
    }
    if (ask) {
      // The note says what the secret is for; the form holds one field per label asked, and a line says when saving would add a second entry of the same name.
      body = div("rbody", ...ask.note ? [h("p", { class: "rtext" }, visible(ask.note))] : [], div("askform", askList!), ...ask.exists ? [notice("triangleAlert", t.askExists(visible(ask.name), ask.secret === "env", ask.fields.length, picks.length))] : []);
      askSlot = slot;
    } else if (run) {
      const { shown, hidden } = commandsShown(run.commands, limit);
      const lines = runProblem(t, run), { folder, observer } = folderLine(t, run.cwd);
      fitFolder?.disconnect(); fitFolder = observer;
      body = div("rbody", div("runbox", div("commands", ...shown.map(argv => h("div", { class: "command selectable" }, commandLine(argv))),
        hidden > 0 ? h("button", { class: "more", type: "button", onclick: () => { limit = Infinity; build(); } }, t.moreCommands(hidden)) : null), folder), ...lines);
    } else if (signLabel !== undefined && signing) {
      body = div("rbody", ...signedFile(t, signLabel, digest, visible(signing.name)));
    } else if (signing) body = div("rbody", cells([t.signingKey, visible(signing.name)]));
    else if (prompt.kind === "passkeyget" && empty) body = div("rbody", div("pickrows empty", h("p", {}, h("strong", {}, t.passkeyNone(visible(prompt.site))), t.passkeyNoneBody)));
    else if (passkey) body = passkeyBody();
    else if (key && key.entry !== "") body = div("rbody", row(key.kind === "ssh" ? "server" : "keyRound", visible(key.label), key.kind === "ssh" ? t.sshKey : t.apiKey));
    else if (pick && empty) body = div("rbody", div("pickrows empty", h("p", {}, h("strong", {}, t.pickNoKeys), t.pickNoKeysBody)));
    else if (pick) body = pickBody();
    else if (unlock?.wants) body = div("rbody", row("keyRound", visible(unlock.wants), t.apiKey));
    else if (prompt.kind === "permission") body = h("p", { class: "rtext" }, t.permissionNote);
    else if (prompt.kind === "app") body = div("rbody", prompt.reads === "agent" ? row("shield", t.appAgentReads, t.appAgentNote) : prompt.reads === "browser" ? row("keyRound", t.appBrowserReads, t.appBrowserNote) : row("layers", t.appAllReads, t.appAllNote));
    const canAnswer = () => !expired && canSave() && (shownEnd || !!ask || !!pick) && (!passkey || chosen !== undefined) && (!run || limit >= run.commands.length) && (!pick || draw(pick.options, pickedId, "").canAllow);
    const everything = !!allow && allow.startsWith("all:");
    answer = button(everything ? t.approveEverything : ask ? t.save : passkey ? prompt.kind === "passkeycreate" ? t.passkeySave : t.passkeyContinue : run ? shut ? t.unlockApprove : t.approve : unlock ? t.unlock : shut && key?.kind === "ssh" ? t.unlockConnect : shut && signing ? t.unlockSign : shut ? t.unlockAllow : prompt.kind === "sign" ? t.signAction : prompt.kind === "signcreate" ? t.signCreate : t.allow, { primary: true, large: true, type: "submit", disabled: !canAnswer(), glyph: hello ? "fingerprint" : undefined });
    syncPick?.();
    const chosenFor = () => allow ? { allow } : {};
    // Cancel ends the request for the asking app; Use once answers without keeping anything.
    const dismiss = async () => {
      const result = await busy(dialog, () => bridge.dismissPrompt({ id: prompt.id }));
      tick();
      if (!result.ok) slot.replaceChildren(notice("circleAlert", failure(result.code), "error")); await view.sync();
    };
    const send = async (action: "once" | "save") => {
      tick(); if (expired || dialog.hasAttribute("aria-busy")) return;
      slot.replaceChildren();
      const list = values(); if (!list || !canSave()) return;
      const result = await busy(dialog, () => bridge.askAnswer({ id: prompt.id, action, values: list }));
      tick(); if (!result.ok) slot.replaceChildren(notice("circleAlert", failure(result.code), "error"));
      await view.sync();
    };
    const refuse = onceToo ? button(t.askOnce, { large: true, disabled: expired, onclick: () => { void send("once"); } }) : ask ? button(t.cancel, { large: true, onclick: dismiss }) : button(run || signing || key?.kind === "ssh" && shut ? t.reject : empty ? t.close : unlock || passkey ? t.cancel : t.deny, { large: true, onclick: dismiss });
    // "Approve all (n)": every waiting request of this kind with one proof, the same one this card asks (the password typed above, Windows Hello, or none while the sitting's proof stands).
    const eligible = !empty && (run && !run.problem || key && !(key.kind === "ssh" && key.entry === "") || signing || prompt.kind === "permission" || prompt.kind === "app");
    const everyone = async () => {
      tick(); if (expired || !reviewing || dialog.hasAttribute("aria-busy") || !seenEnd) return;
      const ids = pickedAll(reviewing, picked); if (!ids.length) return;
      slot.replaceChildren(); password?.error();
      const typed = password?.input.value;
      if (password && !typed) { password.input.focus(); return; }
      const resume = hello ? waitOn(answer, t.helloWaiting) : shut ? waitOn(answer, t.working) : undefined;
      if (hello) swapLine(confirmLine());
      const result = await busy(dialog, () => quick ? bridge.approveAllHeld({ ids }) : hello ? bridge.approveAllWithHello({ ids }) : bridge.approveAll({ ids, password: typed! }));
      if (hello) swapLine(); resume?.(); tick();
      if (result.ok) { batchFailures = result.failed; if (!inWindow) cascade(root, batchNow); await view.sync(); return; }
      if (result.code === "review_changed") { await reload(true); await view.sync(); return; }
      if (quick && result.code === "proof_required") { lapsed = true; hello = state.hello && !flow.helloOff; build(t.proofLapsed); await view.sync(); return; }
      if (result.code === "unavailable" && hello) { flow.helloOff = true; hello = false; build(t.helloUnavailable); await view.sync(); return; }
      const text = failure(result.code);
      if (password && result.code === "locked") password.error(text); else slot.replaceChildren(notice("circleAlert", text, "error"));
      password?.input.focus(); await view.sync();
    };
    const everyoneOut = async () => {
      tick(); if (dialog.hasAttribute("aria-busy")) return;
      slot.replaceChildren();
      if (!reviewing) return;
      const ids = reviewing.map(one => one.id);
      const result = await busy(dialog, () => bridge.rejectAll({ ids }));
      if (!result.ok && result.code === "review_changed") { await reload(true); await view.sync(); return; }
      tick(); if (!result.ok) slot.replaceChildren(notice("circleAlert", failure(result.code), "error"));
      await view.sync();
    };
    const startReview = async () => {
      tick(); if (expired || dialog.hasAttribute("aria-busy")) return;
      viewAll?.setAttribute("aria-busy", "true");
      const result = await bridge.batchPrompts();
      if (disposed || reviewing) return;
      viewAll?.removeAttribute("aria-busy");
      if (!result.ok || result.prompts.length < 2) { slot.replaceChildren(notice("circleAlert", t.reviewGone, "error")); await view.sync(); return; }
      reviewing = result.prompts; picked = new Set(reviewing.map(one => one.id)); initial = new Set(picked); seenEnd = false; crossing = true; slot.replaceChildren(); build();
    };
    const viewAll = eligible ? h("button", { class: "link rall", type: "button", onclick: () => { void startReview(); } }, t.viewAll) : null;
    refreshAll = viewAll ? () => { viewAll.hidden = batchNow < 2; } : undefined; refreshAll?.();
    const askHello = async () => {
      tick(); if (expired || dialog.hasAttribute("aria-busy")) return;
      slot.replaceChildren(); waiting.replaceChildren(notice("info", t.helloConfirm, "primary"));
      const result = await busy(dialog, () => bridge.unlockWithHello({ id: prompt.id }));
      waiting.replaceChildren(); tick();
      if (!result.ok) { const missing = result.code === "unavailable" || result.code === "not_found"; if (missing) flow.helloOff = true; build(missing ? t.helloUnavailable : t.helloFailed); }
      await view.sync();
    };
    if (onceToo) once = refuse;
    // The other way to confirm: for a run, a permission or a key, Windows Hello or the master password; for an unlock, Windows Hello and the recovery key.
    // An unlock card answers with Windows Hello when it is set up, and the master password through its link; the recovery key stays beside it.
    other = ask ? onceToo ? link(t.cancel, () => { void dismiss(); }) : null : empty || quick ? null : unlock
      ? div("rlinks", canHello ? link(hello ? t.usePassword : t.useHello, () => { hello = !hello; build(); }) : null, link(t.useRecovery, () => { flow.unlock = "recovery"; flow.note = undefined; void bridge.openVault().then(() => view.sync()); }))
      : canHello ? link(hello ? t.usePassword : t.useHello, () => { hello = !hello; build(); }) : null;
    footer = div("rfoot", queue, viewAll); footer.hidden = queue.hidden && batchNow < 2;
    const others = other ? div("rlinks", other) : null;
    // How long this one answer lasts, for the requests that can be answered ahead.
    const period = !reviewing && !quickless(prompt, empty) ? allowRow({ t, state }, allow, state.settings?.allowMinutes ?? 480, next => { allow = next; if (allow) lapsed = false; build(); }) : undefined;
    const warning = period && everything ? div("warn1", icon("triangleAlert", 18), h("p", {}, house(state.language).allowWarning)) : undefined;
    // The card or list on screen goes while the new one comes in; a list drawn again keeps track of where its rows stood.
    const side = crossing && moves(dialog) && dialog.isConnected ? reviewing ? 1 : -1 : 0;
    const old = side ? { node: dialog.cloneNode(true) as HTMLElement, box: dialog.getBoundingClientRect() } : undefined;
    const stood = !crossing && reviewing && moves(dialog) && dialog.isConnected ? rowsOf(dialog) : undefined;
    // The answers, what is said about them and the foot stay in view at the window's foot while what is above scrolls.
    const dock = (...parts: (Node | null | undefined)[]) => div("rdock", ...parts.filter((part): part is Node => !!part));
    // The pick card keeps its list, then the password, then the Hello line; the other cards group their text with the line under it.
    const grouped = !!body && !pick;
    let rows: HTMLElement | undefined, fadeRows: (() => void) | undefined;
    if (reviewing) {
      const list = reviewing;
      const approve = answer = button("", { primary: true, large: true, type: "submit", disabled: true, glyph: hello ? "fingerprint" : undefined });
      // The number changes in the same room: the words keep the width they had with every request ticked.
      const count = () => { const n = pickedAll(list, picked).length, words = Array.from(approve.children).at(-1) as HTMLElement; words.textContent = t.approveCount(n); words.style?.setProperty?.("min-width", `${t.approveCount(list.length).length}ch`); approve.disabled = expired || !seenEnd || n === 0; };
      const scrolled = rows?.scrollTop ?? dialog.querySelector?.<HTMLElement>(".rreview")?.scrollTop ?? 0;
      rows = reviewList(t, list, picked, initial, count); fadeRows = fadeEdges(rows);
      dialog.replaceChildren(head, rows, ...password ? [password.root] : [], dock(late, waiting, slot, div("answers", button(t.rejectEvery, { large: true, onclick: () => { void everyoneOut(); } }), answer), others));
      rows.scrollTop = scrolled;
      // A list that does not fit is approved only once it was scrolled to its end.
      const box = rows, reached = () => { if (!(box.scrollHeight - box.clientHeight - box.scrollTop > 2) && above(box)) seenEnd = true; count(); };
      box.addEventListener("scroll", reached, { passive: true }); look = reached; count(); queueMicrotask(reached);
    }
    dialog.classList.toggle("reviewing", !!reviewing);
    const parts: (Node | null | undefined)[] = reviewing ? [] : [head, grouped ? div("rmid", body, waiting) : body, password?.root, period, warning, dock(late, grouped ? null : waiting, slot, empty ? div("answers solo", refuse) : div("answers", refuse, answer), others, footer)];
    if (!reviewing) dialog.replaceChildren(...parts.filter((part): part is Node => !!part));
    if (old) { depart(old.node, old.box); arrive(travelling(dialog), side); }
    else if (stood) reflowRows(dialog, stood);
    // The chip says the time of what is on screen from this frame on, not from the next second.
    if (built) tick();
    const top = !built || crossing;
    crossing = false;
    if (!reviewing) {
      look = () => { if (!shownEnd && above((body as Element | null) ?? head)) { shownEnd = true; if (!dialog.hasAttribute("aria-busy")) answer.disabled = !canAnswer(); if (quick && (document.activeElement === document.body || document.activeElement === dialog)) answer.focus({ preventScroll: true }); } };
      // What is drawn anew is read anew.
      if (laid) { shownEnd = false; answer.disabled = !canAnswer(); queueMicrotask(() => look?.()); }
    }
    dialog.onsubmit = async event => {
      event.preventDefault(); tick();
      if (reviewing) { await everyone(); return; }
      if (ask) { await send("save"); return; }
      if (!canAnswer() || dialog.hasAttribute("aria-busy")) return;
      slot.replaceChildren(); password?.error();
      if (unlock) {
        const working = password?.input.value || hello ? waitOn(answer, hello ? t.helloWaiting : t.working) : undefined;
        if (hello) await askHello(); else if (password) await attemptUnlock(dialog, t, password, slot, prompt.id);
        working?.(); tick(); return;
      }
      const typed = password?.input.value;
      if (password && !typed) { password.input.focus(); return; }
      const resume = hello ? waitOn(answer, t.helloWaiting) : shut ? waitOn(answer, t.working) : undefined;
      if (hello) swapLine(confirmLine());
      const result = await busy(dialog, () => quick ? pick ? bridge.pickApproveHeld({ id: prompt.id, entry: pickedId!, label: pickedLabel() }) : bridge.approveHeld({ id: prompt.id })
        : passkey
        ? hello ? bridge.passkeyApproveWithHello({ id: prompt.id, choice: chosen! }) : bridge.passkeyApprove({ id: prompt.id, choice: chosen!, password: typed! })
        : run
        ? hello ? bridge.approveRunWithHello({ id: prompt.id, ...chosenFor() }) : bridge.approveRun({ id: prompt.id, password: typed!, ...chosenFor() })
        : pick ? hello ? bridge.pickApproveWithHello({ id: prompt.id, entry: pickedId!, label: pickedLabel() }) : bridge.pickApprove({ id: prompt.id, entry: pickedId!, label: pickedLabel(), password: typed! })
        : key || signing || prompt.kind === "app" ? hello ? bridge.keyApproveWithHello({ id: prompt.id, ...chosenFor() }) : bridge.keyApprove({ id: prompt.id, password: typed!, ...chosenFor() })
        : hello ? bridge.allowImportWithHello({ id: prompt.id, ...chosenFor() }) : bridge.allowImport({ id: prompt.id, password: typed!, ...chosenFor() }));
      if (hello) swapLine(); resume?.(); tick();
      if (result.ok && (result as { kept?: boolean }).kept === false) ruleLost = true;
      if (!result.ok) {
        // Windows Hello that cannot be used is not offered again; the card goes on with the master password.
        if (quick && result.code === "proof_required") { lapsed = true; hello = state.hello && !flow.helloOff; build(t.proofLapsed); await view.sync(); return; }
        if (result.code === "unavailable" && hello) { flow.helloOff = true; hello = false; build(t.helloUnavailable); await view.sync(); return; }
        const text = failure(result.code);
        // A key that changed under the card makes the main process send the new options, which draws the card again, possibly before this answer arrives:
        // the notice goes to the card of this pick that is on screen now, or waits for it; no other pick takes it.
        if (pick && (result.code === "not_pending" || result.code === "not_found")) { if (disposed && flow.pickCard?.id === prompt.id) flow.pickCard.show(result.code); else flow.pickFailed = { id: prompt.id, code: result.code }; }
        if (password && result.code === "locked") password.error(text); else slot.replaceChildren(notice("circleAlert", text, "error"));
        password?.input.focus();
      }
      await view.sync();
    };
    // A pick card starts on its search; after Windows Hello is switched or an answer fails, every card goes back to the password.
    const start = ask ? typed[0]?.input ?? picks[0].box.querySelector("button")! : !built && pick && !empty && searchBox ? searchBox : empty && !built ? refuse : quick ? answer : password ? password.input : dialog;
    built = true;
    reflow = report; queueMicrotask(() => {
      // A card opens at its top: what it asks is on screen from its start, so taking the focus never scrolls it away.
      (reviewing ? password?.input ?? answer : start).focus({ preventScroll: true }); if (top) { root.scrollTop = 0; dialog.scrollTop = 0; }
      fadeAsk?.(); fadeRows?.(); report();
    });
  }
  const unsaved = ruleLost; ruleLost = false;
  const carried = pick && flow.pickFailed?.id === prompt.id ? flow.pickFailed.code : undefined; if (carried) flow.pickFailed = undefined;
  const card = { id: prompt.id, show: (code: string) => build(failure(code)) }; if (pick) flow.pickCard = card;
  const lost = batchFailures; batchFailures = 0;
  const previous = departing; departing = undefined;
  // The list stays open when the request it was opened from ends elsewhere (the phone, its time) or the card is drawn again: the others go on in it, with the ticks they had.
  const list = previous?.list, rest = list?.prompts.filter(one => one.id === prompt.id || one.id !== previous!.id) ?? [], listed = rest.length > 1 && rest.some(one => one.id === prompt.id);
  if (listed) { reviewing = rest; picked = list!.picked; initial = list!.initial; }
  build(carried ? failure(carried) : lost > 0 ? t.batchFailed(lost) : unsaved ? t.ruleNotKept : undefined);
  if (listed) { queueMicrotask(() => { if (list!.rows) reflowRows(dialog, list!.rows); }); void reload(); }
  else if (moves(dialog)) {
    const now = performance.now();
    if (previous?.shown && previous.id !== prompt.id) { moving = { id: prompt.id, since: now }; depart(previous.shown.node, previous.shown.box); }
    if (moving?.id === prompt.id && now - moving.since < MOVE + GUARD) { heldUntil = moving.since + MOVE + GUARD; if (now - moving.since < MOVE) arrive(travelling(dialog), 1, now - moving.since); }
  }
  return { root, updateWaiting, dispose() {
    const inView = moves(dialog) && dialog.isConnected;
    if (!disposed) {
      departing = { id: prompt.id, ...inView ? { shown: { node: dialog, box: dialog.getBoundingClientRect() } } : {},
        ...reviewing && !dialog.hasAttribute("aria-busy") ? { list: { prompts: reviewing, picked, initial, ...inView ? { rows: rowsOf(dialog) } : {} } } : {} };
      queueMicrotask(() => { departing = undefined; });
    }
    disposed = true; if (flow.pickCard === card) flow.pickCard = undefined; clearInterval(timer); observer?.disconnect(); fitFolder?.disconnect(); resized?.disconnect(); } };
}
