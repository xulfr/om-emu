#!/usr/bin/env node
// Builds the test card: lvcard.c and thunks.s into lvcard.json, {base, sources (sha256 of the two), code (hex)}. Needs a
// GCC for the MN10300 (`mn10300-elf-gcc`, or its path in $MN10300_GCC); made with 13.3.0. test/test_lvclip.mjs checks
// that the sources are those the code was built from.
//   node emu/test/fixtures/lvcard/build.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const DIR = path.dirname(new URL(import.meta.url).pathname), GCC = process.env.MN10300_GCC ?? 'mn10300-elf-gcc', BASE = 0x6345a000;
export const sources = () => createHash('sha256').update(fs.readFileSync(path.join(DIR, 'lvcard.c'))).update(fs.readFileSync(path.join(DIR, 'thunks.s'))).digest('hex');
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lvcard-'));
  try {
    const ld = path.join(tmp, 'l.ld'), elf = path.join(tmp, 'l.elf'), bin = path.join(tmp, 'l.bin');
    fs.writeFileSync(ld, `FW_MAP = 0x6006a145; FW_STATE = 0x6006a2ed; FW_RESTORE = 0x6006a2fd; FW_PUT = 0x606d9823; ENTRY(_entry) SECTIONS { . = ${BASE}; .text : { *(.entry) *(.text .text.*) *(.rodata .rodata.*) } /DISCARD/ : { *(.comment) *(.note*) *(.eh_frame*) } .bad : { *(.data .data.* .bss .bss.* COMMON) } ASSERT(SIZEOF(.bad) == 0, "no data") }`);
    execFileSync(GCC, ['-Os', '-ffreestanding', '-fno-builtin', '-nostdlib', '-nostartfiles', '-Wall', '-Wextra', '-Werror', path.join(DIR, 'thunks.s'), path.join(DIR, 'lvcard.c'), '-Wl,-T,' + ld, '-o', elf], { stdio: 'inherit' });
    execFileSync(GCC.replace(/gcc$/, 'objcopy'), ['-O', 'binary', elf, bin]);
    const code = fs.readFileSync(bin);
    fs.writeFileSync(path.join(DIR, 'lvcard.json'), JSON.stringify({ base: BASE, sources: sources(), code: code.toString('hex') }, null, 1) + '\n');
    console.log(`lvcard.json: ${code.length} bytes`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
