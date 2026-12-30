import type { EntryView } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { house } from "./house-words.ts";
import { calm, DECELERATE } from "./motion.ts";
import { dialogBox } from "./overlays.ts";
import { button } from "./parts.ts";
import { encodeQr, qrSvg } from "./qr.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** How long the QR of a one-time code key stays on screen. */
export const QR_SHOWN_MS = 60000;
/**
 * The QR of an entry's one-time code key, for another code app. The address with the key is asked for by the entry's id when the dialog opens, drawn, and kept nowhere.
 * The dialog closes by itself after a minute, when a request arrives, when Vault locks and when the entry is no longer the open one. Answers the way to close it.
 */
export async function openCodeQr(context: Context, entry: EntryView, anchor: HTMLElement, failed: (code: string) => void, gone: () => boolean): Promise<(() => void) | undefined> {
  const { t, state } = context, words = house(state.language);
  const result = await bridge.entryCodeUri({ id: entry.id });
  if (gone() || !view.state().unlocked || view.state().prompt) return;
  if (!result.ok && result.code !== "too_long") { failed(result.code); return; }
  let open = true;
  const close = () => { if (!open) return; open = false; clearTimeout(timer); unwatch?.(); if (root.isConnected) view.modal(undefined); };
  const body = result.ok ? [div("v-qr", qrSvg(encodeQr(result.uri), 192, words.codeQrTitle)), h("p", { class: "v-qrline" }, words.codeQrScan)] : [h("p", { class: "v-qrline", role: "alert" }, words.codeQrTooLong)];
  const { root, dialog } = dialogBox({ title: words.codeQrTitle, subtitle: entry.title, glyph: "shield", onescape: close, closeLabel: t.close }, body, [button(t.done, { block: true, onclick: close })]);
  dialog.classList.add("v-qrdialog");
  const timer = setTimeout(close, QR_SHOWN_MS);
  const unwatch = view.watch(next => { if (next.prompt || !next.unlocked) close(); });
  view.modal(root); grow(dialog, anchor); queueMicrotask(() => dialog.focus());
  return close;
}
/** The dialog grows out of the button that asked for it; with less motion it only fades. */
function grow(dialog: HTMLElement, anchor: HTMLElement) {
  if (typeof dialog.animate !== "function") return;
  dialog.style.animation = "none";
  const from = anchor.getBoundingClientRect(), to = dialog.getBoundingClientRect();
  dialog.style.transformOrigin = `${from.left + from.width / 2 - to.left}px ${from.top + from.height / 2 - to.top}px`;
  dialog.animate(calm() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "scale(0.6)" }, { opacity: 1, offset: 0.35 }, { opacity: 1, transform: "none" }], { duration: calm() ? 120 : 220, easing: DECELERATE });
}
