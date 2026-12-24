#!/usr/bin/env node
// Neural network layers on the image engine's emulator (host/nn.mjs, host/nnrules.mjs, host/nncheck.mjs) against the plain
// reference (refs/nn.mjs). No firmware: the reference by hand-worked values; every kind of layer exactly, on made-up
// values of many sizes, with halves to round, sums at the limits of 16 bits and layers cut into several jobs; that the
// values beside the picture do not matter; that a changed program is seen; the lists of rules; the camera check's files.
//   node emu/test/test_nn.mjs [--e148]     --e148 (E148's firmware): the check's two jobs through the firmware's own start
// With $OM_FENYKL (a checkout of atx's fenykl at the commit tools/nn/layers.py names) also that the committed programs are
// what that file makes.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runLayer, jobsOf, programFile, PROGRAMS, LayerError } from '../host/nn.mjs';
import { Rules, rulesOf } from '../host/nnrules.mjs';
import { checkOf, pattern } from '../host/nncheck.mjs';
import { Memory, request } from '../host/rawfx.mjs';
import { omkdImage } from '../src/fw/omkd.mjs';
import { Program, Word, V } from '../src/dev/fenykl/core.mjs';
import { layerRef } from '../refs/nn.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..'), CLI = path.join(ROOT, 'emu/bin/nn.mjs');
const tester = () => { const bad = []; let checks = 0; return { bad, get checks() { return checks; }, ok: (c, what) => { checks++; if (!c) bad.push(what); } }; };
const refused = (fn) => { try { fn(); return null; } catch (e) { if (!(e instanceof LayerError)) throw e; return e.message; } };
const random = (seed) => (n, top) => Int16Array.from({ length: n }, () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.round((2 * (seed / 2 ** 32) - 1) * top); });
const differ = (a, b) => a.reduce((n, v, i) => n + (v === b[i] ? 0 : 1), 0);
const layerOf = (rnd, kind, inputs, outputs, shift, top) => ({ kind, inputs, outputs, shift, weights: rnd(outputs * (kind === '1x1' ? inputs : kind === '3x3' ? 9 * inputs : 9), top), bias: rnd(outputs, 1000) });

export function nnUnits() {
  const t = tester(), { ok } = t, rnd = random(5), i16 = (...a) => Int16Array.from(a);

  // the reference, by hand
  const one = (w, x, shift, bias = 0) => layerRef({ kind: '1x1', inputs: w.length, outputs: 1, shift, weights: i16(...w), bias: i16(bias) }, i16(...x), 1, 1).data[0];
  ok(one([3], [2], 2) === 2 && one([1], [2], 2) === 0 && one([5], [2], 2) === 2 && one([-1], [2], 2) === 0 && one([-3], [2], 2) === -2, 'reference: 6/4, 2/4, 10/4, -2/4, -6/4 are 2, 0, 2, 0, -2: a half goes to the even one');
  ok(one([1, 1], [2, 2], 2) === 0 && one([1, 1], [3, 3], 2) === 2, 'reference: each term is rounded by itself');
  ok(one([1, -1], [30000, 20000], 0, 10000) === 12767 && one([-1, 1], [20000, 30000], 0, 10000) === 20000, 'reference: 10000 + 30000 stops at 32767 before 20000 is taken off');
  const w9 = i16(1, 2, 3, 4, 5, 6, 7, 8, 9), win = layerRef({ kind: '3x3', inputs: 1, outputs: 1, shift: 0, weights: w9, bias: i16(0) }, i16(0, 0, 0, 0, 1, 0, 0, 0, 0), 3, 3).data;
  ok(win.join() === '9,8,7,6,5,4,3,2,1', `reference: a point under a 3 x 3 window turns up turned round (${win.join()})`);

  // the programs
  const runs = [
    // kind, in, out, shift, width, height, values up to, weights up to
    ['1x1', 8, 1, 12, 64, 2, 1400, 8192], ['1x1', 1, 1, 12, 1, 1, 1400, 8192], ['1x1', 11, 3, 12, 40, 5, 1400, 8192], ['1x1', 17, 2, 12, 33, 3, 1400, 8192],
    ['1x1', 3, 66, 8, 20, 3, 300, 300], ['1x1', 9, 2, 13, 256, 25, 4000, 8192],
    ['depthwise', 2, 2, 12, 64, 4, 1400, 8192], ['depthwise', 1, 1, 12, 1, 1, 1400, 8192], ['depthwise', 1, 1, 12, 31, 3, 1400, 8192], ['depthwise', 1, 1, 12, 32, 1, 1400, 8192], ['depthwise', 1, 1, 12, 33, 2, 1400, 8192],
    ['3x3', 3, 2, 12, 45, 7, 1400, 8192], ['3x3', 1, 65, 12, 30, 2, 1400, 8192], ['3x3', 2, 1, 13, 320, 40, 4000, 8192], ['depthwise', 1, 1, 12, 2048, 3, 1400, 8192],
    // halves in plenty, no shift, the largest shift, and sums that meet the limits
    ['1x1', 8, 2, 1, 40, 3, 50, 50], ['3x3', 1, 2, 2, 40, 3, 30, 30], ['1x1', 8, 2, 3, 40, 3, 90, 90], ['1x1', 8, 2, 0, 40, 3, 60, 60], ['3x3', 1, 1, 15, 40, 3, 32767, 32767],
    ['1x1', 8, 4, 12, 40, 3, 32767, 32767], ['3x3', 2, 2, 12, 40, 3, 32767, 32767],
  ];
  const cut = { NNP: 0, NNC: 0 };
  let met = 0, weakest = V, longest = 0;
  for (const [kind, inputs, outputs, shift, w, h, xs, ws] of runs) {
    const layer = layerOf(rnd, kind, inputs, outputs, shift, ws), x = rnd(inputs * w * h, xs), r = runLayer(layer, x, w, h), want = layerRef(layer, x, w, h), bad = differ(r.data, want.data);
    ok(bad === 0, `${kind}, ${inputs} to ${outputs} planes of ${w} x ${h}, shift ${shift}, values to ${xs}, weights to ${ws}: ${bad} of ${want.data.length} differ`);
    met += want.saturated; weakest = Math.min(weakest, r.rules.weakest); longest = Math.max(longest, ...r.jobs.map((j) => j.us ?? 0));
    if (r.jobs.length > (kind === '1x1' ? Math.ceil(inputs / 8) * Math.ceil(outputs / 64) : inputs * (kind === '3x3' ? Math.ceil(outputs / 64) : 1))) cut[r.jobs[0].prog]++;
  }
  ok(met > 100 && cut.NNP && cut.NNC, `the runs hold sums at the limits (${met}) and planes cut into jobs (${JSON.stringify(cut)})`);
  ok(weakest === V, `no value rests on an inferred rule (${weakest})`);
  ok(longest > 0 && longest < 7000, `a job stays under the 7 ms the longest job on fenykl's camera took (${longest} us)`);
  const edge = layerOf(rnd, 'depthwise', 1, 1, 12, 8192), px = rnd(33 * 3, 1400);
  ok(differ(runLayer(edge, px, 33, 3, { beside: -32768 }).data, runLayer(edge, px, 33, 3, { beside: 77 }).data) === 0, 'the values beside a row do not matter');

  // what a job is asked: 8 to 64 planes of a 40 x 30 grid are one job a chunk of 96 vectors
  const big = jobsOf(layerOf(rnd, '1x1', 8, 64, 12, 100), { width: 40, rows: 60, input: 0, output: 0x100000, step: 0x2000 });
  ok(big.length === 2 && big.every((j) => j.prog === 'NNP') && big.map((j) => j.words[1]).join() === '96,24' && big[1].words[8] - big[0].words[8] === 96 * 64, `a plane of 120 vectors: two jobs (${big.map((j) => j.words[1])})`);

  // refusals
  const l = layerOf(rnd, '1x1', 1, 1, 12, 9), x1 = rnd(4, 9);
  ok(/5x5/.test(refused(() => runLayer({ ...l, kind: '5x5' }, x1, 2, 2)) ?? '') && /shift/.test(refused(() => runLayer({ ...l, shift: 16 }, x1, 2, 2)) ?? '') && /input/.test(refused(() => runLayer(l, x1, 3, 2)) ?? '')
    && /Int16Array/.test(refused(() => runLayer(l, [1, 2, 3, 4], 2, 2)) ?? '') && /depthwise/.test(refused(() => runLayer({ ...l, kind: 'depthwise', outputs: 2 }, x1, 2, 2)) ?? '') && /row/.test(refused(() => runLayer({ ...l, kind: '3x3' }, x1, 2049, 1)) ?? ''), 'refusals: the kind, the shift, sizes, types, a row too long');

  // the camera check: the buffer afterwards is the reference's, wherever it lies; a changed word of the program shows
  for (const kind of ['1x1', '3x3']) {
    const c = checkOf(kind), run = (image, base) => {
      const mem = new Memory([[base, c.bytes]]), words = [...c.params].map((w, i) => ((i < 32 && (c.reloc >>> i) & 1 ? w + base : w) >>> 0));
      mem.put(base, pattern(c.bytes, c.seed));
      return { r: request(image, words, mem), got: mem.data(base, c.bytes) };
    };
    const { r, got } = run(PROGRAMS[c.name], 0xa1234000), fill = pattern(c.bytes, c.seed);
    ok(Buffer.compare(Buffer.from(got), Buffer.from(c.expect)) === 0 && r.result.join() === c.answer.join() && differ(c.expect, fill) > 5000, `the camera check of ${c.name}: the buffer and the answer (${differ(got, c.expect)} bytes differ)`);
    ok(r.us > 0 && c.params.byteLength === PROGRAMS[c.name].param.bytes && c.bytes % 64 === 0 && c.bytes <= 0x40000, `the camera check of ${c.name}: sizes OMKit's bench takes, and an estimate`);
    const bytes = programFile(c.name), image = omkdImage(bytes), mul = image.program.words.findIndex((w) => w.get('f292_295') === 5);
    const words = image.program.words.slice(); words[mul] = new Word(words[mul].value ^ (1n << 88n));       // another weight's register
    ok(mul > 0 && differ(run({ ...PROGRAMS[c.name], program: new Program(words) }, 0xa1234000).got, c.expect) > 0, `${c.name} with one bit of a multiplication changed gives another result`);
  }

  // the rules: nothing is confirmed, the halt alone is inferred and OMKit's programs have it too
  for (const [kind, prog] of [['1x1', 'NNP'], ['3x3', 'NNC']]) {
    const layer = layerOf(rnd, kind, 2, 2, 12, 4000), g = runLayer(layer, rnd(2 * 40 * 4, 900), 40, 4).rules.groups(), ids = (k) => g[k].map((r) => r.id);
    ok(ids('confirmed').length === 0, `${prog}: no rule is confirmed on the OM-5 Mark II without a camera record`);
    ok(ids('guessed').join() === 'op:7' && g.guessed[0].shipped, `${prog}: the inferred rules (${ids('guessed')})`);
    ok(ids('measured').includes('s2:5') && ids('measured').includes('s0:41') && ids('shipped').includes('s1:41') && ids('shipped').includes('stream:0:1,32,8,1'), `${prog}: the multiplication and the sum are only measured on another body; the rounding is in OMKit's programs too`);
  }
  const weak = new Rules(), odd = new Word((new Word().value & ~(0x7fn << 285n)) | (0x12n << 285n));
  ok(rulesOf(odd).some(([id, , tier]) => id === 's1:18' && tier < V), 'an inferred instruction is told apart');
  weak.add(new Program([odd]), { order: Uint16Array.of(0), commands: [], weakest: V });
  ok(weak.groups().guessed.some((r) => r.id === 's1:18' && !r.shipped), 'and goes to the guessed ones');

  // the tool
  const cli = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' }), good = cli('--layer', '3x3', '--planes', '1,2', '--size', '64x20', '--measured-only');
  ok(good.status === 0 && /all 2560 values equal the reference/.test(good.stdout) && /ESTIMATE/.test(good.stdout) && /0 confirmed on the OM-5 Mark II/.test(good.stdout) && /does not show that an OM-5 Mark II gives it/.test(good.stdout), `nn.mjs: a layer (${good.status}) ${good.stderr}`);
  ok(cli('--layer', '5x5').status === 2 && cli().status === 2 && cli('--net', '/nonexistent').status === 2, 'nn.mjs: refusals');
  if (process.env.OM_FENYKL) {
    const p = spawnSync('python3', [path.join(ROOT, 'tools/nn/layers.py'), path.join(ROOT, 'emu/host/nnprograms.json'), '--check'], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: path.join(process.env.OM_FENYKL, 'py') } });
    ok(p.status === 0, `the committed programs are what tools/nn/layers.py makes: ${p.stdout}${p.stderr}`.trim());
  }
  return t;
}

// The camera check's two jobs on E148 through the firmware's own start, status and stop (host/dspjob.mjs runProgram)
export async function nnE148() {
  const t = tester(), { openSession } = await import('../host/session.mjs');
  const s = await openSession({ model: 'E148', tokens: ['wait:100'] });
  for (const r of s.run()) if (!r.ok) throw new Error(`E148 session: ${r.token} ${r.error}`);
  const { MODEL_INFO } = await import('../src/fw/model.mjs'), { DspJobs } = await import('../host/dspjob.mjs');
  const bin = [process.env.OM_FW_DIR, path.join(ROOT, 'fw')].filter(Boolean).map((d) => path.join(d, MODEL_INFO.bin)).find((f) => fs.existsSync(f));
  if (!bin) throw new Error(`${MODEL_INFO.bin} not in fw/ or $OM_FW_DIR (BLOBS.md)`);
  const d = await DspJobs.open(s, { bin: new Uint8Array(fs.readFileSync(bin)) }), base = 0xa8000000;
  for (const kind of ['1x1', '3x3']) {
    const c = checkOf(kind), words = [...c.params].map((w, i) => ((i < 32 && (c.reloc >>> i) & 1 ? w + base : w) >>> 0));
    d.put(base, pattern(c.bytes, c.seed));
    const r = d.runProgram(PROGRAMS[c.name], words), bad = differ(d.get(base, c.bytes), c.expect);
    t.ok(r.status & 1 && r.jobs[0]?.stop === 'halt' && bad === 0 && r.result.join() === c.answer.join(), `${c.name} as job 13 through the firmware's start: ${bad} bytes differ, answer ${r.result} (${r.jobs[0]?.stop ?? r.jobs[0]?.refused})`);
  }
  s.close();
  return t;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rs = [['neural network layers against the reference', nnUnits()]];
  if (process.argv.includes('--e148')) rs.push(['their camera check through E148\'s firmware', await nnE148()]);
  for (const [n, r] of rs) { console.log(`${n}: ${r.checks - r.bad.length}/${r.checks}`); r.bad.forEach((x) => console.log('  ', x)); }
  process.exit(rs.some(([, r]) => r.bad.length) ? 1 : 0);
}
