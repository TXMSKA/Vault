import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { lstat, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { id, VaultError, SYNC_BLOB_CAP, SYNC_CALL_MS, SYNC_FILE_LIMIT, SYNC_PACKAGE_CAP } from "vault-core";
import { readCapped } from "../../client/src/files.ts";
import { privateDirectoryAsync, privateFileAsync } from "../../client/src/private.ts";
import { object, ServiceError, text } from "./errors.ts";
import { limited } from "./sync.ts";
import type { SyncTransport } from "./sync.ts";
import type { EraseResult } from "../../client/src/types.ts";

export type QuantumAccount = { api: string; site: string; account: string; accountId?: string | null };
export type CopyBinding = { id: string; copyId: string; eraseRevision: string };
export type CopyStatus = { id: string; copyId: string | null; state: "empty" | "active" | "erasing" | "erased"; eraseRevision: string };
export type CopyErase = { target?: CopyStatus; intent?: { id: string; expiresAt: number; approveUrl: string }; ambiguous?: boolean };
export type CopyEraseOptions = {
  attempt: CopyErase;
  signal: AbortSignal;
  now: () => number;
  approval: (intent: NonNullable<CopyErase["intent"]>) => void;
};
export const eraseRevision = (value: unknown): string => {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,29})$/.test(value)) throw new VaultError("invalid");
  return value;
};
export const copyProblem = (value: unknown): value is "dataset_erased" | "copy_mismatch" | "app_upgrade_required" =>
  value === "dataset_erased" || value === "copy_mismatch" || value === "app_upgrade_required";
const sameCopy = (expected: CopyBinding, observed: CopyStatus) => expected.id === observed.id && expected.copyId === observed.copyId;
const revisionHeaders = (revision: string) => ({ "X-Cosmic-Erase-Revision": revision });
const matchCopy = (copyId: string | null) => ({ "If-Match": `"${copyId ?? "none"}"` });
const copyError = (error: unknown) => error instanceof ServiceError ? error.code : "";
function observedCopy(value: unknown, expected: string): CopyStatus {
  const v = object(value, "copyId,eraseRevision,id,state") as CopyStatus;
  if (v.id !== expected || !["empty", "active", "erasing", "erased"].includes(v.state) || (v.state === "empty") !== (v.copyId === null)) throw new VaultError("invalid");
  if (v.copyId !== null) id(v.copyId);
  eraseRevision(v.eraseRevision);
  return v;
}
type Credentials = { api: string; site: string; refreshToken: string | null; deviceId: string; account: string | null; accountId: string | null };
type Policy = { id: string; version: string; path: string; url: string };
type Bootstrap = { managedSync: boolean; missingPolicies: Policy[]; storage: { used: number; pool: number | null } };
type Reply = { status: number; headers: Headers; bytes: Buffer };
type Pending = { server: Server; timer: ReturnType<typeof setTimeout>; promise: Promise<{ account: string }>; done: (account: { account: string }) => void; fail: (error: ServiceError) => void; accepted: boolean };
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const opaque = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const accountId = (value: unknown): string => { const result = text(value, 255); if (!result || /[\x00-\x20\x7f]/.test(result)) throw new VaultError("invalid"); return result; };
const retryAfter = (headers: Headers) => { const value = headers.get("Retry-After"), seconds = value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value ? Math.max(0, (Date.parse(value) - Date.now()) / 1000) : 0; return Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : 0; };
function policies(value: unknown, site: string): Policy[] { if (!Array.isArray(value) || value.length > 64) throw new VaultError("invalid"); return value.map(row => { const v = object(row, "id,path,version"), path = text(v.path, 2048), policy = { id: text(v.id, 128), version: text(v.version, 128), path, url: `${site}${path}` }; if (!policy.id || !policy.version || !path.startsWith("/") || path.startsWith("//") || /[\\\x00-\x20\x7f]/.test(path)) throw new VaultError("invalid"); return policy; }); }
const json = (reply: Reply): Record<string, unknown> => { try { const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(reply.bytes)); if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(); return value as Record<string, unknown>; } catch { throw new VaultError("invalid"); } };

export function quantumUrl(value: unknown): string {
  try { const input = text(value, 2048), url = new URL(input); if (!input || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.protocol === "http:" && !["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error(); return url.href.replace(/\/+$/, ""); }
  catch { throw new ServiceError("invalid"); }
}
function failed(reply: Reply, site = ""): never {
  let code = "", fields: Record<string, unknown> = {}; try { const error = json(reply).error; if (error && typeof error === "object" && !Array.isArray(error)) { code = String((error as Record<string, unknown>).code); fields = (error as { fields: Record<string, unknown> }).fields ?? {}; } } catch {}
  const header = reply.headers.get("X-Cosmic-Sync-Error");
  if (header && (copyProblem(header) || ["copy_precondition_required", "dataset_erase_in_progress", "creation_confirmation_required", "erase_confirmation_required"].includes(header))) code = header;
  if (copyProblem(code) || ["copy_precondition_required", "creation_confirmation_required", "erase_confirmation_required", "cursor_expired"].includes(code)) throw new ServiceError(code, reply.status);
  if (reply.status === 409 && code === "dataset_erase_in_progress" && typeof fields.id === "string" && typeof fields.copyId === "string") {
    id(fields.id); id(fields.copyId);
    throw new ServiceError(code, 409, { id: fields.id, copyId: fields.copyId });
  }
  if (reply.status === 401) throw new ServiceError("sync_signin_required", 401);
  if (reply.status === 403 && code === "device_revoked") throw new ServiceError("sync_signin_required", 401);
  if (reply.status === 403 && code === "acceptance_required") throw Object.assign(new ServiceError("sync_acceptance_required", 403, { policies: JSON.stringify(policies(fields.policies, site)) }), { policies: policies(fields.policies, site) });
  if (reply.status === 403 && code === "sync_plan_required") throw new ServiceError("sync_plan_required", 403);
  if (code === "pool_exceeded") throw new ServiceError("sync_storage_full", 409);
  if (code === "writer_limit_exceeded" || reply.status === 413) throw new VaultError("limited");
  if (reply.status === 409 && code === "object_conflict") throw new VaultError("conflict");
  if (reply.status === 404) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  if (reply.status === 429) throw Object.assign(new ServiceError("sync_busy", 503), { retryAfter: retryAfter(reply.headers) });
  if (reply.status >= 500) throw Object.assign(new ServiceError("sync_unavailable", 503), { retryAfter: retryAfter(reply.headers) });
  throw new VaultError("invalid");
}

export class QuantumAuth {
  private home: string; private filename: string; private language: () => string; private credentials: Credentials | null = null; private access: string | null = null;
  private refreshing: Promise<void> | null = null; private revision = 0; private pending = new Map<string, Pending>(); private writing: Promise<void> = Promise.resolve();
  private snapshot: { at: number; value: Bootstrap } | null = null; private bootstrapping: Promise<Bootstrap> | null = null;
  private profileName: { revision: number; value: string | null } | null = null;
  private acceptanceBlock: { accountId: string | null; api: string; site: string; revision: number; ids: string[] } | null = null; private readers = new Set<AbortController>();
  private copySupport: "current" | "legacy" | null = null;
  constructor(home: string, language: () => string = () => "en") { this.home = resolve(home); this.filename = join(this.home, "secrets", "quantum.json"); this.language = language; }
  async load(): Promise<void> {
    try { await lstat(this.filename); } catch (error) { if (missing(error)) return; throw new ServiceError("sync_signin_required", 401); }
    try {
      await privateFileAsync(this.filename, this.home); const input = JSON.parse(await readCapped(this.filename, 8192)), v = object(input, Object.hasOwn(input, "accountId") ? "account,accountId,api,deviceId,refreshToken,site" : "account,api,deviceId,refreshToken,site");
      const api = quantumUrl(v.api), site = quantumUrl(v.site); id(v.deviceId); if (v.refreshToken !== null && !opaque(v.refreshToken) || v.account !== null && (!text(v.account, 320) || /[\x00-\x1f\x7f]/.test(v.account as string)) || (v.refreshToken === null) !== (v.account === null)) throw new Error();
      this.credentials = { api, site, deviceId: v.deviceId as string, refreshToken: v.refreshToken as string | null, account: v.account as string | null, accountId: v.accountId == null ? null : accountId(v.accountId) };
    } catch { throw new ServiceError("sync_signin_required", 401); }
  }
  identity(): { api: string; site: string; deviceId: string; account: string; accountId: string | null } { const c = this.credentials; if (!c?.refreshToken || !c.account) throw new ServiceError("sync_signin_required", 401); return { api: c.api, site: c.site, deviceId: c.deviceId, account: c.account, accountId: c.accountId }; }
  authRevision(): number { return this.revision; }
  displayName(): string | null { return this.profileName?.revision === this.revision ? this.profileName.value : null; }
  blocked() { return this.acceptanceBlock; }
  clearBlocked(): void { this.acceptanceBlock = null; }
  track(controller: AbortController): () => void { this.readers.add(controller); return () => { this.readers.delete(controller); }; }
  private async save(value: Credentials, revision = this.revision) {
    const pending = this.writing.catch(() => {}).then(async () => {
      if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401); await privateDirectoryAsync(join(this.home, "secrets"), this.home); const temporary = `${this.filename}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 }); await privateFileAsync(temporary, this.home); if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401); await rename(temporary, this.filename); if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401); }
      finally { await rm(temporary, { force: true }); }
    }); this.writing = pending; return pending;
  }
  async clear(deviceId?: string): Promise<void> {
    const previous = this.credentials; if (deviceId) id(deviceId); this.access = null; this.credentials = null; this.snapshot = null; this.stop(); await this.writing.catch(() => {}); await rm(this.filename, { force: true });
    if (deviceId && previous) { const next = { ...previous, deviceId, refreshToken: null, account: null, accountId: null }; await this.save(next); this.credentials = next; }
  }
  private async raw(api: string, path: string, init: RequestInit = {}, cap = SYNC_PACKAGE_CAP, signal: AbortSignal = AbortSignal.timeout(SYNC_CALL_MS)): Promise<Reply> {
    return limited(async live => {
      let response: Response; try { response = await fetch(`${api}${path}`, { ...init, redirect: "error", signal }); } catch { throw new ServiceError("sync_unavailable", 503); } live();
      // fetch undoes a compressed answer (a CDN or proxy in front of Quantum may gzip it) but keeps the compressed Content-Length, so the
      // length is only compared on an unencoded body. The cap below always counts the bytes actually read.
      const encoding = response.headers.get("content-encoding")?.trim().toLowerCase(), length = encoding && encoding !== "identity" ? null : response.headers.get("content-length");
      const ceiling = response.ok ? cap : 65536, reader = response.body?.getReader();
      try {
        if (length !== null && (!/^(0|[1-9][0-9]*)$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > ceiling)) throw new VaultError("limited");
        const parts: Uint8Array[] = []; let size = 0;
        if (reader) for (;;) { let next; try { next = await reader.read(); } catch { throw new ServiceError("sync_unavailable", 503); } live(); if (next.done) break; size += next.value.byteLength; if (size > ceiling) throw new VaultError("limited"); parts.push(next.value); }
        if (length !== null && Number(length) !== size) throw new VaultError("invalid"); return { status: response.status, headers: response.headers, bytes: Buffer.concat(parts, size) };
      } finally { if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); } }
    });
  }
  private token(reply: Reply): { accessToken: string; refreshToken: string; accountId: string } {
    const v = json(reply); if (!opaque(v.accessToken) || !opaque(v.refreshToken) || v.tokenType !== "Bearer" || !Number.isSafeInteger(v.expiresIn) || (v.expiresIn as number) < 1 || typeof v.deviceId !== "string" || !v.deviceId || v.deviceId.length > 128) throw new ServiceError("sync_signin_failed"); return { accessToken: v.accessToken as string, refreshToken: v.refreshToken as string, accountId: accountId(v.account_id) };
  }
  private async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.access = null;
    const pending = (async () => {
      const c = this.credentials, revision = this.revision; this.identity(); if (!c?.refreshToken) throw new ServiceError("sync_signin_required", 401);
      // A caller may stop waiting while Quantum is rotating the credential. Save the response under its own deadline.
      const reply = await this.raw(c.api, "/v1/oauth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grantType: "refresh_token", refreshToken: c.refreshToken, appId: "vault" }) }, 8192);
      if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401);
      if (reply.status === 400 || reply.status === 401 || reply.status === 403) { await this.clear(); throw new ServiceError("sync_signin_required", 401); }
      if (reply.status < 200 || reply.status >= 300) failed(reply, c.site); const tokens = this.token(reply); if (c.accountId && c.accountId !== tokens.accountId) { await this.clear(); throw new ServiceError("sync_signin_required", 401); } const next = { ...c, refreshToken: tokens.refreshToken, accountId: tokens.accountId };
      await this.save(next, revision); if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401); this.credentials = next;
      const me = await this.raw(c.api, "/v1/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } }, 65536);
      if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401);
      if (me.status < 200 || me.status >= 300) { if (me.status === 401 || me.status === 403) await this.clear(); failed(me, c.site); }
      const profile = json(me), email = text(profile.email, 320); if (accountId(profile.accountId) !== tokens.accountId) { await this.clear(); throw new ServiceError("sync_signin_required", 401); } if (!email || /[\x00-\x1f\x7f]/.test(email)) throw new VaultError("invalid");
      if (email !== next.account) { const updated = { ...next, account: email }; await this.save(updated, revision); if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401); this.credentials = updated; }
      this.access = tokens.accessToken;
    })(); this.refreshing = pending;
    try { await pending; } finally { if (this.refreshing === pending) this.refreshing = null; }
  }
  async request(api: string, path: string, init: RequestInit = {}, cap = SYNC_PACKAGE_CAP, feed = false, pace = false): Promise<Reply> {
    return limited(async live => {
      if (quantumUrl(api) !== this.identity().api || !path.startsWith("/v1/") || path.includes("\\")) throw new ServiceError("sync_signin_required", 401);
      const revision = this.revision, signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(SYNC_CALL_MS)]) : AbortSignal.timeout(SYNC_CALL_MS);
      if (signal.aborted) throw new ServiceError("sync_unavailable", 503);
      if (!this.access) await this.refresh();
      live(); let retried = false, delayed = false;
      for (;;) {
        if (signal.aborted) throw new ServiceError("sync_unavailable", 503);
        const access = this.access; if (!access || revision !== this.revision || api !== this.identity().api) throw new ServiceError("sync_signin_required", 401); const headers = new Headers(init.headers); headers.set("Authorization", `Bearer ${access}`);
        const reply = await this.raw(api, path, { ...init, headers }, cap, signal); live(); if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401);
        if (reply.status === 401 && !retried) { retried = true; if (!this.access || this.access === access) await this.refresh(); live(); continue; }
        // Quantum limits each account to 300 requests a minute across every app, and a vault with attachments reads many small objects: a wait that fits
        // the call's time is taken instead of failing the whole sync.
        // Acceptance polling records Retry-After itself. Consuming it here would let one wait skip the cadence.
        if (reply.status === 429 && !delayed && !feed && !pace && retryAfter(reply.headers) <= 20000) {
          delayed = true; await new Promise<void>(done => { const timer = setTimeout(done, retryAfter(reply.headers)); timer.unref(); }); live(); continue;
        }
        if (reply.status === 401) { await this.clear(); throw new ServiceError("sync_signin_required", 401); }
        if (reply.status === 403) { let error: { code?: unknown; fields?: { policies?: unknown } } | undefined; try { error = json(reply).error as typeof error; } catch {} if (error?.code === "device_revoked") { await this.clear(); throw new ServiceError("sync_signin_required", 401); } if (error?.code === "acceptance_required") { const site = this.identity().site, rows = policies(error.fields?.policies, site); if (rows.length) { const current = this.identity(); this.acceptanceBlock = { accountId: current.accountId, api: current.api, site, revision, ids: [...new Set(rows.map(row => row.id))] }; } if (this.snapshot) this.snapshot.value.missingPolicies = rows; } }
        if (reply.status < 200 || reply.status >= 300) failed(reply, this.identity().site); return reply;
      }
    });
  }
  async start(api: string, site: string, deviceId?: string): Promise<{ url: string; id: string }> {
    api = quantumUrl(api); site = quantumUrl(site); deviceId ??= this.credentials?.deviceId ?? randomUUID(); id(deviceId); this.stop(); this.pending.clear();
    this.copySupport = null;
    const revision = ++this.revision, next: Credentials = { api, site, deviceId, refreshToken: null, account: null, accountId: null }; this.access = null; this.snapshot = null; await this.save(next); this.credentials = next;
    const verifier = randomBytes(32).toString("base64url"), challenge = createHash("sha256").update(verifier).digest("base64url"), requestId = randomUUID(); let redirectUri = "";
    let done!: Pending["done"], fail!: Pending["fail"]; const promise = new Promise<{ account: string }>((resolve, reject) => { done = resolve; fail = reject; }); void promise.catch(() => {});
    const server = createServer((request, response) => {
      let url: URL; try { if (!request.url || request.url.length > 4096) throw new Error(); url = new URL(request.url, "http://127.0.0.1"); } catch { response.writeHead(400).end(); return; }
      const pending = this.pending.get(requestId); if (request.method !== "GET" || url.pathname !== "/callback") { response.writeHead(404).end(); return; }
      const codes = url.searchParams.getAll("code"); if (!pending || pending.accepted || codes.length !== 1 || !opaque(codes[0])) { response.writeHead(400).end(); return; }
      pending.accepted = true; clearTimeout(pending.timer); server.close();
      void (async () => {
        // Which step failed, its status and the server's error code (never a token) go on the page, so a failed sign-in can be traced.
        let step = "token", status = 0, code = "";
        const note = (reply: Reply) => { status = reply.status; if (status >= 200 && status < 300) return; try { const e = (json(reply).error ?? {}) as { code?: unknown }; if (typeof e.code === "string" && /^[a-z_]{1,40}$/.test(e.code)) code = e.code; } catch {} };
        try {
          const reply = await this.raw(api, "/v1/oauth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grantType: "authorization_code", code: codes[0], codeVerifier: verifier, redirectUri, appId: "vault" }) }, 8192); note(reply);
          if (reply.status < 200 || reply.status >= 300) throw new Error(); step = "token-shape"; const tokens = this.token(reply);
          step = "me"; status = 0; const me = await this.raw(api, "/v1/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } }, 65536); note(me); if (me.status !== 200) throw new Error();
          step = "me-shape"; const account = text(json(me).email, 320); if (!account || /[\x00-\x1f\x7f]/.test(account) || accountId(json(me).accountId) !== tokens.accountId) throw new Error();
          step = "revision"; if (revision !== this.revision) throw new Error();
          step = "save"; const credentials = { ...next, refreshToken: tokens.refreshToken, account, accountId: tokens.accountId }; await this.save(credentials, revision);
          this.credentials = credentials; this.access = tokens.accessToken; step = "bootstrap"; status = 0; await this.bootstrap(); response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'", "X-Content-Type-Options": "nosniff" }).end(`<!doctype html><html><meta charset="utf-8"><title>Vault</title><p>${/^es(?:-|$)/i.test(this.language()) ? "Vault inició sesión. Se puede cerrar esta ventana." : "Vault is signed in. This window can be closed."}</p></html>`); done({ account });
        } catch (error) {
          if (!code && (error instanceof ServiceError || error instanceof VaultError)) code = error.code;
          const reference = [step, status || "", code].filter(Boolean).join(" ");
          response.writeHead(400, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'", "X-Content-Type-Options": "nosniff" }).end(`<!doctype html><html><meta charset="utf-8"><title>Vault</title><p>${/^es(?:-|$)/i.test(this.language()) ? "No se pudo iniciar sesión en Vault." : "Vault sign-in failed."}</p><p><small>${reference}</small></p></html>`); fail(new ServiceError("sync_signin_failed"));
        }
      })();
    });
    server.requestTimeout = 10000; server.headersTimeout = 10000; server.keepAliveTimeout = 1;
    try { await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); }); }); }
    catch { server.close(); throw new ServiceError("sync_signin_failed"); }
    const address = server.address(); if (!address || typeof address === "string") { server.close(); throw new ServiceError("sync_signin_failed"); } redirectUri = `http://127.0.0.1:${address.port}/callback`;
    const timer = setTimeout(() => { server.close(); fail(new ServiceError("sync_signin_timeout")); }, 300000); timer.unref(); this.pending.set(requestId, { server, timer, promise, done, fail, accepted: false });
    // Contract beta.2 names the account site's desktop entry /authorize/.
    const url = new URL(`${site}/authorize/`); for (const [key, value] of Object.entries({ appId: "vault", redirectUri, codeChallenge: challenge, computerId: deviceId, deviceName: hostname().trim().slice(0, 128) || "Vault" })) url.searchParams.set(key, value); return { url: url.href, id: requestId };
  }
  async wait(requestId: string): Promise<{ account: string }> { id(requestId); const pending = this.pending.get(requestId); if (!pending) throw new ServiceError("sync_signin_failed"); return pending.promise; }
  async poll(requestId: string): Promise<{ pending: true } | { account: string }> { let timer: ReturnType<typeof setTimeout> | undefined; try { return await Promise.race([this.wait(requestId), new Promise<{ pending: true }>(done => { timer = setTimeout(() => done({ pending: true }), 20000); timer.unref(); })]); } finally { if (timer) clearTimeout(timer); } }
  async signOut(report?: (outcome: "confirmed" | "unconfirmed") => void): Promise<{ ok: true }> {
    const c = this.credentials;
    if (c?.refreshToken) {
      let outcome: "confirmed" | "unconfirmed" = "unconfirmed";
      try { await this.request(c.api, "/v1/oauth/revoke", { method: "POST" }); outcome = "confirmed"; } catch { /* Local sign-out must still finish. */ }
      report?.(outcome);
    }
    await this.clear();
    return { ok: true };
  }
  async eraseSession(report: (outcome: "confirmed" | "unconfirmed") => void) {
    if (!this.credentials) {
      try { await this.load(); } catch { report("unconfirmed"); }
    }
    await this.signOut(report);
  }
  async copyStatus(dataset: string, expected = false, signal?: AbortSignal, probe = false): Promise<CopyStatus | null> {
    id(dataset);
    if (this.copySupport === "legacy" && !expected && !probe) return null;
    const api = this.identity().api;
    const revision = this.revision;
    try {
      const reply = await this.request(api, `/v1/datasets/${dataset}/copy`, { signal }, 8192, false, true);
      if (reply.status !== 200) throw new VaultError("invalid");
      const status = observedCopy(json(reply), dataset);
      this.copySupport = "current";
      return status;
    } catch (error) {
      if (!missing(error) || this.revision !== revision) throw error;
      if (this.copySupport === "current" || expected) throw new ServiceError("copy_mismatch", 412);
      this.copySupport = "legacy";
      return null;
    }
  }
  async datasets(revision?: string): Promise<string[]> {
    const api = this.identity().api, result = new Set<string>(); let after: string | null = null;
    revision ??= (await this.copyStatus(randomUUID()))?.eraseRevision ?? "0";
    return limited(async live => { for (;;) { const query = new URLSearchParams({ limit: "1000", ...(after ? { after } : {}) }), value = json(await this.request(api, `/v1/datasets?${query}`, { headers: revisionHeaders(revision) })); live(); if (!Array.isArray(value.datasets) || value.datasets.length > 1000 || value.after !== null && (typeof value.after !== "string" || !value.after || value.after.length > 255)) throw new VaultError("invalid");
      for (const row of value.datasets) { if (!row || typeof row !== "object" || row.appId !== "vault") throw new VaultError("invalid"); id(row.id); result.add(row.id); if (result.size > SYNC_FILE_LIMIT) throw new VaultError("limited"); }
      if (value.after === null) return [...result].sort(); if (after !== null && value.after <= after || !value.datasets.length) throw new VaultError("invalid"); after = value.after as string;
    } });
  }
  async createDataset(datasetId: string, status?: CopyStatus | null): Promise<CopyBinding | undefined> {
    id(datasetId);
    const api = this.identity().api;
    status ??= await this.copyStatus(datasetId);
    const deadline = Date.now() + 15000;
    for (;;) {
      if (status && status.state !== "empty" && status.state !== "active") throw new ServiceError("dataset_erased", 410);
      const headers = { ...revisionHeaders(status?.eraseRevision ?? "0"), ...(status ? { "X-Cosmic-Create": "confirmed" } : {}) };
      try {
        const put = () => this.request(api, `/v1/datasets/${datasetId}`, { method: "PUT", headers });
        try { await put(); }
        catch (error) { if (!status || copyError(error) !== "sync_unavailable") throw error; await put(); }
      } catch (error) {
        if (!(error instanceof ServiceError) || error.code !== "dataset_erase_in_progress" || !status) throw error;
        let accepted = false;
        do {
          let wait = 1000;
          try {
            const reply = await this.deleteCopy(error.fields.id, error.fields.copyId);
            accepted = reply.state === "erased";
            wait = Math.max(wait, reply.retryAfter);
          } catch (failure) {
            if (!["sync_unavailable", "sync_busy"].includes(copyError(failure))) throw failure;
            wait = Math.max(wait, (failure as { retryAfter?: number }).retryAfter ?? 0);
          }
          if (accepted) break;
          if (Date.now() + wait > deadline) throw error;
          await delay(wait);
        } while (!accepted);
        status = await this.copyStatus(datasetId, true);
        continue;
      }
      if (!status) return undefined;
      const observed = await this.copyStatus(datasetId, true);
      if (!observed?.copyId || observed.state !== "active" || status.copyId && !sameCopy({ ...status, copyId: status.copyId }, observed) || BigInt(observed.eraseRevision) !== BigInt(status.eraseRevision)) throw new ServiceError("copy_mismatch", 412);
      return { id: datasetId, copyId: observed.copyId, eraseRevision: observed.eraseRevision };
    }
  }
  async eraseIntent(target: CopyStatus, signal: AbortSignal) {
    const { api, site } = this.identity(), response = await this.request(api, `/v1/datasets/${target.id}/erase-intents`, { method: "POST", headers: matchCopy(target.copyId), signal }, 8192, false, true);
    const { intentId, expiresAt, approveUrl } = object(json(response), "approveUrl,expiresAt,intentId");
    if (response.status !== 201 || typeof intentId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(intentId) || typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt)) throw new VaultError("invalid");
    const url = new URL(quantumUrl(approveUrl));
    if (url.origin !== new URL(site).origin || url.pathname !== `/account/copy-erase/${intentId}`) throw new VaultError("invalid");
    return { id: intentId, expiresAt, approveUrl: url.href };
  }
  async deleteCopy(dataset: string, copyId: string | null, intent?: string, signal?: AbortSignal) {
    id(dataset); if (copyId !== null) id(copyId);
    const headers = { ...matchCopy(copyId), ...(intent ? { "X-Cosmic-Erase-Intent": intent } : {}) };
    const reply = await this.request(this.identity().api, `/v1/datasets/${dataset}`, { method: "DELETE", headers, signal }, 8192, false, true);
    const result = observedCopy(json(reply), dataset);
    if (result.copyId !== copyId || !(reply.status === 202 && result.state === "erasing" || reply.status === 200 && ["erased", "empty"].includes(result.state))) throw new VaultError("invalid");
    return { ...result, retryAfter: retryAfter(reply.headers) };
  }
  async profile(signal?: AbortSignal): Promise<ReturnType<QuantumAuth["identity"]>> {
    const revision = this.revision, value = json(await this.request(this.identity().api, "/v1/me", signal ? { signal } : {}, 65536)); if (signal?.aborted) throw new ServiceError("sync_unavailable", 503); if (this.refreshing) await this.refreshing; if (signal?.aborted) throw new ServiceError("sync_unavailable", 503); if (revision !== this.revision) throw new ServiceError("sync_signin_required", 401); const current = this.credentials, canonical = accountId(value.accountId), email = text(value.email, 320);
    if (!current?.refreshToken || current.accountId && canonical !== current.accountId) { await this.clear(); throw new ServiceError("sync_signin_required", 401); }
    if (!email || /[\x00-\x1f\x7f]/.test(email)) throw new VaultError("invalid");
    if (canonical !== current.accountId || email !== current.account) { const next = { ...current, account: email, accountId: canonical }; await this.save(next, revision); this.credentials = next; }
    const name = value.displayName;
    this.profileName = { revision, value: typeof name === "string" && name.length <= 320 && name.trim() && !/[\x00-\x1f\x7f]/.test(name) ? name : null };
    return this.identity();
  }
  async dropBootstrap(): Promise<void> { const pending = this.bootstrapping; if (pending) { try { await pending; } catch { /* the next read replaces the snapshot */ } } if (this.bootstrapping === pending) this.bootstrapping = null; this.snapshot = null; }
  async requirements(signal?: AbortSignal): Promise<{ ids: string[]; retryAfter: number }> {
    const current = this.identity(), reply = await this.request(current.api, "/v1/legal/requirements", signal ? { signal } : {}, 65536, false, true), value = json(reply);
    if (typeof value.registrationBetaRequired !== "boolean") throw new VaultError("invalid");
    return { ids: [...new Set(policies(value.policies, current.site).map(row => row.id))], retryAfter: retryAfter(reply.headers) };
  }
  async bootstrap(now = Date.now(), signal?: AbortSignal): Promise<Bootstrap> {
    this.identity(); if (signal?.aborted) throw new ServiceError("sync_unavailable", 503); if (this.snapshot && now - this.snapshot.at < 60000) return this.snapshot.value; if (this.bootstrapping) return this.bootstrapping;
    const pending = (async () => {
      const q = await this.profile(signal), revision = this.revision, value = json(await this.request(q.api, "/v1/bootstrap", signal ? { signal } : {}, 65536)), capabilities = value.capabilities as { managedSync?: { vault?: unknown } } | undefined, pool = value.pool as { usedBytes?: unknown; poolBytes?: unknown } | undefined, legal = value.legal as { missing?: unknown } | undefined;
      if (signal?.aborted) throw new ServiceError("sync_unavailable", 503);
      if (accountId(value.accountId) !== q.accountId) { await this.clear(); throw new ServiceError("sync_signin_required", 401); }
      if (typeof capabilities?.managedSync?.vault !== "boolean" || !pool || !Number.isSafeInteger(pool.usedBytes) || (pool.usedBytes as number) < 0 || pool.poolBytes !== null && (!Number.isSafeInteger(pool.poolBytes) || (pool.poolBytes as number) < 0) || revision !== this.revision) throw new VaultError("invalid");
      const result = { managedSync: capabilities.managedSync.vault, missingPolicies: policies(legal?.missing, q.site), storage: { used: pool.usedBytes as number, pool: pool.poolBytes as number | null } }; if (signal?.aborted) throw new ServiceError("sync_unavailable", 503); this.snapshot = { at: now, value: result }; return result;
    })(); this.bootstrapping = pending; try { return await pending; } finally { if (this.bootstrapping === pending) this.bootstrapping = null; }
  }
  async usage(): Promise<{ used: number; pool: number | null }> { return (await this.bootstrap()).storage; }
  async changes(api: string, datasetId: string, after: number, signal: AbortSignal, revision = "0"): Promise<{ cursor: number; changed: boolean; retryAfter: number }> {
    id(datasetId); if (!Number.isSafeInteger(after) || after < 0 || after > 999999999999999) throw new VaultError("invalid"); const reply = await this.request(api, `/v1/datasets/${datasetId}/changes?after=${after}&limit=1000`, { signal, headers: revisionHeaders(revision) }, SYNC_PACKAGE_CAP, true), value = json(reply);
    if (!Array.isArray(value.changes) || value.changes.length > 1000 || typeof value.cursor !== "string" || !/^(0|[1-9][0-9]{0,14})$/.test(value.cursor)) throw new VaultError("invalid"); let previous = after;
    for (const row of value.changes) { if (!row || typeof row !== "object" || !Number.isSafeInteger(row.seq) || row.seq <= previous || row.seq > 999999999999999 || typeof row.path !== "string" || row.path.length > 255 || !/^[A-Za-z0-9_./-]+$/.test(row.path) || row.path.split("/").some((part: string) => !part || part === "." || part === "..") || !Number.isSafeInteger(row.size) || row.size < 0 || typeof row.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.sha256)) throw new VaultError("invalid"); previous = row.seq; }
    if (Number(value.cursor) !== previous) throw new VaultError("invalid"); return { cursor: previous, changed: value.changes.length > 0, retryAfter: retryAfter(reply.headers) };
  }
  async quiesce() {
    for (const controller of this.readers) controller.abort();
    // A refresh already sent to Cosmic can spend the old refresh token even when its caller stops waiting.
    await this.refreshing?.catch(() => {});
    this.stop();
  }
  stop(): void { this.revision++; this.acceptanceBlock = null; this.bootstrapping = null; this.refreshing = null; for (const controller of this.readers) controller.abort(); this.readers.clear(); for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.server.close(); pending.fail(new ServiceError("sync_signin_failed")); } }
}

export class QuantumTransport implements SyncTransport {
  private auth: QuantumAuth; private api: string; private datasetId: string; private own: string;
  private binding?: {
    read: () => CopyBinding | undefined;
    save: (copy: CopyBinding) => void;
    existing: () => boolean;
    stopped: () => string | null;
    stop: (code: string) => void;
  };
  constructor(auth: QuantumAuth, api: string, datasetId: string, own: string, binding?: QuantumTransport["binding"]) { id(datasetId); const pair = own.split("/"); if (pair.length !== 2) throw new VaultError("invalid"); pair.forEach(id); this.auth = auth; this.api = quantumUrl(api); this.datasetId = datasetId; this.own = own; this.binding = binding; }
  async checkCopy(signal?: AbortSignal) {
    const had = this.binding?.read();
    const status = await this.auth.copyStatus(this.datasetId, !!had, signal);
    if (!status) return undefined;
    if (had && (BigInt(status.eraseRevision) < BigInt(had.eraseRevision) || status.copyId !== had.copyId)) throw new ServiceError("copy_mismatch", 412);
    if (status.state === "erased" || status.state === "erasing" || had && BigInt(status.eraseRevision) > BigInt(had.eraseRevision)) throw new ServiceError("dataset_erased", 410);
    if (!status.copyId) {
      if (this.binding?.existing()) throw new ServiceError("copy_mismatch", 412);
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }
    const copy = { id: status.id, copyId: status.copyId, eraseRevision: status.eraseRevision };
    this.binding?.save(copy);
    return copy;
  }
  private async fenced<T>(run: () => Promise<T>, signal?: AbortSignal) {
    const stopped = this.binding?.stopped();
    if (stopped) throw new ServiceError(stopped, stopped === "copy_mismatch" ? 412 : stopped === "dataset_erased" ? 410 : 409);
    try { return await run(); }
    catch (error) {
      const code = copyError(error);
      if (!signal?.aborted && copyProblem(code)) {
        this.binding?.stop(code);
        const previous = this.binding?.read();
        // DELETE receipts report their own revision. Copy status reports the current app revision.
        try {
          const status = await this.auth.copyStatus(this.datasetId, !!previous, signal, true);
          if (status?.copyId && (!previous || sameCopy(previous, status) && BigInt(status.eraseRevision) >= BigInt(previous.eraseRevision))) this.binding?.save({ id: status.id, copyId: status.copyId, eraseRevision: status.eraseRevision });
        } catch { /* The fence remains even if status cannot be read. */ }
      }
      throw error;
    }
  }
  private async request(path: string, init: RequestInit = {}, cap = SYNC_PACKAGE_CAP) {
    return this.fenced(async () => {
      const copy = this.binding?.read() ?? await this.checkCopy();
      const headers = new Headers(init.headers);
      headers.set("X-Cosmic-Erase-Revision", copy?.eraseRevision ?? "0");
      const mutation = init.method === "PUT" || init.method === "DELETE";
      if (copy && mutation) headers.set("If-Match", matchCopy(copy.copyId)["If-Match"]);
      const send = () => this.auth.request(this.api, path, { ...init, headers }, cap);
      try { return await send(); }
      catch (error) { if (!mutation || !copy || copyError(error) !== "sync_unavailable") throw error; return send(); }
    });
  }
  changes(after: number, signal: AbortSignal) {
    return this.fenced(async () => {
      const copy = this.binding?.read() ?? await this.checkCopy(signal);
      return this.auth.changes(this.api, this.datasetId, after, signal, copy?.eraseRevision);
    }, signal);
  }
  restartChanges(signal: AbortSignal) {
    return this.fenced(async () => {
      const copy = await this.checkCopy(signal);
      return this.auth.changes(this.api, this.datasetId, 0, signal, copy?.eraseRevision);
    }, signal);
  }
  datasets() {
    return this.fenced(async () => {
      const copy = this.binding?.read() ?? await this.checkCopy();
      return this.auth.datasets(copy?.eraseRevision ?? "0");
    });
  }
  private path(name: string): string { if (!name || name.length > 255 || !/^[A-Za-z0-9_./-]+$/.test(name) || name.split("/").some(part => !part || part === "." || part === "..")) throw new VaultError("invalid"); return `/v1/datasets/${this.datasetId}/objects/${name}`; }
  private async objects(prefix: string, visit: (path: string) => void | Promise<void>, allowMissingRoot = false): Promise<void> {
    let after: string | null = null, previous = "";
    return limited(async live => { for (;;) {
      const query = new URLSearchParams({ prefix, limit: "1000", ...(after ? { after } : {}) }); let reply: Reply;
      try { reply = await this.request(`/v1/datasets/${this.datasetId}/objects?${query}`); } catch (error) { if (allowMissingRoot && missing(error)) return; throw error; } live(); const value = json(reply);
      if (!Array.isArray(value.objects) || value.objects.length > 1000 || value.after !== null && (typeof value.after !== "string" || !value.after || value.after.length > 255)) throw new VaultError("invalid");
      for (const row of value.objects) { if (!row || typeof row !== "object" || typeof row.path !== "string" || !row.path.startsWith(prefix) || row.path <= previous) throw new VaultError("invalid"); this.path(row.path); previous = row.path; await visit(row.path); live(); }
      if (value.after === null) return; if (after !== null && value.after <= after || !value.objects.length || value.after !== previous) throw new VaultError("invalid"); after = value.after as string;
    } });
  }
  async list(name: string, allowMissingRoot = false): Promise<string[]> { if (name) this.path(name); const prefix = name ? `${name}/` : "", names = new Set<string>(); await this.objects(prefix, path => { names.add(path.slice(prefix.length).split("/")[0]); if (names.size > SYNC_FILE_LIMIT) throw new VaultError("limited"); }, allowMissingRoot); return [...names].sort(); }
  async read(name: string, cap = SYNC_PACKAGE_CAP): Promise<string> { const reply = await this.request(this.path(name), {}, cap); try { const checksum = reply.headers.get("X-Content-SHA256"); if (!checksum || !/^[0-9a-f]{64}$/.test(checksum) || digest(reply.bytes) !== checksum) throw new VaultError("invalid"); try { return new TextDecoder("utf-8", { fatal: true }).decode(reply.bytes); } catch { throw new VaultError("invalid"); } } finally { reply.bytes.fill(0); } }
  async write(name: string, bytes: string, dataset = false): Promise<boolean> {
    if (Buffer.byteLength(bytes) > (name.includes("/blobs/") ? SYNC_BLOB_CAP : SYNC_PACKAGE_CAP) || !(dataset && name === "dataset.vsync") && !name.startsWith(`writers/${this.own}/`)) throw new VaultError("invalid");
    const reply = await this.request(this.path(name), { method: "PUT", headers: { "Content-Type": "application/octet-stream", "Content-Length": String(Buffer.byteLength(bytes)), "X-Content-SHA256": digest(bytes) }, body: bytes }); if (reply.status !== 200 && reply.status !== 201) throw new VaultError("invalid"); return reply.status === 201;
  }
  async remove(name: string, dataset = false): Promise<void> { if (!(dataset && name === "dataset.vsync") && !name.startsWith(`writers/${this.own}/`)) throw new VaultError("invalid"); try { await this.request(this.path(name), { method: "DELETE" }); } catch (error) { if (!missing(error)) throw error; } }
  async leave(): Promise<void> { const deviceId = this.own.split("/")[0]; await this.objects(`writers/${deviceId}/`, async path => { try { await this.request(this.path(path), { method: "DELETE" }); } catch (error) { if (!missing(error)) throw error; } }, true); }
  async eraseCopy({ attempt, signal, now, approval }: CopyEraseOptions): Promise<EraseResult["cosmic"]> {
    const bound = this.binding?.read();
    const target = attempt.target ?? await this.auth.copyStatus(this.datasetId, !!bound, signal, true);
    if (!target) { await this.leave(); return "this_device_only"; }
    if (target.state === "empty" && this.binding?.existing()) throw new ServiceError("copy_mismatch", 412);
    if (bound && (!sameCopy(bound, target) || BigInt(target.eraseRevision) < BigInt(bound.eraseRevision))) throw new ServiceError("copy_mismatch", 412);
    attempt.target = target;
    if (target.state === "active" && !attempt.intent) attempt.intent = await this.auth.eraseIntent(target, signal);
    const intent = attempt.intent;
    if (intent) approval(intent);
    let replayed = false;
    for (;;) {
      signal.throwIfAborted();
      if (intent && now() >= intent.expiresAt && !attempt.ambiguous) throw new ServiceError("erase_approval_expired", 410);
      const previouslyAmbiguous = attempt.ambiguous;
      attempt.ambiguous = true;
      try {
        const reply = await this.auth.deleteCopy(target.id, target.copyId, intent?.id, signal);
        attempt.ambiguous = false;
        return reply.state === "erasing" ? "pending" : reply.state === "empty" ? "empty" : "erased";
      } catch (error) {
        const code = copyError(error);
        const retryAfterMs = (error as { retryAfter?: number }).retryAfter ?? 0;
        if (code === "erase_confirmation_required" && intent) {
          attempt.ambiguous = false;
          if (now() >= intent.expiresAt) throw new ServiceError("erase_approval_expired", 410);
        } else if (code === "sync_unavailable" || code === "sync_busy") {
          attempt.ambiguous = previouslyAmbiguous || code === "sync_unavailable";
          if (!intent || now() >= intent.expiresAt) {
            if (replayed) throw error;
            replayed = true;
          }
        } else {
          attempt.ambiguous = signal.aborted || previouslyAmbiguous;
          throw error;
        }
        await delay(Math.max(3000, retryAfterMs), undefined, { signal });
      }
    }
  }
}
