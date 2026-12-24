// OMKit's effects in RAW (Bloom, Halation, Star Light, clarity) on the image engine's emulator (src/dev/fenykl/): the
// requests a still makes, run one by one on memory that holds the still's RAW, as the camera's engine is given them.
//
// The requests come from the OMKit tree's own headers (tools/rawfx/plan.c, compiled here with the host's C compiler
// against that tree) and the programs from its resources/dsp. So the programs and their numbers are the ones the card
// carries; what this file adds is memory, the CPU's one step between the requests (M0's right edge, fxraw.c m0_edge)
// and the check of each answer that fxraw.c run_req makes. No camera firmware is read.
//
//   const plan = planOf({ omkit, bloom: 3, halation: 0, star: 0, clarity: 0, wb: [256, 220] });
//   const r = await runPlan(plan, raw, { omkit, jobs: 4 });    // r.copy: the RAW with the effects, r.requests, r.unknown
//
// A request that works in bands of rows (FXC, FXK, FXM) is cut into smaller bands over the worker threads, and one that
// works on planes (FXG, FXU) into one request a plane: each part is a request the program takes as it is, and the parts
// write different bytes (H-RAWFX-BANDS; `jobs: 0` runs the camera's requests uncut, one after another). A byte the model
// could not work out stays unknown: it is carried in a second map. Bytes left unknown in the copy are for the caller to
// see (r.unknown).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Bytes, PAGE, V } from '../src/dev/fenykl/core.mjs';
import { Boot } from '../src/dev/fenykl/emu.mjs';
import { omkdImage } from '../src/fw/omkd.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname), PLAN_C = path.resolve(HERE, '../../tools/rawfx/plan.c');
const RAW_AT = 0xa1000000, LEASE_AT = 0xa4000000, STEPS = 20000000, BAND = 24;
export const RAW = { pitch: 8384, width: 5240, rows: 3912, x: 12, y: 12, w: 5184, h: 3888, white: 4095 };
export const PROGRAMS = ['FXC', 'FXK', 'FXM', 'FXD', 'FXG', 'FXU', 'FXP', 'FXO', 'FXN'];

export class RawFxError extends Error { constructor(why) { super(why); this.name = 'RawFxError'; } }

// ---- The plan ----

// planOf(opts): the requests of a still. wb: R and B gains in Q7 (128 = 1); black: the planes' R, Gr, Gb, B in quarters
// of a code
export function planOf({ omkit, bloom = 0, halation = 0, star = 0, clarity = 0, wb = [128, 128], mono = false, black = [1024, 1024, 1024, 1024], cc = process.env.CC || 'cc' }) {
  const inc = ['src/core/include', 'src/sdk/include', 'src/platform/om5m2/fw1100'].map((d) => path.join(omkit, d));
  for (const d of inc) if (!fs.existsSync(d)) throw new RawFxError(`${omkit}: no OMKit tree there (${d} is missing)`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rawfx-')), exe = path.join(dir, 'plan');
  const extra = fs.existsSync(path.join(inc[0], 'omk_fxsx.h')) ? ['-DRAWFX_EXTRA'] : [];
  try {
    const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { throw new RawFxError(`${path.basename(cmd)}: ${(e.stderr || e.message).trim()}`); } };
    run(cc, ['-O1', ...extra, ...inc.map((d) => `-I${d}`), '-o', exe, PLAN_C]);
    return readPlan(run(exe, [bloom, halation, star, clarity, ...wb, mono ? 1 : 0, ...black, RAW.white, RAW_AT.toString(16), LEASE_AT.toString(16)].map(String)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
export function readPlan(text) {
  const plan = { areas: {}, steps: [] };
  for (const line of text.trim().split('\n')) {
    const [kind, ...f] = line.split(' '), hex = (s) => parseInt(s, 16) >>> 0;
    if (kind === 'geom') plan.geom = f.map(Number);
    else if (kind === 'area') plan.areas[f[0]] = { at: hex(f[1]), bytes: hex(f[2]) };
    else if (kind === 'edge') { const [at, stride, pitch, rows] = f.map(hex); plan.steps.push({ edge: true, stage: 'cells', at, stride, pitch, rows }); }
    else if (kind === 'req') plan.steps.push({ stage: f[0], prog: f[1], rows: Number(f[2]), words: f.slice(3).map(hex) });
    else throw new RawFxError(`the plan's line ${JSON.stringify(line)}`);
  }
  const g = plan.geom;
  if (!g || g[0] !== RAW.pitch || g[2] !== RAW.rows) throw new RawFxError(`the plan's geometry ${g}: not the RAW's`);
  return plan;
}

// shortPlan(plan, d): the same requests for a still of the camera's width and fewer rows, d rows of the grid D (16 pixels
// each; a multiple of 16, so that the grids of 4 and 16 rows of D divide): each program is told its rows, and only those
// words change (omk_fxbh.h, omk_fxsx.h, fxraw.c st_*). The still's last row is then its lower edge, where the gaussians
// take the last row again as they do at the camera's own edge. For tests: a 20 MP still takes minutes.
const GRID = { 2624: 4, 768: 1, 192: 1 / 4, 64: 1 / 16 };       // a plane's pitch -> its rows a row of D
export function shortPlan(plan, d) {
  if (!Number.isInteger(d) || d < 16 || d > 240 || d % 16) throw new RawFxError(`a still of ${d} rows of D: a multiple of 16, 16..240`);
  const rowsOf = (pitch) => { if (!GRID[pitch]) throw new RawFxError(`a plane of pitch ${pitch}: not one of the grids'`); return GRID[pitch] * d; };
  const cells = 4 * d, copyRow = (n) => (n === 244 ? d + 1 : n === 243 ? d : null), steps = [];
  for (const s of plan.steps) {
    if (s.edge) { steps.push({ ...s, rows: cells }); continue; }
    const w = s.words.slice();
    let rows = s.rows;
    if (s.prog === 'FXC') { if (steps.some((x) => x.prog === 'FXC')) continue; }          // the rows above the area; not those below
    else if (s.prog === 'FXK' || s.prog === 'FXM' || s.prog === 'FXN') {
      if (steps.some((x) => x.prog === s.prog)) continue;                               // the first band holds them all
      if (rows < cells) throw new RawFxError(`${s.prog}: a band of ${rows} rows, ${cells} asked`);
      rows = cells; w[s.prog === 'FXK' ? 4 : 9] = cells - 1;
      if (s.prog !== 'FXK') w[8] = cells;
    } else if (s.prog === 'FXD') { const out = rowsOf(w[10]); w[5] = (out - 1) * 4 * w[4]; w[11] = w[10] === 768 ? out + 1 : out; }
    else if (s.prog === 'FXG') w[5] = rowsOf(w[4]);
    else if (s.prog === 'FXU') { w[5] = rowsOf(w[2]); w[3] = (w[5] - 1) * w[2]; }
    else if (s.prog === 'FXP' || s.prog === 'FXO') {
      const at = s.prog === 'FXP' ? 1 : 2, n = copyRow(w[at]);
      if (n === null) throw new RawFxError(`${s.prog}: ${w[at]} rows, not D's`);
      w[at] = n;
    } else throw new RawFxError(`${s.prog}: its rows are not known here`);
    steps.push({ ...s, rows, words: w.map((x) => x >>> 0) });
  }
  return { ...plan, steps, rows: RAW.y + 16 * d };
}

// ---- Memory: the still's part of the camera's DRAM, and which of its bytes are not known ----

export class Memory {
  // spans: [[bus address, bytes], ...]; share: another Memory's `share`
  constructor(spans, share = null) {
    this.spans = share?.spans ?? spans.map(([at, n]) => ({ at, n, data: new SharedArrayBuffer(n), unknown: new SharedArrayBuffer(n) }));
    this.share = { spans: this.spans };
    this.view = this.spans.map((s) => ({ at: s.at, end: s.at + s.n, data: new Uint8Array(s.data), unknown: new Uint8Array(s.unknown) }));
  }
  span(at, n) {
    const s = this.view.find((v) => at >= v.at && at + n <= v.end);
    if (!s) throw new RawFxError(`0x${at.toString(16)}+${n}: outside the still's memory`);
    return s;
  }
  data(at, n) { const s = this.span(at, n); return s.data.subarray(at - s.at, at - s.at + n); }
  unknown(at, n) { const s = this.span(at, n); return s.unknown.subarray(at - s.at, at - s.at + n); }
  put(at, b) { this.data(at, b.length).set(b); this.unknown(at, b.length).fill(0); }
}

// a page of the port's DRAM (alias of 1 GiB, dramAlias) as a bus address of the uncached view
const bus = (p) => (p + 0x80000000) >>> 0;

// request(image, words, mem) -> {result, stop, steps, us, untimed, lapses, wrote, unknown, weakest, words, commands}: one
// request on the engine, its known and unknown writes put into mem. weakest: the lowest tier (core.mjs H, I, V) of a
// byte it wrote; order: the program's words as they ran; commands: the stream engine's
export function request(image, words, mem) {
  if (4 * words.length !== image.param.bytes) throw new RawFxError(`${image.name}: ${4 * words.length} bytes of parameters, it takes ${image.param.bytes}`);
  const par = new Uint8Array(image.param.bytes), dv = new DataView(par.buffer);
  words.forEach((w, i) => dv.setUint32(4 * i, w, true));
  const boot = new Boot(), src = boot.source('memory', 'the memory at the request'), hole = boot.source('unknown', 'left unknown by an earlier request');
  const dram = boot.dram, page = dram._page.bind(dram);
  dram._page = (number) => {                       // a page first touched is read from the still's memory
    const fresh = !dram.pages.has(number), p = page(number);
    if (fresh) {
      const at = bus(number * PAGE), v = mem.view.find((s) => at < s.end && at + PAGE > s.at);
      if (!v) return p;                            // outside: unwritten, so unknown to the program
      const a = Math.max(at, v.at), z = Math.min(at + PAGE, v.end), b = Bytes.of(v.data.subarray(a - v.at, z - v.at), src, V), u = v.unknown.subarray(a - v.at, z - v.at);
      for (let i = 0; i < u.length; i++) if (u[i]) { b.known[i] = 0; b.src[i] = hole; }
      p.write(number * PAGE + a - at, b);
    }
    return p;
  };
  const req = [[image.param.at, par]];
  if (image.constants.length) req.push([image.constAt, image.constants]);
  const r = boot.run(image.program, { request: req, strict: true, limit: STEPS });
  let wrote = 0, unknown = 0, weakest = V;
  for (const [number, p] of dram.pages) {
    const b = p.bytes, at = bus(number * PAGE);
    let v = null;
    for (let i = 0; i < PAGE; i++) {
      const s = b.src[i];
      if (s === src || s === hole || s === dram.unwritten) continue;
      if (!v || at + i >= v.end) { v = mem.view.find((x) => at + i >= x.at && at + i < x.end); if (!v) throw new RawFxError(`${image.name}: wrote 0x${(at + i).toString(16)}, outside the still's memory`); }
      const o = at + i - v.at;
      v.data[o] = b.data[i]; v.unknown[o] = b.known[i] ? 0 : 1;
      if (b.known[i]) { wrote++; if (b.taint[i] < weakest) weakest = b.taint[i]; } else unknown++;
    }
  }
  return { result: Array.from({ length: image.result.bytes / 4 }, (_, i) => boot.u32(image.result.at + 4 * i)), stop: r.flow.stop, steps: r.flow.steps.length, us: r.estimate.us, untimed: r.estimate.unknown || null, lapses: r.lapses, wrote, unknown,
    weakest, order: Uint16Array.from(r.flow.steps, (s) => s.index), commands: r.machine.stream.events.filter((e) => e.kind !== null).map((e) => ({ kind: e.kind, regs: e.regs })) };
}

// The images of a tree, by name
export function programsOf(omkit) {
  const out = {};
  for (const n of PROGRAMS) {
    const f = path.join(omkit, 'resources/dsp', `${n}.DSP`);
    if (fs.existsSync(f)) { out[n] = omkdImage(new Uint8Array(fs.readFileSync(f))); if (out[n].name !== n) throw new RawFxError(`${f}: its head names it ${out[n].name}`); }
  }
  return out;
}

// ---- The run ----

// a request's parts, [words, rows] each: FXG and FXU one plane each, the others' bands of `per` rows of cells, by the row
// counts their parameters hold (plan.c, fxraw.c st_copy, st_cells, st_mix); per 0: the request as it is
export function bands({ prog, words, rows }, per) {
  if (per && prog === 'FXG' && words[3] > 1) return words.slice(0, words[3]).map((p) => [[p, 0, 0, 1, ...words.slice(4)], rows]);
  if (per && prog === 'FXU' && words[0] > 1) {
    return Array.from({ length: words[0] }, (_, i) => [[1, ...words.slice(1, 12), ...words.slice(12 + 4 * i, 16 + 4 * i), ...new Array(12).fill(0), words[28]], rows]);
  }
  const row = { FXC: 1, FXK: 4, FXM: 4, FXN: 4 }[prog], step = per * (prog === 'FXC' ? 4 : 1), out = [];
  if (!row || !per || rows <= step) return [[words, rows]];
  for (let a = 0; a < rows; a += step) {
    const n = Math.min(step, rows - a), w = words.slice();
    if (prog === 'FXC') { w[0] += a * w[2]; w[1] += a * w[2]; w[3] = n - 1; }
    else if (prog === 'FXK') { w[0] += a * row * RAW.pitch; w[1] += a * w[2]; w[4] = n - 1; }
    else { w[0] += a * row * w[2]; w[1] += a * row * w[2]; w[7] += a; w[9] = n - 1; }
    out.push([w.map((x) => x >>> 0), n]);
  }
  return out;
}
// what fxraw.c's run_req asks of an answer: the halt, the program's magic, and its rows where the request has them
const MAGIC = { FXC: 0x46584301, FXK: 0x46584b01, FXM: 0x46584d01, FXD: 0x46584401, FXG: 0x46584701, FXU: 0x46585501, FXP: 0x46585001, FXO: 0x46584f01, FXN: 0x46584d01 };
function answer(prog, r, rows) {
  if (r.stop !== 'halt') return `stopped: ${r.stop}`;
  if (r.lapses.length) return `not covered by the model: ${r.lapses[0]}`;
  if (r.result[0] !== MAGIC[prog]) return `its answer ${r.result[0] === null ? 'is unknown' : `0x${r.result[0].toString(16)}`}, not 0x${MAGIC[prog].toString(16)}`;
  if (rows && r.result[1] !== rows) return `${r.result[1]} rows done of ${rows}`;
  return null;
}
// M0's cells past FXK's read (163 vectors of 32 pixels): each row's last cell read again (fxraw.c m0_edge)
function edge(mem, { at, stride, pitch, rows }) {
  const read = (163 * 32) / 4, cells = pitch / 2;
  for (let k = 0; k < 4; k++) for (let y = 0; y < rows; y++) {
    const a = at + k * stride + y * pitch, d = mem.data(a, pitch), u = mem.unknown(a, pitch), o = 2 * (read - 1);
    for (let c = read; c < cells; c++) { d[2 * c] = d[o]; d[2 * c + 1] = d[o + 1]; u[2 * c] = u[o]; u[2 * c + 1] = u[o + 1]; }
  }
}

export async function runPlan(plan, raw, { omkit, jobs = Math.max(1, os.availableParallelism() - 1), log = () => {}, done = () => {} }) {
  const height = plan.rows ?? RAW.rows;            // (shortPlan)
  if (raw.length !== RAW.pitch * height) throw new RawFxError(`a RAW of ${raw.length} bytes, not ${RAW.pitch * height} (${RAW.width} pixels a row, ${height} rows, 10 pixels to 16 bytes)`);
  const images = programsOf(omkit), lease = plan.areas.lease;
  for (const s of plan.steps) if (s.prog && !images[s.prog]) throw new RawFxError(`${s.prog}.DSP is not in ${omkit}/resources/dsp`);
  const mem = new Memory([[RAW_AT, raw.length], [lease.at, lease.bytes]]);
  mem.put(RAW_AT, raw);
  mem.unknown(lease.at, lease.bytes).fill(1);      // a leased block holds what the last user left
  const pool = jobs > 0 ? new Pool(jobs, { omkit, share: mem.share }) : null, requests = [];
  try {
    for (const s of plan.steps) {
      if (s.edge) { edge(mem, s); continue; }
      const t = performance.now(), parts = bands(s, pool ? BAND : 0);
      const rs = pool ? await Promise.all(parts.map(([words]) => pool.run({ prog: s.prog, words }))) : parts.map(([words]) => request(images[s.prog], words, mem));
      rs.forEach((r, i) => { const why = answer(s.prog, r, parts[i][1]); if (why) throw new RawFxError(`${s.stage}: ${s.prog}: ${why}`); });
      done(s, rs);
      const sum = (k) => rs.reduce((a, r) => a + r[k], 0);
      requests.push({ stage: s.stage, prog: s.prog, bands: parts.length, steps: sum('steps'), wrote: sum('wrote'), unknown: sum('unknown'), us: parts.length === 1 ? rs[0].us : null, ms: Math.round(performance.now() - t) });
      const q = requests.at(-1);
      log(`${q.stage} ${q.prog}: ${q.steps} words run, ${q.wrote} bytes written${q.unknown ? `, ${q.unknown} not known` : ''}, ${q.ms} ms`);
    }
  } finally { await pool?.close(); }
  const { at } = plan.areas.copy, bytes = RAW.pitch * height;
  if (bytes > plan.areas.copy.bytes) throw new RawFxError(`the copy holds ${plan.areas.copy.bytes} bytes, not ${bytes}`);
  return { copy: Uint8Array.from(mem.data(at, bytes)), unknown: mem.unknown(at, bytes).reduce((a, x) => a + x, 0), requests, mem };
}

class Pool {
  constructor(n, data) {
    this.idle = []; this.waiting = []; this.all = [];
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL(import.meta.url), { workerData: { rawfx: data } });
      w.on('message', (m) => { const j = w.job; w.job = null; this.next(w); if (m.error) j.no(new RawFxError(m.error)); else j.yes(m); });
      w.on('error', (e) => { const j = w.job; w.job = null; j?.no(e); });
      this.all.push(w); this.idle.push(w);
    }
  }
  next(w) { const j = this.waiting.shift(); if (j) this.give(w, j); else this.idle.push(w); }
  give(w, j) { w.job = j; w.postMessage(j.task); }
  run(task) { return new Promise((yes, no) => { const j = { task, yes, no }, w = this.idle.pop(); if (w) this.give(w, j); else this.waiting.push(j); }); }
  close() { return Promise.all(this.all.map((w) => w.terminate())); }
}
if (!isMainThread && workerData?.rawfx) {
  const { omkit, share } = workerData.rawfx, images = programsOf(omkit), mem = new Memory([], share);
  parentPort.on('message', ({ prog, words }) => {
    try { parentPort.postMessage(request(images[prog], words, mem)); } catch (e) { parentPort.postMessage({ error: `${prog}: ${e.name}: ${e.message}` }); }
  });
}
