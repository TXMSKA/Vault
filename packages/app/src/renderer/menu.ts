import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { leave } from "./motion.ts";
/**
 * A row of a menu. One that `stay`s keeps the menu open and answers in its own hint: `run` gets the function that sets the hint, which does nothing once the menu has closed.
 * `brass` writes it in the accent and `danger` in the error colour. A row with `check` is a checkbox: it carries the check while it is true.
 */
export type MenuItem = { label: string; hint?: string; glyph?: IconName; tile?: { glyph: IconName; tint: string }; on?: boolean; check?: boolean; brass?: boolean; danger?: boolean; stay?: boolean;
  content?: HTMLElement; className?: string; run?(answer: (text: string) => void): void } | "rule";
export type Popover = { root: HTMLElement; close(): void };
let open: { popover: Popover; anchor: HTMLElement } | undefined;
/** Closes whatever is open: a menu or a popover, at most one at a time. */
export function closePopovers() { open?.popover.close(); }
/** Closes the menu or popover that is open only when its anchor is inside `root`, which is about to be drawn again. */
export function closePopoversIn(root: HTMLElement) { if (open && root.contains(open.anchor)) open.popover.close(); }
/**
 * Puts `content` under `anchor`, in the board's open-list look: it closes on a press outside it, on Escape, when the window loses focus or changes size,
 * and gives the focus back to the anchor. `align` says which edge of the anchor it lines up with; lined up with the left one, it takes the right one where it would leave the window.
 * With `at` it opens at that point of the window instead (a right click): where it would not fit below, it opens upward, and it never leaves an 8 px margin inside the window.
 */
export function openPopover(anchor: HTMLElement, content: HTMLElement, options: { width: number; align?: "left" | "right"; label: string; role?: string; at?: { x: number; y: number }; onclose?: () => void }): Popover {
  closePopovers();
  const root = div("popover", content);
  root.setAttribute("role", options.role ?? "dialog"); root.setAttribute("aria-label", options.label); root.style.width = `${options.width}px`;
  document.body.append(root);
  const at = options.at;
  function position() {
    const box = anchor.getBoundingClientRect(), width = root.offsetWidth, high = root.offsetHeight;
    const room = window.innerHeight - 8;
    const right = !at && (options.align === "right" || box.left + width > window.innerWidth - 8 && box.right - width >= 8);
    const left = at ? at.x : right ? box.right - width : box.left;
    const top = at && at.y + high <= room ? at.y : at && at.y - high >= 8 ? at.y - high
      : Math.min(at ? Math.max(8, at.y) : box.bottom + 8, Math.max(8, room - high));
    root.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
    root.style.top = `${top}px`;
    // It grows out of what opened it: the corner of its button, or the point of a right click, from below that point when it opened upward.
    const upward = Boolean(at) && top < at!.y;
    root.style.transformOrigin = `${upward ? "bottom" : "top"} ${right ? "right" : "left"}`;
    root.style.setProperty("--rise", upward ? "4px" : "-4px");
  }
  if (at) {
    root.addEventListener("contextmenu", event => event.preventDefault());
  } else {
    anchor.setAttribute("aria-expanded", "true"); anchor.classList.add("open");
  }
  position();
  const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
  sizes?.observe(root);
  let closed = false;
  const capture = { capture: true };
  // A menu opened at a point has no button that stays pressed: a press anywhere outside it, its row included, closes it.
  const outside = (event: Event) => { if (!root.contains(event.target as Node) && (at || !anchor.contains(event.target as Node))) close(); };
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); anchor.focus(); } };
  // The colour picker is a window of its own: while it is open, its field keeps the focus and the popover stays.
  const away = (event: Event) => { if (event.type === "blur" && root.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement && document.activeElement.type === "color") return; close(); };
  function close() {
    if (closed) return; closed = true;
    sizes?.disconnect();
    document.removeEventListener("pointerdown", outside, capture); document.removeEventListener("keydown", escape, capture); window.removeEventListener("blur", away); window.removeEventListener("resize", away);
    if (!at) { anchor.setAttribute("aria-expanded", "false"); anchor.classList.remove("open"); }
    leave(root, 60, (copy, calm) => [copy.animate(calm ? [{ opacity: 0 }] : [{ transform: "scale(0.96)" }], { duration: 100, easing: calm ? "ease-out" : "ease-in", fill: "forwards" })]);
    root.remove();
    if (open?.popover === popover) open = undefined;
    options.onclose?.();
  }
  const popover: Popover = { root, close };
  document.addEventListener("pointerdown", outside, capture); document.addEventListener("keydown", escape, capture); window.addEventListener("blur", away); window.addEventListener("resize", away);
  open = { popover, anchor };
  return popover;
}
/** A list of choices under `anchor`, or at the point `at`. A choice that is `on` carries the check. `flush` takes the gap between rows away, for a menu of plain rows. */
export function openMenu(anchor: HTMLElement, items: MenuItem[], options: { width: number; align?: "left" | "right"; label: string; choose?: boolean; flush?: boolean; at?: { x: number; y: number }; onclose?: () => void }): Popover {
  const buttons: HTMLButtonElement[] = [];
  const list = div(`menu${options.flush ? " flush" : ""}`, ...items.map(item => {
    if (item === "rule") return div("rule");
    const hint = item.hint !== undefined || item.stay ? h("span", { class: "hint", "aria-live": item.stay ? "polite" : undefined }, item.hint ?? "") : undefined;
    const checkbox = !options.choose && item.check !== undefined;
    const button = h("button", { class: `menu-item${item.brass ? " brass" : ""}${item.danger ? " danger" : ""}${item.className ? ` ${item.className}` : ""}`, type: "button", role: options.choose ? "menuitemradio" : checkbox ? "menuitemcheckbox" : "menuitem", "aria-checked": options.choose ? String(!!item.on) : checkbox ? String(!!item.check) : undefined, "aria-label": item.content ? item.label : undefined,
      onclick: () => {
        if (item.stay) { item.run?.(text => { if (hint && popover.root.isConnected) hint.textContent = text; }); return; }
        popover.close(); anchor.focus(); item.run?.(() => {});
      } },
      item.tile ? div(`mtile ${item.tile.tint}`, icon(item.tile.glyph, 16)) : item.glyph && icon(item.glyph, 16),
      item.content ?? div("copy", h("span", { class: "name" }, item.label)),
      hint,
      (item.on || item.check) && icon("check", 16));
    buttons.push(button); return button;
  }));
  list.setAttribute("role", "menu");
  const popover = openPopover(anchor, list, { ...options, role: "presentation" });
  list.addEventListener("keydown", event => {
    const keys = buttons, at = keys.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") { event.preventDefault(); keys[(at + 1) % keys.length]?.focus(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); keys[(at - 1 + keys.length) % keys.length]?.focus(); }
    else if (event.key === "Home") { event.preventDefault(); keys[0]?.focus(); }
    else if (event.key === "End") { event.preventDefault(); keys.at(-1)?.focus(); }
    else if (event.key === "Tab") popover.close();
  });
  (options.choose ? buttons.find(button => button.getAttribute("aria-checked") === "true") ?? buttons[0] : buttons[0])?.focus();
  return popover;
}
/** Whether `anchor` has its menu open, so that pressing it again closes the menu instead of opening another. */
export const opened = (anchor: HTMLElement) => anchor.classList.contains("open");
