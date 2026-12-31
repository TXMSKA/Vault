import { createHash } from "node:crypto";
import { chunkIds, createVaultUnlock, id, VaultError, VaultMemory } from "vault-core";
import type { Attachment } from "vault-core";
import type { AppView, EntryAskKind } from "../../client/src/types.ts";
import { object, text, ServiceError } from "./errors.ts";
import { cosmicCaller, isAgent, isBrowser, keyReader, manages } from "./secrets.ts";
import { SIGN_MAX_BYTES, signingName } from "./signing.ts";
import { ctapRequest, rpIdOf } from "./passkey.ts";
import type { Apps } from "./secrets.ts";
import type { Vault } from "./vault.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { helloAdapter } from "./hello.ts";
import { parseText, formats } from "./imports.ts";
import { sshKey } from "./ssh-key.ts";
import { dotenv } from "./dotenv.ts";
import type { Runs } from "./runs.ts";
import * as approvals from "./approvals.ts";
import type { Sync } from "./sync.ts";
import { returnsValues } from "./prompts.ts";
import type { Prompts } from "./prompts.ts";
import type { Remote } from "./remote.ts";
import type { Settings } from "./settings.ts";
import type { Erase } from "./erase.ts";
import type { Advance } from "./advance.ts";
import type { EraseAction } from "../../client/src/types.ts";
import { appIdPattern } from "../../client/src/paths.ts";
import { isReason } from "../../client/src/prompts.ts";
import { isConfirmMinutes, isSettingsChange } from "../../client/src/settings.ts";
import type { ImportChoice, ImportFormat, ImportMapping, ImportResolution, ImportSource } from "../../client/src/types.ts";
export type Context = { app?: AppView; caller: string; apps: Apps; vault: Vault; lifecycle: Lifecycle; runs: Runs; sync: Sync; prompts: Prompts; settings: Settings; remote: Remote; advance: Advance; sshStatus(retry: boolean): Promise<{ busy: boolean; own: string | null }>; erase: Erase; audit(outcome?: string, last?: boolean, event?: string): void; hello: ReturnType<typeof helloAdapter>; body: Record<string, unknown>; query: URLSearchParams; id?: string; idleMs: number; signal?: AbortSignal; /** A console's presence and pass, and the pass its proof earned. */ keep?: string; pass?: string; issued?: string };
export type Route = { method: string; path: string; access: "public" | "bootstrap" | "granted" | "manage" | "run"; keys: string; query?: string; handle(c: Context): unknown | Promise<unknown> };
const password = (value: unknown) => { const result = text(value, 128); if (result.length < 15) throw new ServiceError("invalid"); return result; };
const active = (c: Context) => c.lifecycle.requirePresence(c.app!.id);
const quiet = (c: Context) => c.lifecycle.requirePresence(c.app!.id, false);
const cosmicEmail = (value: unknown) => {
  const email = text(value, 320);
  if (!email || email !== email.trim() || /[\u0000-\u001f\u007f]/.test(email) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ServiceError("invalid");
  return email;
};
const windowHandle = (value: unknown) => { const hwnd = text(value, 20); if (!/^[1-9][0-9]{0,18}$/.test(hwnd)) throw new ServiceError("invalid"); return BigInt(hwnd); };
// An app proposes runs only when it holds the project kind; an allowed agent holds no kind and may only propose.
// Signing keys are asked for by an agent or by the person through the command line; the app approves them.
const signer = (c: Context) => { if (!isAgent(c.app!) && !manages(c.app!)) throw new ServiceError("not_found", 404); };
const signLabel = (value: unknown) => { const label = text(value, 200).trim(); if (/[\u0000-\u001f\u007f]/.test(label)) throw new ServiceError("invalid"); return label; };
function signData(value: unknown) {
  const encoded = text(value, Math.ceil(SIGN_MAX_BYTES / 3) * 4 + 4), bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.toString("base64") !== encoded) throw new ServiceError("invalid");
  if (bytes.length > SIGN_MAX_BYTES) throw new ServiceError("too_large", 413);
  return bytes;
}
const approveSigning = (c: Context, proof: () => Promise<unknown>) => approvals.approveSigning(c, c.body.id, proof);
// Passkeys: Windows hands a site's request to Vault's bridge, which runs as the console; the person answers in Vault, which signs.
const bridge = (c: Context) => { if (c.app!.id !== "vault-cli") throw new ServiceError("forbidden", 403); };
const b64url = (value: unknown, max: number) => { const v = text(value, max); if (!/^[A-Za-z0-9_-]+$/.test(v)) throw new ServiceError("invalid"); return v; };
const credentialList = (value: unknown) => { if (!Array.isArray(value) || value.length > 64) throw new ServiceError("invalid"); return value.map(item => b64url(item, 400)); };
const label = (value: unknown) => { const v = text(value, 200).trim(); if (/[\u0000-\u001f\u007f]/.test(v)) throw new ServiceError("invalid"); return v; };
// The bridge sends what Windows gave it, a CTAP2 request; the structured form is for tests and tools.
const asked = (c: Context, kind: "create" | "get") => Object.hasOwn(c.body, "request") ? ctapRequest(kind, c.body.request) : c.body;
async function passkeyCreate(c: Context) {
  bridge(c); c.prompts.room(c.app!.id); c = { ...c, body: asked(c, "create") };
  const rpId = rpIdOf(c.body.rpId), userId = b64url(c.body.userId, 88), exclude = credentialList(c.body.exclude);
  const ask = { rpId, rpName: label(c.body.rpName) || rpId, userName: label(c.body.userName), create: { userId, displayName: label(c.body.displayName), targets: await c.vault.passkeyTargets(rpId, userId) } };
  // The site already has one of these passkeys: CTAP2 answers "excluded", and nothing is asked.
  if (exclude.length && (await c.vault.passkeyAccounts(rpId, exclude)).length) return { excluded: true };
  return c.prompts.passkey(c.app!, "passkeycreate", ask);
}
async function passkeyGet(c: Context) {
  bridge(c); c.prompts.room(c.app!.id); c = { ...c, body: asked(c, "get") };
  const rpId = rpIdOf(c.body.rpId), hash = text(c.body.clientDataHash, 64); if (Buffer.from(hash, "base64").length !== 32) throw new ServiceError("invalid");
  return c.prompts.passkey(c.app!, "passkeyget", { rpId, rpName: rpId, userName: "", get: { clientDataHash: hash, accounts: await c.vault.passkeyAccounts(rpId, credentialList(c.body.allow)) } });
}
const approvePasskey = (c: Context, proof: () => Promise<unknown>) => approvals.approvePasskey(c, c.body.id, c.body.choice, proof);
const ASK_KINDS: readonly EntryAskKind[] = ["apikey", "env", "login", "card", "doc", "note", "key", "custom"];
/** A secret asked for in a card: an entry name, an optional note, the labels of the values to type and of the files to choose. */
function askBody(body: Record<string, unknown>): { kind: EntryAskKind; name: string; note: string; fields: string[]; files?: string[] } {
  const kind = ASK_KINDS.find(value => value === body.kind);
  if (!kind) throw new ServiceError("invalid");
  const one = (value: unknown, max: number, min = 1) => { const result = typeof value === "string" ? value.trim() : ""; if (result.length < min || result.length > max || /[\u0000-\u001f\u007f]/.test(result)) throw new ServiceError("invalid"); return result; };
  const name = one(body.name, 100), note = body.note === undefined ? "" : one(body.note, 300, 0);
  const asked = body.files === undefined ? [] : body.files;
  if (!Array.isArray(body.fields) || !Array.isArray(asked) || body.fields.length + asked.length < 1 || body.fields.length + asked.length > 32) throw new ServiceError("invalid");
  const fields = body.fields.map(label => one(label, 100)), files = asked.map(label => one(label, 100));
  if (new Set([...fields, ...files].map(label => label.toLowerCase())).size !== fields.length + files.length || kind === "env" && fields.some(label => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(label))) throw new ServiceError("invalid");
  return { kind, name, note, fields, ...files.length ? { files } : {} };
}
/** The files of an answer, one per label asked, in the order asked. The entry check holds each to the limits of an attachment. */
function askFiles(value: unknown, count: number): Attachment[] {
  const list = value === undefined ? [] : value;
  if (!Array.isArray(list) || list.length !== count) throw new ServiceError("invalid");
  const files = list.map(item => { const file = object(item, "chunks,id,name,size,type"); id(file.id); chunkIds(file.chunks); return file as Attachment; });
  if (new Set(files.map(file => file.id.toLowerCase())).size !== files.length) throw new ServiceError("invalid");
  return files;
}
const proposer = (c: Context) => { if (!isAgent(c.app!) && !c.app!.kinds.includes("env")) throw new ServiceError("not_found", 404); };
/** The proof of an approval: the person's own (Windows Hello or password) by vault-app is recorded, so the next approvals of the sitting need none; with neither given, a proof recorded earlier must still stand. */
const proven = (c: Context, proof: () => Promise<unknown>) => async () => { await proof(); if (c.app!.id === "vault-app") c.lifecycle.proved(); else if (c.app!.id === "vault-cli" && c.keep) c.issued = c.lifecycle.issuePass(c.keep); };
const standing = (c: Context) => async () => {
  // A console answers only with the pass it was given; the app's confirmation is the app's alone.
  if (c.app!.id === "vault-cli" && c.keep && c.pass && c.lifecycle.usePass(c.keep, c.pass)) return;
  if (c.app!.id !== "vault-app" || !c.lifecycle.proofValid()) throw new ServiceError("proof_required", 403);
};
const asProof = (c: Context, given: boolean, proof: () => Promise<unknown>) => given ? proven(c, proof) : standing(c);
const locked = (error: unknown) => error instanceof Error && error.message === "locked";
async function waiting(c: Context) {
  const rows = c.runs.list();
  for (const row of rows) {
    try { row.short = Object.entries(await c.vault.environment(c.app!, row.project)).filter(([, value]) => value.length > 0 && value.length < 4).map(([name]) => name); }
    catch (error) { if (error instanceof ServiceError && ["not_found", "conflict"].includes(error.code)) row.problem = error.code === "conflict" ? "ambiguous" : "missing"; else if (!locked(error)) throw error; }
  }
  return rows;
}
// The values are read only after the person's proof, and from then on only the service holds them.
const approve = (c: Context, batchId: unknown, proof: () => Promise<unknown>) => approvals.approveRun(c, c.app!, batchId, proof);
// A permission is recorded only after the same proof that unlocks Vault, so an app cannot give itself one without it.
// vault-app and vault-cli may name the app that receives it, after their own proof; any other caller can only prove for itself.
async function permit(c: Context, proof: () => Promise<unknown>) {
  const named = Object.hasOwn(c.body, "app"); if (named && !manages(c.app!)) throw new ServiceError("forbidden", 403);
  const target = named ? text(c.body.app, 40) : c.app!.id; if (!appIdPattern.test(target)) throw new ServiceError("invalid");
  let requestId: string | undefined;
  if (Object.hasOwn(c.body, "requestId")) { owner(c); requestId = c.prompts.permissionPending(c.body.requestId, target); }
  return approvals.grantImport(c, target, requestId, proof);
}
const approveKey = (c: Context, proof: () => Promise<unknown>) => approvals.approveKey(c, c.body.id, proof);
// "Approve all": one proof (the password, Windows Hello, or the standing proof of the desktop app's sitting) for a list of waiting requests, each then approved by the core of its own route.
// A manager asks for it, never an agent; SSH and signing are answered only by vault-app. Each card writes its own line, as its own route does.
const BATCH_EVENTS = { run: "run_approve", permission: "app_permission", key: "request", ssh: "request", signing: "request", app: "app_allow" } as const;
// Unlocking from a card that named a key: `prompt` says the person saw it there, so the next read of that key needs no card of its own. Only the desktop app draws that card.
async function unlock(c: Context, open: () => Promise<unknown>) {
  active(c);
  if (Object.hasOwn(c.body, "prompt")) onlyApp(c);
  const wanted = Object.hasOwn(c.body, "prompt") ? c.prompts.wanting(c.body.prompt) : null;
  await open(); if (wanted?.opened()) c.prompts.allowWanted(wanted.app, wanted.name);
  if (c.app!.id === "vault-app") c.lifecycle.proved(); return { ok: true };
}
/** A read that only needs the permission the person just gave on the unlock card is approved by that, through the same core and audit line as its own card. */
async function readKey(c: Context) {
  const entry = id(c.body.id);
  try { return await c.vault.keyRead(c.app!, entry, c.prompts); }
  catch (error) {
    const prompt = error instanceof ServiceError && error.code === "key_approval_required" ? error.fields?.prompt : undefined;
    if (prompt === undefined || !await approvals.approveWanted(c, c.app!, entry, prompt)) throw error;
    c.audit("allowed", false, "request");
    return c.vault.keyRead(c.apps.list().find(row => row.id === c.app!.id)!, entry, c.prompts);
  }
}
/** What an unlock card may say the program wants next: a key, by the name the program knows it as, held to the rules of a reason. */
const wants = (value: unknown) => {
  if (value === undefined) return undefined;
  const given = object(value, "kind,name"); if (given.kind !== "key" || !isReason(given.name)) throw new ServiceError("invalid");
  return { kind: "key" as const, name: given.name };
};
async function approveAll(c: Context) {
  owner(c); active(c);
  const hello = Object.hasOwn(c.body, "hwnd"), given = hello || Object.hasOwn(c.body, "password"); if (hello) onlyApp(c);
  const proof = asProof(c, given, () => hello ? c.hello.unlock(windowHandle(c.body.hwnd)) : c.vault.auth.unlock(text(c.body.password, 128)));
  return approvals.approveBatch(c, c.body.ids, { app: c.app!, desk: c.app!.id === "vault-app", proof, audit: (kind, outcome, last) => { try { c.audit(outcome, last, BATCH_EVENTS[kind]); } catch { c.vault.memory.lock(); } } });
}
// The person picks a key inside Vault: one proof adds the asking app to the key's apps and grants it, so the app never sees the other keys.
// An app sees a key only when it is in the entry's apps, and reads it only when it also holds `key:<entry>`. So the save of the entry with the app in it is the one commit point:
// before it the app sees nothing, whatever it holds. The permission is granted ahead of it and recorded in the journal (pick.ts), and a failure before the commit takes it back.
// From the proof on the approval is in flight: a lock, an expiry or a dismiss only mark the pick, and the approval ends it (prompts.ts `pickEnd`), so a waiter hears one end.
async function approvePick(c: Context, proof: () => Promise<unknown>) {
  const prompt = c.prompts.pickPending(c.body.id), entryId = id(c.body.entry), label = text(c.body.label, 500), ticket = c.vault.memory.ticket(); await proof();
  c.prompts.pickPending(prompt.id); c.prompts.pickBegin(prompt.id);
  const flight = { unknown: false }; let chosen: { entry: string; label: string; record?: { app: string; entry: string } } | undefined, failure: unknown;
  try { chosen = await commitPick(c, prompt.id, prompt.app.id, entryId, label, ticket, flight); } catch (error) { failure = error; }
  if (chosen) {
    c.prompts.pickEnd(prompt.id, "done", { entry: chosen.entry, label: chosen.label });
    // From here nothing waits: the answer and the queue are free. The journal drop is best effort, and a record left behind is harmless (recovery keeps the permission of a key the app is listed in).
    let unaudited = false; try { c.audit("allowed"); } catch { c.vault.memory.lock(); unaudited = true; }
    if (chosen.record) void c.vault.picks.drop(chosen.record).catch(() => undefined);
    // The outcome line could not be written: the vault is locked and the answer is the lock's own code (never `unavailable`, which the card reads as Windows Hello being off), while the pick stays done (the access the person approved is kept).
    if (unaudited) throw new ServiceError("locked", 423);
    return { ok: true };
  }
  // A save that threw after its write may have landed and cannot be known (the vault locked): the permission the person approved stays, the wait says cancelled, and the next open decides from the entry.
  c.prompts.pickEnd(prompt.id, flight.unknown ? "unknown" : "failed");
  try { c.audit("failed"); } catch { c.vault.memory.lock(); }
  throw failure;
}
async function commitPick(c: Context, promptId: string, appId: string, entryId: string, label: string, ticket: ReturnType<Vault["memory"]["ticket"]>, flight: { unknown: boolean }) {
  // A leftover of an earlier approval for this app and key is settled first, so what the app holds now is what it held before this approval.
  const picks = c.vault.picks; await picks.recover(c.apps, c.vault, { app: appId, entry: entryId });
  if (picks.has({ app: appId, entry: entryId })) throw new ServiceError("unavailable", 503);
  c.vault.memory.get(ticket); c.prompts.pickPending(promptId);
  const app = c.apps.list().find(app => app.id === appId); if (!app || app.status !== "granted") throw new ServiceError("not_found", 404);
  const permission = `key:${entryId.toLowerCase()}` as const, plan = await c.vault.pickPlan(app.id, entryId, label); c.vault.memory.get(ticket);
  // The app is not in the entry yet: its permission goes in the journal and is granted first, and the entry save commits. A key the app is already in has no earlier step, so the grant commits.
  const record = { app: app.id, entry: plan.entry }, early = plan.added && !app.permissions.includes(permission);
  if (early) await picks.add(record);
  try {
    if (early) await c.apps.grant(app.id, permission);
    c.audit("approving", false); c.vault.memory.get(ticket); c.prompts.pickPending(promptId);
    if (plan.added) {
      try { await c.vault.pickAdd(c.app!, app.id, plan); }
      catch (error) {
        // The save threw but may have landed: read the entry. If it cannot be read the outcome is unknown, and nothing is taken back.
        const landed = await c.vault.listed(app.id, plan.entry).catch(() => undefined);
        if (landed === undefined) flight.unknown = true;
        if (!landed) throw error;
      }
    } else if (!app.permissions.includes(permission)) await c.apps.grant(app.id, permission);
  } catch (error) { if (early && !flight.unknown) await picks.undo(c.apps, record); throw error; }
  return { entry: plan.entry, label: plan.label, ...early ? { record } : {} };
}
const mapping = (value: unknown): ImportMapping | null => {
  if (value === null) return null; const v = object(value, "notes,password,title,totp,username,website");
  for (const index of Object.values(v)) if (!Number.isInteger(index) || Number(index) < -1 || Number(index) > 99) throw new ServiceError("invalid"); return v as ImportMapping;
};
const items = (value: unknown): ImportResolution["items"] => {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 10000) throw new ServiceError("invalid"); return value as ImportResolution["items"];
};
const onlyApp = (c: Context) => { if (c.app!.id !== "vault-app") throw new ServiceError("forbidden", 403); };
/** The routes the person's own two programs share: the window and the console (never an agent, which the server already keeps to the run routes). */
const owner = (c: Context) => { if (!manages(c.app!)) throw new ServiceError("forbidden", 403); };
/**
 * What the console must show before it grants power or touches the person's data: the master password, or Windows Hello over its window. The window has its own
 * proofs (a click with the proof of the sitting, or the password or Hello of the card), so it sends none. The proof opens a memory of its own and never the shared one.
 * Without it a program that shares the person's Windows account and the console's token could do all of this alone.
 */
async function consoleProof(c: Context) {
  if (c.app!.id !== "vault-cli") { if (Object.hasOwn(c.body, "proof")) throw new ServiceError("invalid"); return; }
  await personProof(c);
}
/** The person's proof carried by a request: the master password, or Windows Hello over the window named. */
async function personProof(c: Context) {
  if (!Object.hasOwn(c.body, "proof")) throw new ServiceError("proof_required", 403);
  const proof = c.body.proof, hello = !!proof && typeof proof === "object" && Object.hasOwn(proof, "hwnd");
  const input = object(proof, hello ? "hwnd" : "masterPassword"), memory = new VaultMemory(c.vault.now, null);
  const lock = () => memory.lock();
  c.signal?.addEventListener("abort", lock, { once: true });
  try {
    if (hello) await c.hello.unlockForExport(memory, windowHandle(input.hwnd), c.signal);
    // The same unlock as the window's: a wrong password counts in the same pause that follows a mistake (the `limited` answer), and says so as `wrong_password`, not as a locked vault.
    else try { await createVaultUnlock(c.vault.store, { memory, clock: c.vault.now }).unlock(text(input.masterPassword, 128)); }
    catch (error) { if (error instanceof VaultError && error.code === "locked") throw new ServiceError("wrong_password", 403); throw error; }
    if (c.signal?.aborted) throw new ServiceError("cancelled", 409);
  } catch (error) {
    if (c.signal?.aborted) throw new ServiceError("cancelled", 409);
    throw error;
  } finally { c.signal?.removeEventListener("abort", lock); lock(); }
}
/** The same proof for what opens, moves or rewrites where this vault goes; on a computer with no vault yet there is nothing to prove against. */
/**
 * A longer confirmation or request asks for the person's proof from the app and the console alike, and "never" for the master password itself.
 * `console` is what only the console has to prove besides: a longer idle time, or no lock when the last app closes.
 */
async function settingsProof(c: Context, times: "no" | "longer" | "never", console: boolean) {
  if (times === "no" && !console) { if (Object.hasOwn(c.body, "proof")) throw new ServiceError("invalid"); return; }
  // With no vault yet there is nothing to prove against.
  if (!console && !(await c.vault.store.envelope()).state) return;
  if (times === "never" && !Object.hasOwn(Object(c.body.proof), "masterPassword")) throw new ServiceError("proof_required", 403);
  await personProof(c);
}
/** The four choices, with any of the times and, when something is loosened, the proof. */
const SETTINGS_KEYS = ["approveMinutes", "phoneMinutes", "requestMinutes", "allowMinutes"].reduce<string[][]>((sets, key) => [...sets, ...sets.map(set => [...set, key])], [[]])
  .flatMap(times => [[], ["proof"]].map(proof => ["idleMinutes", "language", "lockWithLastApp", "theme", ...times, ...proof].sort().join())).join("|");
async function changeSettings(c: Context) {
  const { proof: _proof, ...given } = c.body; if (!isSettingsChange(given)) throw new ServiceError("invalid");
  const before = c.settings.get(), weakens = given.idleMinutes > before.idleMinutes || before.lockWithLastApp && !given.lockWithLastApp;
  await settingsProof(c, c.settings.loosens(given), c.app!.id === "vault-cli" && weakens);
  const next = await c.settings.save(given); c.vault.memory.setIdle(c.settings.idleMs); c.lifecycle.lockWithLastApp = next.lockWithLastApp; return next;
}
async function changeComputer(c: Context) {
  const minutes = c.body.approveMinutes; if (!isConfirmMinutes(minutes)) throw new ServiceError("invalid");
  const computer = id(c.body.id);
  await settingsProof(c, c.settings.loosens({ approveMinutes: minutes }, computer), false);
  return c.settings.setComputer(computer, minutes);
}
/**
 * What answers while Vault is closed to view: what raises, shows, answers and serves requests, the sync that keeps running, and what a locked Vault needs to be
 * opened, locked or erased. Every other route answers `locked`.
 */
export const CLOSED_ROUTES = new Set([
  "GET /v1/health", "POST /v1/apps/register", "GET /v1/status", "POST /v1/apps/present", "POST /v1/apps/leave", "GET /v1/apps/self", "GET /v1/settings",
  "POST /v1/unlock", "POST /v1/unlock/hello", "POST /v1/recover", "POST /v1/lock",
  "GET /v1/prompts", "GET /v1/prompts/wait", "POST /v1/prompts/unlock", "POST /v1/prompts/approve-all", "POST /v1/prompts/dismiss",
  "POST /v1/runs", "GET /v1/runs/get", "GET /v1/runs", "POST /v1/runs/approve", "POST /v1/runs/approve/hello", "POST /v1/runs/reject",
  "GET /v1/keys", "POST /v1/keys/read", "POST /v1/keys/approve", "POST /v1/keys/approve/hello",
  "POST /v1/ssh/status", "POST /v1/ssh/approve", "POST /v1/apps/approve",
  "POST /v1/signing/create", "POST /v1/signing/sign", "GET /v1/signing/wait", "GET /v1/signing/public", "POST /v1/signing/approve",
  "POST /v1/apps/permissions/import/request", "POST /v1/apps/permissions/import", "POST /v1/apps/permissions/import/hello",
  "GET /v1/sync", "POST /v1/sync/now", "POST /v1/sync/quantum/wait",
  "GET /v1/erase", "POST /v1/erase", "GET /v1/erase/approval", "GET /v1/operations", "POST /v1/operations/control",
  "POST /v1/approvals/stop",
]);
/** Every route the Vault extension may call. It reads and saves website logins, and the service holds it to that. */
export const BROWSER_ROUTES = new Set([
  "GET /v1/status", "POST /v1/apps/present", "POST /v1/apps/leave", "GET /v1/apps/self", "POST /v1/lock", "POST /v1/prompts/unlock", "GET /v1/prompts/wait",
  "GET /v1/logins/all", "GET /v1/logins/get", "POST /v1/entries",
  // Only for a login it made a few minutes ago, so that a save can be undone.
  "POST /v1/entries/remove",
]);
export const servedClosed = (route: Route) => CLOSED_ROUTES.has(`${route.method} ${route.path}`);
/** The approve routes a console may carry its pass on: `keep` names its own presence, and `pass` is what an earlier proof there was given. */
const PASS_ROUTES = new Set(["/v1/runs/approve", "/v1/runs/approve/hello", "/v1/keys/approve", "/v1/keys/approve/hello", "/v1/apps/permissions/import", "/v1/apps/permissions/import/hello", "/v1/prompts/approve-all"]);
export function takePass(route: Route, body: unknown): { body: unknown; keep?: string; pass?: string } {
  if (!PASS_ROUTES.has(route.path) || !body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "keep")) return { body };
  const { keep, pass, ...rest } = body as Record<string, unknown>;
  if (pass !== undefined && (typeof pass !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(pass))) throw new ServiceError("invalid");
  return { body: rest, keep: id(keep), ...pass === undefined ? {} : { pass } };
}
/** The approve routes that take a choice beyond "once": one request at a time, never "Approve all", a passkey or a pick. */
const ALLOW_ROUTES = new Set(["/v1/runs/approve", "/v1/runs/approve/hello", "/v1/keys/approve", "/v1/keys/approve/hello", "/v1/ssh/approve", "/v1/signing/approve", "/v1/apps/permissions/import", "/v1/apps/permissions/import/hello"]);
export function takeAllow(route: Route, body: unknown): { body: unknown; allow?: unknown } {
  if (!ALLOW_ROUTES.has(route.path) || !body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "allow")) return { body };
  const { allow, ...rest } = body as Record<string, unknown>;
  return { body: rest, allow };
}
/**
 * A choice beyond "once" takes a proof given with it: the password or Windows Hello in Vault's app, the password typed in the console. A standing
 * confirmation or a console's pass is never enough, and no other program may ask.
 */
export function allowedBy(app: AppView, body: Record<string, unknown>) {
  if (app.id !== "vault-app" && app.id !== "vault-cli") throw new ServiceError("forbidden", 403);
  if (!Object.hasOwn(body, "password") && !(app.id === "vault-app" && Object.hasOwn(body, "hwnd"))) throw new ServiceError("proof_required", 403);
  // The permission route names no request unless it answers one.
  if (Object.hasOwn(body, "app") && !Object.hasOwn(body, "requestId")) throw new ServiceError("invalid");
}
/** "Everything" from Ajustes: its duration and the person's proof; a request's own choice travels with its approval instead. */
async function allowAll(c: Context) {
  onlyApp(c); active(c);
  const minutes = c.body.minutes;
  if (minutes !== null && !(Number.isInteger(minutes) && (minutes as number) >= 1 && (minutes as number) <= 1440)) throw new ServiceError("invalid");
  await proven(c, () => Object.hasOwn(c.body, "hwnd") ? c.hello.unlock(windowHandle(c.body.hwnd)) : c.vault.auth.unlock(text(c.body.password, 128)))();
  c.advance.start(minutes as number | null); return { ok: true };
}
async function vaultProof(c: Context) { if (c.app!.id === "vault-cli" && !(await c.vault.store.envelope()).state) return; await consoleProof(c); }
async function exportFile(c: Context) {
  quiet(c);
  const secret = password(c.body.password), path = text(c.body.path, 4096), ticket = c.vault.memory.ticket();
  const authorize = () => {
    if (c.signal?.aborted) throw new ServiceError("cancelled", 409);
    quiet(c);
    if (!c.vault.memory.current(ticket)) throw new ServiceError("locked", 423);
  };
  const dataset = c.sync.exportDataset();
  // Every backup needs the person: the caller picks its password, so a token alone would be enough to carry signing keys out of Vault.
  if (!Object.hasOwn(c.body, "proof")) throw new ServiceError("locked", 423);
  const proof = c.body.proof, hello = !!proof && typeof proof === "object" && Object.hasOwn(proof, "hwnd");
  if (hello) onlyApp(c);
  const input = object(proof, hello ? "hwnd" : "masterPassword"), memory = new VaultMemory(c.vault.now, null);
  const lock = () => memory.lock();
  c.signal?.addEventListener("abort", lock, { once: true });
  try {
    authorize();
    if (hello) await c.hello.unlockForExport(memory, windowHandle(input.hwnd), c.signal);
    else await createVaultUnlock(c.vault.store, { memory, clock: c.vault.now }).unlock(text(input.masterPassword, 128));
    authorize();
    return await c.vault.exportToFile(secret, path, { dataset, memory, authorize });
  } catch (error) {
    if (c.signal?.aborted) throw new ServiceError("cancelled", 409);
    throw error;
  } finally { c.signal?.removeEventListener("abort", lock); lock(); }
}
/** The backup returned in the body asks for the master password too, for the same reason as the file. */
async function exportBody(c: Context) {
  const secret = password(c.body.password), input = object(c.body.proof, "masterPassword"), memory = new VaultMemory(c.vault.now, null);
  try { await createVaultUnlock(c.vault.store, { memory, clock: c.vault.now }).unlock(text(input.masterPassword, 128)); } finally { memory.lock(); }
  return c.vault.export(secret);
}
/** The console shows one secret value only after the person's proof: the master password, or Windows Hello over the console window. Like an export, the proof opens a memory of its own and never the shared one. */
async function revealBody(c: Context) {
  if (c.app!.id !== "vault-cli") throw new ServiceError("not_found", 404);
  quiet(c);
  const entry = id(c.body.id), field = text(c.body.field, 200), ticket = c.vault.memory.ticket();
  if (!Object.hasOwn(c.body, "proof")) throw new ServiceError("locked", 423);
  const proof = c.body.proof, hello = !!proof && typeof proof === "object" && Object.hasOwn(proof, "hwnd");
  const input = object(proof, hello ? "hwnd" : "masterPassword"), memory = new VaultMemory(c.vault.now, null);
  const lock = () => memory.lock();
  c.signal?.addEventListener("abort", lock, { once: true });
  try {
    if (hello) await c.hello.unlockForExport(memory, windowHandle(input.hwnd), c.signal);
    else await createVaultUnlock(c.vault.store, { memory, clock: c.vault.now }).unlock(text(input.masterPassword, 128));
    if (c.signal?.aborted) throw new ServiceError("cancelled", 409);
    quiet(c); if (!c.vault.memory.current(ticket)) throw new ServiceError("locked", 423);
    return await c.vault.reveal(c.app!, entry, field);
  } catch (error) {
    if (c.signal?.aborted) throw new ServiceError("cancelled", 409);
    throw error;
  } finally { c.signal?.removeEventListener("abort", lock); lock(); }
}
const reason = (value: unknown) => { if (value !== undefined && !isReason(value)) throw new ServiceError("invalid"); return value as string | undefined; };
const syncOrigin = (c: Context) => { if (Object.hasOwn(c.body, "quantum")) { if (c.body.quantum !== true) throw new ServiceError("invalid"); return true as const; } return text(c.body.folder, 4096); };
const localRevision = (c: Context) => { const value = c.body.revision; if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new ServiceError("invalid"); return value; };
export const routes: Route[] = [
  { method: "GET", path: "/v1/erase", access: "manage", keys: "", handle: c => { owner(c); active(c); return c.erase.preview(c.caller); } },
  { method: "POST", path: "/v1/erase", access: "manage", keys: "challenge,removeCopies,word|challenge,proof,removeCopies,word", handle: async c => {
    owner(c); active(c); await consoleProof(c);
    if (typeof c.body.removeCopies !== "boolean") throw new ServiceError("invalid");
    return c.erase.start(c.caller, { challenge: id(c.body.challenge), removeCopies: c.body.removeCopies, word: text(c.body.word, 32) });
  } },
  { method: "GET", path: "/v1/operations", access: "manage", keys: "", query: "|id", handle: c => {
    owner(c); const value = c.query.get("id"); return c.erase.progress(c.caller, value === null ? null : id(value));
  } },
  { method: "GET", path: "/v1/erase/approval", access: "manage", keys: "", query: "id", handle: c => { owner(c); return c.erase.approval(c.caller, id(c.query.get("id"))); } },
  { method: "POST", path: "/v1/operations/control", access: "manage", keys: "action,id", handle: c => {
    owner(c); active(c); const action = text(c.body.action, 16);
    if (!["retry", "skip", "cancel", "erase_here"].includes(action)) throw new ServiceError("invalid");
    return c.erase.control(c.caller, id(c.body.id), action as EraseAction);
  } },
  { method: "GET", path: "/v1/local", access: "manage", keys: "", handle: c => c.sync.localStatus() },
  { method: "POST", path: "/v1/local/inspect", access: "manage", keys: "path,purpose", handle: c => { active(c); if (c.body.purpose !== "move" && c.body.purpose !== "join") throw new ServiceError("invalid"); if (typeof c.body.path !== "string") throw new ServiceError("local_invalid"); return c.sync.localInspect(c.body.path, c.body.purpose, c.caller); } },
  { method: "POST", path: "/v1/local/change", access: "manage", keys: "revision,selection|proof,revision,selection", handle: async c => { active(c); await vaultProof(c); return c.sync.localChange(id(c.body.selection), localRevision(c), c.caller, () => active(c)); } },
  { method: "POST", path: "/v1/local/default", access: "manage", keys: "revision|proof,revision", handle: async c => { active(c); await vaultProof(c); return c.sync.localDefault(localRevision(c), () => active(c)); } },
  { method: "POST", path: "/v1/local/retry", access: "manage", keys: "revision", handle: c => { active(c); return c.sync.localRetry(localRevision(c), () => active(c)); } },
  { method: "POST", path: "/v1/local/join", access: "manage", keys: "password,selection|recovery,selection", handle: c => { active(c); return c.sync.localJoin(id(c.body.selection), c.caller, text(c.body.password ?? c.body.recovery, 128), Object.hasOwn(c.body, "recovery"), () => active(c)); } },
  { method: "GET", path: "/v1/account", access: "manage", keys: "", handle: c => c.sync.accountStatus() },
  { method: "POST", path: "/v1/account/disconnect", access: "manage", keys: "removeCopies,signOut|proof,removeCopies,signOut", handle: async c => { active(c); if (typeof c.body.removeCopies !== "boolean" || typeof c.body.signOut !== "boolean") throw new ServiceError("invalid"); await consoleProof(c); return c.sync.accountDisconnect(c.body.removeCopies, c.body.signOut); } },
  { method: "GET", path: "/v1/sync", access: "manage", keys: "", handle: c => c.sync.status() },
  { method: "POST", path: "/v1/sync/quantum/signin", access: "manage", keys: "api,site|api,proof,site", handle: async c => { active(c); await vaultProof(c); return c.sync.signIn(text(c.body.api, 2048), text(c.body.site, 2048)); } },
  { method: "POST", path: "/v1/sync/quantum/acceptance", access: "manage", keys: "", handle: c => { active(c); return c.sync.acceptance(c.app!.id); } },
  { method: "POST", path: "/v1/sync/quantum/acceptance/cancel", access: "manage", keys: "id", handle: c => { active(c); return c.sync.cancelAcceptance(id(c.body.id), c.app!.id); } },
  { method: "POST", path: "/v1/sync/quantum/wait", access: "manage", keys: "id", handle: c => { active(c); return c.sync.pollQuantum(id(c.body.id), c.app!.id, c.signal); } },
  { method: "POST", path: "/v1/sync/quantum/account", access: "manage", keys: "", handle: c => { active(c); return c.sync.quantumAccount(); } },
  { method: "POST", path: "/v1/sync/quantum/signout", access: "manage", keys: "|proof", handle: async c => { active(c); await vaultProof(c); return c.sync.signOut(); } },
  { method: "POST", path: "/v1/sync/setup", access: "manage", keys: "folder|folder,proof|proof,quantum|quantum", handle: async c => { active(c); await vaultProof(c); return c.sync.setup(syncOrigin(c)); } },
  { method: "POST", path: "/v1/sync/join", access: "manage", keys: "folder,password|folder,recovery|password,quantum|quantum,recovery", handle: c => { active(c); return c.sync.join(syncOrigin(c), text(c.body.password ?? c.body.recovery, 128), Object.hasOwn(c.body, "recovery")); } },
  { method: "POST", path: "/v1/sync/switch", access: "manage", keys: "|proof", handle: async c => { active(c); await vaultProof(c); return c.sync.switchToQuantum(); } },
  { method: "POST", path: "/v1/sync/now", access: "manage", keys: "", handle: c => { active(c); return c.sync.pulse(); } },
  { method: "GET", path: "/v1/sync/conflicts", access: "manage", keys: "", handle: c => c.sync.conflicts() },
  { method: "POST", path: "/v1/sync/conflicts/restore", access: "manage", keys: "id|id,proof", handle: async c => { active(c); await vaultProof(c); return c.sync.resolveConflict(id(c.body.id), true); } },
  { method: "POST", path: "/v1/sync/conflicts/dismiss", access: "manage", keys: "id|id,proof", handle: async c => { await vaultProof(c); return c.sync.resolveConflict(id(c.body.id), false); } },
  { method: "POST", path: "/v1/sync/leave", access: "manage", keys: "remove|proof,remove", handle: async c => { if (typeof c.body.remove !== "boolean") throw new ServiceError("invalid"); await consoleProof(c); return c.sync.leave(c.body.remove); } },
  { method: "GET", path: "/v1/health", access: "public", keys: "", handle: () => ({ ok: true, pid: process.pid, serviceVersion: "0.1.0" }) },
  { method: "POST", path: "/v1/apps/register", access: "bootstrap", keys: "id,kind,name", handle: async c => {
    const result = await c.apps.register(c.body);
    // A new token must ask on its own card, even when the two registrations gave the same name.
    if (result.app.status === "pending") c.prompts.accessReplaced(result.app.id);
    return result;
  } },
  { method: "GET", path: "/v1/status", access: "granted", keys: "", handle: async c => { c.lifecycle.check(); let unlocked = false; try { c.vault.memory.get(c.vault.memory.ticket()); unlocked = true; } catch {} const serving = unlocked && c.vault.memory.closed, proofValid = unlocked && c.lifecycle.proofValid(), all = c.advance.standing(); return { created: !!(await c.vault.store.envelope()).state, unlocked: unlocked && !serving, ...serving ? { serving } : {}, present: c.lifecycle.presences.size, idleMs: c.idleMs, ...c.app!.id === "vault-app" ? { proofValid } : {}, ...manages(c.app!) ? { hello: { available: c.hello.availableNow(), enabled: await c.hello.enabled() }, phoneUnlock: await c.remote.phoneUnlock(), ...all ? { approveAll: { until: all.until === null ? null : new Date(all.until).toISOString() } } : {} } : {} }; } },
  { method: "POST", path: "/v1/apps/present", access: "granted", keys: "session|requestOnly,session", handle: c => { if (c.body.requestOnly !== undefined && typeof c.body.requestOnly !== "boolean") throw new ServiceError("invalid"); /* A browser left open decides no lock, whatever it says. */ const browser = isBrowser(c.app!); c.lifecycle.present(c.app!.id, id(c.body.session), browser || c.body.requestOnly === true && c.app!.id === "vault-app", browser); return { ok: true }; } },
  { method: "POST", path: "/v1/apps/leave", access: "granted", keys: "session", handle: c => { c.lifecycle.leave(c.app!.id, id(c.body.session), isBrowser(c.app!)); return { ok: true }; } },
  { method: "POST", path: "/v1/create", access: "manage", keys: "password", handle: c => { active(c); return c.vault.create(password(c.body.password)); } },
  { method: "POST", path: "/v1/unlock", access: "granted", keys: "password|password,prompt", handle: c => unlock(c, () => c.vault.auth.unlock(text(c.body.password, 128))) },
  /**
   * The master password changes by the current one and the new one typed twice: no Windows Hello, no standing proof, and no console proof beside it, because the current password is the proof.
   * Only the wrapping of the vault key changes (see changePassword); Windows Hello keeps working because its wrapped key is tied to the new envelope, and the vault stays as unlocked as it was.
   */
  { method: "POST", path: "/v1/password/change", access: "manage", keys: "confirm,current,next", handle: async c => {
    owner(c); active(c);
    const current = text(c.body.current, 128), next = password(c.body.next);
    if (text(c.body.confirm, 128) !== next) throw new ServiceError("password_mismatch");
    if (next === current) throw new ServiceError("password_same");
    let changed: { previous: number; version: number };
    try { changed = await c.vault.auth.changePassword(current, next); }
    catch (error) { if (error instanceof VaultError && error.code === "locked") throw new ServiceError("wrong_password", 403); throw error; }
    await c.hello.carry(changed.previous, changed.version).catch(() => false);
    await c.remote.carryUnlock(changed.previous, changed.version).catch(() => undefined);
    return { ok: true };
  } },
  { method: "POST", path: "/v1/recover", access: "manage", keys: "password,recovery", handle: async c => { active(c); const result = await c.vault.auth.recover(text(c.body.recovery, 128), password(c.body.password)); await c.hello.disable(); await c.remote.dropUnlock(); return { recovery: result.recovery }; } },
  { method: "POST", path: "/v1/unlock/hello/enable", access: "manage", keys: "password", handle: async c => { active(c); await c.hello.enable(text(c.body.password, 128)); return { ok: true }; } },
  { method: "POST", path: "/v1/unlock/hello", access: "granted", keys: "hwnd|hwnd,prompt", handle: c => unlock(c, () => c.hello.unlock(windowHandle(c.body.hwnd))) },
  { method: "POST", path: "/v1/unlock/hello/disable", access: "manage", keys: "|proof", handle: async c => { await consoleProof(c); await c.hello.disable(); return { ok: true }; } },
  // `system` is Windows locking or the computer going to sleep, said by Vault's own programs: while "everything" is approved Vault only closes to view.
  { method: "POST", path: "/v1/lock", access: "granted", keys: "|system", handle: c => { if (c.body.system !== undefined && c.body.system !== true) throw new ServiceError("invalid"); if (c.body.system && manages(c.app!) && c.advance.keepThroughSystemLock()) return { ok: true, kept: true }; c.vault.auth.lock(); return { ok: true }; } },
  { method: "POST", path: "/v1/approvals/all", access: "manage", keys: "hwnd,minutes|minutes,password", handle: allowAll },
  { method: "POST", path: "/v1/approvals/stop", access: "manage", keys: "", handle: c => { owner(c); c.advance.stop(); return { ok: true }; } },
  { method: "GET", path: "/v1/approvals/automatic", access: "manage", keys: "", handle: c => { owner(c); c.vault.key(); return { entries: c.advance.automatic() }; } },
  { method: "GET", path: "/v1/approvals/always", access: "manage", keys: "", handle: async c => { owner(c); return { rules: await c.advance.rules() }; } },
  { method: "POST", path: "/v1/approvals/always/revoke", access: "manage", keys: "id", handle: async c => { owner(c); await c.advance.revoke(id(c.body.id)); return { ok: true }; } },
  { method: "POST", path: "/v1/cosmic/password/status", access: "granted", keys: "email", handle: c => { quiet(c); return c.vault.cosmicPasswordStatus(cosmicEmail(c.body.email)); } },
  { method: "POST", path: "/v1/cosmic/password/read", access: "granted", keys: "email", handle: c => { quiet(c); return c.vault.cosmicPasswordRead(cosmicEmail(c.body.email)); } },
  { method: "POST", path: "/v1/ssh/key", access: "manage", keys: "|privateKey|passphrase,privateKey", handle: c => {
    owner(c); active(c); c.vault.key();
    return sshKey(c.body.privateKey === undefined ? undefined : text(c.body.privateKey, 32000), c.body.passphrase === undefined ? undefined : text(c.body.passphrase));
  } },
  { method: "POST", path: "/v1/ssh/status", access: "manage", keys: "|retry", handle: c => {
    owner(c); quiet(c); if (c.body.retry !== undefined && typeof c.body.retry !== "boolean") throw new ServiceError("invalid");
    return c.sshStatus(c.body.retry === true);
  } },
  { method: "POST", path: "/v1/ssh/approve", access: "manage", keys: "hwnd,id|id|id,password", handle: async c => {
    onlyApp(c); active(c);
    return approvals.approveSsh(c, c.body.id, asProof(c, Object.hasOwn(c.body, "hwnd") || Object.hasOwn(c.body, "password"), () => Object.hasOwn(c.body, "hwnd") ? c.hello.unlock(windowHandle(c.body.hwnd)) : c.vault.auth.unlock(text(c.body.password, 128))));
  } },
  { method: "POST", path: "/v1/signing/create", access: "run", keys: "name", handle: c => { signer(c); c.prompts.room(c.app!.id); return c.prompts.signing(c.app!, "signcreate", { name: signingName(c.body.name) }); } },
  { method: "POST", path: "/v1/signing/sign", access: "run", keys: "data,label,name", handle: c => { signer(c); c.prompts.room(c.app!.id); const data = signData(c.body.data); return c.prompts.signing(c.app!, "sign", { name: signingName(c.body.name), label: signLabel(c.body.label), digest: createHash("sha256").update(data).digest("hex"), data }); } },
  { method: "GET", path: "/v1/signing/wait", access: "run", keys: "", query: "id", handle: c => { signer(c); return c.prompts.signingWait(c.app!, c.query.get("id"), undefined, c.signal); } },
  { method: "GET", path: "/v1/signing/public", access: "run", keys: "", query: "name", handle: c => { signer(c); return c.vault.signingPublic(c.query.get("name")); } },
  { method: "POST", path: "/v1/signing/approve", access: "manage", keys: "hwnd,id|id|id,password", handle: c => {
    onlyApp(c); active(c);
    return approveSigning(c, asProof(c, Object.hasOwn(c.body, "hwnd") || Object.hasOwn(c.body, "password"), () => Object.hasOwn(c.body, "hwnd") ? c.hello.unlock(windowHandle(c.body.hwnd)) : c.vault.auth.unlock(text(c.body.password, 128))));
  } },
  { method: "POST", path: "/v1/entries/ask", access: "run", keys: "fields,kind,name|fields,kind,name,note|fields,files,kind,name|fields,files,kind,name,note", handle: async c => { signer(c); c.vault.key(false); c.prompts.room(c.app!.id); const ask = askBody(c.body); return c.prompts.entryAsk(c.app!, { ...ask, exists: await c.vault.askExists(ask.kind, ask.name) }); } },
  { method: "GET", path: "/v1/entries/ask/wait", access: "run", keys: "", query: "id", handle: c => { signer(c); return c.prompts.entryAskWait(c.app!, c.query.get("id"), undefined, c.signal); } },
  // The person's own typing is the approval: no Windows Hello and no master password.
  { method: "POST", path: "/v1/entries/ask/answer", access: "manage", keys: "action,id,values|action,files,id,values", handle: async c => {
    onlyApp(c);
    // One request saves at most once. A repeat after a lost reply brings a new upload, which is taken back.
    if (c.body.action === "save" && c.prompts.entryAskSaved(c.body.id)) { await c.vault.dropChunks(c.body.files).catch(() => undefined); return { ok: true }; }
    try {
      const prompt = c.prompts.entryAskPending(c.body.id), ask = prompt.ask!;
      if (c.body.action !== "once" && c.body.action !== "save" || !Array.isArray(c.body.values) || c.body.values.length !== ask.fields.length) throw new ServiceError("invalid");
      // Only an API key or an environment without files can be used without keeping it.
      if (c.body.action === "once" && (ask.files || !returnsValues(ask.kind))) throw new ServiceError("invalid");
      const values = c.body.values.map(value => text(value, 64 * 1024)), files = askFiles(c.body.files, ask.files?.length ?? 0);
      await c.prompts.entryAskAnswer(prompt.id, values, c.body.action === "save" ? stored => c.vault.askSave(c.app!, ask, values, files, stored) : undefined);
      return { ok: true };
    } catch (error) {
      // The files of a refused answer were already uploaded: they go here, also when the vault locked and the window can no longer take them back.
      await c.vault.dropChunks(c.body.files).catch(() => undefined); throw error;
    }
  } },
  { method: "POST", path: "/v1/passkeys/create", access: "manage", keys: "displayName,exclude,rpId,rpName,userId,userName|request", handle: passkeyCreate },
  { method: "POST", path: "/v1/passkeys/get", access: "manage", keys: "allow,clientDataHash,rpId|request", handle: passkeyGet },
  { method: "POST", path: "/v1/passkeys/cancel", access: "manage", keys: "id", handle: c => { bridge(c); c.prompts.passkeyCancel(c.app!, c.body.id); return { ok: true }; } },
  { method: "GET", path: "/v1/passkeys/wait", access: "manage", keys: "", query: "id", handle: c => { bridge(c); return c.prompts.passkeyWait(c.app!, c.query.get("id"), undefined, c.signal); } },
  { method: "GET", path: "/v1/passkeys/cache", access: "manage", keys: "", handle: c => c.vault.passkeyCache() },
  { method: "POST", path: "/v1/passkeys/approve", access: "manage", keys: "choice,hwnd,id|choice,id,password", handle: c => {
    onlyApp(c); active(c);
    return approvePasskey(c, () => Object.hasOwn(c.body, "hwnd") ? c.hello.unlock(windowHandle(c.body.hwnd)) : c.vault.auth.unlock(text(c.body.password, 128)));
  } },
  { method: "GET", path: "/v1/keys", access: "granted", keys: "", handle: c => c.vault.keyList(c.app!) },
  { method: "POST", path: "/v1/keys/read", access: "granted", keys: "id", handle: readKey },
  { method: "POST", path: "/v1/keys/approve", access: "manage", keys: "id|id,password", handle: c => { active(c); return approveKey(c, asProof(c, Object.hasOwn(c.body, "password"), () => c.vault.auth.unlock(text(c.body.password, 128)))); } },
  { method: "POST", path: "/v1/keys/approve/hello", access: "manage", keys: "hwnd,id", handle: c => { active(c); const hwnd = windowHandle(c.body.hwnd); return approveKey(c, proven(c, () => c.hello.unlock(hwnd))); } },
  { method: "POST", path: "/v1/keys/pick", access: "granted", keys: "", handle: async c => { active(c); if (!keyReader(c.app!)) throw new ServiceError("forbidden", 403); c.vault.key(false); return c.prompts.pick(c.app!); } },
  { method: "POST", path: "/v1/keys/pick/cancel", access: "granted", keys: "id", handle: c => { c.prompts.pickCancel(c.app!, c.body.id); return { ok: true }; } },
  { method: "GET", path: "/v1/keys/pick/options", access: "manage", keys: "", query: "id", handle: async c => { onlyApp(c); const prompt = c.prompts.pickPending(c.query.get("id"), 404); return { app: { ...prompt.app }, keys: await c.vault.pickOptions(prompt.app.id) }; } },
  { method: "POST", path: "/v1/keys/pick/approve", access: "manage", keys: "entry,id,label|entry,id,label,password", handle: c => { onlyApp(c); active(c); return approvePick(c, asProof(c, Object.hasOwn(c.body, "password"), () => c.vault.auth.unlock(text(c.body.password, 128)))); } },
  { method: "POST", path: "/v1/keys/pick/approve/hello", access: "manage", keys: "entry,hwnd,id,label", handle: c => { onlyApp(c); active(c); const hwnd = windowHandle(c.body.hwnd); return approvePick(c, proven(c, () => c.hello.unlock(hwnd))); } },
  { method: "POST", path: "/v1/keys/revoke", access: "manage", keys: "app,entry", handle: async c => { const app = text(c.body.app, 40), entry = id(c.body.entry); if (!appIdPattern.test(app)) throw new ServiceError("invalid"); await c.vault.keyRevoke(c.app!, app, entry); await c.apps.revoke(app, `key:${entry.toLowerCase()}`); c.prompts.keyRevoked(app, entry); await c.advance.drop(app, entry); return { ok: true }; } },
  { method: "GET", path: "/v1/keys/usage", access: "manage", keys: "", handle: c => c.vault.keyUsage() },
  { method: "GET", path: "/v1/logins", access: "granted", keys: "", query: "origin", handle: c => c.vault.list(c.app!, text(c.query.get("origin"))) },
  { method: "GET", path: "/v1/logins/all", access: "granted", keys: "", handle: c => c.vault.summaries(c.app!) },
  { method: "GET", path: "/v1/logins/get", access: "granted", keys: "", query: "id", handle: c => c.vault.login(c.app!, c.query.get("id")) },
  { method: "POST", path: "/v1/chunks", access: "granted", keys: "data", handle: c => c.vault.putChunks(c.app!, c.body.data) },
  // The console reads an attachment only after the person's proof, as it reads a secret value; the read then goes through as the window's.
  { method: "POST", path: "/v1/chunks/get", access: "granted", keys: "entry,ids|entry,ids,proof", handle: async c => {
    await consoleProof(c);
    const app = c.app!.id === "vault-cli" ? { ...c.app!, id: "vault-app" } : c.app!, ids = c.body.ids;
    // One proof reads up to 256 chunks of one file, 64 at a time as the vault reads them.
    if (!Array.isArray(ids) || ids.length <= 64) return c.vault.getChunks(app, c.body.entry, ids);
    if (c.app!.id !== "vault-cli" || ids.length > 256) throw new ServiceError("invalid");
    const data: string[] = [];
    for (let at = 0; at < ids.length; at += 64) data.push(...(await c.vault.getChunks(app, c.body.entry, ids.slice(at, at + 64))).data);
    return { data };
  } },
  { method: "POST", path: "/v1/chunks/remove", access: "granted", keys: "ids", handle: c => c.vault.removeChunks(c.app!, c.body.ids) },
  { method: "GET", path: "/v1/entries", access: "granted", keys: "", handle: c => c.vault.list(c.app!) },
  { method: "GET", path: "/v1/entries/get", access: "granted", keys: "", query: "id|id,quiet", handle: c => { const quiet = c.query.get("quiet"); if (quiet !== null && quiet !== "1") throw new ServiceError("invalid"); return c.vault.get(c.app!, c.query.get("id"), quiet === "1" && c.app!.id === "vault-app"); } },
  { method: "POST", path: "/v1/entries/reveal", access: "manage", keys: "field,id|field,id,proof", handle: revealBody },
  { method: "POST", path: "/v1/entries", access: "granted", keys: "entry,expected|entry,expected,proof", handle: async c => {
    await consoleProof(c);
    // A share turned off through Edit takes its approval with it, so turning it on again asks the person again. Only the app that manages the vault changes a share.
    const before = await c.vault.sharedWith(c.app!, c.body.entry), result = await c.vault.save(c.app!, c.body.entry, c.body.expected);
    const after = new Set(manages(c.app!) ? await c.vault.sharedWith(c.app!, c.body.entry, false) : before), entry = (c.body.entry as { id: string }).id;
    for (const app of before) if (!after.has(app)) { await c.apps.revoke(app, `key:${entry.toLowerCase()}`); c.prompts.keyRevoked(app, entry); await c.advance.drop(app, entry); }
    return result;
  } },
  { method: "POST", path: "/v1/entries/remove", access: "granted", keys: "expected,id|expected,id,proof", handle: async c => { await consoleProof(c); return c.vault.remove(c.app!, c.body.id, c.body.expected); } },
  { method: "GET", path: "/v1/env", access: "granted", keys: "", query: "project", handle: c => { if (c.app!.id !== "nova") throw new ServiceError("not_found", 404); return c.vault.environment(c.app!, text(c.query.get("project"), 500)); } },
  { method: "POST", path: "/v1/runs", access: "run", keys: "commands,cwd,env,project", handle: c => { proposer(c); c.prompts.room(c.app!.id); const result = c.runs.submit(c.app!, c.body); c.prompts.announce(); return result; } },
  { method: "GET", path: "/v1/runs/get", access: "run", keys: "", query: "after,id", handle: c => { proposer(c); return c.runs.progress(c.app!, c.query.get("id"), c.query.get("after"), manages(c.app!)); } },
  { method: "GET", path: "/v1/runs", access: "manage", keys: "", handle: waiting },
  { method: "POST", path: "/v1/runs/approve", access: "manage", keys: "id|id,password", handle: c => { active(c); return approve(c, c.body.id, asProof(c, Object.hasOwn(c.body, "password"), () => c.vault.auth.unlock(text(c.body.password, 128)))); } },
  { method: "POST", path: "/v1/runs/approve/hello", access: "manage", keys: "hwnd,id", handle: c => { active(c); const hwnd = windowHandle(c.body.hwnd); return approve(c, c.body.id, proven(c, () => c.hello.unlock(hwnd))); } },
  { method: "POST", path: "/v1/runs/reject", access: "manage", keys: "id", handle: c => { c.runs.reject(c.body.id); return { ok: true }; } },
  { method: "POST", path: "/v1/import", access: "granted", keys: "format,text|format,proof,text", handle: async c => { if (!manages(c.app!) && !c.app!.permissions.includes("import")) throw new ServiceError("permission_required", 403); if (!(formats as string[]).includes(String(c.body.format))) throw new ServiceError("invalid"); const outcome = parseText(c.body.format as ImportFormat, text(c.body.text, 8 * 1024 * 1024)); if ("need" in outcome) throw new ServiceError("invalid"); await consoleProof(c); return c.vault.import(c.app!, outcome.parsed); } },
  { method: "POST", path: "/v1/import/preview", access: "manage", keys: "mapping,path,source", handle: c => c.vault.importer.preview(c.app!, text(c.body.path, 4096), c.body.source as ImportSource, mapping(c.body.mapping)) },
  { method: "POST", path: "/v1/import/detail", access: "manage", keys: "index,reveal,session", handle: c => c.vault.importer.detail(c.body.session, c.body.index, c.app!.id === "vault-cli" && !c.vault.consoleReadsSecrets && typeof c.body.reveal === "boolean" ? false : c.body.reveal) },
  { method: "POST", path: "/v1/import/commit", access: "manage", keys: "items,rest,session|items,proof,rest,session", handle: async c => { await consoleProof(c); return c.vault.importer.commit(c.app!, c.body.session, { rest: c.body.rest as ImportChoice, items: items(c.body.items) }); } },
  { method: "POST", path: "/v1/import/cancel", access: "manage", keys: "session", handle: c => c.vault.importer.cancel(c.body.session) },
  { method: "POST", path: "/v1/import/env", access: "manage", keys: "project,text|project,proof,text", handle: async c => { const parsed = dotenv(text(c.body.text, 4 * 1024 * 1024)); await consoleProof(c); return c.vault.importEnv(c.app!, text(c.body.project, 500), parsed.variables, parsed.skipped); } },
  { method: "POST", path: "/v1/export", access: "manage", keys: "password,proof", handle: exportBody },
  { method: "POST", path: "/v1/restore", access: "manage", keys: "backup,password|backup,password,proof", handle: async c => { await consoleProof(c); return c.vault.restore(c.app!, c.body.backup, text(c.body.password, 128)); } },
  { method: "POST", path: "/v1/export/file", access: "manage", keys: "password,path|password,path,proof", handle: exportFile },
  { method: "POST", path: "/v1/restore/file", access: "manage", keys: "password,path|password,path,proof", handle: async c => { await consoleProof(c); return c.vault.restoreFromFile(c.app!, text(c.body.path, 4096), text(c.body.password, 128)); } },
  { method: "GET", path: "/v1/apps", access: "manage", keys: "", handle: c => c.apps.list() },
  { method: "GET", path: "/v1/apps/self", access: "granted", keys: "", handle: c => { /* An app that waits for permission has no presence yet. */ if (c.app!.status === "granted") active(c); return c.apps.list().find(app => app.id === c.app!.id); } },
  { method: "POST", path: "/v1/apps/approve", access: "manage", keys: "hwnd,id|id|id,password", handle: async c => {
    onlyApp(c); active(c);
    return approvals.approveApp(c, c.body.id, asProof(c, Object.hasOwn(c.body, "hwnd") || Object.hasOwn(c.body, "password"), () => Object.hasOwn(c.body, "hwnd") ? c.hello.unlock(windowHandle(c.body.hwnd)) : c.vault.auth.unlock(text(c.body.password, 128))));
  } },
  { method: "POST", path: "/v1/apps/permissions/import", access: "granted", keys: "password|app,password|app,password,requestId|app,requestId", handle: c => { active(c); return permit(c, asProof(c, Object.hasOwn(c.body, "password"), () => c.vault.auth.unlock(text(c.body.password, 128)))); } },
  { method: "POST", path: "/v1/apps/permissions/import/hello", access: "granted", keys: "hwnd|app,hwnd|app,hwnd,requestId", handle: c => { active(c); const hwnd = windowHandle(c.body.hwnd); return permit(c, proven(c, () => c.hello.unlock(hwnd))); } },
  { method: "POST", path: "/v1/apps/permissions/import/request", access: "granted", keys: "", handle: c => { active(c); return c.prompts.permission(c.app!, manages(c.app!) || c.app!.permissions.includes("import")); } },
  { method: "GET", path: "/v1/settings", access: "manage", keys: "", handle: c => c.settings.get() },
  // The choices apply to the running service at once: the idle time to the key in memory, the last-app rule to the presences.
  // From the console, a longer time before Vault locks, or no lock when the last app closes, needs the person's proof; a shorter time and a stricter lock never do.
  { method: "PUT", path: "/v1/settings", access: "manage", keys: SETTINGS_KEYS, handle: changeSettings },
  // How long the confirmation of one computer of the sync lasts, this one included.
  { method: "PUT", path: "/v1/settings/computers", access: "manage", keys: "approveMinutes,id|approveMinutes,id,proof", handle: changeComputer },
  { method: "GET", path: "/v1/prompts", access: "manage", keys: "", query: "|wait", handle: c => {
    owner(c); const wait = c.query.get("wait");
    if (wait === null) return c.prompts.poll();
    if (wait !== "0") throw new ServiceError("invalid");
    return c.prompts.immediate();
  } },
  { method: "GET", path: "/v1/prompts/wait", access: "granted", keys: "", query: "id", handle: c => c.prompts.wait(c.app!, c.query.get("id"), undefined, c.signal) },
  { method: "POST", path: "/v1/prompts/unlock", access: "granted", keys: "|reason|reason,wants|wants", handle: c => { active(c); return c.prompts.unlock(c.app!, reason(c.body.reason), wants(c.body.wants)); } },
  { method: "POST", path: "/v1/prompts/approve-all", access: "manage", keys: "ids|hwnd,ids|ids,password", handle: approveAll },
  { method: "POST", path: "/v1/prompts/dismiss", access: "manage", keys: "id", handle: c => { owner(c); c.prompts.dismiss(c.body.id); return { ok: true }; } },
  // Phone approval: the app pairs phones and lists them; the poller and the approvals run in remote.ts.
  { method: "POST", path: "/v1/remote/pair/start", access: "manage", keys: "|proof", handle: async c => { owner(c); active(c); await consoleProof(c); return c.remote.pairStart(); } },
  { method: "GET", path: "/v1/remote/pair/wait", access: "manage", keys: "", query: "id", handle: c => { owner(c); active(c); return c.remote.pairWait(c.query.get("id")); } },
  { method: "POST", path: "/v1/remote/pair/cancel", access: "manage", keys: "id", handle: c => { owner(c); active(c); return c.remote.pairCancel(c.body.id); } },
  { method: "GET", path: "/v1/remote/phones", access: "manage", keys: "", handle: c => { owner(c); active(c); return c.remote.phones(); } },
  { method: "POST", path: "/v1/remote/phones/rename", access: "manage", keys: "id,name", handle: c => { owner(c); active(c); return c.remote.rename(c.body.id, c.body.name); } },
  { method: "POST", path: "/v1/remote/phones/remove", access: "manage", keys: "id", handle: c => { owner(c); active(c); return c.remote.remove(c.body.id); } },
  // Letting a phone unlock Vault takes the master password; taking it away takes nothing.
  { method: "POST", path: "/v1/remote/phones/unlock", access: "manage", keys: "id|id,password", handle: c => { owner(c); active(c); return Object.hasOwn(c.body, "password") ? c.remote.unlockOn(c.body.id, text(c.body.password, 128)) : c.remote.unlockOff(c.body.id); } },
  // Allowing an app gives it the person's vault: the console shows the person's proof first, so a program on this account cannot allow itself.
  { method: "POST", path: "/v1/apps/{id}/allow", access: "manage", keys: "|proof|proof,requestId", handle: async c => {
    // A console answering a card must still be answering that card after the person gives proof.
    if (Object.hasOwn(c.body, "requestId")) {
      if (c.prompts.accessPending(c.body.requestId).app.id !== c.id) throw new ServiceError("not_found", 404);
      return approvals.approveApp(c, c.body.requestId, () => consoleProof(c), true);
    }
    await consoleProof(c);
    if (c.app!.id === "vault-app" && (await c.vault.store.envelope()).state) c.vault.check(c.vault.memory.ticket());
    const app = await c.apps.setStatus(c.id!, "granted"); c.prompts.accessGranted(app.id); return app;
  } },
  { method: "POST", path: "/v1/apps/{id}/revoke", access: "manage", keys: "", handle: async c => { const app = await c.apps.setStatus(c.id!, "revoked"); c.prompts.accessRevoked(app.id); c.lifecycle.revoke(app.id); c.runs.drop(app.id); await c.advance.drop(app.id); return app; } },
];
export function validateRoutes(table: Route[]) {
  const seen = new Set();
  for (const route of table) { const key = `${route.method} ${route.path}`; if (!["public", "bootstrap", "granted", "manage", "run"].includes(route.access) || typeof route.keys !== "string" || seen.has(key)) throw new ServiceError("invalid_routes", 500); seen.add(key); }
}
export function validateInput(route: Route, body: unknown, query: URLSearchParams) {
  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body).sort().join() : undefined;
  if (!route.keys.split("|").includes(keys!)) throw new ServiceError("invalid"); object(body, keys!);
  if (!(route.query ?? "").split("|").includes([...query.keys()].sort().join())) throw new ServiceError("invalid");
}
