// What the window may ask of the main process, and what the main process tells it. Types only: nothing here is emitted,
// and no value in it is a secret except the ones a person types or reveals (passwords and recovery keys, and a field's value the
// moment it is revealed). A list or an open entry carries the values of fields that are not secret and nothing else.
import type { AccountView, AppView, ApprovalRule, AutomaticApproval, EnvImportCount, EraseAction, EraseOperation, ErasePreview, EraseStart, ImportCount, LocalView, SyncConflict } from "vault-client";
export type { AccountView, AppView, ApprovalRule, AutomaticApproval, EnvImportCount, ImportCount, LocalView, SyncConflict };
export type Language = "en" | "es";
export type Theme = "dark";
/** A failure the window has words for. It carries a short code, never a message or a value. */
export type Failure = { ok: false; code: string; fields?: Record<string, string> };
export type Result<T extends object = {}> = ({ ok: true } & T) | Failure;
export type AskingApp = { id: string; name: string };
/** What a prompt tells the person; a run's values are never part of it. */
export type PromptView =
  | { id: string; kind: "unlock"; app: AskingApp; reason: string | null; /** The key a read that waits as an unlock asks for next. */ wants?: string; expiresAt: string }
  | { id: string; kind: "run"; app: AskingApp; project: string; cwd: string; commands: string[][]; short: string[] | null; problem: "missing" | "ambiguous" | null; expiresAt: string }
  | { id: string; kind: "permission"; app: AskingApp; permission: "import"; expiresAt: string }
  /** An app never allowed asked for something; `reads` says what it would get. */
  | { id: string; kind: "app"; app: AskingApp; reads: "agent" | "browser" | "app"; expiresAt: string }
  | { id: string; kind: "key" | "ssh"; app: AskingApp; entry: string; label: string; expiresAt: string }
  | { id: string; kind: "pick"; app: AskingApp; options: PickOption[] | null; expiresAt: string }
  | { id: string; kind: "signcreate"; app: AskingApp; name: string; expiresAt: string }
  | { id: string; kind: "sign"; app: AskingApp; name: string; label: string; digest: string; expiresAt: string }
  | { id: string; kind: "passkeycreate"; app: AskingApp; site: string; user: string; targets: PasskeyTarget[]; expiresAt: string }
  | { id: string; kind: "passkeyget"; app: AskingApp; site: string; accounts: PasskeyAccount[]; expiresAt: string }
  | { id: string; kind: "entryask"; app: AskingApp; secret: "apikey" | "env" | "login" | "card" | "doc" | "note" | "key" | "custom"; name: string; note: string; fields: string[]; files?: string[]; exists: boolean; expiresAt: string };
/** A login a site's new passkey may go to; `replaces` when it already holds one for the same account. */
export type PasskeyTarget = { entry: string; title: string; user: string; replaces: boolean };
/** A passkey that can sign in: its id, the account it names and the login it is in. */
export type PasskeyAccount = { id: string; user: string; title: string };
/** A passkey of an open login: never its key, only the site, the account and the day it was made. */
export type PasskeyRow = { id: string; site: string; user: string; created: string };
/** Duplicate labels carry a public detail or the stored kind for localization. */
export type PickOption = import("vault-client").PickOption;
/** The person's choices, as chosen: "system" is still "system" here (see `language` and `theme` of the state for what shows). */
/** How long one confirmation lasts, in minutes: 0 is every time and null is never (until Vault locks). */
export type ConfirmMinutes = number | null;
/** How long a request waits for its answer, in minutes. */
export type RequestMinutes = number;
/** One computer of the synced vault; `own` is this one. */
export type ComputerView = { id: string; name: string; approveMinutes: ConfirmMinutes; own: boolean };
/** The four choices, and the times once the service answered. */
export type SettingsView = { idleMinutes: number; lockWithLastApp: boolean; language: "system" | "en" | "es"; theme: "system" | "dark" | "light"; approveMinutes?: ConfirmMinutes; phoneMinutes?: "computer" | ConfirmMinutes; requestMinutes?: RequestMinutes; allowMinutes?: number; computers?: ComputerView[] };
/** The proof a longer time asks for: the master password, or Windows Hello over this window. "Never" takes the password alone. */
export type SettingsProof = { password?: string; hello?: true };
/** Only import rows of the window carry a stored kind. */
export type Kind = "login" | "card" | "doc" | "note" | "key" | "custom" | "env" | "apikey" | "ssh" | "signing";
/** A Key is a login, a key or an API key. A Note is a note, a document or a custom entry. */
export type Family = "key" | "card" | "note" | "env" | "ssh" | "signing";
/** Who read an API key entry last, by app; never the value. */
export type KeyUsage = { entry: string; app: string; lastRead: string };
/** A phone that approves requests: `pairedAt` and `lastSeen` are ISO times. */
export type PhoneView = { id: string; name: string; pairedAt: string; lastSeen: string; unlock: "on" | "ready" | "off"; /** Chooses the glyph; absent from an older service. */ family?: "phone" | "tablet" };
/** `code` is shown 4-4-4 and `link` is what the QR holds; both end at `expiresAt`. */
export type PairingView = { id: string; link: string; code: string; computer: string; expiresAt: string };
/** One line of the list. `detail` is a username, a website's host, a bank or a file type: never a secret. `search` is the text a search looks through. */
export type EntrySummary = { id: string; kind: Family; title: string; favorite: boolean; version: number; updatedAt: string; detail: string; count: number; search: string; icon: string | null; passkey: boolean; /** The field id a copy from the list gives, when the entry has one. */ copy?: string };
/** A pin already made elsewhere leaves the version read in both positions. */
export type PinResult = { wrote: boolean; from: number; version: number };
/** A field of an open entry. A secret field has no value here, only whether it holds one. */
/** `short` is true for an environment value under 8 characters; the value itself never goes with it. */
export type FieldView = { id: string; name: string; secret: boolean; filled: boolean; short: boolean; value: string | null };
export type FileView = { id: string; name: string; type: string; size: number };
/**
 * `fields` are the entry's own fields by their stored ids, without the one that holds the apps. `main` is the id of the main secret of a Key
 * (`password` of a login, `key` otherwise); `apps` are the apps that may read a Key, in stored order.
 */
export type EntryView = {
  id: string; kind: Family; title: string; favorite: boolean; version: number; updatedAt: string;
  fields: FieldView[]; main: "password" | "key" | "privateKey"; apps: string[]; note: { filled: boolean }; totp: boolean; files: FileView[]; icon: string | null; passkeys: PasskeyRow[];
};
/**
 * What the window saves. A secret field without `value` keeps the value it has; the main process puts it back from the entry it fetches.
 * `note`, `totp` and `icon` are the same: left out, they stay as they are. An empty `icon` goes back to the letter.
 * SSH fields stay in the main process. For a new SSH entry `ssh` is empty to generate or holds the import until save.
 * For other entries every field the entry keeps is in `fields`: one left out is removed. `apps` is the whole list of a Key; left out, it stays as it is.
 */
export type FieldInput = { id: string; name: string; secret: boolean; value?: string };
/** `passkeys` are the ids of the passkeys the login keeps; left out, they all stay. A passkey can only be taken away here, never added. */
export type EntryInput = { id: string; kind: Family; title: string; favorite: boolean; fields: FieldInput[]; ssh?: { privateKey?: string; passphrase?: string }; apps?: string[]; note?: string; totp?: string; files?: string[]; icon?: string; passkeys?: string[] };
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
export type JoinCredentials = { password: string } | { recovery: string };
/** What the window sends to make an encrypted copy: the new password, and, when Vault is locked, how the person opens it for this export only. The path and the window handle are the main process's. */
export type ExportInput = { password: string; proof?: { masterPassword: string } | { hello: true } };
export type EraseView = Exclude<EraseOperation, { state: "approval" }> | Omit<Extract<EraseOperation, { state: "approval" }>, "approveUrl">;
export type EraseStatus = { operation?: EraseView; checking: boolean };
export type AppState = {
  erase?: EraseStatus;
  /** An entry to open, asked from outside the window; `seq` tells one asking from the next. Present while Vault is open. */
  openEntry?: { id: string; seq: number };
  phase: "starting" | "ready" | "unavailable";
  /** Why Vault is out of reach, while `phase` is "unavailable". */
  problem: "not_installed" | "unavailable" | null;
  created: boolean;
  unlocked: boolean;
  /** "Everything" is being approved in advance until then; null is until the device restarts. Absent when it is not. */
  approveAll?: { until: string | null };
  /** Milliseconds the request on screen was given from its start. */
  lifetime?: number;
  /** Vault is closed to view and still answers requests: everything is being approved, or a request is. */
  serving?: true;
  /** Windows Hello is being waited for, from the locked screen or from a card; `held` counts the requests that wait behind the locked screen's own wait. */
  helloWait?: { from: "screen" | "card"; held: number };
  /** The locked screen should ask Windows Hello now: the person opened the window and last unlocked that way. */
  askHello?: true;
  /** A paired phone can unlock this vault. */
  phoneUnlock?: true;
  /** The app's own request to the phones is waiting for its answer. */
  phoneWait?: true;
  /** Whether Windows Hello can be offered at unlock: it is set up for this vault. */
  hello: boolean;
  /** Whether Windows Hello can be set up here. */
  helloAvailable: boolean;
  /** The person's proof of this sitting (an unlock or an approval) still stands: a request is approved with one click, no password or Windows Hello. */
  proofValid: boolean;
  settings: SettingsView;
  language: Language;
  theme: Theme;
  computer: string;
  /** The version of the app as the person reads it, such as "1.0.0 beta (build 1)"; empty when it cannot be read. */
  version: string;
  maximized: boolean;
  /** The label of a downloaded update that waits for the person's answer ("" when it is not a version), or null when none waits; the menu shows it. */
  update: string | null;
  /** Whether Windows uses Vault for passkeys; null where Vault cannot be a provider (outside the Microsoft Store package). */
  passkeys: "enabled" | "disabled" | null;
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
  sshBusy: boolean;
  /** The IdentityAgent address of Vault's own SSH pipe while it listens, or none. */
  sshOwn: string | null;
  /** How many requests wait, the one on screen included. */
  waiting: number;
  /** How many requests "Approve all" would answer (the kind on screen that needs no choice), or 0 when it is not offered. */
  batch: number;
  /** The ids behind `batch`, joined: it changes when one request takes the place of another and the count stays. */
  batchKey?: string;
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
  /** Merges the backup chosen with `chooseBackup` into the vault that is open, as `vault restore` does; the counts are the ones the command line prints. */
  restoreInto(input: { password: string }): Promise<Result<{ counts: ImportCount }>>;
  unlock(input: { password: string; id?: string }): Promise<Result>;
  unlockWithHello(input?: { id: string }): Promise<Result>;
  recover(input: { recovery: string; password: string }): Promise<Result<{ recovery: string }>>;
  lock(): Promise<Result>;
  /** Leaves the wait for Windows Hello; the controls work again at once. */
  stopHello(): Promise<Result>;
  /** Asks the paired phones to unlock and waits for their answer: `phone_rejected`, `phone_expired`, `cancelled` or the service's reason. */
  unlockWithPhone(): Promise<Result>;
  stopPhoneUnlock(): Promise<Result>;
  saveRecoverySheet(): Promise<Result<{ name: string }>>;
  printRecoverySheet(): Promise<Result>;
  /** The person is done with the recovery key: the main process forgets it. */
  finishSetup(): Promise<Result>;
  /** `allow` on an approval: "always", "all:<minutes>" or "all:restart". `kept: false`: approved, but the "Always" rule could not be saved. */
  approveRun(input: { id: string; password: string; allow?: string }): Promise<Result<{ kept?: false }>>;
  approveRunWithHello(input: { id: string; allow?: string }): Promise<Result<{ kept?: false }>>;
  /** "Everything" from the settings, with a proof given now; null minutes is until the device restarts. Stopping asks no proof. */
  allowAll(input: { minutes: number | null; password: string }): Promise<Result>;
  allowAllWithHello(input: { minutes: number | null }): Promise<Result>;
  stopAllowAll(): Promise<Result>;
  /** The approvals Vault gave by itself since its service started, newest first. */
  automaticApprovals(): Promise<Result<{ entries: AutomaticApproval[] }>>;
  approvalRules(): Promise<Result<{ rules: ApprovalRule[] }>>;
  revokeApprovalRule(input: { id: string }): Promise<Result>;
  /** Approves the request on screen with no proof: only while `proofValid` of the state says the person's proof of this sitting still stands. */
  approveHeld(input: { id: string }): Promise<Result>;
  /** "Approve all": every waiting request of the kind on screen (`batch` of the state counts them) with one proof; each answers on its own and `failed` counts those that did not. */
  approveAll(input: { ids: string[]; password: string }): Promise<Result<{ failed: number }>>;
  approveAllHeld(input: { ids: string[] }): Promise<Result<{ failed: number }>>;
  approveAllWithHello(input: { ids: string[] }): Promise<Result<{ failed: number }>>;
  /** Turns down every request of the kind on screen; no proof. */
  rejectAll(input: { ids: string[] }): Promise<Result<{ failed: number }>>;
  /** The requests that "Approve all" would answer, oldest first, each as its own card shows it: the window lists them for review before the proof. */
  batchPrompts(): Promise<Result<{ prompts: PromptView[] }>>;
  pickApproveHeld(input: { id: string; entry: string; label: string }): Promise<Result>;
  allowImport(input: { id: string; password: string; allow?: string }): Promise<Result<{ kept?: false }>>;
  allowImportWithHello(input: { id: string; allow?: string }): Promise<Result<{ kept?: false }>>;
  dismissPrompt(input: { id: string }): Promise<Result>;
  /** Answers a request for a typed secret: `once` hands the values to the asking app, `save` also keeps them as an entry. One value per label asked, in order. */
  askAnswer(input: { id: string; action: "once" | "save"; values: string[] }): Promise<Result>;
  /** Opens the system file dialog for the file label at `index` of the request on screen; the file stays in the main process. */
  askChoose(input: { id: string; index: number }): Promise<Result<{ file: FileView }>>;
  askDropped(input: { id: string; index: number }, file: File): Promise<Result<{ file: FileView }>>;
  /** Takes the file of that label out again. */
  askRemove(input: { id: string; index: number }): Promise<Result>;
  /** Approves the API key read or SSH signature the prompt names, after the master password or Windows Hello. */
  keyApprove(input: { id: string; password: string; allow?: string }): Promise<Result<{ kept?: false }>>;
  keyApproveWithHello(input: { id: string; allow?: string }): Promise<Result<{ kept?: false }>>;
  /** `choice` is the login for a new passkey ("new" for a new one), or the passkey that signs in. */
  passkeyApprove(input: { id: string; choice: string; password: string }): Promise<Result>;
  /** Opens the page of Windows Settings where Vault is turned on as a passkey provider. */
  passkeySettings(): Promise<Result>;
  passkeyApproveWithHello(input: { id: string; choice: string }): Promise<Result>;
  /** Gives the asking app the API key the person picked, after the master password or Windows Hello; the app joins the key's apps if it is not one yet. */
  pickApprove(input: { id: string; entry: string; label: string; password: string }): Promise<Result>;
  pickApproveWithHello(input: { id: string; entry: string; label: string }): Promise<Result>;
  /** Stops an app from reading an API key entry: its permission goes and it leaves the entry's apps. */
  keyRevoke(input: { app: string; entry: string }): Promise<Result>;
  keyUsage(): Promise<Result<{ usage: KeyUsage[] }>>;
  /** Opens a pairing for a new phone: the QR link, the code and when they end. Needs the vault unlocked. */
  remotePairStart(): Promise<Result<PairingView>>;
  remotePairWait(input: { id: string }): Promise<Result<{ state: "pending" | "paired" | "failed" | "expired"; phone?: string }>>;
  remotePairCancel(input: { id: string }): Promise<Result>;
  remotePhones(): Promise<Result<{ phones: PhoneView[] }>>;
  remotePhoneRemove(input: { id: string }): Promise<Result>;
  remotePhoneRename(input: { id: string; name: string }): Promise<Result>;
  /** Lets a phone that has set up unlocking unlock Vault, with the master password; without it, takes that away. */
  remotePhoneUnlock(input: { id: string; password?: string }): Promise<Result>;
  /** The sync conflicts, as `vault sync conflicts` lists them; restoring one brings it back as a new change, dismissing it discards it. */
  syncConflicts(): Promise<Result<{ conflicts: SyncConflict[] }>>;
  syncConflictRestore(input: { id: string }): Promise<Result>;
  syncConflictDismiss(input: { id: string }): Promise<Result>;
  /** The apps that registered with Vault, as `vault apps` lists them. */
  apps(): Promise<Result<{ apps: AppView[] }>>;
  appAllow(input: { id: string }): Promise<Result>;
  appRevoke(input: { id: string }): Promise<Result>;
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
  /** The `otpauth://` address of the entry's one-time code key, to show it as a QR. It holds the key: it is shown and dropped, never kept. */
  entryCodeUri(input: { id: string }): Promise<Result<{ uri: string }>>;
  /** Puts text on the clipboard the way a row copy does, outside the clipboard history and cleared after 30 seconds: the text the person selected inside a revealed field, or the password the generator made. */
  entryCopySelection(input: { text: string }): Promise<Result>;
  /** The servers of the person's SSH config, each with whether it uses this SSH entry's key. */
  sshHosts(input: { id: string }): Promise<Result<{ hosts: SshHost[] }>>;
  sshHostUse(input: { id: string; host: string }): Promise<Result>;
  sshHostAdd(input: { id: string; host: string; address: string; user: string }): Promise<Result>;
  sshHostDrop(input: { id: string; host: string }): Promise<Result>;
  entryOpenSite(input: { id: string }): Promise<Result>;
  entryFavorite(input: { id: string; favorite: boolean }): Promise<Result<PinResult>>;
  /** `expected` is the version the window saw, or 0 for a new entry. An entry that changed meanwhile answers `conflict`. */
  entrySave(input: { entry: EntryInput; expected: number; shortNotice?: "confirm" | "hide" }): Promise<Result<{ version: number }>>;
  /** `undo` says whether the entry can be put back (a document with files cannot). */
  entryRemove(input: { id: string; expected: number }): Promise<Result<{ undo: boolean }>>;
  entryUndo(input: { id: string }): Promise<Result>;
  entryAttach(): Promise<Result<{ file: FileView }>>;
  /** The text on the clipboard, for the private key of a new SSH entry. */
  entryPaste(): Promise<Result<{ text: string }>>;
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
  /** Imports the file chosen with `importChoose` as a .env file into the environment entry `project`; the file stays where it is. */
  importEnv(input: { project: string }): Promise<Result<{ counts: EnvImportCount }>>;
  importCancel(input: { session: string }): Promise<Result>;
  /** Opens the system save dialog, then writes the encrypted copy where the person chose. A locked vault stays locked: `proof` opens it for this one export. */
  exportBackup(input: ExportInput): Promise<Result>;
  erasePreview(): Promise<Result<{ preview: ErasePreview }>>;
  eraseStart(input: EraseStart): Promise<Result>;
  eraseControl(input: { id: string; action: EraseAction }): Promise<Result>;
  eraseOpen(input: { id: string }): Promise<Result>;
  /** Cancels the export now running, if any. */
  exportCancel(): Promise<Result>;
  accountStatus(): Promise<Result<{ account: AccountView }>>;
  accountDisconnect(input: { removeCopies: boolean; signOut: boolean }): Promise<Result<{ account: AccountView }>>;
  localStatus(): Promise<Result<{ local: LocalView }>>;
  /** Opens the system directory dialog, then applies the validated selection in the main process. */
  localChange(): Promise<Result<{ local: LocalView }>>;
  localRetry(): Promise<Result<{ local: LocalView }>>;
  localDefault(): Promise<Result<{ local: LocalView }>>;
  /** Validates the chosen directory, keeping the one-use selection in the main process. */
  localChooseJoin(): Promise<Result<{ name: string }>>;
  localCancelJoin(): Promise<Result>;
  localJoin(input: JoinCredentials): Promise<Result>;
  /** Opens the Cosmic sign-in page in the browser. */
  syncSignIn(): Promise<Result>;
  /** Opens the current sign-in page again, without replacing the attempt. */
  syncSignInOpen(): Promise<Result>;
  /** Waits for the browser sign-in: who signed in, and how many vaults that account already holds. */
  syncWait(): Promise<Result<{ account: string; datasets: number }>>;
  syncCancel(): Promise<Result>;
  syncEnable(): Promise<Result<{ account: AccountView }>>;
  syncJoin(input: JoinCredentials): Promise<Result>;
  syncNow(): Promise<Result<{ account: AccountView }>>;
  /** Starts acceptance for every current blocker and opens the account page the service returns. */
  syncAcceptance(): Promise<Result>;
  /** Waits until that acceptance finishes. Polling pauses while the window is in the background. A join sign-in that stopped before its dataset count was known also returns that account and count once they can be read. */
  syncAcceptanceWait(): Promise<Result<{ account?: string; datasets?: number }>>;
  /** Opens the same account page again, without starting another acceptance. */
  syncAcceptanceOpen(): Promise<Result>;
  /** A longer confirmation or request time answers `proof_required` until it is sent again with a proof. */
  saveSettings(input: SettingsView & SettingsProof): Promise<Result>;
  /** The confirmation time of one computer of the sync; the same proof rule. */
  saveComputer(input: { id: string; approveMinutes: ConfirmMinutes } & SettingsProof): Promise<Result>;
  setListWidth(input: { width: number }): Promise<Result>;
  enableHello(input: { password: string }): Promise<Result>;
  /** The master password, replaced by the current one and the new one typed twice; a wrong current one answers `wrong_password`. */
  changePassword(input: { current: string; next: string; confirm: string }): Promise<Result>;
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
/** A server of the SSH config: its name for ssh, where it points, and whether it uses the SSH entry asked about. */
export type SshHost = { name: string; address: string; here: boolean };
