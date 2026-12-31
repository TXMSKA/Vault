// A stand-in for the browser and for `vault browser-host`, for the worker's units. The sites are judged by core's own rules. Every value is made up.
import { randomUUID } from "node:crypto";
import { siteMatch } from "../../core/src/site.ts";

export const ID = "extension-under-test";
const event = () => { const run = []; return { addListener: fn => run.push(fn), fire: (...args) => run.map(fn => fn(...args)) }; };

export function fakeHost(options = {}) {
  const host = { state: "ready", language: "en", entries: [], asked: [], connects: 0, ports: [], undo: new Map(), missing: false, ...options };
  host.add = (title, website, values = {}) => {
    const entry = { id: randomUUID(), version: 1, title, website, username: "ana@example.com", password: `made-up-${randomUUID()}`, hasCode: false, ...values };
    host.entries.push(entry); return entry;
  };
  const row = entry => ({ id: entry.id, version: entry.version, title: entry.title, username: entry.username, website: entry.website, hasCode: entry.hasCode, ...entry.picture ? { picture: true } : {} });
  const match = (entry, url) => siteMatch(entry.website, url);
  const refused = (entry, request) => !request.other && !["same", "under"].includes(match(entry, request.url)) ? { error: "other_site", site: new URL(entry.website.includes("://") ? entry.website : `https://${entry.website}`).hostname } : undefined;
  host.answer = request => {
    const { op } = request, entry = host.entries.find(item => item.id === request.entry);
    if (op === "hello") return { state: host.state, language: host.language, version: "1.0.0" };
    if (op === "connect") { host.state = "ready"; return {}; }
    if (op === "unlock") { host.state = "ready"; return {}; }
    if (op === "lock") { host.state = "locked"; return {}; }
    if (host.state !== "ready") return { error: host.state === "locked" ? "locked" : host.state === "ask" ? "pending" : host.state };
    if (op === "logins") return { here: request.url ? host.entries.filter(item => match(item, request.url) !== "other").map(item => ({ ...row(item), match: match(item, request.url) })) : [], all: host.entries.map(row) };
    if (op === "pictures") return { pictures: Object.fromEntries(request.ids.map(id => [id, `image:${id}`])) };
    if (op === "fill") return refused(entry, request) ?? { username: entry.username, password: entry.password };
    if (op === "code") return refused(entry, request) ?? { code: "482913", left: 18 };
    if (op === "check") {
      const found = host.entries.find(item => ["same", "under"].includes(match(item, request.url)) && item.username === request.username);
      return { check: !found ? "new" : found.password === request.password ? "same" : { changed: { entry: found.id, version: found.version, title: found.title } } };
    }
    if (op === "save") { const made = host.add(request.title || new URL(request.url).hostname, request.url, { username: request.username, password: request.password }); const undo = randomUUID(); host.undo.set(undo, () => host.entries.splice(host.entries.indexOf(made), 1)); return { entry: made.id, version: 1, undo }; }
    if (op === "update") { const before = entry.password, undo = randomUUID(); entry.password = request.password; entry.version++; host.undo.set(undo, () => { entry.password = before; }); return { entry: entry.id, version: entry.version, undo }; }
    if (op === "undo") { const run = host.undo.get(request.undo); if (!run) return { error: "not_found" }; run(); host.undo.delete(request.undo); return {}; }
    if (op === "open") return {};
    if (op === "reveal") return { value: entry[request.field] };
    if (op === "copy" || op === "copy-made") return { copied: true, ms: 60000 };
    return { error: "invalid" };
  };
  return host;
}

export function fakeBrowser(host) {
  const stored = {}, sent = [], broadcasts = [], created = [], documents = new Map();
  const runtime = {
    id: ID, lastError: undefined, onMessage: event(), getURL: path => `chrome-extension://dynamic/${path}`, openOptionsPage: async () => {},
    sendMessage: async message => { broadcasts.push(message); },
    connectNative: () => {
      host.connects++;
      const port = { closed: false, onMessage: event(), onDisconnect: event(), disconnect: () => { port.closed = true; } };
      port.drop = why => { runtime.lastError = { message: why }; port.closed = true; port.onDisconnect.fire(); runtime.lastError = undefined; };
      port.postMessage = message => {
        host.asked.push(message);
        if (host.missing) return queueMicrotask(() => port.drop("Specified native messaging host not found."));
        if (host.silent) return queueMicrotask(() => port.drop("Native host has exited."));
        queueMicrotask(() => { if (!port.closed) port.onMessage.fire({ id: message.id, ...host.answer(message) }); });
      };
      host.ports.push(port); return port;
    },
  };
  const api = {
    runtime, i18n: { getUILanguage: () => "en-US" },
    storage: { local: { get: async defaults => ({ ...defaults, ...structuredClone(stored) }), set: async values => { Object.assign(stored, structuredClone(values)); } } },
    tabs: {
      onUpdated: event(), onRemoved: event(), create: async tab => { created.push(tab); },
      sendMessage: async (tabId, message, to) => {
        sent.push({ tabId, message, to });
        const document = documents.get(to?.documentId ?? `${tabId}:${to?.frameId ?? 0}`);
        return document?.(message);
      },
    },
    windows: { create: async window => { created.push(window); } },
  };
  let documentNumber = 0;
  /** A message as the browser delivers it: who sends is the browser's word, never the message's. */
  const deliver = (message, sender) => new Promise(done => {
    const taken = runtime.onMessage.fire(message, sender, done);
    if (!taken.includes(true)) done(undefined);
  });
  /** A content script in a frame of a tab. */
  const content = (url, { tabId = 1, frameId = 0 } = {}) => {
    const documentId = `doc-${++documentNumber}`, received = [];
    const sender = { id: ID, url, origin: new URL(url).origin, frameId, documentId, tab: { id: tabId } };
    const frame = { documentId, received, sender, send: message => deliver(message, sender) };
    const take = message => { received.push(message); if (message.type === "where") queueMicrotask(() => frame.send({ type: "here" })); return message.type === "fill" ? { filled: true } : undefined; };
    documents.set(documentId, take); if (frameId === 0) documents.set(`${tabId}:0`, take);
    return frame;
  };
  /** One of the extension's own pages. */
  const page = (name, { tabId } = {}) => {
    const sender = { id: ID, url: `chrome-extension://${ID}/${name}.html`, documentId: `page-${++documentNumber}`, ...tabId === undefined ? {} : { tab: { id: tabId }, frameId: 5 } };
    return { sender, send: message => deliver(message, sender) };
  };
  return { api, stored, sent, broadcasts, created, content, page, deliver };
}
