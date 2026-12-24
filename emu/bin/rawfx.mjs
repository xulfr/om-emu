#!/usr/bin/env node
// OMKit's effects in RAW, off the camera: a RAW (drawn, or made of a picture) goes through the programs a card carries,
// on the image engine's emulator, and comes out as two pictures, before and after. Needs a C compiler (`cc`) and an
// OMKit checkout ($OM_OMKIT or --omkit; Caduceus's core is OMKit with its patches applied), no camera firmware.
//   node emu/bin/rawfx.mjs --bloom 3 --out DIR
//     --bloom N --halation N --star N   strengths 0..5 (default 0)
//     --clarity N                       -5..5 (star and clarity: only in a tree that has omk_fxsx.h)
//     --mono                            the settings of a black and white still
//     --scene night | --jpeg FILE | --raw FILE    the still (default the drawn night scene); a baseline JPEG; a RAW of
//                                       8384 x 3912 bytes as the camera's working copy holds it
//     --wb R,B                          white balance gains, 128 = 1 (default 256,220)
//     --omkit DIR  --out DIR  --jobs N (0: the camera's requests, uncut)  --scale N (cells a pixel, default 2)
//     --save-raw                        the two RAWs too
// The pictures are a plain development (host/rawpic.mjs), not the camera's.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { planOf, runPlan, RawFxError } from '../host/rawfx.mjs';
import { rawOf, nightLight, pictureLight, develop, changes } from '../host/rawpic.mjs';
import { pngRgba } from '../host/server.mjs';
import { jpegRgba } from '../web/cardfiles.mjs';

const usage = (why) => { process.stderr.write(`rawfx: ${why}\n`); process.exit(2); };
let o;
try {
  const text = { type: 'string' }, flag = { type: 'boolean' };
  o = parseArgs({ options: { bloom: text, halation: text, star: text, clarity: text, mono: flag, scene: text, jpeg: text, raw: text, wb: text, omkit: text, out: text, jobs: text, scale: text, 'save-raw': flag } }).values;
} catch (e) { usage(e.message); }
const int = (name, lo, hi, dflt) => { const v = o[name] === undefined ? dflt : Number(o[name]); if (v !== undefined && (!Number.isInteger(v) || v < lo || v > hi)) usage(`--${name} ${o[name]}: a whole number ${lo}..${hi}`); return v; };
const omkit = o.omkit ?? process.env.OM_OMKIT, wb = (o.wb ?? '256,220').split(',').map(Number);
if (!omkit) usage('no OMKit checkout: --omkit DIR or OM_OMKIT');
if (!o.out) usage('--out DIR: where the pictures go');
if (wb.length !== 2 || wb.some((v) => !Number.isInteger(v) || v < 1)) usage(`--wb ${o.wb}: two whole numbers, R,B`);
if ([o.scene, o.jpeg, o.raw].filter((x) => x !== undefined).length > 1) usage('one of --scene, --jpeg, --raw');
if (o.scene !== undefined && o.scene !== 'night') usage(`--scene ${o.scene}: only night`);
const set = { bloom: int('bloom', 0, 5, 0), halation: int('halation', 0, 5, 0), star: int('star', 0, 5, 0), clarity: int('clarity', -5, 5, 0) };
if (!Object.values(set).some(Boolean)) usage('no effect: --bloom, --halation, --star or --clarity');
const jobs = int('jobs', 0, 64), scale = int('scale', 1, 16, 2);
try {
  const picture = () => pictureLight(jpegRgba(new Uint8Array(fs.readFileSync(o.jpeg))));
  const plan = planOf({ omkit, ...set, wb, mono: !!o.mono });
  const raw = o.raw ? new Uint8Array(fs.readFileSync(o.raw)) : rawOf(o.jpeg ? picture() : nightLight, { wb });
  const r = await runPlan(plan, raw, { omkit, ...(jobs === undefined ? {} : { jobs }), log: (s) => process.stderr.write(`${s}\n`) });
  if (r.unknown) throw new RawFxError(`${r.unknown} bytes of the result are not known`);
  fs.mkdirSync(o.out, { recursive: true });
  for (const [name, x] of [['before', raw], ['after', r.copy]]) {
    const { w, h, rgba } = develop(x, { wb, scale });
    fs.writeFileSync(path.join(o.out, `${name}.png`), pngRgba(w, h, rgba));
    if (o['save-raw']) fs.writeFileSync(path.join(o.out, `${name}.raw`), x);
  }
  const c = changes(raw, r.copy), pc = (n) => `${((100 * n) / c.pixels).toFixed(1)} %`;
  console.log(`${r.requests.length} requests; ${pc(c.up)} of the pixels brighter (at most ${c.most} codes), ${pc(c.down)} darker (at most ${-c.least}); ${path.join(o.out, 'before.png')}, after.png`);
} catch (e) { if (!(e instanceof RawFxError || e instanceof RangeError || e.code)) throw e; process.stderr.write(`rawfx: ${e.message}\n`); process.exit(1); }
