// S-C3DVG: the vendor's OpenVG / EGL library, done by a software OpenVG (src/dev/openvg.mjs) at the library's own entry
// points, for a session that runs the firmware's C3D drawing natively. Everything above the library is the camera's
// code: the drawing's tasks, its renderers, and a card program that draws through the same entries. Below it the lab
// has no GPU: the camera's library writes command lists for a DMP "K3000" the lab does not model, so none of the
// library runs. The entries are found by name (vgLibrary, src/fw/facts.mjs), never by an address set by hand.
// Installed by `--c3d native` (src/lab/c3dtasks.mjs).
//
// What a hooked entry does:
//   vg*              the same call on the software context; an entry the camera's code never calls is not modelled and
//                    throws Unported with its name
//   egl*             handles and success; eglSwapBuffers writes the frame to the display buffer whose turn it is and
//                    then runs the firmware's own callback for a finished frame, which tells the drawing's tasks
//   window layer     open, display, create, destroy and close without the GPU's registers or its command buffers
//
// What it assumes (docs/hle-gaps/4.12.md):
//   A-VG-1  the window's two buffers are the two display buffers the drawing's START was given, first the first, taken in
//           turn (the library's allocator returns them in this order, D; that swaps alternate from the first is I)
//   A-VG-2  a buffer holds bytes A, B, G, R, top row first, colour not multiplied by alpha (the display's layer reads the
//           bytes so, X, src/dev/vsccompose2.mjs drawImg2; that the GPU writes no premultiplied colour is I)
//   A-VG-3  a drawing takes no time and never fails for want of memory. How long the camera takes, and what a shape too
//           many does there, is not seen here
//   A-VG-4  a picture's data (vgCreateImageDataDMP, format 0x401) is bytes A, B, G, R in 8 x 8 tiles in Morton order, the
//           bottom row first, colour not multiplied by alpha: read from E148's one picture, which is a clean image in this
//           form and no other tried, and whose parts lie where the camera's code draws them from (D). `pictures` counts
//           the ones drawn
import { OpenVG, VG, pathCoords, datatypeBytes } from '../dev/openvg.mjs';
import { Unported } from '../core/mem.mjs';
import { vgBody } from '../fw/facts.mjs';
import { RETURN, runtime } from './hle.mjs';
import { cat } from '../util/bytes.mjs';

const PRESENT = RETURN + 0x700;                                              // the harness's code page, past the other cores' returns
const FORMAT_8888 = 3;                                                       // the callback's format number of a 32-bit buffer (D)
const EGL = { SUCCESS: 0x3000, DISPLAY: 1, CONFIG: 1, CONTEXT: 1, SURFACE: 1, WINDOW: 1 };
const IMAGE_TILED_ABGR = 0x401, IMAGE_MAX = 1024 * 1024 * 4;
const SEGMENTS_MAX = 0x10000;                                                // a count past it is a wild argument, not a path
const f32 = new Float32Array(1), bits = new Uint32Array(f32.buffer);
const toF = (u) => { bits[0] = u; return f32[0]; }, fromF = (x) => { f32[0] = x; return bits[0]; };
const le = (v) => Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24);

export class C3dVg {
  // hle: the HLE whose core runs the drawing; lib: vgLibrary(image)
  constructor(hle, lib) {
    this.hle = hle; this.sim = hle.sim; this.lib = lib;
    this.ready = null;                                                       // the open window's context, current (vg) or not
    this.surfaces = null;                                                    // one software surface a display buffer
    this.vg = null; this.turn = 0;
    this.done = { draws: 0, errors: 0 };                                     // of the surfaces already destroyed
    this.pictures = 0; this.swaps = 0; this.last = null;
    this.installed = false;
  }
  install() {
    if (this.installed) return;
    this.installed = true;
    const image = this.hle.image;
    const put = (fn, name, run) => {
      const { body, mask, size } = vgBody(image, fn);
      this.hle.hook(body, (h, r) => this.enter(h, r, name, run, mask, size), `S-C3DVG ${name}`);
    };
    for (const [name, fn] of Object.entries(this.lib.entries)) put(fn, name, CALLS[name] ?? null);
    // these five have no name in the image and no entry but their callers' (the prologue is the CALL's)
    for (const [name, fn] of Object.entries(this.lib.window)) {
      const [mask, size] = this.hle.frame(fn);
      this.hle.hook(fn, (h, r) => this.enter(h, r, `window ${name}`, WINDOW[name], mask, size), `S-C3DVG window ${name}`);
    }
    const missing = Object.keys(CALLS).filter((name) => !(name in this.lib.entries));
    if (missing.length) throw new Error(`c3dvg: the image's tables name no ${missing.join(', ')}`);
  }
  enter(h, r, name, run, mask, size) {
    if (!run) throw new Unported(`c3dvg: ${name}`);
    const a = { d0: r.d0 >>> 0, d1: r.d1 >>> 0, a0: r.a0 >>> 0, a1: r.a1 >>> 0,
      stack: (k) => this.sim.u32((r.sp + size + 4 + 4 * k) >>> 0) };         // past the frame and the return address
    if (name.startsWith('vg') && !this.vg) throw new Unported(`c3dvg: ${name} without a current surface`);
    const v = run.call(this, a, this.vg);
    if (v?.present !== undefined) return this.present(r, v.present, mask, size);
    // a VG handle or boolean returns in d0, an EGL handle (a pointer type) in a0
    h.return_here(v === undefined ? r : { ...r, d0: v >>> 0, ...(name.startsWith('vg') ? {} : { a0: v >>> 0 }) }, [mask, size]);
  }
  // the finished frame's callback, natively, as the library's swap calls it; then eglSwapBuffers' own return of 1
  present(r, buffer, mask, size) {
    const { fn, mask: pm, size: ps } = this.lib.present, sim = this.sim, w = this.width, h = this.height;
    sim.write(PRESENT, cat(Uint8Array.of(0xdd), le(runtime(fn) - PRESENT), Uint8Array.of(pm, ps, 0x80, 1, 0xdf, mask, size)));
    sim.write((r.sp + 4) >>> 0, le(FORMAT_8888));                            // in the swap's own frame, which it does not use here
    sim.set_registers({ ...r, pc: PRESENT, fault: 0, d0: buffer, d1: w, a0: h, a1: w });
  }
  open(width, height) {
    if (!(width > 0 && height > 0 && width <= 1024 && height <= 1024)) throw new Unported(`c3dvg: a window of ${width} x ${height}`);
    this.width = width; this.height = height; this.turn = 0;
    this.buffers = [0, 4].map((o) => this.sim.u32(this.lib.buffers + o));
    if (this.buffers.some((b) => !b || b & 3)) throw new Unported(`c3dvg: display buffers ${this.buffers.map((b) => `0x${b.toString(16)}`)}`);
    this.vg = null; this.ready = new OpenVG(width, height);
    this.surfaces = [this.ready.px, new Float32Array(width * height * 4)];
  }
  swap() {
    if (!this.vg) throw new Unported('c3dvg: a swap without a current surface');
    const rgba = this.vg.rgba8(), out = new Uint8Array(rgba.length);
    for (let i = 0; i < out.length; i += 4) { out[i] = rgba[i + 3]; out[i + 1] = rgba[i + 2]; out[i + 2] = rgba[i + 1]; out[i + 3] = rgba[i]; }
    const buffer = this.buffers[this.turn];
    this.sim.write(buffer, out);
    this.turn ^= 1; this.vg.px = this.surfaces[this.turn];                   // what the next drawing starts from: the frame before last
    this.swaps++; this.last = { buffer, width: this.width, height: this.height };
    return { present: buffer };
  }
  floats(at, n) { const b = this.sim.read(at, 4 * n), d = new DataView(b.buffer, b.byteOffset, b.byteLength); return Array.from({ length: n }, (_, i) => d.getFloat32(4 * i, true)); }
  // n coordinates of a path's datatype at `at`
  coords(type, at, n) {
    if (type === 3) return this.floats(at, n);
    const size = datatypeBytes(type), b = this.sim.read(at, size * n), d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return Array.from({ length: n }, (_, i) => (type === 0 ? d.getInt8(i) : type === 1 ? d.getInt16(2 * i, true) : d.getInt32(4 * i, true)));
  }
  count(n, what) { if (n > SEGMENTS_MAX) throw new Unported(`c3dvg: ${what} of ${n | 0}`); return n; }
  // the counters a report shows
  stats() {
    const { draws = 0, errors = 0 } = this.ready ?? {};
    return { swaps: this.swaps, draws: this.done.draws + draws, errors: this.done.errors + errors, pictures: this.pictures };
  }
}

// A picture's data in the GPU's form (A-VG-4): bytes A, B, G, R in tiles of 8 x 8 pixels, a tile's pixels in Morton order
// (x in the even bits), the tiles in rows, the bottom row first. The software context's r, g, b, a rows out
export function untile(b, width, height) {
  const out = new Uint8Array(width * height * 4);
  let s = 0;
  for (let ty = 0; ty < height; ty += 8) {
    for (let tx = 0; tx < width; tx += 8) {
      for (let k = 0; k < 64; k++, s += 4) {
        const x = tx + (k & 1 | k >> 1 & 2 | k >> 2 & 4), y = ty + (k >> 1 & 1 | k >> 2 & 2 | k >> 3 & 4), o = (y * width + x) * 4;
        out[o] = b[s + 3]; out[o + 1] = b[s + 2]; out[o + 2] = b[s + 1]; out[o + 3] = b[s];
      }
    }
  }
  return out;
}

const typeOf = (vg, h) => vg.objects.get(h)?.datatype;
// The entries the camera's code calls, and OMKit's. a: the arguments' registers and stack words. The compiler gives
// scalars (floats too) d0 then d1 and pointers a0 then a1; past those an argument takes a register of the other kind
// that no later one needs, and the rest go on the stack (D, each call of E148's drawing)
const CALLS = {
  vgGetError(a, vg) { return vg.getError(); },
  vgFlush() {}, vgFinish() {},
  vgSeti(a, vg) { vg.set(a.d0, a.d1 | 0); },
  vgSetf(a, vg) { vg.set(a.d0, toF(a.d1)); },
  vgSetfv(a, vg) { vg.setv(a.d0, this.floats(a.a0, this.count(a.d1, 'vgSetfv'))); },
  vgLoadIdentity(a, vg) { vg.loadIdentity(); },
  vgLoadMatrix(a, vg) { vg.loadMatrix(this.floats(a.a0, 9)); },
  vgGetMatrix(a, vg) { this.sim.write(a.a0, new Uint8Array(Float32Array.from(vg.getMatrix()).buffer)); },
  vgMultMatrix(a, vg) { vg.multMatrix(this.floats(a.a0, 9)); },
  vgTranslate(a, vg) { vg.translate(toF(a.d0), toF(a.d1)); },
  vgScale(a, vg) { vg.scale(toF(a.d0), toF(a.d1)); },
  vgRotate(a, vg) { vg.rotate(toF(a.d0)); },
  vgClear(a, vg) { vg.clear(a.d0 | 0, a.d1 | 0, a.a0 | 0, a.a1 | 0); },
  vgCreatePath(a, vg) { return vg.createPath(a.d0, a.d1, toF(a.a0), toF(a.a1), a.stack(2)); },
  vgClearPath(a, vg) { vg.clearPath(a.d0, a.d1); },
  vgDestroyPath(a, vg) { vg.destroyPath(a.d0); },
  vgAppendPathData(a, vg) {
    const segs = this.sim.read(a.a0, this.count(a.d1, 'vgAppendPathData')), type = typeOf(vg, a.d0);
    vg.appendPathData(a.d0, segs, type === undefined ? [] : this.coords(type, a.a1, pathCoords(segs)));
  },
  vgModifyPathCoords(a, vg) {
    const n = vg.modifyCount(a.d0, a.d1 | 0, a.a1 | 0);                      // the data pointer is in a0, the count in a1
    if (n > 0) vg.modifyPathCoords(a.d0, a.d1, a.a1, this.coords(typeOf(vg, a.d0), a.a0, n));
  },
  vgTransformPath(a, vg) { vg.transformPath(a.d0, a.d1); },
  vgPointAlongPath(a, vg) {
    // x in a0, y in a1; the count, the distance and the two tangents on the stack
    const p = vg.pointAlongPath(a.d0, a.d1 | 0, a.stack(0) | 0, toF(a.stack(1)));
    if (p) for (const [k, at] of [a.a0, a.a1, a.stack(2), a.stack(3)].entries()) if (at) this.sim.write(at, le(fromF(p[k])));
  },
  vgDrawPath(a, vg) { vg.drawPath(a.d0, a.d1); },
  vgCreatePaint(a, vg) { return vg.createPaint(); },
  vgDestroyPaint(a, vg) { vg.destroyPaint(a.d0); },
  vgSetPaint(a, vg) { vg.setPaint(a.d0, a.d1); },
  vgSetColor(a, vg) { vg.setColor(a.d0, a.d1); },
  vgSetParameteri(a, vg) { vg.setPaintParameter(a.d0, a.d1, [a.a0 | 0]); },
  vgSetParameterfv(a, vg) { vg.setPaintParameter(a.d0, a.d1, this.floats(a.a0, this.count(a.a1, 'vgSetParameterfv'))); },
  // the data in a0, its size in the first stack word; the second is the allowed qualities
  vgCreateImageDataDMP(a, vg) {
    const size = a.stack(0);
    if (a.d0 !== IMAGE_TILED_ABGR || a.d1 & 7 || a.a1 & 7 || size !== a.d1 * a.a1 * 4 || size > IMAGE_MAX) throw new Unported(`c3dvg: a picture of format 0x${a.d0.toString(16)}, ${a.d1} x ${a.a1}, ${size} bytes`);
    return vg.createImage(a.d1, a.a1, untile(this.sim.read(a.a0, size), a.d1, a.a1));
  },
  // sy is in a0 and the width in a1; the height on the stack
  vgDrawSubImageDMP(a, vg) { vg.drawSubImage(a.d0, a.d1 | 0, a.a0 | 0, a.a1 | 0, a.stack(0) | 0); this.pictures++; },
  vgDestroyImage(a, vg) { vg.destroyImage(a.d0); },

  eglGetError() { return EGL.SUCCESS; },
  eglGetDisplay() { return EGL.DISPLAY; },
  eglInitialize(a) { if (a.a1) this.sim.write(a.a1, le(1)); if (a.d0) this.sim.write(a.d0, le(4)); return 1; },
  eglBindAPI() { return 1; },
  eglChooseConfig(a) { if (a.d1) this.sim.write(a.d1, le(EGL.CONFIG)); this.sim.write(a.stack(0), le(1)); return 1; },
  eglCreateContext() { return EGL.CONTEXT; },
  eglCreateWindowSurface() { return EGL.SURFACE; },
  // (display a0, draw a1 and read d0, context d1): context 0 releases it
  eglMakeCurrent(a) { this.vg = a.d1 ? this.ready : null; return 1; },
  eglSwapBuffers() { return this.swap(); },
  eglDestroySurface() { return 1; },
  eglDestroyContext() {
    const { draws, errors } = this.stats();
    this.done = { draws, errors };
    this.vg = this.ready = this.surfaces = null;
    return 1;
  },
  eglTerminate() { return 1; }, eglReleaseThread() { return 1; },
};
const WINDOW = {
  open() {}, display() { return 0; }, destroy() {}, close() {},
  create(a) { this.open(a.d1, a.a1); return EGL.WINDOW; },                    // (display d0, attributes a0, width d1, height a1, ...)
};
