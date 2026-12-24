// What OMKit's programs for the image engine compute, as formulas on plain arrays: the reference test_rawfx.mjs holds
// the programs' results on the engine's emulator against. The formulas come from the headers' descriptions
// (src/core/include/omk_fxbh.h, omk_fxlens.h, omk_fxsx.h and fxraw.c's st_mix; Apache-2.0). Where a header leaves the
// rounding open, the one here is the one the emulator's results have (X on the emulator, not on a camera): half to even
// at every step. A plane is {data, pitch} in 16-bit cells.
const sat = (x) => (x < 0 ? 0 : x > 65535 ? 65535 : x);
const clamp = (x, a, z) => (x < a ? a : x > z ? z : x);
// a / b to the nearest, ties to even
export const even = (a, b) => { const q = Math.floor(a / b), r = a - q * b; return 2 * r > b || (2 * r === b && q % 2) ? q + 1 : q; };

// the twelve-bit pixels of a packed row: 10 to 16 bytes, the first in the low bits
export function unpackRow(b, n) {
  const out = new Uint16Array(n);
  for (let i = 0; i < n; i++) { const o = Math.floor(i / 10) * 16 + ((i % 10) >> 1) * 3; out[i] = i % 2 ? (b[o + 1] >> 4) | (b[o + 2] << 4) : b[o] | ((b[o + 1] & 15) << 8); }
  return out;
}

// FXK: four rows of pixels -> [plane][cell], a cell the sum of its 4 pixels of a colour (R, Gr, Gb, B)
export const cells = (rows, n) => [0, 1, 2, 3].map((p) => Uint16Array.from({ length: n }, (_, c) => {
  const i = p >> 1, j = p & 1;
  return rows[i][4 * c + j] + rows[i][4 * c + j + 2] + rows[i + 2][4 * c + j] + rows[i + 2][4 * c + j + 2];
}));

// FXG: a gaussian down, then across; the edge's cell again outside; each tap's product rounded by itself (Q15)
export function gauss({ data, pitch }, rows, cols, taps) {
  const pass = (at) => (y, x) => { let s = 0; for (let d = 1 - taps.length; d < taps.length; d++) s += even(at(y, x, d) * taps[Math.abs(d)], 32768); return sat(s); };
  const grid = (f) => Array.from({ length: rows }, (_, y) => Uint16Array.from({ length: cols }, (_, x) => f(y, x)));
  const down = grid(pass((y, x, d) => data[clamp(y + d, 0, rows - 1) * pitch + x]));
  return grid(pass((y, x, d) => down[y][clamp(x + d, 0, cols - 1)]));
}

// FXO as omk_fxlens.h has it: the taps {d, dy, w} on the cells (y + dy, x + d) and, for d > 0, (y + dy, x - d)
export function rays({ data, pitch }, rows, cols, taps) {
  const at = (y, x) => (y < 0 || x < 0 || y >= rows || x >= cols ? 0 : data[y * pitch + x]);
  return Array.from({ length: rows }, (_, y) => Uint16Array.from({ length: cols }, (_, x) => {
    let s = 0;
    for (const { d, dy, w } of taps) { s += even(at(y + dy, x + d) * w, 32768); if (d) s += even(at(y + dy, x - d) * w, 32768); }
    return sat(s);
  }));
}

// FXU: a pixel's place between the cells when `by` cells are one: [cell, eighths]
const between = (p) => { const c = 2 * p - 3, i = Math.floor(c / 8); return [i, c - 8 * i]; };
// FXU: target + the bilinear enlargement by 4 times gain / 2^shift, not rounded on the way (the program is within 2)
export function enlarge({ data, pitch }, rows, cols, target, y, x, gain, shift) {
  const [i, f] = between(y), [j, g] = between(x), at = (r, c) => data[clamp(r, 0, rows - 1) * pitch + clamp(c, 0, cols - 1)];
  const v = (8 - f) * ((8 - g) * at(i, j) + g * at(i, j + 1)) + f * ((8 - g) * at(i + 1, j) + g * at(i + 1, j + 1));
  return Math.min(65535, target + (v * gain) / (64 * 2 ** shift));
}

// The bilinear enlargement of (M - M0) / 4 at pixel (y, x) of the area. A cell where M is below M0 counts 0 (the
// programs' subtraction is unsigned and stops at 0)
function lift(m, m0, y, x) {
  const cy = y >> 2, cx = x >> 2, ny = cy + (y & 2 ? 1 : -1), nx = cx + (x & 2 ? 1 : -1);
  const at = (r, c) => even(Math.max(0, m(r, c) - m0(r, c)), 4), down = (c) => even(3 * at(cy, c) + at(ny, c), 4);
  return even(3 * down(cx) + down(nx), 4);
}
// FXM: RAW + the enlargement, to white at most: it makes a pixel brighter, never darker
export const mix = (raw, m, m0, y, x, white) => Math.min(white, raw + lift(m, m0, y, x));
// FXN (Caduceus's core, tools/mixdark.py): FXM with its last addition a subtraction, to 0 at least
export const darken = (raw, m, m0, y, x) => Math.max(0, raw - lift(m, m0, y, x));
