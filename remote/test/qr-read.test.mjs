// The phone's own QR reader, against codes drawn by the project's encoder as a camera could see them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeQr, QR_MAX_BYTES } from '../../packages/app/src/renderer/qr.ts';
import { readQr } from '../web/qr-read.js';

// A fixed seed: the same pictures on every run.
let seed = 7;
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const word = (n) => Array.from({ length: n }, () => ALPHABET[Math.floor(random() * 64)]).join('');
const link = () => `https://vault.example.com/#p=${word(22)}.${word(43)}`;

// Solves a x = b.
function solve(a, b) {
  const n = b.length, m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const k = m[r][c] / m[c][c]; for (let j = c; j <= n; j++) m[r][j] -= k * m[c][j]; }
  }
  return m.map((row, i) => row[n] / row[i]);
}
// The perspective map from image points to module coordinates.
function inverse(from, to) {
  const a = [], b = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    a.push([x, y, 1, 0, 0, 0, -x * u, -y * u], [0, 0, 0, x, y, 1, -x * v, -y * v]);
    b.push(u, v);
  });
  const h = solve(a, b);
  return (x, y) => { const w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
}
// A picture of the code: `px` pixels a module, turned by `turn` degrees, its corners pushed by `skew` (a part of its side), with 4 modules of quiet zone.
function draw(qr, { px = 5, turn = 0, skew = null, dark = 0, light = 255, modules = qr.modules } = {}) {
  const all = qr.size + 8, side = all * px, angle = (turn * Math.PI) / 180;
  const corner = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y], i) => {
    const sx = (x * side) / 2 + (skew ? skew[i][0] * side : 0), sy = (y * side) / 2 + (skew ? skew[i][1] * side : 0);
    return [sx * Math.cos(angle) - sy * Math.sin(angle), sx * Math.sin(angle) + sy * Math.cos(angle)];
  });
  const reach = Math.max(...corner.flatMap(([x, y]) => [Math.abs(x), Math.abs(y)]));
  const size = Math.ceil(reach * 2) + px * 4;
  const map = inverse(corner.map(([x, y]) => [x + size / 2, y + size / 2]), [[-4, -4], [qr.size + 4, -4], [qr.size + 4, qr.size + 4], [-4, qr.size + 4]]);
  const grey = new Float64Array(size * size);
  const steps = [1 / 6, 1 / 2, 5 / 6];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (const dy of steps) {
        for (const dx of steps) {
          const [u, v] = map(x + dx, y + dy);
          sum += u >= 0 && v >= 0 && u < qr.size && v < qr.size && modules[Math.floor(v)][Math.floor(u)] ? dark : light;
        }
      }
      grey[y * size + x] = sum / 9;
    }
  }
  return { grey, width: size, height: size };
}
const rgba = ({ grey, width, height }) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < grey.length; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = grey[i]; data[i * 4 + 3] = 255; }
  return data;
};
const read = (picture) => readQr(rgba(picture), picture.width, picture.height);
const change = (picture, fn) => ({ ...picture, grey: picture.grey.map((v, i) => fn(v, i % picture.width, Math.floor(i / picture.width))) });
function blur({ grey, width, height }, radius) {
  const pass = (src, dx, dy) => src.map((_, i) => {
    const x = i % width, y = Math.floor(i / width);
    let sum = 0, n = 0;
    for (let k = -radius; k <= radius; k++) {
      const xx = x + k * dx, yy = y + k * dy;
      if (xx >= 0 && yy >= 0 && xx < width && yy < height) { sum += src[yy * width + xx]; n++; }
    }
    return sum / n;
  });
  return { grey: pass(pass(grey, 1, 0), 0, 1), width, height };
}
// A smudge over 5 % of the modules, clear of the three finder patterns.
function damaged(qr) {
  const n = qr.size, area = Math.round(n * n * 0.05), w = Math.ceil(Math.sqrt(area)), h = Math.ceil(area / w), paint = random() < 0.5;
  let r, c;
  do { r = Math.floor(random() * (n - h)); c = Math.floor(random() * (n - w)); } while ((r < 8 && (c < 8 || c + w > n - 8)) || (r + h > n - 8 && c < 8));
  return qr.modules.map((row, y) => row.map((v, x) => (y >= r && y < r + h && x >= c && x < c + w ? paint : v)));
}
const lean = () => Array.from({ length: 4 }, () => [(random() - 0.5) * 0.14, (random() - 0.5) * 0.14]);

// Pairing links, as Vault draws them, and texts from 1 to 213 bytes.
const LENGTHS = [1, 2, 5, 9, 14, 20, 26, 27, 34, 42, 43, 50, 62, 63, 75, 84, 85, 95, 106, 107, 115, 122, 123, 138, 152, 153, 166, 180, 181, 196, 212, QR_MAX_BYTES];
const texts = () => [...LENGTHS.map(word), link(), link(), link(), 'Contraseña', 'Vault '.repeat(8)];

const KINDS = {
  straight: (qr) => draw(qr),
  'turned 90': (qr) => draw(qr, { turn: 90 }),
  'turned 180': (qr) => draw(qr, { turn: 180 }),
  'turned 270': (qr) => draw(qr, { turn: 270 }),
  'turned 7': (qr) => draw(qr, { turn: 7 }),
  'turned 20': (qr) => draw(qr, { turn: 20 }),
  'turned 45': (qr) => draw(qr, { turn: 45 }),
  perspective: (qr) => draw(qr, { skew: lean() }),
  '3 px a module': (qr) => draw(qr, { px: 3 }),
  '8 px a module': (qr) => draw(qr, { px: 8 }),
  '12 px a module': (qr) => draw(qr, { px: 12 }),
  blurred: (qr) => blur(draw(qr, { px: 6 }), 2),
  noise: (qr) => change(draw(qr), (v) => v + (random() - 0.5) * 140),
  'uneven light': (qr) => { const p = draw(qr); return change(p, (v, x, y) => v * (0.3 + 0.7 * ((x + y) / (p.width + p.height)))); },
  'low contrast': (qr) => draw(qr, { dark: 105, light: 150 }),
  '5 % damaged': (qr) => draw(qr, { modules: damaged(qr) }),
  'inverted, turned back by the reader\'s caller': (qr) => change(change(draw(qr), (v) => 255 - v), (v) => 255 - v),
};

for (const [name, picture] of Object.entries(KINDS)) {
  test(`reads: ${name}`, () => {
    let ok = 0, wrong = 0;
    // A 5 % smudge is more than the smallest symbol's correction covers (4 of its 26 codewords), so version 1 is counted apart there.
    const all = texts(), small = name === '5 % damaged' ? all.filter((text) => encodeQr(text).version === 1) : [], list = all.filter((text) => !small.includes(text)), missed = [];
    if (small.length) console.log(`${name}, version 1: ${small.filter((text) => read(picture(encodeQr(text))) === text).length}/${small.length}`);
    for (const text of list) {
      const got = read(picture(encodeQr(text)));
      if (got === text) ok++; else { missed.push(`v${encodeQr(text).version}`); if (got !== null) wrong++; }
    }
    console.log(`${name}: ${ok}/${list.length}${missed.length ? ' missed ' + missed.join(' ') : ''}`);
    assert.equal(wrong, 0, 'never a wrong or partial text');
    if (name === 'straight') assert.equal(ok, list.length); else assert.ok(ok >= Math.ceil(list.length * 0.95), `${ok} of ${list.length}`);
  });
}

test('every version and every mask are read', () => {
  const versions = new Set(), masks = new Set();
  for (let n = 1; n <= QR_MAX_BYTES; n += 3) {
    const text = word(n), qr = encodeQr(text);
    versions.add(qr.version); masks.add(qr.mask);
    assert.equal(read(draw(qr, { px: 3 })), text);
  }
  console.log(`versions ${[...versions].sort((a, b) => a - b).join(' ')}; masks ${[...masks].sort().join(' ')}`);
  assert.equal(versions.size, 10);
  assert.equal(masks.size, 8);
});

// Pictures made to cost: a field of finder marks, and symbols with real corners and timing lines whose data is noise.
test('a hostile picture gives null within the time it is given', () => {
  const S = 640, mark = (u, v) => { const m = Math.max(Math.abs(u - 3), Math.abs(v - 3)); return m <= 3 && m !== 2; };
  const field = (px) => (x, y) => { const p = 8 * px, u = Math.floor((x % p) / px), v = Math.floor((y % p) / px); return u < 7 && v < 7 && mark(u, v); };
  const fake = (n, px, timing) => {
    const cells = Array.from({ length: n * n }, () => random() < 0.5);
    return (x, y) => {
      const u = Math.floor((x - 40) / px), v = Math.floor((y - 40) / px);
      if (u < 0 || v < 0 || u >= n || v >= n) return false;
      for (const [a, b] of [[0, 0], [n - 7, 0], [0, n - 7]]) if (u >= a - 1 && u <= a + 7 && v >= b - 1 && v <= b + 7) return mark(u - a, v - b);
      if (timing && (u === 6 || v === 6)) return (u + v) % 2 === 0;
      return cells[v * n + u];
    };
  };
  for (const picture of [field(1), field(2), field(3), fake(57, 9, false), fake(57, 9, true), fake(37, 12, true)]) {
    const data = rgba({ grey: new Float64Array(S * S).map((_, i) => (picture(i % S, Math.floor(i / S)) ? 0 : 255)), width: S, height: S });
    let asked = 0;
    // A clock that moves 10 ms each time it is read: once the time is up, nothing more is tried.
    assert.equal(readQr(data, S, S, () => (asked++) * 10), null);
    assert.ok(asked <= 18, `${asked} readings of the clock`);
  }
  // A picture that is right is read by its first guess, however slow the device.
  const text = link(), p = draw(encodeQr(text), { px: 5, turn: 7 });
  let late = 0;
  assert.equal(readQr(rgba(p), p.width, p.height, () => (late++) * 1e6), text);
});

test('no code, half a code and noise give null', () => {
  const blank = (v) => ({ grey: new Float64Array(400 * 400).fill(v), width: 400, height: 400 });
  assert.equal(read(blank(255)), null);
  assert.equal(read(blank(0)), null);
  for (let i = 0; i < 5; i++) {
    const noise = { grey: new Float64Array(400 * 400).map(() => (random() < 0.5 ? 0 : 255)), width: 400, height: 400 };
    assert.equal(read(noise), null);
    const blocks = Array.from({ length: 80 * 80 }, () => (random() < 0.5 ? 0 : 255));
    assert.equal(read({ grey: new Float64Array(400 * 400).map((_, k) => blocks[Math.floor(k / 400 / 5) * 80 + Math.floor((k % 400) / 5)]), width: 400, height: 400 }), null);
  }
  for (const text of [word(5), link(), word(180)]) {
    const p = draw(encodeQr(text), { px: 5 });
    assert.equal(read(change(p, (v, x) => (x > p.width / 2 ? 255 : v))), null, 'the right half is gone');
    assert.equal(read(change(p, (v, x, y) => (y > p.height / 2 ? 255 : v))), null, 'the lower half is gone');
    // An inverted picture is read only once it is turned back.
    assert.equal(read(change(p, (v) => 255 - v)), null);
  }
  assert.equal(readQr(new Uint8ClampedArray(4), 1, 1), null);
});
