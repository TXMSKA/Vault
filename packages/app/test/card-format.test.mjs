import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { SHAPES, cardNumber, codeOk, expiryOf, expiryOk, expiryTyped, holderTyped, luhn, numberOk, pinOk, reformat, siteOf } from "../src/renderer/card-format.ts";
import { counts } from "./units.test.mjs";

// The shapes of a card's fields and a Key's website: how each is written as it is typed, and which values are good.
const check = Object.fromEntries(["equal", "deepEqual"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
// Number: groups of four, American Express 4-6-5, every digit kept for validation.
for (const [typed, shown] of [["", ""], ["4", "4"], ["4111", "4111"], ["41111", "4111 1"], ["4111111111111111", "4111 1111 1111 1111"], ["4111-1111 1111x1111", "4111 1111 1111 1111"],
  ["378282246310005", "3782 822463 10005"], ["37828", "3782 8"], ["4".repeat(25), "4444 4444 4444 4444 4444 4444 4"], ["abc", ""]]) check.equal(cardNumber(typed), shown, `number ${typed}`);
for (const [value, good] of [["4111 1111 1111 1111", true], ["4111111111111111", true], ["378282246310005", true], ["4111 1111 1111 1112", false], ["1111111111111111", false],
  ["0000 0000 0000", true], ["4111", false], ["4".repeat(20), false], ["4111a111111111111", false], ["", false]]) check.equal(numberOk(value), good, `number ok ${value}`);
check.equal(luhn("79927398713"), true); check.equal(luhn("79927398710"), false);
// Expiry: the slash comes after the month, a month above 1 gets its 0, at most four digits.
for (const [typed, shown] of [["", ""], ["0", "0"], ["1", "1"], ["4", "04"], ["12", "12"], ["123", "12/3"], ["1229", "12/29"], ["12/29", "12/29"], ["122945", "12/29"], ["4/27", "04/27"], ["1111111", "11/11"]])
  check.equal(expiryTyped(typed), shown, `expiry ${typed}`);
for (const [stored, read] of [["12/29", "12/29"], ["12/2029", "12/29"], ["2029-12", "12/29"], ["1229", "12/29"], ["4/27", "04/27"], ["04 / 27", "04/27"], ["13/29", undefined], ["00/29", undefined], ["1111111", undefined], ["", undefined], ["soon", undefined]])
  check.equal(expiryOf(stored), read, `expiry of ${stored}`);
for (const [value, good] of [["01/30", true], ["12/00", true], ["13/30", false], ["00/30", false], ["1/30", false], ["12/2030", false]]) check.equal(expiryOk(value), good, `expiry ok ${value}`);
// Code and PIN: digits only, 3 or 4 for the code, 4 to 12 for the PIN.
for (const [value, good] of [["123", true], ["1234", true], ["12", false], ["12345", false], ["12a", false], ["", false]]) check.equal(codeOk(value), good, `code ${value}`);
for (const [value, good] of [["1234", true], ["123456789012", true], ["123", false], ["1234567890123", false], ["12 34", false]]) check.equal(pinOk(value), good, `pin ${value}`);
check.equal(SHAPES.securityCode.typed("1a2-3"), "123"); check.equal(SHAPES.pin.typed("12 34"), "1234");
// Cardholder: capital letters, accents and ñ kept.
check.equal(holderTyped("Arika Valay"), "ARIKA VALAY"); check.equal(holderTyped("josé peña"), "JOSÉ PEÑA"); check.equal(SHAPES.holder.saved("  ana ruiz "), "ANA RUIZ");
// What each shape saves: the number as digits, the expiry as MM/YY, nothing when the value is not good.
check.equal(SHAPES.number.saved("4111 1111 1111 1111"), "4111111111111111"); check.equal(SHAPES.number.saved("1111 1111"), undefined);
check.equal(SHAPES.expiry.saved("04/27"), "04/27"); check.equal(SHAPES.expiry.saved("11/11111"), undefined); check.equal(SHAPES.securityCode.saved("12345678"), undefined);
// Website: an address without its scheme gets https://; spaces, other schemes, sign-in parts and hosts without a dot are not good.
for (const [value, saved] of [["https://example.com", "https://example.com"], ["example.com", "https://example.com"], ["mail.example.com/login", "https://mail.example.com/login"], ["http://example.com", "http://example.com"],
  ["localhost:3000", "https://localhost:3000"], ["http://127.0.0.1:8080", "http://127.0.0.1:8080"], ["  example.com  ", "https://example.com"], ["example", undefined], ["exa mple.com", undefined],
  ["ftp://example.com", undefined], ["javascript:alert(1)", undefined], ["https://user:pw@example.com", undefined], ["", undefined], ["example.", undefined]]) check.equal(siteOf(value), saved, `site ${value}`);
// The caret stays after the same digit when a value is formatted.
const field = (value, caret) => ({ value, selectionStart: caret, setSelectionRange(at) { this.selectionStart = at; } });
const one = field("41111", 5); reformat(one, cardNumber); check.deepEqual([one.value, one.selectionStart], ["4111 1", 6]);
const two = field("4111 11111 1111", 7); reformat(two, cardNumber); check.deepEqual([two.value, two.selectionStart], ["4111 1111 1111 1", 7]);
const three = field("123", 3); reformat(three, expiryTyped); check.deepEqual([three.value, three.selectionStart], ["12/3", 4]);
const four = field("ana", 1); reformat(four, holderTyped); check.deepEqual([four.value, four.selectionStart], ["ANA", 1]);
// The next keystroke lands where the previous one actually left the caret.
for (const [format, keys, result] of [[expiryTyped, "427", "04/27"], [expiryTyped, "1229", "12/29"], [holderTyped, "weißa", "WEISSA"], [cardNumber, "37828224631", "3782 822463 1"]]) {
  const input = field("", 0);
  for (const key of keys) {
    const at = input.selectionStart;
    input.value = input.value.slice(0, at) + key + input.value.slice(at); input.selectionStart++;
    reformat(input, format); check.equal(input.selectionStart, input.value.length);
  }
  check.equal(input.value, result);
}
for (const value of ["12/2029", "2029-12", "1229"]) check.equal(expiryTyped(value), "12/29");
