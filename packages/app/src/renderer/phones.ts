import type { PairingView, PhoneView } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { enter, fadeOut, swap } from "./motion.ts";
import { confirm, dialogBox } from "./overlays.ts";
import { busy, button, field, heading, notice, reason } from "./parts.ts";
import { qrSvg, encodeQr } from "./qr.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** The most phones Vault pairs; the service refuses more. */
export const PHONES_MAX = 5;
const QR_PIXELS = 200;
const dateOf = (iso: string, language: string) => { const time = Date.parse(iso); return Number.isNaN(time) ? "" : new Date(time).toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" }); };
const clockOf = (iso: string, language: string) => { const time = Date.parse(iso); return Number.isNaN(time) ? "" : new Date(time).toLocaleTimeString(language, { hour: "numeric", minute: "2-digit" }); };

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
  const body = div("pairbody", ...content), fade = () => { body.classList.toggle("more", body.scrollHeight - body.scrollTop - body.clientHeight > 1); };
  const fit = () => { const held = document.activeElement; if (held instanceof HTMLInputElement && body.contains(held)) held.scrollIntoView({ block: "nearest" }); fade(); };
  body.addEventListener("scroll", fade); if (typeof ResizeObserver !== "undefined") new ResizeObserver(fit).observe(body);
  return { body, fade };
}
/** Settings' own way to the same step: a dialog of the board over the page. */
function openAllow(context: Context, phone: PhoneView, done: () => void) {
  const { t } = context, close = () => view.modal(undefined);
  const step = allowStep(context, phone.id, () => { close(); done(); });
  const { root, dialog } = dialogBox({ title: t.allowTitle, subtitle: phone.name || t.phoneUnnamed, glyph: "phone", onescape: close, onsubmit: () => { void step.send(dialog); } }, [scrollBody(...step.body).body],
    [button(t.cancel, { onclick: close }), button(t.allowYes, { primary: true, type: "submit" })]);
  dialog.classList.add("pairing"); view.modal(root); queueMicrotask(step.focus);
}
/**
 * Phones, in Settings, Security: a row with the count and Pair, and under it one row per paired phone (at most five, so all are shown) inside the same card.
 * Unpair is red text on the row that shows while the pointer or the keyboard is on it, and it asks first. A phone that has set up unlocking has a second text button
 * beside it: allowing it asks the master password, taking it away asks nothing.
 * The block stays hidden until the service has answered, so a service that cannot be asked shows no row.
 */
export function phonesSection(context: Context, hooks: { failed(code: string): void }): HTMLElement {
  const { state, t } = context;
  let phones: PhoneView[] = [], active = true, painted = new Map<string, HTMLElement>(), shown = false;
  const detail = h("span", { class: "line" }, t.phonesBody), pair = button(t.phonesPair, { glyph: "phone", onclick: () => { openPairing(context, { done: () => { void load(); } }); } });
  const title = div("phones-title", h("strong", { class: "strong" }, t.phonesTitle));
  const head = div("settings-row", div("scopy", title, detail), pair);
  const root = div("settings-phones", head);
  root.hidden = true;
  const seen = (iso: string) => { const minutes = (Date.now() - Date.parse(iso)) / 60000; if (Number.isNaN(minutes)) return ""; const text = t.ago(Math.max(0, minutes)); return t.phoneSeen(text.charAt(0).toLowerCase() + text.slice(1)); };
  async function unpair(phone: PhoneView) {
    const name = phone.name || t.phoneUnnamed;
    if (!await confirm(t, { title: t.phoneUnpairTitle, body: t.phoneUnpairBody(name), yes: t.phoneUnpair, danger: true, glyph: "phone", solid: true })) return;
    const result = await bridge.remotePhoneRemove({ id: phone.id }).catch(() => ({ ok: false as const, code: "unavailable" }));
    if (!active) return;
    if (result.ok) await load(); else hooks.failed(result.code);
  }
  async function disallow(phone: PhoneView) {
    const result = await bridge.remotePhoneUnlock({ id: phone.id }).catch(unavailable);
    if (!active) return;
    if (result.ok) await load(); else hooks.failed(result.code);
  }
  const unlockLine = { on: t.phoneUnlocks, ready: t.phoneUnlockReady, off: t.phoneUnlockOff };
  function paint() {
    const full = phones.length >= PHONES_MAX;
    pair.disabled = full; detail.textContent = full ? t.phonesFull : t.phonesBody;
    title.replaceChildren(h("strong", { class: "strong" }, t.phonesTitle), ...phones.length ? [h("span", { class: "badge" }, String(phones.length))] : []);
    const before = painted, now = new Map<string, HTMLElement>();
    const rows = phones.map(phone => {
      const name = phone.name || t.phoneUnnamed, paired = t.phonePaired(dateOf(phone.pairedAt, state.language)), last = seen(phone.lastSeen), unlocks = unlockLine[phone.unlock], line = [paired, unlocks, last].filter(Boolean).join(" · ");
      const allow = phone.unlock === "ready" ? h("button", { class: "revoke allow", type: "button", "aria-label": t.phoneAllowFrom(name), onclick: () => { openAllow(context, phone, () => { void load(); }); } }, t.phoneAllow)
        : phone.unlock === "on" ? h("button", { class: "revoke allow", type: "button", "aria-label": t.phoneDisallowFrom(name), onclick: () => { void disallow(phone); } }, t.phoneDisallow) : null;
      const row = div("settings-row phone-row", div("appicon", icon("phone", 18)), div("sigtext", h("strong", { class: "strong", title: name }, name), h("span", { class: "line", title: line }, h("span", {}, paired), ...last ? [h("span", { class: "seen" }, ` · ${last}`)] : []), h("span", { class: "line", title: line }, h("span", {}, unlocks))),
        div("phone-actions", allow, h("button", { class: "revoke", type: "button", "aria-label": t.phoneUnpairFrom(name), onclick: () => { void unpair(phone); } }, t.phoneUnpair)));
      now.set(phone.id, row);
      // A phone that was not in the list before comes in; the first drawing of the list is still.
      if (shown && !before.has(phone.id)) enter(row);
      return row;
    });
    for (const [id, row] of before) if (!now.has(id)) fadeOut(row);
    painted = now; shown = true;
    root.replaceChildren(head, ...rows);
  }
  /** What a row's controls depend on. */
  const shape = (list: PhoneView[]) => JSON.stringify(list.map(phone => [phone.id, phone.name, phone.unlock]));
  async function load(quiet = false) {
    const result = await Promise.resolve().then(() => bridge.remotePhones()).catch(() => undefined);
    if (!active || !result?.ok || quiet && shape(result.phones) === shape(phones)) return;
    phones = result.phones; root.hidden = false; paint();
  }
  // A phone sets up unlocking on its own screen: the rows follow while the section is on screen, and are drawn again only when one changes.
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
  const { state, t } = context, interval = options.interval ?? 1000;
  let pairing: PairingView | undefined, timer: ReturnType<typeof setInterval> | undefined, closed = false, ended = false, asking = false;
  /** The phones there were before this code, so the one that pairs with it is told apart; and the step that lets it unlock, while it is offered. */
  let before: Set<string> | undefined, offered: ReturnType<typeof allowStep> | undefined;
  const subtitle = h("p", { class: "rwho one", title: t.pairSubtitle }, t.pairSubtitle);
  const say = (text: string) => { subtitle.textContent = text; subtitle.title = text; };
  const { body, fade } = scrollBody(), actions = div("actions gap"), titleId = "pair-title", title = heading(t.pairTitle, 18, titleId);
  const form = h("form", { class: "dialog narrow pairing", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, novalidate: true, tabindex: "-1", onsubmit: (event: Event) => { event.preventDefault(); void offered?.send(form); } },
    div("rhead", div("rtile", icon("phone", 20)), div("rtitles", title, subtitle)), body, actions);
  const root = div("scrim", form);
  function close() {
    if (closed) return; closed = true; if (timer) clearInterval(timer);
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
    ended = true; if (timer) clearInterval(timer);
    say(tone === "paired" ? t.pairSubtitlePaired : tone === "failed" ? t.pairSubtitleFailed : t.pairSubtitleExpired);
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
    say(t.pairSubtitle);
    const note = div("slot"), status = h("span", {}, t.pairWaiting), line = div("notice soft", h("span", { class: "spin", "aria-hidden": "true" }), status);
    line.setAttribute("role", "status");
    const copy = button(t.pairCodeCopy, { glyph: "copy", onclick: async () => {
      const result = await Promise.resolve().then(() => bridge.entryCopySelection({ text: next.code })).catch(() => ({ ok: false as const, code: "unavailable" }));
      note.replaceChildren(result.ok ? notice("check", t.pairCodeCopied, "primary") : notice("circleAlert", t.pairCopyFailed, "error"));
    } });

    const address = addressOf(next.link);
    swap(body,
      div("pairqr", qrSvg(encodeQr(next.link), QR_PIXELS, t.pairQr)),
      div("paircode", h("span", { class: "label" }, t.pairCode), h("strong", { class: "mono code selectable", "aria-label": `${t.pairCode} ${next.code}` }, next.code), copy), note,
      div("pairmeta", div("pairfact", icon("laptop", 16), h("span", { class: "name", title: t.pairOn(next.computer) }, t.pairOn(next.computer))), div("pairfact", icon("clock", 16), h("span", {}, t.pairExpires(clockOf(next.expiresAt, state.language))))),
      ...address ? [div("pairaddr", h("span", {}, t.pairAddress), h("span", { class: "addr mono selectable", title: address }, address))] : [],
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
