#!/usr/bin/env node
// How close the emulator's effect is to the camera's, from a RAW + JPEG press with the effect on (host/photocompare.mjs):
// the .ORF holds the picture without the effect, so the emulator runs the effect on it and the result is held against the
// JPEG of the same press. Needs what bin/rawfx.mjs needs; no camera firmware.
//   node emu/bin/photocompare.mjs --on P1.ORF,P1.JPG [--off P2.ORF,P2.JPG] --star 3 --omkit DIR --out DIR
//     --on ORF,JPG       the press with the effect
//     --off ORF,JPG      a press of the same scene without it, on a tripod: the camera's development is fitted there and
//                        the noise measured. Without it the parts of --on where no effect is expected do that, which
//                        glow, that reaches everywhere, does not leave
//     --bloom --halation --star N (0..5)  --clarity N (-5..5)  --mono       the card's settings at the press
//     --wb R,B           the balance (128 = 1) if the .ORF's is refused
//     --gain N           how much the sheet's effect panels are lifted (default 4)
//     --omkit DIR ($OM_OMKIT)  --out DIR  --jobs N
// Writes compare.json and compare.png: the photo, the emulator's prediction, what is left; the camera's effect and the
// emulator's. The photos should have a neutral picture mode, no film look, no grain, full-size JPEG, gradation normal.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { planOf, runPlan, RawFxError } from '../host/rawfx.mjs';
import { readOrf, PhotoError } from '../host/orf.mjs';
import { jpegCells, rawLight, compareEffect, sheet } from '../host/photocompare.mjs';
import { pngRgba } from '../host/server.mjs';

const usage = (why) => { process.stderr.write(`photocompare: ${why}\n`); process.exit(2); };
let o;
try {
  const text = { type: 'string' };
  o = parseArgs({ options: { on: text, off: text, bloom: text, halation: text, star: text, clarity: text, mono: { type: 'boolean' }, wb: text, gain: text, omkit: text, out: text, jobs: text } }).values;
} catch (e) { usage(e.message); }
const int = (name, lo, hi, dflt) => { const v = o[name] === undefined ? dflt : Number(o[name]); if (v !== undefined && (!Number.isInteger(v) || v < lo || v > hi)) usage(`--${name} ${o[name]}: a whole number ${lo}..${hi}`); return v; };
const pair = (name) => { const p = o[name]?.split(','); if (p && p.length !== 2) usage(`--${name} ${o[name]}: two files, ORF,JPG`); return p; };
const omkit = o.omkit ?? process.env.OM_OMKIT, on = pair('on'), off = pair('off'), wb = o.wb?.split(',').map(Number) ?? null;
if (!omkit) usage('no OMKit checkout: --omkit DIR or OM_OMKIT');
if (!on) usage('--on ORF,JPG: the press with the effect');
if (!o.out) usage('--out DIR: where the result goes');
if (wb && (wb.length !== 2 || wb.some((v) => !Number.isInteger(v) || v < 1))) usage(`--wb ${o.wb}: two whole numbers, R,B`);
const set = { bloom: int('bloom', 0, 5, 0), halation: int('halation', 0, 5, 0), star: int('star', 0, 5, 0), clarity: int('clarity', -5, 5, 0) };
if (!Object.values(set).some(Boolean)) usage('no effect: --bloom, --halation, --star or --clarity');
const jobs = int('jobs', 1, 64), gain = int('gain', 1, 64, 4), log = (s) => process.stderr.write(`${s}\n`);
const read = ([orf, jpg]) => {
  const file = (f) => new Uint8Array(fs.readFileSync(f)), x = readOrf(file(orf), { wb });
  log(`${path.basename(orf)}: ${x.model}, balance ${x.wb.join(',')}, black ${x.levels?.join(' ') ?? 'not said, 256 taken'}`);
  return { ...x, light: rawLight(x.raw, x), picture: jpegCells(file(jpg)) };
};
try {
  const a = read(on), b = off ? read(off) : null;
  const plan = planOf({ omkit, ...set, wb: a.wb, mono: !!o.mono, ...(a.levels ? { black: a.levels.map((v) => 4 * v) } : {}) });
  const r = await runPlan(plan, a.raw, { omkit, ...(jobs ? { jobs } : {}), log });
  if (r.unknown) throw new RawFxError(`${r.unknown} bytes of the result are not known`);
  const c = compareEffect({ on: { light: a.light, after: rawLight(r.copy, a), picture: a.picture }, off: b }), n = c.numbers, s = sheet(c, gain);
  fs.mkdirSync(o.out, { recursive: true });
  fs.writeFileSync(path.join(o.out, 'compare.json'), `${JSON.stringify({ settings: set, on: on.map((f) => path.basename(f)), off: off?.map((f) => path.basename(f)) ?? null, wb: a.wb, black: a.levels, ...n }, null, 1)}\n`);
  fs.writeFileSync(path.join(o.out, 'compare.png'), pngRgba(s.w, s.h, s.rgba));
  const f = (v, k = 2) => (v === null ? 'not known' : v.toFixed(k));
  console.log(`where the emulator expects an effect (${n.cells} cells of 8x8 pixels), in the JPEG's codes, rms${n.leftOut || n.white ? `; left out ${n.leftOut} whose tones are not in the fitted picture and ${n.white} at white` : ''}:
  the camera's effect ${f(n.cameraEffect)}, the emulator's ${f(n.emulatorEffect)}, their difference ${f(n.difference)}; noise and fit elsewhere ${f(n.floor)}
  the camera's strength is ${f(n.strength)} of the emulator's (red, green, blue ${n.strengthByColour.map((v) => f(v)).join(', ')}); the shapes agree ${f(n.match, 3)} of 1
  the emulator accounts for ${n.explained === null ? 'an unknown part' : `${(100 * n.explained).toFixed(1)} %`} of the camera's effect
can it be judged: ${n.judged}
development fitted from ${n.fit.from}: ${f(n.fit.error)} codes off${off ? `; one scene in both presses: ${n.sameScene ? 'yes' : 'no'}` : ''}
${path.join(o.out, 'compare.png')}, compare.json`);
} catch (e) { if (!(e instanceof RawFxError || e instanceof PhotoError || e.code)) throw e; process.stderr.write(`photocompare: ${e.message}\n`); process.exit(1); }
