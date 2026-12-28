// A QR Code encoder of our own, so the pairing window needs no package: byte mode, error correction level M, versions 1 to 10 (up to 213 bytes).
// It follows ISO/IEC 18004 and chooses the smallest version that holds the bytes and the mask with the lowest penalty (the first, on a tie), so the same text always
// gives the same modules. packages/app/test/qr.test.mjs compares the matrix with the `qrcode` package on disk; no product code imports that package.
/** The modules of a symbol, row by row; `true` is dark. */
export type QrMatrix = { size: number; version: number; mask: number; modules: boolean[][] };

// Level M, per version 1 to 10: total codewords, error correction codewords and blocks (ISO/IEC 18004, tables 7 and 9).
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const EC_WORDS = [10, 16, 26, 36, 48, 64, 72, 88, 110, 130];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
export const QR_MAX_BYTES = 213;

// Reed-Solomon over GF(256) with the polynomial 0x11d.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const multiply = (a: number, b: number) => a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    poly.forEach((coefficient, at) => { next[at] ^= coefficient; next[at + 1] ^= multiply(coefficient, EXP[i]); });
    poly = next;
  }
  return poly;
}
function remainder(data: number[], degree: number): number[] {
  const gen = generator(degree), work = [...data, ...new Array<number>(degree).fill(0)];
  for (let i = 0; i < data.length; i++) { const factor = work[i]; if (factor) for (let j = 0; j < gen.length; j++) work[i + j] ^= multiply(gen[j], factor); }
  return work.slice(data.length);
}

const bchDigit = (value: number) => { let digits = 0; while (value !== 0) { digits++; value >>>= 1; } return digits; };
function formatBits(mask: number): number {
  const data = (0 << 3) | mask; // level M is 00
  let d = data << 10;
  const g15 = 0b10100110111;
  while (bchDigit(d) - bchDigit(g15) >= 0) d ^= g15 << (bchDigit(d) - bchDigit(g15));
  return ((data << 10) | d) ^ 0b101010000010010;
}
function versionBits(version: number): number {
  let d = version << 12;
  const g18 = 0b1111100100101;
  while (bchDigit(d) - bchDigit(g18) >= 0) d ^= g18 << (bchDigit(d) - bchDigit(g18));
  return (version << 12) | d;
}
function alignmentCenters(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2, size = version * 4 + 17, step = Math.ceil((size - 13) / (2 * count - 2)) * 2, at = [size - 7];
  for (let i = 1; i < count - 1; i++) at[i] = at[i - 1] - step;
  at.push(6);
  return at.reverse();
}
const maskAt = (pattern: number, i: number, j: number) => {
  switch (pattern) {
    case 0: return (i + j) % 2 === 0;
    case 1: return i % 2 === 0;
    case 2: return j % 3 === 0;
    case 3: return (i + j) % 3 === 0;
    case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
    case 5: return (i * j) % 2 + (i * j) % 3 === 0;
    case 6: return ((i * j) % 2 + (i * j) % 3) % 2 === 0;
    default: return ((i * j) % 3 + (i + j) % 2) % 2 === 0;
  }
};

/** The codewords: the bytes in byte mode, padded, split in blocks, with their error correction, interleaved. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [], put = (value: number, length: number) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, version >= 10 ? 16 : 8); for (const byte of bytes) put(byte, 8);
  const capacity = (TOTAL[version - 1] - EC_WORDS[version - 1]) * 8;
  if (bits.length + 4 <= capacity) put(0, 4);
  while (bits.length % 8) bits.push(0);
  for (let pad = 0; bits.length < capacity; pad++) put(pad % 2 ? 0x11 : 0xec, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  const total = TOTAL[version - 1], blocks = BLOCKS[version - 1], dataTotal = total - EC_WORDS[version - 1];
  const group2 = total % blocks, group1 = blocks - group2, small = Math.floor(dataTotal / blocks), ecCount = Math.floor(total / blocks) - small;
  const parts: number[][] = [], checks: number[][] = [];
  let offset = 0;
  for (let b = 0; b < blocks; b++) { const size = b < group1 ? small : small + 1; parts.push(data.slice(offset, offset + size)); checks.push(remainder(parts[b], ecCount)); offset += size; }
  const out: number[] = [], longest = Math.max(...parts.map(part => part.length));
  for (let i = 0; i < longest; i++) for (const part of parts) if (i < part.length) out.push(part[i]);
  for (let i = 0; i < ecCount; i++) for (const check of checks) out.push(check[i]);
  return out;
}

class Grid {
  size: number; data: Uint8Array; reserved: Uint8Array;
  constructor(size: number) { this.size = size; this.data = new Uint8Array(size * size); this.reserved = new Uint8Array(size * size); }
  set(row: number, col: number, value: boolean | number, fixed = false) { const at = row * this.size + col; this.data[at] = value ? 1 : 0; if (fixed) this.reserved[at] = 1; }
  get(row: number, col: number) { return this.data[row * this.size + col]; }
  xor(row: number, col: number, value: boolean) { this.data[row * this.size + col] ^= value ? 1 : 0; }
  isReserved(row: number, col: number) { return this.reserved[row * this.size + col] === 1; }
}

function applyMask(pattern: number, grid: Grid) {
  for (let col = 0; col < grid.size; col++) for (let row = 0; row < grid.size; row++) if (!grid.isReserved(row, col)) grid.xor(row, col, maskAt(pattern, row, col));
}
function penalty(grid: Grid): number {
  const size = grid.size; let points = 0;
  for (let row = 0; row < size; row++) {
    let sameCol = 0, sameRow = 0, lastCol = -1, lastRow = -1;
    for (let col = 0; col < size; col++) {
      let module = grid.get(row, col);
      if (module === lastCol) sameCol++; else { if (sameCol >= 5) points += 3 + (sameCol - 5); lastCol = module; sameCol = 1; }
      module = grid.get(col, row);
      if (module === lastRow) sameRow++; else { if (sameRow >= 5) points += 3 + (sameRow - 5); lastRow = module; sameRow = 1; }
    }
    if (sameCol >= 5) points += 3 + (sameCol - 5);
    if (sameRow >= 5) points += 3 + (sameRow - 5);
  }
  for (let row = 0; row < size - 1; row++) for (let col = 0; col < size - 1; col++) {
    const sum = grid.get(row, col) + grid.get(row, col + 1) + grid.get(row + 1, col) + grid.get(row + 1, col + 1);
    if (sum === 4 || sum === 0) points += 3;
  }
  for (let row = 0; row < size; row++) {
    let bitsCol = 0, bitsRow = 0;
    for (let col = 0; col < size; col++) {
      bitsCol = ((bitsCol << 1) & 0x7ff) | grid.get(row, col); if (col >= 10 && (bitsCol === 0x5d0 || bitsCol === 0x05d)) points += 40;
      bitsRow = ((bitsRow << 1) & 0x7ff) | grid.get(col, row); if (col >= 10 && (bitsRow === 0x5d0 || bitsRow === 0x05d)) points += 40;
    }
  }
  let dark = 0; for (const value of grid.data) dark += value;
  return points + Math.abs(Math.ceil(dark * 100 / grid.data.length / 5) - 10) * 10;
}
function placeFormat(grid: Grid, mask: number) {
  const size = grid.size, bits = formatBits(mask);
  for (let i = 0; i < 15; i++) {
    const on = ((bits >> i) & 1) === 1;
    grid.set(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8, on, true);
    grid.set(8, i < 8 ? size - i - 1 : i < 9 ? 15 - i : 15 - i - 1, on, true);
  }
  grid.set(size - 8, 8, 1, true);
}

/** The symbol for these bytes, or an error when they do not fit in version 10. */
export function encodeBytes(bytes: Uint8Array): QrMatrix {
  let version = 0;
  for (let v = 1; v <= 10 && !version; v++) if (bytes.length <= Math.floor(((TOTAL[v - 1] - EC_WORDS[v - 1]) * 8 - 4 - (v >= 10 ? 16 : 8)) / 8)) version = v;
  if (!version) throw new Error("qr_too_long");
  const size = version * 4 + 17, grid = new Grid(size);
  for (const [row, col] of [[0, 0], [size - 7, 0], [0, size - 7]]) for (let r = -1; r <= 7; r++) {
    if (row + r <= -1 || size <= row + r) continue;
    for (let c = -1; c <= 7; c++) {
      if (col + c <= -1 || size <= col + c) continue;
      grid.set(row + r, col + c, r >= 0 && r <= 6 && (c === 0 || c === 6) || c >= 0 && c <= 6 && (r === 0 || r === 6) || r >= 2 && r <= 4 && c >= 2 && c <= 4, true);
    }
  }
  for (let r = 8; r < size - 8; r++) { grid.set(r, 6, r % 2 === 0, true); grid.set(6, r, r % 2 === 0, true); }
  const centers = alignmentCenters(version), spots: [number, number][] = [];
  for (const a of centers) for (const b of centers) if (!(a === 6 && b === 6 || a === 6 && b === size - 7 || a === size - 7 && b === 6)) spots.push([a, b]);
  for (const [row, col] of spots) for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) grid.set(row + r, col + c, r === -2 || r === 2 || c === -2 || c === 2 || r === 0 && c === 0, true);
  placeFormat(grid, 0);
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) { const row = Math.floor(i / 3), col = i % 3 + size - 11, on = ((bits >> i) & 1) === 1; grid.set(row, col, on, true); grid.set(col, row, on, true); }
  }
  const words = codewords(bytes, version);
  let inc = -1, row = size - 1, bit = 7, at = 0;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (;;) {
      for (let c = 0; c < 2; c++) {
        if (grid.isReserved(row, col - c)) continue;
        grid.set(row, col - c, at < words.length && ((words[at] >>> bit) & 1) === 1);
        if (--bit === -1) { at++; bit = 7; }
      }
      row += inc;
      if (row < 0 || size <= row) { row -= inc; inc = -inc; break; }
    }
  }
  let best = 0, lowest = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    placeFormat(grid, mask); applyMask(mask, grid);
    const score = penalty(grid); applyMask(mask, grid);
    if (score < lowest) { lowest = score; best = mask; }
  }
  applyMask(best, grid); placeFormat(grid, best);
  const modules: boolean[][] = [];
  for (let r = 0; r < size; r++) { const line: boolean[] = []; for (let c = 0; c < size; c++) line.push(grid.get(r, c) === 1); modules.push(line); }
  return { size, version, mask: best, modules };
}
export const encodeQr = (text: string): QrMatrix => encodeBytes(new TextEncoder().encode(text));

const NS = "http://www.w3.org/2000/svg";
/** The symbol as an SVG of `pixels` square: dark modules on a light ground with a quiet zone of four modules, as the standard asks. */
export function qrSvg(matrix: QrMatrix, pixels: number, label: string): SVGElement {
  const quiet = 4, span = matrix.size + quiet * 2, svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${span} ${span}`); svg.setAttribute("width", String(pixels)); svg.setAttribute("height", String(pixels));
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", label); svg.setAttribute("shape-rendering", "crispEdges");
  const ground = document.createElementNS(NS, "rect"); ground.setAttribute("width", String(span)); ground.setAttribute("height", String(span)); ground.setAttribute("fill", "#ffffff"); svg.append(ground);
  let path = "";
  matrix.modules.forEach((line, y) => { let x = 0; while (x < line.length) { if (!line[x]) { x++; continue; } let end = x; while (end < line.length && line[end]) end++; path += `M${x + quiet} ${y + quiet}h${end - x}v1h${x - end}z`; x = end; } });
  const dark = document.createElementNS(NS, "path"); dark.setAttribute("d", path); dark.setAttribute("fill", "#0b0e14"); svg.append(dark);
  return svg;
}
