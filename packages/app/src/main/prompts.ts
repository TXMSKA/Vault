import type { PickOption, Prompt, RunSummary } from "vault-client";
import type { PromptView } from "../shared/api.js";
const first = (prompts: readonly Prompt[]) => [...prompts].sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
/**
 * What the window shows of the prompts that wait: the oldest one it can answer now, and the ones it has not seen before.
 * Before the vault exists there is nothing to unlock, approve or allow, so no prompt is shown (the window still comes forward for it).
 * An unlock prompt is not shown once the vault is open.
 */
export function route(prompts: readonly Prompt[], seen: ReadonlySet<string>, status: { created: boolean; unlocked: boolean }): { shown: Prompt | undefined; fresh: string[] } {
  const ordered = first(prompts), fresh = ordered.filter(prompt => !seen.has(prompt.id)).map(prompt => prompt.id);
  if (!status.created) return { shown: undefined, fresh };
  return { shown: ordered.find(prompt => prompt.kind !== "unlock" || !status.unlocked), fresh };
}
const clip = (value: string, max: number) => value.length > max ? value.slice(0, max) : value;
/** The prompt as the window gets it: capped text and, for a run, what only the run list knows (names too short to hide, and a project that is missing or not unique). */
export const PICK_MAX = 5000;
export function toView(prompt: Prompt, run?: Pick<RunSummary, "short" | "problem">, options?: readonly PickOption[]): PromptView {
  const app = { id: clip(prompt.app.id, 40), name: clip(prompt.app.name, 120) }, expiresAt = prompt.expiresAt;
  // A key read that waits as an unlock names what it wants next, when the service says it.
  const wants = prompt.kind === "unlock" ? (prompt.summary as { wants?: { name?: unknown } }).wants?.name : undefined;
  if (prompt.kind === "unlock") return { id: prompt.id, kind: "unlock", app, reason: prompt.summary.reason === null ? null : clip(prompt.summary.reason, 120), ...typeof wants === "string" ? { wants: clip(wants, 120) } : {}, expiresAt };
  if (prompt.kind === "permission") return { id: prompt.id, kind: "permission", app, permission: "import", expiresAt };
  if (prompt.kind === "app") return { id: prompt.id, kind: "app", app, reads: prompt.summary.reads, expiresAt };
  if (prompt.kind === "key" || prompt.kind === "ssh") return { id: prompt.id, kind: prompt.kind, app, entry: prompt.summary.entry, label: clip(prompt.summary.label, 500), expiresAt };
  if (prompt.kind === "signcreate") return { id: prompt.id, kind: "signcreate", app, name: clip(prompt.summary.name, 80), expiresAt };
  if (prompt.kind === "sign") return { id: prompt.id, kind: "sign", app, name: clip(prompt.summary.name, 80), label: clip(prompt.summary.label, 200), digest: /^[0-9a-f]{64}$/.test(prompt.summary.digest) ? prompt.summary.digest : "", expiresAt };
  if (prompt.kind === "passkeycreate") return { id: prompt.id, kind: "passkeycreate", app, site: clip(prompt.summary.rpId, 253), user: clip(prompt.summary.userName, 200), expiresAt,
    targets: prompt.summary.targets.slice(0, 200).map(target => ({ entry: target.entry, title: clip(target.title, 200), user: clip(target.username, 200), replaces: target.replaces === true })) };
  if (prompt.kind === "passkeyget") return { id: prompt.id, kind: "passkeyget", app, site: clip(prompt.summary.rpId, 253), expiresAt,
    accounts: prompt.summary.accounts.slice(0, 200).map(account => ({ id: account.credentialId, user: clip(account.userName || account.displayName, 200), title: clip(account.title, 200) })) };
  if (prompt.kind === "entryask") return { id: prompt.id, kind: "entryask", app, secret: prompt.summary.kind, name: clip(prompt.summary.name, 100), note: clip(prompt.summary.note, 300), fields: prompt.summary.fields.slice(0, 32).map(label => clip(label, 100)), ...prompt.summary.files ? { files: prompt.summary.files.slice(0, 32).map(label => clip(label, 100)) } : {}, exists: prompt.summary.exists === true, expiresAt };
  if (prompt.kind === "pick") return { id: prompt.id, kind: "pick", app, options: options ? options.slice(0, PICK_MAX).map(option => ({
    id: option.id, label: clip(option.label, 500), allowed: option.allowed === true,
    ...option.detail ? { detail: clip(option.detail, 500) } : option.kind ? { kind: option.kind } : {},
  })) : null, expiresAt };
  return {
    id: prompt.id, kind: "run", app, project: clip(prompt.summary.project, 500), cwd: clip(prompt.summary.cwd, 4096), expiresAt,
    commands: prompt.summary.commands.slice(0, 10).map(argv => argv.slice(0, 64).map(arg => clip(arg, 8192))),
    short: run?.short ? run.short.slice(0, 100).map(name => clip(name, 256)) : null, problem: run?.problem ?? null,
  };
}
