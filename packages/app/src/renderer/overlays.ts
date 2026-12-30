import { div, h } from "./dom.ts";
import type { Child } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { button, checkbox, heading, iconButton } from "./parts.ts";
import { view } from "./ui.ts";
import { DECELERATE, leave } from "./motion.ts";
import type { Dictionary } from "./i18n.ts";
let counter = 0;
/** A dialog of the board over the whole window: its title, what it says, and buttons at the right. Escape answers `onescape`. */
export function dialogBox(options: { title: string; /** One line under the title, cut with an ellipsis; the whole text is its tooltip. */ subtitle?: string; glyph?: IconName; danger?: boolean; width?: number; onsubmit?: (event: Event) => void; onescape?: () => void; /** The words of a close button in the header, which does what Escape does. */ closeLabel?: string }, body: Child[], actions: Child[]): { root: HTMLElement; dialog: HTMLFormElement } {
  const id = `modal-title-${++counter}`;
  const dialog = h("form", { class: "dialog narrow", role: "dialog", "aria-modal": "true", "aria-labelledby": id, novalidate: true, tabindex: "-1", onsubmit: (event: Event) => { event.preventDefault(); options.onsubmit?.(event); } },
    options.glyph ? div("rhead", div(`rtile${options.danger ? " danger" : ""}`, icon(options.glyph, 20)), div("rtitles", heading(options.title, 18, id), ...options.subtitle ? [h("p", { class: "rwho one", title: options.subtitle }, options.subtitle)] : []), ...options.closeLabel && options.onescape ? [iconButton("x", options.closeLabel, options.onescape)] : []) : heading(options.title, 18, id), ...body, div("actions gap", div("fill"), ...actions));
  if (options.width) dialog.style.width = `${options.width}px`;
  const root = div("scrim", dialog);
  root.addEventListener("keydown", event => { if (event.key === "Escape" && options.onescape) { event.preventDefault(); event.stopPropagation(); options.onescape(); } });
  return { root, dialog };
}
/** Asks a question that has two answers, in the board's dialog, and answers true for the second button (the one that does the thing). */
export function confirm(t: Dictionary, options: { title: string; body: string; yes: string; danger?: boolean; no?: string; glyph?: IconName; solid?: boolean }): Promise<boolean> {
  return new Promise(done => {
    const finish = (answer: boolean) => { view.modal(undefined); done(answer); };
    const yes = button(options.yes, { primary: !options.danger, danger: options.danger, type: "submit" });
    if (options.solid && options.danger) yes.classList.add("solid", "action");
    const { root, dialog } = dialogBox({ title: options.title, glyph: options.glyph, danger: options.danger, onescape: () => finish(false) }, [h("p", { class: "lead" }, options.body)],
      [button(options.no ?? t.cancel, { onclick: () => finish(false) }), yes]);
    dialog.addEventListener("submit", () => finish(true));
    view.modal(root); queueMicrotask(() => dialog.focus());
  });
}
/**
 * Asks before an environment entry is saved with values under 8 characters, which Vault cannot guarantee to hide in command output. Cancel returns to the form;
 * Save goes on, and with the box ticked `hide` says the question is not asked again on this device.
 */
export function shortValues(t: Dictionary, names: string[]): Promise<{ save: boolean; hide: boolean }> {
  return new Promise(done => {
    let hide = false;
    const finish = (save: boolean) => { view.modal(undefined); done({ save, hide: save && hide }); };
    const again = checkbox(t.dontShowAgain, false, on => { hide = on; });
    const { root, dialog } = dialogBox({ title: t.shortTitle(names.length), onescape: () => finish(false) }, [h("p", { class: "lead" }, t.shortBody(names)), again.root],
      [button(t.cancel, { onclick: () => finish(false) }), button(t.save, { primary: true, type: "submit" })]);
    dialog.addEventListener("submit", () => finish(true));
    view.modal(root); queueMicrotask(() => dialog.focus());
  });
}
/** `closed` is told when the notice leaves by itself or by its own buttons, not when another takes its place. */
export type ToastSpec = { text: string; tone?: "error"; glyph?: IconName; action?: { label: string; run(): void }; closeLabel: string; ms: number; closed?(): void };
export const SHORT_TOAST = 5000;
let toastTimer: number | undefined;
/** Takes the toast away, if there is one. */
export function clearToast(host: HTMLElement) { host.querySelector(".toast")?.remove(); if (toastTimer !== undefined) clearTimeout(toastTimer); toastTimer = undefined; }
/** A message at the foot of its host: what happened, an action when there is one, and a close button. It replaces the one before it and goes by itself, except an error said with `tone`, which stays. */
export function showToast(host: HTMLElement, spec: ToastSpec): () => void {
  // A notice that takes the place of another one comes in still; one that goes by itself or is closed slides down and out, 0.15 s.
  const before = host.querySelector(".toast"); before?.remove(); if (toastTimer !== undefined) clearTimeout(toastTimer);
  const dismiss = () => { if (toast.isConnected) leave(toast, 20, (copy, calm) => [copy.animate(calm ? [{ opacity: 0 }] : [{ transform: "translateY(56px)" }], { duration: 150, easing: calm ? "ease-out" : DECELERATE, fill: "forwards" })]); toast.remove(); if (toastTimer !== undefined) clearTimeout(toastTimer); toastTimer = undefined; spec.closed?.(); };
  const error = spec.tone === "error";
  const toast = div(error ? "toast error" : "toast", icon(spec.glyph ?? (error ? "circleAlert" : "check"), 16), h("span", { class: "text" }, spec.text),
    spec.action && h("button", { class: "toast-action", type: "button", onclick: () => { dismiss(); spec.action!.run(); } }, spec.action.label), iconButton("x", spec.closeLabel, dismiss));
  toast.setAttribute("role", error ? "alert" : "status"); if (before) toast.classList.add("swap"); host.append(toast);
  toastTimer = error ? undefined : window.setTimeout(dismiss, spec.ms);
  return dismiss;
}
