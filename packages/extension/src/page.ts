/**
 * What the extension's own pages share: asking the worker, the person's words, the visibility a press needs, and the rows. What is drawn comes from the
 * window's own code.
 */
import { h } from "../../app/src/renderer/dom.ts";
import { icon } from "../../app/src/renderer/icons.ts";
import type { IconName } from "../../app/src/renderer/icons.ts";
import { tile } from "../../app/src/renderer/tile.ts";
import { words } from "./i18n.ts";
import type { Language, Words } from "./i18n.ts";

export type Login = { id: string; version: number; title: string; username: string; website: string; icon?: string; picture?: boolean; hasCode: boolean; match?: "same" | "under" | "related" };
export const ask = async (type: string, fields: Record<string, unknown> = {}): Promise<any> => {
  try { return await chrome.runtime.sendMessage({ type, ...fields }) ?? { error: "failed" }; } catch { return { error: "gone" }; }
};
export let t: Words = words("en");
export function speak(language: Language) { t = words(language); document.documentElement.lang = language; }
export const browserLanguage = (): Language => String(chrome.i18n.getUILanguage()).toLowerCase().startsWith("es") ? "es" : "en";

/** How long a page must have been fully seen before a press counts: a page that moves something under the pointer gets nothing. */
export const SEEN_MS = 500;
/** A frame at a screen scale of 125 or 150 % cuts a fraction of a pixel off what it holds, so "whole" leaves that much room. */
const WHOLE = 0.97;
/**
 * A press counts only while `target` is fully visible: not covered, faded, filtered or transformed by the page around the frame. Where the browser cannot
 * tell, nothing is pressed.
 */
export function guard(target: Element, seenFor = SEEN_MS) {
  let since = 0;
  const update = (entries: IntersectionObserverEntry[]) => {
    // Even a short interruption in a batch starts the wait again.
    for (const entry of entries) {
      const seen = entry.isIntersecting && (entry as IntersectionObserverEntry & { isVisible?: boolean }).isVisible === true && entry.intersectionRatio >= WHOLE;
      since = seen ? since || performance.now() : 0;
    }
  };
  const observer = new IntersectionObserver(update, { threshold: [0, WHOLE, 1], trackVisibility: true, delay: 100 } as IntersectionObserverInit);
  observer.observe(target);
  const ok = () => { update(observer.takeRecords()); return since > 0 && performance.now() - since >= seenFor; };
  return { ok, disconnect: () => observer.disconnect(), press: (run: () => void) => (event: Event) => { event.stopPropagation(); if (event.isTrusted && ok()) run(); } };
}

export const pictures = new Map<string, string>();
/** The tile of a login: its picture once it came, else its glyph or its letter. */
export const loginTile = (login: Login, size: 32 | 40 | 48 = 32) => tile({ title: login.title, icon: pictures.has(login.id) ? pictures.get(login.id) : login.icon, kind: "key" }, size);
/** Pictures count as use of Vault, so they are asked for the rows in sight and no others. `came` draws them. */
export function watchPictures() {
  const wanted = new WeakMap<Element, { login: Login; size: 32 | 40 | 48 }>();
  const observer = new IntersectionObserver(entries => {
    const seen = entries.filter(entry => entry.isIntersecting).flatMap(entry => { const item = wanted.get(entry.target); observer.unobserve(entry.target); return item ? [{ element: entry.target, ...item }] : []; });
    if (!seen.length) return;
    void ask("pictures", { ids: [...new Set(seen.map(item => item.login.id))].slice(0, 40) }).then(answer => {
      for (const [id, data] of Object.entries(answer.pictures ?? {})) pictures.set(id, data as string);
      for (const item of seen) if (pictures.has(item.login.id)) item.element.replaceWith(loginTile(item.login, item.size));
    });
  });
  return (login: Login, size: 32 | 40 | 48 = 32): HTMLElement => {
    const element = loginTile(login, size);
    if (login.picture && !pictures.has(login.id)) { wanted.set(element, { login, size }); observer.observe(element); }
    return element;
  };
}

/** A row's title and subtitle, each one line. */
export const texts = (title: string, line?: string, mono = false) => h("span", { class: "tx" }, h("b", { class: mono ? "mono" : undefined, title: mono ? undefined : title }, title), line ? h("span", { title: line }, line) : null);
export const glyphBox = (name: IconName, size = 18) => h("span", { class: "gi" }, icon(name, size));
/** The seconds a one-time code has left, as a ring of 30. */
export function ring(left: number): HTMLElement {
  const radius = 12.5, around = 2 * Math.PI * radius, svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "28"); svg.setAttribute("height", "28"); svg.setAttribute("viewBox", "0 0 28 28"); svg.setAttribute("aria-hidden", "true");
  const circle = (name: string) => { const item = document.createElementNS("http://www.w3.org/2000/svg", "circle"); for (const [key, value] of Object.entries({ cx: "14", cy: "14", r: String(radius), class: name })) item.setAttribute(key, value); return item; };
  const gone = circle("r1"); gone.setAttribute("stroke-dasharray", String(around)); gone.setAttribute("stroke-dashoffset", String(around * (1 - left / 30))); gone.setAttribute("transform", "rotate(-90 14 14)");
  svg.append(circle("r0"), gone);
  return h("span", { class: "ring" }, svg, h("em", {}, String(left)));
}
/** Shows the code and its seconds in the line already drawn: a line drawn anew every second would swallow the press made at that moment. */
export function tick(line: Element | null | undefined, code: string, left: number) {
  const digits = line?.querySelector("b.mono"), seconds = line?.querySelector(".ring em"), circle = line?.querySelector(".ring .r1");
  if (digits && digits.textContent !== code) digits.textContent = code;
  if (seconds) seconds.textContent = String(left);
  circle?.setAttribute("stroke-dashoffset", String(Number(circle.getAttribute("stroke-dasharray")) * (1 - left / 30)));
}
export const savedHost = (website: string) => { try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(website) ? website : `https://${website}`).host; } catch { return website; } };
