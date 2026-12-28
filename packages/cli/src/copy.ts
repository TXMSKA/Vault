/** The language the person chose in Vault's settings ("en" or "es"); nothing while it follows the system. */
let chosen: "en" | "es" | undefined;
export const useLanguage = (language: unknown) => { chosen = language === "en" || language === "es" ? language : undefined; };
/** Spanish when Vault's language setting says so; with the setting on "system", when the operating system's language is Spanish. */
export const spanish = () => chosen ? chosen === "es" : /^es(?:[-_.]|$)/i.test(process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale);
export const copy = (en: string, es: string) => spanish() ? es : en;
/** Windows Hello, the Vault app and Vault's SSH agent exist on Windows only, so no other system is offered one or told its name. */
export const windows = process.platform === "win32";
export const yes = (answer: string) => ["s", "si", "sí", "y", "yes"].includes(answer.trim().toLowerCase());
export const no = (answer: string) => ["n", "no"].includes(answer.trim().toLowerCase());
