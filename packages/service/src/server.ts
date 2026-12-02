import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { appendFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createLogger, VaultError, SYNC_PULSE_MS, SYNC_WRITE_MS } from "vault-core";
import { resolveHome, appIdPattern } from "../../client/src/paths.ts";
import { prepareHome } from "../../client/src/private.ts";
import { atomicJson } from "../../client/src/files.ts";
import type { AppView } from "../../client/src/types.ts";
import { routes, validateRoutes, validateInput } from "./routes.ts";
import type { Route } from "./routes.ts";
import { acquireLock } from "./lock.ts";
import { quantumUrl } from "./quantum.ts";
import { bootstrapKey, matches, Apps, manages, blocked, isAgent, cosmicCaller } from "./secrets.ts";
import { Vault } from "./vault.ts";
import { Lifecycle } from "./lifecycle.ts";
import { Runs } from "./runs.ts";
import type { RunLimits } from "./runs.ts";
import { Prompts } from "./prompts.ts";
import type { PromptLimits } from "./prompts.ts";
import { Settings } from "./settings.ts";
import { appStarter } from "./starter.ts";
import { helloAdapter } from "./hello.ts";
import { ServiceError } from "./errors.ts";
import { Sync, recoverSync } from "./sync.ts";
export function respond(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Content-Type": "application/json; charset=utf-8", ...headers }); response.end(JSON.stringify(value));
}
async function readBody(request: IncomingMessage, cap: number): Promise<unknown> {
  if (request.method === "GET" && request.headers["content-length"] === undefined && request.headers["transfer-encoding"] === undefined) return {};
  if (!/^application\/json(?:;.*)?$/i.test(request.headers["content-type"] ?? "")) throw new ServiceError("unsupported_media_type", 415);
  if (Number(request.headers["content-length"]) > cap) throw new ServiceError("too_large", 413);
  return new Promise((done, fail) => {
    const parts: Buffer[] = []; let size = 0;
    request.on("data", (part: Buffer) => { size += part.length; if (size > cap) { parts.length = 0; fail(new ServiceError("too_large", 413)); } else parts.push(part); });
    request.once("end", () => { if (size > cap) return; try { done(JSON.parse(Buffer.concat(parts).toString("utf8"))); } catch { fail(new ServiceError("invalid")); } }); request.once("error", () => fail(new ServiceError("invalid"))); request.once("aborted", () => fail(new ServiceError("invalid")));
  });
}
// `idleMs` replaces the idle time stored in settings.json for this start; the next change to the settings replaces it.
export type ServiceOptions = { home?: string; now?: () => number; idleMs?: number; presenceMs?: number; routes?: Route[]; runs?: Partial<RunLimits>; prompts?: Partial<PromptLimits> };
export function providerOrigin(env: NodeJS.ProcessEnv): string {
  const site = env.VAULT_QUANTUM_SITE === undefined ? "https://cosmic.txmska.com" : quantumUrl(env.VAULT_QUANTUM_SITE);
  return new URL(site).origin;
}
export async function startService(options: ServiceOptions = {}) {
  const cosmicOrigin = providerOrigin(process.env);
  const home = resolve(options.home ?? resolveHome()), now = options.now ?? Date.now;
  if (options.idleMs !== undefined && (!Number.isSafeInteger(options.idleMs) || options.idleMs < 1)) throw new ServiceError("invalid");
  const table = options.routes ?? routes; validateRoutes(table); prepareHome(home);
  const release = await acquireLock(home), recordPath = join(home, "run", "service.json");
  const logger = createLogger(record => appendFileSync(join(home, "logs", "events.jsonl"), `${JSON.stringify(record)}\n`, { mode: 0o600 }), now);
  let bootstrap: string, apps: Apps; const settings = new Settings(home);
  try { bootstrap = bootstrapKey(home); apps = new Apps(home); await apps.load(); await settings.load(); }
  catch (error) { release(); throw error; }
  try { recoverSync(home); } catch (error) { release(); throw error; }
  const idleMs = options.idleMs ?? settings.idleMs, vault = new Vault(join(home, "store"), now, idleMs, logger, cosmicOrigin), lifecycle = new Lifecycle(vault.memory, now, options.presenceMs), hello = helloAdapter(home, vault), runs = new Runs(now, options.runs), sync = new Sync(home, vault, now, () => hello.disable(), logger, () => settings.get().language === "system" ? Intl.DateTimeFormat().resolvedOptions().locale : settings.get().language);
  const unlocked = () => { try { vault.memory.get(vault.memory.ticket()); return true; } catch { return false; } };
  const starter = appStarter(home, lifecycle, now);
  const prompts = new Prompts(now, runs, { unlocked, start: starter.start }, options.prompts);
  lifecycle.lockWithLastApp = settings.get().lockWithLastApp; vault.memory.onOpen = () => prompts.opened();
  try { await sync.load(); } catch (error) { vault.memory.lock(); release(); throw error; }
  // While a pulse applies remote changes the shared queue is held, so a person's reads and entry writes answer beside it. The pulse waits for them before it replaces the store, and starts over when a write landed after it read the store.
  const beside = new Set(["/v1/status", "/v1/entries", "/v1/entries/get", "/v1/logins", "/v1/logins/all", "/v1/logins/get", "/v1/keys"]), writes = new Set(["/v1/entries", "/v1/entries/remove"]), settled: (() => void)[] = []; let readers = 0;
  sync.quiet = () => readers ? new Promise<void>(done => { settled.push(done); }) : Promise.resolve();
  const limits = new Map<string, { start: number; count: number }>(); let port = 0, pending = 0, stopping: Promise<void> | undefined, queue: Promise<unknown> = Promise.resolve();
  let syncDue = now() + SYNC_PULSE_MS, syncQueued = 0, feedDue = 0, feedErrors = 0, reconciled = 0, quantumMode = false, feed: AbortController | null = null;
  const scheduleSync = (delay: number) => { syncDue = Math.min(syncDue, now() + delay); };
  const checkSync = () => {
    if (stopping) return;
    try { vault.memory.get(vault.memory.ticket()); } catch { feed?.abort(); return; }
    const watching = sync.watch(); if (!watching) { feed?.abort(); if (quantumMode) scheduleSync(SYNC_PULSE_MS); } quantumMode = !!watching;
    if (syncQueued || pending >= 20) return;
    const pull = (changed?: { datasetId: string; cursor: number }) => {
      syncQueued++; syncDue = sync.watch() ? Infinity : now() + SYNC_PULSE_MS;
      const run = queue.catch(() => undefined).then(async () => { if (stopping || !unlocked()) return; if ((await sync.status()).configured) { try { await sync.pulse(); } catch (error) { const code = (error as ServiceError).code; if (code === "sync_changed") scheduleSync(SYNC_WRITE_MS); else if (!["sync_plan_required", "sync_storage_full"].includes(code)) throw error; } reconciled = now(); if (changed) sync.acknowledge(changed.datasetId, changed.cursor); } }); queue = run;
      void run.catch(() => undefined).finally(() => { syncQueued--; }); return run;
    };
    if (now() >= syncDue) { void pull(); return; }
    if (!watching || feed || now() < feedDue) return;
    const controller = new AbortController(); feed = controller;
    void sync.changes(controller.signal).then(async result => { if (controller.signal.aborted || stopping || !unlocked() || sync.watch()?.datasetId !== result.datasetId) return; feedDue = now() + Math.max(0, result.retryAfter); if (result.changed || now() - reconciled >= SYNC_PULSE_MS) await pull(result); else { const run = queue.catch(() => undefined).then(() => { if (!controller.signal.aborted && !stopping && unlocked()) sync.acknowledge(result.datasetId, result.cursor); }); queue = run; await run; } feedErrors = 0; }).catch(error => { if (!controller.signal.aborted && !stopping) { sync.feedFailure(error); feedDue = now() + Math.max(Number((error as { retryAfter?: number }).retryAfter) || 0, Math.min(SYNC_PULSE_MS, 1000 * 2 ** Math.min(feedErrors++, 6))); } }).finally(() => { if (feed === controller) feed = null; });
  };
  sync.onResume = () => { feedErrors = 0; feedDue = now(); scheduleSync(0); checkSync(); };
  const take = (actor: string, max: number) => {
    let bucket = limits.get(actor); if (!bucket || now() - bucket.start >= 60000) { bucket = { start: now(), count: 0 }; limits.set(actor, bucket); }
    if (++bucket.count > max) throw new ServiceError("rate_limited", 429);
  };
  const audit = (outcome: string, requestId: string, actor = "unknown", name = "request") => logger(name.startsWith("cosmic_password_") ? name : "request", { actor, source: "loopback", outcome, requestId });
  const server = http.createServer((request, response) => {
    const requestId = randomUUID(); let app: AppView | undefined, event = "request";
    void (async () => {
      if (stopping) throw new ServiceError("unavailable", 503);
      if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(request.headers.host ?? "")) throw new ServiceError("bad_host", 421);
      if (request.headers.origin !== undefined || String(request.headers["sec-fetch-site"] ?? "").toLowerCase() === "cross-site") throw new ServiceError("browser_refused", 403);
      take("local", 600);
      if (!request.url?.startsWith("/") || request.url.startsWith("//")) throw new ServiceError("invalid");
      const url = new URL(request.url, `http://127.0.0.1:${port}`);
      let routeId: string | undefined;
      const matchesPath = table.filter(route => { if (!route.path.includes("{id}")) return route.path === url.pathname; const [before, after] = route.path.split("{id}"); if (!url.pathname.startsWith(before) || !url.pathname.endsWith(after)) return false; const value = url.pathname.slice(before.length, -after.length); if (!appIdPattern.test(value)) return false; routeId = value; return true; });
      if (!matchesPath.length) throw new ServiceError("not_found", 404);
      const route = matchesPath.find(route => route.method === request.method); if (!route) throw new ServiceError("method_not_allowed", 405);
      event = ({ "/v1/sync": "sync_status", "/v1/sync/setup": "sync_setup", "/v1/sync/join": "sync_join", "/v1/sync/now": "sync_now", "/v1/sync/conflicts": "sync_conflicts", "/v1/sync/conflicts/restore": "sync_restore", "/v1/sync/conflicts/dismiss": "sync_dismiss", "/v1/sync/leave": "sync_leave", "/v1/apps/register": "app_register", "/v1/apps/{id}/allow": "app_allow", "/v1/apps/{id}/revoke": "app_revoke", "/v1/apps/permissions/import": "app_permission", "/v1/apps/permissions/import/hello": "app_permission", "/v1/unlock": "unlock", "/v1/recover": "recovery", "/v1/create": "create", "/v1/lock": "lock", "/v1/import": "import", "/v1/import/env": "import", "/v1/export": "export", "/v1/restore": "restore", "/v1/export/file": "export", "/v1/restore/file": "restore", "/v1/runs": "run_request", "/v1/runs/approve": "run_approve", "/v1/runs/approve/hello": "run_approve", "/v1/runs/reject": "run_reject", "/v1/apps/permissions/import/request": "permission_request", "/v1/prompts/unlock": "prompt_unlock", "/v1/prompts/dismiss": "prompt_dismiss", "/v1/settings": "settings", "/v1/cosmic/password/status": "cosmic_password_status", "/v1/cosmic/password/read": "cosmic_password_read" } as Record<string, string>)[route.method !== "GET" || route.path.startsWith("/v1/sync") ? route.path : ""] ?? "request";
      const authorization = request.headers.authorization ?? "";
      const authenticate = () => {
        if (route.access === "bootstrap") { if (!authorization.startsWith("Bootstrap ") || !matches(authorization.slice(10), bootstrap)) throw new ServiceError("unauthenticated", 401); }
        else if (route.access !== "public") {
          app = authorization.startsWith("Bearer ") ? apps.byToken(authorization.slice(7)) : undefined;
          if (!app) throw new ServiceError("unauthenticated", 401);
          if (app.status !== "granted") throw new ServiceError(app.status, 403);
          const secretBearing = /^\/v1\/(?:entries|logins|chunks|env|import|export|restore|runs|sync)(?:\/|$)/.test(route.path) || route.path.startsWith("/v1/apps/permissions/");
          const cosmicPath = route.path === "/v1/cosmic/password/status" || route.path === "/v1/cosmic/password/read";
          if (blocked(app) || route.access === "manage" && !manages(app) || isAgent(app) && route.access !== "run" || app.id === "lyra" && secretBearing || app.id === "hivem1nd" && (secretBearing || route.path.startsWith("/v1/keys")) || cosmicPath && !cosmicCaller(app)) throw new ServiceError("forbidden", 403);
        }
      };
      authenticate(); take(app?.id ?? route.access, route.access === "bootstrap" ? 30 : 240);
      if (route.path === "/v1/cosmic/password/status" || route.path === "/v1/cosmic/password/read") { take(`cosmic:${app!.id}`, 60); take("cosmic", 120); }
      const cap = ["/v1/import", "/v1/import/env", "/v1/restore"].includes(route.path) ? 12 * 1024 * 1024 : route.path === "/v1/import/commit" ? 1024 * 1024 : route.path === "/v1/chunks" ? 4 * 1024 * 1024 : 256 * 1024;
      const body = await readBody(request, cap); validateInput(route, body, url.searchParams);
      const execute = async () => {
        const hold = !route.path.startsWith("/v1/cosmic/password/");
        authenticate(); lifecycle.check(hold);
        const detached = new AbortController();
        if (route.path === "/v1/sync/quantum/wait") { const detach = () => { if (!response.writableEnded) detached.abort(); }; request.on("aborted", detach); response.on("close", detach); }
        const result = await route.handle({ app, apps, vault, lifecycle, runs, sync, prompts, settings, hello, body: body as Record<string, unknown>, query: url.searchParams, id: routeId, idleMs: vault.memory.idle ?? idleMs, signal: detached.signal });
        if (route.path === "/v1/apps/present" && app?.id === "vault-app") starter.connected();
        if (["/v1/unlock", "/v1/unlock/hello", "/v1/recover"].includes(route.path)) scheduleSync(0);
        else if (route.method === "POST" && ["/v1/entries", "/v1/entries/remove", "/v1/import", "/v1/import/env", "/v1/restore", "/v1/restore/file", "/v1/sync/conflicts/restore", "/v1/keys/revoke"].includes(route.path)) scheduleSync(SYNC_WRITE_MS);
        authenticate();
        if (hold) lifecycle.check(); else lifecycle.requirePresence(app!.id, false);
        // A response that contains values must still have a live key after async work.
        if (route.path === "/v1/cosmic/password/read") {
          vault.memory.get(vault.cosmicTicket ?? -1);
          if (!vault.memory.touch()) throw new ServiceError("locked", 423);
        }
        else if (["/v1/entries", "/v1/entries/get", "/v1/logins", "/v1/logins/all", "/v1/logins/get", "/v1/env", "/v1/export", "/v1/keys/read"].includes(route.path)) vault.memory.get(vault.memory.ticket());
        logger(event, { actor: app?.id ?? "unknown", source: "loopback", outcome: "allowed", requestId }); respond(response, 200, result);
        if (["/v1/unlock", "/v1/unlock/hello", "/v1/recover"].includes(route.path)) checkSync();
      };
      // Lock and presence departures invalidate in-flight key work immediately; a long poll must not hold the queue.
      if (["/v1/lock", "/v1/apps/leave", "/v1/apps/present", "/v1/sync/quantum/wait", "/v1/sync/quantum/acceptance/cancel", "/v1/health"].includes(route.path) || route.method === "GET" && route.path.startsWith("/v1/prompts")) await execute();
      else if (route.method === "GET" ? (syncQueued > 0 || sync.pulsing > 0) && beside.has(route.path) : sync.pulsing > 0 && route.method === "POST" && writes.has(route.path)) { readers++; try { await execute(); } finally { if (route.method !== "GET") sync.touched++; if (!--readers) settled.splice(0).forEach(done => done()); } }
      else {
        if (pending >= 20) throw new ServiceError("busy", 503); pending++;
        const enqueued = now(); const run = queue.catch(() => undefined).then(async () => { if (now() - enqueued > 30000 || stopping) throw new ServiceError("busy", 503); await execute(); }); queue = run;
        try { await run; } finally { pending--; }
      }
    })().catch(error => {
      const mapped = error instanceof ServiceError ? error : error instanceof VaultError ? new ServiceError(error.code, ({ invalid: 400, locked: 423, conflict: 409, unavailable: 503, not_found: 404, limited: 429 })[error.code]) : error instanceof Error && error.message === "locked" ? new ServiceError("locked", 423) : new ServiceError("internal", 500);
      try { audit(mapped.code, requestId, app?.id, event); } catch { vault.memory.lock(); }
      if (!response.headersSent && !response.destroyed) respond(response, mapped.status, { error: { code: mapped.code, message: "Vault could not complete the request.", fields: mapped.fields, requestId } }, mapped.status === 429 ? { "Retry-After": "60" } : {});
      request.resume();
    });
  });
  server.headersTimeout = 10000; server.requestTimeout = 30000; server.maxConnections = 64;
  server.on("clientError", (_error, socket) => { if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
  async function checkLifecycle() { if (!runs.busy() && lifecycle.shouldExit()) await shutdown(); }
  const timer = setInterval(() => { checkSync(); void checkLifecycle().catch(() => { process.exitCode = 1; }); }, 1000); timer.unref();
  async function shutdown() {
    if (stopping) return stopping;
    vault.memory.lock(); feed?.abort(); clearInterval(timer); runs.stopAll(); prompts.stop(); sync.stop();
    stopping = (async () => {
      try { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await queue.catch(() => undefined); }
      finally { await rm(recordPath, { force: true }); release(); process.off("SIGINT", signal); process.off("SIGTERM", signal); }
    })(); return stopping;
  }
  const signal = () => { void shutdown().catch(() => { process.exitCode = 1; }); };
  try {
    await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", () => { server.off("error", fail); done(); }); }); port = (server.address() as { port: number }).port;
    await atomicJson(recordPath, { version: 1, pid: process.pid, port, serviceVersion: "0.1.0", startedAt: new Date(now()).toISOString() }); process.on("SIGINT", signal); process.on("SIGTERM", signal);
  } catch (error) { clearInterval(timer); server.close(); server.closeAllConnections(); release(); throw error; }
  return { home, port, server, vault, apps, lifecycle, runs, sync, prompts, settings, checkSync, checkLifecycle, shutdown };
}
