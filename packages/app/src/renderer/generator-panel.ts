import { div, h } from "./dom.ts";
import { clampLength, DEFAULT_GENERATOR, generate, LENGTH_MAX, LENGTH_MIN } from "./generator.ts";
import type { Dictionary } from "./i18n.ts";
import { button, iconButton } from "./parts.ts";
/** What the person chose last, kept for the next generator of this run, whichever way it opens. */
export const chosen = { ...DEFAULT_GENERATOR };
/** The length and the three chips of every generator; `changed` is told after each change, and `chosen` has it. */
export function generatorChoices(t: Dictionary, changed: () => void): HTMLElement[] {
  const length = h("strong", {}, String(chosen.length));
  const slider = h("input", { type: "range", class: "slider", min: LENGTH_MIN, max: LENGTH_MAX, step: 1, value: chosen.length, "aria-label": t.lengthLabel });
  const fill = () => slider.style.setProperty("--fill", `${(chosen.length - LENGTH_MIN) / (LENGTH_MAX - LENGTH_MIN) * 100}%`);
  fill();
  slider.addEventListener("input", () => { chosen.length = clampLength(Number(slider.value)); length.textContent = String(chosen.length); fill(); changed(); });
  const chip = (text: string, key: "symbols" | "numbers" | "uppercase") => {
    const control = h("button", { class: "v-chip", type: "button", "aria-pressed": String(chosen[key]), onclick: () => { chosen[key] = !chosen[key]; control.setAttribute("aria-pressed", String(chosen[key])); changed(); } }, text);
    return control;
  };
  return [div("v-lengthrow", h("span", {}, t.lengthLabel), slider, length), div("v-chips", chip(t.symbolsLabel, "symbols"), chip(t.numbersLabel, "numbers"), chip(t.uppercaseLabel, "uppercase"))];
}
/** Under a field that holds a password just made: each change puts another one straight in the field, so there is only ever one password in sight. */
export const generatorTuner = (t: Dictionary, use: (password: string) => void): HTMLElement => div("v-card v-maker", ...generatorChoices(t, () => use(generate(chosen))));
/**
 * The generator over a field that has a password already: the new one is seen here, and one button puts it in the field.
 * The password only exists here until it is used.
 */
export function generatorPanel(t: Dictionary, use: (password: string) => void): HTMLElement {
  let current = generate(chosen);
  const preview = h("div", { class: "v-secret mono selectable" }, current), again = () => { current = generate(chosen); preview.textContent = current; };
  return div("generator v-maker", div("v-secretbox", preview, iconButton("refreshCw", t.makeAnother, again)), ...generatorChoices(t, again), button(t.useGenerated, { primary: true, block: true, onclick: () => use(current) }));
}
