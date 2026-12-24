// The C3D drawing's graphics library at its entry points (S-C3DVG, src/lab/c3dvg.mjs) and the rule that finds them
// (src/fw/facts.mjs vgLibrary, vgBody):
//   c3dvgUnits     (firmware-free) the rule on a synthetic image: both name tables, the window layer by its place among
//                  the calls, the display buffers' word, the finished frame's callback with its frame; its refusals. Then
//                  the glue over a fake core: each entry's arguments in the registers and stack words the compiler gives
//                  them, a frame's bytes in the display buffer (A, B, G, R, top row first), the two buffers in turn, what
//                  a drawing without a clear starts from, the refusals
//   c3dvgFirmware  (E148's main block; `--native`, a process of its own) the camera's own code over the library on a bare
//                  core: the surface's set-up, Color Creator's objects, two of its frames and the tear-down. The ring's
//                  radius follows the value given to the renderer; no call is in error; the pictures are counted
//   c3dvgSessions  (E148 and E144 with their .BIN; `--sessions`) bin/session.mjs --c3d native: Color Creator opened from the
//                  control panel, both dials, a half press back to shooting. The wheel's colours are on the display, a dial
//                  changes the frame, the library counts no error and S-C3D's own wheel is not used; E143 refuses the option
//   node emu/test/test_c3dvg.mjs --sessions
//   node emu/test/test_c3dvg.mjs [--native [--image FILE]]           (FILE: an expanded main image instead of unpacked/)
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { vgLibrary, vgBody } from '../src/fw/facts.mjs';
import { C3dVg, untile } from '../src/lab/c3dvg.mjs';
import { VG } from '../src/dev/openvg.mjs';
import { Unported } from '../src/core/mem.mjs';

const BASE = 0x60021020, NOTATION = 0x50000000;
const tester = () => { const bad = []; let checks = 0; return { bad, ok: (c, what) => { checks++; if (!c) bad.push(what); }, get checks() { return checks; } }; };
const thrown = (f) => { try { f(); return null; } catch (e) { return e; } };
const f32 = (x) => new Uint32Array(Float32Array.of(x).buffer)[0];

const EGL = ['eglGetError', 'eglGetDisplay', 'eglInitialize', 'eglTerminate', 'eglChooseConfig', 'eglCreateWindowSurface', 'eglDestroySurface',
  'eglBindAPI', 'eglReleaseThread', 'eglCreateContext', 'eglDestroyContext', 'eglMakeCurrent', 'eglSwapBuffers', 'eglWaitGL'];
const VGN = ['vgGetError', 'vgFlush', 'vgFinish', 'vgSeti', 'vgSetf', 'vgSetfv', 'vgLoadIdentity', 'vgLoadMatrix', 'vgGetMatrix', 'vgMultMatrix', 'vgTranslate',
  'vgScale', 'vgRotate', 'vgClear', 'vgCreatePath', 'vgClearPath', 'vgDestroyPath', 'vgAppendPathData', 'vgModifyPathCoords', 'vgTransformPath',
  'vgPointAlongPath', 'vgDrawPath', 'vgCreatePaint', 'vgDestroyPaint', 'vgSetPaint', 'vgSetColor', 'vgSetParameteri', 'vgSetParameterfv',
  'vgCreateImageDataDMP', 'vgDrawSubImageDMP', 'vgDestroyImage', 'vgMask'];
const SETUP = ['.open', '.display', 'eglGetDisplay', 'eglInitialize', 'eglBindAPI', 'eglGetError', '.create', 'eglChooseConfig', 'eglCreateContext', 'eglCreateWindowSurface', 'eglMakeCurrent'];
const TEARDOWN = ['eglMakeCurrent', 'eglDestroySurface', 'eglDestroyContext', '.destroy', 'eglTerminate', 'eglReleaseThread', '.close'];
const PAIR = 0xA2643900, KEPT = 0x62600000;
// An image with the library's tables and functions (the form of E148's, none of its bytes): the application's two
// functions at 0x1000, the library at 0x14000 (the rule takes a call within 64 KB of the library as its own), the names and
// the tables past it
function synthetic(edit = {}) {
  const g = new Uint8Array(0x19000).fill(0xcb), at = {}, w32 = (o, v) => { for (let i = 0; i < 4; i++) g[o + i] = v >>> 8 * i; };
  g.set([0xfc, 0xdc, 0xc5, 0x10, 0x02, 0x60, 0xf0, 0xf4], 0xb6);              // the reset head's jump
  let o = 0x14000;
  for (const n of [...EGL, ...VGN]) {                                        // movm [d2,a2],(sp); add -8,sp ... ret [d2,a2],16
    at[n] = o; g.set([0xcf, 0xa0, 0xf8, 0xfe, 0xf8, 0x00, 0xdf, 0xa0, 16], o); o += 16;
  }
  for (const n of ['.open', '.display', '.create', '.destroy', '.close']) { at[n] = o; g.set([0x00, 0xdf, 0x20, 8], o); o += 16; }
  const call = (p, to, mask, size) => { g[p] = 0xdd; w32(p + 1, to - p); g[p + 5] = mask; g[p + 6] = size; return p + 7; };
  const fn = (p, list) => { g.set([0xdf, 0, 4], p - 3); for (const n of list) p = n[0] === '.' ? call(p, at[n], 0x20, 8) : call(p, at[n] + 5, 0xa0, 16); g.set([0xdf, 0, 4], p); };
  fn(0x1010, edit.setup ?? SETUP); fn(0x1110, edit.teardown ?? TEARDOWN);
  const setter = [0xfc, 0xdd, 0, 0, 0, 0, 0x70, 0xf8, 0x04, 0x04, 0x61, 0xf8, 0x15, 0x04, 0xde, 0x00, 0x00];
  if (!edit.noSetter) { g.set(setter, 0x1200); w32(0x1202, PAIR); }
  g.set([0xfc, 0x81, 0, 0, 0, 0, 0x58, 0x08, 0xfc, 0xdc, 0, 0, 0, 0, 0xa0, 0x00], 0x1300); w32(0x1302, KEPT); w32(0x130a, KEPT);
  for (let k = 0; k < (edit.swaps ?? 1); k++) call(0x14800 + 0x10 * k, 0x1300, 0x00, 4);
  let s = 0x16000, t = 0x17000;
  const table = (names) => { for (const n of names) { g[s++] = 0; w32(t, BASE + s); w32(t + 4, BASE + at[n]); for (const c of n) g[s++] = c.charCodeAt(0); g[s++] = 0; t += 8; } w32(t, 0); w32(t + 4, 0); t += 16; };
  table(EGL); if (!edit.noVg) table(edit.vg ?? VGN);
  if (edit.copy) { table(EGL); if (edit.copy === 'changed') w32(t - 16 - 8 * EGL.length + 4, BASE + at.vgClear); }   // the table a second time
  return { img: g, at };
}

// A core that is only registers and memory: the glue's hooks run when `enter` names an entry
class FakeHle {
  constructor(image) {
    this.image = image; this.hooks = new Map(); this.mem = new Map(); this.regs = null; this.returned = null;
    const m = this.mem, self = this;
    this.sim = {
      read: (a, n) => Uint8Array.from({ length: n }, (_, i) => m.get(a + i) ?? 0), write: (a, b) => b.forEach((v, i) => m.set(a + i, v)),
      u32(a) { const b = this.read(a, 4); return (b[0] | b[1] << 8 | b[2] << 16 | b[3] << 24) >>> 0; }, word(a, v) { this.write(a, new Uint8Array(Uint32Array.of(v).buffer)); },
      set_registers: (r) => { self.regs = r; },
    };
  }
  hook(a, f, name) { this.hooks.set(a, [f, name]); }
  frame() { return [0x20, 8]; }
  return_here(r, frame) { this.regs = r; this.returned = frame; }
}

export function c3dvgUnits() {
  const t = tester(), { ok } = t, { img, at } = synthetic(), lib = vgLibrary(img), n = (o) => o + NOTATION;
  ok(Object.keys(lib.entries).length === EGL.length + VGN.length && [...EGL, ...VGN].every((x) => lib.entries[x] === n(at[x])), 'vgLibrary: every row of both tables, by its name');
  ok(['open', 'display', 'create', 'destroy', 'close'].every((x) => lib.window[x] === n(at[`.${x}`])), `vgLibrary: the window layer by its place among the calls: ${JSON.stringify(lib.window)}`);
  ok(lib.buffers === PAIR && lib.present.fn === n(0x1300) && lib.present.mask === 0 && lib.present.size === 4, `vgLibrary: the buffers' word and the finished frame's callback: ${JSON.stringify([lib.buffers, lib.present])}`);
  ok(vgLibrary(synthetic({ noVg: true }).img) === undefined, 'vgLibrary: an image without the drawing\'s table has no library');
  const refuse = (edit, re, what) => { const e = thrown(() => vgLibrary(synthetic(edit).img)); ok(e && re.test(e.message), `vgLibrary refuses ${what}: ${e?.message}`); };
  refuse({ setup: SETUP.filter((x) => x !== '.create') }, /the calls around eglCreateWindowSurface's are/, 'a set-up with no window made');
  refuse({ teardown: [...TEARDOWN, ...TEARDOWN] }, /2 calls of eglDestroyContext/, 'two tear-downs in one');
  ok(JSON.stringify(vgLibrary(synthetic({ copy: 'same' }).img)) === JSON.stringify(lib), 'vgLibrary: a second copy of a table with the same rows is the same table');
  refuse({ copy: 'changed' }, /2 tables name eglSwapBuffers/, 'a second table with another function');
  refuse({ noSetter: true }, /no setter/, 'an image without the buffers\' setter');
  refuse({ swaps: 2 }, /2 callers/, 'a callback with two callers');
  refuse({ vg: VGN.slice(20, 26) }, /table has 6 rows/, 'a table too short to be the library\'s');
  const b = Uint8Array.of(0xcf, 0xf0, 0xfa, 0xfe, 0x58, 0xff, 0xf8, 0xfe, 0xfc, 0xcf, 0x80, 0x00), v = (o) => { const r = vgBody(b, n(o)); return [r.body - n(o), r.mask, r.size].join(); };
  ok(v(0) === '6,240,184' && v(6) === '3,0,4' && v(9) === '2,128,4' && v(11) === '0,0,0', `vgBody: a 16-bit frame, a frame alone, a register alone, neither: ${[0, 6, 9, 11].map(v)}`);
  ok(/other than/.test(thrown(() => vgBody(Uint8Array.of(0xcf, 0x08), n(0)))?.message), 'vgBody refuses the other registers\' save');

  // the glue
  const h = new FakeHle(img), c = new C3dVg(h, lib), S = h.sim, SP = 0x8A100000, DATA = 0xA2201000, B = [0x62700000, 0x62800000];
  c.install(); c.install();
  ok(h.hooks.size === EGL.length + VGN.length + 5, `install: a hook an entry and one a window call, once: ${h.hooks.size}`);
  // the registers, and the stack words as the callee finds them past its 16-byte (the window layer: 8-byte) frame
  const run = (name, r = {}, stack = []) => {
    const win = name[0] === '.', size = win ? 8 : 16, fn = win ? n(at[name]) : n(at[name]) + 5;
    stack.forEach((x, k) => S.word(SP + size + 4 + 4 * k, x));
    h.regs = { d0: 0, d1: 0, a0: 0, a1: 0, sp: SP, mdr: 0, ...r }; h.returned = null;
    h.hooks.get(fn)[0](h, h.regs);
    return h.regs;
  };
  ok(thrown(() => run('vgClear')) instanceof Unported, 'a vg call before a surface is current is refused');
  ok(thrown(() => run('.create', { d1: 8, a1: 4 })) instanceof Unported, 'a window before the display buffers are given is refused');
  S.word(PAIR, B[0]); S.word(PAIR + 4, B[1]);
  const W = 8, H = 4;
  run('.open'); run('eglInitialize', { a0: 1, a1: DATA, d0: DATA + 4 });
  ok(run('.create', { d1: W, a1: H }).a0 === 1 && h.returned.join() === '32,8', 'the window\'s create gives a handle in a0 and returns by its callers\' frame');
  run('eglChooseConfig', { a0: 1, a1: DATA + 64, d1: DATA + 8, d0: 1 }, [DATA + 12]);
  ok(S.u32(DATA) === 1 && S.u32(DATA + 8) === 1 && S.u32(DATA + 12) === 1, 'eglInitialize and eglChooseConfig write their results');
  ok(run('eglMakeCurrent', { a0: 1, a1: 1, d0: 1, d1: 1 }).d0 === 1 && h.returned.join() === '160,16', 'eglMakeCurrent returns 1 by the prologue\'s own registers and size');
  const floats = (a, xs) => S.write(a, new Uint8Array(Float32Array.from(xs).buffer));
  floats(DATA, [0, 0, 1, 1]); run('vgSetfv', { d0: VG.CLEAR_COLOR, d1: 4, a0: DATA }); run('vgClear', { d0: 0, d1: 0, a0: W, a1: H });
  const pt = run('vgCreatePaint').d0, pa = run('vgCreatePath', { d0: 0, d1: 1, a0: f32(0.5), a1: 0 }, [0, 0, 0xFFF]).d0;
  run('vgSetColor', { d0: pt, d1: 0xFF804080 }); run('vgSetPaint', { d0: pt, d1: 3 }); run('vgSeti', { d0: VG.BLEND_MODE, d1: VG.BLEND_SRC });
  S.write(DATA, Uint8Array.of(2, 4, 4, 4, 0)); S.write(DATA + 8, new Uint8Array(Int16Array.of(0, 0, 4, 0, 4, 2, 0, 2).buffer));   // 2 x 1 at the lower left corner, by the scale of a half
  run('vgAppendPathData', { d0: pa, d1: 5, a0: DATA, a1: DATA + 8 }); run('vgDrawPath', { d0: pa, d1: VG.FILL_PATH });
  const swap = () => run('eglSwapBuffers', { a0: 1, a1: 1 }), px = (b0, x, y) => [...S.read(b0 + (y * W + x) * 4, 4)].join();
  let r = swap();
  ok(px(B[0], 0, H - 1) === '128,64,128,255' && px(B[0], 1, H - 1) === '128,64,128,255' && px(B[0], 2, H - 1) === '255,255,0,0' && px(B[0], 0, 0) === '255,255,0,0',
    `the frame's bytes A, B, G, R with the top row first: ${[px(B[0], 0, H - 1), px(B[0], 0, 0)]}`);
  const tramp = [...S.read(r.pc, 12)], rel = (tramp[1] | tramp[2] << 8 | tramp[3] << 16 | tramp[4] << 24) + r.pc >>> 0;
  ok(tramp[0] === 0xdd && rel === BASE + 0x1300 && tramp.slice(5).join() === [0, 4, 0x80, 1, 0xdf, 0xa0, 16].join()
    && [r.d0, r.d1, r.a0, r.a1, S.u32(SP + 4)].join() === [B[0], W, H, W, 3].join(), `the finished frame's callback gets the buffer, the size and the format, then the swap returns 1: ${tramp} ${rel.toString(16)}`);
  r = swap();
  ok(r.d0 === B[1] && px(B[1], 0, 0) === '0,0,0,0', 'the second frame goes to the second buffer, which holds nothing of the first');
  ok(swap().d0 === B[0] && px(B[0], 0, H - 1) === '128,64,128,255', 'the third to the first again, over the frame it held');
  run('vgLoadIdentity'); run('vgTranslate', { d0: f32(2), d1: f32(3) }); run('vgScale', { d0: f32(2), d1: f32(1) }); run('vgGetMatrix', { a0: DATA });
  ok([...new Float32Array(S.read(DATA, 36).buffer)].join() === '2,0,0,0,1,0,2,3,1', 'the matrix calls take floats in d0 and d1');
  S.write(DATA, new Uint8Array(Int16Array.of(0, 0, 8, 0).buffer)); run('vgModifyPathCoords', { d0: pa, d1: 0, a0: DATA, a1: 2 });
  run('vgPointAlongPath', { d0: pa, d1: 0, a0: DATA, a1: DATA + 4 }, [2, f32(3), DATA + 8, 0]);
  ok([...new Float32Array(S.read(DATA, 12).buffer)].join() === '3,0,1' && run('vgGetError').d0 === 0, 'vgModifyPathCoords: data in a0, count in a1; vgPointAlongPath: x, y in a0, a1, count and distance on the stack, a null tangent left out');
  // a picture of 16 x 8: tile 1's pixel (1, 0) is its second in Morton order, (0, 1) its third; the rest is clear
  const pic = new Uint8Array(16 * 8 * 4); pic.set([255, 1, 2, 3, 128, 4, 5, 6], (64 + 1) * 4);
  const flat = untile(pic, 16, 8), fp = (x, y) => [...flat.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)].join();
  ok(fp(9, 0) === '3,2,1,255' && fp(8, 1) === '6,5,4,128' && flat.reduce((n, v) => n + (v > 0), 0) === 8, `untile: tiles in Morton order, A B G R to r g b a: ${fp(9, 0)} ${fp(8, 1)}`);
  S.write(DATA, pic);
  const im = run('vgCreateImageDataDMP', { d0: 0x401, d1: 16, a0: DATA, a1: 8 }, [512, 7]).d0;
  run('vgSeti', { d0: VG.MATRIX_MODE, d1: VG.IMAGE_USER_TO_SURFACE }); run('vgLoadIdentity');
  run('vgDrawSubImageDMP', { d0: im, d1: 8, a0: 0, a1: 4 }, [4]);
  ok(c.pictures === 1 && run('vgGetError').d0 === 0, 'a picture drawn is counted, with no error');
  swap(); const seen = [px(B[1], 1, H - 1), px(B[1], 0, H - 1)];
  ok(seen[0] === '255,1,2,3', `the picture's part from column 8 at the lower left corner: ${seen}`);
  run('vgDestroyImage', { d0: im });
  ok([{ d0: 0x402, d1: 16, a1: 8 }, { d0: 0x401, d1: 12, a1: 8 }, { d0: 0x401, d1: 16, a1: 16 }].every((q) => thrown(() => run('vgCreateImageDataDMP', { ...q, a0: DATA }, [512, 7])) instanceof Unported),
    'a picture of another format, not in whole tiles or of another size is refused');
  run('vgDrawSubImageDMP', { d0: im }, [8]); ok(run('vgGetError').d0 === VG.BAD_HANDLE, 'a destroyed picture is a bad handle');
  ok(/vgMask/.test(thrown(() => run('vgMask'))?.message) && /eglWaitGL/.test(thrown(() => run('eglWaitGL'))?.message), 'an entry the camera\'s code does not call is refused by its name');
  ok(thrown(() => run('vgAppendPathData', { d0: pa, d1: 0x7FFFFFFF, a0: DATA, a1: DATA })) instanceof Unported, 'a wild count is refused, not read');
  run('eglMakeCurrent', { a0: 1 }); ok(thrown(() => run('vgFlush')) instanceof Unported, 'released, no surface is current');
  const { draws, errors } = c.stats(); run('eglDestroyContext'); run('.destroy'); run('.close');
  ok(draws === 2 && errors === 1 && c.stats().draws === draws && c.stats().errors === errors, `the counters outlive the surface: ${JSON.stringify(c.stats())}`);
  const { vgClear, ...others } = lib.entries, less = thrown(() => new C3dVg(new FakeHle(img), { ...lib, entries: others }).install());
  ok(vgClear && /no vgClear/.test(less?.message), 'install refuses a library without an entry it serves');
  return { checks: t.checks, bad: t.bad };
}

// E148 1.1's drawing code, run-time addresses (D): the surface's set-up and tear-down, Color Creator's objects and renderer,
// and what it needs that is no drawing: the graphics heap's allocator, the resource loader, the send to its update task
const E148 = { surface: 0x60CCEEE0, objects: 0x60CCF16B, colorCreator: 0x60CCF4F7, teardown: 0x60CCF090, alloc: 0x60CCD230, resource: 0x6017934A, updateSend: 0x60CCFD12 };
export async function c3dvgFirmware(image) {
  const { HLE, DATA, disasm } = await import('../src/lab/hle.mjs'), t = tester(), { ok } = t;
  const hle = new HLE({ rom: image, createHash }), sim = hle.sim, lib = vgLibrary(image), c = new C3dVg(hle, lib), sent = [];
  const B = [0x62700000, 0x62800000], W = 256;
  c.install(); sim.word(lib.buffers, B[0]); sim.word(lib.buffers + 4, B[1]);
  hle.hook(disasm(E148.alloc), (h, r) => h.finish(r, { a0: 0x62A00000 }), 'test alloc');
  // the picture the objects ask for, all transparent: its real data is in the resource block, which a bare core does not load
  const PIC = [256, 768], ART = 0x62B00000;
  sim.write(ART, new Uint8Array(PIC[0] * PIC[1] * 4));
  hle.hook(disasm(E148.resource), (h, r) => { sim.word(DATA + 0x100, ART); sim.word(DATA + 0x104, PIC[0] * PIC[1] * 4); h.finish(r, { a0: DATA + 0x100 }); }, 'test resource');
  hle.hook(disasm(E148.updateSend), (h, r) => { sent.push([r.d0 >>> 0, sim.u32(r.a0 >>> 0)]); h.finish(r, { d0: 0 }); }, 'test send');
  const go = (fn, regs = null) => hle.call(disasm(fn), regs);
  go(E148.surface, { d0: W, d1: W }); go(E148.objects);
  // the ring's radius: the distance from the centre at which a row through it has ink, by the frame's own bytes
  const radius = (b) => { const row = sim.read(b + W * 4 * (W / 2), W * 4); for (let x = 0; x < W / 2; x++) if (row[4 * x]) return W / 2 - x; return null; };
  const radii = [];
  for (const [k, sat] of [2, 4].entries()) {
    sim.write(DATA, Uint8Array.of(0, 0, sat, 0)); go(E148.colorCreator, { a0: DATA }); radii.push(radius(B[k]));
  }
  ok(radii.every((x, k) => Math.abs(x - (16 * [2, 4][k] + 1)) <= 1), `Color Creator's ring at values 2 and 4: radii ${radii}, want 33 and 65 (16 a step, and 1)`);
  ok(JSON.stringify(sent) === JSON.stringify([[3, B[0]], [3, B[1]]]), `a frame's message 3 names its buffer: ${JSON.stringify(sent)}`);
  ok(c.vg?.errors === 0 && c.swaps === 2 && c.vg.draws === 22 && c.pictures === 20, `two frames with no call in error: ${JSON.stringify(c.stats())}, want 22 draws, 20 of them pictures`);
  go(E148.teardown); ok(c.vg === null, 'the tear-down releases the surface');
  return { checks: t.checks, bad: t.bad };
}

// The firmware's part in a process of its own (the model is chosen when the lab loads): {status, lines}, or null without E148's block
export async function c3dvgNative() {
  const { MODELS, romPath } = await import('../src/fw/models.mjs');
  if (!fs.existsSync(path.resolve(new URL('../..', import.meta.url).pathname, romPath(MODELS.E148)))) return null;
  const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, '--native'], { env: { ...process.env, OM_EMU_MODEL: 'E148' }, encoding: 'utf8' });
  return { status: r.status, lines: (r.stdout + r.stderr).trim().split('\n') };
}

const RIGHT7 = [...Array(7).fill('right'), 'wait:900'], CLOSED = 'SS_COMMON/ID_ST_CA_REQ_DISP';
// how each body reaches Color Creator from the shooting screen: Picture Mode's row of the control panel, then the wheel
const OPEN_CREATOR = { E148: ['ok', 'ok', 'wait:1500', ...RIGHT7, 'down', 'wait:900'], E144: ['ok', 'wait:1500', 'right', 'right', 'right', 'wait:600', 'ok', 'wait:900', ...RIGHT7, 'info', 'wait:900'] };
// {checks, bad, not_run: [the bodies without their firmware]}
export async function c3dvgSessions(models = Object.keys(OPEN_CREATOR)) {
  const { MODELS, romPath } = await import('../src/fw/models.mjs'), { binPin, blocksPresent } = await import('../host/blobs.mjs'), { read_png } = await import('../checks/lib/png.mjs');
  const t = tester(), { ok } = t, REPO = new URL('../..', import.meta.url).pathname, not_run = [];
  const session = (code, args) => new Promise((done) => {
    const p = spawn(process.execPath, [new URL('../bin/session.mjs', import.meta.url).pathname, '--model', code, '--nvram', 'off', '--no-card', '--c3d', 'native', ...args], { env: { ...process.env, OM_EMU_MODEL: code } });
    let out = '', err = '';
    p.stdout.on('data', (b) => { out += b; }); p.stderr.on('data', (b) => { err += b; });
    p.on('close', (status) => done({ status, err, docs: out.split('\n').filter((l) => l[0] === '{').map((l) => JSON.parse(l)) }));
  });
  const dirs = [process.env.OM_FW_DIR].filter(Boolean).flatMap((d) => [path.resolve(REPO, d), path.resolve(d)]);
  const bin = (m) => [path.join(REPO, binPin(m).rel), ...dirs.map((d) => path.join(d, m.bin))].some((f) => fs.existsSync(f));   // where checks/lib/env.mjs loadNandBin looks
  const run = async (code) => {
    if (!blocksPresent(MODELS[code]) || !bin(MODELS[code])) return void not_run.push(code);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `om-c3d-${code}-`));
    try {
      const r = await session(code, ['--out', dir, ...OPEN_CREATOR[code], 'shot:a.png', 'main_dial:+2', 'wait:500', 'shot:b.png', 'sub_dial:+2', 'wait:500', 'shot:c.png', 's1', 'wait:900']);
      const sum = r.docs.at(-1) ?? {}, frames = r.docs.filter((d) => d.token?.startsWith('shot:')).map((d) => d.frame);
      ok(r.status === 0 && sum.ok === true, `${code}: the session ends well: ${r.status} ${r.err.trim().split('\n').at(-1)}`);
      if (!sum.ok) return;
      ok(frames.length === 3 && new Set(frames).size === 3, `${code}: each dial changes the frame: ${frames}`);
      const [w, h, rows] = read_png(path.join(dir, 'a.png')), ink = [0, 0, 0];     // pixels with one of red, green and blue well above the two others
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) if (rows[y][3 * x + k] > 60 + Math.max(rows[y][3 * x + (k + 1) % 3], rows[y][3 * x + (k + 2) % 3])) ink[k]++;
      ok(ink.every((n) => n > 700), `${code}: the wheel's red, green and blue parts are on the display: ${ink} pixels`);
      const last = r.docs.at(-2);
      ok(last.gui === CLOSED, `${code}: a half press goes back to shooting: ${last.gui}`);
      const { c3d, stand_ins: used } = sum;
      ok(c3d?.errors === 0 && c3d.swaps >= 3 && c3d.pictures > 0 && c3d.draws > c3d.pictures, `${code}: the library's counts: ${JSON.stringify(c3d)}`);
      ok(['H-C3DTASKS', 'S-C3DGPU', 'S-C3DRES', 'S-C3DVG'].every((x) => used.includes(x)) && !used.includes('S-C3D'), `${code}: its stand-ins: ${used.filter((x) => /C3D/.test(x))}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  for (const m of models) await run(m);
  if (fs.existsSync(path.join(REPO, romPath(MODELS.E143)))) {
    const r = await session('E143', ['wait:10']);
    ok(r.status !== 0 && /drawing tasks run on CPU 1/.test(r.err), `E143 refuses --c3d native: ${r.status} ${r.err.trim().split('\n').at(-1)}`);
  }
  return { checks: t.checks, bad: t.bad, not_run };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const say = (what, u) => { console.log(`${what}: ${u.checks - u.bad.length}/${u.checks}`); u.bad.forEach((x) => console.log('  ', x)); process.exitCode ||= u.bad.length ? 1 : 0; };
  if (process.argv.includes('--native')) {
    if (process.env.OM_EMU_MODEL !== 'E148') { console.error('test_c3dvg.mjs --native: set OM_EMU_MODEL=E148'); process.exit(2); }
    const k = process.argv.indexOf('--image');
    const { MODELS, romPath } = await import('../src/fw/models.mjs'), { expandImage } = await import('../src/fw/expand.mjs');
    const image = k > 0 ? new Uint8Array(fs.readFileSync(process.argv[k + 1]))
      : expandImage(new Uint8Array(fs.readFileSync(path.resolve(new URL('../..', import.meta.url).pathname, romPath(MODELS.E148)))));
    say('c3dvg on E148\'s drawing code', await c3dvgFirmware(image));
  } else if (process.argv.includes('--sessions')) {
    const u = await c3dvgSessions();
    say('c3dvg sessions', u);
    if (u.not_run.length) console.log(`   NOT RUN (no firmware): ${u.not_run.join(' ')}`);
  } else say('c3dvg', c3dvgUnits());
}
