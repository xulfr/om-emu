/* A test card for the pictures S-LVCLIP shows as the live view (OM-5 Mark II 1.1; test/test_lvclip.mjs; built by build.mjs):
 * the smallest thing with a detector's shape. card_frame reads a frame through the camera's own bus window, finds the
 * red things in it, draws a box round them and offers the box; card_gate and card_put, at two calls of the C-AF code,
 * answer the firmware's question for a subject with it. No detector: "red" is its whole idea of a subject. */
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;

struct shared {                 /* past the cache; the test writes the first four */
    u32 bus, pitch, w, h;       /* the frame: bus address, bytes a row, pixels (Y0 Cb Y1 Cr) */
    u32 frames, found;          /* frames looked at; red samples in the last one */
    u32 x0, y0, x1, y1;         /* the box round them, in the frame's pixels */
    u32 on, x, y, bw, bh;       /* the offer: its middle and size in C-AF's 640 x 480 */
    u32 asked, put;             /* how often C-AF asked for a subject, and had its point put */
};
#define S ((volatile struct shared *)0xa345a800)
#define BODY ((volatile u8 *)0xa2751008)        /* the body's target slot, 24 bytes */
#define TRACKED ((volatile u8 *)0xa2750f74)     /* the tracked target's slot, of the same form */
#define POINT_KIND (*(volatile u8 *)0xa2751110) /* the AF point in force: its kind */
enum { STEP = 4, MARGIN = 6, LINE = 4, ENOUGH = 16, SLOT = 24, KIND_BODY = 10 };

u32 fw_map(u32 bus);            /* thunks.s: the firmware's own */
u32 fw_state(void);
void fw_restore(u32 state);
void fw_put_tracked(void);

static void bar(u32 at, u32 x0, u32 y0, u32 x1, u32 y1)
{
    u32 x, y;

    for (y = y0; y < y1; y++)
        for (x = x0 & ~1u; x < x1; x += 2)
            *(volatile u32 *)(at + y * S->pitch + 2 * x) = 0x00ff00ff;   /* Y 255, Cb 0, Cr 0: green */
}

void card_frame(void)
{
    u32 was = fw_state(), at = fw_map(S->bus), w = S->w, h = S->h, x, y, n = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;

    if (!at)
        return;
    for (y = 0; y < h; y += STEP)
        for (x = 0; x < w; x += STEP) {
            u32 v = *(volatile u32 *)(at + y * S->pitch + 2 * x);

            if (v >> 24 < 190 || (v >> 8 & 255) > 128)
                continue;
            n++;
            if (x < x0) x0 = x;
            if (x + STEP > x1) x1 = x + STEP;
            if (y < y0) y0 = y;
            y1 = y + STEP;
        }
    S->frames++;
    S->found = n;
    if (n >= ENOUGH) {
        u32 l = x0 > MARGIN ? x0 - MARGIN : 0, t = y0 > MARGIN ? y0 - MARGIN : 0, r = x1 + MARGIN < w ? x1 + MARGIN : w, b = y1 + MARGIN < h ? y1 + MARGIN : h;

        S->x0 = x0; S->y0 = y0; S->x1 = x1; S->y1 = y1;
        S->x = (x0 + x1) * 320 / w; S->y = (y0 + y1) * 240 / h;
        S->bw = (x1 - x0) * 640 / w; S->bh = (y1 - y0) * 480 / h;
        bar(at, l, t, r, t + LINE);
        bar(at, l, b - LINE, r, b);
        bar(at, l, t, l + LINE, b);
        bar(at, r - LINE, t, r, b);
    }
    S->on = n >= ENOUGH;
    fw_restore(was);
}

u32 card_gate(void)
{
    u32 k;

    S->asked++;
    for (k = 0; k < SLOT; k++)
        BODY[k] = 0;
    /* outside this zone the firmware's choice drops the subject and leaves no area at all */
    if (!S->on || S->x < 62 || S->x > 578 || S->y < 60 || S->y > 420)
        return 0;
    BODY[0] = KIND_BODY;
    BODY[1] = 1;
    *(volatile u32 *)(BODY + 4) = 640;
    *(volatile u32 *)(BODY + 8) = 480;
    *(volatile u32 *)(BODY + 12) = S->x;
    *(volatile u32 *)(BODY + 16) = S->y;
    *(volatile u16 *)(BODY + 20) = S->bw;
    *(volatile u16 *)(BODY + 22) = S->bh;
    return 1;
}

/* the body's setter is empty in this firmware: its setter for the tracked target, lent the body's slot */
void card_put(void)
{
    u8 was[SLOT];
    u32 k;

    for (k = 0; k < SLOT; k++) { was[k] = TRACKED[k]; TRACKED[k] = BODY[k]; }
    fw_put_tracked();
    for (k = 0; k < SLOT; k++)
        TRACKED[k] = was[k];
    POINT_KIND = KIND_BODY;
    S->put++;
}
