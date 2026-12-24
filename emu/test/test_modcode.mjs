// A mod that keeps its code in RAM past the main code block (H-MODCODE, src/lab/patchaudit.mjs ModCode), with the
// session tool's --card-dir and --mod-code, on a body's own firmware: a made-up task, written into free RAM and created
// and started by the firmware's kernel (acre_tsk, act_tsk), sets a word, calls the kernel's cache flush, sets a second
// word and ends itself (ext_tsk).
//   modCodeSession   on each body of BODIES, in a process of its own: with the task's RAM named the two words are set,
//                    the summary lists the task and H-MODCODE, and the made-up mod's folder is on the card; controls:
//                    without the range the kernel's guard refuses the task before its first word, and with a range that
//                    ends before the flush's return the flush is refused after the first word and before the second
//                    On E148 also S-UPDNAND (src/lab/storage.mjs): with nand 'bin' the firmware's NAND access answers a
//                    read (operations 0x100 to 0x102, D: 0x6005c91e) with the update block's stored bytes; controls: a
//                    write there, a read past the blocks and a read without nand 'bin' stop the session. Needs the
//                    .BIN (fw/ or $OM_FW_DIR), else named as NOT RUN
//   node emu/test/test_modcode.mjs            (E147 and E148; about half a minute)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { notRun } from './testrun.mjs';

const SELF = new URL(import.meta.url).pathname, BODIES = ['E147', 'E148'];
// free RAM on each body (the test checks that it reads 0): near the end of E147's, the slot OMKit's core uses on E148
const FREE = { E147: 0x7e000000, E148: 0x6345a000 };
const AT = FREE[process.env.OM_EMU_MODEL] ?? 0, WORDS = AT + 0x800, STACK = AT + 0x1000, STACK_SIZE = 0x1000;
const FIRST = 0x4d4f4431, SECOND = 0x4d4f4432;
const h8 = (v) => '0x' + (v >>> 0).toString(16).padStart(8, '0');
const le = (v) => [0, 8, 16, 24].map((s) => v >>> s & 255), hex = (b) => Buffer.from(b).toString('hex');

// the task's code: add -20,sp; {mov imm32,d0; mov d0,(abs32); call FN,[],4} twice. Returns {bytes, afterFlush}
function taskCode(flush, exit) {
  const b = [0xf8, 0xfe, 0xec], ends = [];
  for (const [word, at, fn] of [[FIRST, WORDS, flush], [SECOND, WORDS + 4, exit]]) {
    b.push(0xfc, 0xcc, ...le(word), 0xfc, 0x81, ...le(at));
    b.push(0xdd, ...le(fn - (AT + b.length)), 0, 4);
    ends.push(b.length);
  }
  return { bytes: b, afterFlush: AT + ends[0] };
}

async function body() {
  const bad = [], skipped = [];
  let checks = 0;
  const ok = (cond, what) => { checks++; if (!cond) bad.push(what); };
  const { openSession } = await import('../host/session.mjs');
  const { formatCard } = await import('../host/card.mjs');
  const { cardImage } = await import('../src/lab/sdcard.mjs');
  const { SVC } = await import('../src/lab/kernel.mjs');
  const { K_CFLUSH } = await import('../src/lab/menu.mjs');
  const { runtime } = await import('../src/lab/hle.mjs');
  const { MODEL } = await import('../src/fw/model.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'om-emu-modcode-'));
  try {
    const { card } = await formatCard();
    fs.mkdirSync(path.join(tmp, 'mod/MADEUP/APPS'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'mod/MADEUP/APPS/CODE.BIN'), 'made up');
    const code = taskCode(runtime(K_CFLUSH), runtime(SVC.ext_tsk));
    const packet = [...le(0), ...le(0), ...le(AT), ...le(100), ...le(STACK_SIZE), ...le(STACK)];
    const run = async (modCode) => {
      const file = path.join(tmp, 'card.omsd');
      fs.writeFileSync(file, cardImage(card));
      const s = await openSession({ card: file, cardDir: [path.join(tmp, 'mod')], modCode });
      const word = (k) => s.step(`read:${h8(WORDS + 4 * k)}:4`).hex;
      const free = s.step(`read:${h8(AT)}:${STACK - AT + STACK_SIZE}`).hex;
      s.step(`write:${h8(AT)}=${hex(code.bytes)}`);
      s.step(`write:${h8(WORDS + 0x40)}=${hex(packet)}`);
      const made = s.step(`call:${h8(SVC.acre_tsk)}:a0=${h8(WORDS + 0x40)}`), id = parseInt(made.d0, 16);
      if (!made.ok || !(id > 0)) { s.close(); throw new Error(`acre_tsk: ${made.error ?? made.d0}`); }
      const act = s.step(`call:${h8(SVC.act_tsk)}:d0=${id}`), waited = act.ok ? s.step('wait:100') : act;
      const out = { free: /^0*$/.test(free ?? 'x'), id, waited, first: null, second: null, list: null };
      if (waited.ok) { out.first = word(0); out.second = word(1); out.list = s.step('expect:card:MADEUP/APPS/CODE.BIN'); }
      out.sum = s.close();
      return out;
    };
    const good = await run([`${h8(AT)}-${h8(AT + 0x100)}`]);
    ok(good.free && good.id > 0, `the RAM the test uses is free, the kernel made the task ${good.id}`);
    ok(good.waited.ok && good.first === hex(le(FIRST)) && good.second === hex(le(SECOND)), `the task ran to its end: ${good.first} ${good.second} ${good.waited.error ?? ''}`);
    ok(JSON.stringify(good.sum.mod_tasks) === JSON.stringify([h8(AT)]) && good.sum.stand_ins.includes('H-MODCODE') && !good.sum.patch_audit?.tasks?.length, `the summary lists it: ${JSON.stringify(good.sum.mod_tasks)}`);
    ok(good.list?.ok, `--card-dir's file is on the card: ${good.list?.error}`);
    const none = await run([]);
    ok(!none.waited.ok && new RegExp(`task entry .*not modelled`).test(none.waited.error ?? '') && !('mod_tasks' in none.sum), `control, no range: refused: ${none.waited.error?.slice(0, 200)}`);
    const short = await run([`${h8(AT)}-${h8(code.afterFlush)}`]);
    ok(!short.waited.ok && /K-CFLUSH/.test(short.waited.error ?? ''), `control, a range that ends before the flush's return: refused: ${short.waited.error?.slice(0, 200)}`);
    if (MODEL === 'E148') {
      const { loadNandBin } = await import('../checks/lib/env.mjs');
      const { STORAGE } = await import('../src/lab/storage.mjs');
      let nand = null;
      try { nand = await loadNandBin(); } catch (e) { skipped.push(['S-UPDNAND on E148', e.message]); }
      if (nand) {
        const a = nand.areas[1], at = a.load, past = nand.areas.at(-1).load + nand.areas.at(-1).size;
        const read = async (nandArg, op, flash) => {
          const s = await openSession({ nand: nandArg });
          const r = s.step(`call:${h8(STORAGE.nand.access)}:d0=512,d1=${op},a0=${h8(AT)},a1=${h8(flash)}`), got = r.ok ? s.step(`read:${h8(AT)}:512`).hex : null;
          s.close();
          return { ok: r.ok && parseInt(r.d0, 16) === 0, got, error: r.error ?? '', used: s.summary().stand_ins.includes('S-UPDNAND') };
        };
        for (const op of [0x100, 0x101, 0x102]) {
          const r = await read('bin', op, at);
          ok(r.ok && r.got === hex(nand.read(at, 512)) && r.used, `S-UPDNAND: operation 0x${op.toString(16)} at ${h8(at)}: ${r.error.slice(0, 200)} ${r.got?.slice(0, 32)}`);
        }
        // the read OMKit's debug and effects cores make: the firmware's own flash read (d0 length, d1 1, a0 flash, a1
        // memory, D: 0x60179b28) of the image engine's job 13 program, element 13 of the update block's program table
        const s = await openSession({ nand: 'bin' }), JOB13 = 0x44464400, LEN = 1536;
        const table = nand.read(0x44300020 + 13 * 16, 8), at13 = Buffer.from(table).readUInt32LE(0);
        const r13 = s.step(`call:0x60179b28:space=runtime,frame=0xf0/24,d0=${LEN},d1=1,a0=${h8(JOB13)},a1=${h8(AT)}`), got13 = r13.ok ? s.step(`read:${h8(AT)}:${LEN}`).hex : null;
        s.close();
        ok(at13 === JOB13 && r13.ok && got13 === hex(nand.read(JOB13, LEN)) && !/^(00|ff)*$/.test(got13), `S-UPDNAND: the firmware's flash read of job 13's program (the table's ${h8(at13)}): ${r13.error?.slice(0, 200)} ${got13?.slice(0, 32)}`);
        for (const [n, op, flash, what] of [['bin', 0, at, 'a write'], ['bin', 0x101, past, 'a read past the blocks'], ['extract', 0x101, at, "a read without nand 'bin'"]]) {
          const r = await read(n, op, flash);
          ok(!r.ok && /S-FSNAND: NAND access/.test(r.error) && !r.used, `S-UPDNAND, control, ${what}: refused: ${r.error.slice(0, 200)}`);
        }
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return { checks, bad, skipped };
}

export async function modCodeSession(models = BODIES) {
  const one = (model) => new Promise((resolve) => {
    const p = spawn(process.execPath, [SELF, '--body'], { env: { ...process.env, OM_EMU_MODEL: model }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (rc) => {
      const l = out.trim().split('\n').at(-1);
      try { const r = JSON.parse(l); r.skipped.forEach(([n, why]) => notRun(n, why)); resolve({ checks: r.checks, bad: r.bad.map((x) => `${model}: ${x}`) }); } catch { resolve({ checks: 1, bad: [`${model}: exit ${rc}: ${err.slice(-600)}`] }); }
    });
  });
  const r = await Promise.all(models.map(one));
  return { checks: r.reduce((n, x) => n + x.checks, 0), bad: r.flatMap((x) => x.bad) };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === '--body') console.log(JSON.stringify(await body()));
  else {
    const r = await modCodeSession();
    console.log(`code a mod keeps in RAM (H-MODCODE) on ${BODIES.join(' and ')}: ${r.checks - r.bad.length}/${r.checks}`);
    r.bad.forEach((x) => console.log('  ', x));
    process.exit(r.bad.length ? 1 : 0);
  }
}
