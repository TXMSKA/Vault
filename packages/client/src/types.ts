export type ErasePreview = {
  challenge: string;
  /** Unix time in milliseconds, measured by the service. */
  expiresAt: number;
  word: "DELETE" | "BORRAR";
  /** Null while the vault is locked. */
  entries: number | null;
  hello: boolean;
  apps: { id: string; name: string }[];
  cosmic: { sync: boolean; signedIn: boolean; email: string | null; syncEmail: string | null };
  local: { path: string; isDefault: boolean; reachable: boolean; shared: boolean | null };
};
export type ErasePhase = "prepared" | "quiescing" | "folder_check" | "copies" | "session" | "sync" | "hello" | "apps" | "local" | "vault" | "activity";
export type EraseAction = "retry" | "skip" | "cancel" | "erase_here";
export type EraseResult = {
  folder: "default" | "erased" | "files_remain" | "left_untouched";
  /** Pending means Cosmic closed the copy to writes and still has bytes to remove. */
  cosmic: "not_requested" | "left_behind" | "this_device_only" | "pending" | "erased" | "empty" | "unconfirmed";
  signOut: "not_signed_in" | "confirmed" | "unconfirmed";
};
export type EraseApproval = { approveUrl: string; expiresAt: number };
export type EraseFailureCode =
  | "erase_incomplete" | "local_missing" | "local_changed" | "local_locked" | "local_offline" | "local_permission" | "local_unsafe"
  | "local_full" | "local_incomplete" | "local_verify" | "local_unsupported" | "local_unsupported_format" | "local_invalid"
  | "local_inside_home" | "local_relative" | "local_system" | "local_too_long" | "locked" | "limited"
  | "sync_unavailable" | "sync_busy" | "sync_timeout" | "sync_signin_required" | "sync_plan_required" | "sync_acceptance_required"
  | "copy_mismatch" | "dataset_erased" | "app_upgrade_required" | "copy_precondition_required" | "erase_confirmation_required";
export type EraseOperation = (
  | { id: string; state: "running"; phase: ErasePhase; irreversible: boolean; actions: [] }
  | ({ id: string; state: "approval"; phase: "copies"; irreversible: false; actions: ["cancel"] } & EraseApproval)
  | { id: string; state: "blocked"; phase: ErasePhase; irreversible: boolean; actions: EraseAction[]; problem: "folder" | "cosmic" | "erase_incomplete"; code: EraseFailureCode }
  | { id: string; state: "cancelled"; actions: []; reason: "cancelled" | "approval_expired"; cosmic: EraseResult["cosmic"] }
  | { id: string; state: "complete"; actions: []; result: EraseResult }
) & { /** Confirmed outcomes available while other steps are still running. */ outcome?: Partial<EraseResult> };
export type EraseStart = { challenge: string; word: string; removeCopies: boolean };
export type Kind = "login" | "card" | "doc" | "note" | "key" | "custom" | "env" | "apikey" | "ssh" | "signing";
export type Field = { id: string; name: string; value: string; secret: boolean };
export type Attachment = { id: string; name: string; type: string; size: number; chunks: string[] };
export type Entry = {
  id: string; kind: Kind; title: string; favorite: boolean; fields: Field[]; note: string;
  totp: string; recovery: { value: string; used: boolean }[]; files: Attachment[]; updatedAt: string;
  /** A glyph and its colour (`glyph:bot:#e5a06a`), or a small WebP picture (`image:` and base64). A save that leaves it out keeps the stored one; an empty one takes it away. */
  icon?: string;
  /** The passkeys of a login, without their private keys, which never leave the service. A save can only leave one out; without the list the stored ones stay. */
  passkeys?: PasskeyView[];
};
export type PasskeyView = { credentialId: string; rpId: string; rpName: string; userId: string; userName: string; displayName: string; signCount: number; created: string };
/** `hasCode` tells the console an entry keeps a 2FA key; its code is read with reveal("@code"). */
export type EntryRow = { entry: Entry; version: number; hasCode?: true };
/** `icon` is a glyph icon; a picture is only announced, and read with the login. `hasCode`: the login has a 2FA key. */
export type LoginSummary = { id: string; version: number; title: string; username: string; website: string; icon?: string; picture?: true; hasCode: boolean };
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
/** `proofValid` is told to Vault's own app only: the person's proof of this sitting still stands, so a request is approved with one click. */
/** `serving` comes with `unlocked: false`: Vault is closed to view and still answers requests while a confirmation stands. */
export type Status = { created: boolean; unlocked: boolean; serving?: boolean; present: number; idleMs: number; phoneUnlock?: boolean; hello?: HelloStatus; proofValid?: boolean; /** "Everything" is being approved in advance until then; null is until the device restarts. Told to Vault's own app and console only. */ approveAll?: { until: string | null } };
/** One automatic approval, or one request left to the person by the minute's cap (`outcome: "limit"`). `fields` are those of the request as a phone is shown it. */
export type AutomaticApproval = { id: string; at: string; outcome: "automatic" | "limit"; by: "all" | "always"; app: { id: string; name: string }; kind: string; action: string; detail: string; fields: Record<string, unknown> };
/** An "Always this request" rule, under the app that holds it. */
export type ApprovalRule = { id: string; app: { id: string; name: string }; kind: Prompt["kind"]; title: string; detail: string; created: string };
/** `kept` is false when the request was approved and its "Always" rule could not be saved. */
export type Approved = { ok: true; kept?: false };
export type Settings = { idleMinutes: number; lockWithLastApp: boolean; language: "system" | "en" | "es"; theme: "system" | "dark" | "light" };
/** How long one confirmation lasts, in minutes: 0 is every time and null is never (until Vault locks). */
export type ConfirmMinutes = number | null;
/** How long a request waits for its answer, in minutes. */
export type RequestMinutes = number;
/** `approveMinutes` is this computer's; `phoneMinutes: "computer"` gives a phone the time of the computer the request comes from. */
export type Timing = { approveMinutes: ConfirmMinutes; phoneMinutes: "computer" | ConfirmMinutes; requestMinutes: RequestMinutes; /** The duration a request offers for "everything". */ allowMinutes: number };
/** One computer of the synced vault; `own` is the one that answers. */
export type ComputerSettings = { id: string; name: string; approveMinutes: ConfirmMinutes; own: boolean };
/** What the service answers: the four choices of before, the times, and every computer it knows, this one first. */
export type SettingsView = Settings & Timing & { computers: ComputerSettings[] };
/** A change: the four choices of before whole, and only the times that change. */
export type SettingsChange = Settings & Partial<Timing>;
export type PromptApp = { id: string; name: string };
type PromptBase = { id: string; app: PromptApp; createdAt: string; expiresAt: string };
/** What a prompt tells the person; never a secret value. A run's environment is not part of it. */
export type Prompt =
  | PromptBase & { kind: "unlock"; summary: { reason: string | null; wants?: { kind: "key"; name: string } } }
  | PromptBase & { kind: "run"; summary: { project: string; cwd: string; commands: string[][] } }
  | PromptBase & { kind: "permission"; summary: { permission: "import" } }
  /** An app never allowed asked for something: what it would read once allowed. */
  | PromptBase & { kind: "app"; summary: { reads: "agent" | "browser" | "app" } }
  | PromptBase & { kind: "key"; summary: { entry: string; label: string } }
  | PromptBase & { kind: "ssh"; summary: { entry: string; label: string } }
  | PromptBase & { kind: "pick"; summary: Record<string, never> }
  | PromptBase & { kind: "signcreate"; summary: { name: string } }
  | PromptBase & { kind: "sign"; summary: { name: string; label: string; digest: string } }
  | PromptBase & { kind: "passkeycreate"; summary: { rpId: string; rpName: string; userName: string; targets: PasskeyTarget[] } }
  | PromptBase & { kind: "passkeyget"; summary: { rpId: string; rpName: string; accounts: PasskeyAccount[] } }
  | PromptBase & { kind: "entryask"; summary: { kind: EntryAskKind; name: string; note: string; fields: string[]; files?: string[]; exists: boolean } };
export type PasskeyWait = { state: PromptState; result?: { attestation: string; credentialId: string; entry: string } | { assertion: string; credentialId: string }; error?: string };
/** A login a new passkey may go to; `replaces` when it already holds a passkey for the same account. */
export type PasskeyTarget = { entry: string; title: string; username: string; replaces: boolean };
/** A passkey that answers a sign-in: the login it is in and the account it names. */
export type PasskeyAccount = { entry: string; title: string; credentialId: string; userName: string; displayName: string };
export type SigningPublic = { id: string; name: string; publicKey: string; fingerprint: string };
export type SigningWait = { state: PromptState; result?: SigningPublic | string; error?: string };
/** The kinds an agent may ask for; SSH and signing keys have their own requests. */
export type EntryAskKind = "apikey" | "env" | "login" | "card" | "doc" | "note" | "key" | "custom";
/** What an agent asks the person for: one value per label in `fields`, one chosen file per label in `files`. */
export type EntryAskInput = { kind: EntryAskKind; name: string; note?: string; fields: string[]; files?: string[] };
/** `values` come once, in the order asked; a repeated wait finds none. Only an API key and an environment return values; the other kinds name the labels in `fields`. `files` are the labels asked, never a file. */
export type EntryAskWait = { state: PromptState; saved?: boolean; entry?: string; values?: { label: string; value: string }[]; fields?: string[]; files?: string[] };
/** `code` is shown 4-4-4; `link` is the QR text; both end at `expiresAt`. */
export type RemotePairStart = { id: string; link: string; code: string; computer: string; expiresAt: string };
export type RemotePairWait = { state: "pending" | "paired" | "failed" | "expired"; phone?: string };
/** `unlock`: `on` the phone unlocks Vault, `ready` it has set its half and waits to be turned on from the computer, `off` it has not. */
export type RemotePhone = { id: string; name: string; pairedAt: string; lastSeen: string; unlock: "on" | "ready" | "off"; family?: "phone" | "tablet" };
export type PromptState = "pending" | "done" | "cancelled" | "expired";
/** The answer to one request of "Approve all": approved, or the code that says why not. */
export type BatchResult = { id: string; ok: true } | { id: string; ok: false; code: string };
export type PromptWait = { state: PromptState; entry?: { id: string; label: string } };
export type PickOption = { id: string; label: string; allowed: boolean; detail?: string; kind?: Kind };
export type PickOptions = { app: { id: string; name: string }; keys: PickOption[] };
export type PromptTicket = { id: string; expiresAt: string };
export type ServiceRecord = { version: 1; pid: number; port: number; serviceVersion: string; startedAt: string };
export type InstallRecord = { version: 1; command: string; args: string[]; helper?: string; app?: string };
export interface TokenStore { get(): Promise<string | undefined>; set(token: string): Promise<void> }
export type ConnectOptions = { app: AppIdentity; tokens?: TokenStore; home?: string; startTimeoutMs?: number; heartbeatMs?: number; requestOnly?: () => boolean;
  /** A call from an app never allowed waits for the person's answer and is sent again; false throws `pending` with the prompt id instead. */
  waitForAccess?: boolean;
  /** Told once, when a call starts waiting for the person to allow the app. */
  onAccess?: (prompt: string) => void };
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
export type LocalView = { path: string; isDefault: boolean; revision: number; state: "ready" | "checking" | "moving" | "missing" | "offline" | "permission" | "changed" | "incomplete" | "error"; problem: string | null };
export type LocalInspection = { selection: string; path: string; kind: "home" | "empty" | "same" | "existing" };
export type LocalOperation = { id: string; kind: "move" | "join"; phase: "committed" | "cleanup"; state: "done"; completed: number; total: number; problem: string | null; actions: "retry"[] };
export type AccountView = { signedIn: boolean; email: string | null; displayName: string | null; sync: boolean; managedSync: boolean | null; storage: SyncStatus["storage"]; storageStale: boolean; lastSynced: string | null; computers: number; pending: number; conflicts: number; problem: string | null };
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
export type ExportProof = { masterPassword: string } | { hwnd: string };
export interface Client {
  /** `proof` is the console's: an attachment is read only after the person's proof. */
  chunks: { put(data: string[]): Promise<{ ids: string[] }>; get(entry: string, ids: string[], proof?: ExportProof): Promise<{ data: string[] }>; remove(ids: string[]): Promise<{ ok: true }> };
  local: {
    status(): Promise<LocalView>;
    inspect(path: string, purpose: "move" | "join"): Promise<LocalInspection>;
    change(selection: string, revision: number, proof?: ExportProof): Promise<LocalOperation>;
    default(revision: number, proof?: ExportProof): Promise<LocalOperation>;
    retry(revision: number): Promise<LocalView>;
    join(selection: string, secret: { password: string } | { recovery: string }): Promise<LocalOperation>;
  };
  account: {
    status(): Promise<AccountView>;
    disconnect(options: { removeCopies: boolean; signOut: boolean }, proof?: ExportProof): Promise<AccountView>;
  };
  sync: {
    status(): Promise<SyncStatus>; setup(folder: string, proof?: ExportProof): Promise<SyncStatus>; join(folder: string, credentials: { password: string } | { recovery: string }): Promise<SyncStatus>;
    quantum: { signIn(api: string, site: string, proof?: ExportProof): Promise<{ url: string; id: string }>; acceptance(): Promise<{ url: string; id: string }>; poll(id: string, signal?: AbortSignal): Promise<{ pending: true } | { account: string }>; wait(id: string): Promise<{ account: string }>; cancelAcceptance(id: string): Promise<{ ok: true }>; account(): Promise<{ account: string; datasets: number }>; signOut(proof?: ExportProof): Promise<{ ok: true }> };
    setupQuantum(proof?: ExportProof): Promise<SyncStatus>; joinQuantum(credentials: { password: string } | { recovery: string }): Promise<SyncStatus>; switchToQuantum(proof?: ExportProof): Promise<SyncStatus>;
    now(): Promise<SyncStatus>; conflicts(): Promise<SyncConflict[]>; restore(id: string, proof?: ExportProof): Promise<{ ok: true }>; dismiss(id: string, proof?: ExportProof): Promise<{ ok: true }>; leave(remove: boolean, proof?: ExportProof): Promise<{ ok: true }>;
  };
  status(): Promise<Status>;
  create(password: string): Promise<{ recovery: string }>;
  /** `prompt` is the unlock card that named a key and was shown when the person unlocked from it (Vault's own app only). */
  unlock(password: string, prompt?: string): Promise<{ ok: true }>;
  recover(recovery: string, password: string): Promise<{ recovery: string }>;
  hello: { enable(password: string): Promise<{ ok: true }>; unlock(hwnd: string, prompt?: string, signal?: AbortSignal): Promise<{ ok: true }>; disable(proof?: ExportProof): Promise<{ ok: true }> };
  /** `system` says Windows locked or the computer goes to sleep: while "everything" is approved in advance Vault then only closes to view (`kept`). */
  lock(options?: { system: true }): Promise<{ ok: true; kept?: true }>;
  present(): Promise<{ ok: true }>;
  /** Approving in advance. `allowAll` is Vault's app only, with a proof given now; `minutes: null` is until the device restarts. */
  approvals: {
    allowAll(minutes: number | null, proof: { password: string } | { hwnd: string }, signal?: AbortSignal): Promise<{ ok: true }>;
    stop(): Promise<{ ok: true }>;
    automatic(): Promise<{ entries: AutomaticApproval[] }>;
    always(): Promise<{ rules: ApprovalRule[] }>;
    revoke(id: string): Promise<{ ok: true }>;
  };
  cosmic: {
    passwordStatus(email: string): Promise<CosmicPasswordStatus>;
    readPassword(email: string): Promise<CosmicPasswordValue>;
  };
  close(): Promise<void>;
  logins(origin: string): Promise<EntryRow[]>;
  listLogins(): Promise<LoginSummary[]>;
  getLogin(id: string): Promise<EntryRow>;
  entries: { list(): Promise<EntryRow[]>; get(id: string, options?: { quiet?: boolean }): Promise<EntryRow>; save(entry: Entry, expected: number, proof?: ExportProof): Promise<{ version: number }>; remove(id: string, expected: number, proof?: ExportProof): Promise<{ ok: true }>; reveal(id: string, field: string, proof: ExportProof): Promise<{ value: string }> };
  sshKey(input: { privateKey?: string; passphrase?: string }): Promise<{ privateKey: string; publicKey: string; fingerprint: string; type: string }>;
  sshStatus(input?: { retry?: boolean }): Promise<{ busy: boolean; own: string | null }>;
  /** `allow` on an approval: "always", "all:<minutes>" or "all:restart"; it needs the password or Windows Hello given with it. */
  sshApprove(id: string, proof: { password: string; allow?: string } | { hwnd: string; allow?: string } | Record<string, never>, signal?: AbortSignal): Promise<Approved>;
  signing: {
    /** Asks the person for a new signing key; the answer comes through wait. */
    create(name: string): Promise<PromptTicket>;
    /** Asks the person to sign these bytes (base64, at most 64 KiB) with the named key. */
    sign(name: string, label: string, data: string): Promise<PromptTicket>;
    wait(id: string): Promise<SigningWait>;
    public(name: string): Promise<SigningPublic>;
    approve(id: string, proof: { password: string; allow?: string } | { hwnd: string; allow?: string } | Record<string, never>, signal?: AbortSignal): Promise<Approved>;
  };
  /** Phone approval: pair a phone with a QR or a code, list the paired phones, unpair one. Vault's own app and the console only; the vault must be unlocked, and the console shows the person's proof to pair. */
  remote: {
    pairStart(proof?: ExportProof): Promise<RemotePairStart>;
    pairWait(id: string): Promise<RemotePairWait>;
    pairCancel(id: string): Promise<{ ok: true }>;
    phones(): Promise<RemotePhone[]>;
    phoneRemove(id: string): Promise<{ ok: true }>;
    phoneRename(id: string, name: string): Promise<{ ok: true }>;
    /** Lets a phone that is `ready` unlock Vault, with the master password; without it, takes that away. */
    phoneUnlock(id: string, password?: string): Promise<{ ok: true }>;
  };
  /** An agent asks for a secret the person types in a card; the app answers it. */
  ask: {
    request(input: EntryAskInput): Promise<PromptTicket>;
    wait(id: string): Promise<EntryAskWait>;
    answer(id: string, action: "once" | "save", values: string[], files?: Attachment[]): Promise<{ ok: true }>;
  };
  /** Passkeys for Windows: the bridge asks, the person answers in Vault, the bridge reads the CTAP2 answer once. */
  passkeys: {
    /** Either the fields, or `request`: the CTAP2 request Windows gave, as base64. */
    create(request: { rpId: string; rpName: string; userId: string; userName: string; displayName: string; exclude: string[] } | { request: string }): Promise<PromptTicket | { excluded: true }>;
    get(request: { rpId: string; clientDataHash: string; allow: string[] } | { request: string }): Promise<PromptTicket>;
    cancel(id: string): Promise<{ ok: true }>;
    wait(id: string): Promise<PasskeyWait>;
    cache(): Promise<PasskeyView[]>;
    /** `choice` is the login for a new passkey (or "new"), or the passkey that signs in. */
    approve(id: string, choice: string, proof: { password: string } | { hwnd: string }, signal?: AbortSignal): Promise<{ ok: true }>;
  };
  keys: {
    list(): Promise<ApiKey[]>; read(id: string): Promise<ApiKeyValue>;
    approve(id: string, password: string, allow?: string): Promise<Approved>; approveWithHello(id: string, hwnd: string, allow?: string, signal?: AbortSignal): Promise<Approved>; approveHeld(id: string): Promise<{ ok: true }>;
    revoke(app: string, entry: string): Promise<{ ok: true }>; usage(): Promise<ApiKeyUsage[]>;
    pick(): Promise<PromptTicket>; pickCancel(id: string): Promise<{ ok: true }>; pickOptions(id: string): Promise<PickOptions>;
    pickApprove(id: string, entry: string, label: string, password: string): Promise<{ ok: true }>; pickApproveWithHello(id: string, entry: string, label: string, hwnd: string, signal?: AbortSignal): Promise<{ ok: true }>; pickApproveHeld(id: string, entry: string, label: string): Promise<{ ok: true }>;
  };
  environment(project: string): Promise<Record<string, string>>;
  import(format: ImportFormat, text: string, proof?: ExportProof): Promise<ImportCount>;
  importer: {
    preview(path: string, source?: ImportSource, mapping?: ImportMapping | null): Promise<ImportPreview>;
    detail(session: string, index: number, reveal: boolean): Promise<ImportConflictDetail>;
    commit(session: string, resolution: ImportResolution, proof?: ExportProof): Promise<ImportResult>;
    cancel(session: string): Promise<{ ok: true }>;
  };
  importEnv(project: string, text: string, proof?: ExportProof): Promise<EnvImportCount>;
  runs: {
    submit(request: RunRequest): Promise<{ id: string; expiresAt: string }>; get(id: string, after?: number): Promise<RunProgress>; list(): Promise<RunSummary[]>;
    approve(id: string, password: string, allow?: string): Promise<Approved>; approveWithHello(id: string, hwnd: string, allow?: string, signal?: AbortSignal): Promise<Approved>; approveHeld(id: string): Promise<{ ok: true }>; reject(id: string): Promise<{ ok: true }>;
  };
  export(password: string, masterPassword: string): Promise<Backup>;
  restore(backup: Backup, password: string, proof?: ExportProof): Promise<ImportCount>;
  /** A proof opens a private key for this export while the app stays locked. */
  exportToFile(password: string, path: string, options?: { proof?: ExportProof; signal?: AbortSignal }): Promise<{ entries: number; chunks: number; bytes: number }>;
  erase: {
    preview(): Promise<ErasePreview>;
    start(input: EraseStart, proof?: ExportProof): Promise<EraseOperation>;
    progress(id?: string): Promise<EraseOperation>;
    control(id: string, action: EraseAction): Promise<EraseOperation>;
    approval(id: string): Promise<EraseApproval>;
  };
  restoreFromFile(path: string, password: string, proof?: ExportProof): Promise<ImportCount>;
  apps: { list(): Promise<AppView[]>; self(): Promise<AppView>; allow(id: string, proof?: ExportProof, requestId?: string): Promise<AppView>; revoke(id: string): Promise<AppView>;
    /** Allows the app of a waiting card, with the person's proof; the window sends none while its sitting stands. */
    approve(id: string, proof: { password: string } | { hwnd: string } | Record<string, never>, signal?: AbortSignal): Promise<AppView> };
  /** `app` names the app that receives the permission; only vault-app and vault-cli may name one, after their own proof. */
  permissions: { importWithPassword(password: string, app?: string, requestId?: string, allow?: string): Promise<AppView & { kept?: false }>; importHeld(app: string, requestId: string): Promise<AppView>; importWithHello(hwnd: string, app?: string, requestId?: string, allow?: string, signal?: AbortSignal): Promise<AppView>; request(): Promise<PromptTicket> };
  /** A longer time asks for `proof`; "never" (null) asks for the master password itself. */
  settings: { get(): Promise<SettingsView>; set(value: SettingsChange, proof?: ExportProof): Promise<SettingsView>; setComputer(id: string, approveMinutes: ConfirmMinutes, proof?: ExportProof): Promise<SettingsView> };
  /**
   * The console's own confirmation, for one interactive process whose person types at a terminal. After `keep`, an approval given with a password or Windows Hello
   * hands this client a random pass that it holds in memory and sends with the next ones; `held` says whether it has one. Nothing reads the pass out.
   */
  confirmation: { keep(): void; held(): boolean };
  /** The master password changes by the current one and the new one typed twice (`confirm`); a wrong current one is `wrong_password`. */
  password: { change(current: string, next: string, confirm: string): Promise<{ ok: true }> };
  /** `list` (vault-app only) and `wait` (the app that asked) hold the call for up to 25 seconds; `wait` is called again while the state is pending. */
  prompts: { list(immediate?: boolean): Promise<Prompt[]>; dismiss(id: string): Promise<{ ok: true }>; approveAll(ids: string[], proof?: { password: string } | { hwnd: string }, signal?: AbortSignal): Promise<{ results: BatchResult[] }>; unlock(reason?: string, wants?: { kind: "key"; name: string }): Promise<PromptTicket>; wait(id: string): Promise<PromptWait> };
}
