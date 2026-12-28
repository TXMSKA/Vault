import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VaultClientError } from "../../client/src/index.ts";
import { IDLE_CHOICES, LANGUAGES } from "../../client/src/settings.ts";
import type { HelloStatus, Settings } from "../../client/src/types.ts";
import { copy, windows } from "./copy.ts";
const list = (choices: readonly unknown[]) => choices.join(", ");
/** The words a person may use for a setting besides its stored name. */
const ALIASES: Record<string, string> = { idle: "idleMinutes", "idle-minutes": "idleMinutes", "last-app": "lockWithLastApp", language: "language", lang: "language" };
/** The language the person chose in Vault's settings, read before the service is asked anything so that even the help follows it; nothing when it follows the system. */
export function chosenLanguage(home: string): "en" | "es" | undefined {
  try { const value = (JSON.parse(readFileSync(join(home, "settings.json"), { encoding: "utf8" }).slice(0, 4096)) as { language?: unknown }).language; return value === "en" || value === "es" ? value : undefined; } catch { return undefined; }
}
/** One line per setting: its name, its value and what it does. Windows Hello is one more line where it can be used. */
export function settingLines(settings: Settings, hello?: HelloStatus): string[] {
  // The theme stays in stored settings for older versions; Vault shows only its dark theme, so it is not offered.
  const about: Record<Exclude<keyof Settings, "theme">, string> = {
    idleMinutes: copy(`minutes without use before Vault locks (${list(IDLE_CHOICES)}; also "idle")`, `minutos sin uso antes de que Vault se bloquee (${list(IDLE_CHOICES)}; también "idle")`),
    lockWithLastApp: copy("lock when the last app closes (true, false; also \"last-app\")", "bloquear al cerrarse la última app (true, false; también \"last-app\")"),
    language: windows ? copy(`language of the Vault app and of this command line (${list(LANGUAGES)})`, `idioma de la app de Vault y de esta línea de comandos (${list(LANGUAGES)})`) : copy(`language of this command line (${list(LANGUAGES)})`, `idioma de esta línea de comandos (${list(LANGUAGES)})`),
  };
  const lines = (Object.keys(about) as (keyof typeof about)[]).map(key => `${key} | ${settings[key]} | ${about[key]}`);
  if (hello?.available) lines.push(`hello | ${hello.enabled ? "on" : "off"} | ${copy("unlock with Windows Hello (on needs the master password, off needs the master password or Windows Hello)", "desbloquear con Windows Hello (activarlo pide la contraseña maestra, desactivarlo pide la contraseña maestra o Windows Hello)")}`);
  return lines;
}
/** The settings with one value changed, read from the words typed. The client refuses a value that is not listed. */
export function withSetting(current: Settings, name: string, value: string): Settings {
  const key = ALIASES[name] ?? name;
  if (!Object.hasOwn(current, key) || key === "theme") throw new VaultClientError("invalid");
  const typed = key === "idleMinutes" ? /^[0-9]{1,3}$/.test(value) ? Number(value) : NaN : key === "lockWithLastApp" ? ({ true: true, false: false } as Record<string, boolean>)[value] : value;
  return { ...current, [key]: typed } as Settings;
}
/** Whether a change makes Vault easier to reach without the person: a longer time before it locks, or no lock when the last app closes. Only these ask for the person's proof. */
export const weakens = (before: Settings, next: Settings) => next.idleMinutes > before.idleMinutes || before.lockWithLastApp && !next.lockWithLastApp;
