import { shortcut } from "./shortcuts.ts";
import type { AppState } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { dictionary } from "./i18n.ts";
import { request } from "./requests.ts";
import type { Dialog } from "./requests.ts";
import { listScreen } from "./list.ts";
import { closePopovers, closePopoversIn } from "./menu.ts";
import { dialogBox } from "./overlays.ts";
import { openDial, relock } from "./dial.ts";
import { dialogExit, leave } from "./motion.ts";
import { button } from "./parts.ts";
import { session, resetSession } from "./session.ts";
import { clearCopied } from "./copied.ts";
import { openSettings, settingsScreen } from "./settings.ts";
import { exportPage, lockedExportPage } from "./export.ts";
import { eraseConfirmation, eraseProgress } from "./erase.ts";
import { cosmic, existing } from "./sync.ts";
import { outOfReach, setBack, starting, titleBar } from "./shell.ts";
import { create, recoveryKey, restore, welcome } from "./setup.ts";
import { helloWaiting, locked } from "./unlock.ts";
import { recoveryUnlock } from "./recovery.ts";
import { bridge, flow, view } from "./ui.ts";
import type { Context } from "./ui.ts";

const bar = document.getElementById("bar")!, screen = document.getElementById("screen")!, overlay = document.getElementById("overlay")!, sheet = document.getElementById("sheet")!, modal = document.getElementById("modal")!;
let current: AppState | undefined, received = false, shown = { bar: "", screen: "", overlay: "", closing: false }, dialog: Dialog | undefined, leavers: (() => void)[] = [], watchers: ((state: AppState) => void)[] = [], closingDialog: HTMLElement | undefined;
let modalOpener: HTMLElement | undefined;
let openedEntry = 0, observedErase = "", opening: (() => void) | undefined, goBack: (() => void) | undefined;
/** The sections of the dock: moving between them draws the screen again with no fade. */
const DOCK = ["list", "settings", "import"];
const erasing = (state: AppState) => state.erase?.checking || !!(state.erase?.operation && "phase" in state.erase.operation);
const firstScreens = { welcome, create, existing, restore, cosmic };

/** The screen for the state of the service and the place the person has reached in a flow. */
function pick(context: Context): { id: string; build: () => HTMLElement } {
  const { state } = context;
  if (erasing(state)) return { id: "erasing", build: () => eraseProgress(context) };
  // The request window holds the request card and nothing else: the screens behind it are not drawn.
  if (state.requestWindow) return { id: "request", build: () => div("view") };
  if (state.phase === "starting") return { id: "starting", build: starting };
  if (state.phase === "unavailable") return { id: `out|${state.problem}`, build: () => outOfReach(context, () => { void bridge.retry(); }) };
  if (flow.setup) return { id: "key", build: () => recoveryKey(context) };
  if (!state.created) return { id: flow.first, build: () => firstScreens[flow.first](context) };
  if (flow.erase) {
    const from = state.unlocked && flow.erase === "settings" ? "settings" : "locked";
    return { id: `erase|${from}|${state.unlocked}`, build: () => eraseConfirmation(context, from) };
  }
  if (!state.unlocked) {
    if (flow.exportLocked) return { id: "export-locked", build: () => lockedExportPage(context) };
    if (flow.unlock === "hello") return { id: "hello", build: () => helloWaiting(context) };
    if (flow.unlock === "recovery") return { id: "recovery", build: () => recoveryUnlock(context) };
    // A request to unlock is not in the key: the screen follows it by itself, so it never takes what is being typed. Nor is the note, which only a drawing after Windows Hello brings.
    return { id: `locked|${state.hello && !flow.helloOff}`, build: () => locked(context) };
  }
  if (session.page === "settings") return { id: "settings", build: () => settingsScreen(context) };
  if (session.page === "import") return { id: "import", build: () => settingsScreen(context) };
  if (session.page === "export") return { id: "export", build: () => exportPage(context) };
  return { id: "list", build: () => listScreen(context) };
}

function render() {
  const state = current; if (!state) return;
  // The locked screen stays while it opens, with nothing of the vault under or over it; a lock or a failure meanwhile draws it again. Under a request's card nothing
  // opens: the card would stay still meanwhile, and the first press on it would only end the opening.
  const open = state.phase === "ready" && state.created && state.unlocked && !flow.setup && !state.requestWindow && !erasing(state) && !flow.erase;
  if (opening) { if (open) return; opening(); opening = undefined; shown.screen = ""; }
  else if (open && !shown.overlay && /\|(locked\||hello$)/.test(shown.screen)) { opening = openDial(screen, () => { opening = undefined; shown.screen = shown.screen.replace(/\|(locked\|.*|hello)$/, "|opened"); render(); }); if (opening) return; }
  const t = dictionary(state.language), context: Context = { state, t };
  document.documentElement.lang = state.language; document.documentElement.dataset.theme = state.theme; document.documentElement.toggleAttribute("data-request", state.requestWindow);
  const next = pick(context), screenKey = `${state.language}|${next.id}`;
  const exclusive = erasing(state) || !!flow.erase;
  const ready = !exclusive && state.phase === "ready" && state.created && !flow.setup;
  const barKey = `${state.language}|${state.maximized}|${state.requestWindow}|${state.update}|${exclusive}|${ready}`;
  // A menu or popover anchored in the bar loses its anchor when the bar is drawn again, so it closes first.
  if (barKey !== shown.bar) {
    shown.bar = barKey; closePopoversIn(bar);
    bar.replaceChildren(titleBar(exclusive ? { state: { ...state, update: null }, t } : context));
    setBack(bar, t.back, goBack);
  }
  if (screenKey !== shown.screen) {
    // Another kind of screen (unlocking, Settings) fades: the one leaving goes in 0.1 s, then the new one comes in 0.16 s, never both at once. A screen drawn
    // again as itself (a prompt on the locked screen, another language) does not move.
    const before = shown.screen.split("|"), same = (id: string) => id === "hello" ? "locked" : id, moving = before.length > 1 && before[0] === state.language && same(before[1]) !== same(next.id.split("|")[0]) && !state.requestWindow && !(DOCK.includes(before[1]) && DOCK.includes(next.id));
    // Locked just now, in view: the dial turns back to rest.
    if (next.id.startsWith("locked|") && ["list", "settings", "import", "export"].includes(before[1]) && document.visibilityState === "visible") relock();
    shown.screen = screenKey; view.sheet(undefined);
    // What the screen left running (a timer, a listener, an open menu) stops with it.
    closePopovers(); watchers.length = 0; for (const leave of leavers.splice(0)) leave();
    view.back(); view.commands = {}; view.guard = next => next();
    if (!state.unlocked || state.phase !== "ready" || erasing(state)) { resetSession(); clearCopied(); view.modal(undefined); }
    if (moving) leave(screen, 1, copy => [copy.animate([{ opacity: 0 }], { duration: 100, easing: "ease-out", fill: "forwards" })]);
    const page = next.build(); if (moving) page.classList.add("arrive");
    screen.replaceChildren(page);
  }
  // A run or a permission waits over whatever is on screen. An unlock prompt is part of the locked screen itself, except in the request window, where it is the same card.
  const asked = !exclusive && state.phase === "ready" && state.created && state.prompt && (state.requestWindow || state.prompt.kind !== "unlock") ? state.prompt : undefined;
  const overlayKey = asked ? `${state.language}|${state.requestWindow}|${asked.id}|${asked.kind === "run" ? asked.problem ?? "" : asked.kind === "pick" ? JSON.stringify(asked.options) : ""}|${state.hello && !flow.helloOff}|${state.proofValid}` : "";
  // A refusal held for a pick is dropped once nothing waits for an answer, so it never outlives its pick.
  if (!state.prompt) flow.pickFailed = undefined;
  if (overlayKey !== shown.overlay) {
    const was = overlay.firstElementChild;
    // A request that goes leaves as a dialog does; one that takes the place of another comes in still, so the backdrop does not blink.
    if (!asked) leave(was, 40, dialogExit);
    shown.overlay = overlayKey; dialog?.dispose(); dialog = undefined; overlay.replaceChildren();
    if (asked) { dialog = request(context, asked); if (was) dialog.root.classList.add("swap"); overlay.append(dialog.root); }
  }
  dialog?.updateWaiting(state.waiting, state.batch, state.batchKey);
  screen.toggleAttribute("inert", Boolean(asked) || modal.childElementCount > 0);
  for (const watcher of [...watchers]) watcher(state);
  // Closing while the recovery key is unsaved asks first; the question stays up until it is answered.
  if (state.closing !== shown.closing) {
    shown.closing = state.closing;
    if (state.closing) {
      const t2 = t, close = dialogBox({ title: t2.closeKeyTitle, onescape: () => { void bridge.cancelClose(); } }, [h("p", { class: "lead" }, t2.closeKeyBody)],
        [button(t2.goBack, { primary: true, onclick: () => { void bridge.cancelClose(); } }), button(t2.closeAnyway, { danger: true, onclick: () => { void bridge.confirmClose(); } })]);
      closingDialog = close.root; view.modal(close.root); queueMicrotask(() => close.dialog.focus());
    } else if (closingDialog) { if (modal.contains(closingDialog)) view.modal(undefined); closingDialog = undefined; }
  }
}

function apply(state: AppState) {
  const operation = state.erase?.operation;
  if (operation) {
    const stage = "phase" in operation ? "active" : operation.state;
    const key = `${operation.id}|${stage}`;
    if (observedErase !== key) {
      observedErase = key;
      if (operation.state === "cancelled") {
        flow.erase = state.unlocked ? "settings" : "locked"; flow.eraseNote = "intact";
      } else {
        resetSession();
        flow.first = "welcome"; flow.createAccount = undefined; flow.setup = undefined; flow.unlock = "locked";
        flow.erase = undefined; flow.eraseNote = undefined; flow.exportLocked = undefined; flow.note = undefined;
        flow.pickFailed = undefined; flow.pickCard = undefined; flow.helloOff = false; flow.hello++;
        flow.eraseResult = operation.state === "complete" ? operation.result : undefined;
      }
    }
  }
  const opened = state.unlocked && current?.unlocked === false;
  current = state;
  // The list is asked for the moment Vault opens, so that it is there when the screen that shows it is drawn.
  if (opened && !state.requestWindow) void bridge.entries().then(result => { if (result.ok && current?.unlocked && !session.loaded) { session.entries = result.entries; session.loaded = true; } });
  if (state.unlocked) { flow.unlock = "locked"; flow.note = undefined; flow.exportLocked = undefined; }
  render();
  const wanted = state.openEntry;
  if (wanted && wanted.seq !== openedEntry && state.unlocked && !state.requestWindow) {
    openedEntry = wanted.seq;
    // A form with unsaved changes is asked about first. A list that is not drawn yet reads the session when it is.
    view.guard(() => {
      session.page = "list"; session.selected = wanted.id; session.mode = "view"; session.kind = undefined; session.detailOpen = true; session.started = true;
      view.redraw(); view.commands.open?.();
    });
  }
}

if (!window.vault) {
  document.body.replaceChildren();
} else {
  view.redraw = render; view.sync = async () => { apply(await bridge.state()); };
  view.sheet = page => { sheet.replaceChildren(...page ? [page] : []); };
  view.leave = cleanup => { leavers.push(cleanup); };
  view.watch = listener => { watchers.push(listener); return () => { watchers = watchers.filter(other => other !== listener); }; };
  view.state = () => current!;
  view.back = back => { goBack = back; setBack(bar, dictionary(current?.language ?? "en").back, back); };
  // Ctrl F searches, Ctrl N adds, Ctrl L locks and Ctrl , opens the settings; Escape goes back.
  addEventListener("keydown", event => { if (current) shortcut(event, {
    covered: () => !!(overlay.childElementCount || modal.childElementCount || document.querySelector(".popover")),
    back: () => goBack,
    open: () => current!.phase === "ready" && current!.created && current!.unlocked && !current!.requestWindow && !flow.setup && !flow.erase && !erasing(current!),
    page: () => session.page,
    lock: () => { void bridge.lock(); },
    settings: () => view.guard(openSettings),
    list: what => { const run = () => view.commands[what]?.(); if (session.page === "list") run(); else view.guard(() => { session.page = "list"; view.redraw(); run(); }); },
  }); });
  // A dialog over the whole window holds everything else still until it is answered.
  view.modal = page => {
    if (page && !modal.childElementCount && document.activeElement instanceof HTMLElement) modalOpener = document.activeElement;
    const was = modal.firstElementChild;
    if (!page) leave(was, 45, dialogExit); else if (was && was !== page) page.classList.add("swap");
    modal.replaceChildren(...page ? [page] : []);
    const held = modal.childElementCount > 0;
    for (const part of [bar, screen, overlay]) part.toggleAttribute("inert", held || part === screen && Boolean(current && !erasing(current) && !flow.erase && current.prompt && current.prompt.kind !== "unlock" && current.created));
    if (!held) {
      if (modalOpener?.isConnected && modalOpener.getClientRects().length) modalOpener.focus({ preventScroll: true });
      modalOpener = undefined;
    }
  };
  bridge.onState(state => { received = true; apply(state); });
  void bridge.state().then(state => { if (!received) apply(state); });
  // The first touch tells the main process that a person is here, which keeps a start for prompts only open.
  let touched = false;
  for (const name of ["pointerdown", "keydown"]) addEventListener(name, () => { if (!touched) { touched = true; void bridge.interact(); } }, { capture: true });
  addEventListener("contextmenu", event => event.preventDefault());
}
