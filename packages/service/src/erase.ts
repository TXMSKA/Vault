import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { syncPatterns } from "vault-core";
import { readCapped } from "../../client/src/files.ts";
import type { EraseAction, EraseFailureCode, EraseOperation, ErasePhase, ErasePreview, EraseResult, EraseStart } from "../../client/src/types.ts";
import { ServiceError } from "./errors.ts";
import { checkFolderInventory, eraseFolder, flushDirectory, inventoryFolder, validateFolderErase, writeLocalRecord } from "./local.ts";
import type { FolderErase } from "./local.ts";
import { directoryIdentity, localError, missingPath, removeEmpty } from "./local-path.ts";
import type { Apps } from "./secrets.ts";
import type { Vault } from "./vault.ts";
import type { Sync } from "./sync.ts";
import type { helloAdapter } from "./hello.ts";
import type { CopyErase } from "./quantum.ts";

const expiry = 5 * 60 * 1000;
const steps = ["session", "sync", "hello", "apps", "local", "vault", "activity", "complete"] as const;
type Step = typeof steps[number];
type Record = { version: 1; id: string; phase: ErasePhase | "complete"; folder: FolderErase | null; descriptorReady?: true; result: EraseResult };
type Challenge = { preview: ErasePreview; caller: string; signature: string; ticket: number; chain: number };
type Hooks = {
  sync(): Sync;
  quiesce(): Promise<void>;
  retire?(): Promise<void>;
  resume(): void;
  reset(): Promise<void>;
  word(): ErasePreview["word"];
};
const stale = () => new ServiceError("erase_changed", 409);
const busy = () => new ServiceError("erase_in_progress", 409);
const code = (error: unknown) => error instanceof ServiceError ? error.code : "erase_incomplete";
const shownCodes = new Set<EraseFailureCode>([
  "erase_incomplete", "local_missing", "local_changed", "local_locked", "local_offline", "local_permission", "local_unsafe",
  "local_full", "local_incomplete", "local_verify", "local_unsupported", "local_unsupported_format", "local_invalid",
  "local_inside_home", "local_relative", "local_system", "local_too_long", "locked", "limited",
  "sync_unavailable", "sync_busy", "sync_timeout", "sync_signin_required", "sync_plan_required", "sync_acceptance_required",
  "copy_mismatch", "dataset_erased", "app_upgrade_required", "copy_precondition_required", "erase_confirmation_required",
]);
const uuid = syncPatterns.writer.source.slice(1, -1);
const withTemp = (names: string) => new RegExp(`^(?:${names})(?:\\.${uuid}\\.tmp)?$`);
const storeFile = new RegExp(`^(?:envelope\\.json|\\.lock|(?:entry|chunk|deleted)-${uuid}\\.json|\\.(?:tmp|reap)-${uuid})$`);
const syncFile = withTemp(`(?:commit|state|destinations|failure|detached|copy-stop|quantum-setup|quantum-switch|local-move|local-cleanup-${uuid})\\.json`);
const snapshotFile = withTemp("(?:[0-9]+|parts|versions)\\.json");
const keptFile = withTemp(`${uuid}(?:-${uuid})?\\.json`);

async function names(path: string) {
  try { await directoryIdentity(path); return await readdir(path); }
  catch (error) { if (missingPath(error)) return []; throw error; }
}
async function eraseFile(path: string) {
  try { await unlink(path); } catch (error) { if (!missingPath(error)) throw error; }
}
async function eraseFiles(path: string, match: RegExp) {
  for (const name of await names(path)) if (match.test(name)) await eraseFile(join(path, name));
}
async function eraseStore(path: string, staged = false) {
  for (const name of await names(path)) {
    if (storeFile.test(name)) await eraseFile(join(path, name));
    if (!staged && /^\.restore-[A-Za-z0-9]{6}$/.test(name)) {
      const child = join(path, name);
      await eraseFiles(child, new RegExp(`^(?:entry-[0-9]+|chunk-${uuid})\\.json$`));
      await removeEmpty(child);
    }
  }
}
async function erasePrivate(home: string) {
  const sync = join(home, "sync");
  for (const kind of ["index", "outbox"]) {
    const path = join(sync, kind);
    for (const name of await names(path)) if (syncPatterns.writer.test(name)) {
      const item = join(path, name);
      if (kind === "outbox") {
        const store = join(item, "store"), snapshot = join(item, "snapshot");
        await eraseStore(store, true); await removeEmpty(store);
        await eraseFiles(snapshot, snapshotFile); await removeEmpty(snapshot);
        await eraseFiles(item, withTemp("state\\.json"));
      } else await eraseFiles(item, snapshotFile);
      await removeEmpty(item);
    }
    await removeEmpty(path);
  }
  const kept = join(sync, "kept"), previous = join(sync, "previous");
  await eraseFiles(kept, keptFile); await removeEmpty(kept);
  await eraseStore(previous); await removeEmpty(previous);
  await eraseFiles(sync, syncFile); await removeEmpty(sync);
  await eraseStore(join(home, "store"));
  // What a locked vault read to let a phone unlock it, and a write of it that a crash left behind.
  await eraseFiles(home, withTemp("remote-unlock\\.json"));
  // The phones paired with this vault, sealed with its key, a write of them that a crash left behind, and stores set aside after a key change.
  await eraseFiles(home, withTemp("remote\\.sealed(?:\\.stale-\\d{1,16})?"));
  // The "Always this request" rules, sealed with the vault key.
  await eraseFiles(home, withTemp("approvals\\.sealed"));
}

export class Erase {
  private file: string;
  private home: string;
  private now: () => number;
  private vault: Vault;
  private apps: Apps;
  private hello: ReturnType<typeof helloAdapter>;
  private hooks: Hooks;
  private challenge: Challenge | null = null;
  private caller: string | null = null;
  private operation: EraseOperation | null = null;
  private task: Promise<void> | null = null;
  private record: Record | null = null;
  private key?: CryptoKey;
  private copies = false;
  private copyAttempt: CopyErase = {};
  private observedCosmic?: EraseResult["cosmic"];
  private approvalWait?: AbortController;
  private hasFolder = false;
  private stopping = false;
  constructor(home: string, now: () => number, vault: Vault, apps: Apps, hello: ReturnType<typeof helloAdapter>, hooks: Hooks) {
    this.home = home; this.now = now; this.vault = vault; this.apps = apps; this.hello = hello; this.hooks = hooks;
    this.file = join(home, "run", "erase.json");
  }
  get active() { return this.operation !== null && this.operation.state !== "complete" && this.operation.state !== "cancelled"; }
  private signature(hello: boolean, envelope: unknown, rows: Awaited<ReturnType<Vault["store"]["entries"]>>) {
    const hash = createHash("sha256").update(JSON.stringify([this.hooks.word(), this.hooks.sync().eraseBinding(), hello, this.apps.list(), envelope]));
    for (const row of rows) hash.update(JSON.stringify(row));
    return hash.digest("hex");
  }
  private async facts() {
    const envelope = await this.vault.store.envelope();
    const rows = envelope.state ? await this.vault.store.entries() : [];
    const hello = await this.hello.enabled();
    return { created: !!envelope.state, entries: rows.length, hello, signature: this.signature(hello, envelope, rows) };
  }
  async preview(caller: string): Promise<ErasePreview> {
    if (this.active) throw busy();
    const ticket = this.vault.memory.ticket(), chain = this.hooks.sync().quantum.authRevision(), local = await this.hooks.sync().eraseLocation();
    const facts = await this.facts(), { sync, account, boundAccount } = this.hooks.sync().eraseBinding();
    if (this.active || ticket !== this.vault.memory.ticket() || chain !== this.hooks.sync().quantum.authRevision()) throw stale();
    if (!facts.created) throw new ServiceError("not_found", 404);
    let unlocked = false;
    try { this.vault.memory.get(ticket); unlocked = !this.vault.memory.closed; } catch { /* Counts are hidden while locked. */ }
    const preview: ErasePreview = {
      challenge: randomUUID(), expiresAt: this.now() + expiry, word: this.hooks.word(), entries: unlocked ? facts.entries : null,
      hello: facts.hello, apps: this.apps.list().filter(app => app.status === "granted").map(({ id, name }) => ({ id, name })),
      cosmic: { sync, signedIn: !!account, email: account?.account ?? null, syncEmail: boundAccount?.account ?? null }, local,
    };
    this.challenge = { caller, preview, ticket, chain, signature: facts.signature };
    return preview;
  }
  async start(caller: string, input: EraseStart) {
    if (this.active) throw busy();
    const challenge = this.challenge;
    if (!challenge || challenge.caller !== caller || challenge.preview.challenge !== input.challenge) throw stale();
    this.challenge = null;
    if (this.now() >= challenge.preview.expiresAt || challenge.ticket !== this.vault.memory.ticket() || challenge.chain !== this.hooks.sync().quantum.authRevision()) throw stale();
    if (challenge.preview.word !== this.hooks.word()) throw stale();
    if (input.word !== challenge.preview.word) throw new ServiceError("erase_word");
    if (input.removeCopies && !challenge.preview.cosmic.sync) throw new ServiceError("invalid");
    this.caller = caller;
    this.copies = input.removeCopies;
    this.copyAttempt = {};
    this.observedCosmic = undefined;
    this.hasFolder = !challenge.preview.local.isDefault;
    try { this.key = this.vault.memory.get(challenge.ticket); } catch { this.key = undefined; }
    const id = randomUUID();
    const result: EraseResult = { folder: this.hasFolder ? "left_untouched" : "default", cosmic: input.removeCopies || challenge.preview.cosmic.sync ? "left_behind" : "not_requested", signOut: challenge.preview.cosmic.signedIn ? "unconfirmed" : "not_signed_in" };
    this.operation = { id, state: "running", phase: "prepared", irreversible: false, actions: [] };
    try {
      this.save({ version: 1, id, phase: "prepared", folder: null, result });
      this.phase("quiescing");
      // Leaving the sync runs a last round of it, which rewrites the store: what was shown is checked before it, and compared again as that round left it.
      if ((await this.facts()).signature !== challenge.signature) throw stale();
      await this.hooks.retire?.();
      challenge.signature = (await this.facts()).signature;
      await this.hooks.quiesce();
      const facts = await this.facts(), location = await this.hooks.sync().eraseLocation();
      if (this.stopping || facts.signature !== challenge.signature || JSON.stringify(location) !== JSON.stringify(challenge.preview.local)) throw stale();
    } catch (error) {
      await this.cancel();
      throw error;
    }
    this.launch(() => this.prepare());
    return this.progress(caller, id);
  }
  private view(caller: string, id: string | null) {
    // What the console started the person's own window also sees and answers, as the console's message says; the console never touches what the window started.
    const window = !!this.caller?.startsWith("vault-cli:") && caller.startsWith("vault-app:");
    if (!this.operation || this.caller && this.caller !== caller && !window || id !== null && this.operation.id !== id) throw new ServiceError("operation_missing", 404);
    return this.operation;
  }
  progress(caller: string, id: string | null): EraseOperation {
    const operation = this.view(caller, id), record = this.record;
    if (operation.state === "complete" || operation.state === "cancelled" || !record) return operation;
    const outcome: Partial<EraseResult> = {};
    const localFinished = steps.indexOf(record.phase as Step) > steps.indexOf("local");
    if (localFinished || !this.hasFolder && !record.folder || record.result.folder === "erased" || record.result.folder === "files_remain") outcome.folder = record.result.folder;
    if (this.observedCosmic) outcome.cosmic = this.observedCosmic;
    else if (!this.copies || record.result.cosmic !== "left_behind") outcome.cosmic = record.result.cosmic;
    else if (this.copyAttempt.ambiguous && operation.state === "blocked") outcome.cosmic = "unconfirmed";
    if (record.result.signOut === "confirmed" || steps.indexOf(record.phase as Step) > steps.indexOf("session")) outcome.signOut = record.result.signOut;
    return { ...operation, outcome };
  }
  approval(caller: string, id: string) {
    const operation = this.view(caller, id);
    if (operation.state !== "approval" || this.now() >= operation.expiresAt) throw new ServiceError("operation_missing", 404);
    return { approveUrl: operation.approveUrl, expiresAt: operation.expiresAt };
  }
  async control(caller: string, id: string, action: EraseAction) {
    const operation = this.view(caller, id);
    if (!operation.actions.some(offered => offered === action)) throw new ServiceError("invalid");
    if (operation.state === "approval" && action === "cancel") this.approvalWait?.abort();
    if (this.task) await this.task;
    if (this.view(caller, id) !== operation) return this.progress(caller, id);
    if (action === "cancel") await this.cancel();
    else if (operation.state === "blocked" && operation.irreversible) this.launch(() => this.finish());
    else {
      if (action === "erase_here") this.hasFolder = false;
      if (action === "skip") {
        this.copies = false;
        if (this.copyAttempt.ambiguous) this.save({ ...this.record!, result: { ...this.record!.result, cosmic: "unconfirmed" } });
      }
      this.launch(() => this.prepare());
    }
    return this.progress(caller, id);
  }
  private async cancel(reason: "cancelled" | "approval_expired" = "cancelled") {
    const record = this.record;
    const operation = this.operation;
    if (operation && "phase" in operation) this.operation = { id: operation.id, state: "running", phase: operation.phase, irreversible: false, actions: [] };
    try { await eraseFile(this.file); }
    finally {
      this.key = undefined;
      if (operation) this.operation = { id: operation.id, state: "cancelled", actions: [], reason, cosmic: this.observedCosmic ?? (this.copyAttempt.ambiguous ? "unconfirmed" : record?.result.cosmic ?? "not_requested") };
      this.record = null;
      this.hooks.resume();
    }
  }
  private save(record: Record) { writeLocalRecord(this.file, record); this.record = record; }
  private phase(phase: ErasePhase, irreversible = false) {
    const record = this.record!;
    this.save({ ...record, phase });
    this.operation = { id: record.id, phase, irreversible, state: "running", actions: [] };
  }
  private block(phase: ErasePhase, problem: "folder" | "cosmic" | "erase_incomplete", issue: string, irreversible = false) {
    const actions: EraseAction[] = irreversible ? ["retry"] : problem === "folder" ? ["retry", "cancel", "erase_here"] : problem === "cosmic" ? ["retry", "skip", "cancel"] : ["retry", "cancel"];
    const safe = shownCodes.has(issue as EraseFailureCode) ? issue as EraseFailureCode : "erase_incomplete";
    this.operation = { id: this.record!.id, state: "blocked", phase, irreversible, actions, problem, code: safe };
  }
  private launch(run: () => Promise<void>) {
    const task = run().catch(error => {
      const phase = this.record!.phase as ErasePhase;
      this.block(phase, "erase_incomplete", code(error), steps.some(step => step === phase));
    });
    this.task = task;
    void task.finally(() => { if (this.task === task) this.task = null; });
  }
  private async prepare() {
    if (this.stopping) return;
    this.phase("folder_check");
    let folder: FolderErase | null = null;
    let key = this.key;
    this.key = undefined;
    if (this.hasFolder) {
      try {
        const scope = await this.hooks.sync().eraseFolderBinding(key);
        if (!scope) throw stale();
        folder = await inventoryFolder(scope, key);
      } catch (error) { this.block("folder_check", "folder", localError(error).code); return; }
      finally { key = undefined; }
    }
    if (this.stopping) return;
    this.save({ ...this.record!, folder });
    if (this.copies) {
      this.phase("copies");
      const controller = new AbortController();
      this.approvalWait = controller;
      try {
        const cosmic = this.observedCosmic ?? await this.hooks.sync().eraseCosmicCopy({
          attempt: this.copyAttempt, signal: controller.signal, now: this.now,
          approval: ({ approveUrl, expiresAt }) => {
            if (!controller.signal.aborted) this.operation = { id: this.record!.id, phase: "copies", state: "approval", irreversible: false, actions: ["cancel"], approveUrl, expiresAt };
          },
        });
        this.observedCosmic = cosmic;
        this.save({ ...this.record!, result: { ...this.record!.result, cosmic } });
        if (controller.signal.aborted || this.stopping) { if (!this.stopping) await this.cancel(); return; }
        this.copies = false;
        this.operation = { id: this.record!.id, state: "running", phase: "copies", irreversible: false, actions: [] };
      } catch (error) {
        if (this.stopping) return;
        if (controller.signal.aborted || code(error) === "erase_approval_expired") await this.cancel(controller.signal.aborted ? "cancelled" : "approval_expired");
        else this.block("copies", this.observedCosmic ? "erase_incomplete" : "cosmic", code(error));
        return;
      } finally { this.approvalWait = undefined; }
    }
    if (folder) {
      try { await checkFolderInventory(folder); }
      catch (error) { this.block("folder_check", "folder", localError(error).code); return; }
    }
    if (this.stopping) return;
    this.phase("session", true);
    await this.finish();
  }
  private async finish() {
    const start = steps.indexOf(this.record!.phase as Step);
    for (const step of steps.slice(start)) {
      if (this.stopping) return;
      const record = this.record!;
      if (step === "complete") {
        await this.hooks.reset();
        this.save({ ...record, phase: step, folder: null });
        this.operation = { id: record.id, state: "complete", actions: [], result: record.result };
        return;
      }
      this.phase(step, true);
      switch (step) {
        case "session": {
          await this.hooks.sync().quantum.eraseSession(signOut => {
            const current = this.record!;
            if (current.result.signOut !== "confirmed") this.save({ ...current, result: { ...current.result, signOut } });
          });
          await eraseFiles(join(this.home, "secrets"), withTemp("quantum\\.json"));
          break;
        }
        case "sync": await this.hooks.sync().eraseDetach(); break;
        case "hello":
          await this.hello.disable();
          // Unlocking from a phone ends with Windows Hello: what a locked vault would read goes before anything of the vault does.
          await eraseFiles(this.home, withTemp("remote-unlock\\.json"));
          await eraseFiles(join(this.home, "secrets"), new RegExp(`^hello\\.json\\.${uuid}\\.tmp$`));
          flushDirectory(join(this.home, "secrets"));
          break;
        case "apps": {
          const revoked = await this.apps.erasePermissions();
          const clients = join(this.home, "secrets", "clients");
          for (const name of await names(clients)) if (revoked.some(id => withTemp(`${id}\\.token`).test(name))) await eraseFile(join(clients, name));
          await this.vault.picks.drain();
          await eraseFiles(join(this.home, "secrets"), withTemp("pick\\.json(?:\\.bad-[0-9]+)?"));
          await eraseFiles(join(this.home, "secrets"), new RegExp(`^apps\\.json\\.${uuid}\\.tmp$`));
          this.vault.picks.records = [];
          flushDirectory(join(this.home, "secrets"));
          break;
        }
        case "local": if (record.folder) {
          const remains = await eraseFolder(record.folder, record.descriptorReady === true, () => this.save({ ...this.record!, descriptorReady: true }));
          this.save({ ...this.record!, result: { ...record.result, folder: remains ? "files_remain" : "erased" } });
        } break;
        case "vault": await erasePrivate(this.home); flushDirectory(join(this.home, "store")); flushDirectory(this.home); break;
        case "activity":
          await eraseFile(join(this.home, "logs", "events.jsonl"));
          flushDirectory(join(this.home, "logs"));
          await eraseFiles(join(this.home, "run"), new RegExp(`^erase\\.json\\.${uuid}\\.tmp$`));
          break;
      }
    }
  }
  async recover() {
    let record: Record;
    try {
      const stat = await lstat(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024 * 1024) throw new ServiceError("erase_incomplete", 503);
      record = JSON.parse(await readCapped(this.file, stat.size));
    } catch (error) { if (missingPath(error)) return false; throw new ServiceError("erase_incomplete", 503); }
    if (record?.version !== 1 || !syncPatterns.writer.test(record.id)) throw new ServiceError("erase_incomplete", 503);
    if (["prepared", "quiescing", "folder_check", "copies"].includes(record.phase)) { await eraseFile(this.file); return false; }
    if (!steps.some(step => step === record.phase) || record.descriptorReady !== undefined && record.descriptorReady !== true ||
        !["default", "erased", "files_remain", "left_untouched"].includes(record.result?.folder) ||
        !["not_requested", "left_behind", "this_device_only", "pending", "erased", "empty", "unconfirmed"].includes(record.result?.cosmic) ||
        !["not_signed_in", "confirmed", "unconfirmed"].includes(record.result?.signOut) ||
        record.phase === "local" && record.result.folder === "erased" && !record.descriptorReady) throw new ServiceError("erase_incomplete", 503);
    if (record.folder) validateFolderErase(record.folder, this.home);
    this.record = record;
    if (record.phase === "complete") {
      this.operation = { id: record.id, state: "complete", actions: [], result: record.result };
      return false;
    }
    this.operation = { id: record.id, state: "running", phase: record.phase, irreversible: true, actions: [] };
    this.launch(() => this.finish());
    await this.task;
    return true;
  }
  async forgetCompleted() {
    if (this.operation?.state !== "complete") return;
    await eraseFile(this.file);
    this.record = null; this.operation = null;
  }
  async stop() { this.stopping = true; this.approvalWait?.abort(); await this.task; }
}
