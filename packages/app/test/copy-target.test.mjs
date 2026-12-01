import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { copyTarget, DOUBLE_CLICK_MS } from "../src/renderer/copy-target.ts";
import { counts } from "./units.test.mjs";

// A row copies on a single click only: the copy waits out the double-click window, so a double-click that selects a word copies nothing.
const check = Object.fromEntries(["equal", "deepEqual"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const wait = ms => new Promise(done => setTimeout(done, ms));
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
const setup = (delay = DOUBLE_CLICK_MS) => { const row = makeRow(), runs = []; copyTarget(row, "Copy Username", () => { runs.push(Date.now()); }, () => delay); return { row, runs }; };
selection = null;
{
  const { row, runs } = setup(10);
  row.fire("click", { detail: 1 });
  row.isConnected = false;
  await wait(50);
  check.equal(runs.length === 0, true, "a closed entry cannot copy from a pending click");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1 }); check.equal(runs.length, 0, "a click waits for the double-click window");
  await wait(DOUBLE_CLICK_MS + 80); check.equal(runs.length, 1, "a single click copies once after the window");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1 }); await wait(60); row.fire("click", { detail: 2 }); await wait(DOUBLE_CLICK_MS + 80);
  check.equal(runs.length, 0, "a double-click copies nothing");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1 }); selection = { isCollapsed: false, anchorNode: row, rangeCount: 1, getRangeAt: () => ({ intersectsNode: node => node === row }) }; await wait(DOUBLE_CLICK_MS + 80); selection = null;
  check.equal(runs.length, 0, "a selection made inside the row cancels the copy");
}
{
  const { row, runs } = setup();
  row.fire("keydown", { key: "Enter", target: row }); check.equal(runs.length, 1, "Enter copies at once");
  row.fire("keydown", { key: " ", target: row }); check.equal(runs.length, 2, "Space copies at once");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1 });
  row.fire("keydown", { key: "Enter" }); check.equal(runs.length, 1, "Enter copies at once during a pending click");
  await wait(DOUBLE_CLICK_MS + 80); check.equal(runs.length, 1, "the pending click does not copy again after Enter");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1, composedPath: () => [new Button(), row] }); await wait(DOUBLE_CLICK_MS + 80);
  check.equal(runs.length, 0, "a click on a button inside the row is the button's own");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1 }); row.fire("click", { detail: 1, target: {} }); await wait(DOUBLE_CLICK_MS + 80);
  check.equal(runs.length, 2, "two rapid independent clicks each copy");
}
{
  const { row, runs } = setup();
  row.fire("click", { detail: 1, composedPath: () => [new Button(), row] });
  row.fire("click", { detail: 2 }); await wait(DOUBLE_CLICK_MS + 80);
  check.equal(runs.length, 1, "a higher browser click count can start a row click after an inner button");
}
{
  const { row, runs } = setup(900);
  row.fire("click", { detail: 1 }); await wait(600);
  row.fire("mousedown", { detail: 2 }); await wait(380); row.fire("click", { detail: 2 });
  check.equal(runs.length, 0, "the second press cancels a double-click within the system interval even if its release comes later");
}
{
  const { row, runs } = setup();
  selection = { isCollapsed: false, anchorNode: {}, rangeCount: 1, getRangeAt: () => ({ intersectsNode: node => node === row }) };
  row.fire("click", { detail: 1 }); await wait(DOUBLE_CLICK_MS + 80); selection = null;
  check.equal(runs.length, 0, "a selection that enters the row from outside never copies");
}
