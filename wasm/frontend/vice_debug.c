/* Debugger access to VICE. In the libretro core the VICE monitor is only a stub
   (retrodep/monitor/monitor.c), hence our own hook in the CPU loop, added by
   patches/vice-debug.patch: after interrupt handling, before fetching the next instruction.

   In the libretro core maincpu_mainloop() executes exactly one instruction. If the hook halts, it
   returns without executing one; interrupts and traps (snapshots) are still processed. */
#include "vice.h"

#include <string.h>

#include "autostart.h"
#include "kbdbuf.h"
#include "machine.h"
#include "maincpu.h"
#include "mem.h"
#include "mos6510.h"
#if defined(__X128__) || defined(__X64SC__) || defined(__XSCPU64__)
#define HAS_SPRITES
#include "palette.h"
#include "video.h"
#include "videoarch.h"
#include "viciitypes.h"
#endif
#if defined(__X64SC__) || defined(__XSCPU64__)
#define VICIISC /* the exact VIC-II, the C128 has the other one */
#include "vicii-draw-cycle.h"
#endif
#ifdef __X128__
#include "vdctypes.h"
#include "z80.h"
#include "z80mem.h"
#include "z80regs.h"
#elif defined(__XPET__)
#include "crtctypes.h"
#elif defined(__XVIC__)
#include "victypes.h"
#elif defined(__XPLUS4__)
#include "tedtypes.h"
#endif

enum { STOP_NONE = 0, STOP_STEP, STOP_BREAKPOINT, STOP_PAUSE, STOP_WATCH };

int frontend_debug_active = 0; /* 0: the hook costs only this check */
int frontend_debug_halted = STOP_NONE;
int frontend_debug_import = 0; /* registers were changed from outside */

static int stepping = 0;
static int breakpoint_count = 0;
static uint8_t breakpoints[0x10000];
/* The last stop was here: do not stop again right away when resuming. Includes the clock so that a
   jump back to the same address or an interrupt in between is handled normally. */
static unsigned int stop_pc = ~0u;
static CLOCK stop_clk = 0;

/* Watchpoints: the CPU core reports every access while there are any. The access has already happened,
   so the CPU halts before the next instruction. */
int frontend_debug_watching = 0; /* number of watched addresses; 0: accesses cost only this check */
static uint8_t watched[0x10000]; /* 1 read, 2 write */
static unsigned int current_pc = 0;

#define MAX_ACCESSES 16
typedef struct { int32_t addr, write, value, old, pc; } access_t;
static access_t accesses[MAX_ACCESSES]; /* since the last frontend_debug_take_accesses() */
static int access_count = 0;

static void update_active(void)
{
   frontend_debug_active = frontend_debug_halted || stepping || frontend_debug_watching || breakpoint_count || frontend_debug_import;
}

/* Called from the CPU loop. Returns 1 to halt before the instruction at pc. */
int frontend_debug_hook(unsigned int pc)
{
   pc &= 0xffff;
   if (!frontend_debug_halted) {
      if (access_count)
         frontend_debug_halted = STOP_WATCH;
      else if (pc == stop_pc && maincpu_clk == stop_clk) {
         current_pc = pc;
         return 0;
      } else if (breakpoints[pc])
         frontend_debug_halted = STOP_BREAKPOINT;
      else if (stepping)
         frontend_debug_halted = STOP_STEP;
      else {
         current_pc = pc;
         return 0;
      }
   }
   stop_pc = pc;
   stop_clk = maincpu_clk;
   update_active();
   return 1;
}

/* The numbers of the banks depend on the machine, the names do not. What a machine lacks is seen as by the CPU; the
   VIC 20 has only that view. */
static int bank_number(int bank)
{
   static const char *const names[] = { "cpu", "ram", "rom", "io", "cart", "vdc", "cpu", "ram00", "ram01" };
   int n = bank >= 0 && bank < 9 ? mem_bank_from_name(names[bank]) : 0;
   return n < 0 ? 0 : n;
}

/* I/O registers and CPU port */
static int is_io(unsigned int addr)
{
#if defined(__XPET__)
   return addr >= 0xe800 && addr < 0xf000;
#elif defined(__XPLUS4__)
   return addr < 2 || (addr >= 0xfd00 && addr < 0xff40);
#else
   return addr < 2 || (addr >> 12) == 0xd;
#endif
}

/* The byte that a write is about to replace: RAM below the ROM, but I/O as the CPU sees it. */
static int before_write(unsigned int addr)
{
   int bank = bank_number(is_io(addr) ? 0 : 1);
#ifdef __X128__
   /* RAM bank from the configuration register of the MMU; the first KB is common to both. */
   if (!is_io(addr) && addr >= 0x400 && (mem_bank_peek(0, 0xff00, NULL) & 0x40))
      bank = mem_bank_from_name("ram01");
#endif
   return mem_bank_peek(bank, (uint16_t)addr, NULL);
}

/* Called by the CPU core, for a write before it happens. */
void frontend_debug_access(unsigned int addr, int write, uint8_t value)
{
   access_t *a = accesses;
   addr &= 0xffff;
   if (!(watched[addr] & (write ? 2 : 1)))
      return;
   /* The core fetches some instructions through the same function. */
   if (!write && ((addr - current_pc) & 0xffff) < 3)
      return;
   /* INC and the like read, write the old value and then the new one: one access. */
   while (a < accesses + access_count && !(a->addr == (int32_t)addr && a->pc == (int32_t)current_pc))
      a++;
   if (a == accesses + access_count) {
      if (access_count == MAX_ACCESSES)
         return;
      access_count++;
      a->addr = addr;
      a->pc = current_pc;
      a->old = write ? before_write(addr) : value;
   }
   a->write = write;
   a->value = value;
}

/* mode: 0 off, 1 read, 2 write, 3 both */
void frontend_debug_watch(unsigned int addr, int mode)
{
   addr &= 0xffff;
   frontend_debug_watching += (mode != 0) - (watched[addr] != 0);
   watched[addr] = (uint8_t)mode;
   if (!frontend_debug_watching)
      access_count = 0;
   update_active();
}

/* addr, write, value, value before, pc of the instruction; five numbers each. Returns how many (up to
   16) and forgets them. */
int frontend_debug_take_accesses(int32_t *out)
{
   int n = access_count;
   memcpy(out, accesses, n * sizeof(access_t));
   access_count = 0;
   return n;
}

int frontend_debug_state(void) { return frontend_debug_halted; }

void frontend_debug_halt(void)
{
   if (frontend_debug_halted)
      return;
   frontend_debug_halted = STOP_PAUSE;
   update_active();
   maincpu_mainloop(); /* executes no instruction, exposes the registers */
}

void frontend_debug_resume(void)
{
   frontend_debug_halted = STOP_NONE;
   update_active();
}

#define STEP_LIMIT 100000 /* cycles: a HALT of the Z80 is one step with its interrupt, but that may never come */

int frontend_debug_step(void)
{
   CLOCK start;
   frontend_debug_halt();
   stepping = 1;
   frontend_debug_resume();
   start = maincpu_clk;
   while (!frontend_debug_halted) {
      maincpu_mainloop();
      if (!frontend_debug_halted && maincpu_clk - start > STEP_LIMIT)
         frontend_debug_halted = STOP_STEP;
   }
   stepping = 0;
   update_active();
   return frontend_debug_halted;
}

void frontend_debug_breakpoint(unsigned int addr, int on)
{
   addr &= 0xffff;
   on = on != 0;
   breakpoint_count += on - breakpoints[addr];
   breakpoints[addr] = (uint8_t)on;
   update_active();
}

/* C128: 1 while the Z80 runs instead of the 8502. The registers are then those of the Z80. */
int frontend_debug_z80(void)
{
#ifdef __X128__
   return z80_active;
#else
   return 0;
#endif
}

#ifdef __X128__
/* As in fuse_debug.c: pc, a, f, b, c, d, e, h, l, ix, iy, sp, bc, de, hl, af, af', bc', de', hl', i, r, im, iff */
enum { Z80_REGISTERS = 24 };

static void z80_registers(int32_t *out)
{
   const z80_regs_t *z = &z80_regs;
   const uint16_t pairs[] = { z->reg_af, z->reg_bc, z->reg_de, z->reg_hl };
   int i, im, iff;
   out[0] = z->reg_pc;
   for (i = 0; i < 4; i++) {
      out[1 + 2 * i] = pairs[i] >> 8;
      out[2 + 2 * i] = pairs[i] & 0xff;
   }
   out[9] = z->reg_ix;
   out[10] = z->reg_iy;
   out[11] = z->reg_sp;
   out[12] = z->reg_bc;
   out[13] = z->reg_de;
   out[14] = z->reg_hl;
   out[15] = z->reg_af;
   out[16] = z->reg_af2;
   out[17] = z->reg_bc2;
   out[18] = z->reg_de2;
   out[19] = z->reg_hl2;
   out[20] = z->reg_i;
   out[21] = z->reg_r;
   z80_get_modes(&im, &iff);
   out[22] = im;
   out[23] = iff;
}

static void z80_set_register(int index, int value)
{
   z80_regs_t *z = &z80_regs;
   uint16_t *const pairs[] = { &z->reg_af, &z->reg_bc, &z->reg_de, &z->reg_hl };
   uint16_t *const words[] = { &z->reg_ix, &z->reg_iy, &z->reg_sp, &z->reg_bc, &z->reg_de, &z->reg_hl, &z->reg_af,
                               &z->reg_af2, &z->reg_bc2, &z->reg_de2, &z->reg_hl2 };
   int im, iff;
   z80_get_modes(&im, &iff);
   if (index == 0)
      z->reg_pc = (uint16_t)value;
   else if (index < 9) {
      uint16_t *p = pairs[(index - 1) / 2];
      *p = index & 1 ? (uint16_t)((*p & 0xff) | (value & 0xff) << 8) : (uint16_t)((*p & 0xff00) | (value & 0xff));
   } else if (index < 20)
      *words[index - 9] = (uint16_t)value;
   else if (index == 20)
      z->reg_i = (uint8_t)value;
   else if (index == 21)
      z->reg_r = (uint8_t)value;
   else if (index == 22)
      z80_set_modes(value, iff);
   else if (index == 23)
      z80_set_modes(im, value);
}
#endif

/* pc, a, x, y, sp, p, raster line, cycle within the line. Only up to date while halted. */
void frontend_debug_registers(int32_t *out)
{
#ifdef __X128__
   if (z80_active) {
      unsigned int line, cycle;
      int half;
      z80_registers(out);
      machine_get_line_cycle(&line, &cycle, &half);
      out[Z80_REGISTERS] = line;
      out[Z80_REGISTERS + 1] = cycle;
      return;
   }
#endif
   out[0] = MOS6510_REGS_GET_PC(&maincpu_regs) & 0xffff;
   out[1] = MOS6510_REGS_GET_A(&maincpu_regs);
   out[2] = MOS6510_REGS_GET_X(&maincpu_regs);
   out[3] = MOS6510_REGS_GET_Y(&maincpu_regs);
   out[4] = MOS6510_REGS_GET_SP(&maincpu_regs);
   out[5] = MOS6510_REGS_GET_STATUS(&maincpu_regs);
#if defined(__X64SC__)
   out[6] = vicii.raster_line;
   out[7] = vicii.raster_cycle;
#elif defined(__XPET__)
   out[6] = crtc.current_line;
   out[7] = (int32_t)(maincpu_clk - crtc.rl_start);
#elif defined(__XVIC__)
   out[6] = vic.raster_line;
   out[7] = vic.raster_cycle;
#elif defined(__XPLUS4__)
   out[6] = TED_RASTER_Y(maincpu_clk);
   out[7] = TED_RASTER_CYCLE(maincpu_clk);
#else
   {
      unsigned int line, cycle;
      int half;
      machine_get_line_cycle(&line, &cycle, &half);
      out[6] = line;
      out[7] = cycle;
   }
#endif
}

/* Same order as frontend_debug_registers, only 0 to 5. */
void frontend_debug_set_register(int index, int value)
{
   frontend_debug_halt();
#ifdef __X128__
   if (z80_active) {
      z80_set_register(index, value); /* it takes them over with every instruction */
      return;
   }
#endif
   switch (index) {
      case 0: MOS6510_REGS_SET_PC(&maincpu_regs, value & 0xffff); break;
      case 1: MOS6510_REGS_SET_A(&maincpu_regs, value & 0xff); break;
      case 2: MOS6510_REGS_SET_X(&maincpu_regs, value & 0xff); break;
      case 3: MOS6510_REGS_SET_Y(&maincpu_regs, value & 0xff); break;
      case 4: MOS6510_REGS_SET_SP(&maincpu_regs, value & 0xff); break;
      case 5: MOS6510_REGS_SET_STATUS(&maincpu_regs, value & 0xff); break;
      default: return;
   }
   frontend_debug_import = 1;
   maincpu_mainloop();
   update_active();
}

double frontend_debug_clock(void) { return (double)maincpu_clk; }

/* bank: 0 = as the CPU sees it, 1 = RAM, 2 = ROM, 3 = I/O, 4 = cartridge, 5 = memory of the VDC (C128), 6 = the
   registers of the video chip that the CPU cannot read: VDC (C128), CRTC (PET), 7 and 8 = the two halves of the RAM (C128).
   No side effects. */
void frontend_debug_peek(int bank, unsigned int addr, unsigned int len, uint8_t *out)
{
   unsigned int i;
#if defined(__X128__) || defined(__XPET__)
   if (bank == 6) {
#ifdef __XPET__
      const uint8_t *regs = crtc.regs;
#else
      const uint8_t *regs = vdc.regs;
#endif
      for (i = 0; i < len; i++)
         out[i] = regs[(addr + i) & 63];
#ifdef __XPET__
      if (addr <= 32 && addr + len > 32)
         out[32 - addr] = (uint8_t)crtc.hw_cols; /* not a register: characters per cycle */
#endif
      return;
   }
#endif
#ifdef __X128__
   /* The Z80 has its own ROM and the colours at the beginning. The rest is the same; at $d000 it is what its ports are. */
   if (bank == 0 && z80_active) {
      const uint8_t mmu = mem_bank_peek(0, 0xff00, NULL);
      const int config = (mmu & 1 ? 0 : 1) | (mmu >> 5 & 6);
      for (; len && addr < 0x1400; addr++, len--)
         *out++ = z80mem_peek_with_config(config, (uint16_t)addr, NULL);
   }
#endif
   bank = bank_number(bank);
   for (i = 0; i < len; i++)
      out[i] = mem_bank_peek(bank, (uint16_t)(addr + i), NULL);
}

/* Banks as above. 0 writes like the CPU and thus also reaches the I/O registers. */
void frontend_debug_poke(int bank, unsigned int addr, unsigned int len, const uint8_t *in)
{
   unsigned int i;
   bank = bank_number(bank);
   for (i = 0; i < len; i++)
      mem_bank_write(bank, (uint16_t)(addr + i), in[i], NULL);
#ifdef VICIISC
   /* The VIC-II takes over one colour per cycle, of several written at once only the last. */
   if (addr < 0xd400 && addr + len > 0xd000)
      for (i = 0x20; i < 0x2f; i++)
         vicii_monitor_colreg_store((int)i, vicii.regs[i] & 15);
#endif
}

/* Autostart and the keys it types are not part of a snapshot. */
int frontend_autostart_busy(void)
{
   return autostart_in_progress() || !kbdbuf_queue_is_empty();
}

/* C128: which picture is shown, 40 = VIC-II, 80 = VDC; 0 only asks. Both chips always run. 0 on other machines. */
int frontend_columns(int columns)
{
#ifdef __X128__
   extern int is_vdc(void);
   extern int set_vdc(int enabled);
   if (columns)
      set_vdc(columns == 80);
   return is_vdc() ? 80 : 40;
#else
   return 0;
#endif
}

/* C128: libretro knows one picture, but both chips draw all the time. patches/vice-debug.patch passes the one that is not
   shown to frontend_hidden_picture, which keeps it in the same pixel format. Index 0 = VIC-II, 1 = VDC. */
#ifdef __X128__
#define HIDDEN_PIXELS (1024 * 512) /* the VDC needs about 860 x 310 */
extern unsigned short int pix_bytes; /* libretro-core.c */
int frontend_main_picture = 0; /* whose picture is in retro_bmp; follows frontend_columns with the next refresh */
static struct { unsigned int w, h; uint32_t pixels[HIDDEN_PIXELS]; } hidden[2];

void frontend_hidden_picture(struct video_canvas_s *canvas, unsigned int xs, unsigned int ys,
      unsigned int xi, unsigned int yi, unsigned int w, unsigned int h)
{
   const int i = canvas->index;
   if (i < 0 || i > 1 || !w || !h || w * h * pix_bytes > sizeof(hidden[i].pixels))
      return;
   hidden[i].w = w;
   hidden[i].h = h;
   video_canvas_render(canvas, (uint8_t *)hidden[i].pixels, w, h, xs, ys, xi, yi, w * pix_bytes);
}
#endif

/* Picture of the VIC-II (40) or VDC (80) as pointer, width, height. Pointer 0: it is the one that libretro passes on;
   width 0: there is none yet. */
void frontend_picture(int columns, uint32_t *out)
{
   out[0] = out[1] = out[2] = 0;
#ifdef __X128__
   {
      const int i = columns == 80;
      if (i == frontend_main_picture)
         return;
      out[0] = (uint32_t)(uintptr_t)hidden[i].pixels;
      out[1] = hidden[i].w;
      out[2] = hidden[i].h;
   }
#endif
}

#ifdef HAS_SPRITES
int frontend_debug_picture_count = 0;
unsigned int frontend_debug_sprites_begin = 0; /* x64sc: DMA begins in this line, the pointer is not read yet */
int frontend_debug_sprites_line = 0;

/* What the chip shows, 24 numbers each: picture, line, number of the sprite, x, address of its data, then what only this chip has. */
#define MAX_SPRITES_KEPT 1024
#define SPRITE_FIELDS 24
static int32_t sprites[MAX_SPRITES_KEPT][SPRITE_FIELDS];
static unsigned int sprite_count = 0;

static int rgb(int color)
{
   const palette_t *p = vicii.raster.canvas ? vicii.raster.canvas->palette : NULL;
   color &= 15;
   return p && (unsigned int)color < p->num_entries ? p->entries[color].red << 16 | p->entries[color].green << 8 | p->entries[color].blue : 0;
}

/* Called by the VIC-II when a sprite begins, one line above its first one: 5 flags (1 multicolour, 2 double width, 4 double height,
   8 behind the text), 6 to 8 the colours (its own, $d025, $d026), 9 to 11 the same as RGB, 12 the half of the RAM (C128). */
void frontend_debug_sprite(int i, unsigned int pointer)
{
   int32_t *s = sprites[sprite_count++ % MAX_SPRITES_KEPT];
   const uint8_t *r = vicii.regs;
   int c;
   s[0] = frontend_debug_picture_count;
#ifdef VICIISC
   s[1] = frontend_debug_sprites_line;
#else
   s[1] = vicii.raster.current_line;
#endif
   s[2] = i;
   s[3] = r[2 * i] | (r[0x10] >> i & 1) << 8;
   s[4] = vicii.vbank_phi1 + pointer * 64;
   s[5] = (r[0x1c] >> i & 1) | (r[0x1d] >> i & 1) << 1 | (r[0x17] >> i & 1) << 2 | (r[0x1b] >> i & 1) << 3;
   s[6] = r[0x27 + i] & 15;
   s[7] = r[0x25] & 15;
   s[8] = r[0x26] & 15;
   for (c = 0; c < 3; c++)
      s[9 + c] = rgb(s[6 + c]);
   s[12] = (int)((vicii.ram_base_phi1 - mem_ram) >> 16);
}

/* The sprites on the screen, oldest first: those of this picture, and below the beam those of the one before. */
int frontend_debug_sprites(int32_t *out, int max)
{
   unsigned int n = sprite_count < MAX_SPRITES_KEPT ? sprite_count : MAX_SPRITES_KEPT, i;
   int found = 0;
   const int picture = frontend_debug_picture_count;
#ifdef VICIISC
   const int line = vicii.raster_line;
#else
   const int line = vicii.raster.current_line;
#endif
   for (i = sprite_count - n; i != sprite_count && found < max; i++) {
      const int32_t *s = sprites[i % MAX_SPRITES_KEPT];
      if (s[0] == picture || (s[0] == picture - 1 && s[1] > line))
         memcpy(out + SPRITE_FIELDS * found++, s, sizeof(sprites[0]));
   }
   return found;
}
#else
int frontend_debug_sprites(int32_t *out, int max) { return 0; }
#endif
