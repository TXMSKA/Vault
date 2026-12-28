import { basename, dirname, join } from "node:path";
import type { Client } from "vault-client";
import type { JoinCredentials, Result } from "../shared/api.js";
import { codeOf } from "./link.ts";
/** Where the Cosmic account lives: the published Quantum, unless VAULT_QUANTUM_API and VAULT_QUANTUM_SITE name others (local tests). */
export const QUANTUM_DEFAULTS = { api: "https://quantum.txmska.com", site: "https://cosmic.txmska.com" };
export type QuantumConfig = { api: string; site: string } | undefined;
export function quantumConfig(env: NodeJS.ProcessEnv): QuantumConfig {
  const api = env.VAULT_QUANTUM_API?.trim(), site = env.VAULT_QUANTUM_SITE?.trim();
  return api && site ? { api, site } : QUANTUM_DEFAULTS;
}
export type SyncOptions = { allowed(): boolean; service(): Client | undefined; quantum(): QuantumConfig; openUrl(url: string): Promise<void>; chooseFolder(): Promise<string | undefined>; refresh(): Promise<void> };
/** An address the service named. The window never supplies one, and anything other than http(s) without userinfo is not opened. */
export function browserPage(value: string, site?: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw { code: "invalid" }; }
  if (url.protocol !== "https:" && url.protocol !== "http:" || url.username || url.password) throw { code: "invalid" };
  if (site !== undefined && url.origin !== new URL(site).origin) throw { code: "invalid" };
  return url.href;
}
/**
 * Browser pages and directory selections come from the service or the operating system. The renderer only requests the action.
 */
export function createSync(options: SyncOptions) {
  let signing: { url: string; completion: Promise<{ account: string }>; awaitingAcceptance: boolean } | undefined, attempt = 0, cancelledAttempt = 0;
  let revoke: Promise<unknown> | undefined;
  let joinSelection: { service: Client; path: string; selection: string } | undefined, joinAttempt = 0, changing = false;
  const forgetJoin = () => { joinAttempt++; joinSelection = undefined; };
  let accepting: { id: string; url: string } | undefined, acceptAttempt = 0, inFront = true, blurCount = 0, wakeFront: (() => void) | undefined, pollAbort: AbortController | undefined;
  async function run<T extends object>(work: (service: Client) => Promise<T>): Promise<Result<T>> {
    if (!options.allowed()) return { ok: false, code: "not_found" };
    const service = options.service(); if (!service) return { ok: false, code: "unavailable" };
    try { return { ok: true, ...await work(service) } as Result<T>; } catch (error) { return { ok: false, code: codeOf(error) }; }
  }
  const accountStatus = async (service: Client) => ({ account: await service.account.status() });
  const localStatus = async (service: Client) => ({ local: await service.local.status() });
  // A folder move and a Cosmic change cannot both start from the same vault state.
  const change = <T extends object>(work: (service: Client) => Promise<T>) => run(async service => {
    if (changing) throw { code: "busy" };
    changing = true;
    try { return await work(service); }
    finally { changing = false; }
  });
  async function pickFolder(service: Client) {
    const path = await options.chooseFolder();
    if (!path || !options.allowed() || options.service() !== service) throw { code: "cancelled" };
    return path;
  }
  // A cancelled sign-in can finish in the browser. Revoke the resulting session before another attempt uses it.
  function revokeWhenComplete(service: Client, completion: Promise<unknown>, mine: number) {
    void completion.then(() => {
      if (mine !== attempt || options.service() !== service) return;
      revoke = Promise.resolve().then(() => service.sync.quantum.signOut()).catch(() => undefined);
    }, () => undefined);
  }
  const untilFront = (mine: number) => inFront || mine !== acceptAttempt ? Promise.resolve() : new Promise<void>(resolve => { wakeFront = () => { wakeFront = undefined; resolve(); }; });
  return {
    accountStatus: () => run(accountStatus),
    disconnect: (input: { removeCopies: boolean; signOut: boolean }) => change(async service => ({ account: await service.account.disconnect(input) })),
    localStatus: () => run(localStatus),
    localChange: () => change(async service => {
      const { revision } = await service.local.status(), path = await pickFolder(service);
      const { selection } = await service.local.inspect(path, "move");
      await service.local.change(selection, revision);
      return localStatus(service);
    }),
    localRetry: () => change(async service => {
      const { revision } = await service.local.status();
      return { local: await service.local.retry(revision) };
    }),
    localDefault: () => change(async service => {
      const { isDefault, revision, state } = await service.local.status();
      if (isDefault || state !== "missing" && state !== "offline") throw { code: "local_changed" };
      await service.local.default(revision);
      return localStatus(service);
    }),
    localChooseJoin: () => change(async service => {
      const mine = ++joinAttempt, path = await pickFolder(service);
      if (mine !== joinAttempt) throw { code: "cancelled" };
      joinSelection = undefined;
      const selected = await service.local.inspect(path, "join");
      if (mine !== joinAttempt || service !== options.service()) throw { code: "cancelled" };
      joinSelection = { service, path: selected.path, selection: selected.selection };
      return { name: join(basename(dirname(selected.path)), basename(selected.path)) };
    }),
    localCancelJoin: () => {
      if (!options.allowed()) return { ok: false as const, code: "not_found" };
      forgetJoin();
      return { ok: true as const };
    },
    forgetJoin,
    forgetErase() {
      forgetJoin();
      attempt++; signing = undefined; revoke = undefined;
      acceptAttempt++; accepting = undefined; pollAbort?.abort(); wakeFront?.();
    },
    localJoin: (input: JoinCredentials) => change(async service => {
      const selected = joinSelection;
      forgetJoin();
      if (!selected || selected.service !== service) throw { code: "no_folder" };
      const mine = joinAttempt;
      try { await service.local.join(selected.selection, input); } catch (error) {
        // The service takes a selection once. After a wrong password the same folder is looked at again, so the person only types again.
        if (codeOf(error) === "locked") {
          const again = await service.local.inspect(selected.path, "join").catch(() => undefined);
          if (again && mine === joinAttempt && service === options.service()) joinSelection = { service, path: again.path, selection: again.selection };
        }
        throw error;
      }
      await options.refresh();
      return {};
    }),
    /** Starts the service flow and opens the page it returns. A second start replaces the first. */
    acceptance: () => run(async service => {
      const mine = ++acceptAttempt; accepting = undefined; pollAbort?.abort(); wakeFront?.();
      const started = await service.sync.quantum.acceptance();
      try {
        if (mine !== acceptAttempt) throw { code: "cancelled" };
        const url = browserPage(started.url);
        accepting = { id: started.id, url };
        await options.openUrl(url);
      } catch (error) {
        if (mine === acceptAttempt) accepting = undefined;
        await service.sync.quantum.cancelAcceptance(started.id).catch(() => undefined);
        throw error;
      }
      if (mine !== acceptAttempt) throw { code: "cancelled" };
      return {};
    }),
    /** Opens the page already started, without asking the service for another flow. */
    openAcceptance: () => run(async () => {
      if (!accepting) throw { code: "not_found" };
      await options.openUrl(browserPage(accepting.url)); return {};
    }),
    /**
     * One poll at a time, and only while the window is in front. A result that arrives after a blur is discarded;
     * the next poll, once the window is in front again, is what may finish the flow.
     */
    acceptanceWait: () => run(async service => {
      const id = accepting?.id, mine = acceptAttempt, sign = signing, signAttempt = attempt; if (!id) throw { code: "not_found" };
      for (;;) {
        if (mine !== acceptAttempt) throw { code: "cancelled" };
        if (!inFront) { await untilFront(mine); continue; }
        const focus = blurCount, controller = new AbortController(); pollAbort = controller;
        let result: { pending: true } | { account: string };
        try { result = await service.sync.quantum.poll(id, controller.signal); }
        catch (error) {
          if (pollAbort === controller) pollAbort = undefined;
          if (mine !== acceptAttempt) throw { code: "cancelled" };
          if (controller.signal.aborted) continue;
          throw error;
        }
        if (pollAbort === controller) pollAbort = undefined;
        if (mine !== acceptAttempt) throw { code: "cancelled" };
        if (controller.signal.aborted || !inFront || !("account" in result)) continue;
        await options.refresh();
        if (mine !== acceptAttempt || focus !== blurCount) continue;
        let account: string | undefined, datasets: number | undefined;
        if (sign && signing === sign && attempt === signAttempt) {
          let loaded: { account: string; datasets: number } | undefined, failure: unknown;
          try { loaded = await service.sync.quantum.account(); } catch (error) { failure = error; }
          if (mine !== acceptAttempt) throw { code: "cancelled" };
          if (focus !== blurCount) continue;
          if (loaded) { if (signing === sign && attempt === signAttempt) { account = loaded.account; datasets = loaded.datasets; signing = undefined; } }
          else {
            if (signing === sign && attempt === signAttempt && codeOf(failure) !== "sync_acceptance_required") signing = undefined;
            if (codeOf(failure) !== "sync_acceptance_required") throw failure;
          }
        }
        if (accepting?.id === id) accepting = undefined;
        return account !== undefined && datasets !== undefined ? { account, datasets } : {};
      }
    }),
    /** Blur pauses the acceptance poll. Focus lets it read again before any earlier result counts. */
    foreground(value: boolean) { if (inFront === value) return; inFront = value; if (value) wakeFront?.(); else { blurCount++; pollAbort?.abort(); } },
    /** Opens the sign-in page; a second call opens a fresh one and the first wait ends. */
    signIn: () => run(async service => {
      const quantum = options.quantum(); if (!quantum) throw { code: "quantum_url_required" };
      forgetJoin();
      const mine = ++attempt; signing = undefined;
      await revoke;
      if (mine !== attempt) throw { code: "cancelled" };
      const { url, id } = await service.sync.quantum.signIn(quantum.api, quantum.site);
      const completion = service.sync.quantum.wait(id);
      void completion.catch(() => undefined);
      if (mine !== attempt) {
        if (attempt === mine + 1 && cancelledAttempt === attempt) revokeWhenComplete(service, completion, attempt);
        throw { code: "cancelled" };
      }
      try {
        signing = { url: browserPage(url), completion, awaitingAcceptance: false };
        await options.openUrl(signing.url);
      } catch (error) {
        if (mine === attempt) { signing = undefined; revokeWhenComplete(service, completion, mine); }
        throw error;
      }
      if (mine !== attempt) throw { code: "cancelled" };
      return {};
    }),
    openSignIn: () => run(async () => {
      if (!signing || signing.awaitingAcceptance) throw { code: "not_found" };
      await options.openUrl(signing.url);
      return {};
    }),
    /** Waits for the browser; an older wait that a new sign-in replaced answers `cancelled`. */
    wait: () => run(async service => {
      const sign = signing, mine = attempt; if (!sign) throw { code: "not_found" };
      let retain = false;
      try {
        await sign.completion; if (mine !== attempt) throw { code: "cancelled" };
        try {
          const { account, datasets } = await service.sync.quantum.account();
          if (mine !== attempt) throw { code: "cancelled" };
          return { account, datasets };
        }
        catch (error) {
          if (mine === attempt && codeOf(error) === "sync_acceptance_required") {
            sign.awaitingAcceptance = true;
            retain = true;
          }
          throw error;
        }
      } catch (error) {
        if (mine !== attempt) throw { code: "cancelled" };
        throw error;
      }
      finally { if (mine === attempt && !retain) signing = undefined; }
    }),
    async cancel() {
      if (!options.allowed()) return { ok: false as const, code: "not_found" };
      const sign = signing, service = options.service();
      // Cancelling acceptance leaves the completed sign-in available for the next acceptance attempt.
      if (!sign?.awaitingAcceptance) {
        if (cancelledAttempt !== attempt) cancelledAttempt = ++attempt;
        signing = undefined;
        if (sign && service) revokeWhenComplete(service, sign.completion, attempt);
      }
      const id = accepting?.id; acceptAttempt++; accepting = undefined; pollAbort?.abort(); wakeFront?.();
      if (!id) return { ok: true as const };
      if (!service) return { ok: false as const, code: "unavailable" };
      try { await service.sync.quantum.cancelAcceptance(id); return { ok: true as const }; }
      catch (error) { return { ok: false as const, code: codeOf(error) }; }
    },
    enable: () => change(async service => {
      await service.sync.setupQuantum();
      await options.refresh();
      return accountStatus(service);
    }),
    join: (input: JoinCredentials) => change(async service => {
      forgetJoin();
      await service.sync.joinQuantum(input);
      await options.refresh();
      return {};
    }),
    now: () => change(async service => {
      const before = await accountStatus(service);
      if (!before.account.sync) return before;
      await service.sync.now();
      return accountStatus(service);
    }),
  };
}
export type Sync = ReturnType<typeof createSync>;
