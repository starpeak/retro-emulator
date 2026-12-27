/* Debugger access to Atari800, the counterpart of vice_debug.c with the same exports.

   A picture is computed in one call, retro_run() > Atari800_Frame() > ANTIC_Frame() > CPU_GO(). If the hook halts, all of
   them return at once, and the next call goes on at the same instruction (patches/atari-debug.patch). */
#include "config.h"

#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "antic.h"
#include "atari.h"
#include "binload.h"
#include "cpu.h"
#include "gtia.h"
#include "libretro.h"
#include "memory.h"
#include "pia.h"
#include "pokey.h"

enum { STOP_NONE = 0, STOP_STEP, STOP_BREAKPOINT, STOP_PAUSE, STOP_WATCH, STOP_LIST = 6 }; /* 5: parts of a program, only on the Amiga */

int frontend_debug_active = 0;
int frontend_debug_halted = STOP_NONE;
int frontend_debug_watching = 0; /* number of watched addresses */
int frontend_frame_resume = 0;

static int stepping = 0;
static int breakpoint_count = 0;
static uint8_t breakpoints[0x10000];
static uint8_t watched[0x10000]; /* 1 read, 2 write */
/* The last stop was here: do not stop again right away when resuming. */
#define NOWHERE 0x10000
static unsigned int stop_pc = NOWHERE;
static unsigned int current_pc = 0;

#define MAX_ACCESSES 16
typedef struct { int32_t addr, kind, value, old, pc; } access_t;
static access_t accesses[MAX_ACCESSES]; /* since the last frontend_debug_take_accesses() */
static int access_count = 0;

/* Breakpoints for ANTIC in the display list, with the exports that the copper of the Amiga has. */
static uint8_t list_breakpoints[0x10000];
static int list_count = 0;
static unsigned int list_reached = NOWHERE;
static UWORD list_at = 0; /* the instruction that is shown */

static void update_active(void)
{
   frontend_debug_active = stepping || frontend_debug_watching || breakpoint_count || list_count;
}

/* Called by antic.c when it reads an instruction, at the beginning of its first line. The CPU halts before its next one. */
void frontend_debug_display_list(UWORD addr)
{
   list_at = addr;
   if (list_breakpoints[addr] && list_reached == NOWHERE)
      list_reached = addr;
}

void frontend_debug_copper_breakpoint(unsigned int addr, int on)
{
   addr &= 0xffff;
   on = on != 0;
   list_count += on - list_breakpoints[addr];
   list_breakpoints[addr] = (uint8_t)on;
   if (!list_count)
      list_reached = NOWHERE;
   update_active();
}

/* Which breakpoint ANTIC has reached, ~0: none. The CPU does not run on until this was asked. */
unsigned int frontend_debug_copper_reached(void)
{
   const unsigned int addr = list_reached;
   list_reached = NOWHERE;
   return addr == NOWHERE ? ~0u : addr;
}

/* Called from the CPU loop. Returns 1 to halt before the instruction at pc. */
int frontend_debug_hook(UWORD pc)
{
   if (access_count)
      frontend_debug_halted = STOP_WATCH;
   else if (list_reached != NOWHERE)
      frontend_debug_halted = STOP_LIST;
   else if (pc == stop_pc)
      ;
   else if (breakpoints[pc])
      frontend_debug_halted = STOP_BREAKPOINT;
   else if (stepping)
      frontend_debug_halted = STOP_STEP;
   stop_pc = frontend_debug_halted ? pc : NOWHERE;
   current_pc = pc;
   return frontend_debug_halted != STOP_NONE;
}

/* kind: 0 read, 1 write, 9 write by the disk drive, whose data the emulator copies into memory at once. For a write before it
   happens. */
void frontend_debug_access(UWORD addr, int kind, UBYTE value, UBYTE old)
{
   access_t *a = accesses;
   if (!(watched[addr] & (kind ? 2 : 1)))
      return;
   /* INC and the like read and then write: one access. */
   while (a < accesses + access_count && !(a->addr == addr && a->pc == (int32_t)current_pc))
      a++;
   if (a == accesses + access_count) {
      if (access_count == MAX_ACCESSES)
         return;
      access_count++;
      a->addr = addr;
      a->pc = current_pc;
      a->old = old;
   }
   a->kind = kind;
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

/* addr, kind, value, value before, pc of the instruction; five numbers each. Returns how many and forgets them. */
int frontend_debug_take_accesses(int32_t *out)
{
   int n = access_count;
   memcpy(out, accesses, n * sizeof(access_t));
   access_count = 0;
   return n;
}

int frontend_debug_state(void) { return frontend_debug_halted; }

/* Between two calls of retro_run() the CPU always stands before an instruction with its registers stored. */
void frontend_debug_halt(void)
{
   if (frontend_debug_halted)
      return;
   frontend_debug_halted = STOP_PAUSE;
   stop_pc = CPU_regPC;
}

void frontend_debug_resume(void)
{
   frontend_debug_halted = STOP_NONE;
   if (!frontend_debug_active)
      stop_pc = NOWHERE; /* the hook will not run and forget it */
}

int frontend_debug_step(void)
{
   frontend_debug_halt();
   stepping = 1;
   update_active();
   frontend_debug_resume();
   while (!frontend_debug_halted)
      retro_run();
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

/* pc, a, x, y, sp, p, raster line, cycle within the line */
void frontend_debug_registers(int32_t *out)
{
   CPU_GetStatus();
   out[0] = CPU_regPC;
   out[1] = CPU_regA;
   out[2] = CPU_regX;
   out[3] = CPU_regY;
   out[4] = CPU_regS;
   out[5] = CPU_regP;
   out[6] = ANTIC_ypos;
   out[7] = ANTIC_XPOS;
}

/* Same order as frontend_debug_registers, only 0 to 5. */
void frontend_debug_set_register(int index, int value)
{
   frontend_debug_halt();
   switch (index) {
      case 0: CPU_regPC = stop_pc = value & 0xffff; break;
      case 1: CPU_regA = value; break;
      case 2: CPU_regX = value; break;
      case 3: CPU_regY = value; break;
      case 4: CPU_regS = value; break;
      case 5: CPU_regP = value | 0x30; CPU_PutStatus(); break;
   }
}

double frontend_debug_clock(void) { return (double)ANTIC_CPU_CLOCK; }

/* The display list as the picture began, because ANTIC counts its register up. */
UWORD frontend_display_list = 0;

/* What was last written to the chips; most of it the CPU cannot read. In the order of the registers: from 0 GTIA ($d000), from
   32 POKEY ($d200), from 48 PIA ($d300), from 64 ANTIC ($d400); then the address in the display list that is shown. */
static void chip_registers(uint8_t *r)
{
   const uint8_t gtia[] = {
      GTIA_HPOSP0, GTIA_HPOSP1, GTIA_HPOSP2, GTIA_HPOSP3, GTIA_HPOSM0, GTIA_HPOSM1, GTIA_HPOSM2, GTIA_HPOSM3,
      GTIA_SIZEP0, GTIA_SIZEP1, GTIA_SIZEP2, GTIA_SIZEP3, GTIA_SIZEM, GTIA_GRAFP0, GTIA_GRAFP1, GTIA_GRAFP2, GTIA_GRAFP3,
      GTIA_GRAFM, GTIA_COLPM0, GTIA_COLPM1, GTIA_COLPM2, GTIA_COLPM3, GTIA_COLPF0, GTIA_COLPF1, GTIA_COLPF2, GTIA_COLPF3,
      GTIA_COLBK, GTIA_PRIOR, GTIA_VDELAY, GTIA_GRACTL };
   int i;
   memset(r, 0, 82);
   memcpy(r, gtia, sizeof(gtia));
   for (i = 0; i < 4; i++) {
      r[32 + 2 * i] = POKEY_AUDF[i];
      r[33 + 2 * i] = POKEY_AUDC[i];
   }
   r[40] = POKEY_AUDCTL[0];
   r[46] = POKEY_IRQEN;
   r[47] = POKEY_SKCTL;
   r[48] = PIA_PORTA;
   r[49] = PIA_PORTB;
   r[64] = ANTIC_DMACTL;
   r[65] = ANTIC_CHACTL;
   r[66] = frontend_display_list & 0xff;
   r[67] = frontend_display_list >> 8;
   r[68] = ANTIC_HSCROL;
   r[69] = ANTIC_VSCROL;
   r[71] = ANTIC_PMBASE;
   r[73] = ANTIC_CHBASE;
   r[78] = ANTIC_NMIEN;
   r[80] = list_at & 0xff;
   r[81] = list_at >> 8;
}

/* The RAM below BASIC and the operating system of the XL and XE. */
static uint8_t ram_byte(uint16_t addr)
{
   extern UBYTE under_atarixl_os[16384], under_cartA0BF[8192];
   if (MEMORY_attrib[addr] == MEMORY_ROM && Atari800_machine_type == Atari800_MACHINE_XLXE) {
      if (addr >= 0xc000)
         return under_atarixl_os[addr - 0xc000];
      if (addr >= 0xa000)
         return under_cartA0BF[addr - 0xa000];
   }
   return MEMORY_mem[addr];
}

/* bank: 0 = as the CPU sees it, 1 = RAM, 2 = ROM, 6 = the registers of the chips as they were written, 3 to 5, 7 and 8 as 0.
   No side effects. */
void frontend_debug_peek(int bank, unsigned int addr, unsigned int len, uint8_t *out)
{
   unsigned int i;
   uint8_t regs[82];
   if (bank == 6)
      chip_registers(regs);
   for (i = 0; i < len; i++) {
      const uint16_t a = (uint16_t)(addr + i);
      out[i] = bank == 6 ? (a < sizeof(regs) ? regs[a] : 0)
         : bank == 1 ? ram_byte(a)
         : bank == 2 && a >= 0xc000 && (a < 0xd000 || a >= 0xd800) && Atari800_machine_type == Atari800_MACHINE_XLXE ? MEMORY_os[a - 0xc000]
         : MEMORY_SafeGetByte(a);
   }
}

/* Writes like the CPU and thus also reaches the registers. */
void frontend_debug_poke(int bank, unsigned int addr, unsigned int len, const uint8_t *in)
{
   unsigned int i;
   (void)bank;
   for (i = 0; i < len; i++) {
      const uint16_t a = (uint16_t)(addr + i);
      MEMORY_PutByte(a, in[i]);
   }
}

/* The operating system boots, or a program with several parts is still loading. */
int frontend_autostart_busy(void)
{
   return BINLOAD_start_binloading || BINLOAD_bin_file != NULL;
}
