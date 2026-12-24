#!/usr/bin/env node
// Which engine rules OMKit's Glow and Halation use, for emu/host/nnrules.mjs: their programs run on a short still, and
// the rules of the words that ran are written down. Needs an OMKit checkout and a C compiler.
//   node tools/nn/used.mjs OMKIT [--check]
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { planOf, runPlan, shortPlan, programsOf } from '../../emu/host/rawfx.mjs';
import { rawOf, nightLight } from '../../emu/host/rawpic.mjs';
import { Rules } from '../../emu/host/nnrules.mjs';

const [omkit, flag] = process.argv.slice(2), file = new URL('../../emu/host/nnused.json', import.meta.url);
if (!omkit) { console.error('usage: node tools/nn/used.mjs OMKIT [--check]'); process.exit(2); }
const plan = shortPlan(planOf({ omkit, bloom: 3, halation: 3, wb: [256, 220] }), 32), rules = new Rules(), images = programsOf(omkit), ran = new Set();
await runPlan(plan, rawOf(nightLight, { wb: [256, 220], rows: plan.rows }), { omkit, jobs: 0, done: (s, rs) => { ran.add(s.prog); for (const r of rs) rules.add(images[s.prog].program, r); } });
const commit = execFileSync('git', ['-C', omkit, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
const text = `${JSON.stringify({ about: `The engine rules that the programs of OMKit's Glow and Halation use (${[...ran].sort().join(', ')}; https://github.com/necrostaz/omkit at ${commit}), written by tools/nn/used.mjs`, rules: [...rules.all.keys()].sort() }, null, 1)}\n`;
if (flag === '--check') { const same = fs.readFileSync(file, 'utf8') === text; console.log(same ? 'nnused.json: as made here' : 'nnused.json differs'); process.exit(same ? 0 : 1); }
fs.writeFileSync(file, text);
console.log(`${rules.all.size} rules, programs ${[...ran].sort().join(', ')}`);
