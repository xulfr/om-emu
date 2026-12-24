// Neural network layers of 16-bit values on the image engine's emulator (src/dev/fenykl/): a 1 x 1 layer, a 3 x 3 layer
// and a 3 x 3 layer plane by plane (depthwise). docs/image-engine.md, "Neural network layers", says what a layer computes,
// how its planes lie in memory and what this cannot prove. No camera firmware is read.
//
//   const r = runLayer({ kind: '1x1', inputs: 16, outputs: 32, shift: 12, weights, bias }, input, width, height);
//   r.data        Int16Array [output][y][x]
//   r.jobs        one record a job: {prog, steps, us, weakest}; r.us: the sum of the estimates, null where one has none
//   r.rules       the engine rules the jobs used (host/nnrules.mjs)
//
// The programs (nnprograms.json, made by tools/nn/layers.py with fenykl's assembler) are put into OMKit's file format and
// read back by its rules, so what runs here is what a card would carry (programFile). A layer larger than a job's chunk
// is cut into jobs, as a card would have to cut it.
import fs from 'node:fs';
import { crc32, omkdImage } from '../src/fw/omkd.mjs';
import { PAGE } from '../src/dev/fenykl/core.mjs';
import { Memory, request } from './rawfx.mjs';
import { Rules } from './nnrules.mjs';

export class LayerError extends Error { constructor(why) { super(why); this.name = 'LayerError'; } }

const LANES = 32, VECTOR = 64, INPUT_AT = 0xa1000000;
const OUTPUTS = 64, GROUP = 8, CHUNK = 96, WINDOW = 255, ROW_MAX = 64, ROW_WORDS = 5, WEIGHTS = 16, MASKS = WEIGHTS + OUTPUTS * ROW_WORDS;
export const KINDS = ['1x1', '3x3', 'depthwise'];

const SET = JSON.parse(fs.readFileSync(new URL('./nnprograms.json', import.meta.url), 'utf8'));
export const ASSEMBLER = SET.assembler;
const unhex = (s) => Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16));

// programFile(name) -> the bytes of NAME.DSP, OMKit's image of format 1 (its docs/formats/dsp.md). Its estimate is left
// out (0xffffffff) and its flag "passed the tools' checks" is not set: they were not made
export function programFile(name) {
  const p = SET.programs[name];
  if (!p) throw new LayerError(`no program ${name}`);
  const b = new Uint8Array(64 + 64 * p.words.length), v = new DataView(b.buffer);
  v.setUint32(0, 0x444b4d4f, true); v.setUint32(8, p.words.length, true); v.setUint32(0x1c, 0xffffffff, true);
  for (const [at, x] of [[4, 1], [6, 64], [12, 64], [14, 40], [16, p.param.bytes], [18, p.param.at], [24, p.result.bytes], [26, p.result.at], [0x38, 1], [0x3a, 100]]) v.setUint16(at, x, true);
  b.set(new TextEncoder().encode(name), 0x28);
  p.words.forEach((w, i) => b.set(unhex(w), 64 + 64 * i));
  v.setUint32(0x24, crc32(b), true);
  return b;
}
export const PROGRAMS = Object.fromEntries(Object.keys(SET.programs).map((n) => [n, { ...omkdImage(programFile(n)), magic: SET.programs[n].magic }]));

function checked(layer, input, width, height) {
  const { kind, inputs, outputs, shift, weights, bias } = layer, whole = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  const no = (why) => { throw new LayerError(why); };
  if (!KINDS.includes(kind)) no(`a ${kind} layer: ${KINDS.join(', ')} are supported`);
  if (!whole(inputs, 1, 4096) || !whole(outputs, 1, 4096)) no(`${inputs} planes in, ${outputs} out`);
  if (kind === 'depthwise' && inputs !== outputs) no(`depthwise: ${inputs} planes in, ${outputs} out`);
  if (!whole(shift, 0, 15)) no(`a shift of ${shift}: 0..15`);
  if (!whole(width, 1, 1 << 14) || !whole(height, 1, 1 << 14)) no(`planes of ${width} x ${height}`);
  if (kind !== '1x1' && width > ROW_MAX * LANES) no(`a row of ${width} values: a 3 x 3 layer takes ${ROW_MAX * LANES}`);
  const n = kind === '1x1' ? outputs * inputs : kind === '3x3' ? outputs * inputs * 9 : outputs * 9;
  for (const [what, a, len] of [['weights', weights, n], ['bias', bias, outputs], ['input', input, inputs * width * height]]) {
    if (!(a instanceof Int16Array)) no(`the ${what}: an Int16Array is asked, so that no value is cut silently`);
    if (a.length !== len) no(`the ${what}: ${a.length} values, ${len} asked`);
  }
}

// jobsOf(layer, plane) -> [{prog, words}]: the jobs of a layer. plane: {width, rows, input, output: the first planes'
// addresses, step: bytes from a plane to the next}. A plane: its rows from the top, each `width` values and then up to a
// whole vector of 32, with a row of zeros above and one below
export function jobsOf({ kind, inputs, outputs, shift, weights, bias }, { width, rows, input, output, step }) {
  const row = Math.ceil(width / LANES);
  const jobs = [], line = row * VECTOR, first = (base, c) => base + c * step + line;       // past the row of zeros above
  const job = (prog, n, planes, vectors, acc, dst, own, rowOf, masks = []) => {
    const words = new Array(PROGRAMS[prog].param.bytes / 4).fill(0);
    [planes - 1, vectors, 4 * vectors, Math.ceil(vectors / 2) - 1, acc ? 1 : 0, shift, dst, step, ...own].forEach((x, i) => { words[i] = x >>> 0; });
    for (let p = 0; p < planes; p++) {
      const w = new Int16Array(2 * ROW_WORDS);
      w.set(rowOf(p)); w[9] = bias[n + p];
      new Uint32Array(w.buffer).forEach((x, i) => { words[WEIGHTS + p * ROW_WORDS + i] = x; });
    }
    masks.forEach((m, i) => { words[MASKS + i] = m; });
    jobs.push({ prog, words });
  };
  if (kind === '1x1') {
    for (let v = 0; v < row * rows; v += CHUNK) for (let o = 0; o < outputs; o += OUTPUTS) for (let c = 0; c < inputs; c += GROUP) {
      const n = Math.min(GROUP, inputs - c);          // a place without a plane reads the first one, with a weight of 0
      job('NNP', o, Math.min(OUTPUTS, outputs - o), Math.min(CHUNK, row * rows - v), c > 0, first(output, o) + v * VECTOR,
        Array.from({ length: GROUP }, (_, i) => first(input, c + (i < n ? i : 0)) + v * VECTOR), (p) => weights.subarray((o + p) * inputs + c, (o + p) * inputs + c + n));
    }
    return jobs;
  }
  const high = Math.floor(WINDOW / row) - 2, last = width - (row - 1) * LANES;
  const masks = Array.from({ length: row }, (_, i) => (i < row - 1 || last === LANES ? 0xffffffff : 2 ** last - 1));
  const window = (c, o, n, acc, rowOf) => {
    for (let y = 0; y < rows; y += high) {
      const h = Math.min(high, rows - y), read = (h + 2) * row;
      job('NNC', o, n, h * row, acc, first(output, o) + y * line, [first(input, c) + (y - 1) * line, h + 1, row - 1, read, 4 * read, row, 2 * row], rowOf, masks);
    }
  };
  if (kind === 'depthwise') for (let c = 0; c < inputs; c++) window(c, c, 1, false, () => weights.subarray(9 * c, 9 * c + 9));
  else for (let o = 0; o < outputs; o += OUTPUTS) for (let c = 0; c < inputs; c++) {
    window(c, o, Math.min(OUTPUTS, outputs - o), c > 0, (p) => weights.subarray(9 * ((o + p) * inputs + c), 9 * ((o + p) * inputs + c) + 9));
  }
  return jobs;
}

// runLayer(layer, input, width, height, {memory}) -> see above. The values beside the picture in a row's last vector are
// filled with `beside`, to show that nothing depends on them
export function runLayer(layer, input, width, height, { beside = 0x5a5a } = {}) {
  checked(layer, input, width, height);
  const { inputs, outputs } = layer, row = Math.ceil(width / LANES), step = row * (height + 2) * VECTOR;
  const output = INPUT_AT + Math.ceil(((inputs + 1) * step) / PAGE) * PAGE, mem = new Memory([[INPUT_AT, (inputs + 1) * step], [output, (outputs + 1) * step]]);
  // (a page of the two spans is one span's: request reads a page from the first that has it)
  mem.unknown(output, (outputs + 1) * step).fill(1);
  for (let c = 0; c < inputs; c++) for (let y = 0; y < height; y++) {
    const v = new Int16Array(row * LANES).fill(beside);
    v.set(input.subarray((c * height + y) * width, (c * height + y + 1) * width));
    mem.put(INPUT_AT + c * step + (y + 1) * row * VECTOR, new Uint8Array(v.buffer));
  }
  const jobs = [], rules = new Rules();
  for (const { prog, words: w } of jobsOf(layer, { width, rows: height, input: INPUT_AT, output, step })) {
    const r = request(PROGRAMS[prog], w, mem);
    const why = r.stop !== 'halt' ? `stopped: ${r.stop}` : r.lapses.length ? `not covered by the model: ${r.lapses[0]}`
      : r.result[0] !== PROGRAMS[prog].magic || r.result[1] !== w[0] + 1 ? `its answer ${r.result.map((x) => (x === null ? 'unknown' : `0x${x.toString(16)}`)).join(', ')}` : null;
    if (why) throw new LayerError(`job ${jobs.length}, ${prog}: ${why}`);
    jobs.push({ prog, steps: r.steps, us: r.us, untimed: r.untimed, weakest: r.weakest });
    rules.add(PROGRAMS[prog].program, r);
  }
  const data = new Int16Array(outputs * width * height);
  let unknown = 0;
  for (let o = 0; o < outputs; o++) for (let y = 0; y < height; y++) {
    const at = output + o * step + (y + 1) * row * VECTOR, d = mem.data(at, 2 * width), u = mem.unknown(at, 2 * width);
    for (let i = 0; i < u.length; i++) unknown += u[i];
    data.set(new Int16Array(Uint8Array.from(d).buffer), (o * height + y) * width);
  }
  if (unknown) throw new LayerError(`${unknown} bytes of the output are not known`);
  return { data, jobs, us: jobs.some((j) => j.us === null) ? null : jobs.reduce((a, j) => a + j.us, 0), rules };
}
