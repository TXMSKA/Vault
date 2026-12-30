import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";

/** How long a copied value stays on the clipboard: the main process's own time (CLIPBOARD_MS of clipboard.ts). */
export const COPIED_MS = 30000;
type Words = { copiedIn(seconds: number): string; copiedLive: string };
/** The one value the clipboard holds now, by the button that put it there; a button drawn again with that key goes on counting. */
let active: { key: string; until: number } | undefined, timer: ReturnType<typeof setInterval> | undefined;
const buttons = new Set<{ element: HTMLElement; paint(): void }>();
function paintAll() {
  if (active && Date.now() >= active.until) active = undefined;
  for (const button of buttons) { if (!button.element.isConnected) { buttons.delete(button); continue; } button.paint(); }
  if (!active && timer !== undefined) { clearInterval(timer); timer = undefined; }
}
/** Nothing is on the clipboard of ours any more, or the screens that said so are gone. */
export function clearCopied() { active = undefined; paintAll(); buttons.clear(); }
/**
 * A button that copies: after a press that worked it says "Copied, clears in N s" in green with a line that empties over the clipboard's thirty seconds, and another
 * copy takes the line with it. With `text` it has its name beside the icon; without, it is the icon alone and the words are its name. `run` answers whether it copied.
 */
export function copyButton(options: { key: string; label: string; glyph?: IconName; text?: boolean; className?: string; words: Words; run(): Promise<boolean> }): HTMLButtonElement {
  const glyph = h("span", { class: "v-glyph" }, icon(options.glyph ?? "copy", 16)), label = h("span", { class: "v-label-text" }, options.label), line = h("i", { class: "v-line-time", "aria-hidden": "true" });
  const live = h("span", { class: "sr", role: "status" });
  const element = h("button", { class: `${options.className ?? "btn"} v-copy${options.text ? " texted" : ""}`, type: "button", "aria-label": options.label, title: options.label }, glyph, options.text ? label : null, line);
  const root = element;
  let shown = false, paintedUntil = 0, running: Animation | undefined;
  const paint = () => {
    const on = active?.key === options.key;
    if (on) {
      const left = Math.max(1, Math.ceil((active!.until - Date.now()) / 1000)), words = options.words.copiedIn(left);
      root.setAttribute("aria-label", words); root.title = words;
      // In a narrow pane the middle words go and the seconds stay.
      const parts = /^(.+ · )(\D+)(\d+ .+)$/.exec(words);
      if (parts) label.replaceChildren(parts[1]!, h("span", { class: "v-long" }, parts[2]!), parts[3]!); else label.textContent = words;
      if (!shown || paintedUntil !== active!.until) {
        paintedUntil = active!.until; running?.cancel();
        glyph.replaceChildren(icon("check", 16));
        if (typeof line.animate === "function") { running = line.animate([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], { duration: COPIED_MS, easing: "linear", fill: "forwards" }); running.currentTime = COPIED_MS - (active!.until - Date.now()); }
      }
    } else if (shown) {
      root.setAttribute("aria-label", options.label); root.title = options.label; label.textContent = options.label; glyph.replaceChildren(icon(options.glyph ?? "copy", 16)); running?.cancel(); live.textContent = "";
    }
    shown = on; root.classList.toggle("copied", on);
  };
  const entry = { element: root, paint };
  element.addEventListener("click", () => {
    void options.run().then(done => {
      if (!done) return;
      active = { key: options.key, until: Date.now() + COPIED_MS }; live.textContent = options.words.copiedLive;
      buttons.add(entry); paintAll(); timer ??= setInterval(paintAll, 250);
    });
  });
  element.append(live);
  if (active?.key === options.key) { buttons.add(entry); queueMicrotask(paint); }
  return root;
}
