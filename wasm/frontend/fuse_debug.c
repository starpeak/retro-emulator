/* Debugger access to Fuse, the counterpart of vice_debug.c with the same exports.

   retro_run() calls z80_do_opcodes() until the picture is complete. If the hook halts, both return at once, and the next call
   goes on at the same instruction (patches/fuse-debug.patch). */
#include <config.h>

#include <stdint.h>
#include <string.h>

#include <libretro.h>
#include <libspectrum.h>
#include <display.h>
#include <machine.h>
#include <memory_pages.h>
#include <phantom_typist.h>
#include <spectrum.h>
#include <tape.h>
#include <z80/z80.h>

enum { STOP_NONE = 0, STOP_STEP, STOP_BREAKPOINT, STOP_PAUSE, STOP_WATCH };

int frontend_debug_active = 0;
int frontend_debug_halted = STOP_NONE;
int frontend_debug_watching = 0; /* number of watched addresses */
double frontend_debug_frames = 0; /* T-states of the pictures before this one */

extern libspectrum_byte frontend_ula_port(void);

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

static void update_active(void)
{
   frontend_debug_active = stepping || frontend_debug_watching || breakpoint_count;
}

/* Called from the CPU loop. Returns 1 to halt before the instruction at pc. */
int frontend_debug_hook(libspectrum_word pc)
{
   if (access_count)
      frontend_debug_halted = STOP_WATCH;
   else if (z80.halted)
      return 0; /* HALT runs again and again until the interrupt: one instruction */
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

/* kind: 0 read, 1 write. For a write before it happens. */
void frontend_debug_access(libspectrum_word addr, int kind, libspectrum_byte value, libspectrum_byte old)
{
   access_t *a = accesses;
   if (!(watched[addr] & (kind ? 2 : 1)))
      return;
   /* INC (HL) and the like read and then write: one access. */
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

/* Between two calls of retro_run() the CPU always stands before an instruction. */
void frontend_debug_halt(void)
{
   if (frontend_debug_halted)
      return;
   frontend_debug_halted = STOP_PAUSE;
   stop_pc = z80.pc.w;
}

void frontend_debug_resume(void)
{
   frontend_debug_halted = STOP_NONE;
   if (!frontend_debug_active)
      stop_pc = NOWHERE; /* the hook will not run and forget it */
}

int frontend_debug_step(void)
{
   int pictures = 0;
   frontend_debug_halt();
   stepping = 1;
   update_active();
   frontend_debug_resume();
   /* HALT without interrupts never ends. */
   while (!frontend_debug_halted && pictures++ < 4)
      retro_run();
   stepping = 0;
   update_active();
   if (!frontend_debug_halted) {
      frontend_debug_halt();
      frontend_debug_halted = STOP_STEP;
   }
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

/* pc, a, f, b, c, d, e, h, l, ix, iy, sp, bc, de, hl, af, then the other set af, bc, de, hl, then i, r, interrupt mode, interrupts
   enabled; at last line and T-state within it, both counted from the interrupt */
void frontend_debug_registers(int32_t *out)
{
   const int line = machine_current->timings.tstates_per_line;
   const int32_t all[] = {
      z80.pc.w, z80.af.b.h, z80.af.b.l, z80.bc.b.h, z80.bc.b.l, z80.de.b.h, z80.de.b.l, z80.hl.b.h, z80.hl.b.l,
      z80.ix.w, z80.iy.w, z80.sp.w, z80.bc.w, z80.de.w, z80.hl.w, z80.af.w, z80.af_.w, z80.bc_.w, z80.de_.w, z80.hl_.w,
      z80.i, (z80.r7 & 0x80) | (z80.r & 0x7f), z80.im, z80.iff1, (int32_t)(tstates / line), (int32_t)(tstates % line) };
   memcpy(out, all, sizeof(all));
}

/* Same order as frontend_debug_registers, only 0 to 23. */
void frontend_debug_set_register(int index, int value)
{
   libspectrum_byte *const small[] = { &z80.af.b.h, &z80.af.b.l, &z80.bc.b.h, &z80.bc.b.l, &z80.de.b.h, &z80.de.b.l, &z80.hl.b.h, &z80.hl.b.l };
   libspectrum_word *const large[] = { &z80.ix.w, &z80.iy.w, &z80.sp.w, &z80.bc.w, &z80.de.w, &z80.hl.w, &z80.af.w, &z80.af_.w, &z80.bc_.w, &z80.de_.w, &z80.hl_.w };
   frontend_debug_halt();
   if (index == 0) {
      z80.pc.w = stop_pc = value & 0xffff;
      z80.halted = 0;
   } else if (index <= 8)
      *small[index - 1] = value;
   else if (index <= 19)
      *large[index - 9] = value;
   else if (index == 20)
      z80.i = value;
   else if (index == 21)
      z80.r = z80.r7 = value & 0xff;
   else if (index == 22)
      z80.im = value > 2 ? 2 : value;
   else if (index == 23)
      z80.iff1 = z80.iff2 = value != 0;
}

double frontend_debug_clock(void) { return frontend_debug_frames + tstates; }

/* What was last written to the ports, most of which the CPU cannot read: $fe, $7ffd, $1ffd, the chosen register of the AY, its 16
   registers, then the page of RAM that is shown. */
#define CHIP_REGISTERS 21
static void chip_registers(uint8_t *r)
{
   r[0] = frontend_ula_port();
   r[1] = machine_current->ram.last_byte;
   r[2] = machine_current->ram.last_byte2;
   r[3] = machine_current->ay.current_register;
   memcpy(r + 4, machine_current->ay.registers, 16);
   r[20] = memory_current_screen;
}

/* bank: 0 = as the CPU sees it, 1 = the same without the ROM, 2 = the ROM with the BASIC of the 48K, 6 = what was written to the ports, others as 0.
   No side effects. */
void frontend_debug_peek(int bank, unsigned int addr, unsigned int len, uint8_t *out)
{
   unsigned int i;
   uint8_t regs[CHIP_REGISTERS];
   const int capabilities = machine_current->capabilities;
   const int basic = capabilities & LIBSPECTRUM_MACHINE_CAPABILITY_PLUS3_MEMORY ? 3 : capabilities & LIBSPECTRUM_MACHINE_CAPABILITY_128_MEMORY ? 1 : 0;
   if (bank == 6)
      chip_registers(regs);
   for (i = 0; i < len; i++) {
      const uint16_t a = (uint16_t)(addr + i);
      const memory_page *page = bank == 2 && a < 0x4000 ? &memory_map_rom[basic * MEMORY_PAGES_IN_16K + (a >> MEMORY_PAGE_SIZE_LOGARITHM)] : &memory_map_read[a >> MEMORY_PAGE_SIZE_LOGARITHM];
      out[i] = bank == 6 ? (a < CHIP_REGISTERS ? regs[a] : 0)
         : bank == 1 && page->source != memory_source_ram ? 0
         : page->page[a & MEMORY_PAGE_SIZE_MASK];
   }
}

/* Writes like the CPU, so the ROM stays as it is and the picture shows it. */
void frontend_debug_poke(int bank, unsigned int addr, unsigned int len, const uint8_t *in)
{
   const int watching = frontend_debug_watching;
   unsigned int i;
   (void)bank;
   frontend_debug_watching = 0;
   for (i = 0; i < len; i++)
      writebyte_internal((libspectrum_word)(addr + i), in[i]);
   frontend_debug_watching = watching;
}

/* LOAD is typed, or a tape is being loaded. */
int frontend_autostart_busy(void)
{
   return phantom_typist_is_active() || tape_is_playing();
}
