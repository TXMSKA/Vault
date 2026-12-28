/** The locked screen's dial: its rings and marks, what typing, a refusal and the opening do to them, and that nothing is left running or kept. */
import "../../../test/guard.mjs";
import assert from "node:assert/strict";

export const counts = { checks: 0 };
const check = new Proxy(assert, { get: (target, name) => (...args) => { counts.checks++; return target[name](...args); } });

class Element {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.style = {}; this.parentElement = null; const classes = new Set(); this.classList = { add: (...n) => n.forEach(x => classes.add(x)), remove: (...n) => n.forEach(x => classes.delete(x)), contains: n => classes.has(n), toggle: (n, on = !classes.has(n)) => { if (on) classes.add(n); else classes.delete(n); } }; }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === "class") this.classList.add(...String(value).split(/\s+/).filter(Boolean)); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  append(...children) { for (const child of children) { if (child instanceof Element) child.parentElement = this; this.children.push(child); } }
  get firstElementChild() { return this.children[0] ?? null; }
  all() { return this.children.flatMap(child => child instanceof Element ? [child, ...child.all()] : []); }
}
const prior = Object.fromEntries(["document", "Element", "addEventListener", "removeEventListener", "setTimeout", "clearTimeout", "setInterval", "requestAnimationFrame", "matchMedia"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const plays = [], timers = new Map(), listeners = new Map(); let ids = 0, reduced = false, scheduled = 0;
const animated = function (frames, options) { const play = { node: this, frames, options, cancelled: false, cancel() { this.cancelled = true; } }; plays.push(play); return play; };
Object.assign(globalThis, {
  document: { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) }, Element,
  addEventListener: (name, run) => listeners.set(name, run), removeEventListener: name => listeners.delete(name),
  setTimeout: (run, ms) => { timers.set(++ids, { run, ms }); return ids; }, clearTimeout: id => timers.delete(id),
  setInterval: () => { scheduled++; }, requestAnimationFrame: () => { scheduled++; }, matchMedia: () => ({ matches: reduced }),
});
let stage = "load";
try {
  const { createDial, openDial, relock, REST, OPENING_MS } = await import("../src/renderer/dial.ts");
  const mount = () => { const view = new Element("div"), host = new Element("main"), dial = createDial(); view.append(...dial.nodes); host.append(view); const [art] = dial.nodes; return { dial, view, host, art, rings: art.all().filter(node => node.classList.contains("ring")) }; };
  const ticks = ring => ring.children.filter(node => node.classList.contains("tick"));
  const angle = ring => Number(/rotate\((-?[\d.]+)deg\)/.exec(ring.style.transform)[1]);
  const lit = ring => ticks(ring).filter(node => node.classList.contains("lit")).length;
  const pause = () => { for (const [id, timer] of [...timers]) { timers.delete(id); timer.run(); } };

  stage = "where the page has no animations: colours only";
  { const { dial, view, rings } = mount();
    check.deepEqual(rings.map(ring => ticks(ring).length), [72, 96, 120]);
    check.deepEqual(rings.map(ring => ticks(ring).filter(node => node.classList.contains("gold")).length), [1, 1, 1]);
    check.deepEqual(rings.map(angle), [...REST]);
    check.ok(dial.nodes.every(node => node.getAttribute("aria-hidden") === "true"));
    dial.typed(3); check.equal(lit(rings[2]), 15); check.deepEqual(rings.map(angle), [...REST]);
    check.equal(dial.open(() => check.fail("waited")), undefined); check.ok(view.classList.contains("opening")); check.equal(timers.size, 0); check.equal(listeners.size, 0); }

  Element.prototype.animate = animated;

  stage = "marks for each length, turns and clearing";
  { const { dial, rings } = mount();
    for (const [length, marks] of [[1, 5], [2, 10], [23, 115], [24, 120], [25, 120], [128, 120], [4, 20]]) {
      const before = rings.map(angle); dial.typed(length); check.equal(lit(rings[2]), marks, `${length}`); check.deepEqual([lit(rings[0]), lit(rings[1])], [0, 0]);
      for (const [index, ring] of rings.entries()) { const turned = Math.abs(angle(ring) - before[index]); check.ok(turned >= 11.999 && turned <= 40.001, `${turned}`); }
    }
    const still = rings.map(angle); dial.typed(4); check.deepEqual(rings.map(angle), still, "the same length turns nothing");
    dial.typed(0); check.equal(lit(rings[2]), 0); check.deepEqual(rings.map(angle), still);
    check.equal(plays.length, 0, "typing is a transition, so the newest takes the place of the one before"); }

  stage = "the module is given a number and keeps no value";
  { const { dial } = mount(); check.deepEqual(Object.keys(dial).sort(), ["nodes", "open", "refused", "typed"]); check.equal(dial.typed.length, 1); }

  stage = "a wrong password";
  { const { dial, art, rings } = mount(); plays.length = 0; dial.typed(11); const at = rings.map(angle); dial.refused();
    check.ok(art.classList.contains("wrong")); check.equal(plays.length, 3);
    for (const [index, play] of plays.entries()) { check.equal(play.options.duration, 320); check.deepEqual(play.frames.map(frame => frame.transform), [0, 4, -4, 0].map(by => `rotate(${at[index] + by}deg)`)); }
    dial.refused(); check.ok(plays.slice(0, 3).every(play => play.cancelled), "the newest swing takes the place of the one before");
    dial.typed(11); check.equal(art.classList.contains("wrong"), false, "typing again, of any length, ends the error"); }

  stage = "the opening";
  { const { dial, view, host, rings } = mount(); dial.typed(14); let done = 0;
    const end = openDial(host, () => done++); check.equal(typeof end, "function");
    check.ok(view.classList.contains("opening"));
    for (const ring of rings) check.equal(angle(ring) % 360 === 0, true);
    check.deepEqual([...timers.values()].map(timer => timer.ms), [OPENING_MS]); check.ok(OPENING_MS + 100 <= 600, "with the fade of the screen leaving");
    check.deepEqual([...listeners.keys()].sort(), ["click", "keydown", "pointerdown"]);
    pause(); check.equal(done, 1); check.equal(listeners.size, 0); check.equal(timers.size, 0);
    check.equal(openDial(host, () => done++), undefined, "it opens once"); }

  stage = "a key or a press ends the opening at once";
  for (const name of ["keydown", "pointerdown", "click"]) {
    const { host } = mount(); let done = 0, stopped = 0; openDial(host, () => done++);
    listeners.get(name)({ preventDefault: () => stopped++, stopPropagation: () => stopped++ });
    check.equal(done, 1); check.equal(stopped, 2); check.equal(timers.size, 0); check.equal(listeners.size, 0);
  }

  stage = "an opening called off";
  { const { host } = mount(); const end = openDial(host, () => check.fail("called off")); end(); check.equal(timers.size, 0); check.equal(listeners.size, 0); }

  stage = "another screen is on show";
  { mount(); const other = new Element("main"); other.append(new Element("div")); check.equal(openDial(other, () => {}), undefined); }

  stage = "locked with the window in view";
  { plays.length = 0; relock(); const { rings } = mount(); check.deepEqual(rings.map(angle), [...REST]); check.equal(plays.length, 3);
    for (const [index, play] of plays.entries()) { check.equal(play.options.duration, 320); check.deepEqual(play.frames.map(frame => frame.transform), ["rotate(0deg)", `rotate(${REST[index]}deg)`]); }
    plays.length = 0; mount(); check.equal(plays.length, 0, "opening the app on a locked vault is still"); }

  stage = "less motion";
  { reduced = true; plays.length = 0; relock(); const { dial, view, rings } = mount(); dial.typed(5); dial.refused();
    check.deepEqual(rings.map(angle), [...REST]); check.equal(plays.length, 0); check.equal(lit(rings[2]), 25);
    check.equal(dial.open(() => check.fail("waited")), undefined); check.ok(view.classList.contains("opening")); }

  stage = "nothing runs at rest";
  check.equal(timers.size, 0); check.equal(listeners.size, 0); check.equal(scheduled, 0);
} catch (error) {
  console.error(`Vault app Dial failed at ${stage}.`);
  throw error;
} finally {
  delete Element.prototype.animate;
  for (const [name, descriptor] of Object.entries(prior)) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; }
}
