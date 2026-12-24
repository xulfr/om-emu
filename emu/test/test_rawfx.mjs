// OMKit's effects in RAW off the camera (host/rawfx.mjs, host/rawpic.mjs, bin/rawfx.mjs).
//
// rawfxUnits (no firmware, no OMKit): the OMKD image reader's refusals on an image the test makes, the memory's map of
// unknown bytes, a request's bands, the RAW's packing against refs/rawfx.mjs, the plan's reader, the pictures.
//
// --programs (an OMKit checkout: $OM_OMKIT; a C compiler): the programs of its resources/dsp on the engine's emulator
// against refs/rawfx.mjs's formulas, on small random planes: FXK, FXG, FXO and FXM to the bit, FXU within 2; and one
// effect's plan; FXN, where the tree has it, to the bit. Two behaviours a caller has to know are held by name:
//   - FXO runs its both-sides loop at least once: with a largest d of 0 its taps land on x - 1 and x + 1, not on x;
//   - FXM never darkens: a cell with M below M0 adds nothing.
//
// --effects (the same needs; about half a minute): whole effects on a still of 524 rows (host/rawfx.mjs shortPlan) with
// lights at known places, measured in the RAW: Star Light's rays (one line each, on the light, how long and how wide,
// their colour under a white and a warm light, none from a dim one), clarity both ways, glow and halation. What they hold
// is the look the tree's own headers ask for, on the emulator: no camera's picture has been compared.
//   node emu/test/test_rawfx.mjs [--programs] [--effects]
import { planOf, runPlan, shortPlan, readPlan, programsOf, request, bands, Memory, RawFxError, RAW } from '../host/rawfx.mjs';
import { packRow, unpackRow, rawOf, nightLight, develop, changes, BLACK } from '../host/rawpic.mjs';
import { omkdImage, crc32, OmkdRefused } from '../src/fw/omkd.mjs';
import * as ref from '../refs/rawfx.mjs';

const tester = () => { const bad = []; let checks = 0; return { bad, get checks() { return checks; }, ok: (c, what) => { checks++; if (!c) bad.push(what); } }; };
const refused = (fn, type) => { try { fn(); return null; } catch (e) { if (type && !(e instanceof type)) throw e; return e.message; } };
const random = (seed) => () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16;

// an OMKD image of `words` idle words
function image({ words = 2, param = [16, 0x1600], constants = new Uint8Array(0), constAt = 0x1000, edit = () => {} } = {}) {
  const b = new Uint8Array(64 + 64 * words + Math.ceil(constants.length / 64) * 64), v = new DataView(b.buffer);
  v.setUint32(0, 0x444b4d4f, true); v.setUint16(4, 1, true); v.setUint16(6, 64, true); v.setUint32(8, words, true); v.setUint16(12, 64, true); v.setUint16(14, 40, true);
  v.setUint16(16, param[0], true); v.setUint16(18, param[1], true); v.setUint16(20, constants.length, true); v.setUint16(22, constAt, true); v.setUint16(24, 16, true); v.setUint16(26, 0x1680, true);
  v.setUint32(0x1c, 0xffffffff, true); b.set(new TextEncoder().encode('TEST'), 0x28); b.set(constants, 64 + 64 * words);
  edit(b, v);
  const z = b.slice(); z.fill(0, 0x24, 0x28); v.setUint32(0x24, crc32(z), true);
  return b;
}

export function rawfxUnits() {
  const t = tester();
  t.ok(crc32(new TextEncoder().encode('123456789')) === 0xcbf43926, 'crc32: its check value');
  const im = omkdImage(image({ constants: Uint8Array.of(1, 2, 3, 4) }));
  t.ok(im.name === 'TEST' && im.words === 2 && im.param.at === 0x1600 && im.constants.join() === '1,2,3,4' && im.estUs === null, 'omkdImage: a good image');
  for (const [what, why, b] of [
    ['short', /shorter/, new Uint8Array(12)], ['magic', /not an OMKD/, image({ edit: (x) => { x[0] = 0; } })],
    ['length', /its head says/, image().subarray(0, 128)], ['line tail', /word 1: its line/, image({ edit: (x) => { x[64 + 64 + 50] = 1; } })],
    ['no words', /number of words/, image({ words: 0 })], ['place', /parameters' place/, image({ param: [16, 0x16f8] })],
    ['overlap', /overlap/, image({ constants: new Uint8Array(4), constAt: 0x1604 })],
  ]) { const e = refused(() => omkdImage(b), OmkdRefused); t.ok(e && why.test(e), `omkdImage, ${what}: ${e}`); }
  const flip = image(); flip[70] ^= 1;
  t.ok(/CRC/.test(refused(() => omkdImage(flip), OmkdRefused) ?? ''), 'omkdImage: a changed byte');

  const m = new Memory([[0xa4000000, 64]]); m.unknown(0xa4000000, 64).fill(1); m.put(0xa4000010, Uint8Array.of(7, 8));
  t.ok(m.data(0xa4000011, 1)[0] === 8 && m.unknown(0xa4000000, 64).reduce((a, x) => a + x) === 62, 'Memory: a write makes its bytes known');
  t.ok(new Memory([], m.share).data(0xa4000010, 1)[0] === 7, 'Memory: shared with a worker');
  t.ok(/outside/.test(refused(() => m.data(0xa400003f, 2)) ?? ''), 'Memory: a read past its end');

  // the bands of a request cover its rows once, in order, each with the first row's addresses moved
  const fxm = { prog: 'FXM', rows: 100, words: [0xa1000000, 0xa4000000, 8384, 1, 2, 2624, 3, 10, 972, 99, 4095] }, parts = bands(fxm, 24);
  t.ok(parts.map((p) => p[1]).join() === '24,24,24,24,4' && parts.every(([w], i) => w[7] === 10 + 24 * i && w[0] === 0xa1000000 + 96 * i * 8384 && w[9] === parts[i][1] - 1 && w[3] === 1), 'bands: FXM');
  t.ok(bands(fxm, 0).length === 1 && bands(fxm, 0)[0][0] === fxm.words, 'bands: uncut');
  const g = bands({ prog: 'FXG', rows: 0, words: [11, 22, 33, 3, 768, 244, 11, 8, 255, 14, 9] }, 24);
  t.ok(g.length === 3 && g.every(([w], i) => w.join() === [[11, 22, 33][i], 0, 0, 1, 768, 244, 11, 8, 255, 14, 9].join()), 'bands: FXG, one plane each');
  const u = bands({ prog: 'FXU', rows: 0, words: [2, ...Array.from({ length: 11 }, (_, i) => 100 + i), 1, 2, 3, 4, 5, 6, 7, 8, ...new Array(8).fill(0), 9] }, 24);
  t.ok(u.length === 2 && u[1][0].join() === [1, ...Array.from({ length: 11 }, (_, i) => 100 + i), 5, 6, 7, 8, ...new Array(12).fill(0), 9].join(), 'bands: FXU, one plane each');

  t.ok(/line/.test(refused(() => readPlan('what 1')) ?? '') && /geometry/.test(refused(() => readPlan('geom 1 2 3')) ?? ''), 'readPlan: refusals');

  // shortPlan: the rows words of a gaussian and of the mix, one band kept, the lower edge's step dropped
  const short = shortPlan({ steps: [{ prog: 'FXC', rows: 12, words: [1] }, { prog: 'FXC', rows: 12, words: [2] }, { edge: 1, rows: 972 }, { prog: 'FXG', rows: 0, words: [1, 2, 3, 3, 768, 243] },
    { prog: 'FXM', rows: 486, words: [1, 2, 3, 4, 5, 6, 7, 0, 972, 485, 4095] }, { prog: 'FXM', rows: 486, words: [9, 2, 3, 4, 5, 6, 7, 486, 972, 485, 4095] }] }, 32);
  t.ok(short.rows === RAW.y + 512 && short.steps.map((s) => s.prog ?? 'edge').join() === 'FXC,edge,FXG,FXM' && short.steps[1].rows === 128 && short.steps[2].words[5] === 32 && short.steps[3].words.slice(7, 10).join() === '0,128,127' && short.steps[3].rows === 128, 'shortPlan: 32 rows of D');
  t.ok(/multiple of 16/.test(refused(() => shortPlan({ steps: [] }, 40), RawFxError) ?? '') && /not known here/.test(refused(() => shortPlan({ steps: [{ prog: 'FXL', words: [] }] }, 32), RawFxError) ?? ''), 'shortPlan: refusals');

  const rnd = random(5), px = Uint16Array.from({ length: RAW.width }, () => rnd() & 4095), row = new Uint8Array(RAW.pitch), back = new Uint16Array(RAW.width);
  packRow(px, row, 0); unpackRow(row, 0, back);
  t.ok(ref.unpackRow(row, RAW.width).join() === px.join() && back.join() === px.join(), 'a row packed and read back, by both readers');
  t.ok([[5, 2, 2], [7, 2, 4], [6, 4, 2], [5, 4, 1]].every(([a, b, v]) => ref.even(a, b) === v), 'half to even');

  // a grey of 0.5 has G at the middle of the range and comes out grey; the scene's lamps are at white
  const grey = rawOf((x, y, c) => { c.fill(0.5); }), d = develop(grey, { scale: 16 });
  unpackRow(grey, 100 * RAW.pitch, back);
  t.ok(back[1] === Math.round(BLACK + 0.5 * (RAW.white - BLACK)) && d.w === 162 && d.h === 121 && [0, 1, 2].every((k) => Math.abs(d.rgba[k] - 188) <= 1), 'a grey RAW and its development');
  const c = [0, 0, 0]; nightLight(0.62, 0.2, c);
  t.ok(c[0] > 10, 'the night scene: a lamp above white');
  const edited = grey.slice(); edited[100 * RAW.pitch + 32] ^= 1;
  const ch = changes(grey, edited);
  t.ok(ch.up + ch.down === 1, 'changes: one pixel');
  return { checks: t.checks, bad: t.bad };
}

const A = 0xa4000000;
export function programUnits(omkit) {
  const t = tester(), im = programsOf(omkit), rnd = random(1);
  const fresh = (n = 0x2000000) => new Memory([[A, n]]);
  const put16 = (m, at, a) => m.put(at, new Uint8Array(Uint16Array.from(a).buffer)), get16 = (m, at, n) => new Uint16Array(m.data(at, 2 * n).slice().buffer);
  const plane = (n, f) => Uint16Array.from({ length: n }, f);
  const far = (pairs) => pairs.reduce((a, [x, y]) => Math.max(a, Math.abs(x - y)), 0);
  const run = (prog, words, m) => { const r = request(im[prog], words, m); t.ok(r.stop === 'halt' && !r.lapses.length && !r.unknown, `${prog}: ${r.stop}, ${r.lapses[0] ?? ''}, ${r.unknown} bytes unknown`); return r; };

  { // FXK: two rows of cells
    const m = fresh(), rows = Array.from({ length: 8 }, () => plane(RAW.width, () => rnd() & 4095)), D = A + 0x800000;
    rows.forEach((r, y) => { const b = new Uint8Array(RAW.pitch); packRow(r, b, 0); m.put(A + y * RAW.pitch, b); });
    run('FXK', [A, D, 2624, 0x40000, 1], m);
    for (let y = 0; y < 2; y++) ref.cells(rows.slice(4 * y, 4 * y + 4), 1304).forEach((want, p) => t.ok(get16(m, D + p * 0x40000 + y * 2624, 1304).join() === want.join(), `FXK: plane ${p}, row ${y}`));
  }
  const plan = planOf({ omkit, bloom: 3, wb: [256, 220] }), first = (prog) => plan.steps.find((s) => s.prog === prog).words;
  { // FXG: 24 rows of 82 cells
    const taps = first('FXG').slice(10), m = fresh(), pitch = 96, a = plane(24 * pitch, (_, i) => (i % pitch < 82 ? rnd() : 7777));
    put16(m, A, a);
    run('FXG', [A, 0, 0, 1, 2 * pitch, 24, 3, 18, (1 << 18) - 1, 1, ...taps], m);
    const got = get16(m, A, 24 * pitch), want = ref.gauss({ data: a, pitch }, 24, 82, taps);
    t.ok(want.every((r, y) => r.every((v, x) => v === got[y * pitch + x])), 'FXG: against the gaussian');
  }
  { // FXU: one plane, 61 rows of 82 cells by 4
    const m = fresh(), S = A + 0x100000, T = A + 0x800000, a = plane(61 * 96, () => rnd() % 40000), b = plane(244 * 384, () => rnd() % 30000);
    const words = plan.steps.filter((s) => s.prog === 'FXU')[1].words.slice();
    words[0] = 1; words.splice(12, 16, A, T, S, words[15], ...new Array(12).fill(0));
    put16(m, S, a); put16(m, A, b);
    run('FXU', words, m);
    const got = get16(m, T, 244 * 384), pairs = [];
    for (let y = 0; y < 243; y += 3) for (let x = 0; x < 328; x++) pairs.push([got[y * 384 + x], ref.enlarge({ data: a, pitch: 96 }, 61, 82, b[y * 384 + x], y, x, words[15], words[1])]);
    t.ok(far(pairs) < 2, `FXU: ${far(pairs)} from the enlargement`);
  }
  if (im.FXO) { // 40 rows of 352 cells
    const rows = 40, pitch = 384, cols = 352;
    const both = (dmax, taps, name, read = taps) => {
      const m = fresh(), a = plane(rows * pitch, () => rnd() % 20000), w = new Array(64).fill(0), order = [...taps].sort((p, q) => q.d - p.d);
      put16(m, A, a);
      w.splice(0, 8, A, 2 * pitch, rows, cols / 32, A + 0x800000, A + 0x800000 + 64 * rows, dmax, taps.length);
      order.forEach(({ d, dy, w: k }, i) => { w[8 + d]++; w[24 + i] = ((dy + 15) | (k << 16)) >>> 0; });
      run('FXO', w, m);
      const got = get16(m, A, rows * pitch), want = ref.rays({ data: a, pitch }, rows, cols, read);
      t.ok(want.every((r, y) => r.every((v, x) => v === got[y * pitch + x])), `FXO: ${name}`);
    };
    both(2, [{ d: 2, dy: 1, w: 3000 }, { d: 1, dy: -2, w: 5000 }, { d: 0, dy: 3, w: 7000 }, { d: 0, dy: -3, w: 900 }], 'taps on both sides and on the column');
    both(1, [{ d: 1, dy: 0, w: 0 }, { d: 0, dy: 3, w: 7000 }, { d: 0, dy: -4, w: 900 }], 'the column alone, a zero tap at d 1');
    const column = [{ d: 0, dy: 3, w: 7000 }, { d: 0, dy: -4, w: 900 }];
    both(0, column, 'a largest d of 0: the taps on x - 1 and x + 1', column.map((x) => ({ ...x, d: 1 })));
  }
  for (const prog of ['FXM', 'FXN'].filter((x) => im[x])) { // two rows of cells from row 3 on, M above and below M0
    const m = fresh(), stride = 0x26eb00, M0 = A, M = A + 0xc00000, S = A + 0x1800000, C = S + 0x100000, pitch = 1312;
    const m0 = [0, 1, 2, 3].map(() => plane(12 * pitch, () => 4000 + (rnd() % 4000))), m1 = m0.map((a, p) => a.map((v, i) => v + Math.round(800 * Math.sin(i / 7 + p)) + (rnd() % 50)));
    m0.forEach((a, p) => put16(m, M0 + p * stride, a)); m1.forEach((a, p) => put16(m, M + p * stride, a));
    const raw = Array.from({ length: 8 }, () => plane(RAW.width, () => rnd() & 4095));
    raw.forEach((r, y) => { const b = new Uint8Array(RAW.pitch); packRow(r, b, 0); m.put(S + y * RAW.pitch, b); });
    run(prog, [S, C, RAW.pitch, M0, M, 2 * pitch, stride, 3, 12, 1, RAW.white], m);
    let off = 0, wrongWay = 0;
    for (let y = 0; y < 8; y++) {
      const got = ref.unpackRow(m.data(C + y * RAW.pitch, RAW.pitch), RAW.width);
      for (let x = 16; x < 5180; x++) {
        const p = (y & 1) * 2 + (x & 1), at = (a) => (r, c) => a[p][r * pitch + c];
        if (got[x] !== (prog === 'FXM' ? ref.mix : ref.darken)(raw[y][x], at(m1), at(m0), y + 12, x, RAW.white)) off++;
        if (prog === 'FXM' ? got[x] < raw[y][x] : got[x] > raw[y][x]) wrongWay++;
      }
    }
    t.ok(off === 0, `${prog}: ${off} pixels off the formula`);
    t.ok(wrongWay === 0, `${prog}: ${wrongWay} pixels ${prog === 'FXM' ? 'darker' : 'brighter'} than the RAW`);
  }
  return { checks: t.checks, bad: t.bad };
}

// ---- Whole effects on a short still
const ROWS = 32, WB = [256, 220], GAIN = [WB[0] / 128, 1, WB[1] / 128], MID = 248;        // MID: the lights' row, a cell of D's middle
const disc = (x, y, cx, r) => (x - cx) ** 2 + (y - MID) ** 2 < r * r, box = (x, y, cx, r) => Math.abs(x - cx) < r && Math.abs(y - MID) < r;
// An effect on the scene light(x, y, c), x and y in pixels of the area -> {at(x, y): the balanced change of [R, G, B] in
// the 2x2 cell there, least, most (codes, over the area)}
async function effect(omkit, set, light) {
  const plan = shortPlan(planOf({ omkit, ...set, wb: WB }), ROWS), raw = rawOf((u, v, c) => light(u * RAW.w, v * RAW.h, c), { wb: WB, rows: plan.rows });
  const { copy, unknown } = await runPlan(plan, raw, { omkit, jobs: 1 }), rows = 16 * ROWS, d = new Int16Array(RAW.w * rows);
  const p = new Uint16Array(RAW.width), q = new Uint16Array(RAW.width);
  let least = 0, most = 0;
  for (let y = 0; y < rows; y++) {
    unpackRow(raw, (RAW.y + y) * RAW.pitch, p); unpackRow(copy, (RAW.y + y) * RAW.pitch, q);
    for (let x = 0; x < RAW.w; x++) { const v = q[RAW.x + x] - p[RAW.x + x]; d[y * RAW.w + x] = v; least = Math.min(least, v); most = Math.max(most, v); }
  }
  const v = (x, y) => d[y * RAW.w + x];
  return { unknown, least, most, at: (x, y) => { const i = x & ~1, j = y & ~1; return [v(i, j) * GAIN[0], ((v(i + 1, j) + v(i, j + 1)) / 2) * GAIN[1], v(i + 1, j + 1) * GAIN[2]]; } };
}
const tops = (a) => a.filter((v, i) => v > 0 && v > (a[i - 1] ?? 0) && v >= (a[i + 1] ?? 0)).length;       // the lines a cut crosses
const near = (a, b, part) => Math.abs(a - b) <= part * Math.max(Math.abs(a), Math.abs(b));
const falls = (a, slack = 0) => a.every((v, i) => !i || v <= a[i - 1] + slack);
const steps = (a, z, by) => Array.from({ length: Math.floor((z - a) / by) + 1 }, (_, i) => a + i * by);

export async function effectUnits(omkit) {
  const t = tester(), skipped = [];
  const WHITE = 1000, WARM = 2200, DIM = 3400;
  const lights = (x, y, c) => { c.fill(0.02); if (disc(x, y, WHITE, 10)) c.fill(40); else if (disc(x, y, WARM, 24)) { c[0] = 0.9; c[1] = 0.6; c[2] = 0.25; } else if (disc(x, y, DIM, 24)) c.fill(0.3); };
  const lamp = (x, y, c) => { c.fill(disc(x, y, 2600, 48) ? 40 : 0.02); };
  const BRIGHT = 1000, DARK = 2200, LAMP = 3400, FLAT = 4400;
  const patches = (x, y, c) => { c.fill(box(x, y, BRIGHT, 64) ? 0.4 : box(x, y, DARK, 64) ? 0.08 : disc(x, y, LAMP, 10) ? 40 : 0.2); };
  const tried = async (name, set, light) => {
    try { const e = await effect(omkit, set, light); t.ok(e.unknown === 0, `${name}: ${e.unknown} bytes unknown`); return e; }
    catch (e) { if (!(e instanceof RawFxError) || !/omk_fxsx/.test(e.message)) throw e; skipped.push(name); return null; }
  };
  const [star, up, down, glow, halo] = await Promise.all([tried('Star Light 3', { star: 3 }, lights), tried('clarity 5', { clarity: 5 }, patches), tried('clarity -5', { clarity: -5 }, patches), tried('glow 3', { bloom: 3 }, lamp), tried('halation 3', { halation: 3 }, lamp)]);

  if (star) {
    const g = (x, y) => star.at(x, y)[1], cut = steps(-64, 64, 8);
    t.ok(star.least >= 0, `Star Light: a pixel ${-star.least} codes darker`);
    // each ray on its way out: [name, a point k px out, a step across it]
    const rays = [['right', (k) => [k, 0], [0, 1]], ['left', (k) => [-k, 0], [0, 1]], ['down', (k) => [0, k], [1, 0]], ['up', (k) => [0, -k], [1, 0]],
      ['diagonal', (k) => [k, k], [0.7, -0.7]], ['other diagonal', (k) => [-k, k], [0.7, 0.7]]];
    for (const [light, cx, size, colour] of [['white', WHITE, 20, [1, 1, 1]], ['warm', WARM, 48, [0.9, 0.6, 0.25]]]) {
      for (const [name, on, side] of rays) {
        const what = `Star Light, the ${light} light's ray ${name}`, p = (k, s = 0) => { const [x, y] = on(k); return [cx + x + Math.round(s * side[0]), MID + y + Math.round(s * side[1])]; };
        const across = cut.map((s) => g(...p(80, s))), peak = Math.max(...across), wide = across.filter((v) => v > peak / 2).length * 8;
        const middle = across.reduce((a, v, i) => a + v * cut[i], 0) / across.reduce((a, v) => a + v, 0);
        const near0 = across.slice(4, 13);
        t.ok(tops(near0) === 1, `${what}: ${tops(near0)} lines, not one (${near0.join(' ')})`);
        t.ok(Math.abs(middle) <= 6, `${what}: its middle is ${middle.toFixed(1)} px off the light's`);
        t.ok(wide >= 8 && wide <= size + 16, `${what}: ${wide} px wide at half its light, from a light of ${size}`);
        const out = steps(48, 176, 16).map((k) => g(...p(k)));
        t.ok(falls(out) && out[0] > 3 * out.at(-1) && out.at(-1) > 0, `${what}: does not fall evenly to its end (${out.join(' ')})`);
        t.ok(g(...p(232)) === 0, `${what}: still there 232 px out`);
        const got = star.at(...p(80)), sum = got[0] + got[1] + got[2], want = colour.map((v) => v / (colour[0] + colour[1] + colour[2]));
        t.ok(got.every((v, i) => Math.abs(v / sum - want[i]) < 0.04), `${what}: its colour is ${got.map((v) => (v / sum).toFixed(2))}, the light's ${want.map((v) => v.toFixed(2))}`);
      }
      t.ok(near(g(cx + 80, MID), g(cx - 80, MID), 0.05) && near(g(cx, MID + 80), g(cx, MID - 80), 0.05), `Star Light, the ${light} light: opposite rays differ`);
    }
    t.ok(steps(-240, 240, 16).every((k) => [star.at(DIM + k, MID), star.at(DIM, MID + k)].flat().every((v) => v === 0)), 'Star Light: a light below the threshold has rays');
  }
  // clarity: a bright patch and a dark one on a grey; the edges at 64 px
  for (const [name, e, s] of [['clarity 5', up, 1], ['clarity -5', down, -1]]) {
    if (!e) continue;
    const g = (x, y = MID) => s * e.at(x, y)[1];
    t.ok(g(BRIGHT) > 100 && g(DARK) < (s > 0 ? -10 : -100), `${name}: the bright patch ${s * g(BRIGHT)}, the dark one ${s * g(DARK)} codes`);
    t.ok(g(BRIGHT + 88) < -20 && g(DARK + 88) > 20, `${name}: the grey beside the bright patch ${s * g(BRIGHT + 88)}, beside the dark one ${s * g(DARK + 88)}`);
    t.ok(e.least < -50 && e.most > 50, `${name}: only one way (${e.least}..${e.most})`);
    t.ok(e.at(FLAT, MID).every((v) => v === 0), `${name}: changes an even grey`);
    const rim = steps(24, 120, 8).map((k) => e.at(LAMP + k, MID)[1]), grey = 0.2 * (RAW.white - BLACK);
    t.ok(rim.every((v) => Math.abs(v) < 0.05 * grey), `${name}: a rim round the lamp (${rim.join(' ')})`);
  }
  for (const [name, e] of [['glow 3', glow], ['halation 3', halo]]) {
    if (!e) continue;
    const at = (x, y) => e.at(2600 + x, MID + y), out = steps(64, 232, 24).map((k) => at(k, 0));
    t.ok(e.least >= 0, `${name}: a pixel ${-e.least} codes darker`);
    t.ok(out[0][1] > 0 && [0, 1, 2].every((c) => falls(out.map((v) => v[c]), 2)), `${name}: does not fall away from the light (${out.map((v) => v[1]).join(' ')})`);
    t.ok([at(-88, 0), at(0, 88), at(0, -88)].every((v) => v.every((x, c) => Math.abs(x - at(88, 0)[c]) <= Math.max(2, 0.1 * x))), `${name}: not round`);
    const [r, gr, b] = at(88, 0);
    if (name === 'glow 3') t.ok(near(r, gr, 0.15) && near(b, gr, 0.15), `${name}: not neutral round a white light (${r}, ${gr}, ${b})`);
    else {
      t.ok(r > 1.2 * gr && gr > 1.5 * b, `${name}: not red before green before blue (${r}, ${gr}, ${b})`);
      const share = (v) => v[0] / (v[0] + v[1] + v[2]);
      t.ok(share(out[2]) > share(out[0]), `${name}: not redder further out`);
    }
  }
  return { checks: t.checks, bad: t.bad, skipped, seen: { star, up, down, glow, halo } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const say = (name, r) => { console.log(`${name}: ${r.checks - r.bad.length}/${r.checks}`); r.bad.forEach((x) => console.log('  ', x)); if (r.bad.length) process.exitCode = 1; };
  say("OMKit's effects in RAW, the parts", rawfxUnits());
  if (process.argv.includes('--programs')) {
    if (!process.env.OM_OMKIT) { console.log('the programs: no $OM_OMKIT'); process.exitCode = 1; } else say('its programs against their formulas', programUnits(process.env.OM_OMKIT));
  }
  if (process.argv.includes('--effects')) {
    if (!process.env.OM_OMKIT) { console.log('the effects: no $OM_OMKIT'); process.exitCode = 1; } else {
      const r = await effectUnits(process.env.OM_OMKIT);
      say('whole effects on a short still', r);
      if (r.skipped.length) console.log(`   not in this tree: ${r.skipped.join(', ')}`);
    }
  }
}
