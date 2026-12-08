// What the window may ask of the main process, and what the main process tells it. Types only: nothing here is emitted,
// and no value in it is a secret except the ones a person types or reveals (passwords and recovery keys, and a field's value the
// moment it is revealed). A list or an open entry carries the values of fields that are not secret and nothing else.
export type Language = "en" | "es";
export type Theme = "dark";
/** A failure the window has words for. It carries a short code, never a message or a value. */
export type Failure = { ok: false; code: string; fields?: Record<string, string> };
export type Result<T extends object = {}> = ({ ok: true } & T) | Failure;
export type AskingApp = { id: string; name: string };
/** What a prompt tells the person; a run's values are never part of it. */
export type PromptView =
  | { id: string; kind: "unlock"; app: AskingApp; reason: string | null; expiresAt: string }
  | { id: string; kind: "run"; app: AskingApp; project: string; cwd: string; commands: string[][]; short: string[] | null; problem: "missing" | "ambiguous" | null; expiresAt: string }
  | { id: string; kind: "permission"; app: AskingApp; permission: "import"; expiresAt: string }
  | { id: string; kind: "key"; app: AskingApp; entry: string; label: string; expiresAt: string };
/** The person's choices, as chosen: "system" is still "system" here (see `language` and `theme` of the state for what shows). */
export type SettingsView = { idleMinutes: 1 | 5 | 15 | 30 | 60 | 240; lockWithLastApp: boolean; language: "system" | "en" | "es"; theme: "system" | "dark" | "light" };
export type Kind = "login" | "card" | "doc" | "note" | "key" | "custom" | "env" | "apikey";
/** Who read an API key entry last, by app; never the value. */
export type KeyUsage = { entry: string; app: string; lastRead: string };
/** One line of the list. `detail` is a username, a website's host, a bank or a file type: never a secret. `search` is the text a search looks through. */
export type EntrySummary = { id: string; kind: Kind; title: string; favorite: boolean; version: number; updatedAt: string; detail: string; count: number; search: string; icon: string | null };
/** A field of an open entry. A secret field has no value here, only whether it holds one. */
/** `short` is true for an environment value under 8 characters; the value itself never goes with it. */
export type FieldView = { id: string; name: string; secret: boolean; filled: boolean; short: boolean; value: string | null };
export type FileView = { id: string; name: string; type: string; size: number };
export type EntryView = {
  id: string; kind: Kind; title: string; favorite: boolean; version: number; updatedAt: string;
  fields: FieldView[]; note: { filled: boolean }; totp: boolean; files: FileView[]; icon: string | null;
};
/**
 * What the window saves. A secret field without `value` keeps the value it has; the main process puts it back from the entry it fetches.
 * `note`, `totp` and `icon` are the same: left out, they stay as they are. An empty `icon` goes back to the letter.
 */
export type FieldInput = { id: string; name: string; secret: boolean; value?: string };
export type EntryInput = { id: string; kind: Kind; title: string; favorite: boolean; fields: FieldInput[]; note?: string; totp?: string; files?: string[]; icon?: string };
/** Importing from another manager. Nothing here is a secret except the values of a conflict the person asked to see. */
export type ImportSource = "auto" | "1password" | "bitwarden" | "chrome" | "edge" | "firefox" | "apple" | "keepass" | "csv";
export type ImportMapping = { title: number; website: number; username: number; password: number; notes: number; totp: number };
export type ImportChoice = "both" | "keep" | "replace";
export type ImportUnmapped = { name: string; reason: "kind" | "state" | "passkey" | "history" | "limits" | "attachment_large" | "attachment_missing" | "attachment_room" | "otp" };
export type ImportLine = { id: string; name: string; value: string | null; secret: boolean; empty: boolean; differs: boolean };
export type ImportSide = { title: string; lines: ImportLine[]; files: string[] };
export type ImportPreview = {
  session: string; source: Exclude<ImportSource, "auto">; detected: boolean; file: string; columns: string[] | null; mapping: ImportMapping | null;
  kinds: Partial<Record<Kind, number>>; fresh: number; same: number; files: number; conflicts: { index: number; kind: Kind; title: string; inFile?: true }[]; unmapped: ImportUnmapped[]; unmappedTotal: number;
};
export type ImportResult = { imported: number; duplicates: number; skipped: number; replaced: number; kept: number; files: number; unmapped: ImportUnmapped[] };
/** Sync as the window sees it: where it goes, how many other computers share the vault, and the last failure's code. */
export type SyncView = {
  configured: boolean; origin: "folder" | "quantum" | null; account: string | null; folder: string | null; storage: { used: number; pool: number | null } | null;
  lastSynced: string | null; others: number; pending: number; conflicts: number; problem: string | null;
  managedSync?: boolean | null; missingPolicies?: { id: string; version: string; path: string; url: string }[];
};
export type AppState = {
  phase: "starting" | "ready" | "unavailable";
  /** Why Vault is out of reach, while `phase` is "unavailable". */
  problem: "not_installed" | "unavailable" | null;
  created: boolean;
  unlocked: boolean;
  /** Whether Windows Hello can be offered at unlock: it is set up for this vault. */
  hello: boolean;
  /** Whether Windows Hello can be set up here. */
  helloAvailable: boolean;
  settings: SettingsView;
  language: Language;
  theme: Theme;
  computer: string;
  /** The version of the app as the person reads it, such as "1.0.0 beta (build 1)"; empty when it cannot be read. */
  version: string;
  maximized: boolean;
  /** The label of a downloaded update that waits for the person's answer ("" when it is not a version), or null when none waits; the menu shows it. */
  update: string | null;
  /** The preferred list width in pixels before fitting it to the current window. */
  listWidth: number;
  /** The first-open tips were never dismissed. */
  tour: boolean;
  /** Closing the window was asked while the recovery key is on screen and not yet saved or printed; the window asks first. */
  closing: boolean;
  /** The oldest prompt that waits for this window's answer, or none. */
  prompt: PromptView | null;
  /** The dialog about values under 8 characters still shows when an environment entry is saved. */
  shortNotice: boolean;
  /** How many requests wait, the one on screen included. */
  waiting: number;
  /** The window is the small request window: only the title bar and the request card. */
  requestWindow: boolean;
};
/** The one object the window sees. Every call is answered, none throws; a failure is `{ ok: false, code }`. */
export interface VaultBridge {
  state(): Promise<AppState>;
  /** Calls the listener with the new state each time it changes. Returns the function that stops listening. */
  onState(listener: (state: AppState) => void): () => void;
  create(input: { password: string }): Promise<Result<{ recovery: string }>>;
  chooseBackup(): Promise<Result<{ name: string }>>;
  restoreBackup(input: { password: string }): Promise<Result<{ recovery: string; restored: boolean }>>;
  unlock(input: { password: string; id?: string }): Promise<Result>;
  unlockWithHello(input?: { id: string }): Promise<Result>;
  recover(input: { recovery: string; password: string }): Promise<Result<{ recovery: string }>>;
  lock(): Promise<Result>;
  saveRecoverySheet(): Promise<Result<{ name: string }>>;
  printRecoverySheet(): Promise<Result>;
  /** The person is done with the recovery key: the main process forgets it. */
  finishSetup(): Promise<Result>;
  approveRun(input: { id: string; password: string }): Promise<Result>;
  approveRunWithHello(input: { id: string }): Promise<Result>;
  allowImport(input: { id: string; password: string }): Promise<Result>;
  allowImportWithHello(input: { id: string }): Promise<Result>;
  dismissPrompt(input: { id: string }): Promise<Result>;
  /** Lets the asking app read the API key the prompt names, after the master password or Windows Hello. */
  keyApprove(input: { id: string; password: string }): Promise<Result>;
  keyApproveWithHello(input: { id: string }): Promise<Result>;
  /** Stops an app from reading an API key entry: its permission goes and it leaves the entry's apps. */
  keyRevoke(input: { app: string; entry: string }): Promise<Result>;
  keyUsage(): Promise<Result<{ usage: KeyUsage[] }>>;
  /** The entries, newest change first, read again from the service. */
  entries(): Promise<Result<{ entries: EntrySummary[] }>>;
  entryOpen(input: { id: string }): Promise<Result<{ entry: EntryView }>>;
  /** `part` is `f:` and a field's id, or `note`. The value is fetched from the service for this call only. */
  entryReveal(input: { id: string; part: string }): Promise<Result<{ value: string }>>;
  /** Puts the value on the clipboard, which is cleared 30 seconds later if it still holds it. */
  entryCopy(input: { id: string; part: string }): Promise<Result>;
  /** The one-time code now, and the seconds until it changes. */
  entryCode(input: { id: string }): Promise<Result<{ code: string; remaining: number }>>;
  entryCopyCode(input: { id: string }): Promise<Result>;
  /** Puts text on the clipboard the way a row copy does, outside the clipboard history and cleared after 30 seconds: the text the person selected inside a revealed field, or the password the generator made. */
  entryCopySelection(input: { text: string }): Promise<Result>;
  entryOpenSite(input: { id: string }): Promise<Result>;
  entryFavorite(input: { id: string; favorite: boolean }): Promise<Result<{ version: number }>>;
  /** `expected` is the version the window saw, or 0 for a new entry. An entry that changed meanwhile answers `conflict`. */
  entrySave(input: { entry: EntryInput; expected: number; shortNotice?: "confirm" | "hide" }): Promise<Result<{ version: number }>>;
  /** `undo` says whether the entry can be put back (a document with files cannot). */
  entryRemove(input: { id: string; expected: number }): Promise<Result<{ undo: boolean }>>;
  entryUndo(input: { id: string }): Promise<Result>;
  entryAttach(): Promise<Result<{ file: FileView }>>;
  entryAttachDropped(file: File): Promise<Result<{ file: FileView }>>;
  entryDownload(input: { id: string; file: string }): Promise<Result>;
  entryDiscard(): Promise<Result>;
  /** Opens the system file dialog; the file stays in the main process, which reads it when the preview is asked for. */
  importChoose(): Promise<Result<{ name: string }>>;
  importDropped(file: File): Promise<Result<{ name: string }>>;
  importPreview(input: { source: ImportSource; mapping: ImportMapping | null }): Promise<Result<{ preview: ImportPreview }>>;
  /** The two sides of one conflict. A secret value is in it only when `reveal` is true. */
  importDetail(input: { session: string; index: number; reveal: boolean }): Promise<Result<{ existing: ImportSide; incoming: ImportSide }>>;
  importCommit(input: { session: string; rest: ImportChoice; items: Record<string, ImportChoice> }): Promise<Result<{ result: ImportResult }>>;
  importCancel(input: { session: string }): Promise<Result>;
  syncStatus(): Promise<Result<{ status: SyncView }>>;
  /** Opens the Cosmic sign-in page in the browser. */
  syncSignIn(): Promise<Result>;
  /** Waits for the browser sign-in: who signed in, and how many vaults that account already holds. */
  syncWait(): Promise<Result<{ account: string; datasets: number }>>;
  syncCancel(): Promise<Result>;
  syncChooseFolder(): Promise<Result<{ name: string }>>;
  syncSetup(input: { via: "quantum" | "folder" }): Promise<Result<{ status: SyncView }>>;
  syncJoin(input: { via: "quantum" | "folder"; password: string } | { via: "quantum" | "folder"; recovery: string }): Promise<Result<{ status: SyncView }>>;
  /** Moves a folder-synced vault to the Cosmic account; the folder's files stay. */
  syncMove(): Promise<Result<{ status: SyncView }>>;
  syncNow(): Promise<Result<{ status: SyncView }>>;
  syncLeave(input: { remove: boolean; signOut: boolean }): Promise<Result<{ status: SyncView }>>;
  syncSignOut(): Promise<Result>;
  /** Starts acceptance for every current blocker and opens the account page the service returns. */
  syncAcceptance(): Promise<Result>;
  /** Waits until that acceptance finishes. Polling pauses while the window is in the background. A join sign-in that stopped before its dataset count was known also returns that account and count once they can be read. */
  syncAcceptanceWait(): Promise<Result<{ status: SyncView; account?: string; datasets?: number }>>;
  /** Opens the same account page again, without starting another acceptance. */
  syncAcceptanceOpen(): Promise<Result>;
  saveSettings(input: SettingsView): Promise<Result>;
  setListWidth(input: { width: number }): Promise<Result>;
  enableHello(input: { password: string }): Promise<Result>;
  disableHello(): Promise<Result>;
  dismissTour(): Promise<Result>;
  /** The request window reports the height of its card, in whole pixels; the window takes that height. */
  fitRequest(input: { id: string; height: number }): Promise<Result>;
  /** Turns the request window into the full window. */
  openVault(): Promise<Result>;
  /** The person chose to stay when closing was warned about. */
  cancelClose(): Promise<void>;
  /** The person chose to close anyway. */
  confirmClose(): Promise<void>;
  /** The person touched the window; it keeps a prompts-only start open. */
  interact(): Promise<void>;
  retry(): Promise<void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  /** Asks again whether to install the downloaded update. */
  installUpdate(): Promise<void>;
  /** Checks for an update now. `found` says one was found and its download has started; a failed check, or updates that do not run in this copy, is a failure. */
  checkUpdate(): Promise<Result<{ found: boolean }>>;
  close(): Promise<void>;
}
