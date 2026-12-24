// Pictures into and out of the RAW that host/rawfx.mjs works on (12 bits, R Gr / Gb B, 10 pixels in 16 bytes): a drawn
// night scene or a picture turned into a RAW, and a plain development to look at one. Neither is the camera's: the RAW
// has no noise and no lens, and the development is black, white balance, the 2x2 cells as pixels and the sRGB curve
// (H-RAWFX-DEV). Compare two developments with each other, not with a camera's JPEG.
import { RAW } from './rawfx.mjs';

export const BLACK = 256;
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => (v <= 10.31475 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4));

export function packRow(px, out, at) {
  for (let i = 0; i < px.length; i += 2) {
    const o = at + Math.floor(i / 10) * 16 + ((i % 10) >> 1) * 3, a = px[i], b = px[i + 1];
    out[o] = a & 255; out[o + 1] = (a >> 8) | ((b & 15) << 4); out[o + 2] = b >> 4;
  }
}
export function unpackRow(b, at, px) {
  for (let i = 0; i < px.length; i += 2) {
    const o = at + Math.floor(i / 10) * 16 + ((i % 10) >> 1) * 3;
    px[i] = b[o] | ((b[o + 1] & 15) << 8); px[i + 1] = (b[o + 1] >> 4) | (b[o + 2] << 4);
  }
}

// light(u, v, out): linear light at u, v (0..1 over the area) into out[0..2], 1 the white of a neutral subject. rows: the
// RAW's first rows alone (host/rawfx.mjs shortPlan)
export function rawOf(light, { wb = [256, 220], rows = RAW.rows } = {}) {
  const raw = new Uint8Array(RAW.pitch * rows), px = new Uint16Array(RAW.width), c = [0, 0, 0], range = RAW.white - BLACK;
  const gain = [128 / wb[0], 1, 128 / wb[1]];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < RAW.width; x++) {
      const k = (y & 1) + (x & 1);
      light((x - RAW.x) / RAW.w, (y - RAW.y) / RAW.h, c);
      px[x] = Math.min(RAW.white, Math.round(BLACK + range * Math.max(0, c[k]) * gain[k]));
    }
    packRow(px, raw, y * RAW.pitch);
  }
  return raw;
}

// A picture (w x h, RGBA) over the whole area, its middle cut to 4:3
export function pictureLight({ w, h, rgba }) {
  const s = Math.max(RAW.w / w, RAW.h / h), ox = (w - RAW.w / s) / 2, oy = (h - RAW.h / s) / 2;
  return (u, v, c) => {
    const x = Math.min(w - 1.001, Math.max(0, ox + (u * RAW.w) / s - 0.5)), y = Math.min(h - 1.001, Math.max(0, oy + (v * RAW.h) / s - 0.5));
    const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, o = 4 * (j * w + i);
    for (let k = 0; k < 3; k++) c[k] = (1 - g) * ((1 - f) * LINEAR[rgba[o + k]] + f * LINEAR[rgba[o + 4 + k]]) + g * ((1 - f) * LINEAR[rgba[o + 4 * w + k]] + f * LINEAR[rgba[o + 4 * w + 4 + k]]);
  };
}

// The drawn scene: a dusk sky, houses with lit windows, a bright shop front and small lamps far above white
const LAMPS = [[0.16, 0.3, 0.0035, 40], [0.36, 0.42, 0.0025, 25], [0.62, 0.2, 0.005, 60], [0.83, 0.36, 0.003, 30], [0.92, 0.62, 0.002, 20]];
export function nightLight(u, v, c) {
  const sky = 0.01 + 0.05 * v;
  c[0] = sky * 0.7; c[1] = sky * 0.8; c[2] = sky * 1.3;
  const house = Math.floor(u * 6), top = 0.45 + 0.12 * Math.sin(house * 2.3), hx = u * 6 - house;
  if (v > top) {
    c[0] = 0.02; c[1] = 0.017; c[2] = 0.015;
    const wx = hx * 4, wy = (v - top) * 14, col = Math.floor(wx), row = Math.floor(wy);
    if (col >= 1 && col < 3 && row >= 1 && row < 5 && wx - col > 0.2 && wx - col < 0.8 && wy - row > 0.25 && wy - row < 0.85 && (house * 7 + col * 3 + row * 5) % 4 < 2) { c[0] = 0.9; c[1] = 0.6; c[2] = 0.25; }
  }
  if (u > 0.4 && u < 0.6 && v > 0.8 && v < 0.93) { c[0] = 2.2; c[1] = 2; c[2] = 1.7; }
  if (v > 0.95) { c[0] = c[1] = c[2] = 0.06; }
  for (const [x, y, r, k] of LAMPS) if ((u - x) ** 2 + ((v - y) * 0.75) ** 2 < r * r) { c[0] = k; c[1] = k * 0.85; c[2] = k * 0.6; }
}

// develop(raw, {wb, scale}) -> {w, h, rgba}: scale 2x2 cells to a pixel, averaged
export function develop(raw, { wb = [256, 220], scale = 2 } = {}) {
  const w = Math.floor(RAW.w / 2 / scale), h = Math.floor(RAW.h / 2 / scale), rgba = new Uint8Array(4 * w * h), px = new Uint16Array(RAW.width);
  const range = (RAW.white - BLACK) * scale * scale, gain = [wb[0] / 128, 0.5, wb[1] / 128], sum = new Float64Array(3 * w);
  for (let y = 0; y < h; y++) {
    sum.fill(0);
    for (let r = 0; r < 2 * scale; r++) {
      unpackRow(raw, (RAW.y + 2 * scale * y + r) * RAW.pitch, px);
      for (let x = 0; x < 2 * scale * w; x++) sum[3 * Math.floor(x / 2 / scale) + (r & 1) + (x & 1)] += px[RAW.x + x] - BLACK;
    }
    for (let x = 0; x < w; x++) {
      for (let k = 0; k < 3; k++) {
        const v = Math.min(1, Math.max(0, (sum[3 * x + k] * gain[k]) / range));
        rgba[4 * (y * w + x) + k] = Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
      }
      rgba[4 * (y * w + x) + 3] = 255;
    }
  }
  return { w, h, rgba };
}

// What changed between two RAWs, in the area: pixels up and down, and the most either way
export function changes(a, b) {
  const p = new Uint16Array(RAW.width), q = new Uint16Array(RAW.width), r = { up: 0, down: 0, most: 0, least: 0, pixels: RAW.w * RAW.h };
  for (let y = RAW.y; y < RAW.y + RAW.h; y++) {
    unpackRow(a, y * RAW.pitch, p); unpackRow(b, y * RAW.pitch, q);
    for (let x = RAW.x; x < RAW.x + RAW.w; x++) { const d = q[x] - p[x]; if (d > 0) r.up++; else if (d < 0) r.down++; r.most = Math.max(r.most, d); r.least = Math.min(r.least, d); }
  }
  return r;
}
