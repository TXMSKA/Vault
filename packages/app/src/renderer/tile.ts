import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { KIND_GLYPH, KIND_TINT } from "./kinds.ts";
import type { Family } from "../shared/api.js";
import type { IconName } from "./icons.ts";
import type { Dictionary } from "./i18n.ts";
import { button } from "./parts.ts";
import { initial } from "./text.ts";

/** The glyphs an entry can wear, in the order the picker shows them, six to a row. Their names are stored, so one is never renamed. */
export const GLYPHS = ["globe", "mail", "landmark", "creditCard", "shoppingCart", "gamepad2", "bot", "codeXml", "server", "database", "cloud", "wifi",
  "house", "briefcase", "plane", "car", "music", "camera", "heart", "bookOpen", "keyRound", "shield", "phone", "star"] as const satisfies readonly IconName[];
export const COLOURS = ["#a8b0ba", "#d6b46e", "#e88a80", "#e5a06a", "#86c290", "#72bfbd", "#83aee6", "#b39ae0"] as const;
const SURFACE = "#161a20", SIDE = 96, MAX_PICTURE = 20 * 1024 * 1024, MAX_ICON = 32000;

/** A glyph of "letter" is the entry's first letter in a colour. */
export type Worn = { glyph: string; colour: string } | { picture: string } | undefined;
export function worn(value: string | null | undefined): Worn {
  const glyph = /^glyph:([A-Za-z0-9]{1,40}):(#[0-9a-f]{6})$/.exec(value ?? "");
  if (glyph) return { glyph: glyph[1], colour: glyph[2] };
  return value?.startsWith("image:") ? { picture: value.slice(6) } : undefined;
}
const parts = (colour: string) => [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16));
const blend = (a: string, b: string, share: number) => { const to = parts(b); return `#${parts(a).map((value, at) => Math.round(value * share + to[at] * (1 - share)).toString(16).padStart(2, "0")).join("")}`; };
const light = (colour: string) => { const [r, g, b] = parts(colour).map(value => { const part = value / 255; return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const x = light(a), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** The soft square of a colour and what is drawn on it. A colour too dark to be seen there is drawn lighter; the square keeps the colour chosen. */
export function shades(colour: string): { ground: string; ink: string } {
  const ground = blend(colour, SURFACE, 0.18); let ink = colour;
  for (let step = 0; step < 20 && contrast(ink, ground) < 4.5; step++) ink = blend(ink, "#ffffff", 0.9);
  return { ground, ink };
}

// Pictures are decoded once while the vault is open, so a list that is drawn again shows them at once.
const pictures = new Map<string, ImageBitmap>(); let opened = 0;
export function forgetPictures() { opened++; for (const bitmap of pictures.values()) bitmap.close(); pictures.clear(); }
function picture(data: string): HTMLElement {
  const canvas = h("canvas", { width: SIDE, height: SIDE, "aria-hidden": "true" }), draw = (bitmap: ImageBitmap) => canvas.getContext("2d")?.drawImage(bitmap, 0, 0, SIDE, SIDE), ready = pictures.get(data), ticket = opened;
  if (ready) draw(ready);
  else void createImageBitmap(new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: "image/webp" })).then(bitmap => {
    if (ticket !== opened) { bitmap.close(); return; }
    const first = pictures.get(data); if (first) bitmap.close(); else pictures.set(data, bitmap);
    draw(first ?? bitmap);
  }).catch(() => {});
  return canvas;
}
/** The tile of an entry: its picture, its glyph in its colour, or its first letter on a quiet square. */
export function tile(item: { title: string; icon?: string | null; kind?: Family; main?: string; copy?: string }, size: 32 | 40 | 48): HTMLElement {
  const choice = worn(item.icon), root = div(`tile s${size}`), glyphSize = size === 48 ? 22 : size === 40 ? 18 : 16;
  if (choice && "picture" in choice) { root.classList.add("picture"); root.append(picture(choice.picture)); return root; }
  // A glyph this version does not know keeps its colour and shows the letter.
  const glyph = GLYPHS.find(name => name === choice?.glyph);
  // With nothing chosen the kind gives the tint and the glyph; a login keeps its letter, and an API key is a Key whose secret is the key.
  const api = item.kind === "key" && (item.main ?? item.copy) === "key", login = item.kind === "key" && !api;
  if (!choice && item.kind) root.classList.add(api ? "amber" : KIND_TINT[item.kind]);
  root.append(glyph ? icon(glyph, glyphSize) : !choice && item.kind && !login ? icon(KIND_GLYPH[item.kind], glyphSize) : h("span", {}, initial(item.title)));
  if (choice) { const { ground, ink } = shades(choice.colour); root.style.backgroundColor = ground; root.style.color = ink; }
  return root;
}
/** A chosen picture as it is kept: its middle square, 96 by 96 pixels, drawn again here, so nothing else of the file (where a photo was taken, say) stays. */
export async function readPicture(file: Blob): Promise<string | undefined> {
  if (!file.size || file.size > MAX_PICTURE) return undefined;
  let bitmap: ImageBitmap; try { bitmap = await createImageBitmap(file); } catch { return undefined; }
  try {
    const canvas = h("canvas", { width: SIDE, height: SIDE }), context = canvas.getContext("2d"), side = Math.min(bitmap.width, bitmap.height);
    if (!context || !side) return undefined;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
    for (const quality of [0.92, 0.8, 0.6]) {
      const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, "image/webp", quality)); if (blob?.type !== "image/webp") return undefined;
      const value = `image:${btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), byte => String.fromCharCode(byte)).join(""))}`;
      if (value.length <= MAX_ICON) return value;
    }
    return undefined;
  } finally { bitmap.close(); }
}

/** One stop for the Tab key in a set of choices; the arrow keys move inside it, `across` to a row. */
function roving(root: HTMLElement, stops: HTMLElement[], across: number) {
  const reach = (stop: HTMLElement) => { for (const item of stops) item.tabIndex = item === stop ? 0 : -1; };
  root.addEventListener("focusin", event => { if (stops.includes(event.target as HTMLElement)) reach(event.target as HTMLElement); });
  root.addEventListener("keydown", event => {
    const at = stops.indexOf(event.target as HTMLElement), move = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: across, ArrowUp: -across } as Record<string, number>)[event.key];
    const next = event.key === "Home" ? 0 : event.key === "End" ? stops.length - 1 : move === undefined ? -1 : at + move;
    if (at < 0 || move === undefined && next < 0) return;
    event.preventDefault(); stops[next]?.focus();
  });
  reach(stops.find(stop => stop.getAttribute("aria-pressed") === "true") ?? stops[0]);
}
/**
 * The choices of an entry's icon: a glyph, a colour (the last one is any colour the person picks), a picture of their own, or the letter again. Each choice is
 * shown at once through `change`; "" is the plain letter. `browse` asks for a picture.
 */
export function iconPanel(t: Dictionary, value: string, hooks: { change(value: string): void; browse(): void }): HTMLElement {
  const start = worn(value); let glyph = start && "glyph" in start ? start.glyph : "letter", colour: string = start && "glyph" in start ? start.colour : COLOURS[1], plain = !start, pictured = !!start && "picture" in start;
  const glyphs = GLYPHS.map(name => h("button", { class: "ib", type: "button", "aria-label": t.glyphName(name), title: t.glyphName(name), onclick: () => { glyph = name; choose(); } }, icon(name, 18)));
  const dots = COLOURS.map((item, at) => { const dot = h("button", { class: "dot", type: "button", "aria-label": t.colourName(at), title: t.colourName(at), onclick: () => { colour = item; choose(); } }); dot.style.backgroundColor = item; return dot; });
  const own = h("input", { class: "dot own", type: "color", "aria-label": t.ownColour, title: t.ownColour, oninput: () => { colour = own.value.toLowerCase(); choose(); } });
  const grid = div("glyphs", ...glyphs), line = div("dots", ...dots, own);
  const letter = button(t.iconLetter, { glyph: "rotateCcw", onclick: () => { glyph = "letter"; plain = true; pictured = false; paint(); hooks.change(""); } });
  grid.setAttribute("role", "group"); grid.setAttribute("aria-label", t.iconLabel); line.setAttribute("role", "group"); line.setAttribute("aria-label", t.colourLabel);
  function choose() { plain = false; pictured = false; paint(); hooks.change(`glyph:${glyph}:${colour}`); }
  function paint() {
    const custom = !COLOURS.some(item => item === colour), { ink } = shades(colour);
    GLYPHS.forEach((name, at) => { const on = !plain && !pictured && name === glyph; glyphs[at].setAttribute("aria-pressed", String(on)); glyphs[at].style.color = on ? ink : ""; });
    dots.forEach((dot, at) => dot.setAttribute("aria-pressed", String(!plain && !pictured && COLOURS[at] === colour)));
    own.classList.toggle("on", custom && !plain && !pictured); if (custom) own.value = colour;
    own.style.setProperty("--own", custom ? colour : "");
  }
  paint(); roving(grid, glyphs, 6); roving(line, [...dots, own], 1);
  return div("iconpanel", grid, line, div("iconways", button(t.iconImage, { glyph: "imageUp", onclick: () => hooks.browse() }), letter));
}
