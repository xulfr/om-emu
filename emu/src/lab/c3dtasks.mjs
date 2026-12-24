// The camera's C3D drawing run natively (--c3d native): Color Creator's wheel and what a card program draws through the
// same tasks, in the place of S-C3D's own wheel (src/lab/c3d.mjs). The GUI's requests go to the firmware's own task,
// the renderers draw, and the library under them is S-C3DVG (src/lab/c3dvg.mjs; docs/hle-gaps/4.12.md 4.12.2).
// Everything is read from the body's image (src/fw/facts.mjs c3dTasks, vgLibrary, resReader).
//
//   H-C3DTASKS  what the boot does for the drawing and the lab, ending the init task, does not: USTART's five module inits
//               and its start of the four tasks after them (their places: c3dTasks and 4.12.2). "C3D" and
//               "C3D_EXE_BRIDGE" are CPU 0's static tasks. "C3D_EXE" and "C3D_UPDATE" are CPU 1's: CPU 1 does not run
//               here, so the lab makes the two on CPU 0 with their own entry, priority and stack, makes their two queues
//               there too (QUEUE_WORDS words each) and puts the queues' ids in the firmware's two id words. A send
//               reaches its queue by that word on the camera as well. What this cannot show: the two CPUs at work at
//               the same time, the time a request takes to cross, and CPU 1's own stack and memory limits
//   S-C3DGPU    the page of the GPU's clock and reset registers (c3dTasks' `gpu`) keeps what is written. The firmware
//               waits there only for a bit it has just set to read as set (4.12.2), so nothing else is needed (D)
//   S-C3DRES    the resource tables and the drawing's pictures, on a body whose tables H-RESINIT does not load: USTART's
//               resource loader natively at the bring-up, over the update's blocks as the camera's NAND holds them
//               (env.nand; the resource block's body from env.resBlock). A-C3DRES-1: the loader's reads outside the
//               update (the factory's sound area, and an area it replaces by a table of its own when the tag at its end
//               is missing) find erased NAND, so the sounds of type 2 have no table, as without this
import { MODEL_INFO, fact, refuseUnmapped } from '../fw/model.mjs';
import { STORAGE_E143 } from '../fw/facts-const.mjs';
import { c3dTasks, vgLibrary, resReader } from '../fw/facts.mjs';
import { withBody } from '../fw/nand.mjs';
import { loadAddress } from './resources.mjs';
import { K_CFLUSH } from './menu.mjs';
import { allowPage } from './shoe.mjs';
import { C3dVg } from './c3dvg.mjs';
import * as K from './kernel.mjs';
import { runtime, disasm, where, FirmwareError } from './hle.mjs';
import { pack } from '../util/bytes.mjs';
import { hex8 as h8 } from '../util/hex.mjs';

export class C3dTasksError extends FirmwareError {}

// the labels a session with --c3d native can report
export const C3D_NATIVE_LABELS = ['H-C3DTASKS', 'S-C3DGPU', 'S-C3DRES', 'S-C3DVG'];

const QUEUE_WORDS = 16;                                                      // the camera's are CPU 1's static queues; their length is ?
const CPU1_TASKS = ['C3D_EXE', 'C3D_UPDATE'], CPU0_TASKS = ['C3D', 'C3D_EXE_BRIDGE'];
const WAITING = 4, DORMANT = 0x10, INIT_LIMIT = 200000, LOADER_LIMIT = 2000000, READER_SPAN = 0x60;

export class C3dTasks {
  // session: the PlaySession, before its camera application starts
  constructor(session) {
    this.s = session; this.lab = session.lab;
    const image = this.lab.image;
    this.f = c3dTasks(image, K_CFLUSH);
    const lib = vgLibrary(image);
    if (!this.f || !lib) throw new C3dTasksError(`--c3d native: the image has no ${this.f ? 'OpenVG library' : 'C3D tasks'}`);
    this.vg = new C3dVg(this.lab, lib);
    this.tids = {};
    this.queues = [];                // the tasks' queues: S-MODACK and the synchronous sends' stand-ins leave them alone
    this.flushes = 0;
    this.res = null;                 // S-C3DRES: {tables: the loader's reads, reads, erased}
  }
  half(a) { const b = this.lab.sim.read(a, 2); return b[0] | b[1] << 8; }
  bring_up() {
    const { lab, f } = this, { sim } = lab, { tasks } = f;
    if (!MODEL_INFO.res_nand) this.resources();
    allowPage(sim, f.gpu, (what) => new C3dTasksError(`S-C3DGPU: ${what}`));
    // the drawing's own calls of the kernel's cache flush: the lab has no caches (K-CFLUSH, src/lab/menu.mjs)
    refuseUnmapped(K_CFLUSH, 'H-C3DTASKS');
    lab.wrap(K_CFLUSH, (prev) => (h, r) => {
      if (!f.flushes.includes(disasm(r.mdr))) return prev(h, r);
      this.flushes += 1;
      return h.finish(r);
    }, 'K-CFLUSH');
    this.vg.install();
    const packet = (...w) => lab.nk.packet(pack(`<${'I'.repeat(w.length)}`, ...w));
    const make = (name, ...w) => { const [id] = lab.nk.svc(name, { a0: packet(...w) }); if (!(id > 0)) throw new C3dTasksError(`H-C3DTASKS: ${name} = ${id}`); return id; };
    for (const n of CPU1_TASKS) sim.write(tasks[n].queue, pack('<H', make('acre_dtq', 0, QUEUE_WORDS, 0, 0)));
    this.queues = Object.values(tasks).map((t) => this.half(t.queue));
    for (const init of f.inits) lab.step(`H-C3DTASKS init ${h8(init)}`, () => lab.call(init, null, null, null, INIT_LIMIT));
    lab.lt.allow.add(f.helper);
    for (const n of CPU0_TASKS) {
      const { id, entry } = tasks[n];
      if (lab.nk.entry(id) !== entry || lab.nk.state(id) !== DORMANT) throw new C3dTasksError(`H-C3DTASKS: ${n}'s static task ${id} has entry ${h8(lab.nk.entry(id))} and state 0x${lab.nk.state(id).toString(16)}, want ${h8(entry)}, dormant`);
      this.start(n, id, entry);
    }
    for (const n of CPU1_TASKS) { const { entry, pri, stack } = tasks[n]; this.start(n, make('acre_tsk', 0, 0, runtime(entry), pri, stack, 0), entry); }
  }
  start(name, id, entry) {
    const { lab } = this;
    lab.lt.allow.add(entry);
    const [rc] = lab.nk.svc('act_tsk', { d0: id });
    if (rc !== K.E_OK) throw new C3dTasksError(`H-C3DTASKS: act_tsk(${id}) of ${name} = ${rc}`);
    this.s.settle(`H-C3DTASKS ${name}`);
    if (lab.nk.state(id) !== WAITING) throw new C3dTasksError(`H-C3DTASKS: ${name} (${id}) has state 0x${lab.nk.state(id).toString(16)} after its start, not waiting`);
    this.tids[name] = id;
  }
  // S-C3DRES
  resources() {
    const { lab } = this, { env } = this.s, { access } = fact('storage', STORAGE_E143).nand, load = loadAddress(env.resBlock);
    if (!env.nand) throw new C3dTasksError('S-C3DRES: --c3d native reads the drawing\'s pictures from the whole NAND: the host gives none (env.nand: the .BIN, checks/lib/env.mjs loadNandBin)');
    const { loader, read } = resReader(lab.image, load);
    const nand = withBody(env.nand, load, env.resBlock), res = this.res = { reads: 0, erased: [] };
    let loading = true;
    const layer = (prev) => (h, r) => {
      const at = r.a1 >>> 0, n = r.d0 >>> 0;
      const from = disasm(r.mdr) - read;
      if (!(from > 0 && from < READER_SPAN)) return prev(h, r);               // the resource API's reads only
      let b = n ? nand.read(at, n) : new Uint8Array(0);                       // the loader's read of an index that has no bytes
      if (!b) {
        if (!loading) return prev(h, r);
        b = new Uint8Array(n).fill(0xFF);                                     // A-C3DRES-1
        res.erased.push(`${n} bytes at ${h8(at)}`);
      }
      lab.sim.write(r.a0 >>> 0, b);
      res.reads += 1;
      return h.finish(r, { d0: 0 });
    };
    if (lab.hooks.has(runtime(access))) lab.wrap(access, layer, 'S-FSNAND, S-C3DRES');
    else lab.hook(access, layer((h, r) => { throw new C3dTasksError(`S-C3DRES: NAND access 0x${(r.d1 >>> 0).toString(16)} of ${r.d0 >>> 0} bytes at ${h8(r.a1)} from ${where(r.mdr)}: no layer below serves it`); }), 'S-C3DRES');
    lab.step(`S-C3DRES the resource loader ${h8(loader)}`, () => lab.call(loader, null, null, null, LOADER_LIMIT));
    loading = false;
    res.tables = res.reads;
  }
  // the labels this session has used, of C3D_NATIVE_LABELS
  get labels() { return C3D_NATIVE_LABELS.filter((x) => (x === 'S-C3DRES' ? this.res : x === 'S-C3DVG' ? this.vg.swaps : true)); }
  status() { return { tasks: this.tids, ...this.vg.stats(), flushes: this.flushes, ...(this.res && { resources: this.res }) }; }
}
