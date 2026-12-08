import { div, h } from "./dom.ts";
import { clampLength, DEFAULT_GENERATOR, generate, LENGTH_MAX, LENGTH_MIN } from "./generator.ts";
import type { Dictionary } from "./i18n.ts";
import { icon } from "./icons.ts";
import { button, checkbox, iconButton, notice, reason } from "./parts.ts";
import { protectSelectionCopy } from "./selection-copy.ts";
import { bridge, view } from "./ui.ts";
/** The time a copied password stays on the clipboard, as the main process clears it; after it the panel no longer says "Copied". */
const CLEARED_MS = 30000;
/** What the person chose last, kept for the next panel of this run, whichever way it opens. */
const generator = { ...DEFAULT_GENERATOR };
/** The last row of a panel, which says what to do with the password, and what it does when another one is made. */
type Foot = (password: () => string) => { row: HTMLElement; changed(): void };
/**
 * A length and three switches, a new password each time something changes, and a last row of the caller's. The password only exists here until it is used.
 */
function panel(t: Dictionary, foot: Foot, protectedPreview: boolean): { root: HTMLElement; preview: HTMLElement } {
  let current = generate(generator);
  const { row, changed } = foot(() => current);
  const preview = h("div", { class: "preview mono selectable" }, current), length = h("span", { class: "strong" }, String(generator.length));
  if (protectedPreview) preview.setAttribute("data-protected", "");
  const again = () => { current = generate(generator); preview.textContent = current; changed(); };
  const slider = h("input", { type: "range", class: "slider", min: LENGTH_MIN, max: LENGTH_MAX, step: 1, value: generator.length, "aria-label": t.lengthLabel });
  const fill = () => slider.style.setProperty("--fill", `${(generator.length - LENGTH_MIN) / (LENGTH_MAX - LENGTH_MIN) * 100}%`);
  fill();
  slider.addEventListener("input", () => { generator.length = clampLength(Number(slider.value)); length.textContent = String(generator.length); fill(); again(); });
  const option = (text: string, key: "symbols" | "numbers" | "uppercase") => checkbox(text, generator[key], on => { generator[key] = on; again(); }).root;
  const root = div("generator",
    div("row", h("strong", { class: "strong" }, t.generate), div("fill"), iconButton("refreshCw", t.makeAnother, again)),
    preview,
    div("fg", div("row", h("span", { class: "label" }, t.lengthLabel), div("fill"), length), slider),
    div("row gap16", option(t.symbolsLabel, "symbols"), option(t.numbersLabel, "numbers"), option(t.uppercaseLabel, "uppercase")),
    row);
  return { root, preview };
}
/** The generator under a password field: one button that puts the password in the field. */
export const generatorPanel = (t: Dictionary, use: (password: string) => void): HTMLElement =>
  panel(t, password => ({ row: div("row", div("fill"), button(t.useGenerated, { primary: true, onclick: () => use(password()) })), changed() {} }), false).root;
/**
 * The generator of the menu: one button copies the password the protected way (it clears 30 seconds later and stays out of the clipboard history), and the panel stays open.
 * The button then says "Copied" with a line beside it, until another password is made or the 30 seconds are over. A selection of the preview copied with Ctrl+C goes the same way. `dispose` when the panel closes.
 */
export function copyPanel(t: Dictionary): { root: HTMLElement; focus(): void; dispose(): void } {
  const status = div("hint"), copy = button(t.copyHint, { primary: true });
  status.setAttribute("role", "status");
  let made = 0, gone = false, timer: number | undefined;
  const show = (copied: boolean) => { clearTimeout(timer); if (copied) timer = window.setTimeout(() => show(false), CLEARED_MS); copy.replaceChildren(...copied ? [icon("check", 16)] : [], h("span", {}, copied ? t.copiedShort : t.copyHint)); status.replaceChildren(...copied ? [t.clearsIn] : []); };
  /** The answer of a copy counts only while the password it was for is still the one shown. */
  const send = async (text: string) => {
    const at = made, result = await bridge.entryCopySelection({ text });
    if (result.ok === false && result.code === "locked") { await view.sync(); return; }
    if (gone || at !== made) return;
    show(result.ok); if (!result.ok) status.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
  };
  const built = panel(t, password => {
    copy.addEventListener("click", () => { void send(password()); });
    return { row: div("row foot", status, copy), changed() { made++; show(false); } };
  }, true);
  const unprotect = protectSelectionCopy(document, built.root, send);
  return { root: built.root, focus: () => copy.focus(), dispose() { gone = true; clearTimeout(timer); unprotect(); } };
}
