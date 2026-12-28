/**
 * How the fields of a card and a Key's website are typed and checked in the form. Each shape formats the value as it is typed and says whether a
 * finished value is good; the form keeps the caret on the same digit or letter when a value is formatted.
 */
export const digitsOf = (value: string) => value.replace(/\D/g, "");
/** Keep all digits so an overlong paste fails validation. */
export function cardNumber(value: string): string {
  const digits = digitsOf(value);
  if (/^3[47]/.test(digits) && digits.length <= 15) return [digits.slice(0, 4), digits.slice(4, 10), digits.slice(10)].filter(Boolean).join(" ");
  return digits.match(/.{1,4}/g)?.join(" ") ?? "";
}
/** The Luhn check every payment card number passes. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) { let n = Number(digits[digits.length - 1 - i]); if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; }
  return sum % 10 === 0;
}
/** A card number is 12 to 19 digits, spaces or dashes between them, and passes the Luhn check. */
export const numberOk = (value: string) => /^[\d\s-]+$/.test(value) && digitsOf(value).length >= 12 && digitsOf(value).length <= 19 && luhn(digitsOf(value));
/** The expiry as it is typed: digits only, a month that starts above 1 gets its 0 ("4" is "04"), and a slash after the month. */
export function expiryTyped(value: string): string {
  const complete = expiryOf(value); if (complete) return complete;
  let digits = digitsOf(value).slice(0, 4);
  if (/^[2-9]/.test(digits)) digits = `0${digits}`.slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}
/** A stored expiry written another way ("12/2026", "2026-12", "1226", "4/27") as MM/YY; undefined when it cannot be read as a month and a year. */
export function expiryOf(value: string): string | undefined {
  const text = value.trim(), pad = (month: string) => month.padStart(2, "0");
  const found = /^(\d{1,2})\s*[/.-]\s*(\d{2}|\d{4})$/.exec(text) ?? /^(\d{2})(\d{2})$/.exec(text);
  const iso = /^(\d{4})\s*[/.-]\s*(\d{1,2})$/.exec(text);
  const [month, year] = found ? [pad(found[1]), found[2].slice(-2)] : iso ? [pad(iso[2]), iso[1].slice(-2)] : [];
  return month && year && expiryOk(`${month}/${year}`) ? `${month}/${year}` : undefined;
}
/** An expiry is a month from 01 to 12 and a two-digit year. */
export const expiryOk = (value: string) => /^(0[1-9]|1[0-2])\/\d{2}$/.test(value);
export const codeOk = (value: string) => /^\d{3,4}$/.test(value);
export const pinOk = (value: string) => /^\d{4,12}$/.test(value);
/** The cardholder as printed on the card: capital letters. */
export const holderTyped = (value: string) => value.toLocaleUpperCase();
/**
 * A website as it is kept: an address without its scheme gets https:// so it can be opened; undefined when it is not an http or https address with a
 * host (a dot in it, localhost, or an IP address) and no spaces or sign-in part.
 */
export function siteOf(value: string): string | undefined {
  const text = value.trim(); if (!text || /\s/.test(text)) return undefined;
  const full = /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:/]+:\d+(?:[/?#]|$)/.test(text) ? text : `https://${text}`;
  let url: URL; try { url = new URL(full); } catch { return undefined; }
  if (url.protocol !== "https:" && url.protocol !== "http:" || url.username || url.password) return undefined;
  const host = url.hostname;
  return host === "localhost" || host.startsWith("[") || /^[^.]+\.[^.]+/.test(host) && !host.endsWith(".") ? full : undefined;
}
export type Shape = {
  /** Formats the value as it is typed. */
  typed?(value: string): string;
  /** The value as it is saved, or undefined when it is not good. */
  saved(value: string): string | undefined;
  numeric?: boolean;
};
export const SHAPES: Record<string, Shape> = {
  holder: { typed: holderTyped, saved: value => holderTyped(value.trim()) },
  number: { typed: cardNumber, saved: value => numberOk(value) ? digitsOf(value) : undefined, numeric: true },
  expiry: { typed: expiryTyped, saved: value => expiryOf(value), numeric: true },
  securityCode: { typed: digitsOf, saved: value => codeOk(value.trim()) ? value.trim() : undefined, numeric: true },
  pin: { typed: digitsOf, saved: value => pinOk(value.trim()) ? value.trim() : undefined, numeric: true },
  website: { saved: siteOf },
};
/** The formatted prefix includes inserted digits, separators and capitals that expand to more than one letter. */
export function reformat(input: HTMLInputElement | HTMLTextAreaElement, typed: (value: string) => string) {
  const before = input.value, next = typed(before); if (next === before) return;
  const at = typed(before.slice(0, input.selectionStart ?? before.length)).length;
  input.value = next;
  try { input.setSelectionRange(at, at); } catch { /* not focused */ }
}
