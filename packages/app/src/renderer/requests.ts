import type { FileView, PromptView } from "../shared/api.js";
import { reformat, SHAPES } from "./card-format.ts";
import { familyOf, KIND_GLYPH } from "./kinds.ts";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { busy, button, field, heading, iconButton, link, notice, reason } from "./parts.ts";
import { enter, leave } from "./motion.ts";
import { clockLeft, COMMANDS_SHOWN, commandLine, commandsShown, minutesLeft, pathCuts, visible, visiblePath } from "./text.ts";
import { draw, PICK_ROWS } from "./pick.ts";
import { attemptUnlock } from "./unlock.ts";
import { bridge, fadeEdges, flow, view } from "./ui.ts";
import type { Context } from "./ui.ts";
export type Dialog = { root: HTMLElement; updateWaiting(count: number, batch?: number, batchKey?: string): void; dispose(): void };
/** How many requests of the last "Approve all" could not be approved: the card that takes the place of the batch says so once. */
let batchFailures = 0;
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
const GLYPH: Record<PromptView["kind"], IconName> = { run: "squareTerminal", permission: "download", key: "keyRound", ssh: "keyRound", pick: "keyRound", unlock: "lock", signcreate: "signature", sign: "signature", passkeycreate: "passkey", passkeyget: "passkey", entryask: "key" };

/**
 * A request that waits for the person, as the board's lean card: what is asked, who asks, the time left in a chip beside them, the commands, Reject and
 * Approve side by side, and a footer line only when there is another way to confirm. Over the open window it is a dialog; in the request window it is the whole window.
 * Approving takes Windows Hello when it is set up, or the master password. An unlock request is the same card with the password field and Cancel.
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
  const text = visible(label), where = h("span", {}, text), line = h("p", { class: "rfile selectable", title: text }, icon("fileText", 14), where);
  const fit = () => {
    where.textContent = text; if (where.scrollWidth <= where.clientWidth) return;
    let low = 1, high = text.length - 1;
    while (low < high) { const keep = Math.ceil((low + high) / 2), head = Math.ceil(keep / 2); where.textContent = `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`; if (where.scrollWidth <= where.clientWidth) low = keep; else high = keep - 1; }
    const head = Math.ceil(low / 2); where.textContent = `${text.slice(0, head)}…${text.slice(text.length - (low - head))}`;
  };
  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : undefined; observer?.observe(line);
  return line;
}
/** The folder the commands of a run head their box with, on a band of its own, in the interface font, so it does not read as one more command. A path too long for the box loses its first folders to "…"; the last folder stays whole and the full path is in the tooltip. */
function folderLine(t: Context["t"], cwd: string): { folder: HTMLElement; observer?: ResizeObserver } {
  const path = visiblePath(cwd), cuts = cwd === path ? pathCuts(path) : [path], where = h("span", {}, path);
  const folder = h("div", { class: "rfolder selectable", role: "note", title: path, "aria-label": t.runFolder(path) }, icon("folder", 14), where);
  const fit = () => { for (const cut of cuts) { where.textContent = cut; if (where.scrollWidth <= where.clientWidth) return; } };
  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : undefined; observer?.observe(folder);
  return { folder, observer };
}
/** What Vault will sign: the label the program gives, and the SHA-256 of the bytes, so it can be checked against the file. */
function signedFile(label: string, digest: string): Node[] {
  const sum = digest ? h("p", { class: "rdigest mono selectable", title: digest, "aria-label": `SHA-256 ${digest}` }, h("span", { class: "rdl" }, "SHA-256"), h("span", {}, `${digest.slice(0, 16)}…${digest.slice(-16)}`)) : null;
  return sum ? [fileLine(label), sum] : [fileLine(label)];
}
/** The folder and the signed file of the review, whole, on as many lines as they take. */
const wholeFolder = (t: Context["t"], cwd: string) => { const path = visiblePath(cwd); return h("div", { class: "rfolder whole selectable", role: "note", "aria-label": t.runFolder(path) }, icon("folder", 14), h("span", {}, path)); };
const wholeFile = (label: string, digest: string): Node[] => [
  ...label ? [h("p", { class: "rfile whole selectable" }, icon("fileText", 14), h("span", {}, visible(label)))] : [],
  ...digest ? [h("p", { class: "rdigest whole mono selectable" }, h("span", { class: "rdl" }, "SHA-256"), h("span", {}, digest))] : [],
];
/** A project that is missing or named twice is said under the commands. */
function runProblem(t: Context["t"], run: Extract<PromptView, { kind: "run" }>): HTMLElement[] {
  return run.problem ? [div("lines", notice("circleAlert", run.problem === "missing" ? t.runMissing(visible(run.project)) : t.runAmbiguous(visible(run.project)), "error"))] : [];
}
/** The asking app as the card names it: the name and its id, but a program that reached the SSH agent has only a hash for an id, so its name stands alone. */
const shown = (id: string, name: string) => id.startsWith("ssh-") ? name : `${name} (${visible(id)})`;
/** What one request of the batch is, in a word or two, as the card of its own kind names it. */
function kindOf(t: Context["t"], prompt: PromptView): string {
  return prompt.kind === "run" ? t.runAsk(prompt.commands.length) : prompt.kind === "key" ? t.keyAsk : prompt.kind === "ssh" ? t.sshAsk : prompt.kind === "sign" ? t.signAsk : prompt.kind === "signcreate" ? t.signCreateAsk : t.permissionAsk;
}
/**
 * The review of "Approve all": one box per request, headed by the asking app, what it asks and what it names (the project of a run, the label of a key, the signing key of a signature), and under it
 * the folder, the commands and the warning of a run, or the file label and SHA-256 of a signature. Nothing is cut here, since one answer covers them all: a text too long for the line goes on below.
 */
function reviewRows(t: Context["t"], prompts: readonly PromptView[]): HTMLElement[] {
  return prompts.map(prompt => {
    const named = prompt.kind === "run" ? visible(prompt.project) : prompt.kind === "key" || prompt.kind === "ssh" ? visible(prompt.label) : prompt.kind === "sign" || prompt.kind === "signcreate" ? visible(prompt.name) : "";
    const rest = [kindOf(t, prompt), named].filter(Boolean).join(" · "), name = visible(prompt.app.name);
    return div("ritem", h("p", { class: "rwho selectable rrow" }, h("span", { class: "rn" }, name), ` · ${rest}`),
      ...prompt.kind === "run" ? [div("runbox", wholeFolder(t, prompt.cwd), div("commands", ...prompt.commands.map(argv => h("div", { class: "command selectable" }, commandLine(argv))))), ...runProblem(t, prompt)]
        : prompt.kind === "sign" ? wholeFile(prompt.label, prompt.digest) : []);
  });
}
export function request({ state, t }: Context, prompt: PromptView): Dialog {
  const ask = prompt.kind === "entryask" ? prompt : undefined;
  let hello = state.hello && !flow.helloOff && !ask, limit = COMMANDS_SHOWN;
  // "Approve all" first lists every request it would answer; `reviewing` holds that list while it is on screen, `hold` the height of the card it replaced, which the list keeps.
  // `read` names the reviewed list the person has seen to its end: only that list can be approved.
  let reviewing: PromptView[] | undefined, hold = 0, crossing = false, read = "";
  const run = prompt.kind === "run" ? prompt : undefined, key = prompt.kind === "key" || prompt.kind === "ssh" ? prompt : undefined, pick = prompt.kind === "pick" ? prompt : undefined, unlock = prompt.kind === "unlock" ? prompt : undefined;
  const signing = prompt.kind === "signcreate" || prompt.kind === "sign" ? prompt : undefined, signLabel = prompt.kind === "sign" ? prompt.label : undefined, digest = prompt.kind === "sign" ? prompt.digest : "";
  // A site's passkey: the logins it may go to, or the passkeys that can sign in, as a list with one chosen from the start.
  const passkey = prompt.kind === "passkeycreate" || prompt.kind === "passkeyget" ? prompt : undefined;
  let chosen = prompt.kind === "passkeycreate" ? prompt.targets[0]?.entry ?? "new" : prompt.kind === "passkeyget" ? prompt.accounts[0]?.id : undefined;
  const name = visible(prompt.app.name), titleId = "dialog-title", inWindow = state.requestWindow;
  const title = ask ? ask.secret === "env" ? t.askEnv : ask.secret === "apikey" ? t.askKey : t.askEntry(ask.secret) : passkey ? prompt.kind === "passkeycreate" ? t.passkeySaveAsk : t.passkeySignInAsk : signing ? prompt.kind === "sign" ? t.signAsk : t.signCreateAsk : run ? t.runAsk(run.commands.length) : key?.kind === "ssh" ? key.entry === "" ? t.sshUnlockAsk : t.sshAsk : key ? t.keyAsk : pick ? t.pickAsk : unlock ? t.unlockAsk : t.permissionAsk;
  const subtitle = ask ? `${name} · ${visible(ask.name)}` : prompt.kind === "passkeycreate" ? `${visible(prompt.site)} · ${visible(prompt.user)}` : prompt.kind === "passkeyget" ? visible(prompt.site) : signing ? `${name} · ${visible(signing.name)}` : run ? `${name} · ${visible(run.project)}` : key ? key.kind === "ssh" && key.entry === "" ? name : `${name} · ${visible(key.label)}`
    : pick ? name : unlock ? `${shown(prompt.app.id, name)}${unlock.reason !== null ? ` · ${visible(unlock.reason)}` : ""}` : shown(prompt.app.id, name);
  // The time left is a chip in the head that counts down by the second ("10:00", "09:59") in the mono font, so the digits do not shift; it is read in full
  // ("Expires in 10 minutes."). Once the request expires the chip goes and the card says so above the answers.
  const countdown = h("span", {}), chip = h("div", { class: "rcount rtime mono", role: "timer" }, icon("clock", 12), countdown), late = div("slot");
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
    if (footer) footer.hidden = queue.hidden && !other;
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
      if (minutes > 0) { chip.setAttribute("aria-label", t.expires(minutes)); countdown.textContent = clockLeft(prompt.expiresAt, now); }
      else { expired = true; chip.hidden = true; late.replaceChildren(notice("clock", t.expires(0))); for (const one of picks) one.paint(); }
    }
    if (expired) { if (once) once.disabled = true; if (answer) answer.disabled = true; }
  };
  tick(); const timer = setInterval(tick, 1000);
  const root = div("scrim"), dialog = h("form", { class: pick ? "dialog request pick" : "dialog request", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, novalidate: true, tabindex: "-1", onsubmit: (event: Event) => event.preventDefault() });
  root.append(dialog);
  // In the request window the card tells the window how tall it is, so the window is exactly as tall as the card.
  let reported = 0;
  const report = () => {
    if (!inWindow || !dialog.isConnected) return;
    const height = Math.min(4000, Math.ceil(dialog.getBoundingClientRect().height));
    if (height > 0 && height !== reported) { reported = height; void bridge.fitRequest({ id: prompt.id, height }); }
  };
  const observer = inWindow && typeof ResizeObserver !== "undefined" ? new ResizeObserver(report) : undefined; observer?.observe(dialog);
  /** Reads the list again. `refused` is for an answer the main process turned down because the list changed: that is said even when nothing seems to differ. */
  async function reload(refused = false) {
    const result = await bridge.batchPrompts(); if (!reviewing || disposed) return;
    if (result.ok && result.prompts.length > 1) { const same = result.prompts.map(one => one.id).join() === reviewing.map(one => one.id).join(); reviewing = result.prompts; if (!same || refused) { read = ""; build(t.reviewGone); } }
    else { reviewing = undefined; hold = 0; build(refused ? t.reviewGone : undefined); }
  }
  const failure = (code: string) => reason(t, code, { unreadable: t.fileUnreadable, files_full: t.askFilesFull, files_size: t.askFilesSize, locked: ask ? t.lockedTitle : hello ? t.helloFailed : t.passwordWrong, expired: t.requestExpired, not_pending: t.requestAnswered, not_found: t.requestAnswered, exists: t.signExists, unavailable: hello ? t.helloUnavailable : t.unavailable });
  function build(first?: string) {
    // Windows Hello is only offered while it is set up; a failure that says it is not set up takes it away for the session.
    const quick = state.proofValid && !lapsed && !unlock && !ask && !passkey;
    const canHello = state.hello && !flow.helloOff && !ask && !quick; if (!canHello) hello = false;
    // Vault with no API keys has nothing to pick, so a pick card then offers Close alone.
    const empty = pick?.options?.length === 0 || prompt.kind === "passkeyget" && prompt.accounts.length === 0;
    const password = !ask && !empty && !quick && !hello ? field({ name: "password", placeholder: t.masterPassword, mono: true, secret: true, reveal: true, autocomplete: "current-password", t }) : undefined;
    password?.input.setAttribute("aria-label", t.masterPassword);
    // With Windows Hello, one line under the text says how the answer is confirmed and, while Windows asks, where: the line is always there, so the card
    // keeps its height, and its words cross-fade.
    const useLine = () => notice("info", t.helloUse), confirmLine = () => notice("info", t.helloConfirm, "primary");
    const slot = div("slot", ...first ? [notice("circleAlert", first, "error")] : []), waiting = div("slot", ...hello && !empty ? [useLine()] : []);
    const swapLine = (next?: HTMLElement) => {
      const was = waiting.firstElementChild; if (was) leave(was, 50, copy => [copy.animate([{ opacity: 0 }], { duration: 100, easing: "ease-out", fill: "forwards" })]);
      if (next) { next.classList.add("arrive"); waiting.replaceChildren(next); } else waiting.replaceChildren();
    };
    const head = reviewing ? div("rhead", div("rtile", icon(GLYPH[prompt.kind], 20)), div("rtitles", heading(t.reviewAsk(reviewing.length), 18, titleId)), div("rchips", chip))
      : div("rhead", div("rtile", icon(ask ? KIND_GLYPH[familyOf(ask.secret)] : GLYPH[prompt.kind], 20)), div("rtitles", heading(title, 18, titleId), h("p", { class: "rwho one selectable", title: subtitle }, subtitle)),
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
      const replacing = () => !!create && create.targets.some(target => target.replaces && (chosen === "new" || target.entry === chosen));
      const mark = () => { for (const [id, row] of rows) row.classList.toggle("on", id === chosen); warn.replaceChildren(...replacing() ? [notice("triangleAlert", t.passkeyReplaces)] : []); };
      // With no login of the site to go to, the card only says where the passkey goes.
      if (create && !create.targets.length) { mark(); return div("rbody", h("p", { class: "rtext" }, t.passkeyGoesNew), warn); }
      const options = create ? [...create.targets.map(target => ({ id: target.entry, label: target.title, sub: target.user })), { id: "new", label: t.passkeyNewEntry, sub: "" }]
        : accounts.map(account => ({ id: account.id, label: account.user, sub: account.title }));
      const list = h("div", { class: "pickrows pkrows", role: "radiogroup", "aria-label": title }, ...options.map(option => {
        const input = h("input", { type: "radio", class: "sr", name: "passkey", value: option.id, onchange: () => { chosen = option.id; mark(); } });
        input.checked = option.id === chosen;
        const row = h("label", { class: "choice" }, input, div("ring", div("dot")), div("rt", h("strong", { class: "strong", title: visible(option.label) }, visible(option.label)), option.sub ? h("span", { class: "rsub", title: visible(option.sub) }, visible(option.sub)) : null));
        rows.set(option.id, row); return row;
      }));
      const fade = fadeEdges(list); queueMicrotask(fade); mark();
      return div("rbody", list, warn);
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
      body = div("rbody", div("runbox", folder, div("commands", ...shown.map(argv => h("div", { class: "command selectable" }, commandLine(argv))),
        hidden > 0 ? h("button", { class: "more", type: "button", onclick: () => { limit = Infinity; build(); } }, t.moreCommands(hidden)) : null)), ...lines);
    } else if (signLabel !== undefined) {
      body = div("rbody", ...signedFile(signLabel, digest));
    }
    else if (prompt.kind === "passkeyget" && empty) body = div("rbody", div("pickrows empty", h("p", {}, h("strong", {}, t.passkeyNone(visible(prompt.site))), t.passkeyNoneBody)));
    else if (passkey) body = passkeyBody();
    else if (key && key.kind !== "ssh") body = h("p", { class: "rtext" }, t.keyNote(name));
    else if (pick && empty) body = div("rbody", div("pickrows empty", h("p", {}, h("strong", {}, t.pickNoKeys), t.pickNoKeysBody)));
    else if (pick) body = pickBody();
    else if (prompt.kind === "permission") body = h("p", { class: "rtext" }, t.permissionNote);
    const canAnswer = () => !expired && canSave() && (!passkey || chosen !== undefined) && (!run || limit >= run.commands.length) && (!pick || draw(pick.options, pickedId, "").canAllow);
    answer = button(ask ? t.save : passkey ? prompt.kind === "passkeycreate" ? t.passkeySave : t.passkeyContinue : run ? t.approve : unlock ? t.unlock : prompt.kind === "sign" ? t.signAction : prompt.kind === "signcreate" ? t.signCreate : t.allow, { primary: true, large: true, type: "submit", disabled: !canAnswer(), glyph: hello ? "fingerprint" : undefined });
    syncPick?.();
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
    const refuse = onceToo ? button(t.askOnce, { large: true, disabled: expired, onclick: () => { void send("once"); } }) : ask ? button(t.cancel, { large: true, onclick: dismiss }) : button(run ? t.reject : empty ? t.close : unlock || passkey ? t.cancel : t.deny, { large: true, onclick: dismiss });
    // "Approve all (n)": every waiting request of this kind with one proof, the same one this card asks (the password typed above, Windows Hello, or none while the sitting's proof stands).
    const eligible = !empty && (run || key || signing || prompt.kind === "permission");
    const everyone = async () => {
      tick(); if (expired || !reviewing || dialog.hasAttribute("aria-busy") || read !== reviewing.map(one => one.id).join()) return;
      const ids = reviewing.map(one => one.id);
      slot.replaceChildren(); password?.error();
      const typed = password?.input.value;
      if (password && !typed) { password.input.focus(); return; }
      if (hello) swapLine(confirmLine());
      const result = await busy(dialog, () => quick ? bridge.approveAllHeld({ ids }) : hello ? bridge.approveAllWithHello({ ids }) : bridge.approveAll({ ids, password: typed! }));
      if (hello) swapLine(useLine()); tick();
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
      const result = await busy(dialog, () => bridge.rejectAll());
      tick(); if (!result.ok) slot.replaceChildren(notice("circleAlert", failure(result.code), "error"));
      await view.sync();
    };
    const startReview = async () => {
      tick(); if (expired || dialog.hasAttribute("aria-busy")) return;
      const result = await bridge.batchPrompts();
      if (!result.ok || result.prompts.length < 2) { slot.replaceChildren(notice("circleAlert", t.reviewGone, "error")); await view.sync(); return; }
      hold = dialog.isConnected ? Math.ceil(dialog.getBoundingClientRect().height) : 0; reviewing = result.prompts; crossing = true; slot.replaceChildren(); build();
    };
    const approveLink = link(t.approveAll(batchNow), () => { void startReview(); }), rejectLink = link(t.rejectAll(batchNow), () => { void everyoneOut(); });
    const all = eligible ? div("rall", approveLink, rejectLink) : null;
    refreshAll = all ? () => { all.hidden = batchNow < 2; approveLink.textContent = t.approveAll(batchNow); rejectLink.textContent = t.rejectAll(batchNow); } : undefined; refreshAll?.();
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
    footer = div("rfoot", queue, other ? div("rlinks", other) : null); footer.hidden = queue.hidden && !other;
    // The pick card keeps its list, then the password, then the Hello line; the other cards group their text with the line under it.
    const grouped = !!body && !pick;
    const rows = reviewing ? div("rreview", ...reviewRows(t, reviewing)) : undefined, fadeRows = rows ? fadeEdges(rows) : undefined;
    if (reviewing) {
      const back = () => { const was = rows; if (was) leave(was, 40, copy => [copy.animate([{ opacity: 0 }], { duration: 100, easing: "ease-out", fill: "forwards" })]); reviewing = undefined; hold = 0; crossing = true; build(); };
      const list = reviewing.map(one => one.id).join(), approve = answer = button(t.approveCount(reviewing.length), { primary: true, large: true, type: "submit", disabled: expired || read !== list, glyph: hello ? "fingerprint" : undefined });
      dialog.replaceChildren(head, rows!, ...password ? [password.root] : [], late, waiting, slot, div("answers", button(t.cancel, { large: true, onclick: back }), answer), ...other ? [div("rfoot", div("rlinks", other))] : []);
      // The list takes the height the card had: what the other parts leave, at least three lines, and scrolls inside it. It is measured at its least, since a long list would push the card to its own limit.
      if (hold > 0) { rows!.style.height = "96px"; const least = Math.ceil(dialog.getBoundingClientRect().height); if (least > 0) rows!.style.height = `${Math.max(96, 96 + hold - least)}px`; else rows!.style.height = ""; }
      if (crossing) { crossing = false; enter(rows); }
      // A list that does not fit is approved only once it was scrolled to its end.
      const reached = () => { if (!(rows!.scrollHeight - rows!.clientHeight - rows!.scrollTop > 2)) read = list; approve.disabled = expired || read !== list; };
      rows!.addEventListener("scroll", reached, { passive: true }); queueMicrotask(reached);
    }
    const parts: (Node | null | undefined)[] = reviewing ? [] : [head, grouped ? div("rmid", body, waiting) : body, password?.root, late, grouped ? null : waiting, slot, empty ? div("answers solo", refuse) : div("answers", refuse, answer), all, footer];
    if (!reviewing) { dialog.replaceChildren(...parts.filter((part): part is Node => !!part)); if (crossing) { crossing = false; enter(...[...dialog.children].slice(1)); } }
    dialog.onsubmit = async event => {
      event.preventDefault(); tick();
      if (reviewing) { await everyone(); return; }
      if (ask) { await send("save"); return; }
      if (!canAnswer() || dialog.hasAttribute("aria-busy")) return;
      slot.replaceChildren(); password?.error();
      if (unlock) { if (hello) await askHello(); else if (password) await attemptUnlock(dialog, t, password, slot, prompt.id); tick(); return; }
      const typed = password?.input.value;
      if (password && !typed) { password.input.focus(); return; }
      const resume = hello ? waitOn(answer, t.helloWaiting) : undefined;
      if (hello) swapLine(confirmLine());
      const result = await busy(dialog, () => quick ? pick ? bridge.pickApproveHeld({ id: prompt.id, entry: pickedId!, label: pickedLabel() }) : bridge.approveHeld({ id: prompt.id })
        : passkey
        ? hello ? bridge.passkeyApproveWithHello({ id: prompt.id, choice: chosen! }) : bridge.passkeyApprove({ id: prompt.id, choice: chosen!, password: typed! })
        : run
        ? hello ? bridge.approveRunWithHello({ id: prompt.id }) : bridge.approveRun({ id: prompt.id, password: typed! })
        : pick ? hello ? bridge.pickApproveWithHello({ id: prompt.id, entry: pickedId!, label: pickedLabel() }) : bridge.pickApprove({ id: prompt.id, entry: pickedId!, label: pickedLabel(), password: typed! })
        : key || signing ? hello ? bridge.keyApproveWithHello({ id: prompt.id }) : bridge.keyApprove({ id: prompt.id, password: typed! })
        : hello ? bridge.allowImportWithHello({ id: prompt.id }) : bridge.allowImport({ id: prompt.id, password: typed! }));
      if (hello) swapLine(useLine()); resume?.(); tick();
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
    reflow = report; queueMicrotask(() => { (reviewing ? password?.input ?? answer : start).focus(); fadeAsk?.(); fadeRows?.(); report(); });
  }
  const carried = pick && flow.pickFailed?.id === prompt.id ? flow.pickFailed.code : undefined; if (carried) flow.pickFailed = undefined;
  const card = { id: prompt.id, show: (code: string) => build(failure(code)) }; if (pick) flow.pickCard = card;
  const lost = batchFailures; batchFailures = 0;
  build(carried ? failure(carried) : lost > 0 ? t.batchFailed(lost) : undefined);
  return { root, updateWaiting, dispose() { disposed = true; if (flow.pickCard === card) flow.pickCard = undefined; clearInterval(timer); observer?.disconnect(); fitFolder?.disconnect(); } };
}
