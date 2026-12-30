import type { AppState, SettingsView } from "../shared/api.js";
import { accountSection } from "./account.ts";
import { IDLE_CHOICES, LANGUAGE_CHOICES, withChoice } from "./choices.ts";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { closePopovers, openMenu, opened } from "./menu.ts";
import { clearToast, dialogBox, SHORT_TOAST, showToast } from "./overlays.ts";
import { busy, button, field, notice, reason, setToggle, toggle } from "./parts.ts";
import { allowedText, dock } from "./dock.ts";
import { house } from "./house-words.ts";
import { listSeparator } from "./list-split.ts";
import { withoutBuild } from "./text.ts";
import { allowEverything, proofDialog, timeSelect } from "./times.ts";
import type { Time } from "./times.ts";
import { session } from "./session.ts";
import type { SettingsAnchor } from "./session.ts";
import { importScreen, openImport } from "./import.ts";
import { openExport } from "./export.ts";
import { openErase } from "./erase.ts";
import { phonesSection } from "./phones.ts";
import { appsSection } from "./apps.ts";
import { openRestoreInto } from "./restore.ts";
import { openChangePassword } from "./password.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

let jumpTo: ((anchor: SettingsAnchor) => void) | undefined;
/** Opens Settings; with a category, that one is open at once (in one column too), and without, the list of categories is. */
export function openSettings(anchor?: SettingsAnchor): void {
  session.settingsAnchor = anchor ?? "account";
  session.settingsOpen = !!anchor;
  session.mode = "view";
  if (session.page === "settings") { jumpTo?.(session.settingsAnchor); return; }
  session.page = "settings";
  view.redraw();
}

/** Windows Hello needs the master password once, in the board's dialog; it is typed here and goes to the service, nowhere else. */
function askPassword({ t }: Context): Promise<boolean> {
  return new Promise(done => {
    const password = field({ label: t.masterPassword, name: "password", mono: true, secret: true, reveal: true, autocomplete: "current-password", t }), slot = div("slot");
    const finish = (answer: boolean) => { view.modal(undefined); done(answer); };
    const { root, dialog } = dialogBox({ title: t.helloOnTitle, onescape: () => finish(false) }, [h("p", { class: "lead" }, t.helloOnBody), password.root, slot],
      [button(t.cancel, { onclick: () => finish(false) }), button(t.turnOn, { primary: true, type: "submit" })]);
    dialog.addEventListener("submit", async () => {
      const typed = password.input.value; password.error(); slot.replaceChildren();
      if (!typed) { password.input.focus(); return; }
      const result = await busy(dialog, () => bridge.enableHello({ password: typed }));
      if (result.ok) { password.input.value = ""; finish(true); await view.sync(); return; }
      password.input.value = ""; password.input.focus();
      if (result.code === "locked") password.error(t.passwordWrong); else slot.replaceChildren(notice("circleAlert", result.code === "unavailable" ? t.helloUnavailable : reason(t, result.code), "error"));
    });
    view.modal(root); queueMicrotask(() => password.input.focus());
  });
}
/**
 * Settings: at the left the categories, each with a line of what it is set to; at the right the one that is open. In one column the categories come first and a
 * category takes the whole window. Every choice is saved the moment it is made, and the window follows what the service answers.
 */
export function settingsScreen(context: Context): HTMLElement {
  const { state, t } = context, words = house(state.language);
  let current: SettingsView = state.settings, latest: AppState = state, saving = false, active = true;
  const follow: ((values: SettingsView) => void)[] = [];
  const drawChoices = (values: SettingsView) => { for (const draw of follow) draw(values); };
  /** What happened is said in the notice the entries use, at the foot of the page and over it, so nothing in the page moves. */
  function tell(text: string, tone?: "error") {
    if (!active) return;
    showToast(detail, { text, tone, closeLabel: t.close, ms: SHORT_TOAST });
  }
  const showError = (code: string) => tell(reason(t, code), "error");
  const quiet = () => { clearToast(detail); };
  /** The four choices alone: the times travel only when one of them is what changes. */
  const four = (values: SettingsView): SettingsView => ({ idleMinutes: values.idleMinutes, lockWithLastApp: values.lockWithLastApp, language: values.language, theme: values.theme });
  // A choice made while another is being saved waits its turn; none is dropped in silence.
  let sent: Partial<SettingsView> = {}, waiting: Partial<SettingsView> = {};
  const shown = (): SettingsView => ({ ...current, ...sent, ...waiting });
  async function change<K extends keyof SettingsView>(key: K, value: SettingsView[K]) {
    if (shown()[key] === value) return;
    waiting = { ...waiting, [key]: value };
    quiet(); drawChoices(shown());
    if (saving) return;
    saving = true;
    try {
      while (Object.keys(waiting).length) {
        sent = waiting; waiting = {};
        let next = four(current);
        for (const name of Object.keys(sent) as (keyof SettingsView)[]) next = withChoice(next, name, sent[name]!);
        const result = await bridge.saveSettings(next).catch(() => ({ ok: false as const, code: "unavailable" }));
        sent = {};
        if (result.ok) { current = { ...current, ...next }; await view.sync().catch(() => undefined); }
        else { waiting = {}; showError(result.code); }
      }
    } finally {
      saving = false;
      if (active) drawChoices(current);
    }
  }
  function select<K extends "idleMinutes" | "language">(key: K, label: string, choices: readonly SettingsView[K][], name: (value: SettingsView[K]) => string): HTMLElement {
    const text = h("span", { class: "grow" }, name(current[key])), button = h("button", { class: "select", type: "button", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": `${label}: ${name(current[key])}` }, text, icon("chevronDown", 16));
    follow.push(next => { text.textContent = name(next[key]); button.setAttribute("aria-label", `${label}: ${name(next[key])}`); });
    button.addEventListener("click", () => {
      if (opened(button)) { closePopovers(); return; }
      openMenu(button, choices.map(choice => ({ label: name(choice), on: choice === shown()[key], run: () => { void change(key, choice); } })), { width: 144, align: "right", choose: true, label });
    });
    return button;
  }
  /** Sends a time; a looser one is answered `proof_required`, and then the proof is asked for and it is sent again. */
  async function saveTime(title: string, send: (proof: { password?: string; hello?: true }) => ReturnType<typeof bridge.saveSettings>) {
    quiet();
    const result = await send({}).catch(() => ({ ok: false as const, code: "unavailable" }));
    if (!result.ok && result.code === "proof_required") await proofDialog({ state: latest, t }, { title: words.proofTitle, subtitle: title, warning: words.proofBody, yes: words.confirmButton, send });
    else if (!result.ok) showError(result.code);
    await view.sync().catch(() => undefined);
    if (active) drawChoices(shown());
  }
  /** "Never" is asked for with its warning and the master password; Windows Hello is not enough. */
  async function never(subtitle: string, send: (proof: { password?: string; hello?: true }) => ReturnType<typeof bridge.saveSettings>) {
    await proofDialog({ state: latest, t }, { title: words.neverTitle, subtitle, warning: words.neverWarning, yes: words.useNever, hello: false, send });
    if (active) drawChoices(shown());
  }
  type TimeKey = "approveMinutes" | "phoneMinutes" | "requestMinutes" | "allowMinutes";
  function timeRow(key: TimeKey, title: string, line: string, choices: Time[], fallback: number, allowNever: boolean, name?: (value: Time) => string, glyph: IconName = "clock"): HTMLElement {
    const value = () => (current[key] === undefined ? fallback : current[key]) as Time;
    const picker = timeSelect(context, { label: title, choices, never: allowNever, value, custom: fallback || 15, words: name, pick: next => {
      if (next === value()) return;
      const send = (proof: { password?: string; hello?: true }) => bridge.saveSettings({ ...four(current), [key]: next, ...proof });
      const inheritsNever = next === "computer" && value() !== null && (current.approveMinutes === null || current.computers?.some(device => device.approveMinutes === null));
      if (next === null || inheritsNever) void never(title, send); else void saveTime(title, send);
    } });
    follow.push(picker.set);
    return row(glyph, title, picker.control, line);
  }
  const lastApp = toggle(words.lastAppRow, current.lockWithLastApp, false, on => { void change("lockWithLastApp", on); });
  follow.push(values => setToggle(lastApp, values.lockWithLastApp));
  let changingHello = false;
  const hello = toggle(t.hello, state.hello, !state.hello && !state.helloAvailable, on => { void changeHello(on); });
  async function changeHello(on: boolean) {
    if (changingHello) return;
    changingHello = true;
    quiet(); setToggle(hello, on);
    try {
      if (on) { if (!await askPassword(context)) setToggle(hello, false); }
      else {
        const result = await bridge.disableHello().catch(() => ({ ok: false as const, code: "unavailable" }));
        if (!result.ok) { setToggle(hello, true); showError(result.code); }
        await view.sync().catch(() => undefined);
      }
    } finally { changingHello = false; }
  }
  const unset = h("span", { class: "line", hidden: state.hello || state.helloAvailable }, t.helloUnset);

  const row = (glyph: IconName, title: string, control: HTMLElement | null, ...details: (HTMLElement | string | undefined)[]) =>
    div("v-s settings-row", div("v-gi", icon(glyph, 18)), div("v-tx scopy", h("strong", { class: "strong" }, title), ...details.map(item => typeof item === "string" ? h("span", { class: "line", title: item }, item) : item)), control);
  const card = (...rows: (HTMLElement | null)[]) => div("v-card settings-card", ...rows);
  const group = (title: string, ...rows: (HTMLElement | null)[]) => div("v-group", h("h3", { class: "v-cap" }, title), card(...rows));

  // Automatic approval: "everything" on or off now, and the duration each request offers.
  const allowLine = h("span", { class: "line" }), allowSlot = div("v-allow");
  const allowRow = div("v-s settings-row", div("v-gi", icon("check", 18)), div("v-tx scopy", h("strong", { class: "strong" }, words.allowEverything), allowLine), allowSlot);
  let painted: string | undefined | null = null;
  function paintAllow(next: AppState) {
    const until = allowedText(next), key = until ?? "";
    if (painted === key) return;
    painted = key; allowRow.classList.toggle("allowing", !!until);
    allowLine.textContent = until ? until.slice(until.indexOf(",") + 1).trim() : words.allowLine;
    allowSlot.replaceChildren(until
      ? button(words.stopAllow, { onclick: () => { void bridge.stopAllowAll().then(async result => { if (!result.ok) showError(result.code); await view.sync(); }); } })
      : button(words.turnOn, { onclick: () => { void allowEverything({ state: latest, t }, current.allowMinutes ?? 480, (minutes, proof) => proof.hello ? bridge.allowAllWithHello({ minutes }) : bridge.allowAll({ minutes, password: proof.password! })); } }));
  }
  paintAllow(state);
  const automatic = group(words.groupAuto, allowRow, current.allowMinutes === undefined ? null : timeRow("allowMinutes", words.allowDuration, words.allowDurationLine, [60, 480, 1440], 480, false, value => words.timeOf(value as number)));
  const deviceControls: (() => void)[] = [];
  const computerRow = (id: string, name: string) => {
    const value = () => { const found = current.computers?.find(computer => computer.id === id); return found ? found.approveMinutes : 15; };
    const title = words.onDevice(name), picker = timeSelect(context, { label: title, choices: [0, 15, 60], never: true, value, custom: 15, pick: next => {
      if (next === value() || next === "computer") return;
      const send = (proof: { password?: string; hello?: true }) => bridge.saveComputer({ id, approveMinutes: next, ...proof });
      if (next === null) void never(title, send); else void saveTime(title, send);
    } });
    deviceControls.push(picker.set);
    return row("laptop", title, picker.control, words.onDeviceLine);
  };
  const confirmation = current.approveMinutes === undefined ? null : group(words.groupConfirm);
  if (confirmation) {
    const local = timeRow("approveMinutes", words.onThisDevice, words.onThisDeviceLine, [0, 15, 60], 15, true, undefined, "monitor");
    const phone = current.phoneMinutes === undefined ? [] : [timeRow("phoneMinutes", words.phonesConfirm, words.phonesConfirmLine, ["computer", 0, 15], 15, true, undefined, "smartphone")];
    let devices = "";
    // Sync can add, rename or remove a device while Settings stays open. A time change alone keeps focus.
    const paintDevices = () => {
      const others = (current.computers ?? []).filter(device => !device.own);
      const key = JSON.stringify(others.map(device => [device.id, device.name]));
      if (devices === key) { for (const set of deviceControls) set(); return; }
      devices = key; deviceControls.length = 0;
      confirmation.querySelector(".settings-card")!.replaceChildren(local, ...others.map(device => computerRow(device.id, device.name)), ...phone);
    };
    paintDevices(); follow.push(paintDevices);
  }
  const requests = current.requestMinutes === undefined ? null : group(words.groupRequests, timeRow("requestMinutes", words.waitTime, words.waitTimeLine, [5, 15, 60], 15, false, value => words.timeOf(value as number)));
  // Passkeys are turned on in Windows Settings, not here: the row says whether they are on and opens that page. Only the Store package can be a provider.
  const passkeyState = h("span", { class: "line" }), passkeyRow = row("passkey", t.passkeysTitle, button(t.passkeysOpen, { glyph: "externalLink", onclick: () => { void bridge.passkeySettings(); } }), passkeyState);
  const paintPasskeys = (next: AppState) => { passkeyRow.hidden = next.passkeys === null; passkeyState.textContent = next.passkeys === "enabled" ? t.passkeysOn : t.passkeysOff; };
  paintPasskeys(state);

  const summaries = new Map<SettingsAnchor, HTMLElement>();
  const summary = (anchor: SettingsAnchor, text: string) => { const line = summaries.get(anchor); if (line) { line.textContent = text; line.title = text; } };
  const securitySummary = (values: SettingsView) => summary("security", words.summaryIdle(words.timeOf(values.idleMinutes)));
  follow.push(securitySummary);
  follow.push(values => summary("general", t.languageChoice(values.language)));
  const phones = phonesSection(context, { failed: showError, listed: count => summary("phones", words.summaryLinked(count)) });
  const apps = appsSection(context, { failed: showError, listed: count => summary("apps", words.summaryApps(count)) });
  const readAccount = () => { void Promise.resolve().then(() => bridge.accountStatus()).then(result => { if (active && result.ok) summary("account", result.account.signedIn && result.account.email || words.summaryNoAccount); }, () => {}); };
  const entryCount = h("span", { class: "line", role: "status" });
  void bridge.entries().then(result => { if (active && result.ok) entryCount.textContent = t.eraseEntries(result.entries.length); }, () => {});
  // The copy that was just saved is said once, right under the card where the export started.
  const saved = session.saved && div("slot", notice("check", t.exportSaved, "primary"));
  if (saved) { session.saved = false; saved.setAttribute("role", "status"); }
  const dataRow = (glyph: IconName, title: string, line: string | HTMLElement, label: string, run: () => void, danger = false) => {
    const control = h("button", { class: `v-s v-go${danger ? " danger" : ""}`, type: "button", onclick: run, "aria-label": label, "data-erase": danger },
      div("v-gi", icon(glyph, 18)), div("v-tx", h("strong", {}, title), typeof line === "string" ? h("span", { title: line }, line) : line), icon("chevronRight", 16));
    return control;
  };
  const version = state.version ? withoutBuild(state.version) || state.version : "";
  const checked = h("span", { class: "line", "aria-live": "polite" }, version);
  let checking = false;
  const check = button(words.checkNow, { onclick: () => {
    if (checking) return;
    checking = true; checked.textContent = t.updateChecking;
    void bridge.checkUpdate().then(result => result.ok ? (result.found ? t.updateDownloading : t.updateCurrent) : t.updateNone, () => t.updateNone).then(text => { checking = false; checked.textContent = version ? `${version} · ${text}` : text; });
  } });

  const sections: { anchor: SettingsAnchor; title: string; glyph: IconName; body: HTMLElement }[] = [
    { anchor: "account", title: t.accountTitle, glyph: "userRound", body: accountSection(context) },
    { anchor: "security", title: t.securityTitle, glyph: "shield", body: div("v-stack", automatic, confirmation, requests,
      group(words.groupLock, row("lock", words.idleRow, select("idleMinutes", words.idleRow, IDLE_CHOICES, t.idleChoice), words.idleRowLine), row("x", words.lastAppRow, lastApp, words.lastAppRowLine)),
      group(words.groupUnlock, row("fingerprint", t.hello, hello, words.helloLine, unset), row("key", words.masterRow, button(words.changeButton, { label: t.passwordChangeAction, onclick: () => openChangePassword(context, () => tell(t.passwordChanged)) }), words.masterRowLine), passkeyRow)) },
    { anchor: "phones", title: words.devicesTitle, glyph: "smartphone", body: phones },
    { anchor: "apps", title: t.appsTitle, glyph: "layers", body: apps },
    { anchor: "data", title: t.dataTitle, glyph: "database", body: div("v-stack",
      card(dataRow("download", words.importRow, words.importLine, words.importRow, openImport),
        dataRow("upload", words.exportCopy, words.exportLine, words.exportCopy, () => openExport()),
        dataRow("fileArchive", words.restoreCopy, words.restoreLine, words.restoreCopy, () => openRestoreInto(context))),
      saved || null,
      card(dataRow("trash2", words.eraseRow, entryCount, words.eraseRow, () => openErase("settings"), true))) },
    { anchor: "general", title: t.generalTitle, glyph: "settings2", body: card(
      row("globe", t.languageTitle, select("language", t.languageTitle, LANGUAGE_CHOICES, t.languageChoice)),
      row("circleArrowUp", words.updatesRow, check, checked)) },
  ];
  const panes = sections.map(section => h("section", { class: "settings-section", id: `settings-${section.anchor}`, "aria-labelledby": `settings-${section.anchor}-title`, hidden: true },
    h("h2", { class: "v-ph", id: `settings-${section.anchor}-title`, tabindex: "-1" }, section.title), section.body));
  const links = sections.map(section => {
    const line = h("span", {});
    summaries.set(section.anchor, line);
    return h("button", { class: "v-nav", type: "button", "data-anchor": section.anchor, onclick: () => open(section.anchor) },
      div("v-gi", icon(section.glyph, 18)), div("v-tx", h("strong", {}, section.title), line), icon("chevronRight", 16));
  });
  // A downloaded update comes first, on every category.
  const updateCard = (next: AppState) => next.update === null ? null : h("button", { class: "v-update-card", type: "button", onclick: () => { void bridge.installUpdate(); } },
    icon("circleArrowUp", 20), div("v-tx", h("strong", {}, words.updateVault), h("span", {}, words.updateReady(withoutBuild(next.update)))));
  const update = div("v-update-slot");
  const paintUpdate = (next: AppState) => { const card = updateCard(next); update.replaceChildren(...card ? [card] : []); };
  paintUpdate(state);
  const narrow = matchMedia("(width < 504px)");
  const aside = h("aside", { class: "list v-side", id: "entry-list", "aria-label": t.settingsTitle },
    h("h1", { class: "v-sh" }, t.settingsTitle), update, h("nav", { class: "v-navs", "aria-label": t.categoriesTitle }, ...links), dock(context, "settings"));
  // Importing is a step inside Data: it takes the right pane, with a way back of its own.
  const importing = session.page === "import";
  const scroll = div("settings-scroll", div("settings-column", ...panes)), detail = h("section", { class: "detail v-settings" }, importing ? importScreen(context) : scroll);
  const page = div("main settings-page", aside);
  page.append(listSeparator(page, t.resizeList, state.listWidth), detail);
  function paint() {
    const anchor = session.settingsAnchor;
    sections.forEach((section, at) => {
      panes[at].hidden = section.anchor !== anchor;
      if (section.anchor === anchor) links[at].setAttribute("aria-current", "page"); else links[at].removeAttribute("aria-current");
    });
    const only = narrow.matches && (session.settingsOpen || importing);
    page.classList.toggle("entry-open", only);
    view.back(only && !importing ? close : undefined);
  }
  function open(anchor: SettingsAnchor) {
    if (importing) { session.settingsAnchor = anchor; session.settingsOpen = true; session.page = "settings"; view.redraw(); return; }
    const changed = session.settingsAnchor !== anchor || narrow.matches;
    session.settingsAnchor = anchor; session.settingsOpen = true; quiet(); scroll.scrollTop = 0; paint();
    const pane = panes[sections.findIndex(section => section.anchor === anchor)];
    // It starts already in sight: from nothing, the first frame would be an empty pane.
    if (changed && typeof pane.animate === "function") pane.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 120, easing: "cubic-bezier(.23,1,.32,1)" });
    pane.querySelector<HTMLElement>(".v-ph")?.focus({ preventScroll: true });
  }
  function close() {
    session.settingsOpen = false; paint();
    links[sections.findIndex(section => section.anchor === session.settingsAnchor)].focus();
  }
  view.watch(next => {
    latest = next; current = next.settings;
    drawChoices(shown());
    if (!changingHello) setToggle(hello, next.hello);
    hello.disabled = !next.hello && !next.helloAvailable;
    unset.hidden = next.hello || next.helloAvailable;
    paintPasskeys(next); paintAllow(next); paintUpdate(next);
  });
  securitySummary(current); summary("data", words.summaryData); summary("general", t.languageChoice(current.language)); readAccount();
  narrow.addEventListener("change", paint);
  jumpTo = open;
  paint();
  view.leave(() => { active = false; jumpTo = undefined; narrow.removeEventListener("change", paint); clearToast(detail); });
  return page;
}
