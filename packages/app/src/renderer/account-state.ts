import type { AccountView, LocalView } from "../shared/api.js";
import type { Dictionary } from "./i18n.ts";

function quantities(value: number, language: string) {
  const units = ["B", "KB", "MB", "GB", "TB", "PB", "EB"];
  const index = Math.max(0, units.findLastIndex((_, position) => value >= 1000 ** position));
  return {
    unit: units[index],
    format: (number: number) => (number / 1000 ** index).toLocaleString(language, {
      useGrouping: false, maximumFractionDigits: index === 0 ? 0 : 1,
    }),
  };
}

export function accountUsage(storage: AccountView["storage"], t: Dictionary, language: "en" | "es") {
  if (!storage || !Number.isFinite(storage.used) || storage.used < 0) {
    return { full: t.storageUnavailable, compact: t.storageUnknown, free: t.storageUnknown, percent: null, tone: "normal" };
  }
  const { used, pool } = storage;
  if (pool === 0) return { full: t.storageNone, compact: t.storageNoneShort, free: t.storageNone, percent: null, tone: "full" };
  if (pool === null || !Number.isFinite(pool) || pool < 0) {
    const { unit, format } = quantities(used, language);
    const text = t.storageUsed(`${format(used)} ${unit}`);
    return { full: text, compact: text, free: text, percent: null, tone: "normal" };
  }
  const { unit, format } = quantities(pool, language);
  const total = `${format(pool)} ${unit}`, available = format(Math.max(0, pool - used));
  const ratio = used / pool;
  return {
    full: t.storageFree(`${available} ${unit}`, total), compact: t.storageFreeOnly(`${available} ${unit}`), free: t.storageFreeOnly(`${available} ${unit}`),
    percent: Math.min(100, ratio * 100), tone: ratio >= 0.9 ? "full" : ratio > 0.75 ? "high" : "normal",
  };
}

export function localProblem(t: Dictionary, code: string): string {
  switch (code) {
    case "local_missing": case "local_offline": return t.localMissing;
    case "local_permission": return t.localPermission;
    case "local_changed": return t.localChanged;
    case "local_incomplete": return t.localIncomplete;
    case "local_cleanup": return t.localCleanup;
    case "local_different_vault": return t.localOtherVault;
    case "local_multiple": return t.localMultiple;
    case "local_empty": return t.localEmpty;
    case "local_unsupported_format": return t.localUnsupported;
    case "local_unsupported": return t.localUnsafe;
    case "local_inside_home": return t.localPrivate;
    case "local_too_long": return t.localLong;
    case "local_full": return t.localFull;
    case "local_locked": return t.localLocked;
    case "local_verify": return t.localVerify;
    case "local_unsafe": case "local_relative": case "local_invalid": case "local_system": return t.localUnsafe;
    default: return t.localReadFailed;
  }
}

export function currentLocalProblem(local: LocalView | undefined): string | undefined {
  if (local?.problem) return local.problem;
  switch (local?.state) {
    case "missing": return "local_missing";
    case "offline": return "local_offline";
    case "permission": return "local_permission";
    case "changed": return "local_changed";
    case "incomplete": return "local_incomplete";
    case "error": return "unavailable";
  }
}

export function cosmicProblem(t: Dictionary, code: string): string {
  switch (code) {
    case "sync_acceptance_required": return t.problemAcceptance;
    case "sync_plan_required": return t.problemPlan;
    case "sync_signin_required": return t.problemSignIn;
    case "sync_storage_full": return t.problemFull;
    case "sync_dataset_exists": return t.takenAlert;
    case "sync_resume_unverified": return t.resumeUnverified;
    case "sync_signin_failed": return t.signInFailed;
    case "sync_signin_timeout": return t.signInTimeout;
    case "quantum_url_required": return t.quantumMissing;
    case "rate_limited": case "limited": return t.limited;
    case "busy": return t.busy;
    default: return t.problemOther;
  }
}
