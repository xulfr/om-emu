// OMKit's programs for the image engine (OMKIT/DSP/*.DSP, an image of format 1, "OMKD"; OMKit docs/formats/dsp.md): a
// head of 64 bytes, the program's words in lines of 64 bytes, its constants. omkdImage makes the checks core's own
// reader makes (dsp_image_parse) and refuses with a reason.
import { Program } from '../dev/fenykl/core.mjs';

const HEAD = 64, LINE = 64, WORD = 40, WORDS_MAX = 8192, WIN_WRITE = 0x1700, WIN_READ = 0x2000, RESULT_MAX = 256;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; return c >>> 0; });
export function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export class OmkdRefused extends Error { constructor(why) { super(why); this.name = 'OmkdRefused'; } }

// omkdImage(bytes) -> {name, program, lines (its bytes), words, param: {bytes, at}, constants, constAt, result: {bytes, at}, estUs}
export function omkdImage(b) {
  const no = (why) => { throw new OmkdRefused(why); };
  if (b.length < HEAD) no(`${b.length} bytes: shorter than the head`);
  const v = new DataView(b.buffer, b.byteOffset, b.length), h = (o) => v.getUint16(o, true), w = (o) => v.getUint32(o, true);
  if (w(0) !== 0x444b4d4f || h(4) !== 1) no('not an OMKD image of format 1');
  const words = w(8);
  if (h(6) !== HEAD || h(12) !== LINE || h(14) !== WORD || !words || words > WORDS_MAX) no('its head, line or word sizes, or the number of words');
  const param = { bytes: h(16), at: h(18) }, cst = { bytes: h(20), at: h(22) }, result = { bytes: h(24), at: h(26) };
  const size = HEAD + LINE * words + Math.ceil(cst.bytes / 64) * 64;
  if (b.length !== size) no(`${b.length} bytes, its head says ${size}`);
  const z = b.slice(); z.fill(0, 0x24, 0x28);
  if (crc32(z) !== w(0x24)) no('its CRC-32');
  for (let i = 0; i < words; i++) if (b.subarray(HEAD + LINE * i + WORD, HEAD + LINE * (i + 1)).some((x) => x)) no(`word ${i}: its line's bytes 40..63 are not 0`);
  for (const [what, p, top] of [['parameters', param, WIN_WRITE], ['constants', cst, WIN_WRITE], ['result', result, WIN_READ]]) if (p.bytes % 4 || p.at % 4 || p.at + p.bytes > top) no(`the ${what}' place in the local memory`);
  if (result.bytes > RESULT_MAX) no(`a result of ${result.bytes} bytes`);
  if (cst.bytes && param.at < cst.at + cst.bytes && cst.at < param.at + param.bytes) no('its parameters and constants overlap');
  const est = w(0x1c), name = new TextDecoder().decode(b.subarray(0x28, 0x38)).replace(/\0.*$/s, '');
  return { name, words, param, constAt: cst.at, constants: b.slice(HEAD + LINE * words, HEAD + LINE * words + cst.bytes), result,
    estUs: est === 0xffffffff ? null : est, lines: b.slice(HEAD, HEAD + LINE * words), program: Program.fromLines(b.subarray(HEAD, HEAD + LINE * words), words) };
}
