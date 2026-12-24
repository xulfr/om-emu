// How close the emulator's effect in RAW (host/rawfx.mjs) is to a camera's. A RAW + JPEG press with an effect on gives
// both sides at once: OMKit never writes the .ORF's data (fxraw.c), so the .ORF is the picture without the effect and the
// JPEG the one with it. The emulator works on the .ORF; the JPEG is what the camera made of the same exposure.
//
// The camera's development is not known here, so it is fitted: where the picture lies (shift, scale, distortion), a 3x3
// colour matrix that keeps white, and a curve for each colour (H-PHOTODEV). The fit uses a press with the effect off, or
// without one the parts of the picture where the emulator expects no effect. Both pictures are compared in cells of 8x8
// JPEG pixels, in the JPEG's own 0..255 codes:
//   camera's effect    the JPEG with the effect - the fitted development of its .ORF
//   emulator's effect  the fitted development of the emulator's RAW - that of the .ORF
// The first holds the fit's own error and the picture's noise too: `floor` is their size, measured where the emulator
// expects nothing. An effect not well above it cannot be judged.
import { RAW } from './rawfx.mjs';
import { unpackRow, BLACK } from './rawpic.mjs';
import { PhotoError } from './orf.mjs';

const CELL = 8, STEP = 4;                           // a JPEG block; the RAW's grid here, in pixels
const EDGE = 2;                                     // cells left out at the picture's sides

// ---- A baseline JPEG's 8x8 blocks, each its mean colour ----
// Its DC alone, so a 20 MP picture takes seconds. Chroma of a coarser grid is repeated.
const table = (bits, vals) => {                     // by the next 16 bits: length << 8 | symbol
  const t = new Uint16Array(65536);
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++, code <<= 1) for (let i = 0; i < bits[len - 1]; i++, code++) t.fill((len << 8) | vals[k++], code << (16 - len), (code + 1) << (16 - len));
  return t;
};
export function jpegCells(b) {
  const u16 = (o) => (b[o] << 8) | b[o + 1], fail = (why) => { throw new PhotoError(`the JPEG: ${why}`); };
  if (b[0] !== 0xff || b[1] !== 0xd8) fail('it does not start as one');
  const q0 = [], dc = [], ac = [];
  let frame = null, every = 0, o = 2;
  for (; ;) {
    if (o + 4 > b.length || b[o] !== 0xff) fail(`no marker at ${o}`);
    const m = b[o + 1], end = o + 2 + u16(o + 2);
    if (m === 0xff) { o++; continue; }
    if (end > b.length || u16(o + 2) < 2) fail('it ends inside its head');
    if (m === 0xdb) for (let p = o + 4; p < end; p += (b[p] >> 4 ? 129 : 65)) q0[b[p] & 15] = b[p] >> 4 ? u16(p + 1) : b[p + 1];
    else if (m === 0xc4) for (let p = o + 4; p < end;) { const bits = b.subarray(p + 1, p + 17), n = bits.reduce((a, x) => a + x, 0); (b[p] >> 4 ? ac : dc)[b[p] & 15] = table(bits, b.subarray(p + 17, p + 17 + n)); p += 17 + n; }
    else if (m === 0xc0 || m === 0xc1) frame = { height: u16(o + 5), width: u16(o + 7), parts: Array.from({ length: b[o + 9] }, (_, i) => ({ id: b[o + 10 + 3 * i], h: b[o + 11 + 3 * i] >> 4, v: b[o + 11 + 3 * i] & 15, q: b[o + 12 + 3 * i], pred: 0 })) };
    else if (m >= 0xc2 && m <= 0xcf && m !== 0xc8 && m !== 0xcc) fail('not baseline');
    else if (m === 0xdd) every = u16(o + 4);
    else if (m === 0xda) { o += 4; break; }
    o = end;
  }
  if (!frame || frame.parts.length !== 3 || b[o] !== 3) fail('not three colours in one scan');
  const scan = [0, 1, 2].map((i) => ({ part: frame.parts.find((x) => x.id === b[o + 1 + 2 * i]), dc: dc[b[o + 2 + 2 * i] >> 4], ac: ac[b[o + 2 + 2 * i] & 15] }));
  if (scan.some((s) => !s.part || !s.dc || !s.ac)) fail('a table is missing');
  const H = Math.max(...frame.parts.map((c) => c.h)), V = Math.max(...frame.parts.map((c) => c.v)), mx = Math.ceil(frame.width / (8 * H)), my = Math.ceil(frame.height / (8 * V));
  for (const c of frame.parts) { c.w = mx * c.h; c.mean = new Float32Array(c.w * my * c.v); }
  let p = o + 10, acc = 0, have = 0;
  const fill = () => { while (have <= 16) { let x = 0; if (p < b.length) { if (b[p] !== 0xff) x = b[p++]; else if (b[p + 1] === 0) { x = 0xff; p += 2; } } acc = ((acc & 0xffff) << 8) | x; have += 8; } };
  const symbol = (t) => { fill(); const e = t[(acc >>> (have - 16)) & 0xffff]; if (!e) fail('a code outside its table'); have -= e >> 8; return e & 255; };
  const take = (n) => { if (!n) return 0; fill(); have -= n; const v = (acc >>> have) & ((1 << n) - 1); return v < 1 << (n - 1) ? v - (1 << n) + 1 : v; };
  for (let i = 0; i < mx * my; i++) {
    if (every && i && i % every === 0) {
      acc = 0; have = 0;
      if (b[p] !== 0xff || (b[p + 1] & 0xf8) !== 0xd0) fail('a restart mark is missing');
      p += 2; for (const c of frame.parts) c.pred = 0;
    }
    const x = i % mx, y = (i - x) / mx;
    for (const { part: c, dc: d, ac: a } of scan) for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) {
      c.pred += take(symbol(d));
      c.mean[(y * c.v + v) * c.w + x * c.h + h] = (c.pred * q0[c.q]) / 8 + 128;
      for (let k = 1; k < 64;) { const s = symbol(a), n = s & 15; if (!n && s !== 0xf0) break; k += (s >> 4) + 1; if (n) take(n); }
    }
  }
  if (p >= b.length) fail('it ends before its last block');
  const w = Math.floor(frame.width / 8), h = Math.floor(frame.height / 8), rgb = new Float32Array(3 * w * h);
  const at = (c, x, y) => c.mean[Math.floor((y * c.v) / V) * c.w + Math.floor((x * c.h) / H)];
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 3) {
    const [Y, cb, cr] = frame.parts.map((c, k) => at(c, x, y) - (k ? 128 : 0));
    rgb[i] = Y + 1.402 * cr; rgb[i + 1] = Y - 0.344136 * cb - 0.714136 * cr; rgb[i + 2] = Y + 1.772 * cb;
    for (let k = i; k < i + 3; k++) rgb[k] = Math.min(255, Math.max(0, rgb[k]));
  }
  return { w, h, rgb };
}

// ---- The RAW's light, balanced and up to white, on a grid of 4x4 pixels ----
export function rawLight(raw, { wb, levels = null }) {
  const w = RAW.w / STEP, h = Math.floor((raw.length / RAW.pitch - RAW.y) / STEP), rgb = new Float32Array(3 * w * h), px = new Uint16Array(RAW.width);
  const black = levels ?? [BLACK, BLACK, BLACK, BLACK], gain = [wb[0] / 128, 1, wb[1] / 128], n = [STEP * STEP / 4, STEP * STEP / 2, STEP * STEP / 4];
  for (let y = 0; y < h * STEP; y++) {
    unpackRow(raw, (RAW.y + y) * RAW.pitch, px);
    const o = 3 * w * Math.floor(y / STEP);
    for (let x = 0; x < RAW.w; x++) {
      const k = (y & 1) + (x & 1), b = black[2 * (y & 1) + (x & 1)];
      rgb[o + 3 * Math.floor(x / STEP) + k] += Math.min(1, ((px[RAW.x + x] - b) / (RAW.white - b)) * gain[k]) / n[k];
    }
  }
  return { w, h, rgb };
}

// The light at the JPEG's cells: the mean over a cell's place. place: {dx, dy (pixels), scale, bend}: a point's distance
// from the middle times scale + bend r^2, r 1 at a corner
const PLACE = { dx: 0, dy: 0, scale: 1, bend: 0 };
export function sample(light, { w, h }, place = PLACE) {
  const out = new Float32Array(3 * w * h), k = CELL / STEP, cx = (w - 1) / 2, cy = (h - 1) / 2, r2 = cx * cx + cy * cy, ox = (light.w / k - w) / 2, oy = (light.h / k - h) / 2;
  const box = blur(light, k);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 3) {
    const u = x - cx, v = y - cy, s = place.scale + (place.bend * (u * u + v * v)) / r2;
    const fx = Math.min(light.w - k, Math.max(0, (cx + ox + u * s) * k + place.dx / STEP)), fy = Math.min(light.h - k, Math.max(0, (cy + oy + v * s) * k + place.dy / STEP));
    const ix = Math.min(light.w - k - 1, Math.floor(fx)), iy = Math.min(light.h - k - 1, Math.floor(fy)), a = fx - ix, b = fy - iy, o = 3 * (iy * light.w + ix), below = o + 3 * light.w;
    for (let c = 0; c < 3; c++) out[i + c] = (1 - b) * ((1 - a) * box[o + c] + a * box[o + 3 + c]) + b * ((1 - a) * box[below + c] + a * box[below + 3 + c]);
  }
  return out;
}
const boxes = new WeakMap();
function blur(light, k) {                            // the mean of k x k from each place on, kept
  if (boxes.has(light)) return boxes.get(light);
  const { w, h, rgb } = light, out = new Float32Array(rgb.length);
  for (let y = 0; y + k <= h; y++) for (let x = 0; x + k <= w; x++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += rgb[3 * ((y + j) * w + x + i) + c];
    out[3 * (y * w + x) + c] = s / (k * k);
  }
  boxes.set(light, out);
  return out;
}

// ---- The fit ----
const KNOTS = 48, knotOf = (v) => Math.sqrt(Math.min(1, Math.max(0, v))) * (KNOTS - 1);     // closer in the shadows
const curveAt = (t, v) => { const p = knotOf(v), i = Math.min(KNOTS - 2, Math.floor(p)); return t[i] + (p - i) * (t[i + 1] - t[i]); };
const mixed = (m, l, i, c) => m[c][0] * l[i] + m[c][1] * l[i + 1] + m[c][2] * l[i + 2];
// Is the curve known at this cell's light, in all three colours: a tone the fitted picture hardly has is a guess
const HELD = 20;
const known = (dev, l, i) => [0, 1, 2].every((c) => dev.curves[c].held[Math.min(KNOTS - 2, Math.floor(knotOf(mixed(dev.matrix, l, i, c))))] >= HELD);
export function develop(dev, light) {
  const out = new Float32Array(light.length);
  for (let i = 0; i < light.length; i += 3) for (let c = 0; c < 3; c++) out[i + c] = curveAt(dev.curves[c], mixed(dev.matrix, light, i, c));
  return out;
}
// solve A x = b, a small symmetric system, a little of its diagonal added
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r.map((v, j) => (i === j ? v * (1 + 1e-6) + 1e-9 : v)), b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]];
    for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let k = i; k <= n; k++) M[r][k] -= f * M[i][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
// the curve through the picture's codes by light: straight between the knots, least squares, a smooth one where few
// cells are, never falling
function curveOf(light, m, codes, c, use) {
  const A = Array.from({ length: KNOTS }, () => new Float64Array(KNOTS)), b = new Float64Array(KNOTS), held = new Float64Array(KNOTS - 1);
  for (let i = 0; i < light.length; i += 3) {
    const w = use[i / 3]; if (!w) continue;
    const p = knotOf(mixed(m, light, i, c)), k = Math.min(KNOTS - 2, Math.floor(p)), f = p - k;
    held[k] += w; A[k][k] += w * (1 - f) ** 2; A[k][k + 1] += w * f * (1 - f); A[k + 1][k] += w * f * (1 - f); A[k + 1][k + 1] += w * f * f;
    b[k] += w * (1 - f) * codes[i + c]; b[k + 1] += w * f * codes[i + c];
  }
  for (let k = 1; k < KNOTS - 1; k++) for (const [i, u] of [[-1, 1], [0, -2], [1, 1]]) for (const [j, v] of [[-1, 1], [0, -2], [1, 1]]) A[k + i][k + j] += 2 * u * v;
  const t = solve(A.map((r) => [...r]), [...b]);
  t.held = held;
  for (let k = 1; k < KNOTS; k++) t[k] = Math.max(t[k], t[k - 1]);
  return t;
}
const inside = (g, i) => { const x = i % g.w, y = (i - x) / g.w; return x >= EDGE && y >= EDGE && x < g.w - EDGE && y < g.h - EDGE; };

// fitDevelopment(light, picture, use) -> {place, matrix, curves, error}: picture {w, h, rgb} from jpegCells; use(i): is
// cell i free of the effect. Rounds of the curve, the matrix, and the place, each by least squares with outliers held
export function fitDevelopment(light, picture, use = () => true, { rounds = 10 } = {}) {
  const n = picture.w * picture.h, codes = picture.rgb, free = Uint8Array.from({ length: n }, (_, i) => (inside(picture, i) && use(i) ? 1 : 0));
  const count = free.reduce((a, x) => a + x, 0);
  if (count < 2000) throw new PhotoError(`only ${count} cells of the picture are free of the effect: a press with the effect off is needed`);
  let place = { ...PLACE }, matrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], curves, weight = Float32Array.from(free), error = Infinity;
  for (let round = 0; ; round++) {
    const l = sample(light, picture, place);
    curves = [0, 1, 2].map((c) => curveOf(l, matrix, codes, c, weight));
    const d = develop({ matrix, curves }, l), rest = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) if (free[i]) { let s = 0; for (let c = 0; c < 3; c++) s += (codes[3 * i + c] - d[3 * i + c]) ** 2; rest[i] = Math.sqrt(s / 3); sum += rest[i] ** 2; }
    error = Math.sqrt(sum / count);
    const typical = Float32Array.from(rest.filter((_, i) => free[i])).sort()[count >> 1] + 0.3;
    weight = Float32Array.from({ length: n }, (_, i) => (free[i] ? 1 / Math.max(1, rest[i] / (2 * typical)) : 0));
    if (round === rounds) return { place, matrix, curves, error };
    // the matrix: a row keeps the sum 1, so two numbers a colour
    const slope = (c, v) => (curveAt(curves[c], v + 0.004) - curveAt(curves[c], Math.max(0, v - 0.004))) / (v < 0.004 ? v + 0.004 : 0.008);
    matrix = matrix.map((row, c) => {
      const [p, q] = [0, 1, 2].filter((k) => k !== c), A = [[0, 0], [0, 0]], b = [0, 0];
      for (let i = 0; i < n; i++) {
        const o = 3 * i; if (!weight[i] || Math.max(l[o], l[o + 1], l[o + 2]) > 0.95) continue;
        const s = slope(c, mixed(matrix, l, o, c)), g = [s * (l[o + p] - l[o + c]), s * (l[o + q] - l[o + c])], r = codes[o + c] - d[o + c];
        for (let u = 0; u < 2; u++) { b[u] += weight[i] * g[u] * r; for (let v = 0; v < 2; v++) A[u][v] += weight[i] * g[u] * g[v]; }
      }
      const step = solve(A, b).map((v) => Math.max(-0.3, Math.min(0.3, v))), out = row.slice();
      out[p] += step[0]; out[q] += step[1]; out[c] -= step[0] + step[1];
      return out;
    });
    // the place, on green
    const keys = ['dx', 'dy', 'scale', 'bend'], by = [2, 2, 0.002, 0.002], A = keys.map(() => [0, 0, 0, 0]), b = [0, 0, 0, 0];
    const moved = keys.map((k, j) => develop({ matrix, curves }, sample(light, picture, { ...place, [k]: place[k] + by[j] }))), now = develop({ matrix, curves }, l);
    for (let i = 0; i < n; i++) if (weight[i]) {
      const o = 3 * i + 1, g = moved.map((m) => m[o] - now[o]), r = codes[o] - now[o];
      for (let u = 0; u < 4; u++) { b[u] += weight[i] * g[u] * r; for (let v = 0; v < 4; v++) A[u][v] += weight[i] * g[u] * g[v]; }
    }
    solve(A, b).forEach((v, j) => { place = { ...place, [keys[j]]: place[keys[j]] + by[j] * Math.max(-3, Math.min(3, v)) }; });
  }
}

// ---- The comparison ----
// compareEffect({on: {light, after, picture}, off: {light, picture} | null}): light the .ORF's rawLight, after the
// emulator's, picture the JPEG's cells -> {numbers, maps: {camera, emulator, picture, predicted}, w, h}
const NONE = 0.25;                                  // codes: the emulator expects no effect below
const WHITE = 245;                                  // a cell whiter than this in either picture hides how strong the effect is
const SEEN = 2;                                     // and one worth measuring above
export function compareEffect({ on, off = null }) {
  const g = on.picture, n = g.w * g.h;
  if (Math.abs(g.w * CELL - on.light.w * STEP) > 2 * CELL || Math.abs(g.h * CELL - on.light.h * STEP) > 2 * CELL) throw new PhotoError(`a JPEG of about ${g.w * CELL} x ${g.h * CELL}: it must be the full size, ${on.light.w * STEP} x ${on.light.h * STEP}, uncropped`);
  if (off && (off.picture.w !== g.w || off.picture.h !== g.h)) throw new PhotoError('the two JPEGs are not of one size');
  const plain = sample(on.light, g), lit = sample(on.after, g), grown = new Uint8Array(n);
  // where the effect may be, with two cells round it: the place is not known yet
  for (let i = 0; i < n; i++) {
    if (![0, 1, 2].some((c) => Math.abs(lit[3 * i + c] - plain[3 * i + c]) > 2e-4)) continue;
    const x = i % g.w, y = (i - x) / g.w;
    for (let v = Math.max(0, y - 2); v <= Math.min(g.h - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(g.w - 1, x + 2); u++) grown[v * g.w + u] = 1;
  }
  const dev = off ? fitDevelopment(off.light, off.picture) : fitDevelopment(on.light, g, (i) => !grown[i]);
  const from = sample(on.light, g, dev.place), to = sample(on.after, g, dev.place), before = develop(dev, from), predicted = develop(dev, to);
  // one scene in both presses: the fit's error at a place is in both, and is taken off
  let same = false, own = null;
  if (off) {
    own = develop(dev, sample(off.light, g, dev.place));
    let s = 0; for (let i = 0; i < 3 * n; i++) s += (own[i] - before[i]) ** 2;
    same = Math.sqrt(s / (3 * n)) < 3;
  }
  const camera = new Float32Array(3 * n), emulator = new Float32Array(3 * n);
  for (let i = 0; i < 3 * n; i++) { camera[i] = g.rgb[i] - before[i] - (same ? off.picture.rgb[i] - own[i] : 0); emulator[i] = predicted[i] - before[i]; }
  // the numbers: over the cells where the emulator expects something, and the floor over the others
  const at = { seen: 0, none: 0, guess: 0, white: 0 }, t = { cc: 0, ee: 0, ce: 0, rest: 0, floor: 0 }, colour = [0, 1, 2].map(() => ({ ce: 0, ee: 0 }));
  for (let i = 0; i < n; i++) {
    if (!inside(g, i)) continue;
    const e = Math.max(...[0, 1, 2].map((c) => Math.abs(emulator[3 * i + c])));
    if (e < NONE) { at.none++; for (let c = 0; c < 3; c++) t.floor += camera[3 * i + c] ** 2; }
    if (e < SEEN) continue;
    if (!known(dev, from, 3 * i) || !known(dev, to, 3 * i)) { at.guess++; continue; }
    if ([0, 1, 2].some((c) => Math.max(g.rgb[3 * i + c], predicted[3 * i + c]) > WHITE)) { at.white++; continue; }
    at.seen++;
    for (let c = 0; c < 3; c++) { const x = camera[3 * i + c], y = emulator[3 * i + c]; t.cc += x * x; t.ee += y * y; t.ce += x * y; t.rest += (x - y) ** 2; colour[c].ce += x * y; colour[c].ee += y * y; }
  }
  const rms = (s, k) => (k ? Math.sqrt(s / (3 * k)) : null), floor = at.none >= 500 ? rms(t.floor, at.none) : null, size = rms(t.cc, at.seen), mean = rms(t.ee, at.seen);
  const numbers = {
    cells: at.seen, leftOut: at.guess, white: at.white, cameraEffect: size, emulatorEffect: mean, difference: rms(t.rest, at.seen), floor,
    strength: t.ee ? t.ce / t.ee : null,             // the camera's effect in units of the emulator's
    strengthByColour: colour.map((x) => (x.ee ? x.ce / x.ee : null)),
    match: t.ee && t.cc ? t.ce / Math.sqrt(t.ee * t.cc) : null,        // of the two shapes, whatever their strength
    explained: t.cc ? 1 - t.rest / t.cc : null,      // the part of the camera's effect the emulator's takes away
    fit: { from: off ? 'the press with the effect off' : 'the parts without an effect', error: dev.error, ...dev.place, matrix: dev.matrix }, sameScene: same,
  };
  numbers.judged = at.seen < 50 ? at.guess > at.white ? 'no: the effect makes tones the fitted picture does not have; a scene with every tone, such as a lit wall falling into shadow, is needed' : at.white ? 'no: the effect is on parts that are white already; a shorter exposure is needed' : 'no: the emulator expects no effect to measure' : floor === null ? 'no: the effect is everywhere, so the floor is not known; compare the numbers of a second press with the effect off' : mean < 3 * floor ? 'no: the effect is within three times the floor' : 'yes';
  return { numbers, maps: { camera, emulator, picture: g.rgb, predicted }, w: g.w, h: g.h };
}

// The picture for a person: the JPEG and the prediction, and under them the two effects and what is left, times `gain`
// round a middle grey -> {w, h, rgba}
export function sheet({ maps, w, h }, gain = 4) {
  const W = 3 * w + 8, H = 2 * h + 4, rgba = new Uint8Array(4 * W * H).fill(255);
  const put = (col, row, f) => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) rgba[4 * ((row * (h + 4) + y) * W + col * (w + 4) + x) + c] = Math.min(255, Math.max(0, Math.round(f(3 * (y * w + x) + c)))); };
  put(0, 0, (i) => maps.picture[i]); put(1, 0, (i) => maps.predicted[i]); put(2, 0, (i) => 128 + gain * (maps.camera[i] - maps.emulator[i]));
  put(0, 1, (i) => 128 + gain * maps.camera[i]); put(1, 1, (i) => 128 + gain * maps.emulator[i]);
  return { w: W, h: H, rgba };
}
