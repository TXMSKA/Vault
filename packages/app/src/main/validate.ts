import type { EntryInput, FieldInput, Kind, VaultBridge } from "../shared/api.js";
import type { Settings } from "vault-client";
import { isIcon } from "vault-core";
import { isSettings } from "./settings.ts";
import { isListWidth } from "./list-width.ts";
import { hasShortEnvironmentValue } from "./short-notice.ts";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Check<T = unknown> = (value: unknown) => value is T;
const text = (min: number, max: number): Check<string> => (value): value is string => typeof value === "string" && value.length >= min && value.length <= max && !value.includes("\0");
const promptId: Check<string> = (value): value is string => typeof value === "string" && UUID.test(value);
const yes: Check<boolean> = (value): value is boolean => typeof value === "boolean";
/** A version the window saw: 0 for an entry that does not exist yet. */
const version: Check<number> = (value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** A field of an entry as the window names it for a reveal or a copy: `f:` and the field's id, or `note`. */
const part: Check<string> = (value): value is string => typeof value === "string" && (value === "note" || value.startsWith("f:") && value.length > 2 && value.length <= 102 && !value.includes("\0"));
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const KINDS: readonly Kind[] = ["login", "card", "doc", "note", "key", "custom", "env", "apikey"];
const appId: Check<string> = (value): value is string => typeof value === "string" && /^[a-z][a-z0-9-]{1,39}$/.test(value);
const only = (value: Record<string, unknown>, required: string[], optional: string[]) => {
  const keys = Object.keys(value);
  return required.every(key => Object.hasOwn(value, key)) && keys.every(key => required.includes(key) || optional.includes(key));
};
const field = (value: unknown): value is FieldInput =>
  plain(value) && only(value, ["id", "name", "secret"], ["value"]) && text(1, 100)(value.id) && text(0, 100)(value.name) && yes(value.secret) && (value.value === undefined || text(0, 32000)(value.value));
/** What a save may carry, key by key and within the service's own limits; the service checks it again. */
const entry = (value: unknown): value is EntryInput => {
  if (!plain(value) || !only(value, ["id", "kind", "title", "favorite", "fields"], ["note", "totp", "files", "icon"])) return false;
  if (!promptId(value.id) || !KINDS.includes(value.kind as Kind) || !text(0, 500)(value.title) || !yes(value.favorite)) return false;
  if (!Array.isArray(value.fields) || value.fields.length > 100 || !value.fields.every(field)) return false;
  if (value.files !== undefined && (!Array.isArray(value.files) || value.files.length > 50 || !value.files.every(promptId))) return false;
  if (value.icon !== undefined && value.icon !== "" && !isIcon(value.icon)) return false;
  return (value.note === undefined || text(0, 32000)(value.note)) && (value.totp === undefined || text(0, 8192)(value.totp));
};
type EntrySave = Parameters<VaultBridge["entrySave"]>[0];
const entrySave: Check<EntrySave> = (value): value is EntrySave =>
  plain(value) && only(value, ["entry", "expected"], ["shortNotice"]) && entry(value.entry) && version(value.expected) &&
  (!Object.hasOwn(value, "shortNotice") || (value.shortNotice === "confirm" || value.shortNotice === "hide") && hasShortEnvironmentValue(value.entry));
type Unlock = Parameters<VaultBridge["unlock"]>[0];
type HelloUnlock = Parameters<VaultBridge["unlockWithHello"]>[0];
const unlock: Check<Unlock> = (value): value is Unlock => plain(value) && only(value, ["password"], ["id"]) && text(1, 128)(value.password) && (!Object.hasOwn(value, "id") || promptId(value.id));
const unlockWithHello: Check<HelloUnlock> = (value): value is HelloUnlock => value === undefined || plain(value) && only(value, ["id"], []) && promptId(value.id);
const SOURCES = ["auto", "1password", "bitwarden", "chrome", "edge", "firefox", "apple", "keepass", "csv"];
const source: Check<string> = (value): value is string => typeof value === "string" && SOURCES.includes(value);
const choose: Check<string> = (value): value is string => value === "both" || value === "keep" || value === "replace";
/** Columns of a generic CSV by part: a column number from 0 to 99, or -1 for none. */
const mapping: Check<unknown> = (value): value is unknown => value === null || plain(value) && only(value, ["title", "website", "username", "password", "notes", "totp"], []) && Object.values(value).every(index => typeof index === "number" && Number.isInteger(index) && index >= -1 && index <= 99);
const choices: Check<Record<string, string>> = (value): value is Record<string, string> => plain(value) && Object.keys(value).length <= 10000 && Object.entries(value).every(([at, how]) => /^[0-9]{1,5}$/.test(at) && choose(how));
/** Where sync goes: the Cosmic account or the folder the person picked in the main process. */
const via: Check<"quantum" | "folder"> = (value): value is "quantum" | "folder" => value === "quantum" || value === "folder";
type JoinInput = { via: "quantum" | "folder"; password: string } | { via: "quantum" | "folder"; recovery: string };
/** A join names where, and either the master password or the recovery key, never both. */
const joinInput: Check<JoinInput> = (value): value is JoinInput =>
  plain(value) && via(value.via) && (only(value, ["via", "password"], []) && text(1, 128)(value.password) || only(value, ["via", "recovery"], []) && text(1, 128)(value.recovery));
/** The height of the request card the window reports, in whole pixels. */
const requestHeight: Check<number> = (value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 4000;
const settings: Check<Settings> = (value): value is Settings => isSettings(value);
/** What each call may carry, key by key: exactly these keys and no others, each one passing its check. `null` is a call with nothing. */
export const SHAPES = {
  create: { password: text(15, 128) },
  chooseBackup: null,
  restoreBackup: { password: text(15, 128) },
  unlock,
  unlockWithHello,
  recover: { password: text(15, 128), recovery: text(1, 128) },
  lock: null,
  saveRecoverySheet: null,
  printRecoverySheet: null,
  finishSetup: null,
  approveRun: { id: promptId, password: text(1, 128) },
  approveRunWithHello: { id: promptId },
  allowImport: { id: promptId, password: text(1, 128) },
  allowImportWithHello: { id: promptId },
  dismissPrompt: { id: promptId },
  keyApprove: { id: promptId, password: text(1, 128) },
  keyApproveWithHello: { id: promptId },
  keyRevoke: { app: appId, entry: promptId },
  keyUsage: null,
  entries: null,
  entryOpen: { id: promptId },
  entryReveal: { id: promptId, part },
  entryCopy: { id: promptId, part },
  entryCode: { id: promptId },
  entryCopyCode: { id: promptId },
  entryCopySelection: { text: text(1, 32000) },
  entryOpenSite: { id: promptId },
  entryFavorite: { id: promptId, favorite: yes },
  entrySave,
  entryRemove: { id: promptId, expected: version },
  entryUndo: { id: promptId },
  entryAttach: null,
  entryAttachDropped: { path: text(1, 4096) },
  entryDownload: { id: promptId, file: promptId },
  entryDiscard: null,
  importChoose: null,
  importDropped: { path: text(1, 4096) },
  importPreview: { source, mapping },
  importDetail: { session: promptId, index: version, reveal: yes },
  importCommit: { session: promptId, rest: choose, items: choices },
  importCancel: { session: promptId },
  syncStatus: null,
  syncSignIn: null,
  syncWait: null,
  syncCancel: null,
  syncChooseFolder: null,
  syncSetup: { via },
  syncJoin: joinInput,
  syncMove: null,
  syncNow: null,
  syncLeave: { remove: yes, signOut: yes },
  syncSignOut: null,
  syncAcceptance: null,
  syncAcceptanceWait: null,
  syncAcceptanceOpen: null,
  saveSettings: settings,
  setListWidth: { width: isListWidth },
  enableHello: { password: text(1, 128) },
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
