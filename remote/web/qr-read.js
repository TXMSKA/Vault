// Reads the QR code Vault draws, for browsers without a QR detector (Safari). Written from ISO/IEC 18004; no DOM.
// Only what Vault's encoders make is read: versions 1 to 10, error correction M, byte mode. Anything else, or anything that does not add up, is null.

// ---------- the symbol, per version 1..10 at level M ----------
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const EC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const MASKS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
];
function bch(data, poly, shift) {
  let rest = data << shift;
  for (let bit = 31 - Math.clz32(rest); bit >= shift; bit = 31 - Math.clz32(rest)) rest ^= poly << (bit - shift);
  return (data << shift) | rest;
}
const bitCount = (n) => { let c = 0; for (; n; n &= n - 1) c++; return c; };

// ---------- dark and light ----------
const CELL = 8;
const FLAT = 24;
function binarize(data, width, height) {
  const grey = new Uint8Array(width * height);
  for (let i = 0; i < grey.length; i++) grey[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
  // Each block that shows both colours gives the level half way between them. A flat one says nothing and is left out.
  const cw = Math.ceil(width / CELL), ch = Math.ceil(height / CELL), level = new Float64Array(cw * ch).fill(-1);
  let all = 0, seen = 0;
  for (let by = 0; by < ch; by++) {
    for (let bx = 0; bx < cw; bx++) {
      const x0 = Math.max(0, Math.min(bx * CELL, width - CELL)), y0 = Math.max(0, Math.min(by * CELL, height - CELL));
      let min = 255, max = 0;
      for (let y = y0; y < y0 + CELL; y++) {
        for (let x = x0; x < x0 + CELL; x++) { const v = grey[y * width + x]; if (v < min) min = v; if (v > max) max = v; }
      }
      if (max - min > FLAT) { level[by * cw + bx] = (min + max) / 2; all += (min + max) / 2; seen++; }
    }
  }
  const dark = new Uint8Array(width * height), whole = seen ? all / seen : 0;
  for (let by = 0; by < ch; by++) {
    const top = Math.max(0, Math.min(by - 2, ch - 5)), bottom = Math.min(ch, top + 5);
    for (let bx = 0; bx < cw; bx++) {
      const left = Math.max(0, Math.min(bx - 2, cw - 5)), right = Math.min(cw, left + 5);
      let sum = 0, n = 0;
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) if (level[y * cw + x] >= 0) { sum += level[y * cw + x]; n++; }
      // The 5 by 5 blocks around give the threshold; where all are flat, the picture as a whole does.
      const t = n ? sum / n : whole;
      for (let y = by * CELL; y < Math.min(height, (by + 1) * CELL); y++) {
        for (let x = bx * CELL; x < Math.min(width, (bx + 1) * CELL); x++) dark[y * width + x] = grey[y * width + x] <= t ? 1 : 0;
      }
    }
  }
  return { dark, width, height, at: (x, y) => x >= 0 && y >= 0 && x < width && y < height && dark[(y | 0) * width + (x | 0)] === 1 };
}

// ---------- finder patterns ----------
// Five runs, dark light dark light dark, in the proportion 1:1:3:1:1.
function isFinder(r) {
  const total = r[0] + r[1] + r[2] + r[3] + r[4];
  if (total < 7) return false;
  const m = total / 7, slack = m * 0.7;
  return Math.abs(r[0] - m) < slack && Math.abs(r[1] - m) < slack && Math.abs(r[2] - 3 * m) < 3 * slack && Math.abs(r[3] - m) < slack && Math.abs(r[4] - m) < slack;
}
// The same five runs through (x, y) along (dx, dy): where their middle lies, as steps from that point, or null.
function cross(img, x, y, dx, dy, limit) {
  if (!img.at(x, y)) return null;
  const runs = [0, 0, 0, 0, 0];
  // From the middle outward: the rest of the centre, the light ring, the dark ring.
  const walk = (sign, from) => {
    let i = from;
    for (const [run, colour] of [[2, true], [2 + sign, false], [2 + 2 * sign, true]]) {
      for (;;) {
        const px = x + sign * i * dx, py = y + sign * i * dy;
        if (px < 0 || py < 0 || px >= img.width || py >= img.height || img.at(px, py) !== colour || runs[run] > limit) break;
        runs[run]++; i++;
      }
    }
    return i;
  };
  const back = walk(-1, 0), ahead = walk(1, 1);
  if (!isFinder(runs)) return null;
  return { offset: (ahead - back) / 2, total: runs[0] + runs[1] + runs[2] + runs[3] + runs[4] };
}
// More marks than any picture of a symbol holds: past these the search is over.
const FOUND_MAX = 200;
function findFinders(img) {
  const found = [];
  const add = (x, y, size) => {
    for (const f of found) {
      if (Math.abs(f.x - x) <= f.size * 1.5 && Math.abs(f.y - y) <= f.size * 1.5 && Math.abs(f.size - size) <= Math.max(1, f.size * 0.5)) {
        f.x = (f.x * f.n + x) / (f.n + 1); f.y = (f.y * f.n + y) / (f.n + 1); f.size = (f.size * f.n + size) / (f.n + 1); f.n++;
        return;
      }
    }
    found.push({ x, y, size, n: 1 });
  };
  const { dark, width, height } = img;
  for (let y = 0; y < height && found.length < FOUND_MAX; y++) {
    const runs = [], starts = [];
    for (let x = 0, from = 0; x <= width; x++) {
      if (x === 0 || (x < width && dark[y * width + x] === dark[y * width + x - 1])) continue;
      runs.push(x - from); starts.push(from);
      from = x;
      const k = runs.length - 5;
      if (k < 0 || !dark[y * width + starts[k]]) continue;
      const five = runs.slice(k);
      if (!isFinder(five)) continue;
      const limit = five[0] + five[1] + five[2] + five[3] + five[4];
      let cx = Math.floor(starts[k + 2] + five[2] / 2);
      const down = cross(img, cx, y, 0, 1, limit);
      if (!down) continue;
      const cy = Math.floor(y + down.offset + 0.5);
      const across = cross(img, cx, cy, 1, 0, limit);
      if (!across) continue;
      cx = Math.floor(cx + across.offset + 0.5);
      if (!cross(img, cx, cy, 1, 1, limit)) continue;
      add(cx + 0.5, cy + 0.5, (across.total + down.total) / 14);
    }
  }
  return found;
}
// The sets of three that look like a symbol's corners (two equal sides at a right angle, give or take perspective), best first, as [topLeft, topRight, bottomLeft].
function corners(found) {
  const list = found.sort((a, b) => b.n - a.n).slice(0, 12);
  const gap = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
  const sets = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      for (let k = j + 1; k < list.length; k++) {
        const three = [list[i], list[j], list[k]];
        const sides = [[gap(three[1], three[2]), 0], [gap(three[0], three[2]), 1], [gap(three[0], three[1]), 2]].sort((a, b) => a[0] - b[0]);
        const [a, b, c] = sides.map((s) => s[0]);
        const sizes = three.map((f) => f.size), spread = (Math.max(...sizes) - Math.min(...sizes)) / Math.max(...sizes);
        const score = Math.abs(a - b) / b + Math.abs(c - a - b) / c + spread;
        if (score > 0.9 || spread > 0.5 || Math.sqrt(a) < 10 * Math.min(...sizes)) continue;
        const tl = three[sides[2][1]];
        let [tr, bl] = three.filter((f) => f !== tl);
        if ((tr.x - tl.x) * (bl.y - tl.y) - (tr.y - tl.y) * (bl.x - tl.x) < 0) [tr, bl] = [bl, tr];
        sets.push({ score: score - Math.min(tl.n, tr.n, bl.n) / 1000, three: [tl, tr, bl] });
      }
    }
  }
  return sets.sort((a, b) => a.score - b.score).slice(0, 4).map((s) => s.three);
}
// The width of a module along the line from one finder to another: the finder is crossed both ways, seven modules in all, whatever the turn.
function moduleToward(img, from, to) {
  const len = Math.hypot(to.x - from.x, to.y - from.y), ux = (to.x - from.x) / len, uy = (to.y - from.y) / len;
  let width = 0;
  for (const sign of [1, -1]) {
    let want = true, changes = 0, d = 0;
    for (; d < len; d += 0.5) {
      if (img.at(from.x + sign * d * ux, from.y + sign * d * uy) !== want) { want = !want; if (++changes === 3) break; }
    }
    if (changes < 3) return 0;
    width += d - 0.25;
  }
  return width / 7;
}

// ---------- from the image to the grid ----------
// The perspective map that takes four points of the symbol (in modules) to four points of the image.
function homography(from, to) {
  const rows = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = from[i], [x, y] = to[i];
    rows.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x], [0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[p][c])) p = r;
    if (Math.abs(rows[p][c]) < 1e-9) return null;
    [rows[c], rows[p]] = [rows[p], rows[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = rows[r][c] / rows[c][c];
      for (let n = c; n < 9; n++) rows[r][n] -= k * rows[c][n];
    }
  }
  const h = rows.map((r, i) => r[8] / r[i]);
  return (u, v) => { const w = h[6] * u + h[7] * v + 1; return [(h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w]; };
}
// The alignment pattern near where the three finders put it: a dark module in a light ring in a dark ring.
function findAlignment(img, [x, y], ux, uy) {
  const module = (Math.hypot(...ux) + Math.hypot(...uy)) / 2;
  const reach = Math.ceil(module * 5), step = Math.max(1, Math.floor(module / 5));
  let best = 22, sx = 0, sy = 0, n = 0, near = Infinity;
  const hits = [];
  for (let dy = -reach; dy <= reach; dy += step) {
    for (let dx = -reach; dx <= reach; dx += step) {
      let same = 0;
      for (let j = -2; j <= 2 && same + (3 - j) * 5 >= best; j++) {
        for (let i = -2; i <= 2; i++) {
          const want = Math.max(Math.abs(i), Math.abs(j)) !== 1;
          if (img.at(x + dx + i * ux[0] + j * uy[0], y + dy + i * ux[1] + j * uy[1]) === want) same++;
        }
      }
      if (same > best) { best = same; hits.length = 0; }
      if (same === best) hits.push([dx, dy]);
    }
  }
  if (!hits.length) return null;
  // Of the places that match as well, those around the one closest to the prediction.
  let pick = null;
  for (const h of hits) { const d = h[0] * h[0] + h[1] * h[1]; if (d < near) { near = d; pick = h; } }
  for (const h of hits) if (Math.abs(h[0] - pick[0]) <= module && Math.abs(h[1] - pick[1]) <= module) { sx += h[0]; sy += h[1]; n++; }
  return [x + sx / n, y + sy / n];
}
// Whether the map falls on the grid: the timing lines, dark and light by turns between the finders, say it for little work. A map that is off, or a
// picture that only has the three corners, stops here instead of being read whole.
function timed(img, map, size) {
  let good = 0;
  for (let i = 8; i < size - 8; i++) {
    const want = i % 2 === 0;
    if (img.at(...map(i + 0.5, 6.5)) === want) good++;
    if (img.at(...map(6.5, i + 0.5)) === want) good++;
  }
  return good >= (size - 16) * 2 * 0.7;
}
function sample(img, map, size) {
  const grid = new Uint8Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let dark = 0;
      for (const [du, dv] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7]]) {
        const [x, y] = map(c + du, r + dv);
        if (x < -1 || y < -1 || x > img.width || y > img.height) return null;
        if (img.at(x, y)) dark++;
      }
      grid[r * size + c] = dark >= 3 ? 1 : 0;
    }
  }
  return grid;
}

// ---------- the grid ----------
// The fifteen bits of format information, twice: level M and the mask, or -1.
function readMask(grid, size) {
  const at = (r, c) => grid[r * size + c];
  let one = 0, two = 0;
  for (let i = 0; i < 15; i++) {
    one |= at(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8) << i;
    two |= at(8, i < 8 ? size - i - 1 : i < 9 ? 15 - i : 15 - i - 1) << i;
  }
  let best = 4, data = -1;
  for (let d = 0; d < 32; d++) {
    const word = bch(d, 0x537, 10) ^ 0x5412;
    const miss = Math.min(bitCount(word ^ one), bitCount(word ^ two));
    if (miss < best) { best = miss; data = d; }
  }
  return data >= 0 && data >> 3 === 0 ? data & 7 : -1;
}
// From version 7 the symbol also says its version, twice.
function versionAgrees(grid, size, version) {
  if (version < 7) return true;
  const word = bch(version, 0x1f25, 12);
  let one = 0, two = 0;
  for (let i = 0; i < 18; i++) {
    const a = Math.floor(i / 3), b = (i % 3) + size - 11;
    one |= grid[a * size + b] << i;
    two |= grid[b * size + a] << i;
  }
  return Math.min(bitCount(word ^ one), bitCount(word ^ two)) <= 3;
}
// The modules that carry no data: finders with their format bits, timing, alignment and version.
function reserved(version) {
  const size = version * 4 + 17, used = new Uint8Array(size * size);
  const box = (r0, c0, h, w) => { for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) used[r * size + c] = 1; };
  box(0, 0, 9, 9); box(0, size - 8, 9, 8); box(size - 8, 0, 8, 9);
  box(6, 0, 1, size); box(0, 6, size, 1);
  const at = ALIGN[version - 1], end = at[at.length - 1];
  for (const r of at) for (const c of at) if (!((r === 6 && c === 6) || (r === 6 && c === end) || (r === end && c === 6))) box(r - 2, c - 2, 5, 5);
  if (version >= 7) { box(0, size - 11, 6, 3); box(size - 11, 0, 3, 6); }
  return used;
}
function codewords(grid, version, mask) {
  const size = version * 4 + 17, used = reserved(version), out = new Uint8Array(TOTAL[version - 1]), flip = MASKS[mask];
  let bit = 0, up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < size; k++) {
      const r = up ? size - 1 - k : k;
      for (const c of [right, right - 1]) {
        if (used[r * size + c] || bit >= out.length * 8) continue;
        if (grid[r * size + c] ^ (flip(r, c) ? 1 : 0)) out[bit >> 3] |= 0x80 >> (bit & 7);
        bit++;
      }
    }
    up = !up;
  }
  return out;
}

// ---------- Reed-Solomon over GF(256), primitive polynomial 0x11d, generator roots from alpha^0 ----------
const EXP = new Uint8Array(510), LOG = new Uint8Array(256);
for (let i = 0, v = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = v; LOG[v] = i; v <<= 1; if (v & 256) v ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => (a ? EXP[LOG[a] + 255 - LOG[b]] : 0);
// poly[0] is the constant term.
const evaluate = (poly, x) => { let v = 0; for (let i = poly.length - 1; i >= 0; i--) v = mul(v, x) ^ poly[i]; return v; };
function syndromes(block, ec) {
  const s = new Array(ec);
  for (let i = 0; i < ec; i++) { let v = 0; for (const byte of block) v = mul(v, EXP[i]) ^ byte; s[i] = v; }
  return s;
}
/** Corrects the block in place, at most `most` wrong codewords; false when it cannot. */
function correct(block, ec, most) {
  const s = syndromes(block, ec);
  if (s.every((v) => v === 0)) return true;
  // Berlekamp-Massey: the error locator.
  let locator = [1], last = [1], errors = 0, gap = 1, was = 1;
  for (let i = 0; i < ec; i++) {
    let delta = s[i];
    for (let j = 1; j <= errors; j++) delta ^= mul(locator[j] || 0, s[i - j]);
    if (!delta) { gap++; continue; }
    const next = locator.slice(), factor = div(delta, was);
    for (let j = 0; j < last.length; j++) next[j + gap] = (next[j + gap] || 0) ^ mul(factor, last[j]);
    for (let j = 0; j < next.length; j++) next[j] = next[j] || 0;
    if (2 * errors <= i) { errors = i + 1 - errors; last = locator; was = delta; gap = 1; }
    else gap++;
    locator = next;
  }
  if (errors > most) return false;
  // Chien search, then Forney for the values.
  const n = block.length, places = [];
  for (let p = 0; p < n; p++) if (evaluate(locator, EXP[(255 - p) % 255]) === 0) places.push(p);
  if (places.length !== errors) return false;
  const omega = new Array(ec).fill(0);
  for (let i = 0; i < ec; i++) for (let j = 0; j <= i && j < locator.length; j++) omega[i] ^= mul(locator[j], s[i - j]);
  const slope = locator.map((v, i) => (i & 1 ? v : 0)).slice(1);
  for (const p of places) {
    const inverse = EXP[(255 - p) % 255], below = evaluate(slope, inverse);
    if (!below) return false;
    block[n - 1 - p] ^= mul(EXP[p], div(evaluate(omega, inverse), below));
  }
  return syndromes(block, ec).every((v) => v === 0);
}
// The data codewords of all blocks, corrected, in order. Blocks are interleaved; the later ones carry one data codeword more.
function dataOf(words, version) {
  const total = TOTAL[version - 1], ec = EC[version - 1], count = BLOCKS[version - 1];
  const data = total - ec * count, small = Math.floor(data / count), longer = data % count;
  const blocks = Array.from({ length: count }, (_, b) => new Uint8Array(small + (b >= count - longer ? 1 : 0) + ec));
  let at = 0;
  for (let i = 0; i < small + (longer ? 1 : 0); i++) for (const block of blocks) if (i < block.length - ec) block[i] = words[at++];
  for (let i = 0; i < ec; i++) for (const block of blocks) block[block.length - ec + i] = words[at++];
  // The smallest symbols keep some of their correction codewords for detecting a wrong reading.
  const most = version === 1 ? 4 : Math.floor(ec / 2);
  const out = [];
  for (const block of blocks) {
    if (!correct(block, ec, most)) return null;
    out.push(...block.subarray(0, block.length - ec));
  }
  return out;
}
// Byte mode segments up to the terminator, as UTF-8. Another mode, or a count past the end, is not Vault's.
function textOf(data, version) {
  let at = 0;
  const take = (n) => { let v = 0; for (let i = 0; i < n; i++, at++) v = (v << 1) | ((data[at >> 3] >> (7 - (at & 7))) & 1); return v; };
  const bytes = [], end = data.length * 8;
  while (at + 4 <= end) {
    const mode = take(4);
    if (mode === 0) break;
    const wide = version >= 10 ? 16 : 8;
    if (mode !== 4 || at + wide > end) return null;
    const count = take(wide);
    if (at + count * 8 > end) return null;
    for (let i = 0; i < count; i++) bytes.push(take(8));
  }
  if (!bytes.length) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); } catch { return null; }
}
function decode(img, map, version) {
  const size = version * 4 + 17, grid = timed(img, map, size) && sample(img, map, size);
  if (!grid) return null;
  const mask = readMask(grid, size);
  if (mask < 0 || !versionAgrees(grid, size, version)) return null;
  const data = dataOf(codewords(grid, version, mask), version);
  return data && textOf(data, version);
}

// Where the fourth point may really be, in modules from where the three finders put it: nearest first.
const NUDGES = [];
for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) NUDGES.push([i / 2, j / 2]);
NUDGES.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

function read(img, [tl, tr, bl], size, late) {
  const version = (size - 17) / 4, far = size - 3.5;
  const ux = [(tr.x - tl.x) / (size - 7), (tr.y - tl.y) / (size - 7)];
  const uy = [(bl.x - tl.x) / (size - 7), (bl.y - tl.y) / (size - 7)];
  const points = [[3.5, 3.5], [far, 3.5], [3.5, far]], seen = [[tl.x, tl.y], [tr.x, tr.y], [bl.x, bl.y]];
  // A point (u, v) of the symbol as if the image had no perspective.
  const flat = (u, v) => [tl.x + (u - 3.5) * ux[0] + (v - 3.5) * uy[0], tl.y + (u - 3.5) * ux[1] + (v - 3.5) * uy[1]];
  const through = (at, where) => { const map = homography([...points, at], [...seen, where]); return map && decode(img, map, version); };
  const mark = [size - 6.5, size - 6.5];
  if (version >= 2) {
    const where = findAlignment(img, flat(...mark), ux, uy);
    const text = where && through(mark, where);
    if (text) return text;
  }
  for (const [du, dv] of NUDGES) {
    if (late()) return null;
    const text = through([far, far], flat(far + du, far + dv));
    if (text) return text;
  }
  return null;
}

const BUDGET_MS = 150;
/**
 * RGBA pixels of a picture, dark modules on a light ground: the text of the code in it, or null. The guesses last `BUDGET_MS` by `clock` at most, whatever the picture holds: the camera brings another one at once.
 */
export function readQr(data, width, height, clock = () => performance.now()) {
  if (!(width >= 21) || !(height >= 21) || !data || data.length < width * height * 4) return null;
  const img = binarize(data, width, height), sets = corners(findFinders(img));
  const end = clock() + BUDGET_MS, late = () => clock() > end;
  for (const three of sets) {
    const [tl, tr, bl] = three;
    const across = (moduleToward(img, tl, tr) + moduleToward(img, tr, tl)) / 2;
    const down = (moduleToward(img, tl, bl) + moduleToward(img, bl, tl)) / 2;
    if (!across || !down) continue;
    const guess = (Math.hypot(tr.x - tl.x, tr.y - tl.y) / across + Math.hypot(bl.x - tl.x, bl.y - tl.y) / down) / 2 + 7;
    const near = Math.round((guess - 17) / 4);
    for (const version of [near, near - 1, near + 1]) {
      if (version < 1 || version > 10) continue;
      const text = read(img, three, version * 4 + 17, late);
      if (text !== null) return text;
      if (late()) return null;
    }
  }
  return null;
}
