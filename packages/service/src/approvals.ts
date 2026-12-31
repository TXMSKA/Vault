
import type { AppView } from "../../client/src/types.ts";
import { text, ServiceError } from "./errors.ts";
import type { Apps } from "./secrets.ts";
import type { Vault } from "./vault.ts";
import type { Prompts } from "./prompts.ts";
import type { Runs } from "./runs.ts";
/** What the approvals need: the same parts of the service whether the person answers on the computer (a route) or from a phone (remote.ts). */
export type Deps = { automatic?: boolean; temporary?: () => boolean; apps: Apps; vault: Vault; prompts: Prompts; runs: Runs };
/** The person's proof, given before the approval does its work. A phone approval has already verified its passkey assertion, so its proof is none. */
export type Proof = () => Promise<unknown>;
export const noProof: Proof = async () => undefined;
// The cores below are what each approve route does after its proof; a route passes its own proof, a phone passes none.
export async function approveSigning(c: Deps, id: unknown, proof: Proof) {
  const prompt = c.prompts.signingPending(id), ticket = c.vault.memory.ticket(); await proof(); c.vault.memory.get(ticket);
  const caller = prompt.app.name;
  await c.prompts.signingAnswer(prompt.id, signing => prompt.kind === "signcreate" ? c.vault.signingCreate(signing.name) : c.vault.signingSign(signing.name, signing.data!, signing.label!, caller));
  return { ok: true };
}
export async function approvePasskey(c: Deps, id: unknown, choiceValue: unknown, proof: Proof) {
  const prompt = c.prompts.passkeyPending(id), choice = text(choiceValue, 400), ask = prompt.passkey!;
  // A choice the card never offered is refused before any proof, and the card stays.
  if (prompt.kind === "passkeycreate" ? choice !== "new" && !ask.create!.targets.some(target => target.entry === choice) : !ask.get!.accounts.some(account => account.credentialId === choice)) throw new ServiceError("invalid");
  const ticket = c.vault.memory.ticket(); await proof(); c.vault.memory.get(ticket);
  await c.prompts.passkeyAnswer(prompt.id, ask => {
    if (prompt.kind === "passkeycreate") {
      if (choice !== "new" && !ask.create!.targets.some(target => target.entry === choice)) throw new ServiceError("invalid");
      return c.vault.passkeyCreate({ rpId: ask.rpId, rpName: ask.rpName, userId: ask.create!.userId, userName: ask.userName, displayName: ask.create!.displayName }, choice);
    }
    if (!ask.get!.accounts.some(account => account.credentialId === choice)) throw new ServiceError("invalid");
    return c.vault.passkeyAssert(ask.rpId, choice, Buffer.from(ask.get!.clientDataHash, "base64"));
  });
  return { ok: true };
}
export async function approveRun(c: Deps, app: AppView, batchId: unknown, proof: Proof) {
  const batch = c.runs.pending(batchId), ticket = c.vault.memory.ticket(); await proof();
  let values: Record<string, string>;
  try { values = await c.vault.environment(app, batch.project); }
  catch (error) { if (!c.automatic && error instanceof ServiceError && ["not_found", "conflict"].includes(error.code)) c.runs.fail(batch.id, error.code); throw error; }
  c.vault.memory.get(ticket);
  // The grant can end while the environment is being read. Leave the request for the person.
  if (c.temporary && !c.temporary()) throw new ServiceError("not_pending", 409);
  c.runs.start(batch.id, values); return { ok: true };
}
export async function approveKey(c: Deps, id: unknown, proof: Proof) {
  const prompt = c.prompts.keyPending(id), ticket = c.vault.memory.ticket(); await proof(); c.prompts.keyPending(prompt.id);
  const app = c.apps.list().find(app => app.id === prompt.app.id); if (!app || app.status !== "granted") throw new ServiceError("not_found", 404);
  const { entry, label } = prompt.key!;
  try { await c.vault.keyApproval(app, entry, label); }
  catch (error) { if (error instanceof ServiceError && error.code === "not_pending") c.prompts.keyRevoked(app.id, entry); throw error; }
  c.vault.memory.get(ticket); c.prompts.keyPending(prompt.id);
  // A permission the app already held (a pick may have granted it) is never taken back by this approval.
  const permission = `key:${entry.toLowerCase()}` as const, had = c.apps.list().find(row => row.id === app.id)?.permissions.includes(permission) ?? false; await c.apps.grant(app.id, permission, c.temporary);
  try { c.prompts.keyGranted(prompt.id); } catch (error) { if (!had) await c.apps.revoke(app.id, permission); throw error; } return { ok: true };
}
export async function approveSsh(c: Deps, id: unknown, proof: Proof) {
  const prompt = c.prompts.sshPending(id), shut = prompt.key!.entry === "";
  // A password or Hello opens the vault on the way, so the key is looked at after it. A phone's approval opens nothing: it needs the vault open.
  const ticket = c.vault.memory.ticket(); await proof();
  try { c.vault.check(ticket); } catch { throw new ServiceError("locked", 423); }
  if (!shut) c.prompts.sshPending(prompt.id);
  c.prompts.sshGranted(prompt.id); return { ok: true };
}
/** Allows an app never allowed, from its card. */
export async function approveApp(c: Deps, id: unknown, proof: Proof, privateProof = false) {
  const prompt = c.prompts.accessPending(id), ticket = c.vault.memory.ticket(); await proof();
  // The console proves the password in separate memory, so it may leave Vault locked.
  if (privateProof) { if (!c.vault.memory.current(ticket)) throw new ServiceError("locked", 423); }
  else try { c.vault.check(ticket); } catch { throw new ServiceError("locked", 423); }
  return c.prompts.grantAccess(prompt.id, appId => c.apps.setStatus(appId, "granted", true));
}
/**
 * The key the person already allowed on the unlock card: the next read of that name, once. It is approved only when exactly one of the entries that list the app
 * carries the name and it is the one being read; otherwise the read's own card follows.
 */
export async function approveWanted(c: Deps, app: AppView, entryId: string, promptId: unknown) {
  const keys = await c.vault.keyList(app), asked = keys.find(key => key.id.toLowerCase() === entryId.toLowerCase());
  if (!asked || !c.prompts.takeWanted(app.id, asked.label) || keys.filter(key => key.label === asked.label).length !== 1) return false;
  await approveKey(c, promptId, noProof); return true;
}
/** What a phone's verified answer approves: the same core as the approve route of that kind, with no proof of its own. `app` is the desktop app, which a run is read as. */
export async function approveAs(c: Deps, kind: string, id: string, app: AppView | undefined, choice?: string) {
  switch (kind) {
    case "run": if (!app) throw new ServiceError("not_found", 404); return approveRun(c, app, id, noProof);
    case "ssh": return approveSsh(c, id, noProof);
    case "key": return approveKey(c, id, noProof);
    case "permission": { const prompt = c.prompts.asked.get(id.toLowerCase()); if (!prompt) throw new ServiceError("not_found", 404); return grantImport(c, prompt.app.id, id, noProof); }
    case "app": return approveApp(c, id, noProof);
    case "signcreate": case "sign": return approveSigning(c, id, noProof);
    case "passkeycreate": case "passkeyget": return approvePasskey(c, id, choice, noProof);
    default: throw new ServiceError("invalid");
  }
}
/** The import permission for `target`, after the proof; with a `requestId` the permission prompt that asked for it is the one answered. */
export async function grantImport(c: Deps, target: string, requestId: string | undefined, proof: Proof) {
  const ticket = c.vault.memory.ticket(); await proof(); c.vault.memory.get(ticket);
  const grant = async () => { const app = await c.apps.grant(target, "import", c.temporary); c.prompts.granted(target); return app; };
  return requestId === undefined ? grant() : c.prompts.grantPermission(requestId, target, grant);
}
/** The most requests one "Approve all" answers. */
export const BATCH_MAX = 50;
/** What a batch can answer with one proof: runs, key reads, the import permission, a new app, SSH signatures that name a key, and signing. Passkeys, picks, typed secrets and unlock cards need their own choice or typing and are never part of a batch. */
export type BatchKind = "run" | "key" | "permission" | "ssh" | "signing" | "app";
export type BatchResult = { id: string; ok: true } | { id: string; ok: false; code: string };
export type BatchOptions = {
  /** The caller. A run is read as this app; New apps, SSH and signing are answered only by the desktop app (`desk`). */
  app: AppView; desk: boolean;
  /** The one proof of the batch. */
  proof: Proof;
  /** One line per card, as its own route writes it. `last` ends the request's audit. */
  audit?(kind: BatchKind, outcome: string, last: boolean): void;
};
const failureCode = (error: unknown) => error instanceof ServiceError ? error.code : error instanceof Error && error.message === "locked" ? "locked" : typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "failed";
/** What a waiting request is to a batch: its kind, or the code that says why it cannot be part of one. */
export function batchKind(c: Deps, value: string, desk: boolean): { kind: BatchKind } | { code: string } {
  if (c.runs.list().some(run => run.id === value && run.status === "pending")) return { kind: "run" };
  const row = c.prompts.asked.get(value);
  if (!row) return { code: "not_found" };
  if (row.state === "expired") return { code: "expired" };
  if (row.state !== "pending") return { code: "not_pending" };
  if (row.kind === "key") return { kind: "key" };
  if (row.kind === "app") return desk ? { kind: "app" } : { code: "forbidden" };
  if (row.kind === "permission") return { kind: "permission" };
  if (row.kind === "ssh" && row.key!.entry !== "") return desk ? { kind: "ssh" } : { code: "forbidden" };
  if (row.kind === "sign" || row.kind === "signcreate") return desk ? { kind: "signing" } : { code: "forbidden" };
  return { code: "invalid" };
}
/**
 * Answers several waiting requests with one proof. The proof is asked once, by the first card that reaches it; a proof that fails ends the batch with that error and
 * nothing is approved. After it every card is approved in order by the core of its own route, and a card that fails (expired, answered elsewhere, a key that changed)
 * is reported on its own while the rest go through. Requests that cannot be part of a batch come back refused, without a proof for them.
 */
export async function approveBatch(c: Deps, value: unknown, options: BatchOptions): Promise<{ results: BatchResult[] }> {
  if (!Array.isArray(value) || value.length < 1 || value.length > BATCH_MAX) throw new ServiceError("invalid");
  const ids = value.map(item => { if (typeof item !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item)) throw new ServiceError("invalid"); return item.toLowerCase(); });
  if (new Set(ids).size !== ids.length) throw new ServiceError("invalid");
  c.prompts.pending(true);
  const planned = ids.map(id => ({ id, ...batchKind(c, id, options.desk) }));
  const last = planned.map(item => "kind" in item).lastIndexOf(true);
  let proved = false, proofError: unknown;
  const proof: Proof = async () => { if (proved) return; try { await options.proof(); proved = true; } catch (error) { proofError = error; throw error; } };
  const results: BatchResult[] = [];
  for (const [index, item] of planned.entries()) {
    if (!("kind" in item)) { results.push({ id: item.id, ok: false, code: item.code }); continue; }
    try {
      switch (item.kind) {
        case "run": await approveRun(c, options.app, item.id, proof); break;
        case "key": await approveKey(c, item.id, proof); break;
        case "ssh": await approveSsh(c, item.id, proof); break;
        case "signing": await approveSigning(c, item.id, proof); break;
        case "app": await approveApp(c, item.id, proof); break;
        case "permission": { const prompt = c.prompts.asked.get(item.id); if (!prompt) throw new ServiceError("not_found", 404); await grantImport(c, prompt.app.id, item.id, proof); break; }
      }
      results.push({ id: item.id, ok: true });
    } catch (error) {
      // The proof itself failed: nothing was approved, and it is not asked again for the next card.
      if (proofError !== undefined) throw proofError;
      results.push({ id: item.id, ok: false, code: failureCode(error) });
    }
    // The line of a card is written after its outcome is known; a line that cannot be written is for the caller to answer (it locks the vault).
    const outcome = results.at(-1)!; options.audit?.(item.kind, outcome.ok ? "allowed" : outcome.code, index === last);
  }
  return { results };
}
