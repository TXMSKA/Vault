import type { AppIdentity, AppView, Backup, BackupHeader, Client, EraseAction, EraseOperation, ErasePreview, EraseStart, ImportCount, PickOption, Prompt, RunSummary, Settings, Status } from "vault-client";
import { stateInput, unlock as openBackup } from "vault-core";
import type { EraseStatus, PromptView, Result } from "../shared/api.js";
import { route, toView } from "./prompts.ts";
import type { AskFiles } from "./ask-files.ts";
import { DEFAULTS, toService } from "./settings.ts";
/** How this app registers with the service: a Cosmic app that manages Vault, like the command line. */
export const IDENTITY: AppIdentity = { id: "vault-app", name: "Vault", kind: "cosmic" };
export const REFRESH_MS = 2000;
export { DEFAULTS };
const CODE = /^[a-z][a-z_]{0,39}$/;
/** The short code of a failure, for the window to find words for. Anything that is not a plain code is "unavailable". */
export const codeOf = (error: unknown): string => { const code = (error as { code?: unknown } | null | undefined)?.code; return typeof code === "string" && CODE.test(code) ? code : "unavailable"; };
const failure = (error: unknown): Result<never> => ({ ok: false, code: codeOf(error) });
export type LinkOptions = {
  connect(): Promise<Client>;
  /** The handle of this app's window, as a decimal string, so that Windows Hello appears over it. */
  handle(): string;
  sleep?: (ms: number) => Promise<void>;
};
export type Snapshot = { phase: "starting" | "ready" | "unavailable"; problem: "not_installed" | "unavailable" | null; created: boolean; unlocked: boolean; hello: boolean; helloAvailable: boolean; proof: boolean; settings: Settings; prompt: PromptView | null; pending: number; batch: number; batchKey?: string; erase?: EraseStatus };
/**
 * The main process's whole conversation with the service: it connects (and keeps trying while the service is out of reach), polls the
 * status and the settings, long-polls the prompts that wait for this app, and runs the person's answers. Nothing here knows about windows.
 */
export function createLink(options: LinkOptions) {
  let client: Client | undefined, phase: Snapshot["phase"] = "starting", problem: Snapshot["problem"] = null, created = false, unlocked = false, hello = false, helloAvailable = false, proof = false, settings = DEFAULTS;
  let prompts: Prompt[] = [], held: string | undefined, secured = false, stopped = false, failures = 0, ticks = 0, last = "", started = false, backup: { path: string; value: Backup | BackupHeader } | undefined;
  const seen = new Set<string>(), gone = new Set<string>(), details = new Map<string, Pick<RunSummary, "short" | "problem">>(), picks = new Map<string, PickOption[]>();
  const changes = new Set<(snapshot: Snapshot) => void>(), arrivals = new Set<(ids: string[]) => void>(), drains = new Set<() => void>(), wakers = new Set<() => void>();
  const answering = new Set<string>();
  let checkDrain = false, draining = false;
  let operation: EraseOperation | undefined, preview: ErasePreview | undefined;
  let checkingErase = false, sendingErase = false, promptGeneration = 0;
  const eraseActive = () => operation !== undefined && operation.state !== "cancelled" && operation.state !== "complete";
  const eraseHeld = () => checkingErase || eraseActive();
  function discardForErase() {
    preview = undefined; backup = undefined; held = undefined; secured = false;
    promptGeneration++; prompts = []; details.clear(); picks.clear(); seen.clear(); gone.clear();
  }
  // `wake` ends every pause (stop, retry); `wakePrompts` ends only the prompt loop's pause, so an answer does not also make the state loop ask the service again.
  const promptWakers = new Set<() => void>();
  const wake = () => { for (const waker of [...wakers]) waker(); };
  const wakePrompts = () => { for (const waker of [...promptWakers]) waker(); };
  const sleep = (ms: number, prompt = false) => options.sleep ? options.sleep(ms) : new Promise<void>(done => {
    const finish = () => { clearTimeout(timer); wakers.delete(finish); promptWakers.delete(finish); done(); }, timer = setTimeout(finish, ms);
    wakers.add(finish); if (prompt) promptWakers.add(finish);
  });
  const shown = () => eraseHeld() ? undefined : route(prompts, seen, { created, unlocked }).shown;
  /**
   * What "Approve all" answers with the one proof: the waiting requests of the kind on screen that a person can answer without choosing or typing anything. A run with a
   * problem (its project is missing or named twice) and an SSH request that unlocks are left out, as are passkeys, picks, typed secrets and unlock cards.
   */
  const group = (prompt: Prompt): string | undefined => prompt.kind === "run" ? details.get(prompt.id)?.problem ? undefined : "run" : prompt.kind === "key" || prompt.kind === "permission" ? prompt.kind : prompt.kind === "ssh" ? prompt.summary.entry === "" ? undefined : "ssh" : prompt.kind === "sign" || prompt.kind === "signcreate" ? "sign" : undefined;
  const batchOf = (): Prompt[] => {
    const prompt = shown(), kind = prompt && group(prompt);
    return kind ? prompts.filter(other => group(other) === kind && Date.now() < Date.parse(other.expiresAt) && !answering.has(other.id)) : [];
  };
  function snapshot(): Snapshot {
    const prompt = shown(), batch = batchOf(), together = batch.length;
    const view = operation?.state === "approval"
      ? { id: operation.id, state: operation.state, phase: operation.phase, irreversible: operation.irreversible, actions: operation.actions, expiresAt: operation.expiresAt, outcome: operation.outcome }
      : operation;
    return { phase, problem, created, unlocked, hello, helloAvailable, proof, settings, prompt: prompt ? toView(prompt, details.get(prompt.id), picks.get(prompt.id)) : null,
      pending: eraseHeld() ? 0 : prompts.length, batch: together > 1 ? together : 0, ...together > 1 ? { batchKey: batch.map(other => other.id).sort().join() } : {}, ...view || checkingErase ? { erase: { operation: view, checking: checkingErase } } : {} };
  }
  function emit() {
    const view = snapshot(), key = JSON.stringify(view);
    if (key === last) return;
    last = key; for (const listener of [...changes]) listener(view);
  }
  /** What only the run list knows about the run on screen: names too short to hide, and a project that is missing or not unique. */
  async function enrich(list = prompts) {
    const prompt = route(list, seen, { created, unlocked }).shown, current = client, generation = promptGeneration;
    if (!current || !prompt || eraseHeld()) return;
    // The keys a pick offers are read once for the card on screen; a failed read leaves the card blank and is tried again with the next list.
    if (prompt.kind === "pick") { if (!picks.has(prompt.id)) try { const { keys } = await current.keys.pickOptions(prompt.id); if (generation === promptGeneration) picks.set(prompt.id, keys); } catch {} return; }
    if (prompt.kind !== "run") return;
    try { const runs = await current.runs.list(); if (generation === promptGeneration) for (const run of runs) details.set(run.id, { short: run.short, problem: run.problem }); } catch {}
  }
  async function setPrompts(list: Prompt[]) {
    const generation = promptGeneration;
    for (const id of gone) if (!list.some(prompt => prompt.id === id)) gone.delete(id);
    list = list.filter(prompt => !gone.has(prompt.id));
    const { fresh } = route(list, seen, { created, unlocked });
    // The run list is asked before the prompt is shown, so a run never appears without what only that list knows.
    await enrich(list);
    if (generation !== promptGeneration || eraseHeld()) return;
    // An answer given while the run list was being read must not be undone by this list.
    list = list.filter(prompt => !gone.has(prompt.id)); prompts = list; for (const id of fresh) seen.add(id);
    if (seen.size > 500) for (const id of [...seen].slice(0, seen.size - 500)) seen.delete(id);
    for (const id of details.keys()) if (!list.some(prompt => prompt.id === id)) details.delete(id);
    for (const id of picks.keys()) if (!list.some(prompt => prompt.id === id)) picks.delete(id);
    if (fresh.length) for (const listener of [...arrivals]) listener(fresh);
    emit();
  }
  async function readState() {
    const current = client; if (!current) throw new Error("unavailable");
    const previous = operation;
    let status: Status | undefined, next = previous;
    // Status is enough for routine refreshes. At startup, after a command, or
    // when status finds the erase guard, the operation must be read first.
    if (phase === "ready" && !eraseHeld() && !sendingErase) {
      try { status = await current.status(); }
      catch (error) {
        if (codeOf(error) !== "erase_in_progress") throw error;
        checkingErase = true; emit();
      }
    }
    if (!status || status.created !== created) {
      next = undefined;
      try { next = await current.erase.progress(); }
      catch (error) {
        if (codeOf(error) !== "operation_missing") {
          if (eraseActive()) { checkingErase = true; emit(); }
          throw error;
        }
      }
    }
    if (next && next.state !== "cancelled" && next.state !== "complete") {
      if (previous?.id !== next.id) discardForErase();
      operation = next; checkingErase = false; unlocked = false;
      phase = "ready"; problem = null; emit(); return;
    }
    // The service refuses status while erasing. A successful read also rules out
    // an unfinished operation that began after the progress request.
    status ??= await current.status().catch(error => {
      if (codeOf(error) === "erase_in_progress" || eraseActive()) { checkingErase = true; emit(); }
      throw error;
    });
    const was = unlocked;
    if (!next && previous && "irreversible" in previous) {
      if (previous.irreversible || !status.created) { checkingErase = true; emit(); return; }
      next = { id: previous.id, state: "cancelled", actions: [], reason: "cancelled", cosmic: previous.outcome?.cosmic ?? "unconfirmed" };
    }
    if (next?.state === "complete" && status.created) next = undefined;
    if (next?.state === "complete" && previous?.state !== "complete") discardForErase();
    operation = next; checkingErase = false;
    created = status.created; unlocked = status.unlocked;
    // The service ends every unlock prompt when the vault opens; the next list will say so, but the screen need not wait for it.
    if (unlocked && prompts.some(prompt => prompt.kind === "unlock")) { prompts = prompts.filter(prompt => prompt.kind !== "unlock"); checkDrain = true; if (!prompts.length) wakePrompts(); }
    if (ticks++ % 5 === 0 || previous && "phase" in previous) { try { settings = await current.settings.get(); } catch {} }
    // Windows Hello is set up when the service holds its wrapped key, and can be set up when the helper says it is available.
    hello = status.hello?.enabled === true; helloAvailable = status.hello?.available === true; proof = unlocked && status.proofValid === true;
    if (was !== unlocked) await enrich();
    phase = "ready"; problem = null; if (previous && "phase" in previous) wakePrompts(); emit();
  }
  let refreshing = Promise.resolve();
  function refresh() {
    const next = refreshing.then(readState);
    refreshing = next.catch(() => {});
    return next;
  }
  /** Reads the state now instead of at the next turn. `settings` reads the settings too, which are otherwise read every fifth turn. */
  const refreshed = async (settings = false) => { if (settings) ticks = 0; try { await refresh(); } catch {} };
  async function promptLoop() {
    let misses = 0;
    while (!stopped) {
      if (!client || eraseHeld()) { await sleep(500, true); continue; }
      try {
        // The service answers at once while a prompt waits and holds the call for up to 25 seconds when none does.
        const immediate = checkDrain || prompts.length > 0;
        const generation = promptGeneration, list = await client.prompts.list(immediate); misses = 0;
        if (stopped) return;
        if (generation !== promptGeneration || eraseHeld()) continue;
        await setPrompts(list);
        if (immediate && list.length === 0 && !answering.size) { checkDrain = false; for (const listener of [...drains]) listener(); }
        await sleep(list.length ? 1000 : 100, true);
      } catch { if (stopped) return; misses++; await sleep(Math.min(30000, 1000 * 2 ** Math.min(misses - 1, 5))); }
    }
  }
  async function mainLoop() {
    let limited = 0;
    while (!stopped) {
      try {
        if (!client) { client = await options.connect(); if (!started) { started = true; void promptLoop(); } }
        await refresh(); failures = 0; limited = 0;
      } catch (error) {
        // Asked too often: the service is there, so what is on screen stays and the next read waits longer.
        if (codeOf(error) === "rate_limited") limited = Math.min(limited + 1, 4);
        else {
          failures++;
          if (!client || failures >= 2) { phase = "unavailable"; problem = ["not_installed", "invalid_install"].includes(codeOf(error)) ? "not_installed" : "unavailable"; emit(); }
        }
      }
      if (!stopped) await sleep(limited ? Math.min(30000, REFRESH_MS * 2 ** limited) : failures ? Math.min(30000, REFRESH_MS * 2 ** Math.min(failures, 4)) : eraseHeld() ? 500 : REFRESH_MS);
    }
  }
  /** Runs one answer of the person against the service, then reads the state back so the window shows the result. */
  async function act<T extends object = {}>(work: (service: Client) => Promise<T | void>): Promise<Result<T>> {
    const service = client; if (!service) return { ok: false, code: "unavailable" };
    let value: T | void;
    try { value = await work(service); } catch (error) { return failure(error); }
    await refreshed(); return { ok: true, ...(value ?? {}) } as Result<T>;
  }
  async function eraseChange(work: (service: Client) => Promise<EraseOperation>): Promise<Result> {
    const service = client;
    if (!service || sendingErase) return { ok: false, code: service ? "busy" : "unavailable" };
    sendingErase = true;
    try {
      const next = await work(service);
      // Keep the first operation ID even if the following read loses contact.
      await refreshing;
      if (next.state !== "cancelled" && next.state !== "complete" && operation?.id !== next.id) {
        discardForErase(); operation = next; unlocked = false; emit();
      }
      await refreshed();
      return { ok: true };
    } catch (error) {
      const result = failure(error);
      if (result.code === "unavailable" || result.code === "erase_in_progress") {
        checkingErase = true; emit();
      }
      await refreshed();
      return result;
    } finally { sendingErase = false; wake(); }
  }
  /** An answered prompt leaves the screen at once, even while the next list from the service still carries it. */
  // A signing request is answered like a key: Windows Hello or the master password.
  const signs = (kind: Prompt["kind"] | undefined) => kind === "signcreate" || kind === "sign";
  const answered = (id: string) => { gone.add(id); prompts = prompts.filter(prompt => prompt.id !== id); checkDrain = true; };
  function answer(id: string, kind: Prompt["kind"] | undefined, work: (service: Client, prompt: Prompt) => Promise<unknown>) {
    const prompt = shown();
    if (!prompt || prompt.id !== id || kind && prompt.kind !== kind) return Promise.resolve({ ok: false, code: "not_found" } as const);
    if (kind && Date.now() >= Date.parse(prompt.expiresAt)) return Promise.resolve({ ok: false, code: "expired" } as const);
    if (answering.has(id)) return Promise.resolve({ ok: false, code: "not_pending" } as const);
    answering.add(id);
    return act(async service => { await work(service, prompt); answered(id); }).finally(() => { answering.delete(id); if (!prompts.length) { checkDrain = true; wakePrompts(); } });
  }
  /** A pick the service refuses as no longer pending, or whose key is gone or emptied, may be a key that changed under the card: the options are read again, so the card shows what the service holds. */
  async function pickAnswer(id: string, work: (service: Client, prompt: Prompt) => Promise<unknown>) {
    const result = await answer(id, "pick", work), current = client;
    if (!result.ok && (result.code === "not_pending" || result.code === "not_found") && current && prompts.some(prompt => prompt.id === id)) { try { picks.set(id, (await current.keys.pickOptions(id)).keys); emit(); } catch {} }
    return result;
  }
  /** Approves exactly the requests the person reviewed. One that is gone refuses the whole answer; one that arrived after the review stays waiting. */
  function approveGroup(reviewed: readonly string[], proof?: { password: string } | { hwnd: string }): Promise<Result<{ failed: number }>> {
    if (answering.size) return Promise.resolve({ ok: false, code: "not_found" });
    const waiting = new Set(batchOf().map(prompt => prompt.id)), ids = [...new Set(reviewed)];
    if (!ids.length || !ids.every(id => waiting.has(id))) return Promise.resolve({ ok: false, code: "review_changed" });
    for (const id of ids) answering.add(id);
    return act(async service => {
      const { results } = await service.prompts.approveAll(ids, proof);
      for (const result of results) if (result.ok) answered(result.id);
      return { failed: results.filter(result => !result.ok).length };
    }).finally(() => { for (const id of ids) answering.delete(id); checkDrain = true; wakePrompts(); });
  }
  return {
    start() { void mainLoop(); },
    async stop() {
      stopped = true; wake(); const service = client; client = undefined;
      if (!service) return;
      // Closing after the last request was answered leaves what arrived since for the next start; only a window the person closed by hand ends the ssh requests it held.
      const ssh = draining ? [] : prompts.filter(prompt => prompt.kind === "ssh" || prompt.kind === "unlock" && /^ssh-[a-f0-9]{32}$/.test(prompt.app.id));
      const close = async () => {
        await Promise.allSettled(ssh.map(prompt => service.prompts.dismiss(prompt.id)));
        await service.close().catch(() => undefined);
      };
      await Promise.race([close(), new Promise<void>(done => setTimeout(done, 3000).unref())]);
    },
    snapshot,
    /** The connection to the service, for the calls that need it directly; nothing when Vault is out of reach. */
    service: () => client,
    onChange(listener: (snapshot: Snapshot) => void) { changes.add(listener); },
    /** Called with the ids of prompts this window has not seen before. */
    onArrival(listener: (ids: string[]) => void) { arrivals.add(listener); },
    onDrained(listener: () => void) { drains.add(listener); },
    /** The window is closing because every request was answered: no request that arrives from now on is read, dismissed or answered by it. */
    closeDrained() { draining = true; stopped = true; wake(); wakePrompts(); },
    refresh: refreshed,
    retry() { failures = 0; wake(); },
    recovery: () => held,
    /** Whether the recovery key held now was saved or printed. */
    secured: () => secured,
    secure() { secured = true; },
    release() { held = undefined; secured = false; },
    /** The choices go to the service first; the window follows what the service answers. */
    saveSettings: (next: Settings) => act(async service => { settings = await service.settings.set(toService(next)); }),
    enableHello: (password: string) => act(service => service.hello.enable(password)),
    changePassword: (current: string, next: string, confirm: string) => act(service => service.password.change(current, next, confirm)),
    disableHello: () => act(service => service.hello.disable()),
    backup: { set(path: string, value: Backup | BackupHeader) { backup = { path, value }; }, clear() { backup = undefined; } },
    async erasePreview(): Promise<Result<{ preview: ErasePreview }>> {
      const service = client;
      if (!service || phase !== "ready" || eraseHeld() || sendingErase) return { ok: false, code: eraseHeld() ? "erase_in_progress" : "unavailable" };
      try { const facts = await service.erase.preview(); preview = facts; return { ok: true, preview: facts }; }
      catch (error) { const result = failure(error); if (result.code === "erase_in_progress") await refreshed(); return result; }
    },
    eraseStart(input: EraseStart): Promise<Result> {
      if (eraseHeld() || sendingErase) return Promise.resolve({ ok: false, code: "erase_in_progress" });
      const facts = preview; preview = undefined;
      if (!facts || facts.challenge !== input.challenge || Date.now() >= facts.expiresAt || input.word !== facts.word || input.removeCopies && !facts.cosmic.sync)
        return Promise.resolve({ ok: false, code: "erase_changed" });
      return eraseChange(service => service.erase.start(input));
    },
    eraseControl(id: string, action: EraseAction): Promise<Result> {
      if (!operation || checkingErase || operation.id !== id || !operation.actions.some(offered => offered === action))
        return Promise.resolve({ ok: false, code: "invalid" });
      // A restarted service has not heard from this app until its next heartbeat and would refuse the answer until then.
      return eraseChange(async service => { await service.present(); return service.erase.control(id, action); });
    },
    create: (password: string) => act(async service => { const { recovery } = await service.create(password); held = recovery; secured = false; return { recovery }; }),
    unlock: (password: string) => act(service => service.unlock(password)),
    unlockWithHello: () => act(service => service.hello.unlock(options.handle())),
    unlockPrompt: (id: string, password: string) => answer(id, "unlock", service => service.unlock(password)),
    unlockPromptWithHello: (id: string) => answer(id, "unlock", service => service.hello.unlock(options.handle())),
    recover: (recovery: string, password: string) => act(async service => { const result = await service.recover(recovery, password); held = result.recovery; secured = false; return { recovery: result.recovery }; }),
    lock: () => act(service => service.lock()),
    approveRun: (id: string, password: string) => answer(id, "run", service => service.runs.approve(id, password)),
    /** Approves with the proof of this sitting that the service still holds (see `proof` of the snapshot); a lapsed proof comes back as `proof_required`. */
    approveHeld: (id: string) => {
      const kind = shown()?.kind;
      return kind === "run" ? answer(id, "run", service => service.runs.approveHeld(id))
        : kind === "permission" ? answer(id, "permission", (service, prompt) => service.permissions.importHeld(prompt.app.id, id))
        : kind === "ssh" ? answer(id, "ssh", service => service.sshApprove(id, {}))
        : signs(kind) ? answer(id, kind, service => service.signing.approve(id, {}))
        : kind === "key" ? answer(id, "key", service => service.keys.approveHeld(id))
        : Promise.resolve({ ok: false, code: "not_found" } as const);
    },
    /** One proof for every request of the kind on screen: the master password, Windows Hello, or the proof of this sitting that the service still holds. Each request answers on its own; `failed` counts those that did not. */
    approveAll: approveGroup,
    approveAllWithHello: (ids: readonly string[]) => approveGroup(ids, { hwnd: options.handle() }),
    /** The requests "Approve all" would answer, as the window draws them, so the person can look at every one before the proof. */
    batchViews: (): PromptView[] => batchOf().sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0).map(prompt => toView(prompt, details.get(prompt.id))),
    /** Turns down every request of the kind on screen; no proof is needed. */
    rejectAll: (): Promise<Result<{ failed: number }>> => {
      const list = batchOf(); if (list.length < 2 || answering.size) return Promise.resolve({ ok: false, code: "not_found" });
      const ids = list.map(prompt => prompt.id); for (const id of ids) answering.add(id);
      return act(async service => {
        let failed = 0;
        for (const id of ids) { try { await service.prompts.dismiss(id); answered(id); } catch { failed++; } }
        return { failed };
      }).finally(() => { for (const id of ids) answering.delete(id); checkDrain = true; wakePrompts(); });
    },
    pickApproveHeld: (id: string, entry: string, label: string) => pickAnswer(id, service => service.keys.pickApproveHeld(id, entry, label)),
    approveRunWithHello: (id: string) => answer(id, "run", service => service.runs.approveWithHello(id, options.handle())),
    /** The permission goes to the app that asked, as named by the prompt on hand, never by the window. */
    allowImport: (id: string, password: string) => answer(id, "permission", (service, prompt) => service.permissions.importWithPassword(password, prompt.app.id, id)),
    keyApprove: (id: string, password: string) => signs(shown()?.kind) ? answer(id, shown()!.kind, service => service.signing.approve(id, { password })) : shown()?.kind === "ssh" ? answer(id, "ssh", service => service.sshApprove(id, { password })) : answer(id, "key", service => service.keys.approve(id, password)),
    keyApproveWithHello: (id: string) => signs(shown()?.kind) ? answer(id, shown()!.kind, service => service.signing.approve(id, { hwnd: options.handle() })) : shown()?.kind === "ssh" ? answer(id, "ssh", service => service.sshApprove(id, { hwnd: options.handle() })) : answer(id, "key", service => service.keys.approveWithHello(id, options.handle())),
    passkeyApprove: (id: string, choice: string, password: string) => { const kind = shown()?.kind; return kind === "passkeycreate" || kind === "passkeyget" ? answer(id, kind, service => service.passkeys.approve(id, choice, { password })) : Promise.resolve({ ok: false, code: "not_found" } as const); },
    passkeyApproveWithHello: (id: string, choice: string) => { const kind = shown()?.kind; return kind === "passkeycreate" || kind === "passkeyget" ? answer(id, kind, service => service.passkeys.approve(id, choice, { hwnd: options.handle() })) : Promise.resolve({ ok: false, code: "not_found" } as const); },
    /** The key goes to the app the prompt names, as the prompt on hand says, never as the window says; the service checks the entry. */
    pickApprove: (id: string, entry: string, label: string, password: string) => pickAnswer(id, service => service.keys.pickApprove(id, entry, label, password)),
    pickApproveWithHello: (id: string, entry: string, label: string) => pickAnswer(id, service => service.keys.pickApproveWithHello(id, entry, label, options.handle())),
    keyRevoke: (app: string, entry: string) => act(service => service.keys.revoke(app, entry)),
    keyUsage: () => act(async service => ({ usage: await service.keys.usage() })),
    remotePairStart: () => act(service => service.remote.pairStart()),
    remotePairWait: (id: string) => act(service => service.remote.pairWait(id)),
    remotePairCancel: (id: string) => act(service => service.remote.pairCancel(id)),
    remotePhones: () => act(async service => ({ phones: await service.remote.phones() })),
    remotePhoneRemove: (id: string) => act(service => service.remote.phoneRemove(id)),
    remotePhoneUnlock: (id: string, password?: string) => act(service => service.remote.phoneUnlock(id, password)),
    syncConflicts: () => act(async service => ({ conflicts: await service.sync.conflicts() })),
    syncConflictRestore: (id: string) => act(async service => { await service.sync.restore(id); }),
    syncConflictDismiss: (id: string) => act(async service => { await service.sync.dismiss(id); }),
    apps: () => act(async service => ({ apps: await service.apps.list() as AppView[] })),
    appAllow: (id: string) => act(async service => { await service.apps.allow(id); }),
    appRevoke: (id: string) => act(async service => { await service.apps.revoke(id); }),
    allowImportWithHello: (id: string) => answer(id, "permission", (service, prompt) => service.permissions.importWithHello(options.handle(), prompt.app.id, id)),
    /** The values go to the asking app as the prompt on hand names it; no proof is asked, the person's typing is the approval. A request with files takes them from `files`. */
    askAnswer: (id: string, action: "once" | "save", values: string[], files?: AskFiles) => answer(id, "entryask", (service, prompt) => {
      const count = prompt.kind === "entryask" ? prompt.summary.files?.length ?? 0 : 0;
      return count && files ? files.send(service, id, count, attached => service.ask.answer(id, action, values, attached)) : service.ask.answer(id, action, values);
    }),
    dismiss: (id: string) => answer(id, undefined, service => service.prompts.dismiss(id)),
    /**
     * A new vault from an encrypted backup: the backup's password must open the backup first, so a typing mistake never becomes the
     * master password. The vault is then created with that password and the backup restored into it.
     */
    async restoreBackup(password: string): Promise<Result<{ recovery: string; restored: boolean }>> {
      const chosen = backup; if (!chosen) return { ok: false, code: "no_backup" };
      try { (await openBackup(stateInput(chosen.value.envelope), password)).bytes.fill(0); } catch { return { ok: false, code: "wrong_backup_password" }; }
      const result = await act<{ recovery: string; restored: boolean }>(async service => {
        const { recovery } = await service.create(password); held = recovery; secured = false;
        let restored = false;
        try {
          const counts = await (chosen.value.version === 2 ? service.restoreFromFile(chosen.path, password) : service.restore(chosen.value, password));
          restored = counts.duplicates === 0 && counts.skipped === 0 && (chosen.value.version === 1 || counts.imported === chosen.value.counts.entries);
        } catch { /* The new vault still needs its recovery key. */ }
        return { recovery, restored };
      });
      if (result.ok) backup = undefined; return result;
    },
    /** A backup merged into the vault that is open, as `vault restore` does: the backup's password must open it first, and nothing changes the master password. */
    async restoreInto(password: string): Promise<Result<{ counts: ImportCount }>> {
      const chosen = backup; if (!chosen) return { ok: false, code: "no_backup" };
      try { (await openBackup(stateInput(chosen.value.envelope), password)).bytes.fill(0); } catch { return { ok: false, code: "wrong_backup_password" }; }
      const result = await act<{ counts: ImportCount }>(async service => ({ counts: await (chosen.value.version === 2 ? service.restoreFromFile(chosen.path, password) : service.restore(chosen.value, password)) }));
      if (result.ok) backup = undefined; return result;
    },
  };
}
export type Link = ReturnType<typeof createLink>;
