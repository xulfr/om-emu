// Pictures from files, for the live view (src/lab/lvclip.mjs S-LVCLIP): PNG (8 bits a channel: grey, RGB, palette, with
// or without alpha, not interlaced; the alpha is dropped) and binary PPM (P6, 8 bits). Other formats are refused: a clip
// or JPEGs become PNGs with `ffmpeg -i CLIP.mp4 DIR/%05d.png`.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// {width, height, rgb}; throws an Error that says what the file has instead
export function decodePng(data) {
  if (data.length < 33 || data.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20), [depth, kind, , , lace] = data.subarray(24, 29);
  if (depth !== 8 || !(kind in CHANNELS) || lace) throw new Error(`a PNG with ${depth} bits a channel, colour type ${kind}${lace ? ', interlaced' : ''}: want 8 bits, not interlaced`);
  const parts = [];
  let palette = null;
  for (let at = 8; at + 12 <= data.length;) {
    const n = data.readUInt32BE(at), name = data.toString('latin1', at + 4, at + 8), body = data.subarray(at + 8, at + 8 + n);
    if (name === 'IDAT') parts.push(body); else if (name === 'PLTE') palette = body;
    at += 12 + n;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts)), bpp = CHANNELS[kind], stride = width * bpp;
  if (raw.length < (stride + 1) * height) throw new Error('a PNG cut short');
  if (kind === 3 && !palette) throw new Error('a palette PNG without its palette');
  const rgb = new Uint8Array(3 * width * height);
  let up = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    if (filter > 4) throw new Error(`a PNG with the filter ${filter}`);
    for (let x = 0; filter && x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0, b = up[x], c = x >= bpp ? up[x - bpp] : 0;
      let v = filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
      if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[x] += v;
    }
    for (let x = 0; x < width; x++) {
      const o = 3 * (y * width + x), i = x * bpp;
      if (kind === 3 && 3 * line[i] + 2 >= palette.length) throw new Error(`a palette PNG without the colour ${line[i]}`);
      for (let c = 0; c < 3; c++) rgb[o + c] = kind === 3 ? palette[3 * line[i] + c] : line[i + (bpp >= 3 ? c : 0)];
    }
    up = line;
  }
  return { width, height, rgb };
}
export function decodePpm(data) {
  const m = /^P6(?:\s+|#[^\n]*\n)+?(\d+)(?:\s+|#[^\n]*\n)+?(\d+)(?:\s+|#[^\n]*\n)+?(\d+)\s/.exec(data.toString('latin1', 0, 1024));
  if (!m) throw new Error('not a binary PPM (P6)');
  const [width, height, max] = [1, 2, 3].map((k) => Number(m[k])), n = 3 * width * height;
  if (max !== 255) throw new Error(`a PPM up to ${max}: want 255`);
  if (data.length < m[0].length + n) throw new Error('a PPM cut short');
  return { width, height, rgb: Uint8Array.from(data.subarray(m[0].length, m[0].length + n)) };
}
// A picture, or a folder's pictures in the order of their names (numbers by value): [{width, height, rgb, name}]
export function readPictures(where) {
  const one = (file) => {
    const data = fs.readFileSync(file);
    try { return { ...(data[0] === 0x50 ? decodePpm(data) : decodePng(data)), name: path.basename(file) }; } catch (e) { throw new Error(`${file}: ${e.message}`); }
  };
  if (!fs.statSync(where).isDirectory()) return [one(where)];
  const names = fs.readdirSync(where).filter((n) => /\.(?:png|ppm)$/i.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!names.length) throw new Error(`${where}: no .png or .ppm in it`);
  return names.map((n) => one(path.join(where, n)));
}
