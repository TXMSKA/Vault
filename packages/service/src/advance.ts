// Approving in advance: "everything" for a while, and "always this request". Both answer requests of the batch kinds with no person in the moment, so both
// are given only with a fresh proof (the routes and the phone's signature check it), and neither ever answers what needs a choice or typing.
// "Everything" lives in memory only and ends at a lock, a stop, the close of Vault's app, its time or a restart. An "always" rule is kept in the home, sealed
// with the vault key, so a locked Vault knows none of them. Neither is synced.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { decryptJson, encryptJson } from "vault-core";
import type { Sealed } from "vault-core";
import type { AppView, Prompt } from "../../client/src/types.ts";
import { atomicJson, readCapped } from "../../client/src/files.ts";
import { ServiceError } from "./errors.ts";
import * as approvals from "./approvals.ts";
import type { Deps } from "./approvals.ts";

/** How far the clock may be found earlier than at the last check before "everything" is dropped. */
const CLOCK_SLACK_MS = 5000;
/** `perMinute` caps the automatic approvals of this device; `rules` the kept "always" rules; `entries` the automatic approvals remembered. */
export const ADVANCE_LIMITS = { perMinute: 30, rules: 200, entries: 200 };
export type Choice = { kind: "always" } | { kind: "all"; minutes: number | null };
/** The choice as a request carries it: "once" (or nothing), "always", "all:<minutes>" or "all:restart". Null is once. */
export function choiceOf(value: unknown): Choice | null {
  if (value === undefined || value === "once") return null;
  if (value === "always") return { kind: "always" };
  const match = typeof value === "string" ? /^all:(restart|[1-9][0-9]{0,3})$/.exec(value) : null;
  if (!match || match[1] !== "restart" && Number(match[1]) > 1440) throw new ServiceError("invalid");
  return { kind: "all", minutes: match[1] === "restart" ? null : Number(match[1]) };
}
/** The text a phone signs for a choice: the request and the choice together, so nobody on the way can widen it. The request is JSON, which holds no raw line break. */
export const allowText = (text: string, allow: unknown) => choiceOf(allow) ? `${text}\nallow:${allow as string}` : text;

/** The kinds a batch can answer; unlock, passkeys, picks and typed secrets always need the person. */
const KINDS = new Set<Prompt["kind"]>(["run", "key", "ssh", "permission", "signcreate", "sign"]);
/**
 * Names a terminal, an editor or an agent fills anew for each window or session: they say which window it is, never what the program does. "Always" leaves
 * them out, or the same command in the next window would be another request.
 */
const SESSION = /^(?:wt_session|wt_profile_id|sessionname|shlvl|windowid|_|oldpwd|pwd|temp|tmp|tmpdir|conemu(?:pid|serverpid|hwnd|drawhwnd|backhwnd)|term_session_id|iterm_session_id|vscode_(?:pid|ipc_hook|ipc_hook_cli|git_ipc_handle)|ssh_(?:client|connection|tty)|tmux|tmux_pane|sty|gpg_tty|xdg_session_id|invocation_id|journal_stream|claude_code_(?:session_id|sse_port))$/i;
const eligible = (prompt: Prompt) => KINDS.has(prompt.kind) && !(prompt.kind === "ssh" && !prompt.summary.entry);

/** What a rule names: `match` holds the whole of what must be equal, `title` and `detail` are for the list. */
export type Rule = { id: string; app: { id: string; name: string }; kind: Prompt["kind"]; match: string; title: string; detail: string; entry?: string; created: string };
export type Subject = { id: string; app: { id: string; name: string }; kind: Prompt["kind"]; /** Null when "always" cannot name it. */ match: string | null; title: string; detail: string; entry?: string };
export type Described = { kind: string; action: string; detail: string; fields: Record<string, unknown> };
/** One line of the automatic approvals: `outcome` is "automatic", or "limit" for a request left to the person because the minute's cap was reached. */
export type Automatic = { id: string; at: string; outcome: "automatic" | "limit"; by: "all" | "always"; app: { id: string; name: string }; kind: string; action: string; detail: string; fields: Record<string, unknown> };
export type AdvanceDeps = Deps & {
  home: string; now: () => number; log: (event: string, fields: Record<string, unknown>) => void; serial: <T>(run: () => Promise<T>) => Promise<T>;
  describe(prompt: Prompt): Described | null;
  /** "Everything" started, ended or was replaced. */
  changed(): void;
  /** "Everything" ended and the vault stays open: whatever it had put off applies now. */
  ended(): void;
  /** Tells the phones of one automatic approval. */
  told(entry: Automatic, createdAt: number, expiresAt: number): void;
};
type All = { until: number | null; seen: number; ticket: number };

export class Advance {
  private d: AdvanceDeps; private file: string;
  private all: All | null = null;
  private rulesList: Rule[] = []; private loaded: number | null = null;
  private recent: number[] = [];
  /** The requests left to the person: over the cap, or one whose automatic approval failed. */
  private skipped = new Set<string>();
  private entries: Automatic[] = [];
  /** A lock of Windows or a sleep that "everything" put off: it takes effect when "everything" ends. */
  private systemLocked = false;
  /** How many times "everything" ran out by its time, and how many each phone was told of. */
  private ran = 0; private told = new Map<string, number>();
  private writes: Promise<unknown> = Promise.resolve();
  private work = new Set<Promise<unknown>>();
  constructor(deps: AdvanceDeps) { this.d = deps; this.file = join(deps.home, "approvals.sealed"); }

  // ---- "everything" ----
  /** Whether "everything" holds, without ending it: the idle check asks this, so it changes nothing. */
  alive() {
    const all = this.all, now = this.d.now();
    return !!all && this.d.vault.memory.current(all.ticket) && now >= all.seen - CLOCK_SLACK_MS && (all.until === null || now < all.until);
  }
  /** What stands, ending it first when its time is over or the clock went back. */
  standing(): { until: number | null } | null {
    const all = this.all; if (!all) return null;
    if (!this.alive()) { this.end(all.until !== null && this.d.now() >= all.until ? "time" : "clock"); return null; }
    all.seen = Math.max(all.seen, this.d.now()); return { until: all.until };
  }
  /** Starts it, replacing the one that stood, and answers what already waits. The caller has checked a fresh proof. */
  start(minutes: number | null) {
    const ticket = this.d.vault.memory.ticket(); this.d.vault.memory.get(ticket);
    const now = this.d.now(); this.all = { until: minutes === null ? null : now + minutes * 60000, seen: now, ticket };
    this.skipped.clear();
    this.record("approve_all", "started"); this.d.changed(); this.claim();
  }
  stop() { this.end("stopped"); }
  private end(reason: "time" | "clock" | "stopped" | "lock" | "closed") {
    if (!this.all) return;
    this.all = null;
    if (reason === "time") this.ran++;
    this.record("approve_all", reason);
    this.d.apps.endLoans();
    const systemLocked = this.systemLocked; this.systemLocked = false;
    this.d.changed();
    if (reason === "lock") return;
    if (systemLocked) this.d.vault.memory.lock(); else this.d.ended();
  }
  /** A lock of Windows or a sleep. True when "everything" holds: the vault is then only closed to view, and locks when "everything" ends. */
  keepThroughSystemLock() {
    if (!this.standing()) return false;
    this.systemLocked = true; this.d.vault.memory.veil(); return true;
  }
  /** The person closed Vault's app. */
  closed() { this.end("closed"); }
  /** Whether it ran out by its time, nothing stands now and this phone was not told yet; asking tells. */
  takeEnded(phone: string) {
    if (this.all || this.ran === (this.told.get(phone) ?? 0)) return false;
    this.told.set(phone, this.ran); return true;
  }

  // ---- the vault ----
  /** The vault opened: the rules are read, and what waits is looked at again. */
  async opened() {
    this.systemLocked = false;
    const ticket = this.d.vault.memory.ticket();
    if (this.loaded !== ticket) {
      const rules = await this.read(ticket);
      if (!this.d.vault.memory.current(ticket)) return;
      this.rulesList = rules; this.loaded = ticket;
    }
    this.claim();
  }
  locked() {
    this.end(this.all && this.all.until !== null && this.d.now() >= this.all.until ? "time" : "lock");
    this.rulesList = []; this.loaded = null; this.skipped.clear(); this.d.prompts.taken.clear();
  }
  private async read(ticket: number): Promise<Rule[]> {
    try {
      const file = JSON.parse(await readCapped(this.file, 1024 * 1024)) as { version: number; sealed: Sealed };
      if (file?.version !== 1) return [];
      const { rules } = await decryptJson<{ rules: Rule[] }>(this.d.vault.memory.get(ticket), file.sealed, "approvals:always");
      return Array.isArray(rules) ? rules.slice(0, ADVANCE_LIMITS.rules) : [];
    } catch { return []; } // No file, or one sealed for an earlier vault key: no rules, and every request asks.
  }
  private async write(rules: Rule[]) {
    const next = this.writes.catch(() => undefined).then(async () => {
      if (!rules.length) { await rm(this.file, { force: true }); return; }
      const ticket = this.d.vault.memory.ticket(), sealed = await encryptJson(this.d.vault.memory.get(ticket), { rules }, "approvals:always");
      if (!this.d.vault.memory.current(ticket)) throw new ServiceError("locked", 423);
      await atomicJson(this.file, { version: 1, sealed });
    });
    this.writes = next; await next;
  }
  /** The rules are read before one is listed, added or removed, so a write never drops what the file holds. */
  private async ready() {
    const ticket = this.d.vault.memory.ticket(); this.d.vault.memory.get(ticket);
    if (this.loaded !== ticket) { const rules = await this.read(ticket); this.d.vault.memory.get(ticket); this.rulesList = rules; this.loaded = ticket; }
  }

  // ---- "always this request" ----
  /** What a waiting request is, taken before it is approved: a run's environment is gone once it starts. Null when nothing waits under that id. */
  subject(value: unknown): Subject | null {
    const id = typeof value === "string" ? value.toLowerCase() : "";
    const prompt = this.d.prompts.pending(true).find(row => row.id === id);
    return prompt ? this.subjectOf(prompt) : null;
  }
  private subjectOf(prompt: Prompt): Subject {
    const app = { ...prompt.app }, base = { id: prompt.id, app, kind: prompt.kind }, shown = this.d.describe(prompt), title = shown?.action ?? prompt.kind;
    if (prompt.kind === "run") {
      // Any other variable can change what the program does. Keep a fixed-size match even for a long command or environment.
      const asked = this.d.runs.batches.get(prompt.id)?.env, env = asked && Object.entries(asked).filter(([name]) => !SESSION.test(name)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      const match = env ? createHash("sha256").update(JSON.stringify(["run", app.id, prompt.summary, env])).digest("hex") : null;
      return { ...base, match, title, detail: `${prompt.summary.project} · ${prompt.summary.commands.map(argv => argv.join(" ")).join("; ")}`.slice(0, 300) };
    }
    if (prompt.kind === "key" || prompt.kind === "ssh") {
      const entry = prompt.summary.entry.toLowerCase();
      // The bytes an SSH client asks to sign are new on every connection, so the program and the key are the request.
      return { ...base, match: entry ? JSON.stringify([prompt.kind, app.id, entry]) : null, title, detail: prompt.summary.label, ...entry ? { entry } : {} };
    }
    if (prompt.kind === "sign" || prompt.kind === "signcreate") return { ...base, match: JSON.stringify([prompt.kind, app.id, prompt.summary.name]), title, detail: prompt.summary.name };
    if (prompt.kind === "permission") return { ...base, match: JSON.stringify(["permission", app.id]), title, detail: app.name };
    return { ...base, match: null, title, detail: "" };
  }
  /** Refuses, before anything is approved, a choice that request cannot take. */
  async check(choice: Choice, subject: Subject | null) {
    if (!subject) throw new ServiceError("not_pending", 409);
    if (!KINDS.has(subject.kind) || subject.kind === "ssh" && !subject.entry || choice.kind === "always" && subject.match === null) throw new ServiceError("invalid");
    if (choice.kind !== "always" || !(await this.d.vault.store.envelope()).state) return;
    // A locked vault reads no rule yet: the count is checked again when the rule is added.
    try { await this.ready(); } catch { return; }
    if (this.rulesList.length >= ADVANCE_LIMITS.rules && !this.rulesList.some(rule => rule.match === subject.match)) throw new ServiceError("limited", 429, { waiting: "rules" });
  }
  /** Applies the choice after its approval. False when the rule could not be kept: the request is approved all the same, and the next one asks. */
  async grant(choice: Choice, subject: Subject): Promise<boolean> {
    try {
      if (choice.kind === "all") { this.start(choice.minutes); return true; }
      await this.ready();
      if (this.rulesList.some(rule => rule.match === subject.match)) return true;
      if (subject.match === null || this.rulesList.length >= ADVANCE_LIMITS.rules) return false;
      const rules = [...this.rulesList, { id: randomUUID(), app: subject.app, kind: subject.kind, match: subject.match, title: subject.title, detail: subject.detail, ...subject.entry ? { entry: subject.entry } : {}, created: new Date(this.d.now()).toISOString() }];
      await this.write(rules); if (this.loaded === null) return false;
      this.rulesList = rules; this.record("approve_always", "added"); this.claim(); return true;
    } catch { return false; }
  }
  async rules() {
    await this.ready();
    return this.rulesList.map(({ id, app, kind, title, detail, created }) => ({ id, app: { ...app }, kind, title, detail, created }));
  }
  private async keep(filter: (rule: Rule) => boolean) {
    const rules = this.rulesList.filter(filter);
    if (rules.length === this.rulesList.length) return false;
    this.rulesList = rules; await this.write(rules); return true;
  }
  async revoke(id: string) {
    await this.ready();
    if (!await this.keep(rule => rule.id !== id)) throw new ServiceError("not_found", 404);
    this.record("approve_always", "revoked");
  }
  /**
   * The app was revoked, or one of its keys taken back: its rules go. With Vault locked they cannot be read, so the whole file goes, and every request asks
   * again: losing a rule costs one tap, keeping one of a revoked app would cost its secrets.
   */
  async drop(appId: string, entry?: string) {
    try { await this.ready(); } catch { await rm(this.file, { force: true }); this.rulesList = []; return; }
    await this.keep(rule => rule.app.id !== appId || entry !== undefined && rule.entry !== entry.toLowerCase());
  }

  // ---- answering on its own ----
  /** Takes each waiting request that "everything" or a rule answers. It marks them at once, so no window, phone or push shows one, and approves them in the service's queue. */
  claim() {
    const all = this.standing();
    if (!all && !this.rulesList.length) return;
    try { this.d.vault.memory.get(this.d.vault.memory.ticket()); } catch { return; }
    const waiting = this.d.prompts.pending(true);
    for (const id of this.skipped) if (!waiting.some(row => row.id === id)) this.skipped.delete(id);
    for (const prompt of waiting) {
      if (!eligible(prompt) || this.skipped.has(prompt.id)) continue;
      const subject = this.subjectOf(prompt), ruled = subject.match !== null && this.rulesList.some(rule => rule.match === subject.match);
      if (!all && !ruled) continue;
      const now = this.d.now(); this.recent = this.recent.filter(at => at > now - 60000 && at <= now + CLOCK_SLACK_MS);
      if (this.recent.length >= ADVANCE_LIMITS.perMinute) { this.skipped.add(prompt.id); this.note(prompt, "limit", ruled ? "always" : "all"); this.record("approve_auto", "limit", prompt.id); continue; }
      this.recent.push(now); this.d.prompts.taken.add(prompt.id);
      this.track(this.d.serial(() => this.answer(prompt, subject, ruled)));
    }
  }
  private async answer(prompt: Prompt, subject: Subject, ruled: boolean) {
    const waiting = () => this.d.prompts.pending(true, true).some(row => row.id === prompt.id);
    let by: "all" | "always" | null = null;
    try {
      // What decided it may be gone by the time the queue reaches it.
      if (ruled && this.rulesList.some(rule => rule.match === subject.match)) by = "always"; else if (this.standing()) by = "all";
      if (!by || !waiting()) return;
      const desk = this.d.apps.list().find(app => app.id === "vault-app") ?? this.d.apps.list().find(app => app.id === "vault-cli");
      const temporary = by === "all" ? () => this.alive() : undefined;
      if (temporary && !temporary()) return;
      await approvals.approveAs({ ...this.d, automatic: true, temporary }, prompt.kind, prompt.id, desk as AppView | undefined);
      const entry = this.note(prompt, "automatic", by);
      this.record(prompt.kind === "run" ? "run_approve" : prompt.kind === "permission" ? "app_permission" : "request", "automatic", prompt.id);
      this.d.told(entry, Date.parse(prompt.createdAt), Date.parse(prompt.expiresAt));
    } catch (error) {
      // What fails waits for the person, as today; a lock leaves it for the unlock.
      if (!(error instanceof Error && error.message === "locked")) this.skipped.add(prompt.id);
      by = null;
    } finally {
      this.d.prompts.taken.delete(prompt.id);
      if (!by && waiting()) this.d.prompts.announce();
    }
  }
  private note(prompt: Prompt, outcome: Automatic["outcome"], by: Automatic["by"]) {
    const shown = this.d.describe(prompt) ?? { kind: prompt.kind, action: prompt.kind, detail: prompt.app.name, fields: {} };
    const entry: Automatic = { id: prompt.id, at: new Date(this.d.now()).toISOString(), outcome, by, app: { ...prompt.app }, kind: shown.kind, action: shown.action, detail: shown.detail, fields: shown.fields };
    this.entries.push(entry); if (this.entries.length > ADVANCE_LIMITS.entries) this.entries.splice(0, this.entries.length - ADVANCE_LIMITS.entries);
    return entry;
  }
  /** The automatic approvals since the service started, newest first. */
  automatic() { return [...this.entries].reverse(); }
  /** A line that cannot be written is never silent: the vault locks, which ends "everything". */
  private record(event: string, outcome: string, requestId?: string) {
    try { this.d.log(event, { actor: "service", source: "advance", outcome, ...requestId ? { requestId } : {} }); } catch { this.d.vault.memory.lock(); }
  }
  private track(run: Promise<unknown>) { this.work.add(run); void run.catch(() => undefined).finally(() => this.work.delete(run)); }
  /** Resolves once the approvals and writes under way have ended. */
  async settle() { while (this.work.size) await Promise.allSettled([...this.work]); await this.writes.catch(() => undefined); }
  /** The erase of this vault: nothing of it is remembered. */
  forget() { this.entries = []; this.rulesList = []; this.loaded = null; this.skipped.clear(); this.recent = []; this.ran = 0; this.told.clear(); }
}
