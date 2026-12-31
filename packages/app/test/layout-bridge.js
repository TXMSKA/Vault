// The bridge of the layout walk: made-up entries and answers, nothing kept and nothing leaving the page.
const q = new URLSearchParams(location.search), s = q.get("s") || "list", lang = q.get("l") || "es";
window.__errors = []; addEventListener("error", e => window.__errors.push(String(e.message))); addEventListener("unhandledrejection", e => window.__errors.push(String(e.reason?.stack || e.reason)));
document.addEventListener("securitypolicyviolation", e => window.__errors.push("CSP " + e.violatedDirective));
const settings = { idleMinutes: 5, lockWithLastApp: true, language: "es", theme: "dark", approveMinutes: 15, phoneMinutes: "computer", requestMinutes: 15, allowMinutes: 480, computers: [{ id: "c1", name: "Portátil", approveMinutes: 60, own: false }] };
const state = { phase: "ready", problem: null, created: !["welcome", "create", "key", "kept"].includes(s), unlocked: s !== "recovery", hello: s !== "recovery", helloAvailable: true, proofValid: false, settings, language: lang, theme: "dark", computer: "PC", version: "1.0.0 beta (build 8)", maximized: false, update: q.has("u") ? "1.0.0-beta.9" : null, passkeys: "enabled", listWidth: innerWidth >= 1200 ? 344 : innerWidth <= 640 ? 200 : 300, tour: false, closing: false, prompt: null, shortNotice: false, sshBusy: false, sshOwn: null, waiting: 0, batch: 0, requestWindow: false };
if (s === "ssh") { state.sshBusy = true; state.sshOwn = "vault"; }
// The card of an app never allowed, with the longest name its kind can show; `r` says which kind, `k` locks Vault.
if (s === "appcard") { const reads = q.get("r") || "browser"; state.prompt = { id: "p", kind: "app", app: reads === "browser" ? { id: "browser-chromium", name: "Chromium" } : { id: "gestor-de-proyectos-muy-largo", name: "Gestor de proyectos con un nombre muy largo" }, reads, expiresAt: new Date(Date.now() + 9e5).toISOString() }; state.waiting = 1; state.unlocked = !q.has("k"); }
if (q.has("a")) state.approveAll = { until: new Date(Date.now() + 36e5).toISOString() };
const sum = (id, kind, title, detail, fav, copy, icon = null, count = 1) => ({ id, kind, title, favorite: fav, version: 1, updatedAt: "2026-12-01T00:00:00Z", detail, count, search: title, icon, passkey: false, copy });
const entries = s === "empty" ? [] : [sum("1", "key", "Correo de trabajo", "ana@ejemplo.com", true, "password", "glyph:mail:#83aee6"), sum("2", "card", "Banco Atlas", "09/29", true, "number"), sum("3", "env", "tienda", "", false, "", null, 3), sum("4", "ssh", "Servidor de producción", "deploy", false, "publicKey"), sum("5", "note", "Wi-Fi de casa", "", false), sum("6", "key", "Pagos", "", false, "key"), sum("7", "key", "Panel del hosting", "ana.ruiz", false, "password"), sum("8", "signing", "Firma de versiones", "", false), sum("9", "key", "Compras con un nombre muy largo para cortar", "ana@ejemplo.com", false, "password")];
const f = (id, value, secret) => ({ id, name: id, secret, filled: true, short: false, value: secret ? null : value });
const base = (id, more) => ({ id, kind: "key", title: entries.find(e => e.id === id)?.title, favorite: id === "1" || id === "2", version: 1, updatedAt: "2026-12-01T00:00:00Z", fields: [], main: "password", apps: [], note: { filled: false }, totp: false, files: [], icon: entries.find(e => e.id === id)?.icon ?? null, passkeys: [], ...more });
const views = {
  1: base("1", { fields: [f("username", "ana@ejemplo.com", false), f("password", "", true), f("website", "https://correo.ejemplo.com", false)], note: { filled: true }, totp: true }),
  2: base("2", { kind: "card", fields: [f("holder", "Ana Ruiz", false), f("number", "", true), f("expiry", "09/29", false), f("securityCode", "", true)] }),
  3: base("3", { kind: "env", fields: [f("DATABASE_URL", "", true), f("API_TOKEN", "", true), f("DEBUG", "", true)] }),
  4: base("4", { kind: "ssh", main: "privateKey", fields: [f("privateKey", "", true), f("publicKey", "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJq8exampleexampleexample", false), f("fingerprint", "SHA256:agxXSKuxnjL3Em28bHu+YGg0sO1o33XQ", false)] }),
  6: base("6", { main: "key", fields: [f("key", "", true)], apps: ["lyra"] }),
};
const ok = (more = {}) => Promise.resolve({ ok: true, ...more });
const conflicts = s === "conflicts" ? [{ index: 0, kind: "login", title: "Correo de trabajo" }, { index: 1, kind: "login", title: "Pagos" }] : [];
const answers = {
  saveSettings: () => Promise.resolve({ ok: false, code: "proof_required" }),
  state: () => Promise.resolve(state), onState: listener => (window.__emit = change => listener(Object.assign(state, change)), () => {}), entries: () => ok({ entries }), entryOpen: ({ id }) => ok({ entry: views[id] ?? base(id, {}) }), entryCode: () => ok({ code: "482913", remaining: 18 }),
  entryCodeUri: () => ok({ uri: "otpauth://totp/Correo:ana?secret=JBSWY3DPEHPK3PXP&issuer=Correo" }), keyUsage: () => ok({ usage: [] }), sshHosts: () => ok({ hosts: [{ name: "produccion", address: "deploy@203.0.113.10", here: true }] }),
  accountStatus: () => ok({ account: { signedIn: false, sync: false, problem: null, storage: null, storageStale: false } }), localStatus: () => ok({ local: { state: "ready", path: "C:\\Users\\Ana\\Vault", isDefault: true, problem: null } }), syncConflicts: () => ok({ conflicts: [] }),
  remotePhones: () => ok({ phones: [{ id: "p1", name: "Teléfono de Ana", pairedAt: "2026-12-28T00:00:00Z", lastSeen: new Date(Date.now() - 1000).toISOString(), unlock: "on" }, { id: "p2", name: "Tablet", pairedAt: "2026-12-01T00:00:00Z", lastSeen: new Date(Date.now() - 864e5).toISOString(), unlock: "ready" }] }),
  apps: () => ok({ apps: [{ id: "lyra", name: "Lyra", status: "granted", kinds: ["login", "apikey"], kind: "agent" }, { id: "nova", name: "Notas", status: "pending", kinds: ["login"], kind: "app" }] }),
  approvalRules: () => ok({ rules: [{ id: "r1", app: { id: "lyra", name: "Lyra" }, kind: "run", title: "npm run build", detail: "Proyecto web", created: "2026-12-01T00:00:00Z" }] }), automaticApprovals: () => ok({ entries: [] }),
  create: () => ok({ recovery: "VZDH-HWYM-MZ2T-86WG-F6NM-PJTE" }),
  saveRecoverySheet: () => ok({ name: "Vault-recovery.txt" }),
  importChoose: () => ok({ name: "chrome-claves.csv" }), importPreview: () => ok({ preview: { session: "x", source: "chrome", detected: true, file: "chrome-claves.csv", columns: null, mapping: null, kinds: q.has("m") ? { login: 40, card: 2 } : { login: 42 }, fresh: 42, same: 6, files: 0, conflicts, unmapped: [], unmappedTotal: 0 } }),
  importDetail: () => ok({ existing: { title: "Correo de trabajo", lines: [{ id: "username", name: "username", value: "ana@ejemplo.com", secret: false, differs: false, empty: false }, { id: "password", name: "password", value: null, secret: true, differs: true, empty: false }], files: [] }, incoming: { title: "Correo de trabajo", lines: [{ id: "username", name: "username", value: "ana@ejemplo.com", secret: false, differs: false, empty: false }, { id: "password", name: "password", value: null, secret: true, differs: true, empty: false }], files: [] } }),
  remotePairStart: () => ok({ id: "z", link: "https://vault.txmska.com/#abcdefghijklmnop", code: "0673-S9DJ-03AW", computer: "PC", expiresAt: new Date(Date.now() + 292000).toISOString() }), remotePairWait: () => new Promise(() => {}),
  saveEntry: () => Promise.resolve({ ok: false, code: "conflict" }), entryCopy: () => s === "error" ? Promise.resolve({ ok: false, code: "unavailable" }) : ok(),
};
window.__calls = [];
window.vault = new Proxy({}, { get: (_, name) => (...args) => { window.__calls.push(name); return (answers[name] || (() => ok()))(...args); } });
if (s === "key") window.__setup = true;
