import type { EraseAction, ErasePhase, ErasePreview, EraseResult } from "vault-client";
import type { EraseView } from "../shared/api.js";
import type { Dictionary } from "./i18n.ts";
import type { IconName } from "./icons.ts";
import { visible, visiblePath } from "./text.ts";

export type EraseRow = { glyph: IconName; label: string; value: string; full?: boolean };
export function eraseRows(t: Dictionary, facts: ErasePreview): EraseRow[] {
  const { entries, hello, apps, cosmic, local } = facts;
  const rows: EraseRow[] = [{ glyph: "database", label: t.eraseVault, value: entries === null ? t.eraseLocked : t.eraseEntries(entries) }];
  if (!local.isDefault) rows.push({ glyph: "folder", label: t.local, value: visiblePath(local.path), full: true });
  if (hello) rows.push({ glyph: "fingerprint", label: t.hello, value: t.eraseEnabled });
  if (apps.length) rows.push({ glyph: "layers", label: t.eraseApps, value: t.eraseAuthorized(apps.length) });
  if (cosmic.sync) rows.push({ glyph: "refreshCw", label: t.eraseSync, value: t.cloud });
  if (cosmic.signedIn) rows.push({ glyph: "userRound", label: t.eraseSession, value: visible(cosmic.email ?? ""), full: cosmic.email !== null });
  return rows;
}

export function eraseWordMatches(facts: ErasePreview | undefined, value: string, edited: boolean, now: number): boolean {
  return edited && facts !== undefined && now < facts.expiresAt && value === facts.word;
}

export function eraseKey(key: string, repeat: boolean): "cancel" | "ignore" | undefined {
  if (key === "Escape") return "cancel";
  if (key === "Enter" && repeat) return "ignore";
}

export function eraseActions(operation: EraseView | undefined, checking: boolean): EraseAction[] {
  if (checking || !operation || !("phase" in operation)) return [];
  const order: EraseAction[] = ["cancel", "skip", "erase_here", "retry"];
  return order.filter(action => operation.actions.some(offered => offered === action) && (action !== "cancel" || !operation.irreversible));
}

/** The rows of the progress: what the person saw in the confirmation, not every inner phase. Copies and Local appear only when there is something to do there. */
export function eraseSteps(t: Dictionary, operation: Extract<EraseView, { phase: ErasePhase }>) {
  const order: ErasePhase[] = ["prepared", "quiescing", "folder_check", "copies", "session", "sync", "hello", "apps", "local", "vault", "activity"];
  const { cosmic, folder } = operation.outcome ?? {}, current = order.indexOf(operation.phase);
  const rows: { label: string; phases: ErasePhase[]; hidden?: boolean }[] = [
    { label: t.eraseCopies, phases: ["copies"], hidden: cosmic === "not_requested" || cosmic === "left_behind" },
    { label: t.eraseSession, phases: ["session"] }, { label: t.eraseSync, phases: ["sync"] }, { label: t.hello, phases: ["hello"] }, { label: t.eraseApps, phases: ["apps"] },
    { label: t.local, phases: ["folder_check", "local"], hidden: folder === "default" || folder === "left_untouched" },
    { label: t.eraseVault, phases: ["vault", "activity"] },
  ];
  return rows.filter(row => !row.hidden || row.phases.includes(operation.phase)).map(({ label, phases }) => {
    const active = phases.includes(operation.phase);
    return {
      label, active,
      mark: active ? (operation.state === "blocked" ? "blocked" : operation.state === "approval" ? "waiting" : "running")
        : phases.every(phase => order.indexOf(phase) < current) ? "done" : "waiting",
    } as const;
  });
}

export function eraseEnd(t: Dictionary, result: EraseResult): string {
  const folder = result.folder === "left_untouched" ? t.eraseFolderKept : result.folder === "files_remain" ? t.eraseFilesRemain : "";
  const cloud = {
    pending: t.eraseCloudPending, left_behind: t.eraseCloudKept, this_device_only: t.eraseCloudLegacy,
    unconfirmed: t.eraseCloudUnknown, erased: "", empty: "", not_requested: "",
  }[result.cosmic];
  return [folder, cloud, result.signOut === "unconfirmed" ? t.eraseSignOutUnknown : ""].filter(Boolean).join(" ");
}
