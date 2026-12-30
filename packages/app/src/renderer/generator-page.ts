import { copyButton } from "./copied.ts";
import { div, h } from "./dom.ts";
import { chosen, generatorChoices } from "./generator-panel.ts";
import { generate } from "./generator.ts";
import { house } from "./house-words.ts";
import { button, iconButton, notice, reason } from "./parts.ts";
import { protectSelectionCopy } from "./selection-copy.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

// A reopened generator starts with a different password, even on its first draw.
let made = 0;
/**
 * The generator, in the right pane: the password in a dark box with another beside it, its length, what goes into it, and what to do with it. The password exists here only
 * until it is copied, saved or another is made; copying goes the protected way (it clears 30 seconds later and stays out of the clipboard history).
 */
export function generatorPage({ t, state }: Context, save: (password: string) => void): { root: HTMLElement; dispose(): void } {
  const words = house(state.language);
  let current = generate(chosen); made++;
  const preview = h("div", { class: "v-secret mono selectable", "data-protected": true }, current), status = div("slot");
  const again = () => { current = generate(chosen); preview.textContent = current; made++; status.replaceChildren(); drawCopy(); };
  const send = async (text: string) => {
    const result = await bridge.entryCopySelection({ text });
    if (result.ok) return true;
    if (result.code === "locked") await view.sync(); else status.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
    return false;
  };
  // Another password takes the "Copied" with it: its button has a key of its own.
  const slot = div("v-copyslot");
  const drawCopy = () => { slot.replaceChildren(copyButton({ key: `generator|${made}`, label: t.copyHint, text: true, className: "btn primary", words, run: () => send(current) })); };
  drawCopy();
  const root = div("v-generator",
    h("h2", { class: "v-ph" }, words.dockGenerator),
    div("v-card v-maker",
      div("v-secretbox", preview, iconButton("refreshCw", t.makeAnother, again)),
      ...generatorChoices(t, again)),
    div("v-genacts", slot, button(words.saveAsKey, { glyph: "plus", onclick: () => save(current) })), status);
  const unprotect = protectSelectionCopy(document, root, async text => { await send(text); });
  return { root, dispose: unprotect };
}
