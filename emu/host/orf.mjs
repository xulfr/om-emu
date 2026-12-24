// A camera's .ORF, for comparing the effects of host/rawfx.mjs with a photo: its sensor values in the form the camera's
// working copy has (12 bits, 10 pixels in 16 bytes), its white balance and its black.
//
// The strip is the camera's own compression: each value is predicted from its neighbours of the same colour, and the
// difference is coded with a length that follows the last ones. The rule is the published one (D. Coffin's dcraw and
// LibRaw read it). LibRaw 0.20.2's own routine reads a full-size strip made by test_photocompare.mjs --orf to
// the same values; no photo of an OM-5 Mark II has been tried (?). An uncompressed strip, of 16-bit values or 10 to 16
// bytes, is read as well.
import { RAW } from './rawfx.mjs';
import { packRow } from './rawpic.mjs';

export class PhotoError extends Error { constructor(why) { super(why); this.name = 'PhotoError'; } }

// the code's first part: up to 12 zeros and a one, by the next 12 bits
const ZEROS = Uint8Array.from({ length: 4096 }, (_, v) => (v ? Math.clz32(v) - 20 : 12));

export function olympusStrip(b, width, height) {
  const out = new Uint16Array(width * height);
  let at = 7, acc = 0, have = 0;                    // seven bytes of a head
  const fill = (n) => { while (have < n) { acc = ((acc & 0xffff) << 8) | (at < b.length ? b[at] : 0); at++; have += 8; } };
  const bits = (n) => { if (!n) return 0; fill(n); have -= n; return (acc >>> have) & ((1 << n) - 1); };
  for (let row = 0; row < height; row++) {
    const state = [[0, 0, 0], [0, 0, 0]], o = row * width;
    for (let col = 0; col < width; col++) {
      const s = state[col & 1], more = s[2] < 3 ? 2 : 0;
      let n = 2 + more;
      while (s[0] >>> (n + more)) n++;
      const head = bits(3), low = head & 3, sign = head & 4 ? -1 : 0;
      fill(12);
      let high = ZEROS[(acc >>> (have - 12)) & 4095];
      have -= Math.min(12, high + 1);
      if (high === 12) high = bits(16 - n) >> 1;
      s[0] = (high << n) | bits(n);
      const diff = (s[0] ^ sign) + s[1];
      s[1] = (diff * 3 + s[1]) >> 5;
      s[2] = s[0] > 16 ? 0 : s[2] + 1;
      const v = predict(out, width, row, col, o) + (diff * 4 | low);
      if (v < 0 || v > 4095) throw new PhotoError(`the ORF's strip: a value of ${v} at row ${row}, column ${col}: not the compression known here`);
      out[o + col] = v;
    }
  }
  if (at - (have >> 3) > b.length) throw new PhotoError("the ORF's strip ends before its last row");
  return out;
}
export function predict(a, width, row, col, o = row * width) {
  if (row < 2) return col < 2 ? 0 : a[o + col - 2];
  if (col < 2) return a[o - 2 * width + col];
  const w = a[o + col - 2], n = a[o - 2 * width + col], nw = a[o - 2 * width + col - 2];
  if ((w < nw && nw < n) || (n < nw && nw < w)) return Math.abs(w - nw) > 32 || Math.abs(n - nw) > 32 ? w + n - nw : (w + n) >> 1;
  return Math.abs(w - nw) > Math.abs(n - nw) ? w : n;
}

// The TIFF: a directory's entries as {tag: [numbers]}, an offset counted from `base`
const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 6: 1, 7: 1, 8: 2, 9: 4, 13: 4 };
function directory(v, at, base) {
  const out = new Map(), n = v.getUint16(at, true);
  for (let i = 0; i < n; i++) {
    const e = at + 2 + 12 * i, type = v.getUint16(e + 2, true), count = v.getUint32(e + 4, true), size = SIZE[type];
    if (!size) continue;
    const p = size * count <= 4 ? e + 8 : base + v.getUint32(e + 8, true);
    out.set(v.getUint16(e, true), { at: p, count, value: (k = 0) => (size === 1 ? v.getUint8(p + k) : size === 2 ? v.getUint16(p + 2 * k, true) : v.getUint32(p + 4 * k, true)) });
  }
  return out;
}

// The balance's unit: the green's own number where the tag has four, else 128, as OMKit read it on an OM-5 Mark II
// (fxraw.c D_WB_R: the frame's balance in 128ths equals WB_RBLevels). LibRaw takes 256ths, so
// a balance that would lift red and blue together eightfold (light of any colour lifts them three to four times) is
// refused and not halved on a guess
export function balanceOf(v) {
  const unit = v.length >= 4 && v[2] ? v[2] : 128, wb = [v[0], v[1]].map((x) => Math.round((128 * x) / unit));
  if (wb.some((x) => x < 64 || x > 1024) || wb[0] * wb[1] > 8 * 128 * 128) throw new PhotoError(`the .ORF's white balance ${v.join(' ')} is ${wb.map((x) => (x / 128).toFixed(2)).join(' and ')} times green in ${unit}ths: give it with --wb R,B (128 = 1)`);
  return wb;
}

// readOrf(bytes, {wb}) -> {raw, wb: [R, B] (128 = 1), levels: the black of R, Gr, Gb, B or null, model, compressed}
export function readOrf(bytes, { wb: given = null } = {}) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at, n) => String.fromCharCode(...bytes.subarray(at, at + n)).replace(/\0.*$/s, '').trim();
  try {
    if (bytes.length < 16 || text(0, 2) !== 'II' || !['RO', 'RS'].includes(text(2, 2))) throw new PhotoError('not an .ORF (no IIRO or IIRS at its start)');
    const top = directory(v, v.getUint32(4, true), 0), need = (d, tag, what) => { const e = d.get(tag); if (!e) throw new PhotoError(`the .ORF has no ${what} (tag 0x${tag.toString(16)})`); return e; };
    const width = need(top, 0x100, 'width').value(), height = need(top, 0x101, 'height').value(), strip = need(top, 0x111, 'strip'), size = need(top, 0x117, 'strip length');
    const model = top.has(0x110) ? text(top.get(0x110).at, top.get(0x110).count) : '';
    if (width !== RAW.width || height !== RAW.rows) throw new PhotoError(`an .ORF of ${width} x ${height}${model ? ` (${model})` : ''}: the effects are planned for ${RAW.width} x ${RAW.rows}`);
    const exif = directory(v, need(top, 0x8769, 'Exif part').value(), 0), note = need(exif, 0x927c, "maker's note").at;
    const form = [['OM SYSTEM', 16], ['OLYMPUS', 12]].find(([name]) => text(note, 10).startsWith(name));
    if (!form) throw new PhotoError("the maker's note is of another maker");
    const maker = directory(v, note + form[1], note), part = need(maker, 0x2040, 'image processing part');
    const img = directory(v, [4, 9, 13].includes(v.getUint16(part.at - 6, true)) && part.count === 1 ? note + part.value() : part.at, note);
    const wbTag = need(img, 0x100, 'white balance'), blackTag = img.get(0x600);
    const wb = given ?? balanceOf(Array.from({ length: Math.min(4, wbTag.count) }, (_, k) => wbTag.value(k)));
    const levels = blackTag ? [0, 1, 2, 3].map((k) => blackTag.value(k)) : null;
    const bits = img.get(0x611)?.value();
    if (bits && bits !== 12) throw new PhotoError(`an .ORF of ${bits} bits: 12 are read here`);
    const first = strip.value(), total = Array.from({ length: size.count }, (_, k) => size.value(k)).reduce((a, x) => a + x, 0);
    if (first + total > bytes.length) throw new PhotoError('the .ORF ends inside its strip');
    const data = bytes.subarray(first, first + total), plain = total === 2 * width * height;
    if (total === RAW.pitch * height) return { raw: data.slice(), wb, levels, model, compressed: false };
    const px = plain ? Uint16Array.from({ length: width * height }, (_, i) => data[2 * i] | (data[2 * i + 1] << 8)) : olympusStrip(data, width, height);
    const raw = new Uint8Array(RAW.pitch * RAW.rows);
    for (let y = 0; y < height; y++) packRow(px.subarray(y * width, (y + 1) * width), raw, y * RAW.pitch);
    return { raw, wb, levels, model, compressed: !plain };
  } catch (e) { if (e instanceof RangeError) throw new PhotoError(`a damaged .ORF (${e.message})`); throw e; }
}
