import type { AppState, SettingsView } from "../shared/api.js";
import { accountSection } from "./account.ts";
import { IDLE_CHOICES, LANGUAGE_CHOICES, withChoice } from "./choices.ts";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { closePopovers, openMenu, opened } from "./menu.ts";
import { clearToast, dialogBox, SHORT_TOAST, showToast } from "./overlays.ts";
import { busy, button, field, iconButton, notice, reason, setToggle, toggle } from "./parts.ts";
import { session } from "./session.ts";
import type { SettingsAnchor } from "./session.ts";
import { openImport } from "./import.ts";
import { openExport } from "./export.ts";
import { openErase } from "./erase.ts";
import { phonesSection } from "./phones.ts";
import { appsSection } from "./apps.ts";
import { openRestoreInto } from "./restore.ts";
import { openChangePassword } from "./password.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

let jumpTo: ((anchor: SettingsAnchor) => void) | undefined;
export function openSettings(): void {
  session.settingsAnchor = "account";
  session.mode = "view";
  if (session.page === "settings") { jumpTo?.("account"); return; }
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
/** The settings page of the board: every choice is saved the moment it is made, and the window follows what the service answers. */
export function settingsScreen(context: Context): HTMLElement {
  const { state, t } = context;
  let current: SettingsView = state.settings, saving = false, active = true;
  const follow: ((values: SettingsView) => void)[] = [];
  const drawChoices = (values: SettingsView) => { for (const draw of follow) draw(values); };
  /** What happened is said in the notice the entries use, at the foot of the page and over it, so nothing in the page moves. */
  function tell(text: string, tone?: "error") {
    if (!active) return;
    showToast(page, { text, tone, closeLabel: t.close, ms: SHORT_TOAST, closed: fit });
    const shown = page.querySelector(".toast");
    if (shown && typeof ResizeObserver === "function") new ResizeObserver(() => fit()).observe(shown);
    fit();
  }
  const showError = (code: string) => tell(reason(t, code), "error");
  const quiet = () => { clearToast(page); fit(); };
  /** The page can scroll past the notice, so the last row is never kept under it. Room that is in view when the notice goes stays until it is scrolled away. */
  function fit() {
    const shown = page.querySelector<HTMLElement>(".toast"), has = parseFloat(wrap.style.paddingBottom) || 0;
    const seen = scroll.scrollTop ? scroll.scrollTop + scroll.clientHeight - (scroll.scrollHeight - has) : 0;
    wrap.style.paddingBottom = `${Math.max(shown ? (shown.offsetHeight || 0) + 24 : 0, Math.min(has, seen) || 0)}px`;
  }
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
        let next = current;
        for (const name of Object.keys(sent) as (keyof SettingsView)[]) next = withChoice(next, name, sent[name]!);
        const result = await bridge.saveSettings(next).catch(() => ({ ok: false as const, code: "unavailable" }));
        sent = {};
        if (result.ok) { current = next; await view.sync().catch(() => undefined); }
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
  const lastApp = toggle(t.lastAppTitle, current.lockWithLastApp, false, on => { void change("lockWithLastApp", on); });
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
  view.watch(next => {
    current = next.settings;
    drawChoices(shown());
    if (!changingHello) setToggle(hello, next.hello);
    hello.disabled = !next.hello && !next.helloAvailable;
    unset.hidden = next.hello || next.helloAvailable;
  });

  const row = (title: string, control: HTMLElement, ...details: (HTMLElement | undefined)[]) => div("settings-row", div("scopy", h("strong", { class: "strong" }, title), ...details), control);
  const line = (text: string) => h("span", { class: "line" }, text);
  const entryCount = h("span", { class: "line", role: "status" });
  void bridge.entries().then(result => { if (active && result.ok) entryCount.textContent = t.eraseEntries(result.entries.length); }, () => {});
  // The copy that was just saved is said once, right under the card where the export started.
  const saved = session.saved && div("slot", notice("check", t.exportSaved, "primary"));
  if (saved) { session.saved = false; saved.setAttribute("role", "status"); }
  // Passkeys are turned on in Windows Settings, not here: the row says whether they are on and opens that page. Only the Store package can be a provider.
  const passkeyState = h("span", { class: "line" }), passkeyRow = row(t.passkeysTitle, button(t.passkeysOpen, { glyph: "externalLink", onclick: () => { void bridge.passkeySettings(); } }), passkeyState);
  const paintPasskeys = (next: AppState) => { passkeyRow.hidden = next.passkeys === null; passkeyState.textContent = next.passkeys === "enabled" ? t.passkeysOn : t.passkeysOff; };
  paintPasskeys(state); view.watch(paintPasskeys);
  const phones = phonesSection(context, { failed: showError }), apps = appsSection(context, { failed: showError });
  const sections = [
    { anchor: "account", title: t.accountTitle, glyph: "userRound", body: accountSection(context) },
    { anchor: "security", title: t.securityTitle, glyph: "shield", body: div("fg", div("settings-card",
      row(t.idleTitle, select("idleMinutes", t.idleTitle, IDLE_CHOICES, t.idleChoice), line(t.idleDetail)), row(t.lastAppTitle, lastApp, line(t.lastAppDetail)), row(t.hello, hello, line(t.helloDetail), unset),
      row(t.passwordChangeTitle, button(t.passwordChangeAction, { glyph: "keyRound", onclick: () => openChangePassword(context, () => tell(t.passwordChanged)) }), line(t.passwordChangeDetail)), passkeyRow, phones), apps) },
    { anchor: "data", title: t.dataTitle, glyph: "database", body: div("fg",
      div("settings-card", row(t.passwordsTitle, button(t.import, { glyph: "download", onclick: openImport })),
        row(t.exportRow, button(t.exportAction, { glyph: "upload", onclick: () => openExport() })),
        row(t.restoreIntoTitle, button(t.restoreIntoAction, { glyph: "fileArchive", onclick: () => openRestoreInto(context) }), line(t.restoreIntoBody))),
      saved,
      div("settings-card danger", row(t.eraseVault, button(t.erase, { glyph: "trash2", onclick: () => openErase("settings") }), entryCount))) },
    { anchor: "general", title: t.generalTitle, glyph: "settings2", body: div("settings-card",
      row(t.languageTitle, select("language", t.languageTitle, LANGUAGE_CHOICES, t.languageChoice)),
      row(t.tipsTitle, button(t.tipsShow, { onclick: () => { session.page = "list"; session.tips = 1; view.redraw(); } })),
      state.version ? row(t.versionTitle, h("span", { class: "settings-version" }, state.version)) : null) },
  ] as const;
  const headings = sections.map(section => h("section", { class: "settings-section", id: `settings-${section.anchor}`, "aria-labelledby": `settings-${section.anchor}-title` },
    h("h2", { class: "h h18", id: `settings-${section.anchor}-title` }, section.title), section.body));
  const links: { anchor: SettingsAnchor; link: HTMLAnchorElement }[] = [];
  const nav = (wide: boolean) => h("nav", { class: `settings-nav settings-nav-${wide ? "wide" : "narrow"}`, "aria-label": t.categoriesTitle }, ...sections.map(section => {
    const link = h("a", { href: `#settings-${section.anchor}`, onclick: (event: MouseEvent) => { event.preventDefault(); jump(section.anchor); } },
      wide && icon(section.glyph, 16), section.title);
    links.push({ anchor: section.anchor, link });
    return link;
  }));
  const back = iconButton("arrowLeft", t.backToList, () => { session.page = "list"; view.redraw(); }, 18);
  const content = div("settings-column", ...headings);
  const wrap = div("settings-wrap", div("sectionhead", back, h("h1", { class: "h h18" }, t.settingsTitle)), div("settings-body", nav(true), content));
  const scroll = div("settings-scroll", nav(false), wrap), page = div("view page settings-page", scroll);
  view.leave(() => clearToast(page));
  function selectAnchor(anchor: SettingsAnchor) {
    session.settingsAnchor = anchor;
    for (const { anchor: target, link } of links) {
      if (anchor === target) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  }
  function jump(anchor: SettingsAnchor) {
    if (anchor === "account") scroll.scrollTop = 0;
    else headings[sections.findIndex(section => section.anchor === anchor)].scrollIntoView({ block: "start" });
    selectAnchor(anchor);
  }
  scroll.addEventListener("scroll", () => {
    const line = scroll.getBoundingClientRect().top + 120;
    const index = headings.findLastIndex(section => section.getBoundingClientRect().top <= line);
    selectAnchor(sections[Math.max(index, 0)].anchor);
  }, { passive: true });
  // The last category can reach the top only with room below it. A window that shows everything needs none and never scrolls.
  function space() {
    const end = headings.at(-1)!.lastElementChild!.getBoundingClientRect().bottom - scroll.getBoundingClientRect().top + scroll.scrollTop + 32;
    content.classList.toggle("spaced", end > scroll.clientHeight);
  }
  const spacing = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => requestAnimationFrame(() => { if (active) space(); }));
  for (const node of [scroll, ...headings.map(section => section.lastElementChild!)]) spacing?.observe(node);
  jumpTo = jump;
  const initial = session.settingsAnchor;
  selectAnchor(initial);
  // The room below has to be there before the first jump, or a late category stops short of its place.
  queueMicrotask(() => { if (!active) return; if (spacing) space(); jump(initial); });
  view.leave(() => { active = false; jumpTo = undefined; spacing?.disconnect(); });
  return page;
}
