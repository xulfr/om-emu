#!/usr/bin/env python3
"""The image engine programs of a 1 x 1 and a 3 x 3 layer with 16-bit values, written with fenykl's assembler.

    PYTHONPATH=$OM_FENYKL/py python3 tools/nn/layers.py emu/host/nnprograms.json [--check]

$OM_FENYKL is a checkout of atx's fenykl (https://github.com/atx/fenykl, branch feat-dsp, MIT License, Copyright (c)
2026 Josef Gajdusek) at the commit PIN; nothing of it is copied here. Writes the programs' words, which emu/host/nn.mjs
runs; --check only says whether the file holds what this makes. docs/image-engine.md says what a layer computes and how
its values lie in memory.

One job works on one chunk of the planes and gives up to 64 output planes. In the lane memory an output vector starts as
the bias, or as what an earlier job left in the output (the parameter `acc`), and the terms are added one by one, each
rounded and saturated (KERNEL). NNP's terms are 8 input planes; NNC's are the 9 places of a 3 x 3 window on one input
plane, for which SHIFTS first writes the plane twice more, one pixel to the left and to the right."""
import argparse
import json
import subprocess
import sys
from pathlib import Path

from fenykl import dsp
from fenykl.dsp import (A, B, F0, F1, F2, F3, G, L0, L1, L2, L3, LOAD, NOP, O, OP, R, S0, S1, S2, S3, U, X0, X1, Label,
                        assemble, hand, li, to, wait)
from fenykl.dsp.asm import S2_HI, formula
from fenykl.dsp.fields import (STREAM_BLOCK, STREAM_CHANNEL_SHIFT, STREAM_LANE_MEMORY, STREAM_LOAD, STREAM_STORE,
                               VECTOR_BYTES)
from fenykl.dsp.semantics import LANE_COUNT

PIN = 'c67bb61191ed3dc5a821ecea20f31b4b96d5b90e'
PARAM, RESULT = 0x1000, 0x1f00            # where the parameters and the answer lie in the local memory
OUTPUTS, ROW = 64, 20                     # output planes a job at most; a plane's weights: 9 and the bias, 16 bits each
OUT = 0x300                               # the lane memory: the output vectors, 256 of them
PLANE = 96                                # NNP: vectors an input plane has there
SIDE = 256                                # NNC: vectors each of the plane and its two shifted copies has
WEIGHTS = 16                              # parameter words before the weights
MASKS = WEIGHTS + OUTPUTS * ROW // 4      # NNC: the word of the first row mask
ROW_MAX = 64                              # NNC: vectors a row at most
MAGIC = {'NNP': 0x4e4e5001, 'NNC': 0x4e4e4301}

ZERO, BASE = G[2], PARAM // 4             # G[2] stays 0: parameter word n is OP.ldw(ZERO, BASE + n)
ACC, NEXT = 13, 10                        # L0: the two running sums; the sums' start values of the next pass


class Block:
    """Words by time: parts put at one word are joined"""

    def __init__(self):
        self.words = {}

    def at(self, t, part):
        self.words[t] = self.words[t] | part if t in self.words else part

    def list(self, n):
        assert max(self.words) < n
        return [self.words.get(t, NOP) for t in range(n)]


def params(n, *dsts):
    """Loads parameter words n, n + 1, ... into the registers: a load's datum comes three words later"""
    b = Block()
    for i, regs in enumerate(dsts):
        b.at(i, OP.ldw(ZERO, BASE + n + i))
        for r in regs if isinstance(regs, tuple) else (regs,):
            b.at(i + 3, to(r, OP))
    return b.list(len(dsts) + 3)


def channel(number, vectors, lines):
    """Programs a stream channel: one row of 16-bit values between DRAM and the lane memory, its size in registers of B"""
    return hand(STREAM_BLOCK | number << STREAM_CHANNEL_SHIFT, STREAM_LANE_MEMORY, 0, LANE_COUNT, vectors, 0, 8, lines, 1)


def lane(vector):
    """(words, value): a lane memory offset to hand over, in bytes; one past li's 16 signed bits goes through B[20]"""
    at = vector * VECTOR_BYTES
    if at < 0x8000:
        return [], at
    return [li(G[31], at >> 1), OP.shl_imm(G[31], 1) | to(B[20], OP)], B[20]


def load(number, dram, vector):
    first, at = lane(vector)
    return [*first, *hand(number << STREAM_CHANNEL_SHIFT | STREAM_LOAD, dram, at)]


def store(number, vector, dram):
    first, at = lane(vector)
    return [*first, *hand(number << STREAM_CHANNEL_SHIFT | STREAM_STORE, at, dram)]


def frame(body):
    """Words 0..9 in the shape every program that ran on a camera has: a jump to word 10, in its slots the link to word 5,
    the halt there. The link is in G[30], not in the stock G[1], and no stack pointer is set, since nothing here uses one"""
    return [OP.jump(10, rr=R[4]) | X0.mov_imm_u(0x400) | X1.mov_imm(1) | to(A[0], X0) | to(B[0], X1),
            li(G[30], 5), NOP, NOP, NOP, OP.halt(), *[NOP] * 4,
            *body, OP.ret(G[30], rr=R[4]), *[NOP] * 4]


def kernel(terms, moves, length):
    """One pass: two output vectors, a term started every word. A term is a vector, terms[c] = (register of A, offset): its
    load at t, the product at t + 5, the rounding at t + 7, the sum at t + 9, so the two sums take turns. At most 16
    loads follow each other (the longest chain measured); the rest start after a gap. The loads of the next pass's
    start values go last. moves: {word: (G, A, step)}, the pointers' steps"""
    b, order = Block(), [(c, v) for c in range(len(terms)) for v in range(2)]
    starts = [i if i < 16 else i + 4 for i in range(len(order))]
    for i, (c, v) in enumerate(order):
        t, r, (base, k) = starts[i], i % 8, terms[c]
        b.at(t, X0.load(base, k=k + v))
        b.at(t + 4, to(L2[r], LOAD))
        b.at(t + 5, S2.mul_t(L2[r], F2[c]))
        b.at(t + 6, to(L1[r], S2) | to(L1[8 + r], S2_HI))
        b.at(t + 7, S1.frnd_t_ss(L1[8 + r], L1[r], F1[0]))
        b.at(t + 8, to(L0[r], S1))
        b.at(t + 9, S0.add_ss(L0[(NEXT if c == 0 else ACC) + v], L0[r]))
        b.at(t + 10, to(O[1 + v] if c == len(terms) - 1 else L0[ACC + v], S0))
        if c == len(terms) - 1:
            b.at(t + 11, X0.store(A[2], k=v - 2 & 0x7ff, o=O[1 + v]))   # A[2] has moved on by then
    again = max(starts[-1] + 1, 20)
    for v in range(2):
        b.at(again + v, X0.load(A[2], k=2 + v))
        b.at(again + v + 4, to(L0[NEXT + v], LOAD))
    for t, (g, a, step) in moves.items():
        b.at(t, OP.add_imm(g, step) | to(g, OP) | to(a, OP))
    b.at(length - 5, OP.loop(G[8], 'pass', rr=R[0]) | to(G[8], OP))
    words = b.list(length)
    return [Label('pass') | words[0], *words[1:]]


def outputs(nweights, bases, passes):
    """The loop over the output planes: the weights, the start values, the passes, the store.
    G[5] the plane's weights, G[6] planes left, G[7] passes - 1, G[4] acc; B[2] the plane's address, B[3] the step"""
    b = Block()
    for i in range(nweights + 1):
        b.at(i, OP.ldh(G[5], i if i < nweights else 9))
        b.at(i + 3, to(F2[i], OP) if i < nweights else to(F3[0], OP))
    b.at(nweights + 4, OP.add_imm(G[5], ROW) | to(G[5], OP))
    w = b.list(nweights + 5)
    w[0] = Label('plane') | w[0]
    w += [OP.bnz(G[4], 'continue', rr=R[0]), *[NOP] * 4,
          S3.bcast(F3[0]) | to(O[0], S3) | li(A[2], OUT), li(G[10], OUT), OP.mov(G[7]) | to(G[8], OP), NOP,
          Label('fill') | OP.loop(G[8], 'fill', rr=R[0]) | to(G[8], OP) | X0.store(A[2], k=0, o=O[0]),
          X0.store(A[2], k=1, o=O[0]), OP.add_imm(G[10], 2) | to(G[10], OP) | to(A[2], OP), NOP, NOP,
          OP.jump('start', rr=R[0]), *[NOP] * 4,
          Label('continue') | NOP, *load(1, B[2], OUT), wait(),
          Label('start') | li(G[10], OUT), li(A[2], OUT), *bases, OP.mov(G[7]) | to(G[8], OP),
          X0.load(A[2], k=0), X0.load(A[2], k=1), NOP, NOP, to(L0[NEXT], LOAD), to(L0[NEXT + 1], LOAD),
          *passes, *store(1, OUT, B[2]), wait(),
          X1.add(B[2], B[3]) | to(B[2], X1), OP.loop(G[6], 'plane', rr=R[0]) | to(G[6], OP), *[NOP] * 4]
    return w


def answer(name):
    """The answer: the program's magic and the output planes it made"""
    m = MAGIC[name]
    return [OP.ldw(ZERO, BASE), li(G[9], RESULT), li(G[10], m & 0xffff), to(G[3], OP), OP.orhi(G[10], m >> 16) | to(R[1], OP),
            OP.add_imm(G[3], 1) | to(R[2], OP), OP.stw(G[9], 0, rr=R[1]), OP.stw(G[9], 1, rr=R[2])]


# Parameters of both programs, in words: 0 output planes - 1; 1 vectors a plane; 2 the same in lines of 16 bytes;
# 3 passes - 1; 4 acc; 5 the shift; 6 the first output's address; 7 the step to the next output's
def common():
    return [li(ZERO, 0), li(G[5], PARAM + 4 * WEIGHTS), *params(0, G[6], B[4], B[5], G[7], G[4], F1[0], B[2], B[3]),
            *channel(1, B[4], B[5])]


def pointwise():
    """NNP. Words 8..15: the 8 input planes' addresses"""
    w = [*common(), *channel(0, B[4], B[5]), *params(8, *(B[6 + i] for i in range(8)))]
    for c in range(8):
        w += load(0, B[6 + c], c * PLANE)
    w += [wait() for _ in range(8)]
    moves = {16: (G[9], A[1], 2), 23: (G[10], A[2], 2)}
    passes = kernel([(A[1], c * PLANE) for c in range(8)], moves, 27)
    return frame(w + outputs(8, [li(G[9], 0), li(A[1], 0)], passes) + answer('NNP'))


def shifts():
    """The plane at vector 0 gets its margin cut (each vector's lanes kept by its row mask) and its two copies: SIDE holds
    x one pixel to the left, 2 SIDE one to the right. G[11] rows - 1, G[12] vectors a row - 1.
    A[5] / G[13] the vector, G[14] the mask. L3: 0 zero, 1 this vector, 2 the next. U: 0 the last lanes of the vector
    before, 1 the first lanes of the next"""
    head = Block()
    head.at(0, X0.load(A[5], k=0) | OP.ldw(G[15], 0))
    head.at(1, OP.mov(G[12]) | to(G[8], OP))
    head.at(2, OP.mov(G[15]) | to(G[14], OP))
    head.at(3, to(F0[0], OP) | S3.save_hi(L3[0]) | to(U[0], S3))
    head.at(4, to(L0[2], LOAD))
    head.at(5, S0.sel(L0[2], L0[15], F0[0]) | to(L3[1], S0))
    head = head.list(6)
    head[0] = Label('row') | head[0]
    b = Block()
    b.at(0, X0.load(A[5], k=1) | OP.ldw(G[14], 1))
    b.at(1, OP.add_imm(G[14], 4) | to(G[14], OP))
    b.at(3, to(F0[0], OP))
    b.at(4, to(L0[2], LOAD))
    b.at(5, S0.sel(L0[2], L0[15], F0[0]) | to(L3[2], S0))
    b.at(6, S3.save_lo(L3[2]) | to(U[1], S3))
    b.at(7, S3.shift(L3[1], U[0], idx=15) | to(O[0], S3))
    b.at(8, S3.shift(L3[1], U[1], idx=1) | to(O[1], S3) | X0.store(A[5], k=SIDE, o=O[0]))
    b.at(9, S3.mov_save_hi(L3[1]) | to(U[0], S3) | to(O[2], S3) | X0.store(A[5], k=2 * SIDE, o=O[1]))
    b.at(10, S3.mov(L3[2]) | to(L3[1], S3) | X0.store(A[5], k=0, o=O[2]) | OP.add_imm(G[13], 1) | to(G[13], OP) | to(A[5], OP))
    b.at(6, OP.loop(G[8], 'vector', rr=R[0]) | to(G[8], OP))
    inner = b.list(11)
    inner[0] = Label('vector') | inner[0]
    return [li(G[13], 0), li(A[5], 0), OP.li(PARAM + 4 * MASKS) | to(G[15], OP) | S3.mov_imm(0) | to(L3[0], S3) | to(L0[15], S3) | to(O[0], S3),
            X0.store(A[6], k=0, o=O[0]),      # the vector past the plane is read and masked: it gets a value all the same
            *head, *inner, OP.loop(G[11], 'row', rr=R[0]) | to(G[11], OP), *[NOP] * 4]


def window():
    """NNC. Words 8 the input's address, a row above the outputs' first; 9 its rows - 1 (the outputs' rows + 2); 10
    vectors a row - 1; 11 its vectors; 12 the same in lines; 13 vectors a row; 14 twice that. From MASKS a word for each
    vector of a row, bit k: lane k is the picture's; then one more word, 0"""
    w = [*common(), *params(8, B[6], G[11], G[12], (B[7], A[6]), B[8], G[16], G[17]), *channel(0, B[7], B[8]),
         *load(0, B[6], 0), wait(), *shifts()]
    rows = [(G[9], A[1]), (G[18], A[3]), (G[19], A[4])]
    terms = [(rows[dy][1], k) for dy in range(3) for k in (SIDE, 0, 2 * SIDE)]
    moves = {16: (*rows[0], 2), 17: (*rows[1], 2), 24: (*rows[2], 2), 25: (G[10], A[2], 2)}
    bases = [li(G[9], 0), li(A[1], 0), OP.mov(G[16]) | to(G[18], OP) | to(A[3], OP), OP.mov(G[17]) | to(G[19], OP) | to(A[4], OP)]
    return frame(w + outputs(9, bases, kernel(terms, moves, 33)) + answer('NNC'))


def programs():
    out = {}
    for name, bundles, nparam in (('NNP', pointwise(), MASKS), ('NNC', window(), MASKS + ROW_MAX + 1)):
        prog = assemble(bundles)
        out[name] = {'magic': MAGIC[name], 'param': {'at': PARAM, 'bytes': 4 * nparam}, 'result': {'at': RESULT, 'bytes': 8},
                     'words': [w.to_bytes().hex() for w in prog.words]}
    return out


def names():
    """What each instruction is called and computes, by unit and code, from fenykl's tables"""
    out = {}
    for unit, u in (('op', dsp.OP), ('s0', S0), ('s1', S1), ('s2', S2), ('s3', S3), ('x0', X0), ('x1', X1)):
        for code, name in sorted(u.names.items()):
            text = formula(unit, code)
            out[f'{unit}:{code}'] = [name, text if len(text) <= 90 else text[:87] + '...']
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    p.add_argument('file', type=Path)
    p.add_argument('--check', action='store_true', help='compare, write nothing')
    a = p.parse_args()
    src = Path(dsp.__file__).parent
    head = subprocess.run(['git', '-C', src, 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()
    if head != PIN:
        sys.exit(f'fenykl is at {head or "no commit"}, not at {PIN}')
    text = json.dumps({'assembler': f'fenykl {PIN[:7]} (https://github.com/atx/fenykl, branch feat-dsp, MIT)',
                       'made by': 'tools/nn/layers.py', 'programs': programs(), 'instructions': names()}, indent=1) + '\n'
    if a.check:
        same = a.file.read_text() == text
        print(f'{a.file}: {"as made here" if same else "NOT what tools/nn/layers.py makes"}')
        sys.exit(0 if same else 1)
    a.file.write_text(text)
    print({n: len(q['words']) for n, q in json.loads(text)['programs'].items()})


if __name__ == '__main__':
    main()
