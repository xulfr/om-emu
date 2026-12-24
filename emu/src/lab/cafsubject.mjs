// Continuous AF on a made-up scene with a subject (docs/hle-gaps/4.4.md 4.4.17): the focus library's own start and cycle
// run on a machine that holds the firmware alone, choose the AF area, put the AF point, and the lock-on of
// src/lab/caf.mjs answers the lens movement. The addresses are the body's (src/fw/facts.mjs cafTargets).
//
// Of the firmware: when the subject is asked for, the choice between it and the user's target, the cells it covers,
// which of a body and its parts is taken, when the choice is made again, the AF point's block, hold or follow, the
// movement asked for. What the lab does around it, none of it a camera's:
//   S-CAFGATE   the answer to "is there a recognised subject", which the OM-5 II's firmware always answers with no, and
//               the target slots it would be read from (the body, and up to two parts), filled from the scene
//   S-CAFPUT    on a body whose setters of a recognised subject's AF point are empty (the OM-5 II): the firmware's own
//               setter for C-AF+TR's target run on the slot chosen, with the kinds the OM-5's setters write
//   S-CAFRANGE  the start's ranging, the sensor's read and the ranging of the area: no pixels. The area sees what the
//               scene has at its middle, the subject inside its box and the background elsewhere, always in reach;
//               which of the cells it covers a camera would take is not modelled (`mixed` says when it matters)
//   S-CAFUSER   the user's AF target: one area, the middle one unless told otherwise
//   H-CAFCYCLE  a cycle a frame, one after another in place of C-AF's task; the shot's words are 0
// and src/lab/caf.mjs's own for the lens and the time.
import { CafBench, CafError, AREA, LEVELS, optics } from './caf.mjs';
import { FirmwareError } from './errors.mjs';
import { cafTargets } from '../fw/facts.mjs';

// The kind of area the choice leaves: the two the scene can lead to, by the code that sets them
export const KINDS = { 0: 'none', 5: 'user', 7: 'subject' };
export const PARTS = { 0: 'body', 1: 'part 1', 2: 'part 2', 255: null };
// the AF modes whose cycle ranges and chooses: "C:CAF Start" is 2's choice, "C:CAF Restart" 3's
export const MODES = { start: 2, restart: 3 };
export const GRID = 11, FRAME = { w: 640, h: 480 };
const SLOT = 24, POINT = 0x34, PUT_KIND = [10, 11, 12];                     // the kinds: the OM-5's three setters
const SHOT = AREA + 0x800, SHOT_PTR = 44, CELL = AREA + 0x900, LIMIT = 5000000;

const u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;

export class SubjectBench {
  // env: { rom, createHash } (checks/lib/env.mjs loadImage); user: the cell [column, row] of the user's AF target
  // lab: a session's lab to run in (its RAM as the session's program left it) instead of a machine of its own; gate
  // 'scene' (S-CAFGATE and S-CAFPUT answer from the scene) or 'firmware': whatever the code in memory does, so that a
  // program that answers the gate and puts the point itself, a card's bird detector, is what is tested. The scene's
  // subject is then only what the lens sees (S-CAFRANGE)
  constructor(env, { lens = {}, user = [5, 5], lab: shared = null, gate = 'scene' } = {}) {
    if (!['scene', 'firmware'].includes(gate)) throw new RangeError(`the gate ${JSON.stringify(gate)}: want scene or firmware`);
    this.gate = gate;
    try { this.f = cafTargets(env.rom); } catch (e) { throw new CafError(`C-AF: ${e.message}`); }
    if (!this.f) throw new CafError('C-AF: this firmware does not choose its AF area in the form the rule reads (src/fw/facts.mjs cafTargets)');
    if (!(Array.isArray(user) && user.length === 2 && user.every((v) => Number.isInteger(v) && v >= 0 && v < GRID))) throw new RangeError(`the user's AF target ${JSON.stringify(user)}: want a column and a row, 0..${GRID - 1}`);
    this.optics = optics(lens);
    this.drive = new CafBench(env, { depth: this.optics.depth, lab: shared });
    this.lab = this.drive.lab;
    this.stand_ins = new Set();
    this.scene = null;
    this.asked = 0;
    const { f, lab } = this, stub = (fn, name, value) => this.drive.stub(fn, (h, r) => { this.stand_ins.add(name); h.finish(r, { d0: value() >>> 0 }); }, name);
    this.drive.stub(f.gateway, (h, r) => { this.asked++; h.sim.run([], true); }, 'obs-cafgate', true);
    if (gate === 'scene') stub(f.gate, 'S-CAFGATE', () => this._offer());
    stub(f.range_start, 'S-CAFRANGE', () => 0);
    stub(f.sensor, 'S-CAFRANGE', () => 0);
    stub(f.range, 'S-CAFRANGE', () => { this.ranges++; return 0; });
    const n = this.drive.within(() => this._call(f.number, { d0: user[0], d1: user[1] })).d0 & 0xffff;
    lab.sim.write(f.state.user, Uint8Array.of(n & 0xff, n >> 8));
    this.stand_ins.add('S-CAFUSER');
  }
  close() { this.drive.close(); }
  // C-AF starts on what the scene has now. scene: {background, the distance in mm; subject: null or {x, y, w, h, mm,
  // parts: [{x, y, w, h}]}, the box's middle and size in the 640 x 480 frame}; mode: a MODES name; level: C-AF Sensitivity
  start(scene, how = {}) { return this.drive.within(() => this._start(scene, how)); }
  _start(scene, { mode = 'start', level = 0 }) {
    if (!(mode in MODES)) throw new RangeError(`the choice ${mode}: want ${Object.keys(MODES).join(' or ')}`);
    if (!LEVELS.includes(level)) throw new RangeError(`C-AF Sensitivity ${level}: want -2..2`);
    this._scene(scene);
    this.mode = MODES[mode];
    this._w32(this.f.state.mode, this.mode);
    this.drive.start(level);
    this.asked = 0;
    const d0 = this._call(this.f.start, { d0: this.mode, d1: 0 }).d0 & 0xffff;
    if (d0) throw new CafError(`C-AF: the start answers ${d0}`);
    this.lens = this.optics.position(scene.background);
    const point = this._point();
    this.area = this._area();
    return { asked: this.asked, area: this.area, kept: this._u8(this.f.state.keep) === 1, point };
  }
  // One frame: the cycle ranges the area it has, moves the lens, and chooses the area of the next frame.
  // (A-CAFORDER: the cells ranged are those the last choice left; the choice the cycle makes before it ranges gives only
  // the height on the sensor that is read.)
  // Returns {ranged, the area the frame was focused with; seen, what its middle saw; mixed, whether another of its cells
  // saw the other thing, so that a camera's own pick among them could differ (null where the body keeps no cells); mm; measured, lens, drive (pulses), status,
  // name, of caf.mjs's frame; area, the next frame's; asked, how often the firmware asked for a subject; point}
  frame(ms, scene) { return this.drive.within(() => this._frame(ms, scene)); }
  _frame(ms, scene) {
    if (this.mode === undefined) throw new CafError('C-AF: a frame before start()');
    this._scene(scene);
    const { lab } = this, shot = new Uint8Array(0x100);
    new DataView(shot.buffer).setUint32(SHOT_PTR, SHOT + 0x80, true);
    lab.sim.write(SHOT, shot);
    this.asked = 0;
    this.ranges = 0;
    const d0 = this._call(this.f.cycle, { d0: this.mode, d1: 0, a0: SHOT, a1: SHOT + 0xc0 }, new Uint8Array(12)).d0 & 0xffff;
    if (d0 || this.ranges !== 1) throw new CafError(`C-AF: the cycle answers ${d0} and ranged ${this.ranges} times, want 0 and once`);
    const ranged = this.area, point = this._point();
    this.area = this._area();
    const out = { ms, ranged, asked: this.asked, area: this.area, point, lens: this.lens };
    if (!ranged.at) return { ...out, seen: null, mixed: null, mm: null, measured: null, drive: 0, status: null, name: 'no-area' };
    const on = inside(scene.subject, ...ranged.at), mm = on ? scene.subject.mm : scene.background, measured = this.optics.position(mm);
    const mixed = ranged.covers && ranged.covers.some((at) => inside(scene.subject, ...at) !== on);
    const { drive, status, name } = this.drive.frame({ ms: ms + 1000, measured, lens: this.lens, area: ranged.cell[1] * GRID + ranged.cell[0] });
    this.lens += drive;
    return { ...out, seen: on ? 'subject' : 'background', mixed, mm, measured, drive, status, name };
  }
  _scene(s) {
    this.optics.position(s.background);
    if (s.subject) { checkBox(s.subject, 'subject'); this.optics.position(s.subject.mm); (s.subject.parts ?? []).forEach((p) => checkBox(p, 'part')); }
    if ((s.subject?.parts ?? []).length > 2) throw new RangeError('the subject has more than two parts');
    this.scene = s;
  }
  // S-CAFGATE: the slots as a recogniser would leave them, and the answer
  _offer() {
    const s = this.scene.subject, boxes = s ? [s, ...(s.parts ?? [])] : [];
    this.f.state.slots.forEach((at, k) => this.lab.sim.write(at, slot(boxes[k], PUT_KIND[k])));
    return s ? 1 : 0;
  }
  // the area the choice left: {kind, name, part, cell [column, row], cells [left, right, top, bottom] (null on a body
  // that does not keep them), at (the cell's middle in the frame),
  // covers (the middle of every cell covered)}
  _area() {
    const { kind, part, cells: kept, point } = this.f.state, k = u32(this._read(kind, 4), 0), p = this._u8(part);
    if (!(k in KINDS) || !(p in PARTS)) throw new CafError(`C-AF: the area's kind ${k} (part ${p}) is not one the scene can lead to`);
    if (k === 0) return { kind: k, name: KINDS[k], part: null, cell: null, cells: null, at: null, covers: null };
    // the middle cell is the state's own on a body that keeps it, or else the number the AF point was put with
    const n = this._read(point + 2, 2), number = n[0] | n[1] << 8;
    const cell = kept === null ? [number % GRID, Math.floor(number / GRID)] : [...this._read(kept, 2)], cells = kept === null ? null : [...this._read(kept + 2, 4)];
    const covers = cells && [];
    if (cells) for (let y = cells[2]; y <= cells[3]; y++) for (let x = cells[0]; x <= cells[1]; x++) covers.push(this._middle([x, y]));
    return { kind: k, name: KINDS[k], part: PARTS[p], cell, cells, at: this._middle(cell), covers };
  }
  _middle(cell) {
    this.lab.sim.write(CELL, Uint8Array.from(cell));
    this._call(this.f.centre, { a0: CELL, a1: CELL + 8 });
    const b = this._read(CELL + 8, 8);
    return [u32(b, 0), u32(b, 4)];
  }
  // the AF point in force: {kind (10 body, 11 and 12 its parts, 4 the tracked target, others the user's), x, y, w, h}
  _point() {
    const { f, lab } = this, k = u32(this._read(f.state.kind, 4), 0), p = this._u8(f.state.part);
    if (this.gate === 'scene' && f.setters_bare && k === 7 && p < 3) {
      this.stand_ins.add('S-CAFPUT');
      const was = this._read(f.state.track, SLOT);
      lab.sim.write(f.state.track, this._read(f.state.slots[p], SLOT));
      this._call(f.track_setter);
      lab.sim.write(f.state.track, was);
      lab.sim.write(f.state.point, Uint8Array.of(PUT_KIND[p]));
    }
    const b = this._read(f.state.point, POINT);
    return { kind: b[0], area: b[2] | b[3] << 8, x: u32(b, 0x10), y: u32(b, 0x14), w: b[0x18] | b[0x19] << 8, h: b[0x1a] | b[0x1b] << 8, of: [u32(b, 8), u32(b, 12)] };
  }
  _read(a, n) { return Uint8Array.from(this.lab.sim.read(a, n)); }
  _u8(a) { return this.lab.sim.read(a, 1)[0]; }
  _w32(a, v) { this.lab.sim.write(a, Uint8Array.of(v & 0xff, v >>> 8 & 0xff, v >>> 16 & 0xff, v >>> 24)); }
  _call(fn, regs = {}, stack = null) {
    try { return this.lab.call(fn, Object.fromEntries(Object.entries(regs).map(([k, v]) => [k, v >>> 0])), stack, null, LIMIT); } catch (e) {
      if (!(e instanceof FirmwareError) || e instanceof CafError) throw e;
      throw new CafError(`C-AF: ${fn.toString(16)}: ${e.message}`);
    }
  }
}

function checkBox(b, what) {
  if (!['x', 'y', 'w', 'h'].every((k) => Number.isInteger(b[k]) && b[k] >= (k === 'w' || k === 'h' ? 1 : 0)) || b.x >= FRAME.w || b.y >= FRAME.h || b.w > FRAME.w || b.h > FRAME.h) throw new RangeError(`the ${what} ${JSON.stringify(b)}: want its middle and size inside ${FRAME.w} x ${FRAME.h}`);
}
const inside = (b, x, y) => !!b && Math.abs(x - b.x) * 2 <= b.w && Math.abs(y - b.y) * 2 <= b.h;
function slot(box, kind) {
  const out = new Uint8Array(SLOT), v = new DataView(out.buffer);
  if (!box) return out;
  out[0] = kind; out[1] = 1;
  [FRAME.w, FRAME.h, box.x, box.y].forEach((n, k) => v.setUint32(4 + 4 * k, n, true));
  v.setUint16(20, box.w, true); v.setUint16(22, box.h, true);
  return out;
}

// The scene as text: `subject:X,Y,WxH,MM@FROM-TO`, times in ms, FROM or TO left out for the start or the end; a second
// box `>X,Y` before the @ moves the middle there evenly over the span. Several spans must not overlap.
export function parseSubject(text) {
  const m = /^(\d+),(\d+),(\d+)x(\d+),(\d+)(?:>(\d+),(\d+)(?:,(\d+))?)?(?:@(\d*)-(\d*))?$/.exec(String(text).trim());
  if (!m) throw new RangeError(`the subject ${JSON.stringify(text)}: want X,Y,WxH,MM[>X,Y[,MM]][@FROM-TO]`);
  const n = (k) => (m[k] === undefined || m[k] === '' ? null : Number(m[k]));
  const out = { x: n(1), y: n(2), w: n(3), h: n(4), mm: n(5), to: m[6] === undefined ? null : { x: n(6), y: n(7), mm: n(8) ?? n(5) }, from: n(9) ?? 0, until: n(10) };
  checkBox(out, 'subject');
  if (out.to) checkBox({ ...out, ...out.to }, 'subject');
  if (out.until !== null && out.until <= out.from) throw new RangeError(`the subject ${JSON.stringify(text)}: it ends before it starts`);
  if (out.to && out.until === null) throw new RangeError(`the subject ${JSON.stringify(text)}: a move wants its end, @FROM-TO`);
  return out;
}
export function subjectAt(spans, ms) {
  const s = spans.find((p) => ms >= p.from && (p.until === null || ms < p.until));
  if (!s) return null;
  const part = s.to ? (ms - s.from) / (s.until - s.from) : 0, mix = (k) => Math.round(s[k] + ((s.to?.[k] ?? s[k]) - s[k]) * part);
  return { x: mix('x'), y: mix('y'), w: s.w, h: s.h, mm: mix('mm') };
}
// A run: {start, frames}. spans: parseSubject's; restart: a time C-AF is started again at, or null
export function runScene(bench, { spans = [], background = 5000, ms = 1000, fps = 30, mode = 'start', level = 0, restart = null } = {}) {
  if (!(fps > 0 && fps <= 240)) throw new RangeError(`${fps} frames a second: want 1..240`);
  const order = [...spans].sort((a, b) => a.from - b.from);
  if (order.some((s, k) => k && (order[k - 1].until === null || order[k - 1].until > s.from))) throw new RangeError('two subjects at one time');
  const at = (t) => ({ background, subject: subjectAt(spans, t) }), start = bench.start(at(0), { mode, level }), frames = [], restarts = [];
  for (let k = 0; k * 1000 / fps < ms; k++) {
    const t = k * 1000 / fps;
    if (restart !== null && !restarts.length && t >= restart) {
      const lens = bench.lens;
      restarts.push({ ms: t, ...bench.start(at(t), { mode: 'restart', level }) });
      bench.lens = lens;
    }
    frames.push(bench.frame(t, at(t)));
  }
  return { start, restarts, frames };
}
