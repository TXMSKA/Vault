export type Kind = "login" | "card" | "doc" | "note" | "key" | "custom" | "env" | "apikey";
export type Field = { id: string; name: string; value: string; secret: boolean };
export type Attachment = { id: string; name: string; type: string; size: number; chunks: string[] };
export type Entry = {
  id: string; kind: Kind; title: string; favorite: boolean; fields: Field[]; note: string;
  totp: string; recovery: { value: string; used: boolean }[]; files: Attachment[]; updatedAt: string;
  /** A glyph and its colour (`glyph:bot:#e5a06a`), or a small WebP picture (`image:` and base64). A save that leaves it out keeps the stored one; an empty one takes it away. */
  icon?: string;
};
export type EntryRow = { entry: Entry; version: number };
export type LoginSummary = { id: string; version: number; title: string; username: string; website: string };
export type AppIdentity = { id: string; name: string; kind: "cosmic" | "app" | "agent" };
export type Permission = "import" | `key:${string}`;
export type AppView = AppIdentity & { status: "granted" | "pending" | "revoked"; kinds: Kind[]; permissions: Permission[] };
export type ApiKey = { id: string; label: string };
export type ApiKeyValue = { key: string };
export type CosmicPasswordStatus = { state: "available" | "locked" | "none" };
export type CosmicPasswordValue = { password: string };
export type ApiKeyUsage = { entry: string; app: string; lastRead: string };
/** In the answer to vault-app and vault-cli only: whether Windows Hello can be used here, and whether it is set up for this vault (its wrapped key exists). */
export type HelloStatus = { available: boolean; enabled: boolean };
export type Status = { created: boolean; unlocked: boolean; present: number; idleMs: number; hello?: HelloStatus };
export type Settings = { idleMinutes: 1 | 5 | 15 | 30 | 60 | 240; lockWithLastApp: boolean; language: "system" | "en" | "es"; theme: "system" | "dark" | "light" };
export type PromptApp = { id: string; name: string };
type PromptBase = { id: string; app: PromptApp; createdAt: string; expiresAt: string };
/** What a prompt tells the person; never a secret value. A run's environment is not part of it. */
export type Prompt =
  | PromptBase & { kind: "unlock"; summary: { reason: string | null } }
  | PromptBase & { kind: "run"; summary: { project: string; cwd: string; commands: string[][] } }
  | PromptBase & { kind: "permission"; summary: { permission: "import" } }
  | PromptBase & { kind: "key"; summary: { entry: string; label: string } };
export type PromptState = "pending" | "done" | "cancelled" | "expired";
export type PromptTicket = { id: string; expiresAt: string };
export type ServiceRecord = { version: 1; pid: number; port: number; serviceVersion: string; startedAt: string };
export type InstallRecord = { version: 1; command: string; args: string[]; helper?: string; app?: string };
export interface TokenStore { get(): Promise<string | undefined>; set(token: string): Promise<void> }
export type ConnectOptions = { app: AppIdentity; tokens?: TokenStore; home?: string; startTimeoutMs?: number; heartbeatMs?: number };
export type ImportFormat = "1password" | "bitwarden" | "chrome" | "edge" | "firefox" | "apple" | "keepass" | "csv";
/** What a person may name as the source of a file: a format, or "auto" to let the file say. */
export type ImportSource = ImportFormat | "auto";
/** Which column of a generic CSV holds each part of a login; -1 for none. */
export type ImportMapping = { title: number; website: number; username: number; password: number; notes: number; totp: number };
export type ImportChoice = "both" | "keep" | "replace";
/** Something in the file that did not come across, by name. */
export type ImportUnmapped = { name: string; reason: "kind" | "state" | "passkey" | "history" | "limits" | "attachment_large" | "attachment_missing" | "attachment_room" | "otp" };
/** A conflict as the list shows it; the two sides come from `detail`. */
/** `inFile` is set when the entry it conflicts with is an earlier one of the same file, not one in Vault. */
export type ImportConflictRow = { index: number; kind: Kind; title: string; inFile?: true };
/** One line of a side: `value` is null while a secret one is hidden; `empty` and `differs` are known either way. */
export type ImportLine = { id: string; name: string; value: string | null; secret: boolean; empty: boolean; differs: boolean };
export type ImportSide = { title: string; lines: ImportLine[]; files: string[] };
export type ImportPreview = {
  session: string; source: ImportFormat; detected: boolean; file: string;
  /** Set (and nothing else filled) while a generic CSV needs its columns mapped. */
  columns: string[] | null; mapping: ImportMapping | null;
  kinds: Partial<Record<Kind, number>>; fresh: number; same: number; files: number;
  conflicts: ImportConflictRow[]; unmapped: ImportUnmapped[]; unmappedTotal: number;
};
export type ImportConflictDetail = { existing: ImportSide; incoming: ImportSide };
export type ImportResolution = { rest: ImportChoice; items: Record<string, ImportChoice> };
/** `unmapped` here is what failed at the write (attachments with no room left); what the file could not map was listed by the preview. */
export type ImportResult = ImportCount & { replaced: number; kept: number; files: number; unmapped: ImportUnmapped[] };
export type ImportCount = { imported: number; duplicates: number; skipped: number };
export type Backup = { format: "vault-backup"; version: 1; envelope: unknown; sealed: { iv: string; data: string } };
export type BackupHeader = { format: "vault-backup"; version: 2; envelope: unknown; counts: { entries: number; chunks: number } };
export type EnvImportCount = { added: number; replaced: number; unchanged: number; kept: number; skipped: number };
export type SyncStatus = { configured: boolean; origin: "folder" | "quantum" | null; folder: string | null; account: string | null; storage: { used: number; pool: number | null } | null; managedSync?: boolean | null; missingPolicies?: { id: string; version: string; path: string; url: string }[]; lastSynced: string | null; computers: string[]; pending: number; conflicts: number; failure: { writer: string | null; cause: string } | null };
export type SyncConflict = { id: string; kind: Kind | null; title: string; deviceId: string; time: string; deleted: boolean };
export type RunStatus = "pending" | "running" | "done" | "failed" | "stopped" | "rejected" | "expired";
export type RunRequest = { project: string; commands: string[][]; cwd: string; env: Record<string, string> };
export type RunSummary = {
  id: string; project: string; app: { id: string; name: string }; cwd: string; commands: string[][]; status: RunStatus; createdAt: string; expiresAt: string;
  /** Names of the project's values too short to hide in the output; null while Vault is locked. */
  short: string[] | null; problem?: "missing" | "ambiguous";
};
export type RunChunk = { seq: number; command: number; stream: "stdout" | "stderr"; text: string };
export type RunCommandState = { status: "waiting" | "running" | "done" | "failed" | "skipped" | "stopped"; exit: number | null; reason?: string; truncated: boolean };
export type RunProgress = { id: string; project: string; status: RunStatus; reason?: string; expiresAt: string; commands: RunCommandState[]; chunks: RunChunk[]; next: number; more: boolean };
export interface Client {
  chunks: { put(data: string[]): Promise<{ ids: string[] }>; get(entry: string, ids: string[]): Promise<{ data: string[] }>; remove(ids: string[]): Promise<{ ok: true }> };
  sync: {
    status(): Promise<SyncStatus>; setup(folder: string): Promise<SyncStatus>; join(folder: string, credentials: { password: string } | { recovery: string }): Promise<SyncStatus>;
    quantum: { signIn(api: string, site: string): Promise<{ url: string; id: string }>; acceptance(): Promise<{ url: string; id: string }>; poll(id: string, signal?: AbortSignal): Promise<{ pending: true } | { account: string }>; wait(id: string): Promise<{ account: string }>; cancelAcceptance(id: string): Promise<{ ok: true }>; account(): Promise<{ account: string; datasets: number }>; signOut(): Promise<{ ok: true }> };
    setupQuantum(): Promise<SyncStatus>; joinQuantum(credentials: { password: string } | { recovery: string }): Promise<SyncStatus>; switchToQuantum(): Promise<SyncStatus>;
    now(): Promise<SyncStatus>; conflicts(): Promise<SyncConflict[]>; restore(id: string): Promise<{ ok: true }>; dismiss(id: string): Promise<{ ok: true }>; leave(remove: boolean): Promise<{ ok: true }>;
  };
  status(): Promise<Status>;
  create(password: string): Promise<{ recovery: string }>;
  unlock(password: string): Promise<{ ok: true }>;
  recover(recovery: string, password: string): Promise<{ recovery: string }>;
  hello: { enable(password: string): Promise<{ ok: true }>; unlock(hwnd: string): Promise<{ ok: true }>; disable(): Promise<{ ok: true }> };
  lock(): Promise<{ ok: true }>;
  present(): Promise<{ ok: true }>;
  cosmic: {
    passwordStatus(email: string): Promise<CosmicPasswordStatus>;
    readPassword(email: string): Promise<CosmicPasswordValue>;
  };
  close(): Promise<void>;
  logins(origin: string): Promise<EntryRow[]>;
  listLogins(): Promise<LoginSummary[]>;
  getLogin(id: string): Promise<EntryRow>;
  entries: { list(): Promise<EntryRow[]>; get(id: string): Promise<EntryRow>; save(entry: Entry, expected: number): Promise<{ version: number }>; remove(id: string, expected: number): Promise<{ ok: true }> };
  keys: {
    list(): Promise<ApiKey[]>; read(id: string): Promise<ApiKeyValue>;
    approve(id: string, password: string): Promise<{ ok: true }>; approveWithHello(id: string, hwnd: string): Promise<{ ok: true }>;
    revoke(app: string, entry: string): Promise<{ ok: true }>; usage(): Promise<ApiKeyUsage[]>;
  };
  environment(project: string): Promise<Record<string, string>>;
  import(format: ImportFormat, text: string): Promise<ImportCount>;
  importer: {
    preview(path: string, source?: ImportSource, mapping?: ImportMapping | null): Promise<ImportPreview>;
    detail(session: string, index: number, reveal: boolean): Promise<ImportConflictDetail>;
    commit(session: string, resolution: ImportResolution): Promise<ImportResult>;
    cancel(session: string): Promise<{ ok: true }>;
  };
  importEnv(project: string, text: string): Promise<EnvImportCount>;
  runs: {
    submit(request: RunRequest): Promise<{ id: string; expiresAt: string }>; get(id: string, after?: number): Promise<RunProgress>; list(): Promise<RunSummary[]>;
    approve(id: string, password: string): Promise<{ ok: true }>; approveWithHello(id: string, hwnd: string): Promise<{ ok: true }>; reject(id: string): Promise<{ ok: true }>;
  };
  export(password: string): Promise<Backup>;
  restore(backup: Backup, password: string): Promise<ImportCount>;
  exportToFile(password: string, path: string): Promise<{ entries: number; chunks: number; bytes: number }>;
  restoreFromFile(path: string, password: string): Promise<ImportCount>;
  apps: { list(): Promise<AppView[]>; self(): Promise<AppView>; allow(id: string): Promise<AppView>; revoke(id: string): Promise<AppView> };
  /** `app` names the app that receives the permission; only vault-app and vault-cli may name one, after their own proof. */
  permissions: { importWithPassword(password: string, app?: string, requestId?: string): Promise<AppView>; importWithHello(hwnd: string, app?: string, requestId?: string): Promise<AppView>; request(): Promise<PromptTicket> };
  settings: { get(): Promise<Settings>; set(value: Settings): Promise<Settings> };
  /** `list` (vault-app only) and `wait` (the app that asked) hold the call for up to 25 seconds; `wait` is called again while the state is pending. */
  prompts: { list(immediate?: boolean): Promise<Prompt[]>; dismiss(id: string): Promise<{ ok: true }>; unlock(reason?: string): Promise<PromptTicket>; wait(id: string): Promise<{ state: PromptState }> };
}
