import { writeFile, rename, rm, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolveHome, appIdPattern, serviceEnv } from "./paths.ts";
import { privateDirectoryAsync, privateFileAsync } from "./private.ts";
import { readCapped, readFirstLine, FILE_CAP } from "./files.ts";
import { VaultClientError } from "./errors.ts";
import { isConfirmMinutes, isRequestMinutes, isSettingsChange } from "./settings.ts";
import { isPromptId, isReason } from "./prompts.ts";
/** The counts of a full-Vault failure, only when each is a plain number. */
const counts = (fields: unknown): Record<string, string> => Object.fromEntries(Object.entries(fields && typeof fields === "object" ? fields : {}).filter(([key, value]) => ["entries", "held", "limit"].includes(key) && typeof value === "string" && /^\d{1,7}$/.test(value))) as Record<string, string>;
import { installedApp } from "./app.ts";
import { recoveryKit } from "./kit.ts";
import type { ApiKey, ApiKeyUsage, ApiKeyValue, AppView, Backup, Client, ConnectOptions, CosmicPasswordStatus, CosmicPasswordValue, EntryRow, EnvImportCount, ImportCount, InstallRecord, LoginSummary, PickOptions, Prompt, PromptState, PromptTicket, PromptWait, RunProgress, RunSummary, ServiceRecord, SettingsView, Status, SyncStatus, SyncConflict, TokenStore } from "./types.ts";
export type * from "./types.ts";
export { VaultClientError, resolveHome, readCapped, readFirstLine, FILE_CAP, installedApp, recoveryKit };
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
function cosmicStatus(value: unknown): CosmicPasswordStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new VaultClientError("unavailable");
  const keys = Object.keys(value), state = (value as { state?: unknown }).state;
  if (keys.length !== 1 || keys[0] !== "state" || (state !== "available" && state !== "locked" && state !== "none")) throw new VaultClientError("unavailable");
  return { state };
}
function cosmicValue(value: unknown): CosmicPasswordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new VaultClientError("unavailable");
  const keys = Object.keys(value), password = (value as { password?: unknown }).password;
  if (keys.length !== 1 || keys[0] !== "password" || typeof password !== "string") throw new VaultClientError("unavailable");
  return { password };
}
async function request<T>(record: ServiceRecord, method: string, route: string, auth?: string, body?: string, timeout = 15000, signal?: AbortSignal): Promise<T> {
  try {
    const response = await fetch(`http://127.0.0.1:${record.port}${route}`, { method, redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout), headers: { ...(auth ? { Authorization: auth } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body }) });
    const reader = response.body?.getReader(); if (!reader) throw new VaultClientError("unavailable");
    const parts: Uint8Array[] = []; let size = 0;
    try {
      for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.length; if (size > 16 * 1024 * 1024) { await reader.cancel(); throw new VaultClientError("too_large"); } parts.push(next.value); }
      const value = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (!response.ok) { const code = typeof value?.error?.code === "string" ? value.error.code : "unavailable"; throw new VaultClientError(code, (code === "key_approval_required" || code === "pending") && isPromptId(value?.error?.fields?.prompt) ? { prompt: value.error.fields.prompt } : code === "vault_full" ? { fields: counts(value?.error?.fields) } : undefined); }
      return value as T;
    } finally { reader.releaseLock(); }
  } catch (error) { if (signal?.aborted) throw new VaultClientError("cancelled"); throw error instanceof VaultClientError ? error : new VaultClientError("unavailable"); }
}
export async function findService(home = resolveHome(), timeout = 1000): Promise<ServiceRecord | undefined> {
  try {
    const record = JSON.parse(await readCapped(join(home, "run", "service.json"), 4096)) as ServiceRecord;
    if (record.version !== 1 || !Number.isSafeInteger(record.pid) || record.pid < 1 || !Number.isSafeInteger(record.port) || record.port < 1 || record.port > 65535 || record.serviceVersion !== "0.1.0" || typeof record.startedAt !== "string") return undefined;
    const health = await request<{ ok: boolean; pid: number }>(record, "GET", "/v1/health", undefined, undefined, timeout);
    return health.ok && health.pid === record.pid ? record : undefined;
  } catch { return undefined; }
}
/** The person's proof as the body of a request carries it; the window sends none. */
const proven = (proof?: object) => proof === undefined ? {} : { proof };
/** Registers the app with the key only this Windows account reads, and keeps its token. */
async function register(record: ServiceRecord, home: string, app: ConnectOptions["app"], tokens: TokenStore) {
  const keyFile = join(home, "secrets", "bootstrap.key"); await privateFileAsync(keyFile, home);
  const key = await readCapped(keyFile, 43);
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new VaultClientError("unavailable");
  const result = await request<{ token: string; app: AppView }>(record, "POST", "/v1/apps/register", `Bootstrap ${key}`, JSON.stringify(app));
  await tokens.set(result.token); return result;
}
/** Whether the service of this home left a record and its process is alive, however slow it is to answer. */
async function serving(home: string): Promise<boolean> {
  let pid: unknown; try { pid = (JSON.parse(await readCapped(join(home, "run", "service.json"), 4096)) as ServiceRecord).pid; } catch { return false; }
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
/**
 * Locks a running service, for a program that only watches: it starts nothing and is never counted as a present app, so it keeps nothing open.
 * It asks again until the service says it locked: a busy service that answers late must not leave the vault open. The tries are counted, not timed, so they go on after the computer sleeps, and last longer than the minute a rate limit does.
 */
export async function lockRunning(home: string, app: ConnectOptions["app"], tokens: TokenStore = fileTokenStore(home, app.id), tries = 150, system = false): Promise<void> {
  home = resolve(home);
  for (let left = tries; ; left--) {
    const record = await findService(home, 10000);
    if (record) {
      try { await request(record, "POST", "/v1/lock", `Bearer ${await tokens.get() ?? (await register(record, home, app, tokens)).token}`, JSON.stringify(system ? { system: true } : {}), 10000); return; }
      catch (error) { if (left <= 1 || !(error instanceof VaultClientError) || !["unavailable", "busy", "rate_limited"].includes(error.code)) throw error; }
    } else if (!await serving(home)) return;
    else if (left <= 1) throw new VaultClientError("unavailable");
    await pause(500);
  }
}
/** What a service that already runs says of its state, for an icon that shows it; nothing when none runs or it does not know this app yet. It starts nothing. */
export async function statusRunning(home: string, app: ConnectOptions["app"], tokens: TokenStore = fileTokenStore(home, app.id)): Promise<Status | undefined> {
  home = resolve(home);
  const record = await findService(home, 2000), token = record && await tokens.get();
  if (!record || !token) return undefined;
  try { return await request(record, "GET", "/v1/status", `Bearer ${token}`, undefined, 10000) as Status; } catch { return undefined; }
}
const starting = new Map<string, Promise<ServiceRecord>>();
export async function ensureRunning(home = resolveHome(), timeout = 15000): Promise<ServiceRecord> {
  home = resolve(home);
  const found = await findService(home); if (found) return found;
  const pending = starting.get(home); if (pending) return pending;
  const operation = (async () => {
    let install: InstallRecord;
    try { install = JSON.parse(await readCapped(join(home, "install.json"), 16384)); }
    catch { throw new VaultClientError("not_installed"); }
    if (install.version !== 1 || typeof install.command !== "string" || !/^(?:[A-Za-z]:[\\/]|\/)/.test(install.command) || !Array.isArray(install.args) || install.args.length > 32 || !install.args.every(arg => typeof arg === "string" && arg.length < 4096) || [install.helper, install.app].some(path => path !== undefined && (typeof path !== "string" || !/^(?:[A-Za-z]:[\\/]|\/)/.test(path)))) throw new VaultClientError("invalid_install");
    const child = spawn(install.command, install.args, { shell: false, detached: true, windowsHide: true, stdio: "ignore", env: serviceEnv(home) });
    let failed = false; child.once("error", () => { failed = true; }); child.unref();
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (failed) break; const record = await findService(home); if (record) return record; await pause(100); }
    throw new VaultClientError("unavailable");
  })();
  starting.set(home, operation);
  try { return await operation; } finally { starting.delete(home); }
}
export function fileTokenStore(home: string, appId: string): TokenStore {
  if (!appIdPattern.test(appId)) throw new VaultClientError("invalid");
  const directory = join(resolve(home), "secrets", "clients"), filename = join(directory, `${appId}.token`);
  let prepared = false;
  const prepare = async () => { if (!prepared) { await privateDirectoryAsync(directory, home); prepared = true; } };
  return {
    async get() {
      await prepare();
      try { await lstat(filename); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw new VaultClientError("unavailable"); }
      await privateFileAsync(filename, home); const token = await readCapped(filename, 43); if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new VaultClientError("invalid"); return token;
    },
    async set(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new VaultClientError("invalid"); await prepare();
      const temporary = `${filename}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, token, { flag: "wx", mode: 0o600 }); await privateFileAsync(temporary, home); await rename(temporary, filename); } finally { await rm(temporary, { force: true }); }
    },
  };
}
export async function connect(options: ConnectOptions): Promise<Client> {
  if (!appIdPattern.test(options.app.id) || options.startTimeoutMs !== undefined && (!Number.isSafeInteger(options.startTimeoutMs) || options.startTimeoutMs < 1)) throw new VaultClientError("invalid");
  const home = resolve(options.home ?? resolveHome()), tokens = options.tokens ?? fileTokenStore(home, options.app.id);
  let record: ServiceRecord | undefined = await ensureRunning(home, options.startTimeoutMs);
  let token = await tokens.get(), granted = true, closed = false;
  if (!token) {
    const result = await register(record, home, options.app, tokens);
    token = result.token; granted = result.app.status === "granted";
  }
  // A call can wait up to 30 seconds behind a sync at the service before that answers "busy". Giving up sooner would report a failure for something still going to happen.
  const held = 35000;
  async function send<T>(method: string, route: string, body?: string, timeout = held, signal?: AbortSignal): Promise<T> {
    if (closed) throw new VaultClientError("closed");
    record ??= await ensureRunning(home, options.startTimeoutMs);
    try { return await request<T>(record, method, route, `Bearer ${token}`, body, timeout, signal); }
    catch (error) { if (error instanceof VaultClientError && error.code === "unavailable") record = undefined; throw error; }
  }
  const closing = new AbortController();
  let told = false;
  /** Waits for the person to answer the card of an app never allowed. */
  async function access(prompt: string, signal?: AbortSignal) {
    if (!told) { told = true; options.onAccess?.(prompt); }
    let state: PromptWait["state"] = "pending";
    while (state === "pending") state = (await send<PromptWait>("GET", `/v1/prompts/wait?id=${encodeURIComponent(prompt)}`, undefined, held, signal)).state;
    if (state !== "done") throw new VaultClientError(state === "expired" ? "expired" : "denied");
    granted = true;
    if (holds) await send("POST", "/v1/apps/present", JSON.stringify(presence()), 15000, signal);
  }
  async function call<T>(method: string, route: string, value?: unknown, timeout = held, signal?: AbortSignal): Promise<T> {
    // The caller can edit an entry while the card is up. Retry only the bytes sent the first time.
    const body = JSON.stringify(value);
    try { return await send<T>(method, route, body, timeout, signal); }
    catch (error) {
      if (!(error instanceof VaultClientError) || error.code !== "pending" || !error.prompt || options.waitForAccess === false) throw error;
      signal = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal;
      await access(error.prompt, signal);
      // A refused request was never run, whatever its body, so sending it again is safe.
      return send<T>(method, route, body, timeout, signal);
    }
  }
  const session = randomUUID(), presence = () => ({ session, ...options.requestOnly?.() ? { requestOnly: true } : {} });
  // An app that shows only a request window says so at every presence, so closing that window never locks the vault.
  const present = async () => {
    const result = await call<{ ok: true }>("POST", "/v1/apps/present", presence(), 15000);
    granted = true; return result;
  };
  // An agent never keeps Vault open; it only proposes runs and reads their masked output.
  const holds = options.app.kind !== "agent";
  // An app that still waits for permission is not counted as present, and connecting raises no card: its first real call does.
  if (granted && holds) await present().catch(error => { if (!(error instanceof VaultClientError) || error.code !== "pending") throw error; granted = false; });
  const heartbeatMs = options.heartbeatMs ?? 20000;
  if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs < 1 || heartbeatMs > 20000) throw new VaultClientError("invalid");
  const timer = holds ? setInterval(() => { if (!closed) void present().catch(() => undefined); }, heartbeatMs) : undefined; timer?.unref();
  // The console's confirmation (see `Client.confirmation`): the pass lives here and nowhere else.
  let keeping = false, pass: string | undefined;
  async function approving<T>(route: string, body: object, proved: boolean, timeout = held, signal?: AbortSignal): Promise<T> {
    try {
      const result = await call<T & { pass?: string }>("POST", route, keeping ? { ...body, keep: session, ...!proved && pass ? { pass } : {} } : body, timeout, signal);
      if (typeof result?.pass === "string") { pass = result.pass; delete result.pass; }
      return result;
    } catch (error) { if (error instanceof VaultClientError && error.code === "proof_required") pass = undefined; throw error; }
  }
  const chosen = (allow?: string) => allow === undefined || allow === "once" ? {} : { allow };
  const appId = (id: string) => { if (!appIdPattern.test(id)) throw new VaultClientError("invalid"); return id; };
  const appPath = (id: string) => `/v1/apps/${appId(id)}`, named = (app?: string) => app === undefined ? {} : { app: appId(app) };
  const promptId = (id: string) => { if (!isPromptId(id)) throw new VaultClientError("invalid"); return id; };
  return {
    status: () => call<Status>("GET", "/v1/status"), create: password => call("POST", "/v1/create", { password }),
    erase: {
      preview: () => call("GET", "/v1/erase", undefined, 120000),
      start: (input, proof) => call("POST", "/v1/erase", proof === undefined ? input : { ...input, proof }, 120000),
      progress: id => call("GET", id === undefined ? "/v1/operations" : `/v1/operations?id=${promptId(id)}`),
      control: (id, action) => call("POST", "/v1/operations/control", { id: promptId(id), action }, 120000),
      approval: id => call("GET", `/v1/erase/approval?id=${promptId(id)}`),
    },
    local: {
      status: () => call("GET", "/v1/local", undefined, 35000),
      inspect: (path, purpose) => call("POST", "/v1/local/inspect", { path, purpose }, 120000),
      change: (selection, revision, proof) => call("POST", "/v1/local/change", { selection, revision, ...proven(proof) }, 600000),
      default: (revision, proof) => call("POST", "/v1/local/default", { revision, ...proven(proof) }, 600000),
      retry: revision => call("POST", "/v1/local/retry", { revision }, 600000),
      join: (selection, secret) => call("POST", "/v1/local/join", { ...secret, selection }, 600000),
    },
    account: {
      status: () => call("GET", "/v1/account", undefined, 120000),
      disconnect: (options, proof) => call("POST", "/v1/account/disconnect", { ...options, ...proof === undefined ? {} : { proof } }, 600000),
    },
    sync: {
      status: () => call<SyncStatus>("GET", "/v1/sync", undefined, held), setup: (folder, proof) => call<SyncStatus>("POST", "/v1/sync/setup", { folder, ...proven(proof) }, 130000), join: (folder, credentials) => call<SyncStatus>("POST", "/v1/sync/join", { folder, ...credentials }, 130000),
      quantum: {
        signIn: (api, site, proof) => call<{ url: string; id: string }>("POST", "/v1/sync/quantum/signin", { api, site, ...proven(proof) }, proof ? 130000 : held),
        acceptance: () => call<{ url: string; id: string }>("POST", "/v1/sync/quantum/acceptance", {}, held),
        poll: (id, signal) => call<{ pending: true } | { account: string }>("POST", "/v1/sync/quantum/wait", { id }, held, signal),
        async wait(id) { for (;;) { const result = await call<{ pending: true } | { account: string }>("POST", "/v1/sync/quantum/wait", { id }, held); if ("account" in result) return result; } },
        cancelAcceptance: id => call<{ ok: true }>("POST", "/v1/sync/quantum/acceptance/cancel", { id }, held),
        account: () => call<{ account: string; datasets: number }>("POST", "/v1/sync/quantum/account", {}, held),
        signOut: proof => call("POST", "/v1/sync/quantum/signout", proven(proof), proof ? 130000 : held),
      },
      setupQuantum: proof => call<SyncStatus>("POST", "/v1/sync/setup", { quantum: true, ...proven(proof) }, 130000), joinQuantum: credentials => call<SyncStatus>("POST", "/v1/sync/join", { quantum: true, ...credentials }, 130000), switchToQuantum: proof => call<SyncStatus>("POST", "/v1/sync/switch", proven(proof), 130000),
      now: () => call<SyncStatus>("POST", "/v1/sync/now", {}, 130000), conflicts: () => call<SyncConflict[]>("GET", "/v1/sync/conflicts"), restore: (id, proof) => call("POST", "/v1/sync/conflicts/restore", { id, ...proven(proof) }, proof ? 130000 : undefined), dismiss: (id, proof) => call("POST", "/v1/sync/conflicts/dismiss", { id, ...proven(proof) }, proof ? 130000 : undefined), leave: (remove, proof) => call("POST", "/v1/sync/leave", { remove, ...proof === undefined ? {} : { proof } }, held),
    },
    password: { change: (current, next, confirm) => call("POST", "/v1/password/change", { confirm, current, next }, 130000) },
    unlock: (password, prompt) => call("POST", "/v1/unlock", prompt === undefined ? { password } : { password, prompt: promptId(prompt) }), recover: (recovery, password) => call("POST", "/v1/recover", { recovery, password }),
    cosmic: {
      passwordStatus: async email => cosmicStatus(await call<unknown>("POST", "/v1/cosmic/password/status", { email })),
      readPassword: async email => cosmicValue(await call<unknown>("POST", "/v1/cosmic/password/read", { email })),
    },
    hello: { enable: password => call("POST", "/v1/unlock/hello/enable", { password }), /* Windows Hello waits for the person, up to two minutes; the signal takes its window away. */ unlock: (hwnd, prompt, signal) => call("POST", "/v1/unlock/hello", prompt === undefined ? { hwnd } : { hwnd, prompt: promptId(prompt) }, 130000, signal), disable: proof => call("POST", "/v1/unlock/hello/disable", proof === undefined ? {} : { proof }) },
    lock: options => call("POST", "/v1/lock", options?.system ? { system: true } : {}), present,
    confirmation: { keep: () => { keeping = true; }, held: () => pass !== undefined },
    async close() { if (closed) return; closing.abort(); clearInterval(timer); try { if (holds && granted) await call("POST", "/v1/apps/leave", { session }, 15000).catch(error => { if (!(error instanceof VaultClientError) || error.code !== "pending") throw error; }); } finally { closed = true; } },
    logins: origin => call<EntryRow[]>("GET", `/v1/logins?origin=${encodeURIComponent(origin)}`),
    listLogins: () => call<LoginSummary[]>("GET", "/v1/logins/all"), getLogin: id => call<EntryRow>("GET", `/v1/logins/get?id=${encodeURIComponent(id)}`),
    entries: { list: () => call<EntryRow[]>("GET", "/v1/entries"), get: (id, options) => call<EntryRow>("GET", `/v1/entries/get?id=${encodeURIComponent(id)}${options?.quiet === true ? "&quiet=1" : ""}`), save: (entry, expected, proof) => call("POST", "/v1/entries", proof === undefined ? { entry, expected } : { entry, expected, proof }), remove: (id, expected, proof) => call("POST", "/v1/entries/remove", proof === undefined ? { id, expected } : { id, expected, proof }), reveal: (id, field, proof) => call("POST", "/v1/entries/reveal", { id, field, proof }, 130000) },
    sshKey: input => call("POST", "/v1/ssh/key", input, 120000),
    sshStatus: (input = {}) => call("POST", "/v1/ssh/status", input),
    sshApprove: (id, proof, signal) => call("POST", "/v1/ssh/approve", { ...proof, id: promptId(id) }, 130000, signal),
    approvals: {
      allowAll: async (minutes, proof, signal) => {
        // JSON turns non-finite numbers into null, which would grant until restart.
        if (minutes !== null && !isRequestMinutes(minutes)) throw new VaultClientError("invalid");
        return call("POST", "/v1/approvals/all", { ...proof, minutes }, 130000, signal);
      },
      stop: () => call("POST", "/v1/approvals/stop", {}),
      automatic: () => call("GET", "/v1/approvals/automatic"),
      always: () => call("GET", "/v1/approvals/always"),
      revoke: id => call("POST", "/v1/approvals/always/revoke", { id: promptId(id) }),
    },
    passkeys: {
      create: request => call("POST", "/v1/passkeys/create", request),
      get: request => call("POST", "/v1/passkeys/get", request),
      wait: id => call("GET", `/v1/passkeys/wait?id=${encodeURIComponent(promptId(id))}`, undefined, 40000),
      cache: () => call("GET", "/v1/passkeys/cache"),
      cancel: id => call("POST", "/v1/passkeys/cancel", { id: promptId(id) }),
      approve: (id, choice, proof, signal) => call("POST", "/v1/passkeys/approve", { ...proof, choice, id: promptId(id) }, 130000, signal),
    },
    signing: {
      create: name => call("POST", "/v1/signing/create", { name }),
      sign: (name, label, data) => call("POST", "/v1/signing/sign", { data, label, name }, 60000),
      wait: id => call("GET", `/v1/signing/wait?id=${encodeURIComponent(promptId(id))}`, undefined, 40000),
      public: name => call("GET", `/v1/signing/public?name=${encodeURIComponent(name)}`),
      approve: (id, proof, signal) => call("POST", "/v1/signing/approve", { ...proof, id: promptId(id) }, 130000, signal),
    },
    remote: {
      pairStart: proof => call("POST", "/v1/remote/pair/start", proof === undefined ? {} : { proof }),
      pairWait: id => call("GET", `/v1/remote/pair/wait?id=${encodeURIComponent(promptId(id))}`, undefined, 40000),
      pairCancel: id => call("POST", "/v1/remote/pair/cancel", { id: promptId(id) }),
      phones: () => call("GET", "/v1/remote/phones"),
      phoneRemove: id => call("POST", "/v1/remote/phones/remove", { id: promptId(id) }),
      phoneRename: (id, name) => call("POST", "/v1/remote/phones/rename", { id: promptId(id), name }),
      phoneUnlock: (id, password) => call("POST", "/v1/remote/phones/unlock", password === undefined ? { id: promptId(id) } : { id: promptId(id), password }, 60000),
    },
    ask: {
      request: input => call("POST", "/v1/entries/ask", input),
      wait: id => call("GET", `/v1/entries/ask/wait?id=${encodeURIComponent(promptId(id))}`, undefined, 40000),
      answer: (id, action, values, files) => call("POST", "/v1/entries/ask/answer", { action, id: promptId(id), values, ...files?.length ? { files } : {} }),
    },
    keys: {
      list: () => call<ApiKey[]>("GET", "/v1/keys"), read: id => call<ApiKeyValue>("POST", "/v1/keys/read", { id }),
      approve: async (id, password, allow) => approving("/v1/keys/approve", { id: promptId(id), password, ...chosen(allow) }, true),
      // Windows Hello waits for the person, up to two minutes.
      approveWithHello: async (id, hwnd, allow, signal) => approving("/v1/keys/approve/hello", { hwnd, id: promptId(id), ...chosen(allow) }, true, 130000, signal),
      // With a proof the person already gave in this sitting (see `Status.proofValid`), no password or Windows Hello is sent.
      approveHeld: async id => approving("/v1/keys/approve", { id: promptId(id) }, false),
      revoke: async (app, entry) => call("POST", "/v1/keys/revoke", { app: appId(app), entry }), usage: () => call<ApiKeyUsage[]>("GET", "/v1/keys/usage"),
      pick: () => call<PromptTicket>("POST", "/v1/keys/pick", {}), pickCancel: async id => call("POST", "/v1/keys/pick/cancel", { id: promptId(id) }),
      pickOptions: async id => call<PickOptions>("GET", `/v1/keys/pick/options?id=${encodeURIComponent(promptId(id))}`),
      pickApprove: async (id, entry, label, password) => call("POST", "/v1/keys/pick/approve", { entry: promptId(entry), id: promptId(id), label, password }),
      pickApproveHeld: async (id, entry, label) => call("POST", "/v1/keys/pick/approve", { entry: promptId(entry), id: promptId(id), label }),
      pickApproveWithHello: async (id, entry, label, hwnd, signal) => call("POST", "/v1/keys/pick/approve/hello", { entry: promptId(entry), hwnd, id: promptId(id), label }, 130000, signal),
    },
    // A batch is up to 64 sealed chunks written and synced one by one; on a busy disk that outlasts the usual 15 seconds.
    chunks: { put: data => call("POST", "/v1/chunks", { data }, 120000), get: (entry, ids, proof) => call("POST", "/v1/chunks/get", proof === undefined ? { entry, ids } : { entry, ids, proof }, 120000), remove: ids => call("POST", "/v1/chunks/remove", { ids }, 120000) },
    environment: project => call("GET", `/v1/env?project=${encodeURIComponent(project)}`),
    importer: {
      preview: (path, source = "auto", mapping = null) => call("POST", "/v1/import/preview", { path, source, mapping }, 120000), detail: (session, index, reveal) => call("POST", "/v1/import/detail", { session, index, reveal }),
      commit: (session, resolution, proof) => call("POST", "/v1/import/commit", { session, rest: resolution.rest, items: resolution.items, ...proof === undefined ? {} : { proof } }, 600000), cancel: session => call("POST", "/v1/import/cancel", { session }),
    },
    import: (format, text, proof) => call<ImportCount>("POST", "/v1/import", { format, text, ...proof === undefined ? {} : { proof } }), importEnv: (project, text, proof) => call<EnvImportCount>("POST", "/v1/import/env", { project, text, ...proof === undefined ? {} : { proof } }), export: (password, masterPassword) => call<Backup>("POST", "/v1/export", { password, proof: { masterPassword } }), restore: (backup, password, proof) => call<ImportCount>("POST", "/v1/restore", { backup, password, ...proof === undefined ? {} : { proof } }),
    exportToFile: (password, path, options) => call("POST", "/v1/export/file", { password, path, ...options?.proof === undefined ? {} : { proof: options.proof } }, 600000, options?.signal), restoreFromFile: (path, password, proof) => call<ImportCount>("POST", "/v1/restore/file", { password, path, ...proof === undefined ? {} : { proof } }, 600000),
    runs: {
      submit: value => call("POST", "/v1/runs", value), list: () => call<RunSummary[]>("GET", "/v1/runs"),
      get(id, after = 0) { if (!Number.isSafeInteger(after) || after < 0) throw new VaultClientError("invalid"); return call<RunProgress>("GET", `/v1/runs/get?after=${after}&id=${encodeURIComponent(id)}`); },
      approve: (id, password, allow) => approving("/v1/runs/approve", { id, password, ...chosen(allow) }, true),
      // Windows Hello waits for the person, up to two minutes.
      approveWithHello: (id, hwnd, allow, signal) => approving("/v1/runs/approve/hello", { hwnd, id, ...chosen(allow) }, true, 130000, signal), approveHeld: id => approving("/v1/runs/approve", { id }, false), reject: id => call("POST", "/v1/runs/reject", { id }),
    },
    apps: { list: () => call<AppView[]>("GET", "/v1/apps"), self: () => call<AppView>("GET", "/v1/apps/self"), allow: (id, proof, requestId) => call("POST", `${appPath(id)}/allow`, { ...proven(proof), ...requestId === undefined ? {} : { requestId: promptId(requestId) } }), revoke: id => call("POST", `${appPath(id)}/revoke`, {}), approve: (id, proof, signal) => call("POST", "/v1/apps/approve", { ...proof, id: promptId(id) }, 130000, signal) },
    // Windows Hello waits for the person, up to two minutes.
    permissions: {
      importWithPassword: async (password, app, requestId, allow) => approving<AppView>("/v1/apps/permissions/import", { password, ...named(app), ...requestId === undefined ? {} : { requestId: promptId(requestId) }, ...chosen(allow) }, true),
      importHeld: async (app, requestId) => approving<AppView>("/v1/apps/permissions/import", { app: appId(app), requestId: promptId(requestId) }, false),
      importWithHello: async (hwnd, app, requestId, allow, signal) => approving<AppView>("/v1/apps/permissions/import/hello", { hwnd, ...named(app), ...requestId === undefined ? {} : { requestId: promptId(requestId) }, ...chosen(allow) }, true, 130000, signal),
      request: () => call<PromptTicket>("POST", "/v1/apps/permissions/import/request", {}),
    },
    settings: {
      get: () => call<SettingsView>("GET", "/v1/settings"),
      // What `get` answered can be changed and sent back: the list of computers is only read.
      async set(value, proof) { const { computers: _computers, ...change } = (value ?? {}) as Record<string, unknown>; if (!value || !isSettingsChange(change)) throw new VaultClientError("invalid"); return call<SettingsView>("PUT", "/v1/settings", proof === undefined ? change : { ...change, proof }); },
      // Checked here too: a number that is no number would travel as null, which is never.
      setComputer: async (id, approveMinutes, proof) => { if (!isConfirmMinutes(approveMinutes)) throw new VaultClientError("invalid"); return call<SettingsView>("PUT", "/v1/settings/computers", { id: promptId(id), approveMinutes, ...proof === undefined ? {} : { proof } }); },
    },
    prompts: {
      list: immediate => call<Prompt[]>("GET", immediate ? "/v1/prompts?wait=0" : "/v1/prompts", undefined, held), dismiss: async id => call("POST", "/v1/prompts/dismiss", { id: promptId(id) }),
      // One proof for the whole list: a password, Windows Hello, or none while the proof of the desktop app's sitting stands. Each card answers on its own.
      approveAll: async (ids, proof, signal) => approving("/v1/prompts/approve-all", { ids: (Array.isArray(ids) ? ids : (() => { throw new VaultClientError("invalid"); })()).map(promptId), ...proof === undefined ? {} : "password" in proof ? { password: proof.password } : { hwnd: proof.hwnd } }, proof !== undefined, 130000, signal),
      async unlock(reason, wants) { if (reason !== undefined && !isReason(reason) || wants !== undefined && (wants.kind !== "key" || !isReason(wants.name))) throw new VaultClientError("invalid"); return call<PromptTicket>("POST", "/v1/prompts/unlock", { ...reason === undefined ? {} : { reason }, ...wants === undefined ? {} : { wants: { kind: wants.kind, name: wants.name } } }); },
      wait: async id => call<PromptWait>("GET", `/v1/prompts/wait?id=${encodeURIComponent(promptId(id))}`, undefined, held),
    },
  };
}
