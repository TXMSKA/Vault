import { cosmicProblem, localProblem } from "./account-state.ts";
import { div, h, span } from "./dom.ts";
import type { Child } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { busy, button, centred, field, heading, link, notice, reason } from "./parts.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";
import type { Dictionary } from "./i18n.ts";
import type { JoinCredentials, Result } from "../shared/api.js";

type BrowserStep = "signing" | "accepting";
type BrowserAccount = { account?: string; datasets?: number };

/** The main process owns the URL and polling. Only the current wait can update the screen. */
export function browserFlow(onChange: () => void, complete: (result: BrowserAccount) => void, fail: (code: string) => void,
  onCancel: (step: BrowserStep, pendingOpen?: Promise<Result>) => void) {
  let step: BrowserStep | undefined, attempt = 0, opening = false, reopening = false, retainedSignIn = false, error: string | undefined;
  let pendingOpen: Promise<Result> | undefined;
  async function start(mode: BrowserStep) {
    if (step) return;
    const id = ++attempt;
    step = mode; opening = true; reopening = false; error = undefined; onChange();
    pendingOpen = (mode === "signing" ? bridge.syncSignIn() : bridge.syncAcceptance()).catch(() => ({ ok: false, code: "unavailable" }));
    const opened = await pendingOpen;
    if (id !== attempt) return;
    opening = false; pendingOpen = undefined;
    if (!opened.ok) { step = undefined; if (opened.code === "cancelled") onCancel(mode); else fail(opened.code); return; }
    onChange();
    const result = await (mode === "signing" ? bridge.syncWait() : bridge.syncAcceptanceWait()).catch(() => ({ ok: false as const, code: "unavailable" }));
    if (id !== attempt) return;
    step = undefined;
    if (result.ok) { retainedSignIn = false; complete(result); }
    else if (result.code === "cancelled") onCancel(mode);
    else { retainedSignIn ||= mode === "signing" && result.code === "sync_acceptance_required"; fail(result.code); }
  }
  function stop() {
    attempt++;
    const waiting = step || retainedSignIn;
    step = undefined; pendingOpen = undefined; opening = false; reopening = false; retainedSignIn = false; error = undefined;
    if (waiting) void bridge.syncCancel().catch(() => undefined);
  }
  return {
    get step() { return step; },
    get opening() { return opening; },
    body: (t: Dictionary) => error ? cosmicProblem(t, error) : step === "signing" ? t.signingBody : t.acceptingBody,
    start,
    async reopen() {
      if (!step || opening || reopening) return;
      const id = attempt, mode = step;
      reopening = true;
      const result = await (step === "signing" ? bridge.syncSignInOpen() : bridge.syncAcceptanceOpen()).catch(() => ({ ok: false as const, code: "unavailable" }));
      if (id !== attempt || step !== mode) return;
      reopening = false;
      error = result.ok ? undefined : result.code; onChange();
    },
    cancel() { const mode = step, pending = pendingOpen; if (mode) { stop(); onCancel(mode, pending); } },
    dispose: stop,
  };
}

export const cosmicMark = (size: number) => h("img", { src: "brand/cosmic-mark-small.svg", alt: "", width: size, height: size });
export const cloudTag = (t: Dictionary) => h("span", { class: "wtag" }, icon("cloud", 14), " ", t.cloudTag);

const welcomeBack = () => go(() => { flow.first = "welcome"; });

function joinStep(t: Dictionary) {
  const root = centred(400), form = root.querySelector("form")!, first = flow.first;
  let submit: (() => Promise<void>) | undefined, typed: HTMLInputElement | undefined;
  let disposed = false, working = false, recovery = false;

  view.leave(() => { disposed = true; if (typed) typed.value = ""; });
  form.addEventListener("submit", () => { if (!working && !disposed) void submit?.(); });

  function paint(focus: HTMLElement, ...children: Child[]) {
    if (disposed) return;
    if (typed) typed.value = "";
    typed = undefined; submit = undefined;
    form.replaceChildren(...children.filter(child => child !== false && child != null));
    queueMicrotask(() => { if (!disposed && form.contains(focus)) focus.focus(); });
  }
  async function work<T>(operation: () => Promise<T>) {
    working = true;
    try { return await busy(form, operation); }
    finally { working = false; }
  }
  function credentials(title: HTMLElement, identity: HTMLElement, back: HTMLButtonElement, issue: HTMLElement | undefined,
    open: (input: JoinCredentials) => Promise<Result>, redraw: () => void, fail: (code: string) => void, errorFocus?: HTMLElement) {
    const secret = field({ label: recovery ? t.recoveryKey : t.masterPassword, name: recovery ? "recovery" : "password",
      mono: true, secret: true, reveal: true, autocomplete: recovery ? "off" : "current-password", t });
    const status = div("slot", issue);
    const switchKey = link(recovery ? t.masterPassword : t.recoveryKey, () => {
      if (working || disposed) return;
      recovery = !recovery; redraw();
    });
    paint(errorFocus ?? secret.input, title, identity, div("fg", secret.root, div("", switchKey)), status,
      div("actions", back, div("fill"), button(t.open, { primary: true, type: "submit" })));
    typed = secret.input;
    submit = async () => {
      const text = secret.input.value;
      secret.input.value = ""; secret.error(); status.replaceChildren();
      if (!text) { secret.input.focus(); return; }
      const result = await work(() => open(recovery ? { recovery: text } : { password: text }));
      if (result.ok) {
        if (flow.first === first) flow.first = "welcome";
        if (!disposed) await view.sync();
        return;
      }
      if (disposed) return;
      if (result.code === "locked") { secret.error(recovery ? t.joinWrongRecovery : t.joinWrong); secret.input.focus(); }
      else fail(result.code);
    };
  }
  return { root, paint, work, credentials, get inactive() { return working || disposed; },
    resetSecret() { recovery = false; } };
}

function joinName(glyph: HTMLElement | SVGElement, name: string, change: HTMLButtonElement) {
  return div("joinwho", glyph, h("span", { class: "joinname", title: name }, name), change);
}
function joinRow(glyph: IconName, label: string, onclick: () => void) {
  return h("button", { class: "joinrow", type: "button", onclick }, icon(glyph, 18),
    span("strong", label), div("fill"), icon("chevronRight", 16));
}
function joinProblem(t: Dictionary, code: string) {
  return code.startsWith("local_") ? localProblem(t, code) :
    code.startsWith("sync_") || code === "quantum_url_required" ? cosmicProblem(t, code) : reason(t, code);
}

/** The folder selection stays in main, including across a cancelled Change dialog. */
export function existing({ t }: Context): HTMLElement {
  const step = joinStep(t);
  let selected: string | undefined;
  view.leave(() => { void bridge.localCancelJoin(); });

  async function pick() {
    if (step.inactive) return;
    const result = await step.work(bridge.localChooseJoin);
    if (step.inactive) return;
    if (result.ok) { selected = result.name; step.resetSecret(); folder(); }
    else if (result.code !== "cancelled") rows(result.code);
    else if (selected) folder(true);
    else rows();
  }
  function rows(error?: string) {
    selected = undefined; step.resetSecret();
    const location = joinRow("folder", t.vaultLocation, pick);
    step.paint(location, heading(t.useExisting, 22), div("choices", location,
      joinRow("fileArchive", t.backupChoice, () => go(() => { flow.first = "restore"; }))),
      error && notice("circleAlert", joinProblem(t, error), "error"),
      div("actions", button(t.back, { onclick: welcomeBack })));
  }
  function folder(focusChange = false) {
    const change = link(t.change, pick);
    const back = button(t.back, { onclick: () => { void bridge.localCancelJoin(); rows(); } });
    step.credentials(heading(t.vaultLocation, 22), joinName(icon("folder", 18), selected!, change), back,
      undefined, input => bridge.localJoin(input), () => folder(), error => rows(error), focusChange ? change : undefined);
  }
  rows();
  return step.root;
}

export function cosmic({ t }: Context): HTMLElement {
  const step = joinStep(t);
  let account = flow.createAccount ? { name: flow.createAccount, datasets: 0 } : undefined;
  flow.createAccount = undefined;
  let previous: typeof account, error: string | undefined, acceptingFrom: string | undefined;
  const browser = browserFlow(draw, result => {
    if (result.account !== undefined && result.datasets !== undefined) account = { name: result.account, datasets: result.datasets };
    previous = undefined; error = undefined; draw();
  }, code => { error = code; draw(); }, (mode, pending) => { void cancelled(mode, pending); });
  view.leave(browser.dispose);

  function start(mode: BrowserStep) {
    if (step.inactive || browser.step) return;
    acceptingFrom = mode === "accepting" ? error : undefined;
    error = undefined; void browser.start(mode);
  }
  async function cancelled(mode: BrowserStep, pendingOpen?: Promise<Result>) {
    if (mode === "accepting") { error = account ? undefined : acceptingFrom; draw(); return; }
    if (!previous) { welcomeBack(); return; }
    const result = await step.work(async () => {
      // Starting a different sign-in can replace the saved account before its page opens.
      await pendingOpen;
      return bridge.accountStatus().catch(() => ({ ok: false as const }));
    });
    if (step.inactive) return;
    if (result.ok && result.account.signedIn && result.account.email === previous.name) account = previous;
    previous = undefined; error = undefined; draw();
  }
  async function back() {
    if (step.inactive) return;
    await step.work(() => bridge.accountDisconnect({ removeCopies: false, signOut: true }).catch(() => undefined));
    if (!step.inactive) welcomeBack();
  }
  function draw() {
    if (step.inactive) return;
    const title = div("whead", heading("Cosmic", 22), cloudTag(t));
    if (browser.step) {
      const cancelButton = button(t.cancel, { onclick: browser.cancel });
      const reopen = button(t.openAgain, { disabled: browser.opening, onclick: browser.reopen });
      const focus = document.activeElement?.textContent === t.openAgain && !reopen.disabled ? reopen : cancelButton;
      step.paint(focus, title, div("first-wait", div("waiticon", icon("externalLink", 22)),
        h("p", { class: "lead", role: "status" }, browser.body(t)), div("actions gap", cancelButton, reopen)));
      return;
    }
    const accept = error === "sync_acceptance_required" ? button(t.acceptInBrowser, { onclick: () => start("accepting") }) : undefined;
    const issue = !error ? undefined : accept
      ? div("alert", icon("triangleAlert", 18), h("span", { class: "grow", role: "alert" }, joinProblem(t, error)), accept)
      : notice("circleAlert", joinProblem(t, error), "error");
    const backButton = button(t.back, { onclick: back });
    if (!account) {
      const retry = !accept && button(error ? t.tryAgain : t.connect, { primary: true, onclick: () => start("signing") });
      step.paint(accept || retry || backButton, title, issue, div("actions", backButton, div("fill"), retry));
      return;
    }
    const change = link(t.change, () => {
      if (step.inactive) return;
      previous = account; account = undefined; step.resetSecret(); start("signing");
    });
    const identity = joinName(cosmicMark(22), account.name, change);
    if (account.datasets) {
      step.credentials(title, identity, backButton, issue, bridge.syncJoin, () => { error = undefined; draw(); }, code => { error = code; draw(); }, accept);
      return;
    }
    const createNew = button(t.createNew, { primary: true, onclick: () => go(() => {
      flow.createAccount = account!.name; flow.first = "create";
    }) });
    step.paint(createNew, title, identity, notice("info", t.joinEmpty), div("actions", backButton, div("fill"), createNew));
  }
  if (account) draw(); else start("signing");
  return step.root;
}
