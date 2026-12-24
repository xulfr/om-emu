// Image engine jobs run through the firmware's own code in a lab session, with the fenykl port as the engine
// (src/dev/fenykl/). Only bodies whose src/fw/models.mjs entry has `engine` (E137, E148). Addresses in the facts are
// notation (run time - 0x10021020), as lab.call and lab.hook take them; data addresses are run-time ones.
//
//   const s = await openSession({ model: 'E137', tokens: ['wait:100'] }); s.run();
//   const d = await DspJobs.open(s, { bin });       // bin: the body's .BIN bytes, for the job programs
//   d.put(0xae000000, bytes); const r = d.run(8, record); r.jobs[0].wrote ...
//
// run(job, record) writes the record (the job's request block, its callback and context words first) to DRAM and
// calls the job's wrapper with a0 = the record. The wrapper's submit is caught where it would post the packet to
// CPU 1 (engine.submit), and what the CPU 1 side does next is done here in its order (D: the DSP task's request
// path): a packet from engine.alloc holds the copied words (engine.words), the job, the two flag bytes; the slot's word
// (engine.slots) points at it; the start (engine.start) calls the job's setter, which programs the engine device, and
// its go starts the job on the port; status, then the finisher when status bit 0 is set, then the stop. The program
// load the wrapper calls (engine.load) returns at once: the programs are placed at their DRAM addresses when the
// session opens, as the boot loader would (the lab does not run that step).
import { addRegion, K_MMIO } from '../src/core/mem.mjs';
import { EngineSlots, ENGINE_BASE } from '../src/dev/fenykl/device.mjs';
import { dspPrograms } from '../src/fw/dspbank.mjs';

const LIMIT = 4000000, SHORT = 400000;

export class DspJobs {
  // session: an open lab session (host/session.mjs) of a body with engine facts; opts.bin (the .BIN, Uint8Array),
  // opts.strict, opts.limit, opts.trace, opts.log as EngineSlots takes them; opts.recordAt: where run() puts records
  static async open(session, opts = {}) {
    const { MODEL, MODEL_INFO } = await import('../src/fw/model.mjs');   // after the session fixed the lab's model
    const lab = session.player.session.lab, E = MODEL_INFO.engine;
    if (!E) throw new Error(`${MODEL}: no engine facts in src/fw/models.mjs`);
    if (!opts.bin) throw new Error('DspJobs.open: opts.bin (the .BIN) gives the job programs');
    return new DspJobs(lab, E, opts);
  }
  constructor(lab, E, opts) {
    this.lab = lab; this.E = E; this.recordAt = opts.recordAt ?? 0xaec00000;
    const sim = { read: (a, n) => lab.sim.read(a >>> 0, n), write: (a, b) => lab.sim.write(a >>> 0, b) };
    this.sim = sim;
    this.engine = new EngineSlots(sim, { strict: opts.strict, limit: opts.limit, trace: opts.trace, log: opts.log });
    const eng = this.engine;
    addRegion({ base: ENGINE_BASE, size: 0x2000000, kind: K_MMIO, name: 'fenykl.engine', dev: {
      read: (a, w) => eng.read(a >>> 0, w), write: (a, v, w, dbg) => { if (!dbg) eng.write(a >>> 0, v, w); } } });
    const progs = dspPrograms(opts.bin, E.bank, E.programs.length);
    progs.forEach((p, j) => { if (E.programs[j] !== null) sim.write(E.programs[j], p); });
    this.submitted = null;
    lab.hook(E.submit, (h, r) => {
      this.submitted = { job: r.d0 & 0xff, d1: r.d1 & 0xff, a1: r.a1 & 0xff, bytes: lab.sim.read(r.a0 >>> 0, 4 * E.words + 8) };
      h.finish(r, { d0: 0 });
    }, 'S-DSPJOB');
    lab.hook(E.load, (h, r) => h.finish(r, { d0: 0 }), 'S-DSPLOAD');
  }
  put(addr, bytes) { for (let o = 0; o < bytes.length; o += 0x100000) this.sim.write(addr + o, bytes.subarray(o, Math.min(bytes.length, o + 0x100000))); }
  get(addr, n) { const out = new Uint8Array(n); for (let o = 0; o < n; o += 0x100000) out.set(this.sim.read(addr + o, Math.min(0x100000, n - o)), o); return out; }
  // run(job, record) -> {job, status, submitted, jobs: the engine's records of this run}
  run(job, record, at = this.recordAt) {
    const { lab, E } = this, first = this.engine.jobs.length;
    if (!(job >= 0 && job < E.wrappers.length)) throw new RangeError(`job ${job}: the body has jobs 0..${E.wrappers.length - 1}`);
    if (E.wrappers[job] === null) throw new RangeError(`job ${job}: the body has no wrapper for it`);
    this.put(at, record);
    this.submitted = null;
    lab.call(E.wrappers[job], { a0: at }, null, null, LIMIT);
    if (!this.submitted) throw new Error(`job ${job}: the wrapper returned without a submit`);
    return this.serve(this.submitted, first);
  }
  // runProgram(image, words) -> as run: a program that is not the firmware's (an OMKD image, src/fw/omkd.mjs) with its
  // parameters, through the body's own start, status, finisher and stop as OMKit's service posts it: as the job whose
  // setter only returns (engine.free). S-DSPSETTER stands in for the setter OMKit puts there (its dspdrv.c): the
  // constants and parameters into the slot's window, the program's address into E+0x200010
  runProgram(image, words, at = 0xaed00000) {
    const { lab, E, engine } = this, first = engine.jobs.length, job = E.free;
    if (job === undefined) throw new RangeError('the body has no free job (engine.free)');
    if (4 * words.length !== image.param.bytes) throw new RangeError(`${image.name}: ${4 * words.length} bytes of parameters, it takes ${image.param.bytes}`);
    this.put(at, image.lines);
    this.own = () => {
      const cst = new DataView(image.constants.buffer, image.constants.byteOffset, image.constants.length);
      for (let o = 0; o < cst.byteLength; o += 4) engine.write(ENGINE_BASE + image.constAt + o, cst.getUint32(o, true), 4);
      words.forEach((w, i) => engine.write(ENGINE_BASE + image.param.at + 4 * i, w, 4));
      engine.write(ENGINE_BASE + 0x200010, at, 4);
    };
    if (!this.ownHook) {
      const setter = new DataView(this.sim.read(E.setters + 4 * job, 4).slice().buffer).getUint32(0, true);
      lab.hook(setter - 0x10021020, (h, r) => { this.own(); h.sim.set_registers({ ...r, pc: r.mdr, d0: 0, fault: 0 }); }, 'S-DSPSETTER');   // its retf: no frame, back to mdr
      this.ownHook = true;
    }
    const r = this.serve({ job, d1: 0, a1: 0, bytes: new Uint8Array(4 * E.words + 8) }, first);
    return { ...r, result: Array.from({ length: image.result.bytes / 4 }, (_, i) => engine.read(ENGINE_BASE + image.result.at + 4 * i, 4)) };
  }
  // the CPU 1 side of a submitted job, from its packet to the stop
  serve(sub, first) {
    const { lab, E } = this, job = sub.job;
    const flags = 4 * E.words, pkt = lab.call(E.alloc, { d0: flags + 8 }, null, null, SHORT).a0 >>> 0;
    const p = Uint8Array.from(sub.bytes);
    p[flags] = sub.job; p[flags + 1] = 0; p[flags + 2] = sub.d1; p[flags + 3] = sub.a1;
    this.sim.write(pkt, p);
    const slot = p[flags + 3] & 15, w = new Uint8Array(4); new DataView(w.buffer).setUint32(0, pkt, true);
    this.sim.write(this.E.slots + 4 * slot, w);
    lab.call(E.start, { a0: pkt + 8, d0: 0, d1: 1 }, null, null, LIMIT);
    const status = lab.call(E.status, { a0: pkt + 8 }, null, null, SHORT).d0 >>> 0;
    if (status & 1) lab.call(E.finisher, { a0: pkt + 8, d0: 0 }, null, null, SHORT);
    lab.call(E.stop, { a0: pkt + 8 }, null, null, SHORT);
    return { job, status, submitted: { job: sub.job, d1: sub.d1, a1: sub.a1 }, jobs: this.engine.jobs.slice(first) };
  }
}
