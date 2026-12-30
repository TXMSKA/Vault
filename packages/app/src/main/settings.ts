import type { ConfirmMinutes, ExportProof, Settings, SettingsChange, SettingsView } from "vault-client";
/** The idle times the window lists, in its order. Any time in range is valid, one chosen in the console included. */
export const IDLE_MINUTES = [1, 5, 15, 30, 60, 240] as const;
export const LANGUAGES = ["system", "en", "es"] as const;
export const THEMES = ["system", "dark", "light"] as const;
export const DEFAULTS: Settings = { idleMinutes: 5, lockWithLastApp: true, language: "system", theme: "system" };
/** What the window knows of the settings: the four choices, and the times once the service answered. */
export type WindowSettings = Settings & Partial<Pick<SettingsView, "approveMinutes" | "phoneMinutes" | "requestMinutes" | "allowMinutes" | "computers">>;
/** The proof the window sends with a longer time. */
export type SettingsProof = { password?: string; hello?: true };
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const minutesFrom = (value: unknown, least: number): value is number => Number.isInteger(value) && (value as number) >= least && (value as number) <= 1440;
export const isConfirmMinutes = (value: unknown): value is ConfirmMinutes => value === null || minutesFrom(value, 0);
/** A proof the window may send: none, the password, or Windows Hello; never both. */
export const isSettingsProof = (value: Record<string, unknown>) => (value.password === undefined || typeof value.password === "string" && value.password.length > 0 && value.password.length <= 128)
  && (value.hello === undefined || value.hello === true && value.password === undefined);
/** The four keys of the settings and any of the times, each with a value it takes; the list of computers may travel along and is not read. */
export function isSettings(value: unknown): value is WindowSettings & SettingsProof {
  if (!plain(value) || !isSettingsProof(value)) return false;
  const { password: _password, hello: _hello, computers, approveMinutes, phoneMinutes, requestMinutes, allowMinutes, ...v } = value;
  return Object.keys(v).sort().join() === "idleMinutes,language,lockWithLastApp,theme" && minutesFrom(v.idleMinutes, 1) && typeof v.lockWithLastApp === "boolean"
    && LANGUAGES.some(item => item === v.language) && THEMES.some(item => item === v.theme) && (computers === undefined || Array.isArray(computers))
    && (approveMinutes === undefined || isConfirmMinutes(approveMinutes)) && (phoneMinutes === undefined || phoneMinutes === "computer" || isConfirmMinutes(phoneMinutes))
    && (requestMinutes === undefined || minutesFrom(requestMinutes, 1)) && (allowMinutes === undefined || minutesFrom(allowMinutes, 1));
}
/** The settings to send the service: a new object of the keys it takes, so nothing else the window put on its input goes along. */
export const toService = (value: WindowSettings): SettingsChange => ({
  idleMinutes: value.idleMinutes, lockWithLastApp: value.lockWithLastApp, language: value.language, theme: value.theme,
  ...value.approveMinutes === undefined ? {} : { approveMinutes: value.approveMinutes }, ...value.phoneMinutes === undefined ? {} : { phoneMinutes: value.phoneMinutes }, ...value.requestMinutes === undefined ? {} : { requestMinutes: value.requestMinutes }, ...value.allowMinutes === undefined ? {} : { allowMinutes: value.allowMinutes },
});
/** The proof as the service takes it; Windows Hello asks over the window named. */
export const toProof = (input: SettingsProof, handle: () => string): ExportProof | undefined => input.password !== undefined ? { masterPassword: input.password } : input.hello ? { hwnd: handle() } : undefined;
