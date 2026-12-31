// Runs in every frame. It finds the fields of a login, draws Vault's keyhole on them, opens the extension's own list under the one in use and writes what
// the worker sends back. The page is hostile: only trusted events act, nothing of the page is taken as an order, and no saved value passes unless the list
// asked for it. One plain script: a content script cannot import.
(() => {
  type Kind = "username" | "password" | "new" | "code";
  type Found = { input: HTMLInputElement; kind: Kind };
  const OWN = "vault-overlay", NARROW = 96, KEY = 20;
  const SEARCH = /search|buscar|b[uú]squeda|\bq\b|\bquery\b/, CARD = /\bcc (?:number|name|exp|csc|type)\b|card ?(?:number|holder|no\b)|cardnumber|cc ?num|\bcvv2?\b|\bcvc2?\b|\bcsc\b|tarjeta|expir|vencimiento|\bexp (?:month|year|date)\b|\biban\b|credit|debit/;
  const NOT_CODE = /postal|\bzip\b|promo|coupon|cup[oó]n|discount|descuento|country|pa[ií]s|area code|referr|referido|gift|invit/;
  const CODE = /one ?time|\botp\b|\btotp\b|\b2 ?fa\b|\bmfa\b|two ?factor|two ?step|verification|verificaci[oó]n|security code|auth(?:entication|enticator)? code|c[oó]digo de (?:seguridad|un solo uso|autenticaci)|passcode|\bcode\b|\bc[oó]digo\b|\btoken\b/;
  const NEW = /\bnew\b|\bnueva?\b|confirm|repeat|repetir|repit|\bagain\b|retype|re enter|choose a|create a|elegir|crear (?:una )?(?:clave|contrase)/, CURRENT = /current|\bold\b|actual|anterior|previous/;
  const USER = /user|usuario|log ?in|e ?mail|correo|\bmail\b|account|cuenta|identifier|identificador|\bdni\b|\brut\b|documento|phone|tel[eé]fono|m[oó]vil/;
  const SIGN_IN = /user ?name|usuario|log ?in|log ?on|sign ?in|iniciar (?:sesi|secc)|inicio de sesi|ingresar|acceder|acceso|identifier|\bauth\b|\bsso\b/;
  const SHOWS = /\bshow\b|\bhide\b|mostrar|ocultar|\bver\b|toggle|\beye\b|visibility|reveal/;
  const SIGN_UP = /sign ?up|regist|create (?:an )?account|crear (?:una )?cuenta|\bjoin\b|darse de alta/;

  const plain = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[_\-.:/]+/g, " ").replace(/\s+/g, " ").trim();
  const attribute = (element: Element, name: string) => element.getAttribute(name) ?? "";
  /** What a field says about itself, in English or Spanish. */
  function about(input: HTMLInputElement): string {
    const labels = [...(input.labels ?? [])].map(label => label.textContent ?? "").join(" ");
    const root = input.getRootNode() as Document, named = attribute(input, "aria-labelledby").split(" ").map(id => id && root.getElementById?.(id)?.textContent || "").join(" ");
    return plain([attribute(input, "name"), attribute(input, "id"), attribute(input, "aria-label"), attribute(input, "placeholder"), labels.slice(0, 120), named.slice(0, 120), attribute(input, "title")].join(" "));
  }
  const tokens = (input: HTMLInputElement) => attribute(input, "autocomplete").toLowerCase().split(/\s+/).filter(Boolean);
  const TYPES = new Set(["text", "email", "password", "tel", "number", "search"]);
  /** Never a hidden, disabled or read only field, nor one placed where nobody sees it. */
  function usable(input: HTMLInputElement): boolean {
    if (!input.isConnected || !TYPES.has(input.type) || input.disabled || input.readOnly || input.matches(":disabled") || input.closest("[hidden], [inert]")) return false;
    const box = input.getBoundingClientRect(); if (box.width < 4 || box.height < 4) return false;
    if (box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) return false;
    return typeof input.checkVisibility !== "function" || input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true } as any);
  }
  /** The part of the page a field belongs to: its form, or the nearest block around it that holds a password or a button. */
  function scope(input: HTMLInputElement): ParentNode {
    if (input.form) return input.form;
    for (let node = input.parentElement, depth = 0; node && node !== document.body && depth < 6; node = node.parentElement, depth++) {
      // A wrapper around one password and its show button is still part of the surrounding login.
      if (node.querySelector("input[type=password]") && node.querySelectorAll("input").length > 1) return node;
      if (node.querySelector("button[type=submit], input[type=submit], [role=button]") || [...node.querySelectorAll("button")].some(button => !attribute(button, "type"))) return node;
    }
    return input.getRootNode() as ParentNode;
  }
  function around(within: ParentNode): string {
    const element = within as Element, own = "getAttribute" in within ? ["id", "name", "action", "class", "aria-label"].map(name => attribute(element, name)).join(" ") : "";
    const buttons = [...within.querySelectorAll("button, input[type=submit], [role=button]")].slice(0, 6).map(button => `${button.textContent ?? ""} ${attribute(button, "value")}`).join(" ");
    return plain(`${own} ${buttons.slice(0, 200)}`);
  }
  const split = (input: HTMLInputElement) => input.maxLength === 1 && (input.inputMode === "numeric" || /^(?:text|tel|number|password)$/.test(input.type));

  const looksLikeCode = (name: string) => CODE.test(name) && !/password|contrase|clave|\bpass\b/.test(name);
  function candidate(input: HTMLInputElement) {
    if (!usable(input)) return false;
    return input.type !== "search" && attribute(input, "role") !== "searchbox" && !input.closest("[role=search]")
      && !tokens(input).some(token => token.startsWith("cc-")) && !CARD.test(about(input));
  }
  function classify(input: HTMLInputElement, peers: HTMLInputElement[], hints: string): Kind | undefined {
    const auto = tokens(input), says = about(input), has = (value: string) => auto.includes(value);
    if (!has("username") && !has("current-password") && SEARCH.test(says)) return undefined;
    if (has("one-time-code")) return "code";
    if (has("new-password")) return "new";
    if (has("current-password")) return "password";
    const passwords = peers.filter(peer => peer.type === "password" && !split(peer) && !tokens(peer).includes("one-time-code") && !looksLikeCode(about(peer)));
    if (split(input)) {
      // A code typed one digit to a box: the first box stands for all of them.
      const boxes = peers.filter(split);
      return boxes.length >= 4 && boxes.length <= 8 && boxes[0] === input ? "code" : undefined;
    }
    if (input.type === "password") {
      if (looksLikeCode(says)) return NOT_CODE.test(says) ? undefined : "code";
      if (CURRENT.test(says)) return "password";
      if (NEW.test(says)) return "new";
      if (passwords.length >= 3) return passwords[0] === input ? "password" : "new";
      if (passwords.length === 2) return "new";
      return SIGN_UP.test(hints) && !SIGN_IN.test(hints) ? "new" : "password";
    }
    if (has("username") || has("webauthn") && input.type !== "number") return "username";
    if (CODE.test(says) && !NOT_CODE.test(says) && !USER.test(says) && (input.maxLength < 0 || input.maxLength <= 10)) return "code";
    if (input.type === "number") return undefined;
    const names = peers.filter(peer => peer.type !== "password" && peer.type !== "number" && !split(peer) && !tokens(peer).includes("one-time-code") && !looksLikeCode(about(peer)));
    if (passwords.length) {
      // One name to a form: the one that says so, or the last one before the password.
      const before = names.filter(peer => peers.indexOf(peer) < peers.indexOf(passwords[0]));
      const chosen = names.find(peer => tokens(peer).includes("username")) ?? before.find(peer => tokens(peer).includes("email") || peer.type === "email" || USER.test(about(peer))) ?? before.at(-1);
      return chosen === input ? "username" : undefined;
    }
    // The first of two steps: only where the page says it is a way in, so a newsletter's address is left alone.
    if (names.length > 2 || SIGN_UP.test(hints) && !SIGN_IN.test(hints)) return undefined;
    return (has("email") || input.type === "email" || input.type === "tel" || USER.test(says)) && (SIGN_IN.test(says) || SIGN_IN.test(hints)) ? "username" : undefined;
  }

  /** Every root to look in: the document and the open shadow roots under it. */
  function roots(from: Document | ShadowRoot, found: (Document | ShadowRoot)[] = []): (Document | ShadowRoot)[] {
    found.push(from);
    for (const element of from.querySelectorAll("*")) if (element.shadowRoot && element.localName !== OWN && found.length < 200) roots(element.shadowRoot, found);
    return found;
  }
  function find(within: (Document | ShadowRoot)[]): Found[] {
    const inputs = within.flatMap(root => [...root.querySelectorAll("input")]).filter(candidate).slice(0, 200);
    const groups = new Map<ParentNode, HTMLInputElement[]>();
    for (const input of inputs) {
      const key = scope(input), group = groups.get(key); if (group) group.push(input); else groups.set(key, [input]);
    }
    const found: Found[] = [];
    for (const [key, peers] of groups) { const hints = around(key); for (const input of peers) { const kind = classify(input, peers, hints); if (kind) found.push({ input, kind }); } }
    return found;
  }

  const unit = (globalThis as any).__vaultUnit;
  if (typeof unit === "function" && !(globalThis as any).chrome?.runtime?.id) { unit({ find, roots, usable, classify, scope }); return; }

  // ---- in a page ---------------------------------------------------------------------------------------------------------------------------------
  const gone = new AbortController(), listening = { capture: true, signal: gone.signal } as const;
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  /** An extension updated while the page is open leaves this script behind: it takes its drawing away and says nothing. */
  function teardown() {
    if (gone.signal.aborted) return; gone.abort();
    mutations.disconnect(); sizes.disconnect(); clearTimeout(due); clearTimeout(forget); sent = ""; opening = undefined;
    for (const overlay of overlays.values()) overlay.host.remove();
    overlays.clear(); list?.remove(); list = undefined; notice?.remove(); notice = undefined;
  }
  async function send(message: object): Promise<any> {
    if (!alive()) { teardown(); return undefined; }
    try { return await chrome.runtime.sendMessage(message); } catch { if (!alive()) teardown(); return undefined; }
  }
  const style = (element: HTMLElement, rules: Record<string, string>) => { for (const [name, value] of Object.entries(rules)) element.style.setProperty(name, value, "important"); };
  /** A box of our own in the top layer, where the page's rules and stacking do not reach, with a closed shadow root. */
  function layer(near?: Element) {
    const host = document.createElement(OWN), root = host.attachShadow({ mode: "closed" });
    host.setAttribute("popover", "manual");
    style(host, { all: "initial", position: "fixed", inset: "auto", margin: "0", padding: "0", border: "0", background: "transparent", overflow: "visible", "pointer-events": "none", display: "block" });
    // A modal dialog makes everything outside it unusable, so the box goes inside the one its field is in.
    (near?.closest("dialog:modal") ?? document.documentElement).append(host);
    try { host.showPopover(); } catch { /* A browser without the top layer keeps the fixed box. */ }
    return { host, root };
  }

  type Overlay = { host: HTMLElement; key: HTMLButtonElement; field: Found; filled: boolean };
  const overlays = new Map<HTMLInputElement, Overlay>();
  let locked = false, paused = false;
  const MANAGER = /1password|onepassword|lastpass|dashlane|bitwarden|nordpass|keeper|roboform|enpass|proton ?pass/i;
  function keyhole(): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS(svg.namespaceURI, "path"), tile = document.createElementNS(svg.namespaceURI, "rect");
    for (const [name, value] of Object.entries({ width: "20", height: "20", viewBox: "0 0 100 100", "aria-hidden": "true" })) svg.setAttribute(name, value);
    for (const [name, value] of Object.entries({ width: "100", height: "100", rx: "22", fill: "__TILE__" })) tile.setAttribute(name, value);
    path.setAttribute("d", "__KEYHOLE__"); path.setAttribute("fill", "__BRASS__"); path.setAttribute("transform", "translate(19 19) scale(0.62)");
    svg.append(tile, path); return svg;
  }
  /** Where the keyhole goes, from the right end: past a button of the page's own, and nowhere when another manager is there. */
  function place(input: HTMLInputElement, box: DOMRect): number | undefined {
    if (input.getAttributeNames().some(name => MANAGER.test(name))) return undefined;
    const root = input.getRootNode() as Document, y = box.top + box.height / 2;
    for (const right of [8, 36]) {
      const taken = (root.elementsFromPoint?.(box.right - right - KEY / 2, y) ?? []).find(element => element.localName !== OWN);
      if (!taken || taken === input || taken.contains(input)) return right;
      if (MANAGER.test(`${taken.localName} ${[...taken.attributes].map(item => item.name).join(" ")}`)) return undefined;
      const size = taken.getBoundingClientRect(); if (size.width > 48 || size.height > 48) return right;
    }
    return undefined;
  }
  function position(overlay: Overlay) {
    const input = overlay.field.input, box = input.getBoundingClientRect();
    const seen = input.isConnected && box.width >= NARROW && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth && usable(input);
    const covered = list && list.field.input !== input && (() => { const at = list.frame.getBoundingClientRect(); return box.right > at.left && box.left < at.right && box.bottom > at.top && box.top < at.bottom; })();
    const right = seen && !covered ? place(input, box) : undefined;
    if (right === undefined) { style(overlay.host, { visibility: "hidden" }); return; }
    style(overlay.host, { visibility: "visible", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
      "border-radius": getComputedStyle(input).borderRadius, "box-shadow": overlay.filled ? "inset 0 0 0 1px __FILLED_EDGE__, inset 0 0 0 999px __FILLED__" : "none" });
    style(overlay.key, { right: `${right}px`, top: `${(box.height - KEY) / 2}px`, opacity: locked ? "0.55" : "1" });
  }
  function draw(field: Found): Overlay {
    const { host, root } = layer(field.input), key = document.createElement("button");
    key.type = "button"; key.setAttribute("aria-label", "Vault"); key.title = "Vault";
    style(key, { all: "initial", position: "absolute", width: `${KEY}px`, height: `${KEY}px`, "pointer-events": "auto", cursor: "pointer", "border-radius": "4px", display: "block" });
    key.append(keyhole());
    key.addEventListener("focus", () => style(key, { outline: "2px solid __BRASS__", "outline-offset": "2px" }));
    key.addEventListener("blur", () => style(key, { outline: "none" }));
    // A press on the keyhole keeps the field in use.
    key.addEventListener("pointerdown", event => { event.preventDefault(); event.stopPropagation(); });
    key.addEventListener("click", event => {
      if (!event.isTrusted) return;
      if (list?.field.input === overlay.field.input) closeList(true); else { overlay.field.input.focus(); void openList(overlay.field); }
    });
    root.append(key);
    const overlay: Overlay = { host, key, field, filled: false };
    return overlay;
  }
  let queued = false;
  function move() {
    if (queued || gone.signal.aborted) return; queued = true;
    requestAnimationFrame(() => {
      queued = false; if (!alive()) { teardown(); return; }
      placeList(); for (const overlay of overlays.values()) position(overlay);
    });
  }

  let fields: Found[] = [], scanned: (Document | ShadowRoot)[] = [], due: ReturnType<typeof setTimeout> | undefined, address = location.href;
  const watched = new WeakSet<Node>();
  const WATCH = { childList: true, subtree: true, attributes: true, attributeFilter: ["type", "style", "class", "hidden", "disabled", "readonly", "autocomplete", "open", "inert", "name", "id", "role", "placeholder", "aria-label", "aria-labelledby", "maxlength"] };
  // Changes are looked at together, a moment after they happen.
  const later = () => { due ??= setTimeout(scan, 200); };
  const mutations = new MutationObserver(records => {
    if (records.every(record => (record.target as Element).localName === OWN || [...record.addedNodes, ...record.removedNodes].length > 0 && [...record.addedNodes, ...record.removedNodes].every(node => (node as Element).localName === OWN))) return;
    moved(); later(); move();
  });
  const sizes = new ResizeObserver(move);
  function scan() {
    clearTimeout(due); due = undefined; if (!alive()) { teardown(); return; }
    scanned = roots(document);
    for (const root of scanned) if (!watched.has(root)) {
      watched.add(root); mutations.observe(root, WATCH);
      // A submit does not leave the shadow root its form is in.
      if (root !== document) root.addEventListener("submit", submitted, listening);
    }
    fields = paused ? [] : find(scanned);
    const kept = new Set(fields.map(field => field.input));
    for (const [input, overlay] of overlays) if (!kept.has(input)) { overlay.host.remove(); overlays.delete(input); sizes.unobserve(input); }
    for (const field of fields) {
      const overlay = overlays.get(field.input);
      if (overlay) { overlay.field = field; if (!overlay.host.isConnected) { overlays.delete(field.input); } }
      if (!overlays.has(field.input)) { overlays.set(field.input, draw(field)); sizes.observe(field.input); }
    }
    for (const overlay of overlays.values()) position(overlay);
    if (list && fieldOf(list.field.input)?.kind !== list.field.kind) closeList(true);
  }

  // ---- the list ----------------------------------------------------------------------------------------------------------------------------------
  type List = { host: HTMLElement; shadow: HTMLElement; frame: HTMLIFrameElement; field: Found; token: string; height: number; active: boolean; arrowed: boolean; remove(): void };
  let list: List | undefined, opening: { field: Found } | undefined;
  function placeList() {
    if (!list) return;
    const box = list.field.input.getBoundingClientRect();
    if (!usable(list.field.input) || box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) { closeList(true); return; }
    const width = Math.min(Math.max(box.width, 280), 360, innerWidth - 16), left = Math.max(8, Math.min(box.left, innerWidth - width - 8));
    const below = box.bottom + 8, top = below + list.height > innerHeight - 8 && box.top - 8 - list.height >= 8 ? box.top - 8 - list.height : below;
    for (const part of [list.shadow, list.frame]) style(part, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${list.height || 1}px` });
    // One pixel until the list says its height: a frame of no size is not drawn, and could never measure itself.
  }
  async function openList(field: Found) {
    if (list?.field.input === field.input || opening?.field.input === field.input) return;
    closeList(true); const request = opening = { field };
    const answer = await send({ type: "focus", field: field.kind });
    const current = opening === request;
    if (current) opening = undefined;
    if (!answer?.token || !alive()) return;
    if (!current || paused || !usable(field.input) || fieldOf(field.input)?.kind !== field.kind) {
      void send({ type: "closed", token: answer.token }); return;
    }
    locked = !!answer.locked;
    const { host, root } = layer(field.input), shadow = document.createElement("div"), frame = document.createElement("iframe");
    // The shadow is drawn behind the frame, so nothing of ours lies over it or clips it.
    style(shadow, { position: "fixed", "border-radius": "16px", "box-shadow": "0 16px 32px rgba(0,0,0,0.6)", "pointer-events": "none" });
    style(frame, { position: "fixed", border: "0", padding: "0", margin: "0", background: "transparent", "color-scheme": "dark", "pointer-events": "auto" });
    frame.title = "Vault"; frame.tabIndex = -1; frame.src = `${chrome.runtime.getURL("list.html")}#${answer.token}`;
    root.append(shadow, frame);
    list = { host, shadow, frame, field, token: answer.token, height: 0, active: false, arrowed: false, remove: () => host.remove() };
    placeList(); move();
  }
  function closeList(tell: boolean) {
    opening = undefined;
    const open = list; if (!open) return;
    list = undefined; open.remove(); move();
    if (tell) void send({ type: "closed", token: open.token });
  }
  /** A page that changes its address without loading is asked about again with the new one. */
  function moved() {
    if (location.href === address) return;
    address = location.href;
    const open = list?.field ?? opening?.field; closeList(true);
    if (open && deepActive() === open.input) void openList(open);
  }
  function deepActive(): Element | null {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element;
  }
  const fieldOf = (node: unknown) => fields.find(field => field.input === node);
  const ours = (event: Event) => event.composedPath().some(node => (node as Element).localName === OWN);

  window.addEventListener("focusin", event => {
    if (!event.isTrusted || ours(event)) return;
    const node = event.composedPath()[0];
    let field = fieldOf(node);
    if (!field && (node as Element).localName === "input") { scan(); field = fieldOf(node); }
    if (!field) { closeList(true); return; }
    // A field already written in is left alone until it is pressed.
    if (!field.input.value) void openList(field); else if ((list?.field ?? opening?.field)?.input !== field.input) closeList(true);
  }, listening);
  window.addEventListener("pointerdown", event => {
    if (!event.isTrusted || ours(event)) return;
    const node = event.composedPath()[0], field = fieldOf(node);
    if (field) void openList(field); else closeList(true);
  }, listening);
  window.addEventListener("keydown", event => {
    if (!event.isTrusted || ours(event)) return;
    const node = event.composedPath()[0];
    if (event.key === "Escape" && opening) { closeList(true); return; }
    if (list && node === list.field.input && ["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) {
      // Enter keeps its meaning for the page unless the list has a row to take and the person has not typed their own.
      if (event.key === "Enter" && !(list.active && (list.arrowed || !list.field.input.value))) { closeList(true); entered(event); return; }
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === "Escape") { closeList(true); return; }
      if (event.key !== "Enter") list.arrowed = true;
      void send({ type: "key", token: list.token, key: event.key });
      return;
    }
    if (event.key === "Enter") entered(event);
  }, listening);
  window.addEventListener("input", event => {
    if (!event.isTrusted) return;
    const node = event.composedPath()[0] as HTMLInputElement, overlay = overlays.get(node);
    if (overlay?.filled) { overlay.filled = false; position(overlay); }
    if ((list?.field ?? opening?.field)?.input === node) closeList(true);
  }, listening);
  window.addEventListener("scroll", move, { ...listening, passive: true });
  window.addEventListener("resize", move, { signal: gone.signal });
  window.addEventListener("pagehide", () => { closeList(true); sent = ""; clearTimeout(forget); notice?.remove(); notice = undefined; }, { signal: gone.signal });
  for (const name of ["popstate", "hashchange"]) window.addEventListener(name, moved, { signal: gone.signal });
  (window as any).navigation?.addEventListener("currententrychange", () => queueMicrotask(moved), { signal: gone.signal });

  // ---- what was sent -----------------------------------------------------------------------------------------------------------------------------
  let sent = "", forget: ReturnType<typeof setTimeout> | undefined;
  function report(input: HTMLInputElement) {
    if (!fields.some(field => field.input === input)) return;
    const within = scope(input), mine = fields.filter(field => scope(field.input) === within && field.input.value);
    const password = (mine.find(field => field.kind === "new") ?? mine.find(field => field.kind === "password"))?.input.value ?? "";
    const username = mine.find(field => field.kind === "username")?.input.value ?? "";
    if (!password && !username || password.length > 16384 || username.length > 4096) return;
    const key = `${username}\n${password}`;
    if (key === sent) return;
    sent = key; clearTimeout(forget); forget = setTimeout(() => { sent = ""; }, 2000);
    void send({ type: "submitted", username, password });
  }
  function submitted(event: Event) {
    if (!event.isTrusted) return;
    const form = event.composedPath()[0];
    const first = fields.find(field => field.input.form === form); if (first) report(first.input);
  }
  /** Pages that send with a script have no submit: Enter in a field or a press on a button beside it counts. */
  function entered(event: KeyboardEvent) { const node = event.composedPath()[0] as HTMLInputElement; if (event.isTrusted && fieldOf(node)) report(node); }
  window.addEventListener("submit", submitted, listening);
  window.addEventListener("click", event => {
    if (!event.isTrusted || ours(event)) return;
    const button = (event.composedPath()[0] as Element).closest?.("button, input[type=submit], [role=button]") as HTMLButtonElement | null;
    if (!button || button.type === "reset") return;
    // A button that shows or hides what was typed sends nothing.
    if (button.hasAttribute("aria-pressed") || SHOWS.test(plain(`${button.textContent ?? ""} ${["aria-label", "title", "id", "name"].map(name => attribute(button, name)).join(" ")}`))) return;
    const field = fields.find(item => item.input.value && item.kind !== "code" && (button.form && item.input.form === button.form || scope(item.input).contains(button)));
    if (field) report(field.input);
  }, listening);

  // ---- what the worker says ----------------------------------------------------------------------------------------------------------------------
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  /** Writes a value as typing does: through the input's own setter, with input and change. The form is never sent. */
  function write(input: HTMLInputElement, value: string) {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
    const overlay = overlays.get(input); if (overlay) { overlay.filled = true; position(overlay); }
  }
  function fill(message: { token: string; username?: string; password?: string; generated?: string; code?: string }): boolean {
    scan();
    const wanted: Kind = message.code !== undefined ? "code" : message.generated !== undefined ? "new" : "password";
    const from = message.token ? list?.token === message.token ? fieldOf(list.field.input) : undefined
      : fields.find(field => field.kind === wanted) ?? (wanted === "password" ? fields.find(field => field.kind === "username") : undefined);
    if (!from || !usable(from.input) || from.kind !== wanted && !(wanted === "password" && from.kind === "username")) return false;
    const within = scope(from.input), mine = fields.filter(field => scope(field.input) === within && usable(field.input));
    let done = false;
    const put = (field: Found, value: string | undefined) => {
      // The previous input event can replace a field or move it to another form.
      if (!value || !candidate(field.input) || scope(field.input) !== within || field.input.ownerDocument !== from.input.ownerDocument) return;
      if (done && !split(field.input) && !find(scanned).some(item => item.input === field.input && item.kind === field.kind)) return;
      write(field.input, value); done = true;
    };
    if (message.code !== undefined) {
      const field = from;
      if (split(field.input)) {
        const boxes = [...within.querySelectorAll("input")].filter(item => split(item) && candidate(item) && scope(item) === within);
        boxes.forEach((input, at) => put({ input, kind: "code" }, message.code![at]));
      } else put(field, message.code);
    } else if (message.generated !== undefined) for (const field of mine) { if (field.kind === "new") put(field, message.generated); }
    else {
      const username = from.kind === "username" ? from : mine.find(field => field.kind === "username"), password = from.kind === "password" ? from : mine.find(field => field.kind === "password");
      if (username) put(username, message.username);
      if (password) put(password, message.password);
    }
    return done;
  }

  type Notice = { host: HTMLElement; shadow: HTMLElement; frame: HTMLIFrameElement; token: string; width: number; height: number; remove(): void };
  let notice: Notice | undefined;
  function placeNotice() {
    if (!notice) return;
    for (const part of [notice.shadow, notice.frame]) style(part, { top: "12px", right: "12px", width: `${Math.min(notice.width, innerWidth - 24)}px`, height: `${notice.height || 1}px` });
  }
  function showNotice(token: string) {
    if (window !== top || notice?.token === token && notice.host.isConnected) return;
    notice?.remove();
    const { host, root } = layer(), shadow = document.createElement("div"), frame = document.createElement("iframe");
    style(shadow, { position: "fixed", "border-radius": "20px", "box-shadow": "0 16px 48px rgba(0,0,0,0.66)", "pointer-events": "none" });
    style(frame, { position: "fixed", border: "0", padding: "0", margin: "0", background: "transparent", "color-scheme": "dark", "pointer-events": "auto" });
    frame.title = "Vault"; frame.src = `${chrome.runtime.getURL("notice.html")}#${token}`;
    root.append(shadow, frame);
    notice = { host, shadow, frame, token, width: 360, height: 0, remove: () => host.remove() };
    placeNotice();
  }

  chrome.runtime.onMessage.addListener((message: any, sender: any, answer: (value: unknown) => void) => {
    // Only the worker speaks here: a content script or a page of another extension has a tab or another id.
    if (gone.signal.aborted || sender.id !== chrome.runtime.id || sender.tab) return false;
    if (message.type === "fill") answer({ filled: fill(message) });
    else if (message.type === "size" && list?.token === message.token) { list!.height = message.height; list!.active = message.active; placeList(); move(); }
    else if (message.type === "dismiss" && list?.token === message.token) closeList(false);
    else if (message.type === "notice") showNotice(message.token);
    else if (message.type === "notice-size" && notice?.token === message.token) { notice!.width = message.width; notice!.height = message.height; style(notice!.shadow, { "border-radius": message.height <= 48 ? "16px" : "20px" }); placeNotice(); }
    else if (message.type === "notice-close" && notice?.token === message.token) { notice!.remove(); notice = undefined; }
    else if (message.type === "where" && window === top) void send({ type: "here" });
    return false;
  });

  const rest = (stored: { paused?: string[] }) => { paused = !!stored.paused?.includes(location.hostname); if (paused) { closeList(true); } scan(); };
  chrome.storage.onChanged.addListener((changes: any, area: string) => { if (area === "local" && changes.paused && !gone.signal.aborted) rest({ paused: changes.paused.newValue }); });
  void chrome.storage.local.get({ paused: [] }).then(rest, () => {});
})();
