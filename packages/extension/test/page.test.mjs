// A press on the extension's own pages counts only when the person really made it, on something fully seen for long enough.
import assert from "node:assert/strict";

let checks = 0, tell, queued = [], now = 1000, stopped = false;
const check = (...args) => { checks++; assert.equal(...args); };
globalThis.IntersectionObserver = class { constructor(run, options) { assert.equal(options.trackVisibility, true); assert.ok(options.delay >= 100); tell = (...entries) => run(entries); } observe() {} disconnect() { stopped = true; } takeRecords() { return queued.splice(0); } };
performance.now = () => now;
const { guard, SEEN_MS } = await import("../src/page.ts");

const seen = guard({});
let pressed = 0;
const press = (isTrusted = true) => { seen.press(() => pressed++)({ isTrusted, stopPropagation() {} }); return pressed; };
const full = { isIntersecting: true, isVisible: true, intersectionRatio: 1 };
check(press(), 0);
tell(full); check(press(), 0);
now += SEEN_MS; check(press(false), 0); check(press(), 1);
// Covered, moved out of sight, or a browser that cannot tell: nothing is pressed, and the wait starts again.
for (const hidden of [{ isVisible: false }, { isIntersecting: false }, { intersectionRatio: 0.5 }, { intersectionRatio: 0.96 }, { isVisible: undefined }]) {
  tell({ ...full, ...hidden }); now += SEEN_MS; check(press(), 1);
  tell(full); check(press(), 1); now += SEEN_MS;
}
tell({ ...full, isVisible: false }, full); check(press(), 1);
now += SEEN_MS; check(press(), 2);
queued.push({ ...full, isVisible: false }); check(press(), 2);
seen.disconnect(); check(stopped, true);
console.log(`Extension pages: ${checks} checks passed.`);
