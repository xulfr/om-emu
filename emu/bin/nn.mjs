#!/usr/bin/env node
// Neural network layers of 16-bit values on the image engine's emulator: runs them, checks every output against a plain
// reference (refs/nn.mjs), and says which of the engine's rules they used and how far each is known for the OM-5 Mark II.
// Needs no camera firmware. docs/image-engine.md, "Neural network layers".
//   node emu/bin/nn.mjs --layer 3x3 --planes 16,32 --size 96x64      one layer of made-up values
//     --layer 1x1 | 3x3 | depthwise   --planes IN,OUT   --size WxH   --shift N (default 12)   --seed N (default 1)
//   node emu/bin/nn.mjs --net FILE [--out FILE]                       layers one after the other, from files
//     FILE: {"width", "height", "inputs", "input": F, "layers": [{"kind", "outputs", "shift", "weights": F, "bias": F}]},
//     each F a file of 16-bit little-endian values beside it, [plane][y][x] and [output][input][row][column]
//   either with  --measured-only      fail when a value rests on an inferred rule or a guess, or the programs use such a
//                                     rule that OMKit's shipped programs do not
//                --rules              list every rule, not only the groups' sizes and the weak ones
//   node emu/bin/nn.mjs --camera-check DIR                            the programs as OMKit's .DSP files, a small job for
//                                     each with the result it must give, and the commands that run it on a camera
// Exit code 1: an output differs from the reference, or --measured-only refused. Times are estimates from an E-M10
// Mark II's measurements, not an OM-5 Mark II's speed.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runLayer, programFile, KINDS, LayerError } from '../host/nn.mjs';
import { checkOf } from '../host/nncheck.mjs';
import { GROUPS } from '../host/nnrules.mjs';
import { TABLES, V } from '../src/dev/fenykl/core.mjs';
import { layerRef } from '../refs/nn.mjs';

const usage = (why) => { process.stderr.write(`nn: ${why}\n`); process.exit(2); };
let o;
try {
  const text = { type: 'string' }, flag = { type: 'boolean' };
  o = parseArgs({ options: { layer: text, planes: text, size: text, shift: text, seed: text, net: text, out: text, 'measured-only': flag, rules: flag, 'camera-check': text } }).values;
} catch (e) { usage(e.message); }
if ([o.layer, o.net, o['camera-check']].filter((x) => x !== undefined).length !== 1) usage('one of --layer, --net, --camera-check');

if (o['camera-check']) {
  const dir = o['camera-check'], hex = (x) => `0x${x.toString(16)}`;
  fs.mkdirSync(dir, { recursive: true });
  console.log('On a card with a debug build of OMKit, with the camera on USB, from the OMKit checkout:');
  for (const kind of ['1x1', '3x3']) {
    const c = checkOf(kind), at = (x) => path.join(path.resolve(dir), `${c.name}${x}`);
    fs.writeFileSync(at('.DSP'), programFile(c.name)); fs.writeFileSync(at('.par'), new Uint8Array(c.params.buffer)); fs.writeFileSync(at('.expect'), c.expect);
    console.log(`  python3 tools/omkdebug.py dsp image ${at('.DSP')} --par-file ${at('.par')} --buf ${hex(c.bytes)} --seed ${c.seed} --reloc ${hex(c.reloc)} --expect ${at('.expect')} --dump ${at('.got')}`);
    console.log(`    a ${kind} layer. It must say "ok (${c.bytes} bytes equal)" and result ${c.answer.map((x) => x.toString(16).padStart(8, '0')).join(' ')}; keep its line "since the post" too, the time`);
  }
  console.log('No camera has run these programs yet.');
  process.exit(0);
}

const numbers = (text, sep, n, what) => { const v = (text ?? '').split(sep).map(Number); if (v.length !== n || v.some((x) => !Number.isInteger(x) || x < 0)) usage(`${what} ${text}`); return v; };
// the layers to run: {kind, outputs, shift, weights, bias}, and the first one's input
function made() {
  if (!KINDS.includes(o.layer)) usage(`--layer ${o.layer}: ${KINDS.join(', ')}`);
  const [inputs, outputs] = numbers(o.planes, ',', 2, '--planes'), [width, height] = numbers(o.size, 'x', 2, '--size'), [shift] = numbers(o.shift ?? '12', ' ', 1, '--shift');
  let [seed] = numbers(o.seed ?? '1', ' ', 1, '--seed');
  const next = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32; };
  const terms = (o.layer === '1x1' ? inputs : o.layer === '3x3' ? 9 * inputs : 9), values = (n, top) => Int16Array.from({ length: n }, () => Math.round((2 * next() - 1) * top));
  // weights whose sums mostly stay in 16 bits
  const weights = values(outputs * terms, Math.min(32767, (3 * 2 ** shift) / Math.sqrt(terms)));
  return { width, height, inputs, input: values(inputs * width * height, 8000), layers: [{ kind: o.layer, outputs, shift, weights, bias: values(outputs, 1000) }] };
}
function fromFile() {
  const net = JSON.parse(fs.readFileSync(o.net, 'utf8')), load = (f) => {
    const b = fs.readFileSync(path.resolve(path.dirname(o.net), f));
    if (b.length % 2) throw new LayerError(`${f}: ${b.length} bytes, not 16-bit values`);
    return Int16Array.from({ length: b.length / 2 }, (_, i) => b.readInt16LE(2 * i));
  };
  return { ...net, input: load(net.input), layers: net.layers.map((l) => ({ ...l, weights: load(l.weights), bias: load(l.bias) })) };
}

try {
  const net = o.layer ? made() : fromFile(), { width, height } = net;
  let x = net.input, inputs = net.inputs, wrong = 0, time = 0, untimed = null, weakest = V, jobs = 0, steps = 0;
  const groups = Object.fromEntries(Object.keys(GROUPS).map((k) => [k, new Map()]));
  for (const [i, l] of net.layers.entries()) {
    const layer = { ...l, inputs }, r = runLayer(layer, x, width, height), want = layerRef(layer, x, width, height);
    const bad = want.data.reduce((n, v, k) => n + (v === r.data[k] ? 0 : 1), 0);
    console.log(`layer ${i + 1}: ${l.kind}, ${inputs} to ${l.outputs} planes of ${width} x ${height}: ${bad ? `${bad} of ${want.data.length} values DIFFER from the reference` : `all ${want.data.length} values equal the reference`}`
      + `; ${want.saturated} met a limit of 16 bits; ${r.jobs.length} jobs`);
    if (r.us === null) untimed ??= r.jobs.find((j) => j.us === null).untimed ?? 'a job without an estimate'; else time += r.us;
    wrong += bad; jobs += r.jobs.length; steps += r.jobs.reduce((n, j) => n + j.steps, 0); weakest = Math.min(weakest, r.rules.weakest);
    for (const [k, rs] of Object.entries(r.rules.groups())) for (const x of rs) groups[k].set(x.id, x);
    x = r.data; inputs = l.outputs;
  }
  console.log(`${jobs} jobs, ${steps} program words run. Time: ${untimed ? `no estimate (${untimed})` : `about ${(time / 1000).toFixed(1)} ms, of which ${((jobs * TABLES.timing.JOB[0]) / 1000).toFixed(1)} ms is the jobs' fixed cost`}. An ESTIMATE from an E-M10 Mark II's measurements, not an OM-5 Mark II's speed.`);
  console.log('engine rules used:');
  for (const [k, what] of Object.entries(GROUPS)) {
    console.log(`  ${String(groups[k].size).padStart(3)} ${what}`);
    if (o.rules || k === 'guessed') for (const r of groups[k].values()) console.log(`        ${r.what}${k === 'guessed' && r.shipped ? " (OMKit's shipped programs use it too)" : ''}`);
  }
  console.log(`An equal result shows the layer is right by these rules. It does not show that an OM-5 Mark II gives it.`);
  if (o.out) fs.writeFileSync(o.out, new Uint8Array(x.buffer));
  const weak = [...groups.guessed.values()].filter((r) => !r.shipped).length;
  if (o['measured-only'] && (weak || weakest < V)) { console.log(`--measured-only: refused, ${weakest < V ? 'a value rests on an inferred rule' : `${weak} rules are inferred or a guess`}`); process.exit(1); }
  process.exit(wrong ? 1 : 0);
} catch (e) { if (!(e instanceof LayerError || e.code)) throw e; process.stderr.write(`nn: ${e.message}\n`); process.exit(2); }
