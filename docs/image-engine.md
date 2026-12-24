# The image engine and its jobs

The image engine is the camera's programmable DSP. The main CPU hands it jobs: a program of 320-bit microcode words
and a parameter window. The engine emulator in `emu/src/dev/fenykl/` runs those programs. It is a port of the
emulator in atx's [fenykl](https://github.com/atx/fenykl) (MIT), which decoded the microcode and
measured its timing on cameras. The rules, the datapath, the stream engine and the timing are his work. The port
follows his Python line for line and gives the same result and state on every call his own test suite makes
(`tools/fenykl/README.md`).

Two bodies are wired: the jobs of the E-M5 III (E137, 0 to 10) and of the OM-5 Mark II (E148, 0 to 18) run through the
firmware's own code (`emu/host/dspjob.mjs`). No lab session reaches a job by itself yet, because the paths that submit jobs
(focus stacking, Live Composite, High Res Shot, the hardware copy) are stood in or not run.

## How a job runs

| Step | E137 (notation) | What it does |
|---|---|---|
| wrapper | one per job, `0x502f72e1`..`0x502f75a3` | reloads the program if the reload mask asks, then calls the submit with the job's record |
| submit | `0x502f75cb` | copies 17 words of the record into a packet and posts it to CPU 1 (caught here as S-DSPJOB) |
| start | `0x502f8539` | calls the job's setter from the table at `0x61e92ff0` |
| setter | one per job | writes the program address to E+`0x200010`, the parameters into the window E+`0x0000`..`0x1fff`, and E+`0x800004` = 1 to go |
| status, finisher, stop | `0x502f8484`, `0x502f8468`, `0x502f8429` | read the slot, complete the job and clear the slot |

E is `0x9d000000` for slot 0 and `0x9e000000` for slot 1. The window is the engine's local memory. The programs
live in the `.BIN`'s block `0x106`, in a table of 16-byte entries {flash address, size, 0, 0} at `0x45b20020`
(`emu/src/fw/dspbank.mjs`). The boot loader copies them to DRAM, which the lab does not run, so `DspJobs.open` puts
each one at the address its setter writes.

```js
const s = await openSession({ model: 'E137', tokens: ['wait:100'] }); s.run();
const d = await DspJobs.open(s, { bin: fs.readFileSync('fw/old/OLY_E_137_1700_0000_0000.BIN') });
d.put(0xae000000, src);
const r = d.run(8, record);         // record: +8 source, +12 destination, +16 length
r.jobs[0];                          // stop, steps, us, wrote, unknownBytes, trace, refused
```

With `trace: true` each job's record names the first values the model could not work out, the word that wrote each
one and why.

## The E-M5 III's jobs on the emulator

| Job | Used by (caller) | Record | On the emulator |
|---|---|---|---|
| 0 | AF image processing | setter writes E+`0x400000`.. | its setter traps in the lab |
| 1 | two callers, frame and rectangle | | halts at once on its setter's window, timed |
| 2 | Live Composite, full-sensor combine | +8..+20 and +48..+60 buffer pairs, +28 mode, +64 aux | a full-size frame did not finish in 2 hours |
| 3 | focus stacking | 7 buffers, sizes at +36.. | stops: s0 head `0x4a` has no lane rule, and it stores through address registers set by an earlier job |
| 4 | focus stacking, motion-compensated warp | source, Y/Cb/Cr planes, vector field, sizes 4736 x 3616 to 4480 x 3360 | refused: the stream engine model loses its grammar on its transfers |
| 5 | focus stacking | 4 buffers, sizes at +24.. | runs, but its stores go to addresses an earlier job sets |
| 6 | focus stacking, merge | +8 a (and the output), +12 b, +16 weight c, +20 width, +22 height, +24 mode | **runs.** Mode 1 writes a + (b - a) · c / 128 per pixel, rounded, within 1, for c up to 128 |
| 7 | focus stacking, merge and final pass | 3 buffers, sizes and 2 parameters | reads local memory an earlier job leaves |
| 8 | the hardware copy (`CAvpiPcomMemToMemHwcpy`) | +8 source, +12 destination, +16 length | **runs.** Copies exactly, 128 KB per run |
| 9 | High Res Shot, 8-frame compose | | its setter stops on a command to CPU 2 |
| 10 | a still-path filter or resampler | +8 input, +12 output | halts, but s0 head `0x49` has no lane rule, so the output is unknown |

`emu/test/test_fenykl.mjs --jobs` checks jobs 8, 6 and 1, and holds the gaps of jobs 10 and 4 as they are, so a
model update shows up there. Jobs 3, 5 and 7 expect state from the job before them in the focus-stack order 4, 5,
3, 6, 7, so they can only run as a chain once job 4 does.

## The OM-5 Mark II's jobs

E148 has the E-M5 III's routines at other addresses (`engine` in `emu/src/fw/models.mjs`), a job record two words longer
(19) and 19 programs in the table at `0x44300020`. X, `emu/test/test_fenykl.mjs --jobs148`:

- Job 8 copies exactly and job 6's mode 1 blends within 1, both as on E137.
- Job 13 is free: its setter `0x5030c792` only returns. OMKit posts its own programs as this job, with its own setter.
  `DspJobs.runProgram` does the same with that setter stood in (S-DSPSETTER): two of OMKit's programs (FXC, FXK) go
  through the firmware's start, status and stop and give the same bytes and answers as `emu/host/rawfx.mjs` does alone.

The other jobs were only started on an almost empty record, which shows whether their program can run, not that it is
right: 1, 11, 14, 15, 17 and 18 halt, 10 leaves its output unknown (s0 head `0x49`, as on E137), it is not known whether
12 ends, and 16 is refused in the stream model. Jobs 0, 2 to 5, 7 and 9 were not run.

## OMKit's effects in RAW, off the camera

[OMKit](https://github.com/necrostaz/omkit) (Apache-2.0) makes Bloom (glow) and Halation in a copy of a still's RAW,
before the camera develops it, with its own programs on this engine. Caduceus's patched core adds Star Light and
clarity. `emu/host/rawfx.mjs` runs those same program files on the emulator, on a whole 20 MP RAW:

    node emu/bin/rawfx.mjs --omkit DIR --bloom 3 --out OUT        # OUT/before.png, OUT/after.png

It needs an OMKit checkout and a C compiler, and no camera firmware. `tools/rawfx/plan.c` is compiled against the
checkout's own headers and writes the requests a still makes, so the settings and numbers are that tree's. The still is
a drawn night scene, a JPEG (`--jpeg`) or a RAW (`--raw`). One effect takes one to three minutes on four cores.

What stands in for the camera:

- **The order of the stages** follows the phase in `fxraw.c` (D). The phase itself, its waits and its timing do not run;
  the way a program is started is checked apart, on E148 (above).
- **M0's right edge**, the CPU's one step between two requests, is done here as `m0_edge` does it (D).
- **H-RAWFX-BANDS**: a request over many rows or planes is cut into smaller requests over the worker threads. `--jobs 0`
  gives the engine the uncut requests; the result is the same.
- **H-RAWFX-DEV**: the pictures are a plain development (black, white balance, 2x2 cells, the sRGB curve) by
  `emu/host/rawpic.mjs`. Compare two of them with each other, not with a camera's JPEG.
- The lens effects (OMKit's phases `LENSK` and `LENSL`) are not planned.

A byte the model cannot work out stays marked as unknown, and `rawfx.mjs` refuses a result that holds one.

### The programs against their formulas

`emu/test/test_rawfx.mjs --programs` (`$OM_OMKIT`) runs the programs on small random planes against
`emu/refs/rawfx.mjs`, which is written from the headers' formulas. All of this is X on the emulator, not on a camera.

| Program | What it does | Against the formula |
|---|---|---|
| FXK | sums each colour's 4 pixels of a 4x4 cell | exact |
| FXG | gaussian, down then across | exact, each tap's product rounded half to even |
| FXO | adds taps at (y + dy, x ± d) | exact; see below for a largest d of 0 |
| FXU | adds a 4x bilinear enlargement times a gain | within 2 |
| FXM | copy = RAW + the enlargement of (M - M0) / 4 | exact; see below for M below M0 |
| FXN | Caduceus's twin of FXM (`tools/mixdark.py`): copy = RAW - the same enlargement | exact, to 0 at least |

FXC, FXD and FXP run in the whole chain, and the test does not hold them against a formula.

Two results matter to code that uses these programs:

- **FXO with a largest d of 0 puts its taps on columns x - 1 and x + 1, not on x.** Its loop over d (words 223 to 263)
  tests its count at the end, so it runs once for both sides whatever the count. fenykl's own Python gives the same.
  The first `omk_fxsx.h` asked for this in Star Light's vertical rays, which came out as two lines 32 pixels apart. A
  zero tap at d = 1 before the column's taps gives the one line, and Caduceus's patch 0056 does that.
- **FXM never makes a pixel darker.** It takes M - M0 with an unsigned subtraction that stops at 0 (S0 head `0x3e`,
  `sub_us`, measured by fenykl), so a cell where M is below M0 adds nothing. Clarity needs both directions: since patch
  0056 a second pass runs FXN over the copy, with M and M0 the other way round. `plan.c` plans it when the tree has FXN.

### Whole effects on a short still

`emu/test/test_rawfx.mjs --effects` (`$OM_OMKIT`) runs five effects on a still of the full width and 524 rows, with
lights at known places, and measures the change in the RAW. It takes about half a minute. `shortPlan` changes only the
words that count rows; its result was the full still's, byte for byte, for Star Light, clarity and halation together
(X, 2026-12-24; the scene is even below the cut).

| Effect | What the test holds |
|---|---|
| Star Light 3 | each of six rays, from a white and from a warm light: one line, its middle within 6 px of the light's, at most 16 px wider than the light, falling evenly, gone 232 px out, its colour the light's within 0.04 of the sum; a light below the threshold has none |
| Clarity 5 and -5 | a bright and a dark patch move apart, or together; the grey beside each moves the other way; an even grey stays; no rim round a lamp over 5 % of the grey |
| Glow 3 | nothing darker, falls away from the light, round, neutral within 15 % |
| Halation 3 | the same shape, red above green above blue, redder further out |

On a tree from before patch 0056 the test fails on the doubled ray, on the rays' colours and on clarity's missing
darkening, as it should.

**What this does not prove.** The limits are the look the tree's headers describe, on the emulator. No camera's picture
has been compared, and the instruction rules were measured on another body, not on the OM-5 Mark II. The next section is
the way to settle it.

### Against a photo

`emu/bin/photocompare.mjs` measures how close an effect is to the camera's. One RAW + JPEG press with the effect on is
enough, because OMKit never writes the .ORF's data (D, `fxraw.c`): the .ORF is the picture without the effect, the JPEG
the one with it. The emulator runs the effect on the .ORF, and its result is held against the JPEG.

    node emu/bin/photocompare.mjs --on P1.ORF,P1.JPG --off P2.ORF,P2.JPG --star 3 --omkit DIR --out OUT

**The smallest camera check:** on a tripod, a small bright lamp in front of a wall that falls from light into shadow, with a
few coloured things in view, so that every tone is there; RAW + JPEG at full size, a neutral picture mode, normal gradation, no film look and no grain; one press with the effect
off and one with it on. The press with it off also gives the noise. Star Light and halation can do without it, glow
cannot, since it reaches the whole picture.

It prints, over the cells of 8x8 pixels where the emulator expects an effect, in the JPEG's 0..255 codes:

| Number | Meaning |
|---|---|
| the camera's effect, the emulator's, their difference | rms sizes |
| noise and fit elsewhere | the same measure where no effect is expected; an effect under three times this is not judged |
| left out | cells whose tones the fitted picture hardly has, and cells near white, where the strength cannot be seen |
| strength | the camera's effect in units of the emulator's. It is in the JPEG's codes, not in light: 60 % of the light came out as 0.76 in the trial below |
| the shapes agree | 1 when the two have one shape, whatever their strength |
| accounts for | the part of the camera's effect that the emulator's takes away: 100 % is a perfect match |

- **H-PHOTODEV**: the camera's development is not modelled but fitted: the picture's place (shift, scale, distortion), a
  3x3 matrix that keeps white and a curve for each colour. Local steps such as noise reduction, sharpening and shading
  correction are not in it; they show up as noise. An effect that the development itself changes with the picture (an
  automatic gradation) would be counted as the effect's.
- **The balance's unit** (?): OMKit read on an OM-5 Mark II that the .ORF's tag equals the frame's balance in 128ths, and
  LibRaw takes 256ths. A balance that makes no sense in 128ths is refused; `--wb` gives it.
- **The .ORF's compression** is read by its published rule. LibRaw 0.20.2's routine gives the same values on a strip made
  here. No OM-5 Mark II file has been tried (?).
- The comparison itself is checked on a camera made in the test: it finds the strength it was given, half of it, a wider
  ray, a ray in another place and a missing effect. A trial at full size (X, 2026-12-24) used a drawn scene, a made-up
  matrix, curve and noise, and JPEGs written by Pillow: with Star Light at the emulator's own strength the emulator
  accounted for 99.3 % of it with two presses and 97.5 % with one. That shows the measuring works, and nothing about a
  camera.
