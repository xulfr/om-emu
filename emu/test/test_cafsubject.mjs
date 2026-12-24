// Continuous AF on a made-up scene with a subject (src/lab/cafsubject.mjs, src/fw/facts.mjs cafTargets; docs/hle-gaps/
// 4.4.md 4.4.17):
//   cafSubjectUnits    (firmware-free) the subject's text and where it is along its span, the refusals; the rule on an
//                      image without the cycle's instructions answers undefined
//   cafSubjectSession  (firmware: E148, E144, E139) a subject there before C-AF starts is chosen by the start and kept
//                      for the first cycle; one that appears later is chosen at the end of its first cycle, with no
//                      restart, and focused on from the next; one that is lost gives way to the user's target the same
//                      way; the same with the choice the traces call "Restart"; C-AF started again; the nearer of a body and its parts,
//                      by the AF point's kind; a subject outside the zone the firmware takes leaves no area; no subject
//                      at all: the user's target. The movement asked for against caf.mjs's optics. Control: the image
//                      with the zone's right edge moved refuses the same subject (the firmware chooses, not the bench)
//   node emu/test/test_cafsubject.mjs [--session]        (OM_EMU_MODEL=E148, E144 or E139 for the session)
import { fileURLToPath } from 'node:url';

const tester = () => {
  const bad = [];
  let checks = 0;
  return { bad, ok: (cond, what) => { checks++; if (!cond) bad.push(what); }, get checks() { return checks; } };
};
const refuses = (fn, re) => { try { fn(); return false; } catch (e) { return e instanceof RangeError && re.test(e.message); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function cafSubjectUnits() {
  const t = tester(), { ok } = t;
  const { parseSubject, subjectAt, runScene } = await import('../src/lab/cafsubject.mjs');
  const { cafTargets } = await import('../src/fw/facts.mjs');
  const still = [parseSubject('480,240,80x60,2000')], walk = [parseSubject('100,200,40x40,3000>300,100,1000@200-400')];
  ok(same(subjectAt(still, 0), { x: 480, y: 240, w: 80, h: 60, mm: 2000 }) && subjectAt(still, 1e6) !== null, 'a subject without times is always there');
  ok(subjectAt(walk, 199) === null && subjectAt(walk, 400) === null, 'nothing before its span and at its end');
  ok(same(subjectAt(walk, 300), { x: 200, y: 150, w: 40, h: 40, mm: 2000 }), `half way: ${JSON.stringify(subjectAt(walk, 300))}`);
  ok(subjectAt([parseSubject('1,1,2x2,900@-50')], 49) !== null && subjectAt([parseSubject('1,1,2x2,900@50-')], 49) === null, 'an open start and an open end');
  for (const [text, re] of [['', /want X,Y/], ['1,2', /want X,Y/], ['700,1,2x2,900', /inside 640 x 480/], ['1,1,0x2,900', /inside 640 x 480/], ['1,1,2x2,900@50-50', /ends before/], ['1,1,2x2,900>5,5', /wants its end/], ['1,1,2x2,900>5,500@0-9', /inside 640 x 480/]]) ok(refuses(() => parseSubject(text), re), `the subject ${JSON.stringify(text)} is refused by name`);
  ok(refuses(() => runScene(null, { spans: [parseSubject('1,1,2x2,900@0-50'), parseSubject('9,9,2x2,900@40-')] }), /two subjects/) && refuses(() => runScene(null, { fps: 0 }), /0 frames/), 'two subjects at one time and no frames a second are refused');
  ok(cafTargets(new Uint8Array(0x2000)) === undefined, 'an image without the cycle: no fact');
  return { checks: t.checks, bad: t.bad };
}

// `cmp 62,d0; blt; cmp 578,d0`: the zone a target's middle must be in (E148 run-time 0x6072394e, D), and 300 for 578
const ZONE = { from: [0xa0, 0x3e, 0xc0, 0x12, 0xfa, 0xc8, 0x42, 0x02], at: 6, to: [0x2c, 0x01] };

// env: {rom, createHash} in place of the model's unpacked blocks
export async function cafSubjectSession(env = null) {
  const t = tester(), { ok } = t;
  const { SubjectBench, parseSubject, runScene } = await import('../src/lab/cafsubject.mjs');
  const { optics } = await import('../src/lab/caf.mjs');
  env ??= await import('../checks/lib/env.mjs').then(({ loadImage, createHash }) => ({ rom: loadImage(), createHash }));
  const bench = new SubjectBench(env), o = optics(), far = o.position(5000), near = o.position(2000);
  const run = (text, opts = {}) => runScene(bench, { ms: 1000, ...opts, spans: text ? [parseSubject(text)] : [] });
  const [box, user] = ['480,240,80x80,2000', { name: 'user', cell: [5, 5], at: [320, 240] }], subject = { name: 'subject', cell: [8, 5], at: [460, 240] };
  const is = (a, want) => a.name === want.name && same(a.cell, want.cell) && same(a.at, want.at);
  const first = (r, name) => r.frames.findIndex((f) => f.area.name === name);
  try {
    for (const mode of ['start', 'restart']) {
      const before = run(box, { mode }), [f0, f1] = before.frames;
      ok(is(before.start.area, subject) && before.start.area.part === 'body' && before.start.kept, `${mode}, there before: the start chooses it and keeps it: ${JSON.stringify(before.start.area)}`);
      ok(f0.asked < f1.asked && is(f0.area, subject), `${mode}: the first cycle does not choose again: asked ${f0.asked}, then ${f1.asked}`);
      ok(f0.lens === far && f0.drive === near - far && before.frames.slice(1).every((f) => f.drive === 0 && f.lens === near && f.seen === 'subject'), `${mode}: the first frame drives the lens to it: ${f0.lens} + ${f0.drive}`);
      ok(before.frames.every((f) => f.point.x === 480 && f.point.y === 240 && f.point.w === 80 && f.point.kind === 10), `${mode}: the AF point: ${JSON.stringify(f1.point)}`);

      const late = run(`${box}@300-`, { mode }), at = first(late, 'subject'), go = late.frames.findIndex((f) => f.drive !== 0);
      ok(is(late.start.area, user) && late.start.point.x === 320, `${mode}, appears later: starts on the user's target: ${JSON.stringify(late.start.area)}`);
      ok(at === 9 && is(late.frames[9].ranged, user) && is(late.frames[10].ranged, subject) && late.frames[9].point.x === 480, `${mode}: chosen at the end of its first cycle, no restart: frame ${at}`);
      ok(late.frames[10].name === 'hold' && late.frames[go].name === 'give-up' && go === 22 && late.frames[go].drive === near - far, `${mode}: held for the level's 400 ms, then driven: frame ${go}, ${late.frames[go]?.drive}`);
      const quick = run(`${box}@300-`, { mode, level: -2 });
      ok(quick.frames[10].drive === near - far, `${mode}: at level -2 driven at once: ${quick.frames[10].drive}`);

      const lost = run(`${box}@0-600`, { mode, ms: 1500 }), gone = first(lost, 'user'), back = lost.frames.findIndex((f, k) => k && f.drive !== 0);
      ok(gone === 18 && is(lost.frames[18].ranged, subject) && lost.frames[18].seen === 'background' && is(lost.frames[19].ranged, user) && lost.frames[18].point.x === 320, `${mode}, lost: the user's target from its first cycle on: frame ${gone}`);
      ok(lost.frames[18].name === 'hold' && lost.frames[back].name === 'give-up' && lost.frames[back].drive === far - near && back === 30, `${mode}: held, then back to the background: frame ${back}`);
    }
    const again = run(`${box}@100-`, { restart: 100, ms: 200 });
    ok(again.restarts.length === 1 && is(again.restarts[0].area, subject) && is(again.frames[3].ranged, subject) && again.frames[3].drive === near - far, 'C-AF started again as the subject appears: focused on in that frame');

    const parts = (p) => { bench.start({ background: 5000, subject: { x: 320, y: 240, w: 300, h: 300, mm: 2000, parts: p } }); const a = bench._area(), q = bench._point(); return `${a.part} ${q.kind} ${q.x},${q.y}`; };
    ok(parts([]) === 'body 10 320,240', `a body alone: ${parts([])}`);
    const l = { x: 250, y: 200, w: 20, h: 20 }, r = { x: 500, y: 200, w: 20, h: 20 };
    ok(parts([l, r]) === 'part 1 11 250,200' && parts([r, l]) === 'part 2 12 250,200', `of two parts, the nearer the middle: ${parts([l, r])}; ${parts([r, l])}`);

    const out = run('30,240,40x40,2000', { ms: 100 });
    ok(out.start.area.name === 'none' && out.frames.every((f) => f.area.name === 'none' && f.name === 'no-area' && f.drive === 0), `outside the zone: ${out.start.area.name}, ${out.frames[1].name}`);
    const none = run('', { ms: 200 });
    ok(is(none.start.area, user) && none.frames.every((f) => is(f.area, user) && f.drive === 0 && f.point.x === 320), 'no subject: the user\'s target');
    const put = bench.f.setters_bare;
    ok(bench.stand_ins.has('S-CAFPUT') === put && ['S-CAFGATE', 'S-CAFRANGE', 'S-CAFUSER'].every((s) => bench.stand_ins.has(s)), `the stand-ins used: ${[...bench.stand_ins]}`);
    ok(put === (bench.f.state.cells !== null), `the empty setters and the kept cells are the OM-5 II's: ${put}`);
  } finally { bench.close(); }
  // control
  const rom = env.rom.slice(), zones = [];
  for (let k = rom.indexOf(ZONE.from[0]); k >= 0; k = rom.indexOf(ZONE.from[0], k + 1)) if (ZONE.from.every((b, j) => rom[k + j] === b)) zones.push(k);
  ok(zones.length === 1, `control: the zone's test at one place: ${zones.length}`);
  rom.set(ZONE.to, zones[0] + ZONE.at);
  const other = new SubjectBench({ ...env, rom });
  try {
    const r = (x) => runScene(other, { ms: 100, spans: [parseSubject(`${x},240,80x80,2000`)] }).start.area.name;
    ok(r(480) === 'none' && r(280) === 'subject', `control: with the zone's edge at 300, a subject at 480 and at 280: ${r(480)}, ${r(280)}`);
  } finally { other.close(); }
  return { checks: t.checks, bad: t.bad };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = process.argv.includes('--session') ? await cafSubjectSession() : await cafSubjectUnits();
  console.log(`test_cafsubject: ${r.checks - r.bad.length}/${r.checks}`);
  r.bad.forEach((b) => console.log('  ', b));
  process.exit(r.bad.length ? 1 : 0);
}
