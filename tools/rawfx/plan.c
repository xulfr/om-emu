/* The requests that OMKit's effects in RAW (Bloom, Halation, Star Light, clarity) make to the image engine for one
 * still, written as text for emu/host/rawfx.mjs. The numbers all come from the headers of the OMKit tree this file is
 * compiled against (src/core/include: omk_fx.h, omk_fxbh.h, omk_fxh2.h and, in Caduceus's core, omk_fxsx.h; and the
 * phase's omk fxraw.h), so a change of a tree's settings or formulas is seen here with no change of this file. Only the
 * order of the stages is written here, after the step R of src/platform/om5m2/fw1100/fxraw.c (st_cells, st_edge,
 * st_h2src, st_layer, st_h2add, st_mix). The lens (LENSK, LENSL) is not planned.
 *
 *   plan BLOOM HALATION STAR CLARITY WB_R WB_B MONO BLACK_R BLACK_GR BLACK_GB BLACK_B WHITE SRC LEASE
 *
 * BLOOM, HALATION, STAR 0..5; CLARITY -5..5; WB in Q7; the blacks in quarters of a code; SRC the RAW's bus address,
 * LEASE the working memory's. Lines out: `area NAME ADDRESS BYTES`, `geom ...`, `edge M0 STRIDE PITCH ROWS`, and per
 * request `req STAGE PROGRAM ROWS WORD...` (ROWS the answer's second word, 0 - not checked). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "omk_types.h"
#include "omk_fx.h"
#include "omk_fxbh.h"
#include "omk_fxh2.h"
#include "omk_fxset.h"
#ifdef RAWFX_EXTRA
#include "omk_fxsx.h"
#endif
#include "fxraw.h"

static void req(const char *stage, const char *prog, u32 rows, const u32 *w, u32 words)
{
    u32 i;

    printf("req %s %s %u", stage, prog, rows);
    for (i = 0; i < words; i++)
        printf(" %x", w[i]);
    printf("\n");
}

static void layer(const char *stage, const fxbh_reqs *q)
{
    static const char *const name[4] = {"FXD", "FXG", "FXU", "FXP"};
    u32 i;

    for (i = 0; i < q->n; i++)
        req(stage, name[q->prog[i]], 0, q->w[i], q->bytes[i] / 4u);
}

static void check(const char *what, int rc)
{
    if (rc) {
        fprintf(stderr, "plan: %s refused: %d (%s)\n", what, rc, fxh2_why(rc));
        exit(2);
    }
}

#ifdef RAWFX_EXTRA
static void extra(const char *stage, const fxsx_reqs *q)
{
    static const char *const name[4] = {"FXD", "FXG", "FXU", "FXP"};
    u32 i, b[FXSX_FXO_WORDS];

    for (i = 0; i < q->n; i++)
        if (q->prog[i] == FXSX_FXO) {
            fxsx_fxo_words(q->w[i], b);
            req(stage, "FXO", 0, b, FXSX_FXO_WORDS);
        } else
            req(stage, name[q->prog[i]], 0, q->w[i], q->bytes[i] / 4u);
}
#endif

int main(int argc, char **argv)
{
    static const fxbh_set bloom_set = FXBH_BLOOM_V3;
    static fxh2_set h2 = FXH2_DEFAULT;
    static fxbh_reqs q;
    static fxh2_plan_t pl;
    fxbh_shot shot;
    fx_geom g;
    fx_req rq;
    fx_have hv;
    fx_plan p;
    u8 d[64];
    u32 bloom, hal, star, mono, src, lease, base, m = 0, in, w[16], i, n, first, cells, y, row;
    int clarity;

    if (argc != 15) {
        fprintf(stderr, "plan: 14 arguments, see the file's head\n");
        return 2;
    }
    bloom = (u32)atoi(argv[1]);
    hal = (u32)atoi(argv[2]);
    star = (u32)atoi(argv[3]);
    clarity = atoi(argv[4]);
    shot.wb_r = (u32)atoi(argv[5]);
    shot.wb_b = (u32)atoi(argv[6]);
    mono = (u32)atoi(argv[7]);
    for (i = 0; i < 4; i++)
        shot.black_q[i] = (u32)atoi(argv[8 + i]);
    shot.white = (u32)atoi(argv[12]);
    src = (u32)strtoul(argv[13], 0, 16);
    lease = (u32)strtoul(argv[14], 0, 16);
#ifndef RAWFX_EXTRA
    if (star || clarity) {
        fprintf(stderr, "plan: this OMKit tree has no Star Light or clarity (omk_fxsx.h)\n");
        return 2;
    }
#endif

    /* the RAW's descriptor as the camera gives it, through the phase's own reader */
    memset(d, 0, sizeof(d));
    memcpy(d + FXR_D_BUS, &src, 4);
    *(u16 *)(d + FXR_D_FMT) = FXR_FMT;
    *(u16 *)(d + FXR_D_PITCH) = FXR_PITCH_PX;
    *(u16 *)(d + FXR_D_W) = FXR_W;
    *(u16 *)(d + FXR_D_H) = FXR_H;
    *(u16 *)(d + FXR_D_AW) = FXR_AW;
    *(u16 *)(d + FXR_D_AH) = FXR_AH;
    if (fxr_geom(d, lease, lease + 1u, &g) != FXR_DESC_OK) {
        fprintf(stderr, "plan: the RAW's descriptor refused\n");
        return 2;
    }

    memset(&rq, 0, sizeof(rq));
    memset(&hv, 0, sizeof(hv));
    rq.stages = (bloom || star || clarity ? FX_BIT(FX_BLOOM) : 0u) | (hal ? FX_BIT(FX_HALATION) : 0u);
    if (!rq.stages) {
        fprintf(stderr, "plan: no effect asked\n");
        return 2;
    }
    hv.ready = ~0u;
    hv.heap_free = 0x7fffffffu;
    hv.block = 0x10000u;
    hv.hsrc = FXH2_HSRC;
    if (!fx_plan_make(&rq, &hv, &g, &p)) {
        fprintf(stderr, "plan: nothing to run\n");
        return 2;
    }
    base = (u32)fx_base(lease);
    printf("geom %u %u %u %u %u %u %u\n", g.pitch, g.width, g.rows, g.x, g.y, g.w, g.h);
    printf("area copy %x %x\n", base + p.copy, p.copy_bytes);
    printf("area m0 %x %x\n", base + p.m0, 4u * p.plane_bytes);
    printf("area m %x %x\n", base + p.m, 4u * p.plane_bytes);
    printf("area lease %x %x\n", lease, p.bytes);

    row = fx_plane_row(&g);
    cells = g.h / FX_CELL;
    for (i = 0; (n = fxr_band(cells, FXK_LINES, i, &first)); i++) {
        w[0] = src + (g.y + first * FX_CELL) * g.pitch;
        w[1] = base + p.m0 + first * row;
        w[2] = row;
        w[3] = p.plane_bytes;
        w[4] = n - 1u;
        req("cells", "FXK", n, w, FXK_PAR / 4u);
    }
    printf("edge %x %x %x %x\n", base + p.m0, p.plane_bytes, row, cells);
    if (hal) {
        if (mono)
            fxh2_mono(&h2);
        check("Halation", fxh2_source(&h2, hal, &shot, base + p.m0, base + p.hsrc, &pl, &q));
        layer("halation", &q);
    }
#ifdef RAWFX_EXTRA
    if (star) {
        static fxsx_reqs sx;

        check("Star Light", fxsx_star(star, &shot, base + p.m0, base + p.m0, base + p.m, base + p.scratch, &q, &sx));
        extra("star", &sx);
        m = base + p.m;
    }
#endif
    if (bloom) {
        in = m ? m : base + p.m0;
        check("Bloom", fxbh_bloom(&bloom_set, bloom, &shot, in, base + p.m, base + p.scratch, &q));
        layer("bloom", &q);
        m = base + p.m;
    }
#ifdef RAWFX_EXTRA
    if (clarity) {
        static fxsx_reqs sx;

        in = m ? m : base + p.m0;
        check("clarity", fxsx_clarity(clarity, &shot, base + p.m0, in, base + p.m, base + p.scratch, &q, &sx));
        extra("clarity", &sx);
        m = base + p.m;
    }
#endif
    if (hal) {
        in = m ? m : base + p.m0;
        check("Halation", fxh2_add(&h2, hal, &shot, in, base + p.m, base + p.hsrc, &pl, &q));
        layer("halation", &q);
        m = base + p.m;
    }
    for (i = 0; i < 2; i++) {               /* st_edges */
        y = i ? g.y + g.h : 0;
        n = i ? g.rows - y : g.y;
        if (!n)
            continue;
        w[0] = src + y * g.pitch;
        w[1] = base + p.copy + y * g.pitch;
        w[2] = g.pitch;
        w[3] = n - 1u;
        req("mix", "FXC", n, w, FXC_PAR / 4u);
    }
    for (i = 0; (n = fxr_band(cells, FXM_LINES, i, &first)); i++) {
        y = g.y + first * FX_CELL;
        w[0] = src + y * g.pitch;
        w[1] = base + p.copy + y * g.pitch;
        w[2] = g.pitch;
        w[3] = base + p.m0;
        w[4] = m;
        w[5] = row;
        w[6] = p.plane_bytes;
        w[7] = first;
        w[8] = cells;
        w[9] = n - 1u;
        w[10] = shot.white;
        req("mix", "FXM", n, w, FXM_PAR / 4u);
    }
#ifdef FXN_FILE
    if (clarity)                            /* st_dark: the copy less the enlarged M0 - M, in place */
        for (i = 0; (n = fxr_band(cells, FXM_LINES, i, &first)); i++) {
            y = g.y + first * FX_CELL;
            w[0] = w[1] = base + p.copy + y * g.pitch;
            w[2] = g.pitch;
            w[3] = m;
            w[4] = base + p.m0;
            w[5] = row;
            w[6] = p.plane_bytes;
            w[7] = first;
            w[8] = cells;
            w[9] = n - 1u;
            w[10] = shot.white;
            req("dark", "FXN", n, w, FXM_PAR / 4u);
        }
#endif
    return 0;
}
