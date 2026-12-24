// Which of the engine emulator's rules a run used, and how far each is known for the OM-5 Mark II.
//
// Every rule in src/dev/fenykl/ was measured, or inferred from measurements, on an E-M10 Mark II by atx's fenykl (MIT). A
// rule here is one instruction (its result and when it lands), one path from a result to a register file, one shape of
// a transfer, or one habit of the control flow. Its group is the first that fits:
//   confirmed  the OM-5 Mark II gave the emulator's exact result with it (nnconfirmed.json: none yet)
//   guessed    fenykl marks it inferred or a hypothesis: not even its own camera settled it
//   shipped    OMKit's Glow or Halation uses it too, and their programs ship for the OM-5 Mark II (nnused.json). They
//              run there, which says that the engine takes the instruction, not that its result is exactly this
//   measured   measured on the E-M10 Mark II only, assumed for the OM-5 Mark II
import fs from 'node:fs';
import { TABLES as T, V, X_RULES, LANE_RULES, S_RULES, OP_SEMANTICS, IDLE_OP, RULES, C, lookup } from '../src/dev/fenykl/core.mjs';

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
const NAMES = read('./nnprograms.json').instructions;
export const GROUPS = {
  confirmed: 'confirmed on the OM-5 Mark II',
  shipped: 'measured on the E-M10 Mark II; used by effects OMKit ships for the OM-5 Mark II (not a proof of exact results)',
  measured: 'measured on the E-M10 Mark II, assumed for the OM-5 Mark II',
  guessed: 'inferred or a guess, on any body',
};
const UNITS = ['s0', 's1', 's2', 's3', 'x0', 'x1'], IDLE = Object.fromEntries(UNITS.map((u) => [u, lookup(T.headIds[u]).idle]));

// the lowest tier of an instruction's rows in the tables
function headTier(unit, head) {
  if (unit === 'x0' || unit === 'x1') return Math.min(X_RULES[unit][head]?.conf ?? V, unit === 'x0' ? T.x0LaneMemory[head] ?? V : V, X_RULES[unit][head] ? V : T.transferHeads.includes(head) ? V : 0);
  const lane = LANE_RULES[unit][head], scalar = S_RULES[unit][head];
  if (!lane && !scalar) return 0;
  return Math.min(lane?.conf ?? V, scalar?.conf ?? V, lane?.value ? T.laneLag[unit][head]?.[1] ?? 0 : V);
}

// rulesOf(word) -> [[id, what, tier]]: the rules one program word uses
export function rulesOf(word) {
  const out = [], say = (id) => { const n = NAMES[id]; return n ? `${n[0]}: ${n[1]}` : 'no name'; };
  if (word.op !== IDLE_OP) out.push([`op:${word.op}`, say(`op:${word.op}`), OP_SEMANTICS[word.op]?.conf ?? T.ops[word.op].conf]);
  for (const u of UNITS) { const h = word.get(T.headIds[u]); if (h !== IDLE[u]) out.push([`${u}:${h}`, say(`${u}:${h}`), headTier(u, h)]); }
  const port = (file, source, tier) => out.push([`port:${file}<${source}`, `${file} takes ${source.split(',')[0]}`, tier]);
  for (const [files, sources] of [[T.prFiles, T.prSources], [T.pbFiles, T.pbSources]]) {
    for (const [e, file] of Object.entries(files)) { const v = word.get(e), s = v === lookup(e).idle ? null : sources[e][v]; if (s) port(file, s, V); }
  }
  for (const [e, file] of Object.entries(T.lanePortFile)) { const v = word.get(e), s = v === lookup(e).idle ? null : T.laneSources[e][v]; if (s) port(file, s[0], s[1]); }
  const o = word.get('f252_254');
  if (o !== lookup('f252_254').idle && T.storeSources[o]) port('O', ...T.storeSources[o]);
  if (word.get('f232_233') === 1) port('U', "the lanes S3's head saves", V);
  return out;
}

const SHAPE = (r) => `${r[0] === 1 ? 'the lane memory' : 'the local memory'}, ${{ 16: '8', 8: '16', 4: '32', 10: '12' }[r[5]] ?? `format ${r[5]}:`}-bit values, ${r[7] === 1 ? 'one row' : 'rows'}`;
const CONFIRMED = new Set(read('./nnconfirmed.json').rules), SHIPPED = new Set(read('./nnused.json').rules);

export class Rules {
  constructor() { this.all = new Map(); this.weakest = V; this.seen = new Map(); }
  put(id, what, tier) { const had = this.all.get(id); if (!had || tier < had.tier) this.all.set(id, { id, what, tier }); }
  // a run of a program: rawfx.mjs request()'s answer
  add(program, { order, commands, weakest }) {
    this.weakest = Math.min(this.weakest, weakest);
    let seen = this.seen.get(program);
    if (!seen) this.seen.set(program, seen = new Set());
    let last = -99, chain = [];
    order.forEach((i, t) => {
      const w = program.words[i], head = w.get(T.headIds.x0);
      if (!seen.has(i)) { seen.add(i); for (const r of rulesOf(w)) this.put(...r); }
      if (!T.x0LaneLoads.includes(head)) return;                // loads in flight together: as machine.mjs chained()
      chain = t - last < C.LANE_LOAD_LAG ? [...chain, t - last] : [];
      last = t;
      if (chain.length) this.put(`chain:${chain[0]}`, `lane loads in flight together, ${chain[0] === 1 ? 'one word' : `${chain[0]} words`} apart`, head === RULES.LOAD_CHAIN_HEAD && RULES.LOAD_CHAINS.some((c) => chain.length <= c.length && chain.every((g, k) => c[k] === g)) ? V : 1);
    });
    for (const { kind, regs } of commands) { const what = `${kind === 6 ? 'store from' : 'load into'} ${SHAPE(regs)}`; this.put(`stream:${kind}:${[0, 2, 5, 7].map((k) => (k === 7 ? Math.min(regs[k], 2) : regs[k])).join()}`, what, V); }
    this.put('flow:slots', `four words after a jump or a loop's end run before it`, V);
  }
  // {confirmed: [...], shipped, measured, guessed}: {id, what, tier, shipped} each
  groups() {
    const out = Object.fromEntries(Object.keys(GROUPS).map((k) => [k, []]));
    for (const r of [...this.all.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) out[CONFIRMED.has(r.id) ? 'confirmed' : r.tier < V ? 'guessed' : SHIPPED.has(r.id) ? 'shipped' : 'measured'].push({ ...r, shipped: SHIPPED.has(r.id) });
    return out;
  }
}
