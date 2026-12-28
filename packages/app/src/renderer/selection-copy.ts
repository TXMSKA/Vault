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
/**
 * The same for a secret in a form's field, whose selection the page's own does not reach. Hidden, nothing is copied, cut or dragged out of it, as in a
 * password field (a hidden text area is only drawn as dots); shown, what is copied or cut goes through `send`.
 */
export function protectFieldCopy(field: HTMLInputElement | HTMLTextAreaElement, secret: () => boolean, hidden: () => boolean, send: (text: string) => Promise<void> | void): void {
  field.addEventListener("dragstart", event => { if (secret() && hidden()) event.preventDefault(); });
  for (const name of ["copy", "cut"] as const) field.addEventListener(name, event => {
    if (!secret()) return;
    event.preventDefault();
    const text = hidden() ? "" : field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
    if (!text) return;
    // Deleting as an edit keeps Undo and tells the form that the value changed.
    if (name === "cut" && !field.readOnly) document.execCommand("delete");
    void send(text);
  });
}
