import type { PairingView, PhoneView } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { enter, fadeOut, swap } from "./motion.ts";
import { confirm, dialogBox } from "./overlays.ts";
import { busy, button, field, heading, notice, reason, toggle } from "./parts.ts";
import { house } from "./house-words.ts";
import { closePopovers, closePopoversIn, openMenu, opened } from "./menu.ts";
import { qrSvg, encodeQr } from "./qr.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** The most phones Vault pairs; the service refuses more. */
export const PHONES_MAX = 5;
const QR_PIXELS = 192;
const dateOf = (iso: string, language: string) => { const time = Date.parse(iso); return Number.isNaN(time) ? "" : new Date(time).toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" }); };
/** The minutes and seconds left until `iso`, as the pairing window counts them down. */
const leftOf = (iso: string) => { const seconds = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 1000)); return Number.isNaN(seconds) ? "" : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; };

const unavailable = () => ({ ok: false as const, code: "unavailable" });
/** The master password that lets a phone unlock Vault, and the call that sends it; the field is wiped as soon as it has been sent. `done` follows a yes from the service. */
function allowStep({ t }: Context, phone: string, done: () => void) {
  const password = field({ label: t.masterPassword, name: "password", mono: true, secret: true, reveal: true, autocomplete: "current-password", t }), slot = div("slot");
  return {
    body: [h("p", { class: "lead" }, t.allowBody), password.root, slot] as HTMLElement[],
    focus: () => password.input.focus(),
    async send(form: HTMLElement) {
      const typed = password.input.value; password.error(); slot.replaceChildren();
      if (!typed) { password.input.focus(); return; }
      const result = await busy(form, () => bridge.remotePhoneUnlock({ id: phone, password: typed }).catch(unavailable));
      password.input.value = "";
      if (result.ok) { done(); return; }
      password.input.focus();
      if (result.code === "wrong_password") password.error(t.passwordWrong); else slot.replaceChildren(notice("circleAlert", result.code === "not_ready" ? t.allowNotReady : reason(t, result.code), "error"));
    },
  };
}
/**
 * The body of a window that scrolls between its header and its buttons, which stay in place; it fades at its bottom edge while there is more under it. When the window
 * leaves it less room, the field being typed in stays in sight.
 */
function scrollBody(...content: HTMLElement[]) {
  const body = div("pairbody", ...content), fade = () => { body.classList.toggle("fading", body.scrollHeight - body.scrollTop - body.clientHeight > 1); };
  const fit = () => { const held = document.activeElement; if (held instanceof HTMLInputElement && body.contains(held)) held.scrollIntoView({ block: "nearest" }); fade(); };
  body.addEventListener("scroll", fade); if (typeof ResizeObserver !== "undefined") new ResizeObserver(fit).observe(body);
  return { body, fade };
}
/** Settings' own way to the same step: a dialog of the board over the page. */
function openAllow(context: Context, phone: PhoneView, done: () => void) {
  const { t } = context, close = () => view.modal(undefined);
  const step = allowStep(context, phone.id, () => { close(); done(); });
  const { root, dialog } = dialogBox({ title: t.allowTitle, subtitle: phone.name || t.phoneUnnamed, glyph: glyphFor(phone), onescape: close, onsubmit: () => { void step.send(dialog); } }, [scrollBody(...step.body).body],
    [button(t.cancel, { onclick: close }), button(t.allowYes, { primary: true, type: "submit" })]);
  dialog.classList.add("pairing"); view.modal(root); queueMicrotask(step.focus);
}
/** A tablet has its own glyph; the service says which from the name the device gave when it paired. */
const glyphFor = (phone: PhoneView) => phone.family === "tablet" || !phone.family && phone.name === "iPad" ? "tablet" : "smartphone";
/** The person's own name for a device: the current one selected, Save off until it says something else, and a failure said in the dialog. */
function openRename({ t }: Context, phone: PhoneView, done: () => void) {
  const close = () => { if (!dialog.hasAttribute("aria-busy")) view.modal(undefined); };
  const name = field({ label: t.phoneNameLabel, name: "name", value: phone.name, t }), slot = div("slot");
  const save = button(t.save, { primary: true, type: "submit", disabled: true }), typed = () => name.input.value.trim();
  const changed = () => !!typed() && typed() !== phone.name;
  name.input.maxLength = 40; name.input.addEventListener("input", () => { save.disabled = !changed(); slot.replaceChildren(); });
  async function send(form: HTMLElement) {
    if (!changed() || form.hasAttribute("aria-busy")) return;
    slot.replaceChildren();
    const result = await busy(form, () => bridge.remotePhoneRename({ id: phone.id, name: typed() }).catch(unavailable));
    // A lock may already have replaced the dialog while the save was on its way.
    if (!root.isConnected) return;
    if (result.ok) { close(); done(); return; }
    name.input.focus(); slot.replaceChildren(notice("circleAlert", reason(t, result.code, { invalid: t.phoneNameInvalid }), "error"));
  }
  const { root, dialog } = dialogBox({ title: t.phoneRename, subtitle: phone.name || t.phoneUnnamed, glyph: "pencil", closeLabel: t.close, onescape: close, onsubmit: () => { void send(dialog); } },
    [name.root, slot], [button(t.cancel, { onclick: close }), save]);
  view.modal(root); queueMicrotask(() => { name.input.focus(); name.input.select(); });
}
/** When a phone was last used, in words; nothing when the date cannot be read. */
export function lastUsed(iso: string, language: "en" | "es", now = Date.now()): string {
  const words = house(language), time = Date.parse(iso); if (Number.isNaN(time)) return "";
  const minutes = Math.max(0, Math.floor((now - time) / 60000)), day = (at: number) => new Date(at).toDateString();
  return words.lastUse(minutes < 1 ? words.momentAgo : minutes < 60 ? words.inMinutes(minutes) : day(time) === day(now) ? words.inHours(Math.floor(minutes / 60))
    : day(time) === day(now - 86400000) ? words.yesterday : new Date(time).toLocaleDateString(language, { day: "numeric", month: "short" }));
}
/**
 * The phones, in Settings, Devices: one card per paired phone (at most five), with its name and last use, whether it unlocks Vault and, behind its "..." button, Unpair,
 * which asks first. A phone that has set up unlocking is allowed with the master password; taking it away asks nothing. A row opens nothing.
 * The block stays hidden until the service has answered, so a service that cannot be asked shows no row.
 */
export function phonesSection(context: Context, hooks: { failed(code: string): void; listed?(count: number): void }): HTMLElement {
  const { state, t } = context, words = house(state.language);
  let phones: PhoneView[] = [], active = true, painted = new Map<string, HTMLElement>(), shown = false;
  const pair = button(words.linkOther, { glyph: "plus", onclick: () => { openPairing(context, { done: () => { void load(); } }); } });
  const full = h("p", { class: "v-note" }, t.phonesFull), note = h("p", { class: "v-note" }, words.devicesNote);
  pair.className = "v-s v-go v-add";
  const list = div("v-phones"), root = div("settings-phones v-stack", div("v-card", list, pair), full, note);
  root.hidden = true;
  async function unpair(phone: PhoneView) {
    const name = phone.name || t.phoneUnnamed;
    if (!await confirm(t, { title: t.phoneUnpairTitle, body: t.phoneUnpairBody(name), yes: t.phoneUnpair, danger: true, glyph: glyphFor(phone), solid: true })) return;
    const result = await bridge.remotePhoneRemove({ id: phone.id }).catch(() => ({ ok: false as const, code: "unavailable" }));
    if (!active) return;
    if (result.ok) await load(); else hooks.failed(result.code);
  }
  async function disallow(phone: PhoneView) {
    const result = await bridge.remotePhoneUnlock({ id: phone.id }).catch(unavailable);
    if (!active) return;
    if (result.ok) await load(); else hooks.failed(result.code);
  }
  function card(phone: PhoneView): HTMLElement {
    const name = phone.name || t.phoneUnnamed, used = lastUsed(phone.lastSeen, state.language) || t.phonePaired(dateOf(phone.pairedAt, state.language));
    const more = h("button", { class: "v-dots", type: "button", "aria-label": words.optionsOf(name), title: words.optionsOf(name), "aria-haspopup": "menu", "aria-expanded": "false" }, icon("ellipsis", 16));
    more.addEventListener("click", () => {
      if (opened(more)) { closePopovers(); return; }
      openMenu(more, [{ label: t.phoneRename, glyph: "pencil", run: () => { openRename(context, phone, () => { void load(false, phone.id); }); } }, { label: t.phoneUnpair, glyph: "x", danger: true, run: () => { void unpair(phone); } }], { width: 192, align: "right", label: words.optionsOf(name) });
    });
    const control = phone.unlock === "on" ? toggle(t.phoneDisallowFrom(name), true, false, () => { void disallow(phone); })
      : phone.unlock === "ready" ? h("button", { class: "btn primary allow", type: "button", "aria-label": t.phoneAllowFrom(name), onclick: () => { openAllow(context, phone, () => { void load(); }); } }, t.allow)
      : null;
    const line = phone.unlock === "ready" ? h("span", { class: "v-line warn" }, words.unlockMissing) : phone.unlock === "off" ? h("span", { class: "v-line" }, words.unlockOnPhone) : null;
    return div("phone-row",
      div("v-s", div("v-gi", icon(glyphFor(phone), 18)), div("v-tx", h("strong", { title: name }, name), h("span", { title: used }, used)), more),
      div("v-s sub", div("v-tx", h("strong", {}, words.unlockVault), line), control));
  }
  function paint() {
    pair.disabled = phones.length >= PHONES_MAX; full.hidden = !pair.disabled; (pair.lastElementChild ?? pair).textContent = phones.length ? words.linkOther : words.linkFirst;
    const before = painted, now = new Map<string, HTMLElement>();
    for (const phone of phones) {
      const row = card(phone); now.set(phone.id, row);
      // A phone that was not in the list before comes in; the first drawing of the list is still.
      if (shown && !before.has(phone.id)) enter(row);
    }
    for (const [id, row] of before) if (!now.has(id)) fadeOut(row);
    painted = now; shown = true;
    closePopoversIn(list); list.replaceChildren(...now.values()); list.hidden = !phones.length;
    hooks.listed?.(phones.length);
  }
  /** What a card's controls depend on. */
  const shape = (list: PhoneView[]) => JSON.stringify(list.map(phone => [phone.id, phone.name, phone.unlock, phone.family]));
  let latest = 0;
  async function load(quiet = false, renamed?: string) {
    const request = ++latest;
    const result = await Promise.resolve().then(() => bridge.remotePhones()).catch(() => undefined);
    if (!active || request !== latest) return;
    if (!result?.ok) { if (renamed) hooks.failed(result?.code ?? "unavailable"); return; }
    if (quiet && shape(result.phones) === shape(phones)) return;
    phones = result.phones; root.hidden = false; paint();
    // Repainting replaces the button that opened the dialog.
    if (renamed) painted.get(renamed)?.querySelector("button")?.focus();
  }
  // A phone sets up unlocking on its own screen: the cards follow while the section is on screen, and are drawn again only when one changes.
  const follow = setInterval(() => { if (root.isConnected) void load(true); }, 3000);
  view.leave(() => { active = false; clearInterval(follow); });
  void load();
  return root;
}

/** The address of the phone's web page: the pair link without the part after `#`, which carries the pairing and is never shown. */
export const addressOf = (link: string): string => { const at = link.indexOf("#"); return (at < 0 ? link : link.slice(0, at)).trim(); };
type Pairing = { done(): void };
/**
 * The window that pairs a phone: the QR the phone's camera reads, the same link as a code to type, the computer's name and when both end. It asks the service about the pairing
 * every second until the phone has paired, the pairing failed or it ran out; closing it, by any way, cancels a pairing that is still open. Once paired, if the phone sets up
 * unlocking while the window is open, the window offers to allow it in place.
 */
export function openPairing(context: Context, options: Partial<Pairing> & { interval?: number } = {}): { close(): void } {
  const { state, t } = context, words = house(state.language), interval = options.interval ?? 1000;
  let clock: ReturnType<typeof setInterval> | undefined;
  let pairing: PairingView | undefined, timer: ReturnType<typeof setInterval> | undefined, closed = false, ended = false, asking = false;
  /** The phones there were before this code, so the one that pairs with it is told apart; and the step that lets it unlock, while it is offered. */
  let before: Set<string> | undefined, offered: ReturnType<typeof allowStep> | undefined;
  const subtitle = h("p", { class: "rwho one", title: t.pairSubtitle }, t.pairSubtitle);
  const say = (text: string) => { subtitle.textContent = text; subtitle.title = text; };
  const { body, fade } = scrollBody(), actions = div("actions gap"), titleId = "pair-title", title = heading(words.pairHeading, 18, titleId);
  const form = h("form", { class: "dialog narrow pairing", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, novalidate: true, tabindex: "-1", onsubmit: (event: Event) => { event.preventDefault(); void offered?.send(form); } },
    div("rhead", div("rtile", icon("smartphone", 20)), div("rtitles", title, subtitle)), body, actions);
  const root = div("scrim", form);
  function close() {
    if (closed) return; closed = true; if (timer) clearInterval(timer); if (clock) clearInterval(clock);
    if (pairing && !ended) void Promise.resolve().then(() => bridge.remotePairCancel({ id: pairing!.id })).catch(() => undefined);
    view.modal(undefined);
  }
  root.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } });
  const closeButton = (primary = false) => button(t.close, { primary, onclick: close });
  /** A call that could not be answered is, here, the pairing server out of reach: the general text would blame Vault. */
  const why = (code: string) => code === "unavailable" ? t.pairOffline : reason(t, code);
  /** A button that had the keyboard may just have been replaced: the window takes the focus back, so Tab and Escape still work in it. */
  const keep = () => { if (!form.contains(document.activeElement)) form.focus(); };
  /** The end of a pairing: one line that says it, and the way out. */
  function finish(tone: "paired" | "failed" | "expired", text: string) {
    ended = true; if (timer) clearInterval(timer); if (clock) clearInterval(clock);
    say(tone === "paired" ? words.pairedSubtitle : tone === "failed" ? t.pairSubtitleFailed : t.pairSubtitleExpired);
    const outcome = div("slot", tone === "paired" ? notice("check", text, "primary") : notice("circleAlert", text, "error"));
    outcome.setAttribute("role", tone === "paired" ? "status" : "alert"); swap(body, outcome);
    actions.replaceChildren(div("fill"), ...tone === "paired" ? [closeButton(true)] : [closeButton(), button(t.pairNew, { primary: true, onclick: () => { void start(); } })]);
    keep(); (typeof requestAnimationFrame === "function" ? requestAnimationFrame : queueMicrotask)(fade);
    if (tone === "paired") { options.done?.(); if (before) timer = setInterval(() => { void offer(); }, interval); }
  }
  async function offer() {
    if (asking || closed || offered) return; asking = true;
    try {
      const result = await bridge.remotePhones();
      const phone = result.ok ? result.phones.find(row => !before!.has(row.id) && row.unlock === "ready") : undefined;
      if (!phone || closed || offered) return;
      if (timer) clearInterval(timer);
      const name = phone.name || t.phoneUnnamed, step = allowStep(context, phone.id, () => {
        offered = undefined;
        const outcome = div("slot", notice("check", t.phoneAllowed(name), "primary")); outcome.setAttribute("role", "status"); swap(body, outcome);
        actions.replaceChildren(div("fill"), closeButton(true)); keep(); options.done?.();
      });
      offered = step; title.textContent = t.allowTitle; say(name); swap(body, ...step.body);
      actions.replaceChildren(div("fill"), button(t.allowNot, { onclick: close }), button(t.allowYes, { primary: true, type: "submit" })); step.focus();
    } catch { /* The service could not be asked: the next turn asks again. */ }
    finally { asking = false; }
  }
  function waiting(next: PairingView) {
    const note = div("slot"), status = h("span", {}, t.pairWaiting), line = div("notice soft", h("span", { class: "spin", "aria-hidden": "true" }), status);
    line.setAttribute("role", "status");
    const copy = button(t.pairCodeCopy, { glyph: "copy", onclick: async () => {
      const result = await Promise.resolve().then(() => bridge.entryCopySelection({ text: next.code })).catch(() => ({ ok: false as const, code: "unavailable" }));
      note.replaceChildren(result.ok ? notice("check", t.pairCodeCopied, "primary") : notice("circleAlert", t.pairCopyFailed, "error"));
    } });

    const address = addressOf(next.link), host = address.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const tick = () => say(words.pairExpiresIn(leftOf(next.expiresAt)));
    tick(); if (clock) clearInterval(clock); clock = setInterval(() => { if (!closed && !ended && !offered) tick(); }, 1000);
    swap(body,
      div("v-pair",
        div("pairqr", qrSvg(encodeQr(next.link), QR_PIXELS, t.pairQr)),
        h("ol", { class: "v-steps" },
          h("li", {}, h("span", {}, words.pairStep1Before, h("strong", { class: "addr selectable", title: address }, host || "Vault"), words.pairStep1After)),
          h("li", {}, h("span", {}, words.pairStep2),
            div("paircode", h("strong", { class: "mono code selectable", "aria-label": `${t.pairCode} ${next.code}` }, next.code), copy)))),
      note,
      div("pairmeta", div("pairfact", icon("laptop", 16), h("span", { class: "name", title: t.pairOn(next.computer) }, t.pairOn(next.computer)))),
      line);
    actions.replaceChildren(div("fill"), button(t.cancel, { onclick: close }));
    keep(); (typeof requestAnimationFrame === "function" ? requestAnimationFrame : queueMicrotask)(fade);
  }
  async function ask() {
    if (asking || closed || ended || !pairing) return; asking = true;
    try {
      if (Date.now() >= Date.parse(pairing.expiresAt)) { finish("expired", t.pairExpired); return; }
      const result = await bridge.remotePairWait({ id: pairing.id });
      if (closed || ended) return;
      if (!result.ok) { finish("failed", why(result.code)); return; }
      if (result.state === "paired") finish("paired", t.pairDone(result.phone || t.phoneUnnamed));
      else if (result.state === "failed") finish("failed", t.pairFailed);
      else if (result.state === "expired") finish("expired", t.pairExpired);
    } catch { if (!closed && !ended) finish("failed", why("unavailable")); }
    finally { asking = false; }
  }
  async function start() {
    ended = false; pairing = undefined; before = undefined; if (timer) clearInterval(timer); say(t.pairSubtitle);
    swap(body, div("slot", notice("clock", t.pairStarting))); actions.replaceChildren(div("fill"), button(t.cancel, { onclick: close })); keep();
    const result = await Promise.resolve().then(() => bridge.remotePairStart()).catch(() => ({ ok: false as const, code: "unavailable" }));
    if (closed) { if (result.ok) void Promise.resolve().then(() => bridge.remotePairCancel({ id: result.id })).catch(() => undefined); return; }
    if (!result.ok) { finish("failed", why(result.code)); return; }
    pairing = { id: result.id, link: result.link, code: result.code, computer: result.computer, expiresAt: result.expiresAt };
    const listed = await Promise.resolve().then(() => bridge.remotePhones()).catch(() => undefined);
    if (closed) return;
    before = listed?.ok ? new Set(listed.phones.map(phone => phone.id)) : undefined;
    waiting(pairing); timer = setInterval(() => { void ask(); }, interval);
  }
  view.modal(root); queueMicrotask(() => form.focus());
  void start();
  return { close };
}
