import { h } from "./dom.ts";
import { bridge, view } from "./ui.ts";

/** Keep the preferred width when the window temporarily has less room for the list. */
export function listSeparator(root: HTMLElement, label: string, initialWidth: number): HTMLElement {
  const minimum = 240, detailMinimum = 320;
  const handle = h("div", { class: "list-separator", role: "separator", tabindex: 0, "aria-orientation": "vertical",
    "aria-controls": "entry-list", "aria-label": label, "aria-valuemin": minimum, title: label });
  let preferred = initialWidth, offset = 0, active: number | undefined;
  const maximum = () => Math.max(minimum, (root.clientWidth || window.innerWidth) - detailMinimum);
  const clamp = (width: number) => Math.max(minimum, Math.min(maximum(), Math.round(width)));
  function paint(width: number) {
    const actual = clamp(width);
    root.style.setProperty("--list-width", `${actual}px`);
    handle.setAttribute("aria-valuenow", String(actual));
    handle.setAttribute("aria-valuemax", String(maximum()));
  }
  function commit(width: number) {
    paint(width);
    if (width === preferred) return;
    preferred = width;
    void bridge.setListWidth({ width });
  }
  handle.addEventListener("keydown", event => {
    const width = clamp(preferred);
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = width - 16; break;
      case "ArrowRight": next = width + 16; break;
      case "Home": next = minimum; break;
      case "End": next = maximum(); break;
      default: return;
    }
    event.preventDefault(); commit(clamp(next));
  });
  handle.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    offset = event.clientX - root.getBoundingClientRect().left - clamp(preferred);
    active = event.pointerId;
    handle.setPointerCapture(active);
    handle.classList.add("dragging");
  });
  const pointerWidth = (event: PointerEvent) => clamp(event.clientX - root.getBoundingClientRect().left - offset);
  handle.addEventListener("pointermove", event => { if (active === event.pointerId) paint(pointerWidth(event)); });
  handle.addEventListener("pointerup", event => {
    if (active === event.pointerId) { commit(pointerWidth(event)); handle.releasePointerCapture(active); }
  });
  handle.addEventListener("lostpointercapture", () => { active = undefined; handle.classList.remove("dragging"); paint(preferred); });
  handle.addEventListener("dblclick", () => commit(300));
  const observer = new ResizeObserver(() => paint(preferred));
  paint(preferred); observer.observe(root); view.leave(() => observer.disconnect());
  return handle;
}
