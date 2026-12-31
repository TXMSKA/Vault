import type { EntryInput, Family, FieldInput, JoinCredentials, VaultBridge } from "../shared/api.js";
import type { EraseAction, Settings } from "vault-client";
import { isIcon } from "vault-core";
import { isConfirmMinutes, isSettings, isSettingsProof } from "./settings.ts";
import type { SettingsProof, WindowSettings } from "./settings.ts";
import { isListWidth } from "./list-width.ts";
import { hasShortEnvironmentValue } from "./short-notice.ts";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Check<T = unknown> = (value: unknown) => value is T;
const text = (min: number, max: number): Check<string> => (value): value is string => typeof value === "string" && value.length >= min && value.length <= max && !value.includes("\0");
const promptId: Check<string> = (value): value is string => typeof value === "string" && UUID.test(value);
const yes: Check<boolean> = (value): value is boolean => typeof value === "boolean";
const eraseWord: Check<string> = (value): value is string => value === "DELETE" || value === "BORRAR";
const eraseAction: Check<EraseAction> = (value): value is EraseAction =>
  value === "retry" || value === "skip" || value === "cancel" || value === "erase_here";
/** A version the window saw: 0 for an entry that does not exist yet. */
const version: Check<number> = (value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** A field of an entry as the window names it for a reveal or a copy: `f:` and the field's id, or `note`. */
const part: Check<string> = (value): value is string => typeof value === "string" && (value === "note" || value.startsWith("f:") && value.length > 2 && value.length <= 102 && !value.includes("\0"));
/** The requests the person reviewed, by id: as many as one "Approve all" can carry. */
const reviewedIds: Check<string[]> = (value): value is string[] => Array.isArray(value) && value.length >= 1 && value.length <= 64 && value.every(promptId);
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const FAMILIES: readonly Family[] = ["key", "card", "note", "env", "ssh", "signing"];
const SSH_FIELDS = ["privatekey", "publickey", "fingerprint", "type"];
const appId: Check<string> = (value): value is string => typeof value === "string" && /^[a-z][a-z0-9-]{1,39}$/.test(value);
const only = (value: Record<string, unknown>, required: string[], optional: string[]) => {
  const keys = Object.keys(value);
  return required.every(key => Object.hasOwn(value, key)) && keys.every(key => required.includes(key) || optional.includes(key));
};
const field = (value: unknown): value is FieldInput =>
  plain(value) && only(value, ["id", "name", "secret"], ["value"]) && text(1, 100)(value.id) && text(0, 100)(value.name) && yes(value.secret) && (value.value === undefined || text(0, 32000)(value.value));
/** What a save may carry, key by key and within the service's own limits; the service checks it again. */
const entry = (value: unknown): value is EntryInput => {
  if (!plain(value) || !only(value, ["id", "kind", "title", "favorite", "fields"], ["apps", "note", "totp", "files", "icon", "ssh", "passkeys"])) return false;
  if (!promptId(value.id) || !FAMILIES.includes(value.kind as Family) || !text(0, 500)(value.title) || !yes(value.favorite)) return false;
  if (!Array.isArray(value.fields) || value.fields.length > 100 || !value.fields.every(field)) return false;
  // An SSH entry's own fields go with it; the fields of its key come only from the key itself, and it holds no files.
  if (value.kind === "ssh" && (value.files !== undefined || value.fields.some(item => SSH_FIELDS.includes(item.id.toLowerCase())))) return false;
  // A signing key's fields are the service's alone: the window may rename it, pin it, give it an icon or a note.
  if (value.kind === "signing" && (value.files !== undefined || value.fields.length > 0 || value.totp !== undefined)) return false;
  if (Object.hasOwn(value, "ssh")) {
    const key = value.ssh;
    if (value.kind !== "ssh" || !plain(key) || !(only(key, [], []) || only(key, ["privateKey"], ["passphrase"]) && text(1, 32000)(key.privateKey) && (key.passphrase === undefined || text(1, 8192)(key.passphrase)))) return false;
  }
  if (value.apps !== undefined && (value.kind !== "key" || !Array.isArray(value.apps) || value.apps.length > 20 || !value.apps.every(appId) || new Set(value.apps).size !== value.apps.length)) return false;
  if (value.files !== undefined && (!Array.isArray(value.files) || value.files.length > 50 || !value.files.every(promptId))) return false;
  // The passkeys a login keeps, by id: only a Key has them, and each id is the base64url the service gave.
  if (value.passkeys !== undefined && (value.kind !== "key" || !Array.isArray(value.passkeys) || value.passkeys.length > 20 || !value.passkeys.every(item => typeof item === "string" && /^[A-Za-z0-9_-]{1,400}$/.test(item)) || new Set(value.passkeys).size !== value.passkeys.length)) return false;
  if (value.icon !== undefined && value.icon !== "" && !isIcon(value.icon)) return false;
  return (value.note === undefined || text(0, 32000)(value.note)) && (value.totp === undefined || text(0, 8192)(value.totp));
};
type EntrySave = Parameters<VaultBridge["entrySave"]>[0];
const entrySave: Check<EntrySave> = (value): value is EntrySave =>
  plain(value) && only(value, ["entry", "expected"], ["shortNotice"]) && entry(value.entry) && version(value.expected) &&
  (value.entry.kind !== "ssh" || (value.expected === 0) === !!value.entry.ssh) && (value.entry.kind !== "signing" || value.expected !== 0) &&
  (!Object.hasOwn(value, "shortNotice") || (value.shortNotice === "confirm" || value.shortNotice === "hide") && hasShortEnvironmentValue(value.entry));
type Unlock = Parameters<VaultBridge["unlock"]>[0];
type HelloUnlock = Parameters<VaultBridge["unlockWithHello"]>[0];
const unlock: Check<Unlock> = (value): value is Unlock => plain(value) && only(value, ["password"], ["id"]) && text(1, 128)(value.password) && (!Object.hasOwn(value, "id") || promptId(value.id));
type PhoneUnlock = Parameters<VaultBridge["remotePhoneUnlock"]>[0];
const phoneUnlock: Check<PhoneUnlock> = (value): value is PhoneUnlock => plain(value) && only(value, ["id"], ["password"]) && promptId(value.id) && (!Object.hasOwn(value, "password") || text(1, 128)(value.password));
const unlockWithHello: Check<HelloUnlock> = (value): value is HelloUnlock => value === undefined || plain(value) && only(value, ["id"], []) && promptId(value.id);
const SOURCES = ["auto", "1password", "bitwarden", "chrome", "edge", "firefox", "apple", "keepass", "csv"];
const source: Check<string> = (value): value is string => typeof value === "string" && SOURCES.includes(value);
const choose: Check<string> = (value): value is string => value === "both" || value === "keep" || value === "replace";
/** Columns of a generic CSV by part: a column number from 0 to 99, or -1 for none. */
const mapping: Check<unknown> = (value): value is unknown => value === null || plain(value) && only(value, ["title", "website", "username", "password", "notes", "totp"], []) && Object.values(value).every(index => typeof index === "number" && Number.isInteger(index) && index >= -1 && index <= 99);
const choices: Check<Record<string, string>> = (value): value is Record<string, string> => plain(value) && Object.keys(value).length <= 10000 && Object.entries(value).every(([at, how]) => /^[0-9]{1,5}$/.test(at) && choose(how));
/** The channel identifies the source. Its payload contains only one credential. */
const joinInput: Check<JoinCredentials> = (value): value is JoinCredentials =>
  plain(value) && (only(value, ["password"], []) && text(1, 128)(value.password) || only(value, ["recovery"], []) && text(1, 128)(value.recovery));
/** The new password of the copy, and, only for a locked vault, the proof that opens it for this export alone. */
type ExportRequest = Parameters<VaultBridge["exportBackup"]>[0];
const exportInput: Check<ExportRequest> = (value): value is ExportRequest => {
  if (!plain(value) || !only(value, ["password"], ["proof"]) || !text(15, 128)(value.password)) return false;
  if (!Object.hasOwn(value, "proof")) return true;
  const proof = value.proof;
  return plain(proof) && (only(proof, ["masterPassword"], []) && text(1, 128)(proof.masterPassword) || only(proof, ["hello"], []) && proof.hello === true);
};
/** The answer to a request for a typed secret, and the values typed: none for a request of files only, up to 32, each at most 64 KiB. */
const askAction: Check<"once" | "save"> = (value): value is "once" | "save" => value === "once" || value === "save";
const askValues: Check<string[]> = (value): value is string[] => Array.isArray(value) && value.length <= 32 && value.every(item => text(0, 65536)(item));
/** The place of a file among the labels of a request. */
const askIndex: Check<number> = (value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < 32;
/** The height of the request card the window reports, in whole pixels. */
const requestHeight: Check<number> = (value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 4000;
const settings: Check<WindowSettings & SettingsProof> = (value): value is WindowSettings & SettingsProof => isSettings(value);
type ComputerSave = Parameters<VaultBridge["saveComputer"]>[0];
const computer: Check<ComputerSave> = (value): value is ComputerSave => plain(value) && only(value, ["id", "approveMinutes"], ["password", "hello"]) && promptId(value.id) && isConfirmMinutes(value.approveMinutes) && isSettingsProof(value);
/** A choice beyond "once" on an approval; the service checks its range and whether that request takes it. */
const allow: Check<string> = (value): value is string => typeof value === "string" && /^(?:always|all:(?:restart|[1-9][0-9]{0,3}))$/.test(value);
type Answer<C extends "approveRun" | "approveRunWithHello" | "allowImport" | "allowImportWithHello" | "keyApprove" | "keyApproveWithHello"> = Parameters<VaultBridge[C]>[0];
/** An approval: the request's id, the password when it is the proof, and a choice only when one was made. */
const answeredWith = (withPassword: boolean) => (value: unknown): value is unknown =>
  plain(value) && only(value, withPassword ? ["id", "password"] : ["id"], ["allow"]) && promptId(value.id) && (!withPassword || text(1, 128)(value.password)) && (!Object.hasOwn(value, "allow") || allow(value.allow));
const byPassword = <T>() => answeredWith(true) as Check as Check<T>, byHello = <T>() => answeredWith(false) as Check as Check<T>;
/** "Everything" from the settings: its minutes, or null for until the device restarts. */
const allowMinutes: Check<number | null> = (value): value is number | null => value === null || typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1440;
/** What each call may carry, key by key: exactly these keys and no others, each one passing its check. `null` is a call with nothing. */
export const SHAPES = {
  create: { password: text(15, 128) },
  chooseBackup: null,
  restoreBackup: { password: text(15, 128) },
  restoreInto: { password: text(15, 128) },
  unlock,
  unlockWithHello,
  recover: { password: text(15, 128), recovery: text(1, 128) },
  lock: null,
  stopHello: null,
  unlockWithPhone: null,
  stopPhoneUnlock: null,
  saveRecoverySheet: null,
  printRecoverySheet: null,
  finishSetup: null,
  approveRun: byPassword<Answer<"approveRun">>(),
  approveRunWithHello: byHello<Answer<"approveRunWithHello">>(),
  allowAll: { minutes: allowMinutes, password: text(1, 128) },
  allowAllWithHello: { minutes: allowMinutes },
  stopAllowAll: null,
  automaticApprovals: null,
  approvalRules: null,
  revokeApprovalRule: { id: promptId },
  approveHeld: { id: promptId },
  approveAll: { ids: reviewedIds, password: text(1, 128) },
  approveAllHeld: { ids: reviewedIds },
  approveAllWithHello: { ids: reviewedIds },
  rejectAll: { ids: reviewedIds },
  batchPrompts: null,
  pickApproveHeld: { id: promptId, entry: promptId, label: text(0, 500) },
  allowImport: byPassword<Answer<"allowImport">>(),
  allowImportWithHello: byHello<Answer<"allowImportWithHello">>(),
  dismissPrompt: { id: promptId },
  askAnswer: { id: promptId, action: askAction, values: askValues },
  askChoose: { id: promptId, index: askIndex },
  askRemove: { id: promptId, index: askIndex },
  askDropped: { id: promptId, index: askIndex, path: text(1, 4096) },
  keyApprove: byPassword<Answer<"keyApprove">>(),
  keyApproveWithHello: byHello<Answer<"keyApproveWithHello">>(),
  passkeyApprove: { id: promptId, choice: text(1, 400), password: text(1, 128) },
  passkeyApproveWithHello: { id: promptId, choice: text(1, 400) },
  passkeySettings: null,
  pickApprove: { id: promptId, entry: promptId, label: text(0, 500), password: text(1, 128) },
  pickApproveWithHello: { id: promptId, entry: promptId, label: text(0, 500) },
  keyRevoke: { app: appId, entry: promptId },
  keyUsage: null,
  remotePairStart: null,
  remotePairWait: { id: promptId },
  remotePairCancel: { id: promptId },
  remotePhones: null,
  remotePhoneRemove: { id: promptId },
  remotePhoneRename: { id: promptId, name: text(1, 40) },
  remotePhoneUnlock: phoneUnlock,
  syncConflicts: null,
  syncConflictRestore: { id: promptId },
  syncConflictDismiss: { id: promptId },
  apps: null,
  appAllow: { id: appId },
  appRevoke: { id: appId },
  entries: null,
  entryOpen: { id: promptId },
  entryReveal: { id: promptId, part },
  entryCopy: { id: promptId, part },
  entryCode: { id: promptId },
  entryCopyCode: { id: promptId },
  entryCodeUri: { id: promptId },
  entryCopySelection: { text: text(1, 32000) },
  entryOpenSite: { id: promptId },
  sshHosts: { id: promptId },
  sshHostUse: { id: promptId, host: text(1, 255) },
  sshHostAdd: { id: promptId, host: text(1, 255), address: text(1, 255), user: text(0, 64) },
  sshHostDrop: { id: promptId, host: text(1, 255) },
  entryFavorite: { id: promptId, favorite: yes },
  entrySave,
  entryRemove: { id: promptId, expected: version },
  entryUndo: { id: promptId },
  entryAttach: null,
  entryPaste: null,
  entryAttachDropped: { path: text(1, 4096) },
  entryDownload: { id: promptId, file: promptId },
  entryDiscard: null,
  importChoose: null,
  importDropped: { path: text(1, 4096) },
  importPreview: { source, mapping },
  importDetail: { session: promptId, index: version, reveal: yes },
  importCommit: { session: promptId, rest: choose, items: choices },
  importEnv: { project: text(1, 500) },
  importCancel: { session: promptId },
  exportBackup: exportInput,
  erasePreview: null,
  eraseStart: { challenge: promptId, word: eraseWord, removeCopies: yes },
  eraseControl: { id: promptId, action: eraseAction },
  eraseOpen: { id: promptId },
  exportCancel: null,
  accountStatus: null,
  accountDisconnect: { removeCopies: yes, signOut: yes },
  localStatus: null,
  localChange: null,
  localRetry: null,
  localDefault: null,
  localChooseJoin: null,
  localCancelJoin: null,
  localJoin: joinInput,
  syncSignIn: null,
  syncSignInOpen: null,
  syncWait: null,
  syncCancel: null,
  syncEnable: null,
  syncJoin: joinInput,
  syncNow: null,
  syncAcceptance: null,
  syncAcceptanceWait: null,
  syncAcceptanceOpen: null,
  saveSettings: settings,
  saveComputer: computer,
  setListWidth: { width: isListWidth },
  enableHello: { password: text(1, 128) },
  changePassword: { current: text(1, 128), next: text(15, 128), confirm: text(1, 128) },
  disableHello: null,
  dismissTour: null,
  fitRequest: { id: promptId, height: requestHeight },
  openVault: null,
  cancelClose: null,
  confirmClose: null,
  interact: null,
  retry: null,
  minimize: null,
  toggleMaximize: null,
  installUpdate: null,
  checkUpdate: null,
  close: null,
  state: null,
} as const satisfies Record<string, Record<string, Check> | Check | null>;
export type Call = keyof typeof SHAPES;
type Shape<C extends Call> = (typeof SHAPES)[C];
/** What a handler receives: nothing for a call with nothing, the value itself for a call that takes one whole value, else the checked keys. */
export type Payload<C extends Call> = Shape<C> extends null ? undefined : Shape<C> extends Check<infer T> ? T : { [K in keyof Shape<C>]: Shape<C>[K] extends Check<infer T> ? T : never };
/** True when `payload` is exactly what `call` takes. A plain object from the window, never an array, a class or an inherited key. */
export function accepts(call: string, payload: unknown): boolean {
  if (!Object.hasOwn(SHAPES, call)) return false;
  const shape = SHAPES[call as Call] as Record<string, Check> | Check | null;
  if (shape === null) return payload === undefined;
  if (typeof shape === "function") return shape(payload);
  if (!plain(payload)) return false;
  const keys = Object.keys(shape);
  return Object.keys(payload).length === keys.length && keys.every(key => Object.hasOwn(payload, key) && shape[key](payload[key]));
}
