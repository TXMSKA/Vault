// How text that came from a computer is shown: the desktop's rule (packages/app/src/renderer/text.ts). Display only: the text the passkey signs never changes.

const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** Control, invisible and direction characters are shown as escapes, so a request cannot disguise what it says or runs. */
export const visible = (value) => String(value).replace(/[\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, (char) => {
  if (char === '\\') return '\\\\';
  const code = char.codePointAt(0).toString(16);
  return char.length === 1 ? `\\u${code.padStart(4, '0')}` : `\\u{${code}}`;
});
/** A text without such a character is shown as it is (a path keeps single separators); one with them is shown entirely with visible()'s escapes. */
export const shown = (value) => (HIDDEN.test(value) ? visible(value) : String(value));
/** A command for a row: the program's basename and the rest ("node.exe -e ..."), never the program's folder. */
export function cmdShort(command) {
  const c = String(command).trim();
  let prog, rest;
  if (c[0] === '"' || c[0] === "'") { const end = c.indexOf(c[0], 1); if (end < 0) { prog = c.slice(1); rest = ''; } else { prog = c.slice(1, end); rest = c.slice(end + 1); } }
  else { const m = /^\S+/.exec(c); prog = m ? m[0] : ''; rest = c.slice(prog.length); }
  return (prog.split(/[\\/]/).pop() || prog) + rest;
}
