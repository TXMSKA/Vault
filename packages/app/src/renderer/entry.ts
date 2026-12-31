import type { EntryView, FieldView, SshHost } from "../shared/api.js";
import { copyTarget } from "./copy-target.ts";
import { copyButton } from "./copied.ts";
import { house } from "./house-words.ts";
import { openCodeQr } from "./qr-dialog.ts";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import type { IconName } from "./icons.ts";
import { fieldTitle, hasSite, isSite, knownFields, ordered } from "./kinds.ts";
import { button, field, iconButton, reason } from "./parts.ts";
import { protectSelectionCopy } from "./selection-copy.ts";
import { codeGroups, dayOf, visible } from "./text.ts";
import { cardNumber, expiryOf } from "./card-format.ts";
import { tile } from "./tile.ts";
import { openMenu } from "./menu.ts";
import { confirm, dialogBox } from "./overlays.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";
export type EntryHooks = {
  edit(): void;
  pin(pinned: boolean): void;
  toast(text: string, glyph?: IconName): void;
  /** A call failed; the code says why. */
  failed(code: string): void;
  /** The entry changed here (an app was stopped): read it again. */
  changed(): void;
};
export type EntryPane = { root: HTMLElement; sshStatus(busy: boolean, own: string | null): void; dispose(): void };
const DOTS = "•".repeat(14);
/** How an app that may read a Key is named on the open entry; an app not listed is named by its id. */
const appNames: Record<string, string> = { lyra: "Lyra", hivem1nd: "ONEM1ND" };
type Row = { label: string; part?: string; secret: boolean; text?: string; mono?: boolean; site?: boolean; short?: boolean; own?: boolean; shape?: (value: string) => string };
/**
 * An open entry, as the board draws it: its head with Pin and Edit, its fields in one bordered group, and a line about the clipboard. A secret field
 * shows dots until the person reveals it, which fetches the value for that one field; copying never shows it. A login's one-time code is asked for as
 * a code and shown with the seconds it has left. Nothing here keeps a value once the pane is replaced.
 */
export function entryPane({ t, state }: Context, entry: EntryView, hooks: EntryHooks): EntryPane {
  let disposed = false, timer: number | undefined;
  const words = house(state.language);
  const copy = async (label: string, part: string, own?: boolean) => {
    const result = await bridge.entryCopy({ id: entry.id, part });
    if (result.ok) hooks.toast(t.copied(label, own)); else hooks.failed(result.code);
  };
  // A button's copy says it in the button itself; only a failure takes a notice.
  const copyWith = async (work: () => Promise<{ ok: true } | { ok: false; code: string }>) => { const result = await work(); if (!result.ok) hooks.failed(result.code); return result.ok; };
  let closeQr: (() => void) | undefined;
  // One value is shown at a time: showing another hides the one before.
  let hideShown: (() => void) | undefined;
  const rowFor = (spec: Row): HTMLElement => {
    let shown: string | undefined;
    const value = h("div", { class: "value" }), actions: HTMLElement[] = [];
    let copyLast: HTMLElement | undefined;
    const paint = () => {
      value.textContent = shown !== undefined ? spec.shape?.(shown) ?? shown : spec.secret ? DOTS : spec.shape?.(spec.text ?? "") ?? spec.text ?? "";
      value.className = `value${spec.mono || spec.secret ? " mono" : ""}`;
      if (spec.secret && shown !== undefined) value.setAttribute("data-protected", ""); else value.removeAttribute("data-protected");
      // A web address is drawn on one line and cut, so its title holds the whole address.
      if (spec.site && !spec.secret) value.title = spec.text ?? "";
    };
    if (spec.part) {
      const part = spec.part;
      copyLast = copyButton({ key: `${entry.id}|${part}`, label: t.copyField(spec.label, spec.own), className: "ib", words, run: () => copyWith(() => bridge.entryCopy({ id: entry.id, part })) });
    }
    if (spec.secret && spec.part) {
      const set = (next: string | undefined) => {
        shown = next; const on = shown !== undefined;
        eye.replaceChildren(icon(on ? "eyeOff" : "eye", 16)); eye.setAttribute("aria-label", on ? t.hide : t.reveal); eye.title = on ? t.hide : t.reveal; eye.setAttribute("aria-pressed", String(on)); row.classList.toggle("shown", on); paint();
      };
      const hide = () => { set(undefined); if (hideShown === hide) hideShown = undefined; };
      const part = spec.part, eye = iconButton("eye", t.reveal, async () => {
        if (shown !== undefined) { hide(); return; }
        const result = await bridge.entryReveal({ id: entry.id, part }); if (disposed) return; if (!result.ok) { hooks.failed(result.code); return; }
        if (hideShown !== hide) hideShown?.();
        set(result.value); hideShown = hide;
      });
      eye.setAttribute("aria-pressed", "false"); actions.push(eye);
    }
    if (spec.site) actions.push(iconButton("externalLink", t.openWebsite, async () => { const result = await bridge.entryOpenSite({ id: entry.id }); if (!result.ok) hooks.failed(result.code); }));
    // Copy is the last of a row's buttons, at its edge.
    if (copyLast) actions.push(copyLast);
    paint();
    if (!spec.secret && !spec.site && spec.text) value.title = value.textContent ?? "";
    // A value under 8 characters carries a warning after its name; the window only knows that it is short, never the value.
    const flag = spec.short ? h("span", { class: "short-mark", role: "img", "aria-label": t.shortMark, title: t.shortMark }, icon("triangleAlert", 12)) : null;
    // A row's buttons stay at its right edge, always in sight.
    for (const action of actions) action.classList.add("seg");
    const row = div(`frow${spec.site ? " site" : ""}`, div("fcopy", h("span", { class: `label${flag ? " flagged" : ""}` }, spec.label, flag), value), ...actions);
    if (spec.part) { const part = spec.part; copyTarget(row, t.copyField(spec.label, spec.own), () => copy(spec.label, part, spec.own)); }
    return row;
  };
  const fieldRow = (field: FieldView, mono = false): Row => ({ label: fieldTitle(t, entry, field), part: `f:${field.id}`, secret: field.secret, text: field.value ?? "", mono: mono || field.id === entry.main, site: isSite(entry.kind, field), short: field.short, own: !knownFields(entry.kind, entry.main).includes(field.id), shape: entry.kind === "card" ? cardShape(field.id) : undefined });
  // A card's number is shown in its groups and its expiry as MM/YY; a value written another way is shown as it is. Copying always gives the stored value.
  function cardShape(id: string) { return id === "number" ? (value: string) => /^[\d\s-]+$/.test(value) ? cardNumber(value) : value : id === "expiry" ? (value: string) => expiryOf(value) ?? value : undefined; }
  const rows: HTMLElement[] = [];
  const shownFields = ordered(entry).filter(field => field.filled && !(entry.kind === "signing" && field.id === "history"));
  let userRow: HTMLElement | undefined;
  for (const field of shownFields) {
    const spec = fieldRow(field, entry.kind === "env" || entry.kind === "signing" || entry.kind === "ssh" && field.id !== "type");
    // A signing key's public key shows as one line of base64; copying gives the stored PEM that programs pin.
    if (entry.kind === "signing" && field.id === "publicKey") spec.shape = value => value.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
    const row = rowFor(spec);
    if (entry.kind === "ssh" && field.id === "publicKey") row.classList.add("public-key");
    if (field.id === "username") userRow = row;
    rows.push(row);
    if (entry.kind === "key" && field.id === entry.main && entry.totp) rows.push(codeRow());
  }
  if (entry.kind === "ssh" && entry.totp) rows.push(codeRow());
  // A login's passkeys sit under its username, as the day each was made and the passkey mark; with more than one, each names its account. Edit takes one away.
  if (entry.passkeys.length) {
    const many = entry.passkeys.length > 1, language = view.state().language;
    const marks = entry.passkeys.map(passkey => div("frow passkey", div("fcopy", h("span", { class: "label" }, t.passkeyLabel),
      h("div", { class: "value", title: visible(passkey.site) }, `${many ? `${visible(passkey.user)} · ` : ""}${t.passkeyCreated(dayOf(passkey.created, language))}`)), h("span", { class: "pk-mark", "aria-hidden": "true" }, icon("passkey", 18))));
    rows.splice(userRow ? rows.indexOf(userRow) + 1 : 0, 0, ...marks);
  }
  if (entry.kind === "key" && entry.totp && !shownFields.some(field => field.id === entry.main)) rows.unshift(codeRow());
  for (const file of entry.files) rows.push(div("frow file", icon(file.type === "application/zip" ? "fileArchive" : "fileText", 18), div("fcopy", h("span", { class: "value" }, file.name)), h("span", { class: "dim" }, t.kb(file.size)), iconButton("download", t.downloadFile(file.name), async () => {
    const result = await bridge.entryDownload({ id: entry.id, file: file.id }); if (disposed) return;
    if (result.ok) hooks.toast(t.fileSaved); else if (result.code !== "cancelled") hooks.failed(result.code);
  })));
  // A note stands in a card of its own, under the fields.
  const note = entry.note.filled ? rowFor({ label: entry.kind === "note" ? t.fieldLabel("text") : t.noteLabel, part: "note", secret: true }) : null;
  function codeRow(): HTMLElement {
    let code: string | undefined, expires = 0, retryAt = 0, bad = false, fetching = false;
    const hidden = `${"•".repeat(3)} ${"•".repeat(3)}`;
    const value = h("div", { class: "value mono accent" }, hidden), seconds = h("span", { class: "seconds" }, "");
    const SVG = "http://www.w3.org/2000/svg", ring = document.createElementNS(SVG, "svg");
    ring.setAttribute("viewBox", "0 0 36 36"); ring.setAttribute("aria-hidden", "true"); const circle = (className: string) => { const node = document.createElementNS(SVG, "circle"); for (const [name, value] of Object.entries({ class: className, cx: "18", cy: "18", r: "16", pathLength: "30" })) node.setAttribute(name, value); ring.append(node); return node; };
    circle("track"); const arc = circle("arc");
    const left = (secondsLeft: number) => { arc.setAttribute("stroke-dasharray", `${Math.max(0, secondsLeft)} 30`); };
    seconds.setAttribute("aria-label", t.secondsAria);
    const paint = () => {
      if (bad) { value.className = "value"; value.textContent = t.codeInvalid; seconds.textContent = ""; left(0); return; }
      value.className = "value mono accent";
      if (code) { const rest = Math.max(0, Math.ceil((expires - Date.now()) / 1000)); value.textContent = codeGroups(code); seconds.textContent = t.secondsLeft(rest); left(rest); }
      else { value.textContent = hidden; seconds.textContent = ""; left(0); }
    };
    const fetchCode = async () => {
      fetching = true; const result = await bridge.entryCode({ id: entry.id }); fetching = false;
      if (disposed) return;
      // Only a key that cannot be read is final; any other failure (a busy service, a locked vault) clears the code and asks again in 5 seconds.
      if (result.ok) { code = result.code; expires = Date.now() + result.remaining * 1000; bad = false; }
      else { code = undefined; bad = result.code === "invalid_code_key"; retryAt = Date.now() + 5000; }
      paint();
    };
    void fetchCode();
    // Once a second the seconds go down; at zero the next code is asked for, and after a failure it is asked for again once the wait is over.
    timer ??= window.setInterval(() => {
      if (code) { paint(); if (!fetching && Date.now() >= expires) void fetchCode(); }
      else if (!bad && !fetching && Date.now() >= retryAt) void fetchCode();
    }, 1000);
    value.setAttribute("data-protected", "");
    const label = t.oneTimeCode;
    const qr = iconButton("qrCode", words.codeQr, () => { closeQr?.(); void openCodeQr({ t, state }, entry, qr, hooks.failed, () => disposed).then(close => { closeQr = close; }); });
    const copyIt = copyButton({ key: `${entry.id}|row|code`, label: t.copyField(label), className: "ib", words, run: () => copyWith(() => bridge.entryCopyCode({ id: entry.id })) });
    qr.classList.add("seg"); copyIt.classList.add("seg");
    return copyTarget(div("frow code-row", div("fcopy", h("span", { class: "label" }, label), value), h("span", { class: "v-ring" }, ring, seconds), qr, copyIt), t.copyField(label), async () => {
      const result = await bridge.entryCopyCode({ id: entry.id });
      if (result.ok) hooks.toast(t.copied(label)); else hooks.failed(result.code);
    });
  }
  // Pin and Edit are their icons alone at every size, square buttons of one height: the name is the accessible name and the tooltip; Pin's pressed state says whether the entry is pinned.
  const pin = h("button", { class: `small square${entry.favorite ? " on" : ""}`, type: "button", "aria-label": t.pin, title: t.pin, "aria-pressed": String(entry.favorite), onclick: () => hooks.pin(!entry.favorite) }, icon("star", 14));
  const edit = h("button", { class: "small square", type: "button", "aria-label": t.edit, title: t.edit, onclick: () => hooks.edit() }, icon("pencil", 14));
  /**
   * The servers that use an SSH key and the apps that may read an entry share one bordered table. With both, its bar holds two tabs; with one, its title. Each row is
   * a name over a line, and Revoke, in red, shows while the pointer or the keyboard is on the row. Add is an icon on the servers' bar; the apps' footer says when a change applies.
   */
  const access = h("section", { class: "sigs access", hidden: true });
  type AccessRow = { glyph: IconName; name: string; line: string; revoke: () => void };
  let appRows: AccessRow[] = [], hostRows: AccessRow[] = [], addHost: HTMLElement | null = null, tab: "hosts" | "apps" = "hosts", chosen = false;
  function paintAccess() {
    const both = hostRows.length > 0 && appRows.length > 0;
    if (!hostRows.length && !appRows.length) { access.hidden = true; access.replaceChildren(); return; }
    // The servers come first unless a tab was picked: a list that arrives later never moves the table to its own tab.
    if (!both) tab = hostRows.length ? "hosts" : "apps"; else if (!chosen) tab = "hosts";
    access.hidden = false;
    const showing = tab === "hosts" ? hostRows : appRows, title = (key: "hosts" | "apps") => key === "hosts" ? t.sshHosts : t.appsTitle;
    const count = (key: "hosts" | "apps") => h("span", { class: "badge" }, String(key === "hosts" ? hostRows.length : appRows.length));
    let bar: HTMLElement;
    if (both) {
      const tabs = (["hosts", "apps"] as const).map(key => h("button", { class: "tab", type: "button", role: "tab", "aria-selected": String(key === tab), tabindex: key === tab ? "0" : "-1", onclick: () => { if (tab !== key) { tab = key; chosen = true; paintAccess(); access.querySelector<HTMLElement>(".tab[aria-selected=\"true\"]")?.focus(); } } }, title(key), count(key)));
      const list = div("tabs", ...tabs); list.setAttribute("role", "tablist");
      list.addEventListener("keydown", event => { if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return; event.preventDefault(); tab = tab === "hosts" ? "apps" : "hosts"; chosen = true; paintAccess(); access.querySelector<HTMLElement>(".tab[aria-selected=\"true\"]")?.focus(); });
      bar = div("sigtop tabbed", list);
    } else bar = div("sigtop", h("span", { class: "ttl" }, title(tab), count(tab)));
    if (tab === "hosts" && addHost) bar.append(addHost);
    const rows = showing.map(row => div("sigrow", div("appicon", icon(row.glyph, 18)), div("sigtext", h("strong", { class: "strong", title: row.name }, row.name), h("span", { class: "line", title: row.line }, row.line)),
      h("button", { class: "revoke", type: "button", "aria-label": tab === "hosts" ? words.removeHostFrom(row.name) : t.revokeFrom(row.name), onclick: row.revoke }, tab === "hosts" ? words.removeHost : t.revoke)));
    // The servers alone stand as a card under their heading; the button that adds one is among the entry's actions.
    access.classList.toggle("v-hosts", !both && tab === "hosts");
    access.setAttribute("aria-label", title(tab));
    access.replaceChildren(bar, ...rows, ...tab === "apps" ? [div("sigfoot note", icon("info", 16), h("span", {}, t.keyInfo))] : []);
  }
  // A Key that has apps lists the ones that may read it and when each last did.
  async function paintApps() {
    const allowed = entry.apps, usage = allowed.length ? await bridge.keyUsage() : undefined; if (disposed) return;
    appRows = allowed.map(app => {
      const used = usage?.ok ? usage.usage.find(item => item.entry === entry.id && item.app === app) : undefined, name = appNames[app] ?? app;
      return { glyph: "wandSparkles", name, line: used ? t.lastRead(t.ago((Date.now() - Date.parse(used.lastRead)) / 60000)) : t.notReadYet,
        revoke: async () => { const result = await bridge.keyRevoke({ app, entry: entry.id }); if (result.ok) hooks.changed(); else hooks.failed(result.code); } };
    });
    paintAccess();
  }
  if (entry.apps.length) void paintApps();
  // An SSH key reaches a server through the agent. While another program is the standard SSH agent, a yellow banner says the key is used on no server yet, and Add
  // offers the servers of the SSH config and a new one; Vault then points that server at its own agent. Once used, the servers are listed, each with Remove.
  let busy = state.sshBusy, own = state.sshOwn, hosts: SshHost[] = [], useServer: HTMLButtonElement | undefined;
  const agent = entry.kind === "ssh" ? div("sshagent") : null;
  const add = (anchor: HTMLElement) => {
    const free = hosts.filter(host => !host.here);
    openMenu(anchor, [
      // A server is its name over its address, each cut on one line, so a long one never pushes the other.
      ...free.map(host => ({ label: host.name, glyph: "server" as IconName, className: "hostitem", content: div("copy", h("span", { class: "name", title: host.name }, host.name), h("span", { class: "hint", title: host.address }, host.address)), run: () => { void use(host); } })),
      ...(free.length ? ["rule" as const] : []),
      { label: t.sshNewHost, glyph: "plus" as IconName, run: () => { newHost(); } },
    ], { width: 280, align: "right", label: t.sshAddTo });
  };
  async function use(host: SshHost) {
    if (!await confirm(t, { title: t.sshUseTitle(host.name), body: t.sshUseBody(host.name), yes: t.sshUse })) return;
    const result = await bridge.sshHostUse({ id: entry.id, host: host.name }); if (disposed) return;
    if (result.ok) { hooks.toast(t.sshUsed(host.name)); void paintAgent(); } else hooks.failed(result.code);
  }
  // A new server: its name for ssh, its address and the user, written to the SSH config with this key.
  function newHost() {
    const name = field({ t, name: "host", label: t.sshHostName }), address = field({ t, name: "address", label: t.sshHostAddress, mono: true });
    const user = field({ t, name: "user", label: t.sshHostUser });
    const close = () => view.modal(undefined);
    const { root, dialog } = dialogBox({ title: t.sshNewHost, onescape: close, onsubmit: async () => {
      const input = { id: entry.id, host: name.input.value.trim(), address: address.input.value.trim(), user: user.input.value.trim() };
      if (!input.host) { name.error(t.sshHostMissing); return; }
      if (!input.address) { address.error(t.sshHostMissing); return; }
      const result = await bridge.sshHostAdd(input); if (disposed) return;
      if (result.ok) { close(); hooks.toast(t.sshUsed(input.host)); void paintAgent(); return; }
      // A wrong address or user is said under its own field; anything else under the name.
      const code = result.code, row = code === "ssh_address_invalid" ? address : code === "ssh_user_invalid" ? user : name;
      row.error(code.startsWith("ssh_") ? t.sshError(code) : reason(t, code));
    } }, [name.root, address.root, user.root], [button(t.cancel, { onclick: close }), button(t.sshAdd, { primary: true, type: "submit" })]);
    view.modal(root); queueMicrotask(() => name.input.focus()); void dialog;
  }
  async function drop(host: SshHost) {
    const result = await bridge.sshHostDrop({ id: entry.id, host: host.name }); if (disposed) return;
    if (result.ok) void paintAgent(); else hooks.failed(result.code);
  }
  /** Each drawing takes the servers from a read that can end after a newer one has started; only the newest drawing is shown. */
  let drawing = 0;
  async function paintAgent() {
    if (!agent) return;
    const mine = ++drawing;
    const result = busy && own ? await bridge.sshHosts({ id: entry.id }) : undefined; if (disposed || mine !== drawing) return;
    hosts = result?.ok ? result.hosts : [];
    const used = hosts.filter(host => host.here);
    hostRows = []; addHost = null;
    if (useServer) useServer.hidden = !(busy && own);
    if (!busy) { agent.replaceChildren(); agent.hidden = true; paintAccess(); return; }
    agent.hidden = false;
    if (!own) { paintAccess(); agent.replaceChildren(div("alert warn", icon("triangleAlert", 18), h("span", { class: "grow", role: "alert" }, t.sshBusy))); return; }
    if (!used.length) {
      paintAccess();
      const more = button(t.sshAdd, { primary: true, onclick: () => add(more) });
      agent.replaceChildren(div("alert warn", icon("triangleAlert", 18), div("grow wcopy", h("span", { class: "strong", role: "alert" }, t.sshNoHost), h("span", { class: "line" }, t.sshNoHostWhy)), more));
      return;
    }
    const more: HTMLElement = h("button", { class: "small square", type: "button", "aria-label": t.sshAdd, title: t.sshAdd, onclick: () => add(more) }, icon("plus", 14));
    agent.replaceChildren(); agent.hidden = true; addHost = more;
    hostRows = used.map(host => ({ glyph: "server", name: host.name, line: host.address, revoke: () => { void drop(host); } }));
    paintAccess();
  }
  const signatures = entry.kind === "signing" ? signatureTable(entry.fields.find(field => field.id === "history")?.value ?? "") : null;
  const sshStatus = (nowBusy: boolean, nowOwn: string | null) => { busy = nowBusy; own = nowOwn; void paintAgent(); };
  if (agent) void paintAgent();
  /**
   * The signatures made with a signing key, newest first, in one bordered table: a bar with the count and, past five, a search; the rows, each the label the
   * program gave, who asked and when; and, when more than five match, a footer with the rows per page and the pages. It stays inside the entry.
   */
  function signatureTable(stored: string): HTMLElement | null {
    let all: [string, string, string][] = [];
    try { const rows = JSON.parse(stored); if (Array.isArray(rows)) all = rows.filter(row => Array.isArray(row) && row.length === 3 && row.every(item => typeof item === "string")); } catch { all = []; }
    // A key that has signed nothing yet shows no table: the first signature draws the entry again.
    if (!all.length) return null;
    const SIZES = [5, 10, 25, 50, 100] as const;
    let size: number = SIZES[0], page = 0, query = "";
    const badge = h("span", { class: "badge" }, String(all.length)), top = div("sigtop", h("span", { class: "ttl" }, t.signatures, badge));
    const body = div("sigrows"), foot = div("sigfoot"), root = h("section", { class: "sigs", "aria-label": t.signatures }, top, body, foot);
    const search = all.length > SIZES[0] ? field({ name: "signatures", placeholder: t.signSearch, label: undefined, glyph: "search", t }) : undefined;
    if (search) { search.root.classList.add("search"); search.input.setAttribute("aria-label", t.signSearch); top.append(search.root); search.input.addEventListener("input", () => { query = search.input.value.trim().toLowerCase(); page = 0; paint(); }); }
    const when = (iso: string) => { const text = t.ago((Date.now() - Date.parse(iso)) / 60000); return text.charAt(0).toLowerCase() + text.slice(1); };
    function paint() {
      const found = query ? all.filter(([label, caller]) => label.toLowerCase().includes(query) || caller.toLowerCase().includes(query)) : all;
      const pages = Math.max(1, Math.ceil(found.length / size)); page = Math.min(page, pages - 1);
      const start = page * size, shown = found.slice(start, start + size);
      body.replaceChildren(...!found.length ? [h("p", { class: "sigempty" }, t.signNoMatch)] : shown.map(([label, caller, iso]) =>
        div("sigrow", div("appicon", icon("fileText", 18)), div("sigtext", h("strong", { class: "strong selectable", title: label }, label), h("span", { class: "line" }, `${caller} · ${when(iso)}`)))));
      // Paging only helps past one page of the smallest size: five signatures or fewer show without it.
      foot.hidden = found.length <= SIZES[0];
      if (foot.hidden) { foot.replaceChildren(); return; }
      const sizer = h("button", { class: "select", type: "button", "aria-haspopup": "menu", "aria-label": `${t.signPerPage}: ${size}` }, String(size), icon("chevronDown", 14));
      sizer.addEventListener("click", () => openMenu(sizer, SIZES.map(value => ({ label: String(value), on: value === size, run: () => { size = value; page = 0; paint(); } })), { width: 120, choose: true, label: t.signPerPage }));
      const previous = h("button", { class: "small square", type: "button", "aria-label": t.signPrev, title: t.signPrev, disabled: page === 0, onclick: () => { page--; paint(); } }, icon("chevronLeft", 14));
      const next = h("button", { class: "small square", type: "button", "aria-label": t.signNext, title: t.signNext, disabled: page >= pages - 1, onclick: () => { page++; paint(); } }, icon("chevronRight", 14));
      foot.replaceChildren(h("span", { class: "count show" }, t.signShow), sizer, div("grow"),
        h("span", { class: "count range" }, `${start + 1}-${start + shown.length}`, h("span", { class: "of" }, t.signOf(found.length))), previous, next);
    }
    paint(); return root;
  }
  // What is done most with the entry, above its fields: the main copy first, in gold.
  const filled = (id: string) => entry.fields.some(field => field.id === id && field.filled);
  const acts: HTMLElement[] = [];
  const act = (id: string, label: string, glyph: IconName) => { if (filled(id)) acts.push(copyButton({ key: `${entry.id}|f:${id}`, label, glyph, text: true, className: acts.length ? "btn sec" : "btn primary", words, run: () => copyWith(() => bridge.entryCopy({ id: entry.id, part: `f:${id}` })) })); };
  const plainAct = (label: string, glyph: IconName, run: (button: HTMLButtonElement) => void) => {
    const control: HTMLButtonElement = button(label, { glyph, label, onclick: () => run(control) }); control.title = label; control.classList.add("sec"); return control;
  };
  if (entry.kind === "key") {
    act(entry.main, words.copyKey, "copy");
    act("username", words.copyUser, "userRound");
    if (hasSite(entry)) acts.push(plainAct(words.openSite, "externalLink", () => { void bridge.entryOpenSite({ id: entry.id }).then(result => { if (!result.ok) hooks.failed(result.code); }); }));
  } else if (entry.kind === "card") { act("number", words.copyNumber, "creditCard"); act("securityCode", words.copySecurityCode, "lock"); }
  else if (entry.kind === "ssh") act("publicKey", words.copyPublic, "copy");
  const actions = div("v-acts", ...acts);
  if (entry.kind === "ssh") { useServer = plainAct(words.useServer, "server", control => add(control)); useServer.hidden = !(busy && own); actions.append(useServer); }
  const root = div("entry",
    div("head", tile(entry, 48), div("titles", h("h1", { class: "h h20 selectable", title: entry.title }, entry.title), h("span", { class: "kind" }, t.kindName(entry.kind))), div("headtools", pin, edit)),
    actions.childElementCount ? actions : null,
    rows.length ? div("group", ...rows) : null,
    note ? div("group", note) : null,
    agent, access, signatures);
  const unprotect = protectSelectionCopy(document, root, async text => { const result = await bridge.entryCopySelection({ text }); if (disposed) return; if (result.ok) hooks.toast(t.copiedSelection); else hooks.failed(result.code); });
  return { root, sshStatus, dispose() { unprotect(); disposed = true; closeQr?.(); if (timer !== undefined) clearInterval(timer); timer = undefined; } };
}
