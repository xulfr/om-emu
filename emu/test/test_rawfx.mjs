// OMKit's effects in RAW off the camera (host/rawfx.mjs, host/rawpic.mjs, bin/rawfx.mjs).
//
// rawfxUnits (no firmware, no OMKit): the OMKD image reader's refusals on an image the test makes, the memory's map of
// unknown bytes, a request's bands, the RAW's packing against refs/rawfx.mjs, the plan's reader, the pictures.
//
// --programs (an OMKit checkout: $OM_OMKIT; a C compiler): the programs of its resources/dsp on the engine's emulator
// against refs/rawfx.mjs's formulas, on small random planes: FXK, FXG, FXO and FXM to the bit, FXU within 2; and one
// effect's plan. Two behaviours a caller has to know are held by name:
//   - FXO runs its both-sides loop at least once: with a largest d of 0 its taps land on x - 1 and x + 1, not on x;
//   - FXM never darkens: a cell with M below M0 adds nothing.
//   node emu/test/test_rawfx.mjs [--programs]
import { planOf, readPlan, programsOf, request, bands, Memory, RAW } from '../host/rawfx.mjs';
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
  { // FXM: two rows of cells from row 3 on, M above and below M0
    const m = fresh(), stride = 0x26eb00, M0 = A, M = A + 0xc00000, S = A + 0x1800000, C = S + 0x100000, pitch = 1312;
    const m0 = [0, 1, 2, 3].map(() => plane(12 * pitch, () => 4000 + (rnd() % 4000))), m1 = m0.map((a, p) => a.map((v, i) => v + Math.round(800 * Math.sin(i / 7 + p)) + (rnd() % 50)));
    m0.forEach((a, p) => put16(m, M0 + p * stride, a)); m1.forEach((a, p) => put16(m, M + p * stride, a));
    const raw = Array.from({ length: 8 }, () => plane(RAW.width, () => rnd() & 4095));
    raw.forEach((r, y) => { const b = new Uint8Array(RAW.pitch); packRow(r, b, 0); m.put(S + y * RAW.pitch, b); });
    run('FXM', [S, C, RAW.pitch, M0, M, 2 * pitch, stride, 3, 12, 1, RAW.white], m);
    let off = 0, darker = 0;
    for (let y = 0; y < 8; y++) {
      const got = ref.unpackRow(m.data(C + y * RAW.pitch, RAW.pitch), RAW.width);
      for (let x = 16; x < 5180; x++) {
        const p = (y & 1) * 2 + (x & 1), at = (a) => (r, c) => a[p][r * pitch + c];
        if (got[x] !== ref.mix(raw[y][x], at(m1), at(m0), y + 12, x, RAW.white)) off++;
        if (got[x] < raw[y][x]) darker++;
      }
    }
    t.ok(off === 0, `FXM: ${off} pixels off the mix`);
    t.ok(darker === 0, `FXM: ${darker} pixels darker than the RAW`);
  }
  return { checks: t.checks, bad: t.bad };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const say = (name, r) => { console.log(`${name}: ${r.checks - r.bad.length}/${r.checks}`); r.bad.forEach((x) => console.log('  ', x)); if (r.bad.length) process.exitCode = 1; };
  say("OMKit's effects in RAW, the parts", rawfxUnits());
  if (process.argv.includes('--programs')) {
    if (!process.env.OM_OMKIT) { console.log('the programs: no $OM_OMKIT'); process.exitCode = 1; } else say('its programs against their formulas', programUnits(process.env.OM_OMKIT));
  }
}
