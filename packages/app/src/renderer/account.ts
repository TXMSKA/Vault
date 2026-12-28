import type { AccountView, LocalView } from "../shared/api.js";
import { conflictsOf } from "./conflicts.ts";
import { accountUsage, cosmicProblem, currentLocalProblem, localProblem } from "./account-state.ts";
import { div, h } from "./dom.ts";
import type { Dictionary } from "./i18n.ts";
import { icon } from "./icons.ts";
import { dialogBox } from "./overlays.ts";
import { busy, button, checkbox, link, notice } from "./parts.ts";
import { session } from "./session.ts";
import { browserFlow } from "./sync.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

const brand = ["vault-app-icon.svg", "icon-512.png", "lyra.svg", "nova-icon.png", "horizon-icon.svg", "blueprint-icon.svg"];
const mark = () => h("img", { class: "account-mark", src: "brand/cosmic-mark-small.svg", alt: "", width: 42, height: 42 });

/** A long name or email ends in an ellipsis. The full identity still names the group. */
function identity(account: AccountView): HTMLElement {
  const email = account.email ?? "", displayName = account.displayName?.trim();
  const name = displayName && h("strong", { class: "account-name" }, displayName);
  const address = h("span", { class: "account-email", title: email, role: "group", "aria-label": email }, email);
  const text = div("account-identity", name, address);
  const accessible = [displayName, email].filter(Boolean).join(", ");
  text.setAttribute("role", "group"); text.setAttribute("aria-label", accessible); text.title = accessible;
  return text;
}

function meter(percent: number | null, label: string) {
  if (percent === null) return null;
  const fill = h("span");
  fill.style.width = `${percent}%`;
  return h("span", { class: "account-meter", role: "meter", "aria-label": label, "aria-valuenow": percent, "aria-valuemin": 0, "aria-valuemax": 100 }, fill);
}

export function accountMenuContent(t: Dictionary, account?: AccountView, local?: LocalView, language: "en" | "es" = "en", failed = false): HTMLElement {
  const trouble = Boolean(failed || currentLocalProblem(local) || account?.problem || account?.storageStale);
  const label = account?.signedIn ? identity(account)
    : div("account-identity", h("strong", { class: "account-name" }, "Cosmic"), h("span", { class: "account-email" }, account ? t.signedOut : failed ? t.accountUnavailable : t.loadingAccount));
  const initial = Array.from(account?.displayName?.trim() || account?.email || "")[0];
  const avatar = h("span", { class: `account-avatar${initial ? " signed" : ""}`, "aria-hidden": "true" },
    initial ? initial.toLocaleUpperCase(language) : icon("userRound", 18));
  const usage = account?.signedIn && account.storage ? accountUsage(account.storage, t, language) : null;
  return div("account-menu-content",
    div("account-menu-top", avatar, label, trouble && h("span", { class: "account-menu-warning", title: t.accountWarning, "aria-label": t.accountWarning }, icon("triangleAlert", 16)), icon("chevronRight", 16)),
    usage && h("div", { class: "account-menu-storage", "data-tone": usage.tone }, meter(usage.percent, usage.full), div("account-menu-space",
      h("span", {}, t.storage), h("span", {}, usage.free))));
}

type Action = { label: string; run(): void; disabled?: boolean };
type AccountNotice = { code: string; text: string; actions?: Action[]; local?: boolean; progress?: boolean };

export function accountSection(context: Context): HTMLElement {
  const { t, state } = context;
  const root = div("account-section");
  const conflicts = conflictsOf(context, { changed: () => draw() });
  let account: AccountView | undefined, local: LocalView | undefined;
  let accountReadError = false, localReadError = false, issue = session.accountIssue, localIssue: string | undefined;
  session.accountIssue = undefined;
  // The person confirmed the dialog and sync is not on yet: accepting the policies or trying again goes on without asking twice.
  let wanted = false, disposed = false, working: "account" | "local" | undefined, dialogOpen = false;
  let accountRead = 0, localRead = 0;

  const browser = browserFlow(draw, async () => {
    issue = undefined;
    await readAccount();
    if (disposed) return;
    if (account?.sync && !account.problem) await updateAccount(bridge.syncNow);
    else if (wanted && account?.signedIn && !account.sync) await updateAccount(bridge.syncEnable);
  }, code => {
    issue = code; draw(); void readAccount();
  }, () => { issue = undefined; draw(); void readAccount(); });

  function startBrowser(step: "signing" | "accepting") {
    if (step === "signing") wanted = false;
    issue = undefined; localIssue = undefined;
    void browser.start(step);
  }
  async function readAccount(paint = true) {
    const revision = ++accountRead, result = await bridge.accountStatus();
    if (disposed || revision !== accountRead) return;
    if (result.ok && !accountReadError && JSON.stringify(account) === JSON.stringify(result.account)) { if (paint) draw(); return; }
    if (result.ok) account = result.account;
    accountReadError = !result.ok;
    draw();
  }
  async function readLocal(keepIssue = false) {
    const revision = ++localRead, result = await bridge.localStatus();
    if (disposed || revision !== localRead) return;
    if (!keepIssue && result.ok && localIssue && result.local.state === "ready" && !result.local.problem) localIssue = undefined;
    else if (result.ok && !localReadError && JSON.stringify(local) === JSON.stringify(result.local)) return;
    if (result.ok) local = result.local;
    localReadError = !result.ok;
    draw();
  }
  function refresh() {
    if (disposed || browser.step || working || dialogOpen || document.hidden) return;
    void readAccount(false); void readLocal(); void conflicts.load();
  }
  async function updateAccount(work: typeof bridge.syncEnable) {
    if (working) return;
    working = "account"; accountRead++; issue = undefined; localIssue = undefined; draw();
    const result = await work();
    working = undefined;
    if (disposed) return;
    if (result.ok) { account = result.account; wanted = false; accountReadError = false; }
    else if (result.code !== "cancelled") {
      issue = result.code;
      if (issue === "sync_dataset_exists") wanted = false;
      void readAccount();
    }
    draw();
  }
  async function updateLocal(work: typeof bridge.localChange) {
    if (working) return;
    working = "local"; localRead++; localIssue = undefined; issue = undefined; draw();
    const progress = globalThis.setInterval(() => { void readLocal(); }, 500);
    const result = await work().finally(() => globalThis.clearInterval(progress));
    working = undefined; localRead++;
    if (disposed) return;
    if (result.ok) { local = result.local; localReadError = false; }
    else if (result.code !== "cancelled") { localIssue = result.code; void readLocal(true); }
    else if (local?.state === "moving" || local?.state === "checking") void readLocal();
    draw();
  }
  const action = (label: string, run: () => void, disabled?: boolean): Action => ({ label, run, disabled });
  const change = action(t.change, () => { void updateLocal(bridge.localChange); });
  const retryLocal = action(t.retryAccount, () => { void updateLocal(bridge.localRetry); });
  const retryAccount = action(t.retryAccount, () => {
    if (account?.sync) void updateAccount(bridge.syncNow);
    else if (wanted && account?.signedIn) void updateAccount(bridge.syncEnable);
    else { issue = undefined; void readAccount(); draw(); }
  });
  const connect = action(t.connect, () => startBrowser("signing"));
  const signOut = action(t.signOut, () => disconnect(true));
  const accept = action(t.acceptInBrowser, () => startBrowser("accepting"));

  function disconnect(signingOut: boolean) {
    if (working || dialogOpen) return;
    if (!account?.sync) { void updateAccount(() => bridge.accountDisconnect({ removeCopies: false, signOut: true })); return; }
    dialogOpen = true;
    const remove = checkbox(t.removeCopies, false, () => undefined);
    const out = checkbox(t.signOutToo, signingOut, () => undefined);
    const status = div("slot");
    const close = () => { dialogOpen = false; view.modal(undefined); };
    let saving = false;
    const { root: modal, dialog } = dialogBox({ title: t.turnOffTitle, onescape: () => { if (!saving) close(); } },
      [h("p", { class: "lead" }, t.turnOffBody), remove.root, out.root, h("p", { class: "line" }, t.removeCopiesBody), status],
      [button(t.cancel, { onclick: close }), button(t.turnOffYes, { danger: true, type: "submit" })]);
    dialog.addEventListener("submit", async () => {
      if (saving) return;
      saving = true; accountRead++;
      const result = await busy(dialog, () => bridge.accountDisconnect({ removeCopies: remove.input.checked, signOut: out.input.checked }));
      saving = false;
      if (disposed) return;
      if (result.ok) {
        account = result.account; accountReadError = false; issue = undefined; localIssue = undefined; wanted = false;
        close(); draw();
      } else {
        status.replaceChildren(notice("circleAlert", cosmicProblem(t, result.code), "error"));
        void readAccount();
      }
    });
    view.modal(modal); queueMicrotask(() => dialog.focus());
  }

  /** Asks before sync is turned on. A refusal is told on the Account section, where its own buttons are. */
  function enable() {
    if (working || dialogOpen) return;
    dialogOpen = true; wanted = false;
    const close = () => {
      dialogOpen = false; view.modal(undefined);
      root.querySelector<HTMLButtonElement>('[data-account-control="sync"]')?.focus({ preventScroll: true });
    };
    let saving = false;
    const { root: modal, dialog } = dialogBox({ title: t.startTitle, glyph: "refreshCw", onescape: () => { if (!saving) close(); } },
      [h("p", { class: "lead" }, t.startBody), h("p", { class: "line" }, t.startKeep)],
      [button(t.cancel, { onclick: close }), button(t.startSync, { primary: true, type: "submit" })]);
    dialog.addEventListener("submit", async () => {
      if (saving) return;
      saving = true; wanted = true;
      await busy(dialog, () => updateAccount(bridge.syncEnable));
      saving = false;
      if (!disposed) close();
    });
    view.modal(modal); queueMicrotask(() => dialog.focus());
  }

  function message(): AccountNotice | undefined {
    const localCode = localIssue ?? currentLocalProblem(local);
    const cloudCode = issue ?? account?.problem ?? (accountReadError ? "unavailable" : undefined);
    if (browser.step) return { code: browser.step, text: browser.body(t), progress: true,
      actions: [action(t.openAgain, browser.reopen, browser.opening), action(t.cancel, browser.cancel)] };
    if (local?.state === "moving" || local?.state === "checking") return { code: local.state, text: local.state === "moving" ? t.movingLocal : t.loadingLocal, local: true, progress: true };
    if (localCode === "local_missing" || localCode === "local_offline") {
      const lost = (local?.state === "missing" || local?.state === "offline") && !local.isDefault;
      return { code: localCode, text: t.localMissing, local: true, actions: [retryLocal,
        lost ? action(t.useDefault, () => { void updateLocal(bridge.localDefault); }) : change] };
    }
    if (localCode && localCode !== "local_cleanup") return { code: localCode, text: localProblem(t, localCode), local: true, actions: [retryLocal, change] };
    if (cloudCode === "sync_signin_required") return { code: cloudCode, text: t.problemSignIn, actions: [connect,
      ...account?.sync && !account.signedIn ? [action(t.turnOffYes, () => disconnect(false))] : []] };
    if (cloudCode === "sync_dataset_exists") return { code: cloudCode, text: t.takenAlert, actions: [action(t.otherAccount, () => startBrowser("signing")), signOut] };
    if (cloudCode) {
      const text = cosmicProblem(t, cloudCode);
      const stale = account?.storageStale && !["sync_acceptance_required", "sync_plan_required", "sync_signin_required"].includes(cloudCode);
      const actions = cloudCode === "sync_acceptance_required" ? [accept] :
        cloudCode === "sync_signin_failed" || cloudCode === "sync_signin_timeout" ? [connect] : [retryAccount];
      return { code: cloudCode, text: stale ? `${text} ${t.storageStale}` : text, actions };
    }
    if (localCode === "local_cleanup") return { code: localCode, text: t.localCleanup, local: true, actions: [retryLocal] };
    if (localReadError) return { code: "local_error", text: t.localReadFailed, local: true, actions: [retryLocal, change] };
    if (account?.storageStale) return { code: "storage_stale", text: t.storageStale, actions: [retryAccount] };
    if (account?.sync && !account.storage) return { code: "storage_unknown", text: t.storageUnavailable, actions: [retryAccount] };
  }
  function noticeView(item: AccountNotice) {
    return h("div", { class: `account-notice${item.progress ? " progress" : ""}`, "data-state": item.code },
      icon(item.progress ? "info" : "triangleAlert", 18), h("span", { role: item.progress ? "status" : "alert" }, item.text),
      item.actions && div("account-actions", ...item.actions.map((item, index) =>
        h("button", { class: "btn", type: "button", "data-account-control": `notice-${index}`,
          disabled: item.disabled || Boolean(working), onclick: item.run }, item.label))));
  }
  function draw() {
    if (disposed) return;
    const active = document.activeElement?.getAttribute("data-account-control");
    const signed = Boolean(account?.signedIn), messageSpec = message(), noticeNode = messageSpec && noticeView(messageSpec);
    const stack = h("span", { class: "account-brand", "aria-hidden": "true" },
      ...brand.slice(0, 3).map((name, index) => {
        const image = h("img", { src: `brand/${name}`, alt: "", width: 24, height: 24 });
        image.style.zIndex = String(3 - index);
        return image;
      }));
    const running = Boolean(working || browser.step);
    const bannerAction = signed ? signOut : connect;
    const banner = div("account-banner-container", div("account-banner",
      mark(), signed ? identity(account!) : h("strong", { class: "account-heading", role: account || accountReadError ? undefined : "status" }, account || accountReadError ? t.connectCosmic : t.loadingAccount),
      stack, h("button", { class: `account-button${signed ? " outlined" : ""}`, type: "button", "data-account-control": "identity",
        disabled: running || !account && !accountReadError, onclick: bannerAction.run }, bannerAction.label)));
    const changeFolder = link(change.label, change.run);
    changeFolder.setAttribute("data-account-control", "local"); changeFolder.disabled = Boolean(working || local?.state === "moving" || local?.state === "checking");
    const path = local?.path;
    const localRow = div("account-row account-local", icon("folder", 18), h("strong", {}, t.local),
      h("span", { class: "account-path", title: path, role: "group", "aria-label": path }, h("span", {}, path ?? "")), changeFolder);
    const checked = Boolean(account?.sync);
    const toggle = h("button", { class: `toggle${checked ? " on" : ""}`, type: "button", role: "switch", "aria-label": t.syncTitle,
      "aria-checked": String(checked), "data-account-control": "sync", disabled: running, onclick: () => {
        if (checked) { disconnect(false); return; }
        enable();
      } }, div("knob"));
    const usage = checked && accountUsage(account?.storage ?? null, t, state.language ?? "en");
    const syncRow = signed && div(`account-row account-sync${usage && usage.compact.length > 14 ? " long-usage" : ""}`, icon("refreshCw", 18), h("strong", {}, t.syncTitle), usage &&
      h("span", { class: "account-usage", "data-tone": usage.tone, role: "group", "aria-label": usage.full, title: usage.full },
        meter(usage.percent, usage.full),
        h("span", { class: "account-usage-full", "aria-hidden": "true" }, usage.full),
        h("span", { class: "account-usage-short", "aria-hidden": "true" }, usage.compact)), toggle);
    root.replaceChildren(banner, ...noticeNode && !messageSpec?.local ? [noticeNode] : [], div("account-rows", syncRow, conflicts.row(), localRow),
      ...noticeNode && messageSpec?.local ? [noticeNode] : []);
    if (active) {
      const control = root.querySelector<HTMLButtonElement>(`[data-account-control="${active}"]`);
      if (!control?.disabled) control?.focus({ preventScroll: true });
    }
  }

  draw();
  refresh();
  void conflicts.load();
  view.watch(() => {
    if (!session.accountIssue) return;
    issue = session.accountIssue; session.accountIssue = undefined; draw();
  });
  const timer = globalThis.setInterval(refresh, 15000);
  document.addEventListener("visibilitychange", refresh);
  view.leave(() => {
    disposed = true; conflicts.dispose(); browser.dispose(); globalThis.clearInterval(timer);
    document.removeEventListener("visibilitychange", refresh);
    if (dialogOpen && view.state?.().unlocked) view.modal(undefined);
  });
  return root;
}
