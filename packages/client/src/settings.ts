import type { ConfirmMinutes, RequestMinutes, Settings, SettingsChange, Timing } from "./types.ts";
export const LANGUAGES = ["system", "en", "es"] as const;
export const THEMES = ["system", "dark", "light"] as const;
export const DEFAULT_SETTINGS: Settings = { idleMinutes: 5, lockWithLastApp: true, language: "system", theme: "system" };
/** A day: the longest a time can be, short of never. */
export const MAX_MINUTES = 1440;
const minutesFrom = (value: unknown, least: number): value is number => Number.isInteger(value) && (value as number) >= least && (value as number) <= MAX_MINUTES;
export const DEFAULT_TIMING: Timing = { approveMinutes: 15, phoneMinutes: "computer", requestMinutes: 15, allowMinutes: 480 };
/** 0 asks every time and null never asks. */
export const isConfirmMinutes = (value: unknown): value is ConfirmMinutes => value === null || minutesFrom(value, 0);
export const isPhoneMinutes = (value: unknown): value is Timing["phoneMinutes"] => value === "computer" || isConfirmMinutes(value);
export const isRequestMinutes = (value: unknown): value is RequestMinutes => minutesFrom(value, 1);
const timing: Record<keyof Timing, (value: unknown) => boolean> = { approveMinutes: isConfirmMinutes, phoneMinutes: isPhoneMinutes, requestMinutes: isRequestMinutes, allowMinutes: isRequestMinutes };
/** The four choices whole, plus any of the times, each in its range. */
export function isSettingsChange(value: unknown): value is SettingsChange {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const four: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) { if (Object.hasOwn(timing, key)) { if (!timing[key as keyof Timing](item)) return false; } else four[key] = item; }
  return isSettings(four);
}
/** Exactly the four keys, each with a value it takes; anything else is refused. */
export function isSettings(value: unknown): value is Settings {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const v = value as Record<string, unknown>;
  return Object.keys(v).sort().join() === "idleMinutes,language,lockWithLastApp,theme" && minutesFrom(v.idleMinutes, 1) && typeof v.lockWithLastApp === "boolean" && LANGUAGES.some(choice => choice === v.language) && THEMES.some(choice => choice === v.theme);
}
