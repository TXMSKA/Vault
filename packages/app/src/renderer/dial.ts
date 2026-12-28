/**
 * The locked screen's backdrop: the dial of a safe. It is told only how many characters the field holds, never what they are; the turns come from Math.random.
 * At rest nothing runs: every movement is a single transition or animation of transform and opacity, and with less motion, or where the page has no animations
 * (the headless tests), only the colours change.
 */
import { calm, DECELERATE } from "./motion.ts";

/** Radius, number of marks and length of each twelfth mark, from the inside ring out. */
const RINGS = [[196, 72, 14], [244, 96, 18], [300, 120, 22]] as const;
export const REST = [24, -52, 97] as const;
const SVG = "http://www.w3.org/2000/svg";
/** From the service's answer to the screen leaving; the fade it leaves with takes the rest of the 600 ms. */
export const OPENING_MS = 500;
const KEYHOLE = "M50 16A20 20 0 0 1 60 53.32L65 84H35L40 53.32A20 20 0 0 1 50 16Z";

/** Where the rings stand. It outlives a redraw of the screen, so a request that arrives does not move them. */
let angles: number[] = [...REST];
let relocking = false, latest: Dial | undefined;

export type Dial = {
  nodes: Element[];
  typed(length: number): void;
  refused(): void;
  open(done: () => void): (() => void) | undefined;
};

/** The vault was just locked with the window in view: the next dial starts lined up and turns to rest. */
export function relock() { relocking = true; angles = [...REST]; }
/** Plays the opening of the locked screen on show and calls `done` after it; the answer ends it without calling. Nothing where nothing may move. */
export function openDial(host: Element, done: () => void): (() => void) | undefined { return latest && latest.nodes[0].parentElement === host.firstElementChild ? latest.open(done) : undefined; }

function svg(tag: string, attributes: Record<string, string | number>, ...children: Element[]): SVGElement {
  const element = document.createElementNS(SVG, tag) as SVGElement;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  for (const child of children) element.append(child);
  return element;
}
export function keyhole(): SVGElement { return svg("svg", { class: "keyhole", viewBox: "0 0 100 100", width: 56, height: 56, "aria-hidden": "true" }, svg("path", { d: KEYHOLE })); }

export function createDial(): Dial {
  const moves = typeof (globalThis.Element?.prototype as { animate?: unknown } | undefined)?.animate === "function" && !calm();
  const marks: SVGElement[] = [];
  const rings = RINGS.map(([radius, count, long], ring) => {
    const group = svg("g", { class: "ring" }, svg("circle", { class: "rim", r: radius + long + 7 }));
    for (let index = 0; index < count; index++) {
      const twelfth = index % (count / 12) === 0;
      const mark = svg("line", { class: `tick${index ? twelfth ? " long" : "" : " gold"}`, y1: -radius, y2: -radius - (twelfth ? long : long * 0.55), transform: `rotate(${index * 360 / count})` });
      group.append(mark); if (ring === 2) marks.push(mark);
    }
    return group;
  });
  const art = svg("svg", { class: "dial", viewBox: "-360 -360 720 720", "aria-hidden": "true" },
    svg("defs", {}, svg("radialGradient", { id: "dial-disc" }, svg("stop", { offset: 0, class: "disc-in" }), svg("stop", { offset: 1, class: "disc-out" }))),
    svg("circle", { r: 340, fill: "url(#dial-disc)" }), ...rings, svg("circle", { class: "inner", r: 176 }));
  const pointer = svg("svg", { class: "pointer", viewBox: "0 0 18 14", width: 18, height: 14, "aria-hidden": "true" }, svg("path", { d: "M0 0h18l-9 14z" }));
  const beam = document.createElement("div"); beam.setAttribute("class", "beam"); beam.setAttribute("aria-hidden", "true");
  const turn = (angle: number) => `rotate(${angle}deg)`;
  const place = () => rings.forEach((group, ring) => { group.style.transform = turn(angles[ring]); });
  place();
  const running: Animation[] = [];
  /** One movement at a time: the newest takes the place of the one before. */
  const play = (frames: (angle: number) => number[], options: KeyframeAnimationOptions) => {
    for (const animation of running.splice(0)) animation.cancel();
    if (moves) rings.forEach((group, ring) => { running.push(group.animate(frames(angles[ring]).map(angle => ({ transform: turn(angle) })), options)); });
  };
  if (relocking) { relocking = false; play(angle => [0, angle], { duration: 320, easing: DECELERATE }); }
  let length = 0, opened = false;
  const light = (count: number) => { const lit = Math.min(count, 24) * 5; marks.forEach((mark, index) => mark.classList.toggle("lit", index < lit)); };
  const dial: Dial = {
    nodes: [art, pointer, beam],
    typed(next) {
      art.classList.remove("wrong");
      if (next === length) return;
      length = next; light(next);
      if (!moves || !next) return;
      for (const animation of running.splice(0)) animation.cancel();
      angles = angles.map(angle => angle + (Math.random() < 0.5 ? -1 : 1) * (12 + Math.random() * 28));
      place();
    },
    refused() {
      art.classList.add("wrong");
      play(angle => [angle, angle + 4, angle - 4, angle], { duration: 320, easing: "ease-in-out" });
    },
    open(done) {
      const view = art.parentElement;
      if (opened || !view) return undefined;
      opened = true; art.classList.remove("wrong");
      // Every ring turns by the shortest way until its gold mark is under the pointer.
      angles = angles.map(angle => Math.round(angle / 360) * 360);
      place(); view.classList.add("opening");
      angles = [...REST];
      if (!moves) return undefined;
      const names = ["keydown", "pointerdown", "click"];
      const end = () => { clearTimeout(timer); for (const name of names) removeEventListener(name, skip, true); };
      // A key or a press during the opening ends it at once, and goes no further.
      const skip = (event: Event) => { event.preventDefault(); event.stopPropagation(); end(); done(); };
      for (const name of names) addEventListener(name, skip, true);
      const timer = setTimeout(() => { end(); done(); }, OPENING_MS);
      return end;
    },
  };
  latest = dial;
  return dial;
}
