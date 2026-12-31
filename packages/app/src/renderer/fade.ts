/**
 * Fades the top of a scrolling list while rows are hidden above and its bottom while rows follow below, by the classes fade-top and fade-bottom;
 * nothing fades when everything fits. Returns the function that reads the scroll position again, to call after the list is drawn.
 */
export function fadeEdges(list: HTMLElement): () => void {
  const update = () => {
    const room = list.scrollHeight - list.clientHeight;
    list.classList.toggle("fade-top", room > 1 && list.scrollTop > 1);
    list.classList.toggle("fade-bottom", room > 1 && list.scrollTop < room - 1);
  };
  list.addEventListener("scroll", update, { passive: true });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(update).observe(list);
  return update;
}
