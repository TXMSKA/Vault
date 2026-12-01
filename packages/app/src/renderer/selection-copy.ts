type Listening = { addEventListener(type: "copy", run: (event: Event) => void): void; removeEventListener(type: "copy", run: (event: Event) => void): void };
/**
 * A copy (Ctrl+C or the context menu) of a selection that reaches a revealed field is taken from the browser and sent through the same protected
 * clipboard path as a row copy. Selecting stays free; any other selection is left to the browser. Returns the function that removes the listener.
 */
export function protectSelectionCopy(
  target: Listening, root: { querySelectorAll(selector: string): Iterable<Node> }, send: (text: string) => Promise<void> | void,
  selection: () => Selection | null = () => window.getSelection(),
): () => void {
  const run = (event: Event) => {
    const chosen = selection();
    if (!chosen || chosen.isCollapsed) return;
    const text = chosen.toString();
    if (!text) return;
    const guarded = [...root.querySelectorAll("[data-protected]")];
    let reached = false;
    for (let i = 0; i < chosen.rangeCount && !reached; i++) { const range = chosen.getRangeAt(i); reached = guarded.some(node => range.intersectsNode(node)); }
    if (!reached) return;
    event.preventDefault();
    void send(text);
  };
  target.addEventListener("copy", run);
  return () => target.removeEventListener("copy", run);
}
