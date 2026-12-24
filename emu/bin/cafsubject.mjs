#!/usr/bin/env node
// Continuous AF on a made-up scene with a subject: the body's own C-AF start and cycle choose the AF area and put the AF
// point, and its lock-on answers the lens movement, frame by frame (src/lab/cafsubject.mjs; docs/hle-gaps/4.4.md
// 4.4.17). No pixels, no sensor and no recogniser: the scene says where the subject is and how far.
//   node emu/bin/cafsubject.mjs --model E148 [--background MM] [--ms MS] [--fps N] [--level -2..2] [--mode start|restart]
//                               [--restart MS] [--user COL,ROW] [--focal MM] [--fnumber F] [--near-smaller] [--frames]
//                               [SUBJECT...]
// SUBJECT: X,Y,WxH,MM[>X,Y[,MM]][@FROM-TO], the box's middle and size in the 640 x 480 frame and its distance, from FROM to
// TO in ms (either left out: from the start, to the end); behind >, where it is at TO, moving evenly.
//   node emu/bin/cafsubject.mjs --model E148 480,240,80x80,2000          # there before C-AF starts
//   node emu/bin/cafsubject.mjs --model E148 480,240,80x80,2000@300-     # appears after it starts
//   node emu/bin/cafsubject.mjs --model E148 480,240,80x80,2000@0-600    # lost
// --mode: the AF mode whose choice the firmware's traces call "C:CAF Start" (the default) or "C:CAF Restart"; --restart:
// C-AF started again at that time; --user: the user's AF target, 0..10 each (the middle). A line per change; --frames:
// a JSON line per frame. The last line names the stand-ins the run used. Needs the model's firmware (bin/fetch-fw.mjs).
// Exit 0; 1 a refusal or a failure; 2 a usage error.
import { takeModel, importLab } from '../host/modelarg.mjs';

const PROG = 'cafsubject.mjs';
const SPEC = [
  { opt: '--background', type: 'number', metavar: 'MM', default: 5000 }, { opt: '--ms', type: 'number', metavar: 'MS', default: 1000 },
  { opt: '--fps', type: 'number', metavar: 'N', default: 30 }, { opt: '--level', type: 'str', choices: ['-2', '-1', '0', '1', '2'], default: '0' },
  { opt: '--mode', type: 'str', choices: ['start', 'restart'], default: 'start' }, { opt: '--restart', type: 'number', metavar: 'MS', default: null },
  { opt: '--user', type: 'str', metavar: 'COL,ROW', default: '5,5' }, { opt: '--focal', type: 'number', metavar: 'MM', default: 40 },
  { opt: '--fnumber', type: 'number', metavar: 'F', default: 2.8 }, { opt: '--near-smaller', type: 'flag' }, { opt: '--frames', type: 'flag' },
  { name: 'subject', positional: true, rest: true, metavar: 'SUBJECT' },
];
const argv = takeModel(PROG, process.argv.slice(2));
const { provision } = await importLab(PROG, new URL('../host/firmware.mjs', import.meta.url));
const { exitFor, loadImage, createHash } = await importLab(PROG, new URL('../checks/lib/env.mjs', import.meta.url));
const { parseArgs, usage, UsageError } = await import('../checks/lib/args.mjs');
const say = (s) => process.stdout.write(`${s}\n`);

const area = (a) => (a.name === 'none' ? 'no area' : `${a.name === 'user' ? "the user's target" : `the subject (${a.part})`}, cell ${a.cell}`);
const pointText = (p) => `AF point ${p.x},${p.y}`;

async function main() {
  const a = parseArgs(PROG, argv, SPEC);
  const { SubjectBench, parseSubject, runScene } = await importLab(PROG, new URL('../src/lab/cafsubject.mjs', import.meta.url));
  const { CafError } = await importLab(PROG, new URL('../src/lab/caf.mjs', import.meta.url));
  if (await provision(PROG, { make: false })) return 1;       // no download here: a model without its blocks is refused
  let bench, run;
  try {
    const spans = a.subject.map(parseSubject);
    bench = new SubjectBench({ rom: loadImage(), createHash }, { lens: { focal: a.focal, fnumber: a.fnumber, nearIsLarger: !a.near_smaller }, user: a.user.split(',').map(Number) });
    run = runScene(bench, { spans, background: a.background, ms: a.ms, fps: a.fps, mode: a.mode, level: Number(a.level), restart: a.restart });
  } catch (e) {
    if (e instanceof RangeError) throw new UsageError(e.message, usage(PROG, SPEC));
    if (!(e instanceof CafError)) throw e;
    process.stderr.write(`${PROG}: ${e.message}\n`);
    return 1;
  } finally { bench?.close(); }
  say(`start: ${area(run.start.area)}; ${pointText(run.start.point)}`);
  let last = null;
  for (const f of run.frames) {
    const again = run.restarts.find((r) => r.ms === f.ms);
    if (again) say(`${String(Math.round(f.ms)).padStart(6)} ms  started again: ${area(again.area)}`);
    if (a.frames) { say(JSON.stringify({ ...f, ranged: { ...f.ranged, covers: undefined }, area: { ...f.area, covers: undefined } })); continue; }
    const line = `focused with ${area(f.ranged)}${f.seen ? `, sees the ${f.seen}${f.mixed ? ' (its cells differ)' : ''}` : ''}; ${f.name}${f.drive ? `, the lens driven ${f.drive} um` : ''}; next ${area(f.area)}; ${pointText(f.point)}`;
    if (line !== last) say(`${String(Math.round(f.ms)).padStart(6)} ms  ${line}`);
    last = line;
  }
  say(`stand-ins, not a camera's: ${[...bench.stand_ins].sort().join(', ')}, S-CAFLENS, S-CAFTIME`);
  return 0;
}
try { process.exitCode = await main(); } catch (e) { process.exitCode = exitFor(PROG, e); }
