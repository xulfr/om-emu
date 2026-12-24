// A whole OMKit card, as it goes into the camera, on the OM-5 II (E148): the core starts from it, Studio opens over the
// control panel with the camera's own drawing (--c3d native), a picture is taken and the camera powers off.
//
// The card is not in this repository: $OM_OMKIT_CARD names a folder that holds its OMKIT folder and nothing else, and
// $OM_OMKIT_PATCH the loader's patch.json of the same OMKit (release/platforms/om5m2/fw1100). A card with the debug core
// or with [optics] effects = on makes the core read the image engine's job 13 program from the NAND (1536 bytes at flash
// 0x44464400, src/platform/om5m2/fw1100/dspdrv.c SAFE_FLASH), which the update's block 0x106 holds.
//
//   omkitCardSession   on such a card: without nand 'bin' the session stops at that read by name (the control); with it
//                      the core's log says ready and holds no error, the full-screen drawing ran as Studio's own, a
//                      picture is on the card, and the summary names the read's source. With --plain a card that makes
//                      no such read: the control is that it runs without nand 'bin'
//   node emu/test/test_omkitcard.mjs [--plain]        (about a minute; needs the body's .BIN)
// What it does not show: the picture's content is the lab's (S-RECIMAGE), so no effect is on it; Studio's drawing runs
// on CPU 0 (H-C3DTASKS); the five pokes below are what the lab's start leaves out.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OMKIT_CODE = '0x6345a000-0x6375a000';      // the RAM OMKit's core and modules are loaded into on E148
// what the body's start does and the lab does not run (emu/README.md, "A mod that loads its code from the card")
export const OMKIT_START = ['wait:1500', 'write:0x61e43b88=00f00000', 'write:0xa26e2694=ff030000', 'write:0xa26e2698=ff030000',
  'write:0x6084417a=ca77', 'call:0x605af510:space=runtime', 'wait:3000', 'write:0x608442e6=dff01c'];

export async function omkitCardSession({ card, patch, plain = false }) {
  const bad = [];
  let checks = 0;
  const ok = (cond, what) => { checks++; if (!cond) bad.push(what); };
  const { openSession } = await import('../host/session.mjs');
  const { formatCard } = await import('../host/card.mjs');
  const { cardImage } = await import('../src/lab/sdcard.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'om-emu-omkitcard-'));
  try {
    const blank = cardImage((await formatCard()).card);
    const run = async (name, opts, tokens) => {
      const file = path.join(tmp, `${name}.omsd`), log = path.join(tmp, `${name}.log`);
      fs.writeFileSync(file, blank);
      const s = await openSession({ patch: [patch], card: file, cardDir: [card], cardGet: [`OMKIT/LOG/CORE.LOG=${log}`], modCode: [OMKIT_CODE], out: path.join(tmp, name), ...opts });
      const records = s.run([...OMKIT_START, ...tokens]);
      const sum = s.close();
      return { sum, records, log: fs.existsSync(log) ? fs.readFileSync(log, 'latin1') : '' };
    };
    const without = await run('without', {}, ['wait:3000']), why = String(without.sum.failed?.error ?? JSON.stringify(without.sum.failed));
    if (plain) ok(without.sum.ok, `a plain card runs without nand 'bin': ${why.slice(0, 300)}`);
    else ok(!without.sum.ok && /S-FSNAND: NAND access 0x101 of 1536 bytes at flash 0x44464400/.test(JSON.stringify(without.sum)), `control: without nand 'bin' the read stops the session by name: ${why.slice(0, 300)}`);
    const r = await run('whole', { nand: 'bin', c3d: 'native' }, ['s1', 'ok', 'ok', 'wait:1500', 'sub_dial:-1', 'wait:1000', 'menu', 'wait:1500', 's2', 'wait:3000', 'power:off']);
    ok(r.sum.ok, `the session: ${JSON.stringify(r.sum.failed)?.slice(0, 600)}`);
    ok(/ I ready, api \d+/.test(r.log) && !/^ *\d+ E /m.test(r.log), `the core is ready, no error in its log: ${r.log.split('\n').filter((l) => /^ *\d+ E /.test(l)).slice(0, 3)}`);
    ok(/full screen started: kind 7, C3D id \d+/.test(r.log) && /full screen over: kind tables back/.test(r.log) && !/no kind-7 frame/.test(r.log), 'Studio drew its own full screen and gave it back');
    const names = (r.sum.card ?? []).map((x) => x.path), shots = r.sum.card.filter((x) => /^DCIM\/.*\.JPG$/.test(x.path) && x.size > 0);
    ok(shots.length === 1, `one picture on the card: ${shots.map((x) => x.path)}`);
    const files = fs.readdirSync(card, { recursive: true }).filter((f) => fs.statSync(path.join(card, f)).isFile()).map((f) => f.split(path.sep).join('/'));
    ok(files.length > 0 && files.every((f) => names.some((n) => n.toUpperCase() === f.toUpperCase())), `every file of the folder is on the card: ${files.filter((f) => !names.some((n) => n.toUpperCase() === f.toUpperCase()))}`);
    ok(['S-C3DRES', 'S-RECIMAGE', 'H-PATCHTASK'].every((x) => r.sum.stand_ins.includes(x)), `the stand-ins it used are named: ${r.sum.stand_ins}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return { checks, bad };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.env.OM_EMU_MODEL ??= 'E148';
  const { OM_OMKIT_CARD: card, OM_OMKIT_PATCH: patch } = process.env;
  if (!card || !patch) { process.stderr.write('test_omkitcard: set OM_OMKIT_CARD (a folder that holds OMKIT) and OM_OMKIT_PATCH (the loader\'s patch.json)\n'); process.exit(2); }
  const r = await omkitCardSession({ card: path.resolve(card), patch: path.resolve(patch), plain: process.argv.includes('--plain') });
  console.log(`an OMKit card from start to photo on ${process.env.OM_EMU_MODEL}: ${r.checks - r.bad.length}/${r.checks}`);
  r.bad.forEach((x) => console.log('  ', x));
  process.exit(r.bad.length ? 1 : 0);
}
