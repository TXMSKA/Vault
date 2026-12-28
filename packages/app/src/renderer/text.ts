/** Control, invisible and direction characters are shown as escapes, so a request cannot disguise what it says or runs. */
export const visible = (value: string) => value.replace(/[\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, char => {
  if (char === "\\") return "\\\\";
  const code = char.codePointAt(0)!.toString(16);
  return char.length === 1 ? `\\u${code.padStart(4, "0")}` : `\\u{${code}}`;
});
/**
 * A folder as it is shown: separators stay single so a path reads as it is typed. A path with a control, invisible or direction character is shown
 * entirely with visible()'s escapes (separators doubled), so an escape it shows cannot be mistaken for folder names.
 */
export const visiblePath = (path: string) => /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(path) ? visible(path) : path;
/**
 * The ways to show a long folder, longest first: the whole path, then the first folders cut one by one with "…" in their place, so the last folder is
 * always whole ("C:\Users\…\billing-api"), and at the end only "…" and the last folder.
 */
export function pathCuts(path: string): string[] {
  const sep = path.includes("\\") ? "\\" : "/", parts = path.split(sep), cuts = [path];
  if (parts.length < 3) return cuts;
  const last = parts[parts.length - 1] || parts[parts.length - 2];
  for (let keep = parts.length - 2; keep >= 1; keep--) cuts.push([...parts.slice(0, keep), "…", last].join(sep));
  cuts.push(["…", last].join(sep));
  return cuts;
}
/** A display of the argument list with unambiguous boundaries and escapes. */
export const commandLine = (argv: readonly string[]) => argv.map(arg => !arg || /[\s"'`$&|;<>()^%!*?]/.test(arg) ? `"${visible(arg).replace(/"/g, '\\"')}"` : visible(arg)).join(" ");
/** The recovery key in groups of four, three groups to a line. */
export function keyLines(recovery: string): string[] {
  const groups = recovery.toUpperCase().replace(/[^A-Z0-9]/g, "").match(/.{1,4}/g) ?? [], lines: string[] = [];
  for (let i = 0; i < groups.length; i += 3) lines.push(groups.slice(i, i + 3).join("-"));
  return lines;
}
/** The commands a request shows at first, and how many stay behind "+N more". */
export const COMMANDS_SHOWN = 3;
export function commandsShown<T>(commands: readonly T[], limit = COMMANDS_SHOWN): { shown: T[]; hidden: number } {
  const shown = commands.slice(0, limit);
  return { shown, hidden: commands.length - shown.length };
}
/** Whole minutes left, rounded up; 0 when the time is up. */
export const minutesLeft = (expiresAt: string, now: number) => Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 60000));
/** The time left as minutes and seconds ("10:00", "09:59"), rounded up to the second; "00:00" when it is up. */
export function clockLeft(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
/** A value with fewer characters than this may be shown as it is in command output, so saving one asks first. */
export const SHORT_VALUE = 8;
/** The names of the values the person typed that are under 8 characters, in the order of the rows. An empty value is not one. */
export const shortNames = (rows: readonly { name: string; value: string }[]) => rows.filter(row => row.value.length > 0 && Array.from(row.value).length < SHORT_VALUE).map(row => row.name);
/** The letter on a row's tile: the first character of the name, in capitals. */
export const initial = (title: string) => (Array.from(title.trim())[0] ?? "?").toLocaleUpperCase();
/** A one-time code in two halves, as it is easier to read and to type. */
export const codeGroups = (code: string) => code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
/** A version as the menu hints it: the label without its build ("1.2.0 beta (build 3)" is "1.2.0 beta"). */
export const withoutBuild = (label: string) => label.replace(/ \(build \d+\)$/, "");
/** The day a passkey was made, as "21 dic 2026" or "21 Dec 2026"; a date that cannot be read is nothing. */
export const dayOf = (iso: string, language: string) => { const day = new Date(iso); return Number.isNaN(day.getTime()) ? "" : day.toLocaleDateString(language === "es" ? "es" : "en-GB", { day: "numeric", month: "short", year: "numeric" }).replace(".", ""); };
