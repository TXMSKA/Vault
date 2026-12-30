import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { SHAPES, accepts } from "../dist/main/validate.js";
import { en, es } from "../src/renderer/i18n.ts";
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
import { counts } from "./units.test.mjs";

const check = Object.fromEntries(["equal", "ok"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const good = "x".repeat(15), same = { current: "x", next: good, confirm: good };
// What the bridge lets through for the change of the master password: the current one, the new one of 15 to 128 characters and its copy, nothing else; the service checks every rule again.
check.ok(Object.hasOwn(SHAPES, "changePassword"));
check.equal(accepts("changePassword", same), true);
check.equal(accepts("changePassword", { current: "x".repeat(128), next: "y".repeat(128), confirm: "y".repeat(128) }), true);
for (const input of [{ ...same, next: "x".repeat(14) }, { ...same, next: "x".repeat(129) }, { ...same, current: "" }, { ...same, current: "x".repeat(129) }, { ...same, confirm: "" }, { ...same, extra: "x" }, { current: "x", next: good }, { ...same, current: 1 }, { ...same, next: "a\0b".padEnd(20, "x") }, null, "x", []])
  check.equal(accepts("changePassword", input), false, JSON.stringify(input).slice(0, 60));
// Both languages say every word of the dialog, and the two say different things.
for (const name of ["passwordChangeTitle", "passwordChangeAction", "passwordChangeDetail", "passwordChangeBody", "passwordCurrent", "passwordNew", "passwordNewRepeat", "passwordChangeSubmit", "passwordSame", "passwordChanged"]) {
  check.ok(typeof en[name] === "string" && en[name].length > 0 && typeof es[name] === "string" && es[name].length > 0, name); check.ok(en[name] !== es[name], name);
}
