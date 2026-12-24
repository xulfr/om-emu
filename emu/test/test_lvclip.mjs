// Pictures as the live view, and a program of the camera's that reads them (docs/hle-gaps/4.2.md 4.2.12):
//   lvClipUnits     (firmware-free) S-LVCLIP: the picture of a time, its place and its YCbCr values (src/lab/lvclip.mjs);
//                   the PNG and PPM readers against files made here with every PNG filter (host/pictures.mjs); the test
//                   card built from the sources beside it (fixtures/lvcard)
//   lvClipSession   (the process's model: E148, E144 or E139) the firmware's own bus map takes the live-view bank's
//                   address and answers where the CPU reads the picture's bytes, its restore puts the window back, and a
//                   map of another segment does not show them. On E148 also the test card: it finds the red block of
//                   each picture, its box shows on the panel, and with its two calls in the C-AF code the firmware's
//                   own C-AF puts the AF point there; controls: a picture without red, the stock gate
//   node emu/test/test_lvclip.mjs [--session]                (OM_EMU_MODEL=E148)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { LvClip } from '../src/lab/lvclip.mjs';
import { decodePng, decodePpm, readPictures } from '../host/pictures.mjs';
import { sources } from './fixtures/lvcard/build.mjs';

const CARD = new URL('./fixtures/lvcard/lvcard.json', import.meta.url);
const tester = () => {
  const bad = [];
  let checks = 0;
  return { bad, ok: (cond, what) => { checks++; if (!cond) bad.push(what); }, get checks() { return checks; } };
};
const thrown = (run) => { try { run(); return null; } catch (e) { return e.message; } };
// a grey picture with a red block, its middle and size; null: none
const picture = (width, height, block) => {
  const rgb = new Uint8Array(3 * width * height).fill(90);
  if (block) {
    const [cx, cy, w, h] = block;
    for (let y = cy - h / 2; y < cy + h / 2; y++) for (let x = cx - w / 2; x < cx + w / 2; x++) rgb.set([230, 20, 20], 3 * (y * width + x));
  }
  return { width, height, rgb };
};
// a PNG of rows of bytes, row y with the filter y mod 5
function png(width, height, kind, bpp, bytes, palette = null, over = {}) {
  const chunk = (name, body) => { const n = Buffer.alloc(4); n.writeUInt32BE(body.length); return Buffer.concat([n, Buffer.from(name), body, Buffer.alloc(4)]); };
  const stride = width * bpp, raw = Buffer.alloc((stride + 1) * height), px = (x, y) => (x < 0 || y < 0 ? 0 : bytes[y * stride + x]);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)] = y % 5;
    for (let x = 0; x < stride; x++) {
      const a = px(x - bpp, y), b = px(x, y - 1), c = x < bpp ? 0 : px(x - bpp, y - 1), p = a + b - c;
      const paeth = [a, b, c].reduce((m, v) => (Math.abs(p - v) < Math.abs(p - m) ? v : m));
      raw[y * (stride + 1) + 1 + x] = px(x, y) - [0, a, b, (a + b) >> 1, paeth][f];
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = over.depth ?? 8; head[9] = kind; head[12] = over.lace ?? 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), ...(palette ? [chunk('PLTE', Buffer.from(palette))] : []), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function lvClipUnits() {
  const t = tester(), { ok } = t;
  const three = [1, 2, 3].map(() => picture(8, 6, null)), at = (c, ms) => c.index(ms * 1e6);
  const hold = new LvClip({ frames: three, fps: 10 }), loop = new LvClip({ frames: three, fps: 10, end: 'loop' });
  hold.begin(500e6); loop.begin(500e6);
  ok([0, 500, 599, 600, 799, 5000].map((ms) => at(hold, ms)).join() === '0,0,0,1,2,2', `the picture of a time, the last one held: ${[0, 500, 599, 600, 799, 5000].map((ms) => at(hold, ms))}`);
  ok([500, 799, 800, 1400].map((ms) => at(loop, ms)).join() === '0,2,0,0', `and looped: ${[500, 799, 800, 1400].map((ms) => at(loop, ms))}`);
  for (const [what, opts] of [['no pictures', { frames: [] }], ['0 a second', { frames: three, fps: 0 }], ['an end', { frames: three, end: 'stop' }], ['bytes for', { frames: [{ width: 2, height: 2, rgb: new Uint8Array(3) }] }]]) ok(/^S-LVCLIP: /.test(thrown(() => new LvClip(opts)) ?? ''), `${what} refused`);
  // the values, by hand: (230, 20, 20) is Y 82.79, Cb 92.57, Cr 233.00; (90, 90, 90) Y 90 and no colour
  const c = new LvClip({ frames: [picture(80, 60, [20, 30, 20, 20]), picture(80, 45, null)] });
  const [w, h, rows] = c.render(0, 160, 120), px = (r, x, y) => [...r[y].subarray(2 * x, 2 * x + 4)].join();
  ok(w === 160 && h === 120 && rows.length === 120 && px(rows, 40, 60) === '83,93,83,233' && px(rows, 100, 60) === '90,128,90,128', `the red block and the grey: ${px(rows, 40, 60)} and ${px(rows, 100, 60)}`);
  ok(px(rows, 20, 60) === '83,93,83,233' && px(rows, 18, 60) === '90,128,90,128' && px(rows, 58, 79).startsWith('83') && px(rows, 60, 79).startsWith('90') && px(rows, 40, 80).startsWith('90'), 'the block\'s edges at twice the size');
  const wide = c.place(1, 160, 120), r = c.render(1, 160, 120)[2];
  ok(JSON.stringify(wide) === '{"x":0,"y":15,"w":160,"h":90}' && px(r, 0, 14) === '0,128,0,128' && px(r, 0, 15) === '90,128,90,128' && px(r, 0, 104) === '90,128,90,128' && px(r, 0, 105) === '0,128,0,128', `a 16:9 picture has black above and below: ${JSON.stringify(wide)}`);
  const checker = { width: 4, height: 2, rgb: Uint8Array.from({ length: 24 }, (_, i) => ((Math.floor(i / 3) + Math.floor(i / 12)) % 2 ? 200 : 0)) };
  ok(px(new LvClip({ frames: [checker] }).render(0, 2, 1)[2], 0, 0) === '100,128,100,128', 'a smaller frame takes the mean of the pixels it covers');

  const W = 7, H = 11, noise = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 97 + (i >> 3) * 31) & 255), rgb = noise(3 * W * H), same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
  ok(same(decodePng(png(W, H, 2, 3, rgb)).rgb, rgb), 'an RGB PNG, every filter');
  const rgba = new Uint8Array(4 * W * H), grey = noise(W * H), index = grey.map((v) => v % 5), table = noise(15);
  for (let i = 0; i < W * H; i++) { rgba.set(rgb.subarray(3 * i, 3 * i + 3), 4 * i); rgba[4 * i + 3] = i; }
  ok(same(decodePng(png(W, H, 6, 4, rgba)).rgb, rgb), 'one with alpha');
  ok(same(decodePng(png(W, H, 0, 1, grey)).rgb, [...grey].flatMap((v) => [v, v, v])), 'a grey one');
  ok(same(decodePng(png(W, H, 3, 1, index, table)).rgb, [...index].flatMap((v) => [...table.subarray(3 * v, 3 * v + 3)])), 'one with a palette');
  ok(/16 bits/.test(thrown(() => decodePng(png(W, H, 2, 3, rgb, null, { depth: 16 })))) && /interlaced/.test(thrown(() => decodePng(png(W, H, 2, 3, rgb, null, { lace: 1 })))) && /without the colour 4/.test(thrown(() => decodePng(png(W, H, 3, 1, index, table.subarray(0, 12))))) && thrown(() => decodePng(Buffer.alloc(64))) === 'not a PNG', 'the PNGs it does not read are refused');
  const ppm = Buffer.concat([Buffer.from(`P6\n# made here\n${W} ${H}\n255\n`), rgb]);
  ok(same(decodePpm(ppm).rgb, rgb) && /cut short/.test(thrown(() => decodePpm(ppm.subarray(0, -1)))) && /want 255/.test(thrown(() => decodePpm(Buffer.from('P6 1 1 65535 ......')))), 'a PPM, one cut short, one of 16 bits');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'om-emu-lvclip-'));
  try {
    ok(/no \.png or \.ppm/.test(thrown(() => readPictures(dir))), 'an empty folder is refused');
    for (const n of ['10.ppm', '2.ppm', '1.png']) fs.writeFileSync(path.join(dir, n), n.endsWith('ppm') ? ppm : png(W, H, 2, 3, rgb));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    ok(readPictures(dir).map((p) => p.name).join() === '1.png,2.ppm,10.ppm' && readPictures(path.join(dir, '2.ppm')).length === 1, `a folder in the order of its numbers: ${readPictures(dir).map((p) => p.name)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const card = JSON.parse(fs.readFileSync(CARD));
  ok(card.sources === sources(), 'the test card is built from its sources (fixtures/lvcard/build.mjs)');
  return { checks: t.checks, bad: t.bad };
}

export async function lvClipSession() {
  const t = tester(), { ok } = t;
  const { openSession } = await import('../host/session.mjs');
  const { fact } = await import('../src/fw/model.mjs');
  const { runtime } = await import('../src/lab/hle.mjs');
  const { cafTargets, callAt } = await import('../src/fw/facts.mjs');
  const MODEL = process.env.OM_EMU_MODEL, out = fs.mkdtempSync(path.join(os.tmpdir(), 'om-emu-lvclip-'));
  const h8 = (v) => '0x' + (v >>> 0).toString(16).padStart(8, '0'), hex = (b) => Buffer.from(b).toString('hex'), words = (...v) => hex(new Uint8Array(Uint32Array.from(v).buffer));
  // red blocks at the middle left, the middle and the upper right, then none; in C-AF's 640 x 480
  const blocks = [[80, 120, 40, 30], [160, 120, 40, 30], [240, 60, 40, 30], null], want = [[160, 240], [320, 240], [480, 120], null];
  const s = await openSession({ model: MODEL, out, lvClip: { frames: blocks.map((b) => picture(320, 240, b)), fps: 4 } });
  const step = (token) => { const r = s.step(token); if (!r.ok) throw new Error(`${token.slice(0, 60)}: ${r.error}`); return r; };
  try {
    const on = step('scene:on'), play = s.player.session, lab = play.lab, bus = lab.sim.m.devices.bus, clip = lab.env.lvClip;
    ok(on.ok && s.player.stand_ins_in_use().includes('S-LVCLIP'), 'the pictures are on, and S-LVCLIP is listed');
    // the firmware's window
    step('wait:20');                                // a frame composed, whose picture play.lv.step names
    const [fw, fh] = play.lv_frame(), at = lab.img.base, { map, restore, state } = fact('bus_window'), rows = clip.render(play.lv.step, fw, fh)[2];
    const pitch = lab.img.stride, y = fh >> 1, line = at + y * pitch, was = bus.winreg;
    const seen = (a) => { const r = lab.call(map, { a0: a >>> 0 }).a0; return { cpu: r, hex: thrown(() => lab.sim.read(r, 64)) ?? hex(lab.sim.read(r, 64)) }; };
    const x = 2 * (fw >> 2), here = seen(line + x), wanted = hex(rows[y].subarray(x, x + 64));
    ok(here.hex === wanted && (here.cpu & 0x7ffffff) === ((line + x) & 0x7ffffff) && bus.winreg !== was, `the map shows ${h8(line + x)} at ${h8(here.cpu)}: ${here.hex.slice(0, 16)}, want ${wanted.slice(0, 16)}`);
    const told = lab.call(state, {}).d0, away = seen(0xb0000000).cpu;
    ok(told !== 0 && away === 0xb0000000 && bus.winreg === was, `control, another segment: ${h8(away)}, the register ${bus.winreg.toString(16)}`);
    ok(/fault|E14/i.test(thrown(() => lab.sim.read(here.cpu, 4)) ?? ''), `and the picture is no longer at ${h8(here.cpu)}`);
    lab.call(restore, { d0: told });
    ok(hex(lab.sim.read(here.cpu, 64)) === wanted, 'the restore shows it again');
    lab.call(restore, { d0: 0 });
    ok(bus.winreg === was, 'and state 0 is the start\'s');
    if (MODEL !== 'E148') return { checks: t.checks, bad: t.bad };

    // the test card
    const card = JSON.parse(fs.readFileSync(CARD)), f = cafTargets(lab.image), SHARED = 0xa345a800;
    const free = step(`read:${h8(card.base)}:4096`).hex;
    ok(/^0*$/.test(free), 'the RAM the card uses is free');
    step(`write:${h8(card.base)}=${card.code}`);
    step(`write:${h8(SHARED)}=${words(at, pitch, fw, fh)}`);
    const word = (k) => lab.sim.u32(SHARED + 4 * k), look = () => step(`call:${h8(card.base)}:space=runtime,frame=0/0,limit=20000000`);
    const until = (k) => { for (let n = 0; clip.index(lab.lab_time()) < k; n++) { if (n > 200) throw new Error(`picture ${k} did not come`); step('wait:20'); } };
    const green = (name) => { const { rgb, width } = decodePng(fs.readFileSync(step(`shot:${name}.png`).file)); let n = 0, x0 = 1e9, x1 = 0; for (let i = 0; i < rgb.length; i += 3) if (rgb[i] < 90 && rgb[i + 1] > 200 && rgb[i + 2] < 90) { const px = i / 3 % width; n++; x0 = Math.min(x0, px); x1 = Math.max(x1, px); } return { n, mid: (x0 + x1) / 2 }; };
    // C-AF with the stock code first: nothing answers the gate, whatever the card has seen
    look();
    const stock = step('caf:start:160,240,80x60,2000').caf;
    ok(word(10) === 1 && stock.asked > 0 && stock.area.name === 'user', `control, the stock gate: ${stock.area.name}, asked ${stock.asked} times`);
    // the card's two calls in place of the ones to the gate and to the body's empty setter
    const site = (from, to) => { for (let o = from - 0x50000000; o < from - 0x50000000 + 0x20; o++) if (lab.image[o] === 0xdd && callAt(lab.image, o)?.to === to - 0x50000000) return runtime(0x50000000 + o); throw new Error(`no call to ${h8(to)} after ${h8(from)}`); };
    const redirect = (from, to) => { const b = Buffer.alloc(7); b[0] = 0xdd; b.writeInt32LE((to - from) | 0, 1); step(`write:${h8(from)}=${hex(b)}`); };
    const putter = [...Array(0x800).keys()].map((k) => f.gateway + k).find((a) => callAt(lab.image, a - 0x50000000 + 10)?.to === f.setters[0] - 0x50000000 && lab.image[a - 0x50000000] === 0xcd);
    redirect(site(f.gateway, f.gate), card.base + 8);
    redirect(site(putter, f.setters[0]), card.base + 16);
    const points = [];
    for (let k = 0; k < want.length; k++) {
      until(k);
      look();
      const w = want[k], sees = w ? `:${w},80x60,2000` : '', on1 = word(10);
      ok(on1 === (w ? 1 : 0) && (!w || (Math.abs(word(11) - w[0]) <= 2 && Math.abs(word(12) - w[1]) <= 2 && Math.abs(word(13) - 80) <= 3 && Math.abs(word(14) - 60) <= 4)), `picture ${k}: the card's box ${on1} ${word(11)},${word(12)} ${word(13)}x${word(14)}, want ${w}`);
      const g = green(`p${k}`);
      ok(w ? g.n > 200 && Math.abs(g.mid - (40 + w[0])) < 4 : g.n === 0, `picture ${k}: the box on the panel, ${g.n} green pixels round x ${g.mid}`);
      const r = step(`caf:${k ? 'frame' : 'start'}${sees}`).caf, again = step(`caf:frame${sees}`).caf;
      points.push(again.point);
      ok(w ? r.area.name === 'subject' && again.point.kind === 10 && again.point.x === word(11) && again.point.y === word(12) && again.seen === 'subject' : again.area.name === 'user' && again.point.x === 320 && again.seen === 'background', `picture ${k}: C-AF's area ${again.area.name}, seen ${again.seen}, the AF point ${JSON.stringify(again.point)}`);
      // the picture stays the one shown while the card looks at it again: its own box is not red
      if (k === 0) { look(); ok(word(5) === 1485 || word(5) > 1000, `seen twice, the same block: ${word(5)} samples`); }
    }
    ok(new Set(points.map((p) => `${p.x},${p.y}`)).size === 3, 'the AF point went with the block, and back to the user\'s target');
    ok(word(15) > 0 && word(16) > 0 && clip.drawn >= 3, `C-AF asked the card ${word(15)} times and had it put the point ${word(16)} times; ${clip.drawn} frames drawn on`);
    const now = lab.lab_time();
    step('wait:50');
    ok(lab.lab_time() > now, 'the session goes on');
    const used = s.close().stand_ins;
    ok(['S-LVCLIP', 'S-SCENE', 'S-CAFRANGE', 'S-CAFLENS', 'H-CAFCYCLE'].every((n) => used.includes(n)) && !used.includes('S-CAFGATE') && !used.includes('S-CAFPUT'), `the stand-ins listed, the gate's not among them: ${used.filter((n) => /CAF|LVCLIP/.test(n))}`);
    return { checks: t.checks, bad: t.bad };
  } finally { s.close(); fs.rmSync(out, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.env.OM_EMU_MODEL ??= 'E148';
  const r = process.argv.includes('--session') ? await lvClipSession() : lvClipUnits();
  console.log(`test_lvclip: ${r.checks - r.bad.length}/${r.checks}`);
  r.bad.forEach((b) => console.log('  ', b));
  process.exit(r.bad.length ? 1 : 0);
}
