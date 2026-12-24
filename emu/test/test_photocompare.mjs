// The comparison of the emulator's effect with a photo (host/photocompare.mjs, host/orf.mjs, bin/photocompare.mjs): no
// firmware, no OMKit, no photo.
//
//   the .ORF    a strip this file packs by the compression's rule, read back; an uncompressed .ORF; the refusals
//   the JPEG    its blocks' means against refs/jpeg.mjs's full decode, with and without restart marks
//   a camera made here: a scene of soft shapes, a colour matrix, a curve, a shifted, scaled and bent picture, noise. The
//               comparison has to find an effect's strength when it is the emulator's, half of it, twice as wide, in
//               another place or missing, and to say so when it cannot tell
//   node emu/test/test_photocompare.mjs [--orf FILE]     (--orf: also writes a full-size compressed .ORF, for LibRaw)
import fs from 'node:fs';
import { olympusStrip, predict, readOrf, balanceOf, PhotoError } from '../host/orf.mjs';
import { jpegCells, rawLight, compareEffect, sheet } from '../host/photocompare.mjs';
import { RAW } from '../host/rawfx.mjs';
import { rawOf, unpackRow } from '../host/rawpic.mjs';
import { encodeJpeg } from '../src/lab/jpeg.mjs';
import { decodeJpeg } from '../refs/jpeg.mjs';

const random = (seed) => () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
const refused = (fn) => { try { fn(); return ''; } catch (e) { if (!(e instanceof PhotoError)) throw e; return e.message; } };

// the strip of olympusStrip's rule, written: the same state, the bits put instead of read
export function packStrip(px, width, height) {
  const out = [0, 0, 0, 0, 0, 0, 0];
  let acc = 0, have = 0;
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) { acc = (acc << 1) | ((v >> i) & 1); if (++have === 8) { out.push(acc); acc = have = 0; } } };
  for (let row = 0; row < height; row++) {
    const state = [[0, 0, 0], [0, 0, 0]];
    for (let col = 0; col < width; col++) {
      const s = state[col & 1], more = s[2] < 3 ? 2 : 0, v = px[row * width + col] - predict(px, width, row, col), low = v & 3;
      let n = 2 + more; while (s[0] >>> (n + more)) n++;
      const d = (v >> 2) - s[1], sign = d < 0 ? 1 : 0, c = sign ? ~d : d, high = c >> n;
      put((sign << 2) | low, 3);
      if (high < 12) put(1, high + 1); else { put(0, 12); put(high << 1, 16 - n); }
      put(c & ((1 << n) - 1), n);
      s[0] = c; s[1] = ((v >> 2) * 3 + s[1]) >> 5; s[2] = c > 16 ? 0 : s[2] + 1;
    }
  }
  if (have) put(0, 8 - have);
  return Uint8Array.from(out);
}

// a small .ORF: IFD0, the Exif part with the maker's note, its image processing part, the strip
export function orfFile(strip, { width = RAW.width, height = RAW.rows, wb = [250, 230], black = [256, 256, 256, 256] } = {}) {
  const b = new Uint8Array(1024 + strip.length), v = new DataView(b.buffer), text = (at, s) => b.set(new TextEncoder().encode(s), at);
  const ifd = (at, list, base = 0) => { v.setUint16(at, list.length, true); list.forEach(([tag, type, count, value], i) => { const e = at + 2 + 12 * i; v.setUint16(e, tag, true); v.setUint16(e + 2, type, true); v.setUint32(e + 4, count, true); if (type === 3 && count === 1) v.setUint16(e + 8, value, true); else if (Array.isArray(value)) value.forEach((x, k) => v.setUint16(e + 8 + 2 * k, x, true)); else v.setUint32(e + 8, value - base, true); }); };
  text(0, 'IIRO'); v.setUint32(4, 8, true); text(200, 'OM Digital Solutions'); text(230, 'OM-5MarkII');
  ifd(8, [[0x100, 3, 1, width], [0x101, 3, 1, height], [0x102, 3, 1, 16], [0x103, 3, 1, 1], [0x10f, 2, 21, 200], [0x110, 2, 11, 230], [0x111, 4, 1, 1024], [0x117, 4, 1, strip.length], [0x8769, 4, 1, 260]]);
  ifd(260, [[0x927c, 7, 400, 300]]);
  text(300, 'OM SYSTEM'); text(312, 'II'); v.setUint16(314, 4, true);
  ifd(316, [[0x2040, 13, 1, 340]], 300);
  ifd(340, [[0x100, 3, 2, wb], [0x600, 3, 4, 400]], 300); black.forEach((x, i) => v.setUint16(400 + 2 * i, x, true));
  b.set(strip, 1024);
  return b;
}

// ---- A camera made here ----
const W = 648, H = 480;                             // the RAW's grid of 4 pixels: a picture of 2592 x 1920
const scene = (x, y, c) => {                        // light at a place in pixels, soft
  const g = 0.12 + 0.1 * Math.sin(x / 210) * Math.cos(y / 160) + 0.06 * Math.sin((x + 2 * y) / 47);
  c[0] = g * (1 + 0.5 * Math.sin(x / 400)); c[1] = g; c[2] = g * (1 + 0.5 * Math.cos(y / 300));
  for (const [cx, cy, r, v] of [[700, 700, 90, 0.5], [1900, 500, 120, 0.7], [1300, 1400, 60, 3]]) { const d = Math.exp(-((((x - cx) ** 2 + (y - cy) ** 2) / (r * r)) ** 2)); for (let k = 0; k < 3; k++) c[k] = c[k] * (1 - d) + v * d; }
};
// an effect: a cross of rays round the light at 1300, 1400
const cross = (strength, width = 16, cx = 1300, cy = 1400) => (x, y) => {
  const u = Math.abs(x - cx), v = Math.abs(y - cy), ray = (along, over) => (along < 480 ? (1 - along / 480) * Math.exp(-((over / width) ** 2)) : 0);
  return strength * 0.25 * (ray(u, v) + ray(v, u));
};
const none = () => 0;
function lightOf(effect) {
  const rgb = new Float32Array(3 * W * H), c = [0, 0, 0];
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 3) for (const [dx, dy] of [[1, 1], [3, 1], [1, 3], [3, 3]]) { const px = 4 * x + dx, py = 4 * y + dy, e = effect(px, py); scene(px, py, c); for (let k = 0; k < 3; k++) rgb[i + k] += Math.min(1, c[k] + e) / 4; }
  return { w: W, h: H, rgb };
}
const TONE = (v) => 255 * (1 - Math.exp(-3.2 * v ** 0.8)) / (1 - Math.exp(-3.2)), TURN = [[1.5, -0.4, -0.1], [-0.2, 1.4, -0.2], [0, -0.5, 1.5]];
function photo(effect, { seed = 1, noise = 0.6 } = {}) {
  const w = W / 2, h = H / 2, rgb = new Float32Array(3 * w * h), c = [0, 0, 0], rnd = random(seed);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 3) {
    for (const dy of [1, 3, 5, 7]) for (const dx of [1, 3, 5, 7]) {
      const u = 8 * x + dx - 4 * w, v = 8 * y + dy - 4 * h, s = 1.002 + (0.003 * (u * u + v * v)) / (16 * (w * w + h * h)), px = 4 * w + u * s + 3, py = 4 * h + v * s - 2, e = effect(px, py);
      scene(px, py, c); for (let k = 0; k < 3; k++) c[k] = Math.min(1, c[k] + e);
      for (let k = 0; k < 3; k++) rgb[i + k] += TONE(Math.min(1, Math.max(0, TURN[k][0] * c[0] + TURN[k][1] * c[1] + TURN[k][2] * c[2]))) / 16;
    }
    for (let k = 0; k < 3; k++) rgb[i + k] += noise * (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
  }
  return { w, h, rgb };
}

export function photocompareUnits() {
  const bad = []; let checks = 0;
  const ok = (c, what) => { checks++; if (!c) bad.push(what); };
  { // the strip: a smooth picture with noise and hard edges
    const rnd = random(3), w = 200, h = 60, px = Uint16Array.from({ length: w * h }, (_, i) => { const x = i % w, y = Math.floor(i / w); return x > 120 && x < 140 ? 4095 * (rnd() < 0.5) : Math.floor(300 + 3 * x + 5 * y + 30 * rnd()); });
    const strip = packStrip(px, w, h);
    ok(olympusStrip(strip, w, h).join() === px.join(), "the ORF's strip: packed and read back");
    ok(/ends before|not the compression/.test(refused(() => olympusStrip(strip.subarray(0, strip.length >> 1), w, h))), 'the strip cut in half');
  }
  { // an uncompressed .ORF of the camera's size
    const strip = new Uint8Array(2 * RAW.width * RAW.rows), at = 2 * (1000 * RAW.width + 501); strip[at] = 0x34; strip[at + 1] = 0x02;
    const file = orfFile(strip), o = readOrf(file), px = new Uint16Array(RAW.width); unpackRow(o.raw, 1000 * RAW.pitch, px);
    ok(px[501] === 0x234 && px[500] === 0 && o.wb.join() === '250,230' && o.levels.join() === '256,256,256,256' && o.model === 'OM-5MarkII' && !o.compressed, `readOrf: ${px[501]}, ${o.wb}, ${o.levels}, ${o.model}`);
    ok(/planned for/.test(refused(() => readOrf(orfFile(new Uint8Array(8), { width: 4640, height: 3472 })))), 'readOrf: another size');
    ok(/not an .ORF/.test(refused(() => readOrf(new Uint8Array(64)))) && /ends inside/.test(refused(() => readOrf(file.subarray(0, 5000)))), 'readOrf: not one, a cut one');
    ok(balanceOf([480, 440, 256, 256]).join() === '240,220' && /--wb/.test(refused(() => balanceOf([480, 440]))) && balanceOf([160, 372]).join() === '160,372', "the balance's unit");
  }
  { // the JPEG's cells
    const w = 160, h = 48, rnd = random(9), wave = (f) => Uint8Array.from({ length: (w >> f) * h }, (_, i) => { const x = i % (w >> f), y = Math.floor(i / (w >> f)); return 128 + 70 * Math.sin((x << f) / 23 + f) * Math.cos(y / 17) + 12 * rnd(); });
    const bits = new Array(16).fill(0); bits[8] = bits[9] = 128;            // every symbol, 9 or 10 bits
    const huff = new Map([0x00, 0x01, 0x10, 0x11].map((id) => [id, [bits, Array.from({ length: 256 }, (_, i) => i)]])), quant = [new Array(64).fill(3), new Array(64).fill(3)];
    const parts = [wave(0), wave(1), wave(1)], jpeg = encodeJpeg(w, h, parts, { quant, huff });
    const got = jpegCells(jpeg), full = decodeJpeg(jpeg), mean = (c, x, y, bw) => { let s = 0; for (let j = 0; j < 8; j++) for (let i = 0; i < bw; i++) s += c.samples[(8 * y + j) * c.width + bw * x + i]; return s / (8 * bw); };
    let far = 0;
    for (let y = 0; y < got.h; y++) for (let x = 0; x < got.w; x++) { const [Y, cr] = [mean(full.components[0], x, y, 8), mean(full.components[2], x >> 1, y, 8) - 128]; far = Math.max(far, Math.abs(got.rgb[3 * (y * got.w + x)] - Math.min(255, Math.max(0, Y + 1.402 * cr)))); }
    ok(got.w === 20 && got.h === 6 && far < 1, `jpegCells: ${far} from the full decode`);
    // the same picture, a restart mark after each row of blocks: rows encoded by themselves, joined under one head
    const rows = Array.from({ length: h / 8 }, (_, y) => encodeJpeg(w, 8, parts.map((a, k) => a.subarray(y * 8 * (k ? w / 2 : w), (y + 1) * 8 * (k ? w / 2 : w))), { quant, huff }));
    const find = (b, m) => b.findIndex((x, i) => x === 0xff && b[i + 1] === m), sos = find(rows[0], 0xda), head = rows[0].slice(0, sos); head[find(head, 0xc0) + 6] = h;
    const marked = jpegCells(Uint8Array.from([...head, 0xff, 0xdd, 0, 4, 0, w / 16, ...rows[0].subarray(sos, sos + 14), ...rows.flatMap((b, i) => [...b.subarray(sos + 14, -2), 0xff, i < rows.length - 1 ? 0xd0 + i : 0xd9])]));
    ok(marked.rgb.join() === got.rgb.join(), 'jpegCells: restart marks');
    ok(/ends|marker/.test(refused(() => jpegCells(jpeg.subarray(0, 100)))) && /start/.test(refused(() => jpegCells(new Uint8Array(9)))), 'jpegCells: refusals');
  }
  { // the RAW's light
    const l = rawLight(rawOf((u, v, c) => { c[0] = 0.5; c[1] = 0.25; c[2] = 0.125; }, { rows: 76 }), { wb: [256, 220] });
    ok(l.w === 1296 && l.h === 16 && [0.5, 0.25, 0.125].every((v, k) => Math.abs(l.rgb[k] - v) < 0.001), `rawLight: ${l.rgb.slice(0, 3)}`);
  }
  const plain = lightOf(none), after = lightOf(cross(1)), off = { light: plain, picture: photo(none, { seed: 7 }) };
  const run = (effect, o = {}, lit = after) => compareEffect({ on: { light: plain, after: lit, picture: photo(effect, o) }, off: o.alone ? null : off });
  const say = (n) => JSON.stringify({ s: n.strength?.toFixed(3), m: n.match?.toFixed(3), x: n.explained?.toFixed(3), f: n.floor?.toFixed(2), size: n.cameraEffect?.toFixed(2), judged: n.judged });
  { const r = run(cross(1)), n = r.numbers, p = n.fit;
    ok(n.judged === 'yes' && n.sameScene && Math.abs(n.strength - 1) < 0.05 && n.explained > 0.95, `the same effect: ${say(n)}`);
    ok(Math.abs(p.dx - 3) < 1 && Math.abs(p.dy + 2) < 1 && Math.abs(p.scale - 1.002) < 0.001 && p.error < 1.5, `the fit: ${JSON.stringify(p)}`);
    const s = sheet(r); ok(s.w === 3 * 324 + 8 && s.rgba.length === 4 * s.w * s.h, 'the sheet'); }
  { const n = run(cross(1), { alone: true }).numbers; ok(n.judged === 'yes' && Math.abs(n.strength - 1) < 0.08 && n.explained > 0.9, `the same effect, one press alone: ${say(n)}`); }
  // half the light is 0.5 to 0.65 of the JPEG's codes: its curve is steeper in the shadows
  { const n = run(cross(0.5)).numbers; ok(n.strength > 0.45 && n.strength < 0.65 && n.match > 0.95 && n.explained < 0.6, `half the effect: ${say(n)}`); }
  { const n = run(cross(1, 40)).numbers; ok(n.match < 0.97 && n.explained < 0.9, `rays of another width: ${say(n)}`); }
  { const n = run(cross(1, 16, 1348, 1448)).numbers; ok(n.match < 0.6 && n.explained < 0.6, `rays 48 px off: ${say(n)}`); }
  { const n = run(none).numbers; ok(Math.abs(n.strength) < 0.05 && n.cameraEffect < 3 * n.floor, `no effect in the photo: ${say(n)}`); }
  { const n = run(cross(0.008), {}, lightOf(cross(0.008))).numbers; ok(/^no/.test(n.judged), `an effect under the noise: ${say(n)}`); }
  ok(/full size/.test(refused(() => compareEffect({ on: { light: plain, after, picture: { w: 160, h: 120, rgb: new Float32Array(3 * 160 * 120) } } }))), 'a small JPEG');
  return { checks, bad };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = photocompareUnits(), at = process.argv.indexOf('--orf');
  console.log(`the comparison with a photo: ${r.checks - r.bad.length}/${r.checks}`); r.bad.forEach((x) => console.log('  ', x)); if (r.bad.length) process.exitCode = 1;
  if (at > 0) {
    const rnd = random(5), px = Uint16Array.from({ length: RAW.width * RAW.rows }, (_, i) => { const x = i % RAW.width, y = Math.floor(i / RAW.width); return Math.min(4095, Math.floor(256 + 900 * (1 + Math.sin(x / 300) * Math.cos(y / 200)) + 40 * rnd() + (x % 700 < 9 ? 2500 : 0))); });
    fs.writeFileSync(process.argv[at + 1], orfFile(packStrip(px, RAW.width, RAW.rows))); fs.writeFileSync(`${process.argv[at + 1]}.u16`, new Uint8Array(px.buffer));
  }
}
