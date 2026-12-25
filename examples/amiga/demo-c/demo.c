/*
 * Shapes: an Amiga program for the shell, written in C for gcc.
 *
 * 180 points turn in space and change from torus to sphere to cube, in front of copper bars. The music plays in an interrupt
 * of its own: Bach's prelude in C, on four voices. The system keeps running; the left mouse button returns to the shell.
 *
 * Build: m68k-amigaos-gcc -mcrt=nix13 -O2 -fno-inline -g -o demo demo.c
 * Without -fno-inline the compiler would merge most functions into run(), and the debugger could not show them.
 * "Retro Emulator: Install Amiga Tools" installs gcc. F5 starts the program in the debugger, which stops in main().
 */
#include <exec/interrupts.h>
#include <exec/memory.h>
#include <graphics/gfxbase.h>
#include <graphics/gfxmacros.h>
#include <hardware/custom.h>
#include <hardware/dmabits.h>
#include <hardware/intbits.h>
#include <proto/exec.h>
#include <proto/graphics.h>
#include <string.h>

#define WIDTH 320
#define HEIGHT 256
#define ROW (WIDTH / 8)
#define DEPTH 2                /* planes with points; their lines alternate in memory */
#define STRIDE (ROW * DEPTH)
#define TOP 0x2c               /* first line on the screen */
#define POINTS 180
#define HALF (POINTS / 2)      /* the shapes are symmetric: each point has another one opposite */
#define SHAPES 3
#define SHOW 200               /* pictures until the shape changes */
#define BARS 5
#define BAR_HEIGHT 24
#define BACKGROUND 0x001
#define TEMPO 11               /* pictures per note */

#define chips (*(volatile struct Custom *)0xdff000)
#define mousePressed() (!(*(volatile UBYTE *)0xbfe001 & 0x40))

/* Too small and too frequent for a call. */
#define INLINE static inline __attribute__((always_inline))

typedef struct { BYTE x, y, z; } Dot;
typedef struct { WORD x[3], y[3], z[3]; } Matrix;

/* A picture has its own copper list, so that everything changes at once. */
typedef struct {
    UBYTE *planes;
    UWORD *copper;
    UWORD *colours;            /* in the copper list: one every fourth word */
    UWORD tops[BARS];          /* where its bars are */
} Picture;

struct GfxBase *GfxBase;

static Picture pictures[2];
static UBYTE *textPlane;
static BYTE *wave;
static WORD sine[256];         /* 256 is 1 */
static WORD perspective[256];
static UWORD rowOffset[HEIGHT];
static Dot shapes[SHAPES][HALF];

static volatile UWORD frames;  /* counted by the interrupt */
static UWORD drawn;            /* pictures that were finished */

/* --- Music: the interrupt of the vertical blank plays it, however long a picture takes */

static const UBYTE bars[][5] = {
    { 60, 64, 67, 72, 76 }, { 60, 62, 69, 74, 77 }, { 59, 62, 67, 74, 77 }, { 60, 64, 67, 72, 76 },
    { 60, 64, 69, 76, 81 }, { 60, 62, 66, 69, 74 }, { 59, 62, 67, 74, 79 }, { 59, 60, 64, 67, 72 },
    { 57, 60, 64, 67, 72 }, { 50, 57, 62, 66, 72 }, { 55, 59, 62, 67, 71 }, { 55, 58, 64, 67, 73 },
    { 53, 57, 62, 69, 74 }, { 53, 56, 62, 65, 71 }, { 52, 55, 60, 67, 72 }, { 50, 53, 57, 65, 72 },
    { 43, 50, 55, 59, 65 },
};
static const UBYTE order[8] = { 0, 1, 2, 3, 4, 2, 3, 4 };
static const UWORD periods[12] = { 847, 800, 755, 713, 673, 635, 599, 565, 534, 504, 476, 449 }; /* from note 48 on */
static UWORD volume[4];
static UWORD noteTime;
static UWORD step;

static UWORD periodOf(UWORD note)
{
    UWORD octave = note / 12, key = note % 12;
    return octave < 4 ? periods[key] << (4 - octave) : periods[key] >> (octave - 4);
}

static void playMusic(void)
{
    for (UWORD i = 0; i < 4; i++) {
        if (volume[i] > 0)
            volume[i]--;
        chips.aud[i].ac_vol = volume[i];
    }
    if (noteTime-- > 0)
        return;
    noteTime = TEMPO - 1;
    UWORD bar = (step / 16) % (sizeof bars / sizeof bars[0]);
    UWORD note = bars[bar][order[step % 8]];
    UWORD voice = step % 4;
    chips.aud[voice].ac_per = periodOf(note);
    volume[voice] = step % 8 ? 44 : 60;
    step++;
}

/* The system calls it; a result other than 0 would end the list of interrupts. */
static ULONG everyFrame(void)
{
    frames++;
    playMusic();
    return 0;
}

static struct Interrupt interrupt = {
    .is_Node = { .ln_Type = NT_INTERRUPT, .ln_Pri = -10, .ln_Name = "demo" },
    .is_Code = (void (*)())everyFrame,
};

/* --- Shapes */

static void makeSine(void)
{
    for (WORD i = 0; i < 128; i++) {     /* two parabolas are close enough */
        sine[i] = (i * (128 - i)) >> 4;
        sine[i + 128] = -sine[i];
    }
}

INLINE WORD sin8(UWORD angle) { return sine[angle & 255]; }
INLINE WORD cos8(UWORD angle) { return sine[(angle + 64) & 255]; }

static void makeShapes(void)
{
    for (UWORD i = 0; i < HALF; i++) {
        Dot *torus = &shapes[0][i], *sphere = &shapes[1][i], *cube = &shapes[2][i];

        UWORD ring = i / 10, part = i % 10;                     /* half of 18 rings of 10 points */
        UWORD around = ring * 256 / 18, inner = part * 256 / 10;
        WORD radius = 58 + ((24 * cos8(inner)) >> 8);
        torus->x = (radius * cos8(around)) >> 8;
        torus->y = (radius * sin8(around)) >> 8;
        torus->z = (24 * sin8(inner)) >> 8;

        UWORD circle = i % 9, place = i / 9;                    /* 9 circles, half of 20 points */
        WORD height = cos8(8 + circle * 14), wide = sin8(8 + circle * 14);
        UWORD turn = place * 256 / 20;
        sphere->x = (((70 * wide) >> 8) * cos8(turn)) >> 8;
        sphere->y = (70 * height) >> 8;
        sphere->z = (((70 * wide) >> 8) * sin8(turn)) >> 8;

        UWORD edge = i / 15;                                    /* half of 12 edges of 15 points */
        BYTE along = (i % 15) * 7 - 49;
        BYTE one = edge & 1 ? 49 : -49, two = 49;
        switch (edge / 2) {
        case 0:  *cube = (Dot){ along, one, two }; break;
        case 1:  *cube = (Dot){ one, along, two }; break;
        default: *cube = (Dot){ one, two, along }; break;
        }
    }
    for (WORD z = -128; z < 128; z++)
        perspective[z + 128] = 256L * 330 / (300 + z);
    for (UWORD y = 0; y < HEIGHT; y++)
        rowOffset[y] = y * STRIDE;
}

static void rotation(Matrix *m, UWORD a, UWORD b, UWORD c)
{
    WORD sa = sin8(a), ca = cos8(a), sb = sin8(b), cb = cos8(b), sc = sin8(c), cc = cos8(c);
    WORD sasb = (sa * sb) >> 8, casb = (ca * sb) >> 8;
    m->x[0] = (cb * cc) >> 8;
    m->x[1] = (cb * sc) >> 8;
    m->x[2] = -sb;
    m->y[0] = ((sasb * cc) >> 8) - ((ca * sc) >> 8);
    m->y[1] = ((sasb * sc) >> 8) + ((ca * cc) >> 8);
    m->y[2] = (sa * cb) >> 8;
    m->z[0] = ((casb * cc) >> 8) + ((sa * sc) >> 8);
    m->z[1] = ((casb * sc) >> 8) - ((sa * cc) >> 8);
    m->z[2] = (ca * cb) >> 8;
}

/* Two by two pixels; the nearer, the brighter. */
INLINE void plot(UBYTE *planes, WORD x, WORD y, WORD z)
{
    UWORD *at = (UWORD *)(planes + rowOffset[y] + ((x >> 4) << 1));
    UWORD dot = 0xc000 >> (x & 15);
    if (z < 20) {
        at[0] |= dot;
        at[STRIDE / 2] |= dot;
    }
    if (z < -20 || z >= 20) {
        at[ROW / 2] |= dot;
        at[ROW / 2 + STRIDE / 2] |= dot;
    }
}

INLINE void project(UBYTE *planes, WORD x, WORD y, WORD z)
{
    WORD scale = perspective[z + 128];
    plot(planes, WIDTH / 2 + ((x * scale) >> 8), HEIGHT / 2 + 8 + ((y * scale) >> 8), z);
}

static void drawShape(UBYTE *planes, UWORD time)
{
    Matrix m;
    UWORD shape = (time / SHOW) % SHAPES;
    WORD part = time % SHOW - (SHOW - 64);       /* the last 64 pictures lead to the next one */
    const Dot *from = shapes[shape], *to = shapes[(shape + 1) % SHAPES];

    rotation(&m, time, time + (time >> 1), time >> 1);
    for (UWORD i = 0; i < HALF; i++, from++, to++) {
        WORD x = from->x, y = from->y, z = from->z;
        if (part > 0) {
            x += ((to->x - x) * part) >> 6;
            y += ((to->y - y) * part) >> 6;
            z += ((to->z - z) * part) >> 6;
        }
        WORD across = (m.x[0] * x + m.x[1] * y + m.x[2] * z) >> 8;
        WORD down = (m.y[0] * x + m.y[1] * y + m.y[2] * z) >> 8;
        WORD depth = (m.z[0] * x + m.z[1] * y + m.z[2] * z) >> 8;
        project(planes, across, down, depth);
        project(planes, -across, -down, -depth);
    }
}

static void clearPlanes(UBYTE *planes)           /* the blitter does it while the bars are computed */
{
    WaitBlit();
    chips.bltcon0 = 0x0100;
    chips.bltcon1 = 0;
    chips.bltdmod = 0;
    chips.bltdpt = planes;
    chips.bltsize = (HEIGHT * DEPTH) << 6 | ROW / 2;
}

/* --- Copper: a colour for every line */

static const UWORD tint[BARS] = { 0x100, 0x110, 0x010, 0x011, 0x101 };
static UWORD barColours[BARS][BAR_HEIGHT];

static void makeBars(void)
{
    for (UWORD i = 0; i < BARS; i++)
        for (UWORD line = 0; line < BAR_HEIGHT; line++)
            barColours[i][line] = tint[i] * ((line < BAR_HEIGHT / 2 ? line : BAR_HEIGHT - 1 - line) * 3 / 4);
}

/* Where the colour of a line is; behind line 255 there is one more wait. */
INLINE UWORD *colourOf(UWORD *colours, UWORD y) { return colours + y * 4 + (y >= 256 - TOP ? 2 : 0); }

static void drawBars(Picture *p, UWORD time)
{
    for (UWORD i = 0; i < BARS; i++)             /* those of this picture's last turn */
        for (UWORD line = 0; line < BAR_HEIGHT; line++)
            *colourOf(p->colours, p->tops[i] + line) = BACKGROUND;
    for (UWORD i = 0; i < BARS; i++) {
        p->tops[i] = (HEIGHT - BAR_HEIGHT) / 2 + ((100 * sin8(time + i * 14)) >> 8);
        for (UWORD line = 0; line < BAR_HEIGHT; line++)
            *colourOf(p->colours, p->tops[i] + line) = barColours[i][line];
    }
}

static void makeCopper(Picture *p)
{
    static const UWORD setup[][2] = {
        { 0x1fc, 0 }, { 0x106, 0xc00 },          /* AGA as if it were not there */
        { 0x08e, 0x2c81 }, { 0x090, 0x2cc1 }, { 0x092, 0x38 }, { 0x094, 0xd0 },
        { 0x100, 0x3200 }, { 0x102, 0 }, { 0x104, 0 }, { 0x108, STRIDE - ROW }, { 0x10a, STRIDE - ROW },
        { 0x182, 0xaac }, { 0x184, 0x668 }, { 0x186, 0xfff },
        { 0x188, 0xfd8 }, { 0x18a, 0xfd8 }, { 0x18c, 0xfd8 }, { 0x18e, 0xfd8 },
    };
    UBYTE *planes[3] = { p->planes, p->planes + ROW, textPlane };
    UWORD *c = p->copper;

    for (UWORD i = 0; i < sizeof setup / sizeof setup[0]; i++) {
        *c++ = setup[i][0];
        *c++ = setup[i][1];
    }
    for (UWORD i = 0; i < 3; i++) {
        *c++ = 0x0e0 + i * 4;
        *c++ = (ULONG)planes[i] >> 16;
        *c++ = 0x0e2 + i * 4;
        *c++ = (ULONG)planes[i] & 0xffff;
    }
    p->colours = c + 3;
    for (UWORD y = 0; y < HEIGHT; y++) {
        if (y == 256 - TOP) {                    /* the copper counts only to 255 */
            *c++ = 0xffdf;
            *c++ = 0xfffe;
        }
        *c++ = ((TOP + y) & 255) << 8 | 7;
        *c++ = 0xfffe;
        *c++ = 0x180;
        *c++ = BACKGROUND;
    }
    *c++ = 0xffff;
    *c++ = 0xfffe;
}

/* --- Beginning and end */

static void writeText(struct TextFont *font, const char *text, WORD y)
{
    struct BitMap bitMap;
    struct RastPort port;
    WORD length = strlen(text);

    InitBitMap(&bitMap, 1, STRIDE * 8, HEIGHT);  /* lines as far apart as those of the points */
    bitMap.Planes[0] = textPlane;
    InitRastPort(&port);
    port.BitMap = &bitMap;
    if (font)
        SetFont(&port, font);
    SetAPen(&port, 1);
    Move(&port, (WIDTH - TextLength(&port, text, length)) / 2, y);
    Text(&port, text, length);
}

static BOOL prepare(void)
{
    struct TextAttr topaz = { (STRPTR)"topaz.font", 8, FS_NORMAL, FPF_ROMFONT };
    struct TextFont *font;

    for (UWORD i = 0; i < 2; i++) {
        pictures[i].planes = AllocMem(STRIDE * HEIGHT, MEMF_CHIP | MEMF_CLEAR);
        pictures[i].copper = AllocMem(HEIGHT * 8 + 256, MEMF_CHIP);
        if (!pictures[i].planes || !pictures[i].copper)
            return FALSE;
    }
    textPlane = AllocMem(STRIDE * HEIGHT, MEMF_CHIP | MEMF_CLEAR);
    wave = AllocMem(32, MEMF_CHIP);
    if (!textPlane || !wave)
        return FALSE;

    makeSine();
    makeShapes();
    makeBars();
    for (UWORD i = 0; i < 32; i++)               /* a soft tone with its octave */
        wave[i] = (sin8(i * 8) * 5 + sin8(i * 16) * 2) / 15;
    font = OpenFont(&topaz);                     /* the font of the user may be too wide for a line */
    writeText(font, "COMPILED WITH GCC", 14);
    writeText(font, "left mouse button: back to the shell", 250);
    if (font)
        CloseFont(font);
    for (UWORD i = 0; i < 2; i++)
        makeCopper(&pictures[i]);
    return TRUE;
}

static void release(void)
{
    for (UWORD i = 0; i < 2; i++) {
        if (pictures[i].planes)
            FreeMem(pictures[i].planes, STRIDE * HEIGHT);
        if (pictures[i].copper)
            FreeMem(pictures[i].copper, HEIGHT * 8 + 256);
    }
    if (textPlane)
        FreeMem(textPlane, STRIDE * HEIGHT);
    if (wave)
        FreeMem(wave, 32);
}

static void waitFrame(void)
{
    UWORD now = frames;
    while (frames == now)
        ;
}

static void run(void)
{
    struct View *view = GfxBase->ActiView;

    LoadView(NULL);
    WaitTOF();
    WaitTOF();
    OwnBlitter();
    for (UWORD i = 0; i < 4; i++) {
        chips.aud[i].ac_ptr = (UWORD *)wave;
        chips.aud[i].ac_len = 16;
        chips.aud[i].ac_per = 500;
        chips.aud[i].ac_vol = 0;
    }
    AddIntServer(INTB_VERTB, &interrupt);
    chips.dmacon = DMAF_SPRITE;
    chips.dmacon = DMAF_SETCLR | DMAF_AUDIO | DMAF_RASTER | DMAF_COPPER | DMAF_BLITTER | DMAF_MASTER;

    while (!mousePressed()) {
        Picture *next = &pictures[drawn & 1];
        UWORD time = frames;
        clearPlanes(next->planes);
        drawBars(next, time);
        WaitBlit();
        drawShape(next->planes, time);
        chips.cop1lc = (ULONG)next->copper;      /* from the next picture on */
        drawn++;
        waitFrame();
    }

    RemIntServer(INTB_VERTB, &interrupt);
    chips.dmacon = DMAF_AUDIO;
    for (UWORD i = 0; i < 4; i++)
        chips.aud[i].ac_vol = 0;
    chips.dmacon = DMAF_SETCLR | DMAF_SPRITE;
    WaitBlit();
    DisownBlitter();
    chips.cop1lc = (ULONG)GfxBase->copinit;
    LoadView(view);
    WaitTOF();
    WaitTOF();
}

int main(void)
{
    GfxBase = (struct GfxBase *)OpenLibrary("graphics.library", 0);
    if (!GfxBase)
        return 20;
    if (prepare())
        run();
    release();
    CloseLibrary((struct Library *)GfxBase);
    return 0;
}
