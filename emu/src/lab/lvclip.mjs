// S-LVCLIP: pictures from files as the live view, in place of S-SCENE's drawn scene (docs/hle-gaps/4.2.md 4.2.12). The
// frames go the drawn scene's way (play.mjs scene_render, scene_frame): into MM's live-view bank as the firmware lays
// it out, YCbCr 4:2:2 bytes Y0 Cb Y1 Cr, and to the panel through its own through image.
// The picture shown follows from the lab's time alone, so a run repeats: picture floor((now - start) x fps), start the
// time the live view was turned on; after the last one it stays, or with 'loop' starts again.
// A picture is fitted whole into the live view's frame, centred, black around it: each pixel of the frame is the mean
// of the source pixels it covers (the nearest one where the source is smaller). sRGB values go to full-range BT.601 as
// they are. So exposure, focus, noise and the lens do not touch it, and none of it is the camera's development.
// A program of the session may draw in the frame it reads: `drawn` counts the composites that found one so changed.
// Worker-safe: the files are read by the host (host/pictures.mjs).
export const CLIP_ENDS = ['hold', 'loop'];
export class LvClip {
  // frames: [{width, height, rgb (3 bytes a pixel, rows from the top), name}]
  constructor({ frames, fps = 15, end = 'hold' }) {
    if (!Array.isArray(frames) || !frames.length) throw new RangeError('S-LVCLIP: no pictures');
    if (!(Number.isFinite(fps) && fps > 0 && fps <= 240)) throw new RangeError(`S-LVCLIP: ${fps} pictures a second: want above 0, up to 240`);
    if (!CLIP_ENDS.includes(end)) throw new RangeError(`S-LVCLIP: at the end ${JSON.stringify(end)}: ${CLIP_ENDS.join(' or ')}`);
    for (const f of frames) if (!(f.width > 0 && f.height > 0 && f.rgb.length === 3 * f.width * f.height)) throw new RangeError(`S-LVCLIP: ${f.name ?? 'a picture'}: ${f.rgb.length} bytes for ${f.width} x ${f.height}`);
    Object.assign(this, { frames, fps, end, start: null, last: null, drawn: 0 });
  }
  // the live view is turned on: the first picture from this lab time (ns)
  begin(now_ns) { this.start = now_ns; }
  // the picture shown at a lab time (ns)
  index(now_ns) {
    const k = Math.max(0, Math.floor((now_ns - (this.start ?? now_ns)) * this.fps / 1e9 + 1e-6)), n = this.frames.length;
    return this.end === 'loop' ? k % n : Math.min(k, n - 1);
  }
  // where picture k lies in a w x h frame: {x, y, w, h}, x and w even (a chroma pair is not split)
  place(k, w, h) {
    const f = this.frames[k], s = Math.min(w / f.width, h / f.height);
    const pw = Math.min(w, Math.max(2, 2 * Math.round(f.width * s / 2))), ph = Math.min(h, Math.max(1, Math.round(f.height * s)));
    return { x: (w - pw) >> 2 << 1, y: (h - ph) >> 1, w: pw, h: ph };
  }
  // picture k as a live-view frame: [w, h, rows of Y0 Cb Y1 Cr]
  render(k, w, h) {
    if (this.last?.k === k && this.last.w === w && this.last.h === h) return [w, h, this.last.rows];
    const f = this.frames[k], at = this.place(k, w, h), black = new Uint8Array(2 * w);
    for (let x = 1; x < black.length; x += 2) black[x] = 128;
    const span = (n, of, from) => Array.from({ length: n }, (_, i) => { const a = Math.floor(i * from / of); return [a, Math.max(a + 1, Math.floor((i + 1) * from / of))]; });
    const cols = span(at.w, at.w, f.width), lines = span(at.h, at.h, f.height), rgb = new Float64Array(3 * at.w);
    const byte = (v) => Math.max(0, Math.min(255, Math.floor(v + 0.5)));
    const rows = Array.from({ length: h }, (_, y) => {
      if (y < at.y || y >= at.y + at.h) return black;
      const row = black.slice(), [y0, y1] = lines[y - at.y];
      for (let x = 0; x < at.w; x++) {
        const [x0, x1] = cols[x], n = (x1 - x0) * (y1 - y0);
        let r = 0, g = 0, b = 0;
        for (let v = y0; v < y1; v++) for (let o = 3 * (v * f.width + x0), e = o + 3 * (x1 - x0); o < e; o += 3) { r += f.rgb[o]; g += f.rgb[o + 1]; b += f.rgb[o + 2]; }
        rgb[3 * x] = r / n; rgb[3 * x + 1] = g / n; rgb[3 * x + 2] = b / n;
      }
      for (let x = 0; x < at.w; x += 2) {
        const [r0, g0, b0, r1, g1, b1] = rgb.subarray(3 * x, 3 * x + 6), o = 2 * (at.x + x), r = (r0 + r1) / 2, g = (g0 + g1) / 2, b = (b0 + b1) / 2;
        row[o] = byte(0.299 * r0 + 0.587 * g0 + 0.114 * b0);
        row[o + 1] = byte(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);
        row[o + 2] = byte(0.299 * r1 + 0.587 * g1 + 0.114 * b1);
        row[o + 3] = byte(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
      }
      return row;
    });
    this.last = { k, w, h, rows };
    return [w, h, rows];
  }
  report(now_ns) { const k = this.index(now_ns); return { picture: k, of: this.frames.length, name: this.frames[k].name ?? null, fps: this.fps, end: this.end, drawn: this.drawn }; }
}
