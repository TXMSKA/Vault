import type { Language, Theme } from "../shared/api.js";
import type { Settings } from "vault-client";
/** "system" follows the operating system: the language of the locale (Spanish for any "es" locale, English otherwise). */
export const resolveLanguage = (setting: Settings["language"], locale: string): Language => setting === "system" ? /^es(?:[-_]|$)/i.test(locale) ? "es" : "en" : setting;
/** Vault has one theme, the dark one; a stored theme choice from an older version is kept in the settings but no longer read. */
export const THEME: Theme = "dark";
/** The window's own colours before the page paints, so a start never flashes white: the body and the title bar. */
export const BACKGROUND = { surface: "#161a20", chrome: "#111419" };
