import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { copyTarget } from "../src/renderer/copy-target.ts";
import { counts } from "./units.test.mjs";

// A row copies at the click itself, with no wait; the second click of a double-click does not copy again, and a selection is left alone.
const check = Object.fromEntries(["equal", "deepEqual"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
class Button {}
let selection = null;
globalThis.HTMLButtonElement = Button;
globalThis.window = { getSelection: () => selection };
const makeRow = () => {
  const listeners = {}, attrs = {}, row = {
    classList: { add() {} }, setAttribute(name, value) { attrs[name] = value; }, addEventListener(type, fn) { listeners[type] = fn; }, title: "",
    isConnected: true, contains: node => node === row, fire: (type, event) => listeners[type]?.({ target: row, button: 0, composedPath: () => [row], preventDefault() {}, ...event }),
  };
  return row;
};
const setup = () => { const row = makeRow(), runs = []; copyTarget(row, "Copy Username", () => { runs.push(1); }); return { row, runs }; };
const over = row => ({ isCollapsed: false, anchorNode: {}, rangeCount: 1, getRangeAt: () => ({ intersectsNode: node => node === row }) });
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1 }); check.equal(runs.length, 1, "a click copies at once");
  row.fire("click", { detail: 2 }); row.fire("click", { detail: 3 }); check.equal(runs.length, 1, "the rest of a double or triple click does not copy again");
  row.fire("click", { detail: 1 }); check.equal(runs.length, 2, "a later click copies again");
}
{
  const { row, runs } = setup();
  selection = over(row); row.fire("click", { detail: 1 }); selection = null;
  check.equal(runs.length, 0, "a click that ends a selection over the row copies nothing");
}
{
  const { row, runs } = setup();
  selection = over({}); row.fire("click", { detail: 1 }); selection = null;
  check.equal(runs.length, 1, "a selection elsewhere does not stop the copy");
}
{
  const { row, runs } = setup();
  row.fire("keydown", { key: "Enter" }); check.equal(runs.length, 1, "Enter copies at once");
  row.fire("keydown", { key: " " }); check.equal(runs.length, 2, "Space copies at once");
  row.fire("keydown", { key: "Enter", target: {} }); row.fire("keydown", { key: "a" }); check.equal(runs.length, 2, "a key on a button inside the row, or another key, copies nothing");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1, composedPath: () => [new Button(), row] }); check.equal(runs.length, 0, "a click on a button inside the row is the button's own");
  row.fire("click", { detail: 2 }); check.equal(runs.length, 1, "a higher browser click count can start a row click after an inner button");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1 }); row.fire("click", { detail: 1, target: {} }); check.equal(runs.length, 2, "two rapid independent clicks each copy");
}
