import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VaultClientError } from "../../client/src/index.ts";
import { LANGUAGES, MAX_MINUTES } from "../../client/src/settings.ts";
import type { ConfirmMinutes, HelloStatus, Settings, SettingsView, Timing } from "../../client/src/types.ts";
import { copy, windows } from "./copy.ts";
const list = (choices: readonly unknown[]) => choices.join(", ");
/** A time as typed: minutes, or "15m" and "3h"; NaN for anything else. */
const minutesOf = (value: string) => { const typed = /^([0-9]{1,4})([mh]?)$/.exec(value); return typed ? Number(typed[1]) * (typed[2] === "h" ? 60 : 1) : NaN; };
const range = (least: number) => copy(`${least} to ${MAX_MINUTES}, or like 15m and 3h`, `${least} a ${MAX_MINUTES}, o como 15m y 3h`);
/** The words a person may use for a setting besides its stored name. */
const ALIASES: Record<string, string> = { idle: "idleMinutes", "idle-minutes": "idleMinutes", "last-app": "lockWithLastApp", language: "language", lang: "language" };
/** The language the person chose in Vault's settings, read before the service is asked anything so that even the help follows it; nothing when it follows the system. */
export function chosenLanguage(home: string): "en" | "es" | undefined {
  try { const value = (JSON.parse(readFileSync(join(home, "settings.json"), { encoding: "utf8" }).slice(0, 32768)) as { language?: unknown }).language; return value === "en" || value === "es" ? value : undefined; } catch { return undefined; }
}
/** One line per setting: its name, its value and what it does. Windows Hello is one more line where it can be used. */
export function settingLines(settings: SettingsView, hello?: HelloStatus, name = (value: string) => value, all?: { until: string | null }): string[] {
  // The theme stays in stored settings for older versions; Vault shows only its dark theme, so it is not offered.
  const about: Record<Exclude<keyof Settings, "theme">, string> = {
    idleMinutes: copy(`minutes without use before Vault locks (${range(1)}; also "idle")`, `minutos sin uso antes de que Vault se bloquee (${range(1)}; también "idle")`),
    lockWithLastApp: copy("lock when the last app closes (true, false; also \"last-app\")", "bloquear al cerrarse la última app (true, false; también \"last-app\")"),
    language: windows ? copy(`language of the Vault app and of this command line (${list(LANGUAGES)})`, `idioma de la app de Vault y de esta línea de comandos (${list(LANGUAGES)})`) : copy(`language of this command line (${list(LANGUAGES)})`, `idioma de esta línea de comandos (${list(LANGUAGES)})`),
  };
  const lines = (Object.keys(about) as (keyof typeof about)[]).map(key => `${key} | ${settings[key]} | ${about[key]}`);
  lines.push(`approve | ${settings.approveMinutes ?? "never"} | ${copy(`minutes one confirmation lasts on this device (${range(1)}; every, never)`, `minutos que dura una confirmación en este dispositivo (${range(1)}; every, never)`)}`);
  for (const computer of settings.computers.filter(row => !row.own)) lines.push(`approve ${name(computer.name)} | ${computer.approveMinutes ?? "never"} | ${copy("the same, for requests from that device", "lo mismo, para los pedidos de ese dispositivo")}`);
  lines.push(`approve phones | ${settings.phoneMinutes === "computer" ? "device" : settings.phoneMinutes ?? "never"} | ${copy("the same on a linked phone or tablet (device: the time of the device the request comes from)", "lo mismo en un celular o tablet vinculado (device: el tiempo del dispositivo de donde viene el pedido)")}`);
  lines.push(`requests | ${settings.requestMinutes} | ${copy(`minutes a request waits for its answer (${range(1)})`, `minutos que un pedido espera su respuesta (${range(1)})`)}`);
  lines.push(`allow | ${settings.allowMinutes} | ${copy(`minutes of "everything" that a request offers to approve in advance (${range(1)})`, `minutos de "todo" que un pedido ofrece aprobar por adelantado (${range(1)})`)}`);
  if (all) lines.push(`approve-all | ${all.until === null ? copy("until the device restarts", "hasta reiniciar el dispositivo") : new Date(all.until).toTimeString().slice(0, 5)} | ${copy('every request is approved without asking; "vault settings approve-all off" stops it', 'cada pedido se aprueba sin preguntar; "vault settings approve-all off" lo detiene')}`);
  if (hello?.available) lines.push(`hello | ${hello.enabled ? "on" : "off"} | ${copy("unlock with Windows Hello (on needs the master password, off needs the master password or Windows Hello)", "desbloquear con Windows Hello (activarlo pide la contraseña maestra, desactivarlo pide la contraseña maestra o Windows Hello)")}`);
  return lines;
}
/** The settings with one value changed, read from the words typed. The client refuses a value it does not take. */
export function withSetting(current: Settings, name: string, value: string): Settings {
  const key = ALIASES[name] ?? name;
  if (!Object.hasOwn(current, key) || key === "theme") throw new VaultClientError("invalid");
  const typed = key === "idleMinutes" ? minutesOf(value) : key === "lockWithLastApp" ? ({ true: true, false: false } as Record<string, boolean>)[value] : value;
  return { ...current, [key]: typed } as Settings;
}
/** The four choices a change is always sent with. */
export const choicesOf = ({ idleMinutes, lockWithLastApp, language, theme }: Settings): Settings => ({ idleMinutes, lockWithLastApp, language, theme });
/** The time typed: a time, "every", "never", or for phones "device". The client refuses one out of range. */
export function minutesTyped(value: string, phones = false): ConfirmMinutes | "computer" {
  if (value === "never" || value === "nunca") return null;
  if (phones && ["device", "dispositivo", "computer"].includes(value)) return "computer";
  if (value === "every") return 0;
  return minutesOf(value);
}
/** What "never" risks, said before the master password is asked for it. */
export const neverWarning = () => copy("Never ask for confirmation. Any request could then be approved without a password.", "Nunca pedir confirmación. Cualquier pedido se podrá aprobar sin contraseña.");
export type TimingKey = keyof Timing;
/** Whether a change makes Vault easier to reach without the person: a longer time before it locks, or no lock when the last app closes. Only these ask for the person's proof. */
export const weakens = (before: Settings, next: Settings) => next.idleMinutes > before.idleMinutes || before.lockWithLastApp && !next.lockWithLastApp;
