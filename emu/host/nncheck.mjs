// The smallest camera check of the neural network programs: one job of each, on a buffer filled with the pattern OMKit's
// debug build makes itself, with the bytes the buffer must hold afterwards. OMKit's own tool runs it over USB
// (tools/omkdebug.py dsp image, D), so no card has to be built for it. The expected bytes come from the plain reference
// (refs/nn.mjs), not from the emulator.
import { jobsOf, PROGRAMS } from './nn.mjs';
import { layerRef } from '../refs/nn.mjs';

const WIDTH = 64, ROWS = 14, PLANE = 2 * WIDTH * (ROWS + 2), OUTPUTS = 4, SEED = 7, SHIFT = 14;
// OMKit's dsp_pattern (src/core/dsp.c; D)
export const pattern = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i & 0xff) ^ (((i >> 8) * 0x9d) & 0xff) ^ ((seed * 0x5b) & 0xff));

// checkOf('1x1' | '3x3') -> {name, params, bytes, seed, reloc, expect, answer}: params: the job's parameters, its addresses
// as places in the buffer; reloc: bit i: the buffer's address is added to word i; bytes, seed: the buffer; expect: the
// buffer afterwards; answer: the program's two result words
export function checkOf(kind) {
  const inputs = kind === '1x1' ? 8 : 1, taps = kind === '1x1' ? 1 : 9, bytes = (inputs + OUTPUTS) * PLANE, output = inputs * PLANE;
  let seed = 3;
  const values = (n, top) => Int16Array.from({ length: n }, () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.round((2 * (seed / 2 ** 32) - 1) * top); });
  const layer = { kind, inputs, outputs: OUTPUTS, shift: SHIFT, weights: values(OUTPUTS * inputs * taps, 9000), bias: values(OUTPUTS, 1000) };
  const jobs = jobsOf(layer, { width: WIDTH, rows: ROWS, input: 0, output, step: PLANE });
  if (jobs.length !== 1) throw new Error(`the check is ${jobs.length} jobs`);
  const [{ prog, words }] = jobs, expect = pattern(bytes, SEED);
  // the planes with the rows above and below, which hold the pattern here and not zeros; of the result the rows between
  const x = new Int16Array(expect.slice(0, output).buffer), full = layerRef(layer, x, WIDTH, ROWS + 2).data;
  for (let o = 0; o < OUTPUTS; o++) {
    const at = o * WIDTH * (ROWS + 2) + WIDTH;
    expect.set(new Uint8Array(full.slice(at, at + WIDTH * ROWS).buffer), output + o * PLANE + 2 * WIDTH);
  }
  return { name: prog, params: Uint32Array.from(words), bytes, seed: SEED, reloc: kind === '1x1' ? 0xff40 : 0x140, expect, answer: [PROGRAMS[prog].magic, OUTPUTS] };
}
