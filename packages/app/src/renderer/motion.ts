/**
 * Motion, by the mind's guide: only what happens now and then moves, and briefly (a screen changing, a dialog, a menu, the notice after a copy, a press);
 * choosing an entry, searching, showing a value and the keyboard never do. Entrances are the stylesheet's. An exit is played here: what leaves is taken out
 * of the page at once, as before, so nothing can find, focus or press it, and a still copy of it plays the exit where it stood, then goes.
 */
let sheets: CSSStyleSheet[] | undefined;
/** The window's own styles for the copy, which lives in a shadow root of its own, and a rule that stops the copy from playing its entrance again. */
function styles(): CSSStyleSheet[] {
  if (!sheets) {
    const page = new CSSStyleSheet(), still = new CSSStyleSheet();
    page.replaceSync([...document.styleSheets].flatMap(sheet => { try { return [...sheet.cssRules].filter(rule => !(rule instanceof CSSFontFaceRule)).map(rule => rule.cssText); } catch { return []; } }).join("\n"));
    still.replaceSync("*, *::before, *::after { animation: none !important; transition: none !important; }");
    sheets = [page, still];
  }
  return sheets;
}
/** Whether Windows asks for less motion: then nothing travels or grows, and what still moves only fades. */
export const calm = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export const DECELERATE = "cubic-bezier(0.23, 1, 0.32, 1)";
/**
 * Plays `exit` on a still copy of `node`, at the place and size it has now, over the window at `layer`; the caller takes `node` away right after.
 * Nothing plays in the request window, which opens and closes as a window, or where the page has no animations (the headless tests).
 * With `at`, the place the node had is given: it may be out of the page already, and it plays in the request window too (one card taking another's place there).
 */
export function leave(node: Element | null | undefined, layer: number, exit: (copy: HTMLElement, calm: boolean) => Animation[], at?: DOMRect) {
  if (!node || typeof (node as HTMLElement).animate !== "function" || typeof HTMLElement === "undefined" || !(node instanceof HTMLElement) || !at && (!node.isConnected || document.documentElement.hasAttribute("data-request"))) return;
  const box = at ?? node.getBoundingClientRect(); if (!box.width || !box.height) return;
  const host = document.createElement("div");
  host.className = "leaving"; host.inert = true; host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, { position: "fixed", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, margin: "0", zIndex: String(layer), pointerEvents: "none" });
  const shadow = host.attachShadow({ mode: "closed" }); shadow.adoptedStyleSheets = styles();
  const copy = node.cloneNode(true) as HTMLElement;
  Object.assign(copy.style, { position: "relative", inset: "auto", margin: "0", width: "100%", height: "100%", minWidth: "0", minHeight: "0", maxWidth: "none", maxHeight: "none", transform: "none" });
  shadow.append(copy); document.body.append(host);
  // A list scrolled down stays where it was in the copy.
  const from = [node, ...node.querySelectorAll("*")], to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((part, i) => { if (part.scrollTop || part.scrollLeft) { to[i].scrollTop = part.scrollTop; to[i].scrollLeft = part.scrollLeft; } });
  const gone = () => host.remove();
  void Promise.all(exit(copy, calm()).map(run => run.finished)).then(gone, gone);
  setTimeout(gone, 1000);
}
/** A dialog leaving: its backdrop clears while the dialog shrinks a little and fades out, 0.19 s (its entrance takes 0.24); with less motion the two fade together. */
export function dialogExit(copy: HTMLElement, still: boolean): Animation[] {
  const timing: KeyframeAnimationOptions = { duration: 190, easing: "ease-out", fill: "forwards" };
  if (still) return [copy.animate([{ opacity: 0 }], timing)];
  const dialog = copy.querySelector(":scope > .dialog");
  return [copy.animate([{ backgroundColor: "transparent" }], timing), ...dialog ? [dialog.animate([{ opacity: 0, transform: "scale(0.96)" }], { ...timing, easing: DECELERATE })] : []];
}
/** What takes the place of something shown, or joins a list, comes in with the stylesheet's short fade (`.enter`); with less motion it only fades. */
export function enter(...nodes: unknown[]): void {
  for (const node of nodes) (node as Element | undefined)?.classList?.add("enter");
}
/** The body of a window changes state: the new parts take the old ones' place and come in. */
export function swap(host: Element, ...nodes: Element[]): void {
  host.replaceChildren(...nodes); enter(...nodes);
}
/** A row leaving a list fades and rises a little where it stood, 0.15 s; with less motion it only fades. Call it before the row is taken out. */
export function fadeOut(node: Element | null | undefined): void {
  leave(node, 20, (copy, still) => [copy.animate(still ? [{ opacity: 0 }] : [{ opacity: 0, transform: "translateY(-4px)" }], { duration: 150, easing: "ease-out", fill: "forwards" })]);
}
