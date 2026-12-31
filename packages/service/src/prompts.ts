import { randomUUID } from "node:crypto";
import { id } from "vault-core";
import type { AppView, EntryAskKind, Prompt, PromptState, PromptTicket } from "../../client/src/types.ts";
import { ServiceError } from "./errors.ts";
import { isAgent, isBrowser } from "./secrets.ts";
import type { Runs } from "./runs.ts";
/** Cards of apps never allowed that may wait at once, and how long a denied app raises no new one. */
export const APP_CARDS = 5, DENIED_MS = 5 * 60 * 1000;
export const PROMPT_LIMITS = { total: 50, perApp: 5, expiresMs: 15 * 60 * 1000, keepMs: 2 * 60 * 1000, kept: 200, waitMs: 25000 };
export type PromptLimits = typeof PROMPT_LIMITS;
/** `unlocked` says whether the key is open now, `viewable` whether it is also open to view; `start` brings up the Vault app when nobody is there to answer. */
export type PromptHooks = { unlocked(): boolean; viewable(): boolean; start(): void; /** Takes the requests that are approved in advance, before anybody is shown them. */ claim?(): void };
type KeySummary = { entry: string; label: string };
/** A signing request: the key's name, and for a signature the caller's label and the bytes, held in memory only until it ends. */
type Signing = { name: string; label?: string; digest?: string; data?: Buffer; result?: unknown; error?: string };
/** A request for a secret the person types: what is asked, and once answered the values, held in memory only until the asker reads them. */
export type EntryAsk = { kind: EntryAskKind; name: string; note: string; fields: string[]; files?: string[]; exists: boolean; saved?: boolean; entry?: string; values?: string[] };
/** The kinds whose typed values go back to the asker; the values of any other kind are not kept once stored. */
export const returnsValues = (kind: EntryAskKind) => kind === "apikey" || kind === "env";
/** A site's passkey request: what the card shows, what the approval needs, and the CTAP2 answer for the waiting caller, read once. */
export type PasskeyAsk = { rpId: string; rpName: string; userName: string; create?: { userId: string; displayName: string; targets: { entry: string; title: string; username: string; replaces: boolean }[] }; get?: { clientDataHash: string; accounts: { entry: string; title: string; credentialId: string; userName: string; displayName: string }[] }; result?: unknown; error?: string };
/** What an unlock card says the program wants next. The name is the program's word and is never trusted as an entry. */
export type Wants = { kind: "key"; name: string };
/** How long the key allowed on an unlock card may still be read without its own card. */
export const WANTED_MS = 60 * 1000;
type Asked = { wants?: Wants; id: string; kind: "unlock" | "permission" | "key" | "ssh" | "pick" | "signcreate" | "sign" | "passkeycreate" | "passkeyget" | "entryask" | "app"; reads?: "agent" | "browser" | "app"; app: { id: string; name: string }; reason: string | null; key?: KeySummary; chosen?: KeySummary; signing?: Signing; passkey?: PasskeyAsk; ask?: EntryAsk; createdAt: number; expiresAt: number; state: PromptState; endedAt?: number; byLock?: boolean };
const iso = (time: number) => new Date(time).toISOString();
/**
 * What waits for a person, in memory only. Unlock, import and key requests are asked here; a run is the pending run of Runs, so it
 * leaves the queue when it is approved, rejected or expires by any route. A prompt names no secret value and never extends the idle time.
 */
export class Prompts {
  /** The requests being approved in advance right now: no window, phone or push shows one. */
  taken = new Set<string>();
  asked = new Map<string, Asked>(); sleepers = new Set<() => void>(); stopped = false; now: () => number; runs: Runs; hooks: PromptHooks; limits: PromptLimits;
  private sshRequests = 0;
  /** Until when a denied app raises no new card. */
  denied = new Map<string, number>();
  /** How long a new request waits: the person's choice, unless the limits name a time. */
  private lifetime: () => number;
  private granting = new Set<string>();
  /** The one key the person allowed on an unlock card that named it: one app, one name, one read, in memory only. */
  private wanted: { app: string; name: string; until: number } | null = null;
  /** Picks whose approval is in flight, with the end a lock, an expiry or a dismiss asked for meanwhile: the approval applies it when it finishes. */
  private approving = new Map<string, PromptState | null>();
  constructor(now: () => number, runs: Runs, hooks: PromptHooks, limits: Partial<PromptLimits> = {}, lifetime?: () => number) {
    this.now = now; this.runs = runs; this.hooks = hooks; this.limits = { ...PROMPT_LIMITS, ...limits };
    this.lifetime = limits.expiresMs === undefined && lifetime || (() => this.limits.expiresMs);
  }
  sweep() {
    for (const row of this.asked.values()) {
      if (row.state === "pending" && !this.granting.has(row.id) && this.now() >= row.expiresAt) { if (!this.defer(row, "expired")) this.end(row, "expired"); }
      else if (row.endedAt !== undefined && this.now() - row.endedAt >= this.limits.keepMs) this.asked.delete(row.id);
    }
  }
  private end(row: Asked, state: PromptState) { row.state = state; row.endedAt = this.now(); if (row.signing?.data) { row.signing.data.fill(0); delete row.signing.data; } if (row.ask && state !== "done") delete row.ask.values; }
  /** True when the pick is being approved: the first end asked for is kept and applied by `pickEnd`. */
  private defer(row: Asked, state: PromptState) { if (row.kind !== "pick" || !this.approving.has(row.id)) return false; if (this.approving.get(row.id) === null) this.approving.set(row.id, state); return true; }
  /** The pending prompts, oldest first. One unlock opens the vault for every app that waits, so only the oldest unlock prompt is listed; the others end with it. */
  pending(all = false, withTaken = false): Prompt[] {
    this.sweep(); let unlock = false;
    const asked = [...this.asked.values()].filter(row => row.state === "pending" && (all || row.kind !== "unlock" || !unlock && (unlock = true))).map((row): Prompt => {
      const base = { id: row.id, app: { ...row.app }, createdAt: iso(row.createdAt), expiresAt: iso(row.expiresAt) };
      return row.kind === "unlock" ? { ...base, kind: "unlock", summary: { reason: row.reason, ...row.wants ? { wants: { ...row.wants } } : {} } } : row.kind === "key" || row.kind === "ssh" ? { ...base, kind: row.kind, summary: { ...row.key! } } : row.kind === "pick" ? { ...base, kind: "pick", summary: {} } : row.kind === "signcreate" ? { ...base, kind: "signcreate", summary: { name: row.signing!.name } } : row.kind === "sign" ? { ...base, kind: "sign", summary: { name: row.signing!.name, label: row.signing!.label!, digest: row.signing!.digest! } }
        : row.kind === "passkeycreate" ? { ...base, kind: "passkeycreate", summary: { rpId: row.passkey!.rpId, rpName: row.passkey!.rpName, userName: row.passkey!.userName, targets: row.passkey!.create!.targets.map(target => ({ ...target })) } }
        : row.kind === "passkeyget" ? { ...base, kind: "passkeyget", summary: { rpId: row.passkey!.rpId, rpName: row.passkey!.rpName, accounts: row.passkey!.get!.accounts.map(account => ({ ...account })) } }
        : row.kind === "entryask" ? { ...base, kind: "entryask", summary: { kind: row.ask!.kind, name: row.ask!.name, note: row.ask!.note, fields: [...row.ask!.fields], ...row.ask!.files ? { files: [...row.ask!.files] } : {}, exists: row.ask!.exists } }
        : row.kind === "app" ? { ...base, kind: "app", summary: { reads: row.reads! } }
        : { ...base, kind: "permission", summary: { permission: "import" } };
    });
    const runs = this.runs.list().filter(run => run.status === "pending").map((run): Prompt => ({ id: run.id, app: { ...run.app }, createdAt: run.createdAt, expiresAt: run.expiresAt, kind: "run", summary: { project: run.project, cwd: run.cwd, commands: run.commands } }));
    return [...asked, ...runs].filter(prompt => withTaken || !this.taken.has(prompt.id)).sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
  }
  /** Refuses with 429 when the queue, or the app's share of it, is full. */
  room(appId: string) {
    const all = this.pending(true);
    // The refusal says which queue is full: requests wait long, so the way out is to answer or reject the ones that wait.
    if (all.filter(prompt => prompt.app.id === appId).length >= this.limits.perApp) throw new ServiceError("limited", 429, { waiting: "app" });
    if (all.length >= this.limits.total) throw new ServiceError("limited", 429, { waiting: "all" });
  }
  /** Wakes the calls that wait for a new prompt and starts the app when nobody is there. */
  announce() { this.hooks.claim?.(); this.wake(); if (!this.taken.size || this.pending(true).length) this.hooks.start(); }
  private open(app: Asked["app"] | AppView, kind: Asked["kind"], reason: string | null, answered: boolean, key?: KeySummary, signing?: Signing, passkey?: PasskeyAsk, ask?: EntryAsk): PromptTicket {
    this.sweep(); if (!answered) this.room(app.id);
    const created = this.now(), row: Asked = { id: randomUUID(), kind, app: { id: app.id, name: app.name }, reason, ...key ? { key } : {}, ...signing ? { signing } : {}, ...passkey ? { passkey } : {}, ...ask ? { ask } : {}, createdAt: created, expiresAt: created + this.lifetime(), state: answered ? "done" : "pending", ...answered ? { endedAt: created } : {} };
    // Answered prompts stay for their waiters; when there are many, the oldest go first.
    const finished = [...this.asked.values()].filter(old => old.endedAt !== undefined).sort((a, b) => a.endedAt! - b.endedAt!);
    for (const old of finished.slice(0, Math.max(0, finished.length - this.limits.kept + 1))) this.asked.delete(old.id);
    if (kind === "app" && "kind" in app) row.reads = isAgent(app) ? "agent" : isBrowser(app) ? "browser" : "app";
    this.asked.set(row.id, row); if (!answered) this.announce();
    return { id: row.id, expiresAt: iso(row.expiresAt) };
  }
  /** Already answered when the vault is open. */
  unlock(app: Asked["app"], reason?: string, wants?: Wants) {
    this.sweep(); if (this.hooks.viewable()) return this.open(app, "unlock", reason ?? null, true);
    // Repeated asks of one app share one pending unlock, as keys and ssh requests do. What the card already says stays: it may be on screen.
    const row = [...this.asked.values()].find(row => row.kind === "unlock" && row.state === "pending" && row.app.id === app.id);
    if (row) { this.hooks.start(); return { id: row.id, expiresAt: iso(row.expiresAt) }; }
    const ticket = this.open(app, "unlock", reason ?? null, false);
    if (wants) this.asked.get(ticket.id)!.wants = { kind: wants.kind, name: wants.name };
    return ticket;
  }
  /** The pending unlock card that named a key, for the surface that is about to open Vault from it. */
  wanting(value: unknown) {
    this.sweep(); const row = typeof value === "string" ? this.asked.get(value.toLowerCase()) : undefined;
    return row && row.kind === "unlock" && row.state === "pending" && row.wants ? { app: row.app.id, name: row.wants.name, opened: () => row.state === "done" } : null;
  }
  /** Keeps the one grant of a card that was shown and approved; a later card replaces an earlier one. */
  allowWanted(app: string, name: string) { this.wanted = { app, name, until: this.now() + WANTED_MS }; }
  /** Spends the grant on the first read of that app for that name, whether or not the read can be approved by it. */
  takeWanted(app: string, name: string) {
    const wanted = this.wanted;
    if (!wanted || wanted.app !== app || wanted.name !== name) return false;
    this.wanted = null; return this.now() < wanted.until;
  }
  /** Already answered when the app holds the permission. */
  permission(app: AppView, held: boolean) { return this.open(app, "permission", null, held); }
  /** Repeated reads share one pending request for the app and entry. */
  key(app: AppView, summary: KeySummary) {
    this.sweep(); const row = [...this.asked.values()].find(row => row.kind === "key" && row.state === "pending" && row.app.id === app.id && row.key!.entry === summary.entry);
    return row ? { id: row.id, expiresAt: iso(row.expiresAt) } : this.open(app, "key", null, false, summary);
  }
  /** Keep the request window until an unlock has led to its signing prompt or the pipe request has finished. */
  async sshRequest<T>(run: () => Promise<T>) {
    this.sshRequests++;
    try { return await run(); } finally { this.sshRequests--; this.wake(); }
  }
  async immediate() {
    if (this.sshRequests) await this.hold(() => !this.sshRequests || !!this.pending().length, this.limits.waitMs);
    return this.pending();
  }
  /** Requests of one program for one key that arrive together share one pending request, so one answer lets them all through. */
  ssh(app: Asked["app"], key: KeySummary) {
    this.sweep(); const row = [...this.asked.values()].find(row => row.kind === "ssh" && row.state === "pending" && row.app.id === app.id && row.key!.entry === key.entry && row.key!.label === key.label);
    return row ? { id: row.id, expiresAt: iso(row.expiresAt) } : this.open(app, "ssh", null, false, key);
  }
  /** The one card of an app never allowed; null when none may open now: too many wait, the queue is full, or the person just denied this app. */
  access(app: AppView): string | null {
    this.sweep(); const cards = [...this.asked.values()].filter(row => row.kind === "app" && row.state === "pending"), own = cards.find(row => row.app.id === app.id);
    if (own) return own.id;
    const until = this.denied.get(app.id); if (until !== undefined && this.now() < until) return null;
    this.denied.delete(app.id);
    // Leave the last place for a request from an app already allowed.
    if (cards.length >= APP_CARDS || this.pending(true).length >= this.limits.total - 1) return null;
    try { return this.open(app, "app", null, false).id; }
    catch (error) { if (error instanceof ServiceError && error.code === "limited") return null; throw error; }
  }
  accessPending(value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (row?.kind !== "app") throw new ServiceError("not_found", 404);
    if (row.state !== "pending" || this.granting.has(row.id)) throw new ServiceError("not_pending", 409);
    return row;
  }
  /** Once the grant is being written, a timeout or another answer must not tell the waiter it lost. */
  async grantAccess<T>(id: string, grant: (appId: string) => Promise<T>) {
    const row = this.accessPending(id); this.granting.add(row.id);
    try { const result = await grant(row.app.id); this.accessGranted(row.app.id); return result; }
    finally { this.granting.delete(row.id); this.wake(); }
  }
  /** The app was allowed, by its card, Settings or the console: its card is answered. */
  accessGranted(appId: string) { this.denied.delete(appId); this.endAccess(appId, "done"); }
  /** The app was revoked: its card goes. */
  accessRevoked(appId: string) { this.denied.delete(appId); this.accessReplaced(appId); }
  accessReplaced(appId: string) { this.endAccess(appId, "cancelled"); }
  private endAccess(appId: string, state: PromptState) { this.sweep(); for (const row of this.asked.values()) if (row.state === "pending" && row.kind === "app" && row.app.id === appId) this.end(row, state); this.wake(); }
  sshPending(value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (row?.kind !== "ssh") throw new ServiceError("not_found", 404);
    if (row.state !== "pending") throw new ServiceError("not_pending", 409);
    return row;
  }
  sshGranted(value: unknown) { this.end(this.sshPending(value), "done"); this.wake(); }
  /** Every program that waited on this card has gone: the card goes too. */
  sshGone(value: string) { this.sweep(); const row = this.asked.get(value); if (row?.kind === "ssh" && row.state === "pending") { this.end(row, "cancelled"); this.wake(); } }
  /** A caller asks for a new signing key or for one signature; each waits for its own approval. */
  signing(app: Asked["app"], kind: "signcreate" | "sign", signing: Signing) { return this.open(app, kind, null, false, undefined, signing); }
  signingPending(value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "signcreate" && row.kind !== "sign") throw new ServiceError("not_found", 404);
    if (row.state !== "pending" || this.granting.has(row.id)) throw new ServiceError("not_pending", 409);
    return row;
  }
  /** Runs the approved work once; the prompt ends done with its result, or cancelled with the error code the caller reads. */
  async signingAnswer(value: unknown, work: (signing: Signing) => Promise<unknown>) {
    const row = this.signingPending(value); this.granting.add(row.id);
    try { row.signing!.result = await work(row.signing!); this.end(row, "done"); }
    catch (error) { row.signing!.error = error instanceof ServiceError ? error.code : "failed"; this.end(row, "cancelled"); throw error; }
    finally { this.granting.delete(row.id); this.wake(); }
  }
  /** The asking caller's outcome: the result is read once, then forgotten. */
  async signingWait(app: Asked["app"], value: unknown, ms = this.limits.waitMs, gone?: AbortSignal) {
    const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "signcreate" && row.kind !== "sign") throw new ServiceError("not_found", 404);
    const { state } = await this.wait(app, value, ms, gone);
    if (gone?.aborted) return { state };
    const result = row.signing!.result, error = row.signing!.error; delete row.signing!.result;
    return state === "done" ? { state, ...result !== undefined ? { result } : {} } : { state, ...error ? { error } : {} };
  }
  /** A site asks to make a passkey or to sign in with one; each waits for its own approval in Vault. */
  passkey(app: Asked["app"], kind: "passkeycreate" | "passkeyget", ask: PasskeyAsk) { return this.open(app, kind, null, false, undefined, undefined, ask); }
  passkeyPending(value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "passkeycreate" && row.kind !== "passkeyget") throw new ServiceError("not_found", 404);
    if (row.state !== "pending" || this.granting.has(row.id)) throw new ServiceError("not_pending", 409);
    return row;
  }
  async passkeyAnswer(value: unknown, work: (ask: PasskeyAsk) => Promise<unknown>) {
    const row = this.passkeyPending(value); this.granting.add(row.id);
    try { row.passkey!.result = await work(row.passkey!); this.end(row, "done"); }
    catch (error) { row.passkey!.error = error instanceof ServiceError ? error.code : "failed"; this.end(row, "cancelled"); throw error; }
    finally { this.granting.delete(row.id); this.wake(); }
  }
  async passkeyWait(app: Asked["app"], value: unknown, ms = this.limits.waitMs, gone?: AbortSignal) {
    const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "passkeycreate" && row.kind !== "passkeyget") throw new ServiceError("not_found", 404);
    const { state } = await this.wait(app, value, ms, gone);
    if (gone?.aborted) return { state };
    const result = row.passkey!.result, error = row.passkey!.error; delete row.passkey!.result;
    return state === "done" ? { state, ...result !== undefined ? { result } : {} } : { state, ...error ? { error } : {} };
  }
  /** An agent asks for a secret the person types in a card; the answer comes through `entryAskWait`. */
  entryAsk(app: Asked["app"], ask: EntryAsk) { return this.open(app, "entryask", null, false, undefined, undefined, undefined, ask); }
  entryAskPending(value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "entryask") throw new ServiceError("not_found", 404);
    if (row.state !== "pending" || this.granting.has(row.id)) throw new ServiceError("not_pending", 409);
    return row;
  }
  /** Whether this request already saved its entry: a second answer to save it hears the same result and stores nothing. */
  entryAskSaved(value: unknown) { const row = this.asked.get(id(value).toLowerCase()); return row?.kind === "entryask" && row.state === "done" && !!row.ask!.saved; }
  /** `once` keeps nothing; `save` stores first, and a refusal before anything is stored (a lock) leaves the card pending to be answered again. */
  async entryAskAnswer(value: unknown, values: string[], save?: (stored: (entry: string) => void) => Promise<string>) {
    const row = this.entryAskPending(value); this.granting.add(row.id);
    try {
      let stored: string | undefined, locked = false;
      // Once the entry is stored the request is done, whatever fails after: the card never comes back to save it again. A lock that came meanwhile keeps no value.
      if (save) try { await save(entry => { stored = entry; }); } catch (error) { if (!stored) throw error; locked = true; }
      row.ask!.saved = !!save; if (stored) row.ask!.entry = stored; if (returnsValues(row.ask!.kind) && !locked) row.ask!.values = values; this.end(row, "done");
    }
    finally { this.granting.delete(row.id); this.wake(); }
  }
  /** The asking app's outcome: the values are read once, then forgotten; a second read finds none. */
  /** A caller that has gone takes nothing: what was answered stays for its next wait. */
  async entryAskWait(app: Asked["app"], value: unknown, ms = this.limits.waitMs, gone?: AbortSignal) {
    const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "entryask" || row.app.id !== app.id) throw new ServiceError("not_found", 404);
    const { state } = await this.wait(app, value, ms, gone);
    if (state !== "done" || gone?.aborted) return { state };
    const ask = row.ask!, values = ask.values; delete ask.values;
    return { state, saved: !!ask.saved, ...ask.entry ? { entry: ask.entry } : {}, ...values ? { values: ask.fields.map((label, index) => ({ label, value: values[index] })) } : {},
      ...returnsValues(ask.kind) ? {} : { fields: [...ask.fields] }, ...ask.files ? { files: [...ask.files] } : {} };
  }
  /** The values and results of every answered request are wiped, whether or not their asker has read them. */
  private wipeAsks() { for (const row of this.asked.values()) { if (row.ask) delete row.ask.values; if (row.signing) delete row.signing.result; if (row.passkey) delete row.passkey.result; } }
  /** One pending pick per app: asking again returns the same ticket. */
  pick(app: AppView) {
    this.sweep(); const row = [...this.asked.values()].find(row => row.kind === "pick" && row.state === "pending" && row.app.id === app.id);
    return row ? { id: row.id, expiresAt: iso(row.expiresAt) } : this.open(app, "pick", null, false);
  }
  /** A pending pick by id; `gone` is the status of a pick that already ended. */
  pickPending(value: unknown, gone: 404 | 409 = 409) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "pick") throw new ServiceError("not_found", 404);
    if (row.state !== "pending" || this.approving.get(row.id)) throw gone === 404 ? new ServiceError("not_found", 404) : new ServiceError("not_pending", 409); return row;
  }
  /** The approval starts: from here a lock, an expiry or a dismiss only mark the pick, until `pickEnd`. */
  pickBegin(value: unknown) { const row = this.pickPending(value); this.approving.set(row.id, null); }
  /**
   * The approval finished and the pick ends, once. `done`: the commit landed, so it is done whatever was asked meanwhile, and an older ordinary prompt of the same app and key is closed as done.
   * `failed`: it ends with the end asked for meanwhile, or stays pending. `unknown`: the commit cannot be known, so it ends with the end asked for, or cancelled. A pick that already ended is never changed.
   */
  pickEnd(value: unknown, outcome: "done" | "failed" | "unknown", chosen?: KeySummary) {
    const row = this.asked.get(id(value).toLowerCase()); if (!row || row.kind !== "pick") throw new ServiceError("not_found", 404);
    const asked = this.approving.get(row.id) ?? undefined; this.approving.delete(row.id); if (row.state !== "pending") return;
    if (outcome === "done" && chosen) {
      row.chosen = { ...chosen }; this.end(row, "done");
      for (const key of this.asked.values()) if (key.kind === "key" && key.state === "pending" && key.app.id === row.app.id && key.key!.entry.toLowerCase() === chosen.entry.toLowerCase()) this.end(key, "done");
    } else { const state = asked ?? (outcome === "unknown" ? "cancelled" : undefined); if (state) this.end(row, state); }
    this.wake();
  }
  /** The asking app ends its own pending pick. */
  /** The bridge gives up a passkey request (Windows cancelled it): the card goes. */
  passkeyCancel(app: AppView, value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "passkeycreate" && row.kind !== "passkeyget" || row.app.id !== app.id) throw new ServiceError("not_found", 404);
    if (row.state !== "pending") throw new ServiceError("not_pending", 409); if (!this.defer(row, "cancelled")) this.end(row, "cancelled"); this.wake();
  }
  pickCancel(app: AppView, value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "pick" || row.app.id !== app.id) throw new ServiceError("not_found", 404);
    if (row.state !== "pending") throw new ServiceError("not_pending", 409); if (!this.defer(row, "cancelled")) this.end(row, "cancelled"); this.wake();
  }
  /**
   * The vault locked: no pick can be answered any more; one being approved ends when its approval does. An ssh card that names a key ends too, marked as ended by the lock.
   * The ssh card that names none waits for the unlock itself, so a lock is no answer to it. An ssh answer already given is marked as well: it was for the vault as it was open then.
   */
  locked() {
    this.wanted = null; this.wipeAsks(); this.sweep();
    for (const row of this.asked.values()) if (row.kind === "ssh" && row.state === "done") row.byLock = true; else if (row.state === "pending" && (row.kind === "pick" || row.kind === "ssh" && row.key!.entry !== "") && !this.defer(row, "cancelled")) { row.byLock = true; this.end(row, "cancelled"); }
    this.wake();
  }
  /** Whether a lock ended this prompt, not the person or its time, or came after its answer. */
  endedByLock(value: string) { return !!this.asked.get(value)?.byLock; }
  keyPending(value: unknown) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "key") throw new ServiceError("not_found", 404);
    if (row.state !== "pending") throw new ServiceError("not_pending", 409); return row;
  }
  keyGranted(value: unknown) { this.end(this.keyPending(value), "done"); this.wake(); }
  keyRevoked(app: string, entry: string) { for (const row of this.asked.values()) if (row.kind === "key" && row.state === "pending" && row.app.id === app && row.key!.entry.toLowerCase() === entry.toLowerCase()) this.end(row, "cancelled"); this.wake(); }
  /** The vault was opened, by any route. */
  opened() { this.sweep(); for (const row of this.asked.values()) if (row.state === "pending" && row.kind === "unlock") this.end(row, "done"); this.wake(); }
  permissionPending(value: unknown, appId: string) {
    this.sweep(); const row = this.asked.get(id(value).toLowerCase());
    if (!row || row.kind !== "permission" || row.app.id !== appId) throw new ServiceError("not_found", 404);
    if (row.state === "expired") throw new ServiceError("expired", 410);
    if (row.state !== "pending" || this.granting.has(row.id)) throw new ServiceError("not_pending", 409);
    return row.id;
  }
  async grantPermission<T>(id: string, appId: string, grant: () => Promise<T>): Promise<T> {
    this.permissionPending(id, appId); this.granting.add(id);
    try { return await grant(); }
    finally { this.granting.delete(id); }
  }
  /** The app received its permission, by its own proof or a manager's. */
  granted(appId: string) { this.sweep(); for (const row of this.asked.values()) if (row.state === "pending" && row.kind === "permission" && row.app.id === appId) this.end(row, "done"); this.wake(); }
  /** vault-app turns a prompt down: a waiter hears `cancelled`, a run is rejected like any rejection. */
  dismiss(value: unknown) {
    const key = id(value).toLowerCase(); this.sweep(); const row = this.asked.get(key);
    if (row) { if (row.state !== "pending" || this.granting.has(key)) throw new ServiceError("not_pending", 409); if (row.kind === "app") this.denied.set(row.app.id, this.now() + DENIED_MS); if (!this.defer(row, "cancelled")) this.end(row, "cancelled"); this.wake(); return; }
    if (!this.runs.list().some(run => run.id === key && run.status === "pending")) throw new ServiceError("not_found", 404);
    this.runs.reject(key);
  }
  /** The pending list at once, or the first prompt to arrive within the wait; possibly an empty list. */
  async poll(ms = this.limits.waitMs): Promise<Prompt[]> { await this.hold(() => this.pending().length > 0, ms); return this.pending(); }
  /** The state of an unlock, permission or key prompt, only for the app that asked; it holds while pending, never longer than the prompt lives. */
  async wait(app: Asked["app"], value: unknown, ms = this.limits.waitMs, gone?: AbortSignal): Promise<{ state: PromptState; entry?: { id: string; label: string } }> {
    const key = id(value).toLowerCase(); this.sweep(); const row = this.asked.get(key);
    if (!row || row.app.id !== app.id) throw new ServiceError("not_found", 404);
    await this.hold(() => { this.sweep(); return row.state !== "pending"; }, Math.min(ms, Math.max(0, row.expiresAt - this.now()) + 5), gone);
    this.sweep(); return row.kind === "pick" && row.state === "done" && row.chosen ? { state: row.state, entry: { id: row.chosen.entry, label: row.chosen.label } } : { state: row.state };
  }
  stop() { this.stopped = true; this.wake(); }
  cancelForErase() {
    this.wipeAsks();
    // A signature already approved keeps its bytes until it ends: it ends on its own, signed or cancelled by the lock the erase brings.
    for (const row of this.asked.values()) if (row.state === "pending" && !this.granting.has(row.id) && !this.defer(row, "cancelled")) this.end(row, "cancelled");
    this.stop();
  }
  private wake() { for (const check of [...this.sleepers]) check(); }
  // Resolves when `ready` holds after a change to the queue, when the time is up, or when the caller goes.
  private hold(ready: () => boolean, ms: number, gone?: AbortSignal) {
    return new Promise<void>(done => {
      if (this.stopped || gone?.aborted || ready()) { done(); return; }
      const finish = () => { clearTimeout(timer); this.sleepers.delete(check); gone?.removeEventListener("abort", finish); done(); }, check = () => { if (this.stopped || ready()) finish(); };
      const timer = setTimeout(finish, Math.min(ms, 2 ** 31 - 1)); timer.unref(); this.sleepers.add(check); gone?.addEventListener("abort", finish, { once: true });
    });
  }
}
