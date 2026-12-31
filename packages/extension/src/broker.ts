/**
 * Everything the worker does, with the browser's API handed in. It is the only one that speaks to the host. A value goes to one place: the document that has
 * the field, by its documentId, and only after one of the extension's own pages asked for that fill. Nothing here is stored but hosts and generator options.
 */
import { HostError, hostPort } from "./host.ts";
import type { State } from "./host.ts";
import { accept, who } from "./messages.ts";
import type { Field, Message, Who } from "./messages.ts";

export const RELEASES = "https://github.com/TXMSKA/Vault/releases/latest";
/** A submitted form is judged when the next page has loaded, or after this long when the page does not leave. */
export const SETTLE_MS = 2500;
const LOAD_MS = 15000, STEP_MS = 5 * 60 * 1000, NOTICE_MS = 3 * 60 * 1000, WHERE_MS = 700, TOKENS = 200;

export function browserOf(nav: { userAgentData?: { brands?: { brand: string }[] }; brave?: unknown; userAgent?: string }): string {
  const brands = (nav.userAgentData?.brands ?? []).map(item => item.brand).join(" ");
  if (nav.brave || /Brave/.test(brands)) return "brave";
  if (/Microsoft Edge/.test(brands)) return "edge";
  if (/Opera/.test(brands) || / OPR\//.test(nav.userAgent ?? "")) return "opera";
  if (/Vivaldi/.test(brands) || /Vivaldi/.test(nav.userAgent ?? "")) return "vivaldi";
  return /Google Chrome/.test(brands) ? "chrome" : "chromium";
}

type Content = Extract<Who, { kind: "content" }>;
type OwnPage = Extract<Who, { kind: "page" }>;
type Context = { tabId: number; frameId: number; documentId: string; url: string; field: Field; list?: string };
type Pending = { username: string; password: string; url: string; timer?: ReturnType<typeof setTimeout> };
type Notice = { saving?: boolean; token: string; kind: "new" | "changed" | "locked" | "saved"; url: string; username: string; password: string; entry?: string; version?: number; title?: string; undo?: string; updated?: boolean; page?: string; timer?: ReturnType<typeof setTimeout> };
type Lists = { paused: string[]; never: string[] };

const hostname = (url: string) => { try { return new URL(url).hostname; } catch { return ""; } };
export const siteName = (url: string) => hostname(url).replace(/^www\./, "");
const refuse = (code: string): never => { throw new HostError(code); };

export function start(api: any, nav: Parameters<typeof browserOf>[0]) {
  const tokens = new Map<string, Context>(), pendings = new Map<number, Pending>(), steps = new Map<number, { username: string; origin: string; at: number }>();
  const notices = new Map<number, Notice>(), wheres = new Map<number, (from: Content | undefined) => void>();
  const broadcast = (message: object) => { void Promise.resolve(api.runtime.sendMessage(message)).catch(() => {}); };
  const tell = async (tabId: number, message: object, to: { frameId: number } | { documentId: string }): Promise<any> => api.tabs.sendMessage(tabId, message, to).catch(() => undefined);
  const host = hostPort({
    connect: name => api.runtime.connectNative(name), lastError: () => api.runtime.lastError?.message,
    browser: async () => browserOf(nav), changed: (state: State) => {
      if (state !== "ready") {
        for (const tabId of notices.keys()) drop(tabId);
      }
      broadcast({ type: "state", state });
    },
  });
  const language = () => host.language ?? (String(api.i18n.getUILanguage()).toLowerCase().startsWith("es") ? "es" : "en");
  const lists = async (): Promise<Lists> => api.storage.local.get({ paused: [], never: [] });
  const info = () => ({ state: host.state, language: language(), browser: browserOf(nav) });

  /** A request that raises a card waits for the person, with the port held open. */
  async function card(op: "connect" | "unlock") {
    const key = crypto.randomUUID(); host.hold(key);
    try { await host.call(op, {}, 0); } finally { host.release(key); }
    return { state: await host.look() };
  }
  /** The address of the page of a tab, as the browser gives it: the content script of its top frame is asked to say something, and who said it is read. */
  function where(tabId: number): Promise<Content | undefined> {
    return new Promise(done => {
      wheres.get(tabId)?.(undefined);
      const timer = setTimeout(() => { wheres.delete(tabId); done(undefined); }, WHERE_MS);
      wheres.set(tabId, from => { clearTimeout(timer); wheres.delete(tabId); done(from); });
      void tell(tabId, { type: "where" }, { frameId: 0 });
    });
  }
  const code = (entry: string, url: string, other?: boolean) => host.call("code", { entry, url, ...other ? { other } : {} });

  // A form that was sent.
  async function record(from: Content, message: Message) {
    const step = steps.get(from.tabId);
    // The first of two steps has a name and no password: it is remembered for the second, on the same site.
    if (!message.password) { if (message.username) steps.set(from.tabId, { username: message.username, origin: from.origin, at: Date.now() }); return; }
    steps.delete(from.tabId);
    const username = message.username || (step && step.origin === from.origin && Date.now() - step.at < STEP_MS ? step.username : "");
    clearTimeout(pendings.get(from.tabId)?.timer);
    pendings.set(from.tabId, { username, password: message.password, url: from.url, timer: setTimeout(() => { void settle(from.tabId); }, SETTLE_MS) });
  }
  /** What the sent form means for the vault: nothing, a new login or a new password for one. */
  async function judge(notice: Notice): Promise<boolean> {
    let { username } = notice;
    if (!username) {
      const names = [...new Set((await host.call("logins", { url: notice.url })).here.filter((row: any) => row.match !== "related").map((row: any) => row.username))];
      if (names.length === 1) username = names[0] as string;
    }
    const { check } = await host.call("check", { url: notice.url, username, password: notice.password });
    if (check === "same") return false;
    notice.username = username;
    if (check === "new") notice.kind = "new"; else Object.assign(notice, { kind: "changed", entry: check.changed.entry, version: check.changed.version, title: check.changed.title });
    return true;
  }
  async function settle(tabId: number) {
    const pending = pendings.get(tabId); if (!pending) return;
    clearTimeout(pending.timer); pending.timer = undefined;
    try {
      const at = hostname(pending.url), { never, paused } = await lists();
      if (never.includes(at) || paused.includes(at) || pendings.get(tabId) !== pending) return;
      const state = await host.look(); if (state !== "ready" && state !== "locked") return;
      const notice: Notice = { token: crypto.randomUUID(), kind: "locked", url: pending.url, username: pending.username, password: pending.password };
      if (state === "ready" && !await judge(notice)) return;
      if (host.state !== state) return;
      if (pendings.get(tabId) !== pending) return;
      drop(tabId);
      notices.set(tabId, notice); host.hold(`notice:${tabId}`);
      notice.timer = setTimeout(() => drop(tabId), NOTICE_MS);
      await tell(tabId, { type: "notice", token: notice.token }, { frameId: 0 });
    } catch { /* Nothing to offer: the person can add it from the popup. */ }
    finally { if (pendings.get(tabId) === pending) pendings.delete(tabId); }
  }
  function drop(tabId: number) {
    const notice = notices.get(tabId); if (!notice) return;
    clearTimeout(notice.timer); notices.delete(tabId); host.release(`notice:${tabId}`);
    void tell(tabId, { type: "notice-close", token: notice.token }, { frameId: 0 });
  }
  async function keep(tabId: number, notice: Notice, message: Message) {
    if (typeof message.username === "string" && message.username !== notice.username) notice.username = message.username;
    // A card can be closed or replaced while the app is waiting for an unlock.
    const current = () => { if (notices.get(tabId) !== notice) refuse("stale"); };
    const locked = notice.kind === "locked";
    if (locked) { await card("unlock"); current(); }
    if (locked || typeof message.username === "string") {
      const offer = await judge(notice); current();
      if (!offer) { drop(tabId); return { done: "same" }; }
    }
    if (message.edit && notice.kind === "changed") { await host.call("open", { entry: notice.entry }); current(); drop(tabId); return { done: "opened" }; }
    const updated = notice.kind === "changed";
    const saved = updated
      ? await host.call("update", { entry: notice.entry, version: notice.version, password: notice.password })
      : await host.call("save", { title: "", username: notice.username, password: notice.password, url: notice.url });
    current();
    clearTimeout(notice.timer);
    Object.assign(notice, { kind: "saved", updated, undo: saved.undo, entry: saved.entry, password: "" });
    notice.timer = setTimeout(() => drop(tabId), NOTICE_MS);
    if (message.edit) { await host.call("open", { entry: saved.entry }); current(); drop(tabId); return { done: "opened" }; }
    return { done: updated ? "updated" : "saved" };
  }

  async function content(from: Content, message: Message): Promise<object | void> {
    switch (message.type) {
      case "focus": {
        if ((await lists()).paused.includes(hostname(from.url))) return { off: true };
        for (const [token, context] of tokens) if (context.documentId === from.documentId || tokens.size >= TOKENS) tokens.delete(token);
        const token = crypto.randomUUID();
        tokens.set(token, { tabId: from.tabId, frameId: from.frameId, documentId: from.documentId, url: from.url, field: message.field });
        return { token, locked: host.state === "locked" };
      }
      case "key": if (tokens.get(message.token)?.documentId === from.documentId) broadcast({ type: "key", token: message.token, key: message.key }); return;
      case "submitted": await record(from, message); return;
      case "closed": if (message.token && tokens.get(message.token)?.documentId === from.documentId) tokens.delete(message.token); return;
      case "here": if (from.frameId === 0) wheres.get(from.tabId)?.(from); return;
    }
  }

  /** The list's context, for the one document that first showed it. A page that loads the list again, or guesses at one, gets nothing. */
  function context(from: OwnPage, token: string): Context {
    const found = tokens.get(token);
    if (!found || found.tabId !== from.tabId || !from.documentId || found.list !== undefined && found.list !== from.documentId) return refuse("stale");
    found.list = from.documentId; return found;
  }
  function held(from: OwnPage, token: string): [number, Notice] {
    const notice = from.tabId === undefined ? undefined : notices.get(from.tabId);
    if (!notice || notice.token !== token || !from.documentId || notice.page !== undefined && notice.page !== from.documentId) return refuse("stale");
    notice.page = from.documentId; return [from.tabId!, notice];
  }
  const deliver = async (to: { tabId: number; documentId: string }, message: object) => (await tell(to.tabId, message, { documentId: to.documentId }))?.filled ? { filled: true } : refuse("no_field");

  async function page(from: OwnPage, message: Message): Promise<object | void> {
    switch (message.type) {
      case "list": {
        const found = context(from, message.token), state = await host.look();
        const rows = state === "ready" ? await host.call("logins", { url: found.url }) : { here: [], all: [] };
        context(from, message.token);
        return { ...info(), state, field: found.field, site: siteName(found.url), here: rows.here, all: rows.all };
      }
      case "size": { const found = context(from, message.token); await tell(found.tabId, { type: "size", token: message.token, height: message.height, active: message.active }, { documentId: found.documentId }); return; }
      case "dismiss": { const found = context(from, message.token); tokens.delete(message.token); await tell(found.tabId, { type: "dismiss", token: message.token }, { documentId: found.documentId }); return; }
      case "fill": {
        const found = context(from, message.token);
        // A saved password never goes into a field that asks for a new one.
        if (found.field === "new") return refuse("invalid");
        const fields = { entry: message.entry, url: found.url, ...message.other ? { other: true } : {} };
        const values = found.field === "code" ? { code: (await code(message.entry, found.url, message.other)).code } : await host.call("fill", fields);
        // The field may have closed or moved to a new list during the host call.
        context(from, message.token);
        return deliver(found, { type: "fill", token: message.token, ...found.field === "code" ? values : { username: values.username, password: values.password } });
      }
      case "use": {
        const found = context(from, message.token); if (found.field !== "new") return refuse("invalid");
        return deliver(found, { type: "fill", token: message.token, generated: message.password });
      }
      case "add": { context(from, message.token); await api.windows.create({ url: api.runtime.getURL(`popup.html#add=${from.tabId}`), type: "popup", width: 376, height: 600 }); return; }
      case "alive": {
        // A restarted worker has no record of old frames. Close them so a fresh press can open a new list.
        if (from.tabId === undefined || !message.token) return;
        if (from.page === "list" && !tokens.has(message.token)) {
          await api.tabs.sendMessage(from.tabId, { type: "dismiss", token: message.token }).catch(() => {});
        }
        if (from.page === "notice" && notices.get(from.tabId)?.token !== message.token) {
          await tell(from.tabId, { type: "notice-close", token: message.token }, { frameId: 0 });
        }
        return;
      }
      case "state": await host.look(); return info();
      case "connect": return card("connect");
      case "unlock": return card("unlock");
      case "lock": await host.call("lock"); return { state: "locked" };
      case "open": await host.call("open", message.entry ? { entry: message.entry } : {}); return;
      case "download": await api.tabs.create({ url: RELEASES }); return;
      case "options": await api.runtime.openOptionsPage(); return;
      case "pictures": return { pictures: await host.pictures(message.ids) };
      case "code": {
        const found = from.page === "list" ? context(from, message.token) : undefined, url = found ? found.url : message.url;
        const answer = await code(message.entry, url, from.page === "popup" && message.other);
        return { code: answer.code, left: answer.left };
      }
      case "site": {
        const at = await where(message.tab);
        return at ? { documentId: at.documentId, url: at.url, host: hostname(at.url), paused: (await lists()).paused.includes(hostname(at.url)) } : {};
      }
      case "logins": { const rows = await host.call("logins", message.url ? { url: message.url } : {}); return { here: rows.here, all: rows.all }; }
      case "reveal": return { value: (await host.call("reveal", { entry: message.entry, field: message.field })).value };
      case "copy": { const answer = await host.call("copy", { entry: message.entry, field: message.field }, 80000); return { ms: answer.ms }; }
      case "copy-made": { const answer = await host.call("copy-made", { text: message.text }, 80000); return { ms: answer.ms }; }
      case "visit": {
        let url: URL; try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(message.url) ? message.url : `https://${message.url}`); } catch { return refuse("invalid"); }
        if (url.protocol !== "https:" && url.protocol !== "http:") return refuse("invalid");
        await api.tabs.create({ url: url.href }); return;
      }
      case "complete": {
        const at = await where(message.tab); if (!at || at.documentId !== message.documentId) return refuse("no_field");
        const values = await host.call("fill", { entry: message.entry, url: at.url, ...message.other ? { other: true } : {} });
        return deliver(at, { type: "fill", token: "", username: values.username, password: values.password });
      }
      case "suggest": { const at = await where(message.tab); if (!at || at.documentId !== message.documentId) return refuse("no_field"); return deliver(at, { type: "fill", token: "", generated: message.password }); }
      case "save": { const answer = await host.call("save", { title: message.title, username: message.username, password: message.password, url: message.url }); return { entry: answer.entry }; }
      case "notice": { const [, notice] = held(from, message.token); return { ...info(), view: notice.kind, updated: notice.updated, site: siteName(notice.url), username: notice.username, title: notice.title }; }
      case "notice-size": { const [tabId] = held(from, message.token); await tell(tabId, { type: "notice-size", token: message.token, height: message.height, width: message.width }, { frameId: 0 }); return; }
      case "notice-reveal": { const [, notice] = held(from, message.token); return { password: notice.password }; }
      case "notice-save": {
        const [tabId, notice] = held(from, message.token);
        if (notice.kind === "saved") return refuse("invalid");
        if (notice.saving) return refuse("busy");
        notice.saving = true;
        try { return await keep(tabId, notice, message); } finally { notice.saving = false; }
      }
      case "notice-never": {
        const [tabId, notice] = held(from, message.token), at = hostname(notice.url), { never } = await lists();
        if (!never.includes(at)) await api.storage.local.set({ never: [...never, at] });
        if (notices.get(tabId) === notice) drop(tabId); return;
      }
      case "notice-undo": { const [tabId, notice] = held(from, message.token); if (!notice.undo) return refuse("not_found"); await host.call("undo", { undo: notice.undo }); if (notices.get(tabId) === notice) drop(tabId); return { done: "undone" }; }
      case "notice-close": { const [tabId] = held(from, message.token); drop(tabId); return; }
    }
  }

  api.runtime.onMessage.addListener((message: unknown, sender: any, answer: (value: unknown) => void) => {
    const from = who(sender, api.runtime.id);
    if (!from || !accept(from, message)) return false;
    (from.kind === "content" ? content(from, message) : page(from, message)).then(
      result => answer({ ...result }),
      error => answer({ error: error instanceof HostError ? error.code : "failed", ...error instanceof HostError && error.site !== undefined ? { site: error.site } : {}, ...info() }));
    return true;
  });
  api.tabs.onUpdated.addListener((tabId: number, change: { status?: string }) => {
    const pending = pendings.get(tabId), notice = notices.get(tabId);
    if (pending?.timer && change.status === "loading") { clearTimeout(pending.timer); pending.timer = setTimeout(() => { void settle(tabId); }, LOAD_MS); }
    if (change.status !== "complete") return;
    if (pending?.timer) { clearTimeout(pending.timer); pending.timer = setTimeout(() => { void settle(tabId); }, 300); }
    // The notice goes on showing on the page the person was taken to.
    else if (notice && notice.kind !== "saved") { notice.page = undefined; void tell(tabId, { type: "notice", token: notice.token }, { frameId: 0 }); }
  });
  api.tabs.onRemoved.addListener((tabId: number) => {
    wheres.get(tabId)?.(undefined);
    clearTimeout(pendings.get(tabId)?.timer); pendings.delete(tabId); steps.delete(tabId); drop(tabId);
    for (const [token, found] of tokens) if (found.tabId === tabId) tokens.delete(token);
  });
  return { host };
}
