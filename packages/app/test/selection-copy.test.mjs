import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { protectSelectionCopy } from "../src/renderer/selection-copy.ts";
import { counts } from "./units.test.mjs";

// A copy of part of a revealed field goes through the protected path of the app, never through the browser's own clipboard.
const check = Object.fromEntries(["equal", "deepEqual"].map(name => [name, (...args) => { counts.checks++; return assert[name](...args); }]));
const secret = { id: "revealed" }, plain = { id: "plain" };
const selecting = (text, nodes) => ({ isCollapsed: text === "", toString: () => text, rangeCount: nodes.length, getRangeAt: i => ({ intersectsNode: node => node === nodes[i] }) });
const setup = (selection) => {
  const listeners = {}, sent = [], target = { addEventListener(type, fn) { listeners[type] = fn; }, removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; } };
  const root = { querySelectorAll: () => [secret] };
  const dispose = protectSelectionCopy(target, root, text => { sent.push(text); }, () => selection());
  const fire = () => { const event = { prevented: false, preventDefault() { this.prevented = true; } }; listeners.copy?.(event); return event; };
  return { sent, fire, dispose, listeners };
};
{
  const { sent, fire } = setup(() => selecting("part of the value", [secret]));
  const event = fire();
  check.equal(event.prevented, true, "the browser's own copy of a revealed field is stopped");
  check.deepEqual(sent, ["part of the value"], "the selected text goes through the protected path");
}
{
  const { sent, fire } = setup(() => selecting("a title", [plain]));
  check.equal(fire().prevented, false, "a selection with no revealed field is left to the browser");
  check.equal(sent.length, 0);
}
{
  const { sent, fire } = setup(() => selecting("", [secret]));
  check.equal(fire().prevented, false, "an empty selection copies nothing"); check.equal(sent.length, 0);
}
{
  const { sent, fire } = setup(() => selecting("two rows, one revealed", [plain, secret]));
  check.equal(fire().prevented, true, "a selection that reaches a revealed field is protected as a whole"); check.equal(sent.length, 1);
}
{
  const { listeners, dispose } = setup(() => null);
  check.equal(typeof listeners.copy, "function"); dispose(); check.equal(listeners.copy, undefined, "the listener goes with the entry pane");
}
