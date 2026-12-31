import { join } from "node:path";
import fs from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readCapped, atomicJson } from "../../client/src/files.ts";
import { privateFile } from "../../client/src/private.ts";
import { isReason } from "../../client/src/prompts.ts";
import { appIdPattern } from "../../client/src/paths.ts";
import { agentName, browserName, isBrowserId } from "../../client/src/agents.ts";
import type { AppIdentity, AppView, Kind, Permission } from "../../client/src/types.ts";
import { object, text, ServiceError } from "./errors.ts";
const all: Kind[] = ["login", "card", "doc", "note", "key", "custom", "env"];
const trusted = new Set(["horizon", "nova", "nebula", "lyra", "hivem1nd", "vault-cli", "vault-app"]);
const cosmicCallers = new Set(["nebula", "nova", "horizon", "lyra", "hivem1nd"]);
export const cosmicCaller = (app: AppIdentity) => app.kind === "cosmic" && cosmicCallers.has(app.id);
export const manages = (app: AppIdentity) => app.id === "vault-cli" || app.id === "vault-app";
export const blocked = (app: AppIdentity) => /^lyra-/.test(app.id);
// The Cosmic apps that may read an API key the person shared with them, one approval per key.
const keyReaderIds = new Set(["lyra", "hivem1nd"]);
export const keyReader = (app: AppIdentity) => app.kind === "cosmic" && keyReaderIds.has(app.id);
// An agent never receives values: once allowed, it can only propose runs that a person approves.
export const isAgent = (app: AppIdentity) => app.kind === "agent";
/** The Vault extension in a browser: it reads and saves website logins and nothing else (see BROWSER_ROUTES). */
export const isBrowser = (app: AppIdentity) => app.kind === "app" && isBrowserId(app.id);
export const hashToken = (value: string) => createHash("sha256").update(value).digest("hex");
export function matches(input: string, expected: string) {
  const a = Buffer.from(hashToken(input), "hex"), b = Buffer.from(expected, "hex"); return b.length === a.length && timingSafeEqual(a, b);
}
export function bootstrapKey(home: string) {
  const filename = join(home, "secrets", "bootstrap.key");
  try { fs.writeFileSync(filename, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  privateFile(filename); if (fs.statSync(filename).size !== 43) throw new ServiceError("unavailable", 500);
  const key = fs.readFileSync(filename, "utf8"); if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new ServiceError("unavailable", 500); return hashToken(key);
}
type RecordApp = { app: AppView; tokenHash: string };
export class Apps {
  rows: RecordApp[] = []; filename: string; private writing: Promise<unknown> = Promise.resolve();
  constructor(home: string) { this.filename = join(home, "secrets", "apps.json"); }
  async load() {
    let value;
    try { value = JSON.parse(await readCapped(this.filename, 512 * 1024)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw new ServiceError("unavailable", 500); }
    if (!Array.isArray(value) || value.length > 100) throw new ServiceError("unavailable", 500);
    let migrated = false;
    // A `browser-` id this version does not know, from a newer one or from before those ids were kept, is left out: it never stops Vault. The app asks again.
    const strange = (row: any) => typeof row?.app?.id === "string" && row.app.id.startsWith("browser-") && !(isBrowserId(row.app.id) && row.app.kind === "app");
    if (value.some(strange)) { value = value.filter((row: any) => !strange(row)); migrated = true; }
    for (const row of value) {
      object(row, "app,tokenHash"); object(row.app, Object.hasOwn(row.app ?? {}, "permissions") ? "id,kind,kinds,name,permissions,status" : "id,kind,kinds,name,status");
      // Older Lyra registrations were blocked ordinary apps; their existing status still needs to be respected.
      if (row.app.id === "lyra" && row.app.kind === "app" && ["pending", "revoked"].includes(row.app.status)) row.app.kind = "cosmic";
      // A legacy ordinary row keeps its token and status. Grants the narrow policy cannot honor are dropped. An agent row is not promoted.
      if (row.app.id === "hivem1nd" && row.app.kind === "app") { row.app.kind = "cosmic"; row.app.permissions = []; migrated = true; }
      // Older versions accepted direction marks. Show the id instead of letting a name rearrange a card.
      if (typeof row.app.name === "string" && !isReason(row.app.name)) { row.app.name = row.app.id; migrated = true; }
      row.app.name = identity({ id: row.app.id, name: row.app.name, kind: row.app.kind }).name;
      if (!/^[a-f0-9]{64}$/.test(row.tokenHash) || !["granted", "pending", "revoked"].includes(row.app.status)) throw new ServiceError("unavailable", 500);
      row.app.kinds = kinds(row.app); if (blocked(row.app) && row.app.status === "granted") throw new ServiceError("unavailable", 500);
      // Rows written before permissions existed have none.
      const permissions = isBrowser(row.app) ? [] : row.app.permissions ?? [];
      if (!Array.isArray(permissions) || permissions.length > 4096 || permissions.some(item => !permissionAllowed(row.app, item)) || new Set(permissions).size !== permissions.length || permissions.length && (blocked(row.app) || isAgent(row.app))) throw new ServiceError("unavailable", 500);
      row.app.permissions = permissions;
    }
    if (new Set(value.map(row => row.app.id)).size !== value.length) throw new ServiceError("unavailable", 500);
    if (migrated) await atomicJson(this.filename, value);
    this.rows = value;
  }
  /** Every write of apps.json runs here, one at a time, and reads the rows when it starts, so two writes never replace each other's change. */
  private exclusive<T>(run: () => Promise<T>): Promise<T> { const next = this.writing.catch(() => undefined).then(run); this.writing = next; return next; }
  // A permission lent by "everything" must disappear even if the process dies before it can write again.
  private loans = new Map<string, Set<Permission>>();
  lending?: () => boolean;
  endLoans() { this.loans.clear(); }
  private view(app: AppView) {
    const extra = this.loans.get(app.id);
    return extra && this.lending?.() ? { ...app, permissions: [...new Set([...app.permissions, ...extra])] } : app;
  }
  list() { return this.rows.map(row => ({ ...row.app, kinds: [...row.app.kinds], permissions: [...this.view(row.app).permissions] })); }
  erasePermissions() { return this.exclusive(async () => {
    const rows = this.rows.map(row => ({ ...row, app: { ...row.app, permissions: [], status: trusted.has(row.app.id) ? row.app.status : "revoked" as const } }));
    await atomicJson(this.filename, rows); this.rows = rows;
    return rows.filter(row => !trusted.has(row.app.id)).map(row => row.app.id);
  }); }
  byToken(token: string) { const app = this.rows.find(row => matches(token, row.tokenHash))?.app; return app && this.view(app); }
  async register(value: unknown) { return this.exclusive(async () => {
    const app = identity(value), previous = this.rows.find(row => row.app.id === app.id);
    if (previous && previous.app.kind !== app.kind) throw new ServiceError("invalid");
    if (!previous && this.rows.length >= 100) throw new ServiceError("limited", 429);
    const token = randomBytes(32).toString("base64url");
    const next: RecordApp = { app: { ...app, status: previous?.app.status ?? (trusted.has(app.id) && !blocked(app) ? "granted" : "pending"), kinds: kinds(app), permissions: previous?.app.permissions ?? [] }, tokenHash: hashToken(token) };
    const rows = previous ? this.rows.map(row => row === previous ? next : row) : [...this.rows, next];
    await atomicJson(this.filename, rows); this.rows = rows;
    return { app: next.app, token };
  }); }
  async setStatus(id: string, status: "granted" | "revoked", pendingOnly = false) { return this.exclusive(async () => {
    const row = this.rows.find(row => row.app.id === id); if (!row) throw new ServiceError("not_found", 404);
    // Recheck inside the write queue so an earlier revocation always wins over a card.
    if (pendingOnly && row.app.status !== "pending") throw new ServiceError("not_pending", 409);
    if (status === "granted" && blocked(row.app)) throw new ServiceError("forbidden", 403);
    const app = { ...row.app, status, permissions: status === "revoked" ? [] : row.app.permissions }, rows = this.rows.map(current => current === row ? { ...row, app } : current);
    await atomicJson(this.filename, rows); this.rows = rows; if (status === "revoked") this.loans.delete(id); return app;
  }); }
  // Recorded only after the person's proof; provider key permissions belong only to the key readers.
  async grant(id: string, permission: Permission, temporary?: () => boolean) { return this.exclusive(async () => {
    const row = this.rows.find(row => row.app.id === id); if (!row) throw new ServiceError("not_found", 404);
    if (blocked(row.app) || isAgent(row.app) || row.app.status !== "granted" || !permissionAllowed(row.app, permission)) throw new ServiceError("forbidden", 403);
    if (row.app.permissions.includes(permission)) return row.app;
    if (temporary && !temporary()) throw new ServiceError("locked", 423);
    if (this.view(row.app).permissions.length >= 4096) throw new ServiceError("limited", 429);
    if (temporary) {
      const loans = this.loans.get(id) ?? new Set<Permission>(); this.loans.set(id, loans.add(permission));
      return this.view(row.app);
    }
    const app = { ...row.app, permissions: [...row.app.permissions, permission] }, rows = this.rows.map(current => current === row ? { ...row, app } : current);
    await atomicJson(this.filename, rows); this.rows = rows; return app;
  }); }
  async revoke(id: string, permission: Permission) { return this.exclusive(async () => {
    const row = this.rows.find(row => row.app.id === id);
    this.loans.get(id)?.delete(permission);
    if (!row?.app.permissions.includes(permission)) return row?.app;
    const app = { ...row.app, permissions: row.app.permissions.filter(value => value !== permission) }, rows = this.rows.map(current => current === row ? { ...row, app } : current);
    await atomicJson(this.filename, rows); this.rows = rows; return app;
  }); }
}
const permissionAllowed = (app: AppIdentity, permission: unknown) => typeof permission === "string" && (permission === "import" ? !keyReaderIds.has(app.id) && !isBrowser(app) : keyReaderIds.has(app.id) && /^key:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(permission));
function kinds(app: AppIdentity): Kind[] { return blocked(app) || isAgent(app) || app.id === "lyra" || app.id === "hivem1nd" ? [] : app.id === "horizon" || isBrowser(app) ? ["login"] : app.id === "nova" ? ["env"] : manages(app) ? [...all, "apikey", "ssh", "signing"] : [...all]; }
// Held by policy, never by request, so no app can ask to keep Vault unlocked.
export const holds = (app: string) => app === "horizon";
export function identity(value: unknown): AppIdentity {
  const v = object(value, "id,kind,name"), id = text(v.id, 40), name = text(v.name, 120), kind = text(v.kind, 6);
  if (!appIdPattern.test(id) || !isReason(name) || !["cosmic", "app", "agent"].includes(kind) || (kind === "cosmic") !== trusted.has(id)) throw new ServiceError("invalid");
  // The `browser-` ids are kept for the browsers Vault knows, so no other program can register one that looks like a browser.
  const browser = isBrowserId(id); if (id.startsWith("browser-") && !browser || browser && kind !== "app") throw new ServiceError("invalid");
  // An agent or a browser is shown by the name its id has, never by the one it sends, so an allowed one cannot appear on a card as another.
  return { id, name: kind === "agent" ? agentName(id) : browser ? browserName(id) : name, kind: kind as AppIdentity["kind"] };
}
