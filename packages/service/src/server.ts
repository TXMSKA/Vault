import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { appendFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createLogger, VaultError, SYNC_PULSE_MS, SYNC_WRITE_MS } from "vault-core";
import { resolveHome, appIdPattern } from "../../client/src/paths.ts";
import { prepareHome } from "../../client/src/private.ts";
import { atomicJson } from "../../client/src/files.ts";
import type { AppView } from "../../client/src/types.ts";
import { allowedBy, BROWSER_ROUTES, routes, servedClosed, takeAllow, takePass, validateRoutes, validateInput } from "./routes.ts";
import { Advance, choiceOf } from "./advance.ts";
import type { Subject } from "./advance.ts";
import type { Context, Route } from "./routes.ts";
import { acquireLock } from "./lock.ts";
import { quantumUrl } from "./quantum.ts";
import { bootstrapKey, matches, Apps, manages, blocked, isAgent, isBrowser, keyReader, cosmicCaller } from "./secrets.ts";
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
import { sshAgent } from "./ssh-agent.ts";
import { SshPipe } from "./ssh-pipe.ts";
import { Erase } from "./erase.ts";
import { describe, Remote } from "./remote.ts";
import type { RemoteOptions } from "./remote.ts";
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
export type ServiceOptions = { home?: string; now?: () => number; idleMs?: number; presenceMs?: number; routes?: Route[]; runs?: Partial<RunLimits>; prompts?: Partial<PromptLimits>; consoleReadsSecrets?: boolean; consoleErase?: boolean; remote?: RemoteOptions };
export function providerOrigin(env: NodeJS.ProcessEnv): string {
  const site = env.VAULT_QUANTUM_SITE === undefined ? "https://cosmic.txmska.com" : quantumUrl(env.VAULT_QUANTUM_SITE);
  return new URL(site).origin;
}
/** The waits an app sits in for a person's answer: they hold no queue, and one whose caller goes ends there. */
const WAITS = ["/v1/prompts/wait", "/v1/entries/ask/wait", "/v1/signing/wait", "/v1/passkeys/wait"];
// Outside the queue they miss its cap, and held by one app they would take every connection. An app has at most 5 requests pending, so 8 is never met in use.
const APP_WAITS = 8;
export async function startService(options: ServiceOptions = {}) {
  const cosmicOrigin = providerOrigin(process.env);
  const home = resolve(options.home ?? resolveHome()), now = options.now ?? Date.now;
  if (options.idleMs !== undefined && (!Number.isSafeInteger(options.idleMs) || options.idleMs < 1)) throw new ServiceError("invalid");
  const table = options.routes ?? routes; validateRoutes(table); prepareHome(home);
  const release = await acquireLock(home), recordPath = join(home, "run", "service.json");
  const logger = createLogger(record => appendFileSync(join(home, "logs", "events.jsonl"), `${JSON.stringify(record)}\n`, { mode: 0o600 }), now);
  let bootstrap: string, apps: Apps; const settings = new Settings(home, now);
  try { bootstrap = bootstrapKey(home); apps = new Apps(home); await apps.load(); await settings.load(); }
  catch (error) { release(); throw error; }
  const idleMs = options.idleMs ?? settings.idleMs, vault = new Vault(join(home, "store"), now, idleMs, logger, cosmicOrigin), lifecycle = new Lifecycle(vault.memory, now, options.presenceMs), hello = helloAdapter(home, vault), runs = new Runs(now, options.runs, () => settings.requestMs); vault.consoleReadsSecrets = options.consoleReadsSecrets === true;
  const consoleErase = options.consoleErase ?? process.platform !== "win32";
  const language = () => settings.get().language === "system" ? Intl.DateTimeFormat().resolvedOptions().locale : settings.get().language;
  // What lets the vault open without the master password goes together when its key or owner changes.
  const newSync = () => new Sync(home, vault, now, async () => { await hello.disable(); await remote.dropUnlock(); }, logger, language);
  let sync = newSync();
  const unlocked = () => { try { vault.memory.get(vault.memory.ticket()); return true; } catch { return false; } };
  // Closed to view, the key answers requests and an app that asks to see is asked for an unlock as if Vault were locked.
  const viewable = () => unlocked() && !vault.memory.closed;
  const starter = appStarter(home, lifecycle, now);
  // What is approved in advance is made after the phones below, which it tells; until then nothing is asked of it.
  let advance: Advance | undefined;
  const prompts = new Prompts(now, runs, { unlocked, viewable, start: () => { starter.start(); remote.wake(); }, claim: () => advance?.claim() }, options.prompts, () => settings.requestMs);
  let remote: Remote; try { remote = new Remote({ apps, vault, prompts, runs, home, now, log: logger, unlocked, serial: run => serial(run), erasing: () => erase.active || !!stopping, unlockedByPhone: () => { lifecycle.proved(); scheduleSync(0); checkSync(); }, standingMs: () => settings.phoneMs, viewable, advance: () => advance!, allowMinutes: () => settings.value.allowMinutes }, options.remote); } catch (error) { release(); throw error; }
  const advancing = advance = new Advance({ apps, vault, prompts, runs, home, now, log: logger, serial: run => serial(run), describe: prompt => describe(prompt, remote.computer), changed: () => remote.changed(), ended: () => lifecycle.settle(), told: (entry, createdAt, expiresAt) => remote.automatic(entry, createdAt, expiresAt) });
  apps.lending = lifecycle.kept = () => advancing.alive(); lifecycle.phoneHolds = () => remote.holds(); lifecycle.onClosed = () => advancing.closed();
  settings.name = remote.computer;
  lifecycle.onGone = app => { if (app === "vault-app") starter.left(prompts.pending().length > 0); };
  lifecycle.lockWithLastApp = settings.get().lockWithLastApp; lifecycle.setApprove(settings.approveMs);
  // A choice made here or taken from the sync applies at once. A confirmation that already ran out is closed under the old times first, so a longer one never revives it.
  let appliedIdle = settings.value.idleMinutes;
  settings.onChange = when => {
    if (when === "before") { lifecycle.proofValid(); remote.lapse(); return; }
    if (settings.value.idleMinutes !== appliedIdle) { appliedIdle = settings.value.idleMinutes; vault.memory.setIdle(settings.idleMs); }
    lifecycle.lockWithLastApp = settings.value.lockWithLastApp; lifecycle.setApprove(settings.approveMs);
  };
  vault.memory.onOpen = () => {
    if (erase.active) { vault.memory.lock(); return; }
    prompts.opened(); remote.opened(); void advancing.opened().catch(() => undefined); void serial(() => erase.active ? Promise.resolve() : vault.picks.recover(apps, vault));
  };
  // While a pulse applies remote changes the shared queue is held, so a person's reads and entry writes answer beside it. The pulse waits for them before it replaces the store, and starts over when a write landed after it read the store.
  const beside = new Set(["/v1/status", "/v1/entries", "/v1/entries/get", "/v1/logins", "/v1/logins/all", "/v1/logins/get", "/v1/keys"]), writes = new Set(["/v1/entries", "/v1/entries/remove"]), settled: (() => void)[] = []; let readers = 0;
  const quiet = () => readers ? new Promise<void>(done => { settled.push(done); }) : Promise.resolve();
  const limits = new Map<string, { start: number; count: number }>(); let port = 0, pending = 0, stopping: Promise<void> | undefined, queue: Promise<unknown> = Promise.resolve();
  const waiting = new Map<string, number>();
  // Recovery of the pick journal runs here, in the queue the routes use, so it never interleaves with a key read, a grant or an approval.
  // A route's turn in that queue. It can be left while a person answers Windows and taken again after, so nobody else waits for them.
  const turn = async () => { let leave!: () => void; const before = queue.catch(() => undefined); queue = new Promise<void>(done => { leave = done; }); await before; return leave; };
  const serial = <T>(run: () => Promise<T>) => { const next = queue.catch(() => undefined).then(run); queue = next; return next; };
  const ssh = sshAgent(vault, prompts, serial, logger, () => { lifecycle.check(false); return !stopping && !erase.active; });
  { const before = vault.memory.onLock; vault.memory.onLock = () => { try { before?.(); } finally { ssh.locked(); advancing.locked(); prompts.locked(); remote.locked(); void serial(() => erase.active ? Promise.resolve() : vault.dropUnbound()).catch(() => undefined); } }; }
  const standard = "\\\\.\\pipe\\openssh-ssh-agent", testing = process.env.NODE_ENV === "test" || !!process.env.NODE_TEST_CONTEXT;
  const name = process.env.VAULT_SSH_PIPE ?? (testing ? "" : standard);
  const pipe = name && !(testing && name.toLowerCase() === standard) ? new SshPipe(name, (...args) => prompts.sshRequest(() => ssh.request(...args)), home) : undefined;
  // Vault's own pipe always listens beside the standard one, so a host can name it with IdentityAgent while another program, such as 1Password, holds the standard pipe.
  const ownName = process.env.VAULT_SSH_OWN_PIPE ?? (testing ? "" : "\\\\.\\pipe\\vault-ssh-agent");
  const own = ownName && ownName.toLowerCase() !== standard && ownName.toLowerCase() !== name.toLowerCase() ? new SshPipe(ownName, (...args) => prompts.sshRequest(() => ssh.request(...args)), home) : undefined;
  const ownLine = own ? ownName.replace(/\\/g, "/") : null;
  const sshStatus = async (retry: boolean) => {
    if (retry && !stopping) await Promise.all([pipe?.start(), own?.start()]);
    return { busy: pipe?.busy ?? false, own: own && !own.busy ? ownLine : null };
  };
  let syncDue = now() + SYNC_PULSE_MS, syncQueued = 0, feedDue = 0, feedErrors = 0, reconciled = 0, quantumMode = false, feed: AbortController | null = null;
  const inFlight = new Map<AbortController, Promise<void>>();
  const quiesceForErase = async () => {
    vault.memory.lock(); feed?.abort(); prompts.cancelForErase(); remote.stop();
    for (const controller of inFlight.keys()) controller.abort();
    await Promise.all([queue.catch(() => undefined), ...inFlight.values(), runs.cancelForErase(), sync.quiesceForErase(), advancing.settle()]);
    await remote.settle();
    sync.stop();
    vault.memory.lock();
    await vault.picks.drain();
  };
  const erase = new Erase(home, now, vault, apps, hello, {
    sync: () => sync, word: () => /^es(?:-|$)/i.test(language()) ? "BORRAR" : "DELETE",
    // This computer's own record leaves the sync with it, as far as the sync answers in a few seconds.
    retire: async () => { if (unlocked()) await Promise.race([serial(async () => { if (unlocked()) await sync.retire(); }), new Promise(done => setTimeout(done, 8000).unref())]).catch(() => undefined); },
    quiesce: quiesceForErase,
    resume: () => { prompts.stopped = false; },
    reset: async () => {
      sync = newSync(); bindSync();
      for (const app of apps.list()) if (app.id !== "vault-app") lifecycle.revoke(app.id);
      prompts.asked.clear(); prompts.denied.clear(); prompts.stopped = false; runs.batches.clear(); advancing.forget();
      vault.lastRead.clear(); vault.cosmicTicket = null;
      await vault.picks.load(home, () => {});
    },
  });
  const scheduleSync = (delay: number) => { syncDue = Math.min(syncDue, now() + delay); };
  const checkSync = () => {
    if (stopping || erase.active) return;
    try { vault.memory.get(vault.memory.ticket()); } catch { feed?.abort(); return; }
    const watching = sync.watch(); if (!watching) { feed?.abort(); if (quantumMode) scheduleSync(SYNC_PULSE_MS); } quantumMode = !!watching;
    if (syncQueued || pending >= 20) return;
    const pull = (changed?: { datasetId: string; cursor: number; reset?: boolean }) => {
      syncQueued++; syncDue = sync.watch() && !sync.folder() ? Infinity : now() + SYNC_PULSE_MS;
      const run = queue.catch(() => undefined).then(async () => { if (stopping || erase.active || !unlocked()) return; if (sync.moveActive()) { scheduleSync(SYNC_WRITE_MS); return; } await sync.resumeLocalCleanup(); if ((await sync.status()).configured) { try { await sync.pulse(); } catch (error) { const code = (error as ServiceError).code; if (code === "sync_changed") scheduleSync(SYNC_WRITE_MS); else if (!["sync_plan_required", "sync_storage_full"].includes(code)) throw error; } reconciled = now(); if (changed) sync.acknowledge(changed.datasetId, changed.cursor, changed.reset); } }); queue = run;
      void run.catch(() => undefined).finally(() => { syncQueued--; }); return run;
    };
    if (now() >= syncDue) { void pull(); return; }
    if (!watching || feed || now() < feedDue) return;
    const controller = new AbortController(); feed = controller;
    void sync.changes(controller.signal).then(async result => { if (controller.signal.aborted || stopping || !unlocked() || sync.watch()?.datasetId !== result.datasetId) return; feedDue = now() + Math.max(0, result.retryAfter); if (result.reset || result.changed || now() - reconciled >= SYNC_PULSE_MS) await pull(result); else { const run = queue.catch(() => undefined).then(() => { if (!controller.signal.aborted && !stopping && unlocked()) sync.acknowledge(result.datasetId, result.cursor, result.reset); }); queue = run; await run; } feedErrors = 0; }).catch(error => { if (!controller.signal.aborted && !stopping) { sync.feedFailure(error); feedDue = now() + Math.max(Number((error as { retryAfter?: number }).retryAfter) || 0, Math.min(SYNC_PULSE_MS, 1000 * 2 ** Math.min(feedErrors++, 6))); } }).finally(() => { if (feed === controller) feed = null; });
  };
  function bindSync() {
    sync.quiet = quiet; sync.choices = settings;
    sync.onResume = () => { feedErrors = 0; feedDue = now(); scheduleSync(0); checkSync(); };
  }
  bindSync();
  try {
    if (!await erase.recover()) { recoverSync(home); await sync.load(); }
    if (!erase.active) await vault.picks.load(home, outcome => { try { logger("pick_journal", { outcome }); } catch { /* the log is not what blocks the start */ } });
  } catch (error) { vault.memory.lock(); release(); throw error; }
  if (!erase.active) void serial(() => vault.picks.recover(apps, vault));
  const take = (actor: string, max: number) => {
    let bucket = limits.get(actor); if (!bucket || now() - bucket.start >= 60000) { bucket = { start: now(), count: 0 }; limits.set(actor, bucket); }
    if (++bucket.count > max) throw new ServiceError("rate_limited", 429);
  };
  const audit = (outcome: string, requestId: string, actor = "unknown", name = "request") => logger(name.startsWith("cosmic_password_") ? name : "request", { actor, source: "loopback", outcome, requestId });
  const server = http.createServer((request, response) => {
    const requestId = randomUUID(); let app: AppView | undefined, event = "request", audited = false, quietAudit = false, handled = false;
    void (async () => {
      if (stopping) throw new ServiceError("unavailable", 503);
      if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(request.headers.host ?? "")) throw new ServiceError("bad_host", 421);
      if (request.headers.origin !== undefined || String(request.headers["sec-fetch-site"] ?? "").toLowerCase() === "cross-site") throw new ServiceError("browser_refused", 403);
      if (!request.url?.startsWith("/") || request.url.startsWith("//")) throw new ServiceError("invalid");
      const url = new URL(request.url, `http://127.0.0.1:${port}`);
      let routeId: string | undefined;
      const matchesPath = table.filter(route => { if (!route.path.includes("{id}")) return route.path === url.pathname; const [before, after] = route.path.split("{id}"); if (!url.pathname.startsWith(before) || !url.pathname.endsWith(after)) return false; const value = url.pathname.slice(before.length, -after.length); if (!appIdPattern.test(value)) return false; routeId = value; return true; });
      if (!matchesPath.length) throw new ServiceError("not_found", 404);
      const route = matchesPath.find(route => route.method === request.method); if (!route) throw new ServiceError("method_not_allowed", 405);
      const eraseRoute = ["/v1/erase", "/v1/erase/approval", "/v1/operations", "/v1/operations/control"].includes(route.path);
      quietAudit = eraseRoute || erase.active;
      event = ({ "/v1/sync": "sync_status", "/v1/sync/setup": "sync_setup", "/v1/sync/join": "sync_join", "/v1/sync/now": "sync_now", "/v1/sync/conflicts": "sync_conflicts", "/v1/sync/conflicts/restore": "sync_restore", "/v1/sync/conflicts/dismiss": "sync_dismiss", "/v1/sync/leave": "sync_leave", "/v1/apps/register": "app_register", "/v1/apps/{id}/allow": "app_allow", "/v1/apps/approve": "app_allow", "/v1/apps/{id}/revoke": "app_revoke", "/v1/apps/permissions/import": "app_permission", "/v1/apps/permissions/import/hello": "app_permission", "/v1/unlock": "unlock", "/v1/recover": "recovery", "/v1/create": "create", "/v1/lock": "lock", "/v1/import": "import", "/v1/import/env": "import", "/v1/export": "export", "/v1/restore": "restore", "/v1/export/file": "export", "/v1/entries/reveal": "reveal", "/v1/restore/file": "restore", "/v1/runs": "run_request", "/v1/runs/approve": "run_approve", "/v1/runs/approve/hello": "run_approve", "/v1/runs/reject": "run_reject", "/v1/keys/pick": "pick_request", "/v1/keys/pick/cancel": "pick_cancel", "/v1/keys/pick/approve": "pick_approve", "/v1/keys/pick/approve/hello": "pick_approve", "/v1/apps/permissions/import/request": "permission_request", "/v1/prompts/unlock": "prompt_unlock", "/v1/prompts/dismiss": "prompt_dismiss", "/v1/prompts/approve-all": "prompt_batch", "/v1/remote/pair/start": "remote_pair", "/v1/remote/pair/cancel": "remote_pair", "/v1/remote/phones/remove": "remote_unpair", "/v1/remote/phones/unlock": "remote_unlock_set", "/v1/settings": "settings", "/v1/cosmic/password/status": "cosmic_password_status", "/v1/cosmic/password/read": "cosmic_password_read", "/v1/approvals/all": "approve_all", "/v1/approvals/stop": "approve_all", "/v1/approvals/always/revoke": "approve_always" } as Record<string, string>)[route.method !== "GET" || route.path.startsWith("/v1/sync") ? route.path : ""] ?? "request";
      const authorization = request.headers.authorization ?? "";
      // What comes without a known key shares one limit. An app with its key has its own below, so nothing else on the computer can use it up, and asking whether Vault is there or locking it is never refused.
      const open = route.path === "/v1/health" || route.path === "/v1/lock";
      if (!open && !(authorization.startsWith("Bearer ") && apps.byToken(authorization.slice(7))?.status === "granted")) take("local", 600);
      // `first`: true when the app still waits for permission and this route would serve it once allowed; the caller then raises its card.
      const authenticate = (first = false) => {
        if (route.access === "bootstrap") { if (!authorization.startsWith("Bootstrap ") || !matches(authorization.slice(10), bootstrap)) throw new ServiceError("unauthenticated", 401); }
        else if (route.access !== "public") {
          app = authorization.startsWith("Bearer ") ? apps.byToken(authorization.slice(7)) : undefined;
          if (!app) throw new ServiceError("unauthenticated", 401);
          if (app.status === "revoked") throw new ServiceError(app.status, 403);
          // The call that waits for the card's answer, and an app's view of itself, are served while it waits. The wait for its own card also
          // answers an agent once allowed, which otherwise only proposes runs.
          const waits = route.path === "/v1/prompts/wait", card = waits ? prompts.asked.get((url.searchParams.get("id") ?? "").toLowerCase()) : undefined;
          const own = card?.kind === "app" && card.app.id === app.id || app.status === "pending" && (waits || route.path === "/v1/apps/self");
          const secretBearing = /^\/v1\/(?:entries|logins|chunks|env|import|export|restore|runs|sync)(?:\/|$)/.test(route.path) || route.path.startsWith("/v1/apps/permissions/");
          const cosmicPath = route.path === "/v1/cosmic/password/status" || route.path === "/v1/cosmic/password/read";
          const refused = blocked(app) || route.access === "manage" && !manages(app) || isAgent(app) && route.access !== "run" && !own || isBrowser(app) && !BROWSER_ROUTES.has(`${route.method} ${route.path}`) || app.id === "lyra" && secretBearing || app.id === "hivem1nd" && secretBearing || cosmicPath && !cosmicCaller(app);
          // A pending app hears `pending` as before; a route it could never use raises no card.
          if (app.status === "pending" && !own) { if (first && !refused) return true; throw new ServiceError("pending", 403); }
          if (refused) throw new ServiceError("forbidden", 403);
        }
        return false;
      };
      // The window asks several things for each screen it opens, so a person who moves fast through it never meets the limit meant for other apps.
      let held = authenticate(true); if (!open) take(app?.id ?? route.access, route.access === "bootstrap" ? 30 : app?.id === "vault-app" ? 960 : 240);
      if (held) {
        // Opened here only, once a request and after the limits. A program that only looks (its status, its presence) or locks raises no card.
        let card: string | null = null;
        const looks = ["/v1/status", "/v1/apps/present", "/v1/apps/leave", "/v1/lock"].includes(route.path);
        // Some routes also restrict the caller inside their handler. Asking for those cannot help an ordinary app.
        const restricted = route.path === "/v1/env" && app!.id !== "nova" || route.path.startsWith("/v1/keys") && !keyReader(app!)
          || route.access === "run" && !isAgent(app!) && !route.path.startsWith("/v1/runs");
        if (!looks && !restricted && !erase.active && (await vault.store.envelope()).state && !erase.active && !stopping) {
          // Permission may have arrived while the store was being read. In that case serve this call as usual.
          if (authenticate(true)) card = prompts.access(app!);
          else held = false;
        }
        if (held) throw new ServiceError("pending", 403, card ? { prompt: card } : {});
      }
      // Whoever answers an erase that stopped has to be present: the Vault app and, where there is none, the command line.
      const guardErase = () => {
        if (erase.active && !eraseRoute && route.path !== "/v1/health" && !(route.path === "/v1/apps/present" && (app?.id === "vault-app" || consoleErase && app?.id === "vault-cli"))) throw new ServiceError("erase_in_progress", 409);
      };
      guardErase();
      if (route.path === "/v1/entries/reveal") take(`reveal:${app!.id}`, 12);
      if (route.path === "/v1/erase") take(`erase:${route.method}:${app!.id}`, 12);
      if (route.path === "/v1/cosmic/password/status" || route.path === "/v1/cosmic/password/read") { take(`cosmic:${app!.id}`, 60); take("cosmic", 120); }
      const cap = ["/v1/import", "/v1/import/env", "/v1/restore"].includes(route.path) ? 12 * 1024 * 1024 : route.path === "/v1/import/commit" ? 1024 * 1024 : route.path === "/v1/chunks" ? 4 * 1024 * 1024 : route.path === "/v1/entries/ask/answer" ? 3 * 1024 * 1024 : 256 * 1024;
      const taken = takePass(route, await readBody(request, cap)), { keep, pass } = taken, { body, allow } = takeAllow(route, taken.body); validateInput(route, body, url.searchParams);
      // `aside` runs what waits for the person without holding the queue; a route that holds none runs it as it is.
      const execute = async (aside: <T>(wait: () => Promise<T>) => Promise<T> = wait => wait()) => {
        const hold = !route.path.startsWith("/v1/cosmic/password/");
        authenticate(); guardErase(); lifecycle.check(hold);
        const refuseClosed = () => { if (vault.memory.closed && !servedClosed(route)) throw new ServiceError("locked", 423); };
        refuseClosed();
        // Only the console holds a pass of its own.
        if (keep && app?.id !== "vault-cli") throw new ServiceError("invalid");
        const detached = new AbortController();
        if (["/v1/sync/quantum/wait", "/v1/export/file", "/v1/entries/reveal", ...WAITS].includes(route.path)) {
          const detach = () => { if (!response.writableEnded) detached.abort(); };
          request.once("aborted", detach); response.once("close", detach);
          if (request.aborted || response.destroyed) detach();
        }
        // Windows Hello waits for the person, up to two minutes: its window goes when whoever asked goes, or when the work is called off.
        const asked = new AbortController();
        if (Object.hasOwn(body as object, "hwnd") || Object.hasOwn(((body as { proof?: unknown }).proof ?? {}) as object, "hwnd")) {
          const left = () => { if (!response.writableEnded) asked.abort(); };
          response.once("close", left); detached.signal.addEventListener("abort", left, { once: true });
          if (response.destroyed || detached.signal.aborted) left();
        }
        // A route may write its own outcome line (`last`); then neither the generic success line nor the generic error line is added.
        const caller = eraseRoute || route.path.startsWith("/v1/local/") ? `${app?.id}:${createHash("sha256").update(authorization).digest("hex")}` : "";
        const context = { audit: (outcome = "allowed", last = true, name = event) => { if (!quietAudit && !erase.active) logger(name, { actor: app?.id ?? "unknown", source: "loopback", outcome, requestId }); if (last) audited = true; }, caller, app, apps, vault, lifecycle, runs, sync, prompts, settings, remote,
          erase, advance: advancing, sshStatus, hello: { ...hello, ...hello.forRequest(asked.signal, aside) }, body: body as Record<string, unknown>, query: url.searchParams, id: routeId, idleMs: vault.memory.idle ?? idleMs, signal: detached.signal, keep, pass } as Context;
        const waiter = WAITS.includes(route.path) ? app!.id : undefined;
        if (waiter) { const open = waiting.get(waiter) ?? 0; if (open >= APP_WAITS) throw new ServiceError("busy", 503); waiting.set(waiter, open + 1); }
        let done: (() => void) | undefined;
        if (!eraseRoute && route.path !== "/v1/health" && route.path !== "/v1/apps/present") inFlight.set(detached, new Promise(resolve => { done = resolve; }));
        try {
          handled = true;
          // A choice beyond "once" is checked before anything is approved, and applied after the route's own proof and work.
          const choice = choiceOf(allow); let subject: Subject | null = null;
          if (choice) {
            allowedBy(app!, body as Record<string, unknown>);
            subject = advancing.subject((body as Record<string, unknown>).requestId ?? (body as Record<string, unknown>).id);
            await advancing.check(choice, subject);
          }
          let result = await route.handle(context);
          if (choice && !await advancing.grant(choice, subject!)) result = { ...result as object, kept: false };
          if (context.issued) result = { ...result as object, pass: context.issued };
          guardErase();
          if (route.method === "POST" && ["/v1/create", "/v1/restore", "/v1/restore/file", "/v1/sync/join", "/v1/local/join"].includes(route.path)) {
            try { await erase.forgetCompleted(); } catch { /* The completed operation is still safe to read. */ }
          }
          if (route.path === "/v1/apps/present" && app?.id === "vault-app") starter.connected();
          if (["/v1/unlock", "/v1/unlock/hello", "/v1/recover"].includes(route.path)) scheduleSync(0);
          else if (route.method === "PUT" && route.path.startsWith("/v1/settings")) scheduleSync(SYNC_WRITE_MS);
          else if (route.method === "POST" && ["/v1/entries", "/v1/entries/remove", "/v1/import", "/v1/import/env", "/v1/restore", "/v1/restore/file", "/v1/sync/conflicts/restore", "/v1/keys/revoke", "/v1/signing/approve"].includes(route.path)) scheduleSync(SYNC_WRITE_MS);
          authenticate();
          if (hold) lifecycle.check(); else lifecycle.requirePresence(app!.id, false);
          // A response that contains values must still have a live key after async work.
          if (route.path === "/v1/cosmic/password/read") {
            vault.memory.get(vault.cosmicTicket ?? -1);
            if (!vault.memory.touch()) throw new ServiceError("locked", 423);
          }
          else if (["/v1/entries", "/v1/entries/get", "/v1/logins", "/v1/logins/all", "/v1/logins/get", "/v1/env", "/v1/export", "/v1/keys/read", "/v1/ssh/key"].includes(route.path)) { vault.memory.get(vault.memory.ticket()); refuseClosed(); }
          if (!audited) context.audit();
          const operation = eraseRoute && result && typeof result === "object" && "state" in result ? result as { state: string } : null;
          respond(response, operation && ["running", "approval"].includes(operation.state) ? 202 : 200, result);
          if (["/v1/unlock", "/v1/unlock/hello", "/v1/recover"].includes(route.path)) checkSync();
        } finally { inFlight.delete(detached); done?.(); if (waiter) waiting.set(waiter, waiting.get(waiter)! - 1); }
      };
      // Lock and presence departures invalidate in-flight key work immediately; a long poll must not hold the queue.
      const dismissSsh = route.path === "/v1/prompts/dismiss" && prompts.asked.get(String((body as { id: unknown }).id).toLowerCase())?.kind === "ssh";
      if (dismissSsh || eraseRoute && !(route.path === "/v1/erase" && route.method === "GET") || route.path.startsWith("/v1/remote/") || ["/v1/lock", "/v1/apps/leave", "/v1/apps/present", "/v1/sync/quantum/wait", "/v1/sync/quantum/acceptance/cancel", "/v1/health"].includes(route.path) || route.method === "GET" && (route.path.startsWith("/v1/prompts") || WAITS.includes(route.path))) await execute();
      else if (route.method === "GET" && route.path === "/v1/local") await execute();
      else if (route.method === "GET" ? (syncQueued > 0 || sync.pulsing > 0) && beside.has(route.path) : sync.pulsing > 0 && route.method === "POST" && writes.has(route.path)) { readers++; try { await execute(); } finally { if (route.method !== "GET") sync.touched++; if (!--readers) settled.splice(0).forEach(done => done()); } }
      else {
        if (pending >= 20) throw new ServiceError("busy", 503); pending++;
        const enqueued = now(); let leave = await turn();
        try {
          if (now() - enqueued > 30000 || stopping) throw new ServiceError("busy", 503);
          await execute(async wait => {
            leave();
            try { return await wait(); } finally { leave = await turn(); if (stopping) throw new ServiceError("unavailable", 503); authenticate(); guardErase(); }
          });
        } finally { leave(); pending--; }
      }
    })().catch(error => {
      const mapped = error instanceof ServiceError ? error : error instanceof VaultError ? new ServiceError(error.code, ({ invalid: 400, locked: 423, conflict: 409, unavailable: 503, not_found: 404, limited: 429 })[error.code]) : error instanceof Error && error.message === "locked" ? new ServiceError("locked", 423) : new ServiceError("internal", 500);
      try { if (!audited && !quietAudit && !erase.active && mapped.code !== "erase_in_progress") audit(mapped.code, requestId, app?.id, event); } catch { vault.memory.lock(); }
      const answer = (headers: Record<string, string>) => { if (!response.headersSent && !response.destroyed) respond(response, mapped.status, { error: { code: mapped.code, message: "Vault could not complete the request.", fields: mapped.fields, requestId } }, { ...mapped.status === 429 ? { "Retry-After": "60" } : {}, ...headers }); };
      // A refusal given before the route's handler gives its connection back, so a program that keeps asking cannot fill them. A body still on its way is read first: closing over it would lose the answer.
      if (handled || mapped.code === "too_large") answer({});
      else if (request.complete) answer({ Connection: "close" });
      else request.once("end", () => answer({ Connection: "close" }));
      request.resume();
    });
  });
  server.headersTimeout = 10000; server.requestTimeout = 30000; server.maxConnections = 64;
  server.on("clientError", (_error, socket) => { if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
  // While an SSH pipe is held the service is the SSH agent, and an agent stays up: a request can come at any time and must reach the person.
  // A request that waits keeps the service up as long as it waits: its asker is still there to hear the answer.
  async function checkLifecycle() { if (!erase.active && !runs.busy() && !prompts.pending(true).length && !agentHeld() && lifecycle.shouldExit()) await shutdown(); }
  function agentHeld() { return !!pipe || !!own; }
  // A pipe whose helper ended (it crashed, or another program held the name and let it go) is served again, at most every 10 seconds.
  let pipesTried = 0;
  function keepPipes() {
    if (stopping || erase.active || now() - pipesTried < 10000) return;
    if ((pipe && !pipe.listening) || (own && !own.listening)) { pipesTried = now(); void Promise.all([pipe && !pipe.listening ? pipe.start() : undefined, own && !own.listening ? own.start() : undefined]).catch(() => undefined); }
  }
  const timer = setInterval(() => { if (!erase.active) advancing.standing(); checkSync(); keepPipes(); starter.retry(prompts.pending().length > 0); void checkLifecycle().catch(() => { process.exitCode = 1; }); }, 1000); timer.unref();
  async function shutdown() {
    if (stopping) return stopping;
    vault.memory.lock(); feed?.abort(); clearInterval(timer); runs.stopAll(); pipe?.close(); own?.close(); prompts.stop(); remote.stop(); sync.stop();
    stopping = (async () => {
      try { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await erase.stop(); await queue.catch(() => undefined); await advancing.settle(); await remote.settle(); await vault.picks.settle(); }
      finally { await rm(recordPath, { force: true }); release(); process.off("SIGINT", signal); process.off("SIGTERM", signal); }
    })(); return stopping;
  }
  const signal = () => { void shutdown().catch(() => { process.exitCode = 1; }); };
  try {
    await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", () => { server.off("error", fail); done(); }); }); port = (server.address() as { port: number }).port;
    await atomicJson(recordPath, { version: 1, pid: process.pid, port, serviceVersion: "0.1.0", startedAt: new Date(now()).toISOString() }); process.on("SIGINT", signal); process.on("SIGTERM", signal);
  } catch (error) { clearInterval(timer); server.close(); server.closeAllConnections(); release(); throw error; }
  await Promise.all([pipe?.start(), own?.start()]);
  return { home, port, server, vault, apps, lifecycle, runs, get sync() { return sync; }, prompts, settings, remote, advance: advancing, serial, checkSync, checkLifecycle, shutdown };
}
