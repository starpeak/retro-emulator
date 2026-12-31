/* Debugger access to PUAE, the counterpart of vice_debug.c with the same exports. patches/puae-debug.patch calls the
   hook at the end of do_specialties(), which every CPU loop of PUAE passes between two instructions as long as a special
   flag is set; while the debugger is active, SPCFLAG_BRK is kept set for this. Interrupts have been processed by then.

   m68k_go() returns if the hook halts, and also at the end of a picture. */
#include "sysconfig.h"
#include "sysdeps.h"

#include "options.h"
#include "memory.h"
#include "custom.h"
#include "drawing.h"
#include "blitter.h"
#include "newcpu.h"
#include "events.h"
#include "disasm.h"
#include "savestate.h"
#include "uae.h"

extern bool libretro_runloop_active;
extern int m68k_go(int may_quit, int resume);

enum { STOP_NONE = 0, STOP_STEP, STOP_BREAKPOINT, STOP_PAUSE, STOP_WATCH, STOP_SECTION, STOP_COPPER };

int frontend_debug_active = 0; /* 0: the hook costs only this check */
static int halted = STOP_NONE;
static int stepping = 0;

/* A few breakpoints at 32 bit addresses; most addresses are ruled out by the filter. */
#define MAX_BREAKPOINTS 4096
static uae_u32 breakpoints[MAX_BREAKPOINTS];
static int breakpoint_count = 0;
static uae_u8 filter[0x10000];
#define FILTER(pc) filter[((pc) >> 1) & 0xffff]

/* The last stop was here: do not stop again right away when resuming. */
static uae_u32 stop_pc = 1;
static evt_t stop_cycles = 0;

/* Parts of a program that the operating system loads somewhere: recognised by their first instructions once they are
   executed. */
#define MAX_SECTIONS 16
#define MAX_SIGNATURE 32
static struct { int length; uae_u8 bytes[MAX_SIGNATURE], mask[MAX_SIGNATURE]; } sections[MAX_SECTIONS];
static int sections_left = 0;
static int section_found = -1;

/* Watched ranges. The memory banks they are in get other access functions, so there is no cost without them.
   The blitter and the disk write through a function pointer of their own, see dma_wput. What DMA reads and the prefetch of
   instructions do not come through here. */
#define MAX_WATCHES 256
#define MAX_WRAPPED 32
#define MAX_ACCESSES 16
static struct { uae_u32 addr, len; int mode; } watches[MAX_WATCHES]; /* mode: 1 read, 2 write */
static int watch_count = 0;
static struct { int index; addrbank *original; addrbank bank; } wrapped[MAX_WRAPPED];
static int wrapped_count = 0;
typedef struct { int32_t addr, kind, value, old, pc; } access_t; /* kind: 1 write, 2 by the blitter, 4 started by the copper, 8 by the disk, size in bits 8 to 15 */
static access_t accesses[MAX_ACCESSES];
static int access_count = 0;
static uae_u32 current_pc = 0; /* the instruction that is being executed; regs.instruction_pc is not kept by every CPU loop */

/* Breakpoints for the copper. It runs along between two instructions of the CPU, which halts behind the one during which
   the copper got there. */
#define MAX_COPPER 256
#define NOWHERE 0xffffffff
static uae_u32 copper_breakpoints[MAX_COPPER];
int frontend_debug_copper_active = 0; /* how many */
static uae_u32 copper_reached = NOWHERE;

/* The next instruction is to be executed, whatever is set at its address. */
static void stop_here(void)
{
   stop_pc = m68k_getpc();
   stop_cycles = get_cycles();
}

static void update_active(void)
{
   frontend_debug_active = halted || stepping || breakpoint_count || sections_left || watch_count || frontend_debug_copper_active;
   if (frontend_debug_active)
      set_special(SPCFLAG_BRK);
}

static uae_u32 mask_address(uae_u32 addr)
{
   return currprefs.address_space_24 ? addr & 0xffffff : addr;
}

/* --- Memory without side effects */

static uae_u8 custom_registers[8 + 512 + 64];

static void read_custom(void)
{
   size_t len;
   int i;
   save_custom(&len, custom_registers, 1); /* chipset mask, then $dff000 to $dff1ff, also what the CPU cannot read */
   for (i = 0; i < 4; i++) { /* those of Paula come from somewhere else */
      static uae_u8 a[100];
      uae_u8 *r = custom_registers + 4 + 0xa0 + i * 16;
      save_audio(i, &len, a);
      memcpy(r, a + 12, 4);     /* AUDxLC */
      memcpy(r + 4, a + 4, 2);  /* AUDxLEN */
      memcpy(r + 6, a + 8, 2);  /* AUDxPER */
      r[8] = 0;
      r[9] = a[1];              /* AUDxVOL */
      memcpy(r + 10, a + 10, 2); /* AUDxDAT */
   }
}

static const uae_u8 *memory_at(uae_u32 addr)
{
   addrbank *bank = &get_mem_bank(addr);
   return (bank->flags & (ABFLAG_RAM | ABFLAG_ROM)) && bank->check(addr, 1) ? bank->xlateaddr(addr) : NULL;
}

/* custom: read_custom() was called */
static uae_u8 peek_byte(uae_u32 addr)
{
   const uae_u8 *p;
   addr = mask_address(addr);
   p = memory_at(addr);
   if (p)
      return *p;
   if (addr >= 0xdff000 && addr < 0xdff200)
      return custom_registers[4 + (addr & 0x1ff)];
   if (addr >= 0xbfd000 && addr < 0xbff000) {
      /* CIA A at odd addresses from $bfe001 on, CIA B at even ones from $bfd000 on. Reading ICR would clear it. */
      static uae_u8 cia[1000];
      const int number = !(addr & 1);
      size_t len;
      if (((addr >> 12) & 1) != (uae_u32)number)
         return 0xff;
      save_cia(number, &len, cia);
      return cia[(addr >> 8) & 15];
   }
   return 0xff;
}

static uae_u32 peek(uae_u32 addr, int size)
{
   uae_u32 v = 0;
   while (size--)
      v = (v << 8) | peek_byte(addr++);
   return v;
}

/* bank 6: the custom chips, 512 bytes, then 4 bytes chipset (1 ECS Agnus, 2 ECS Denise, 4 AGA) and
   4 bytes where the copper reads next. Others: as the CPU sees it. */
void frontend_debug_peek(int bank, unsigned int addr, unsigned int len, uint8_t *out)
{
   unsigned int i;
   const uae_u32 copper = get_copper_address(-1);
   read_custom();
   for (i = 0; i < len; i++) {
      if (bank != 6)
         out[i] = peek_byte(addr + i);
      else if (addr + i < 512)
         out[i] = custom_registers[4 + addr + i];
      else if (addr + i < 516)
         out[i] = custom_registers[addr + i - 512];
      else
         out[i] = addr + i < 520 ? copper >> (8 * (519 - addr - i)) : 0;
   }
}

/* Like the CPU, in words where possible because the custom chips know nothing else. */
void frontend_debug_poke(int bank, unsigned int addr, unsigned int len, const uint8_t *in)
{
   unsigned int i = 0;
   while (i < len) {
      if (!((addr + i) & 1) && i + 1 < len) {
         put_word(mask_address(addr + i), (in[i] << 8) | in[i + 1]);
         i += 2;
      } else {
         put_byte(mask_address(addr + i), in[i]);
         i++;
      }
   }
   /* The next instructions may already be in the CPU. */
   if (halted && libretro_runloop_active) {
      fill_prefetch(); /* takes cycles */
      stop_here();
   }
}

/* --- Data breakpoints */

static addrbank *original_bank(uae_u32 addr)
{
   int i;
   for (i = 0; i < wrapped_count; i++)
      if (wrapped[i].index == (int)bankindex(addr))
         return wrapped[i].original;
   return &dummy_bank;
}

static void note(uae_u32 addr, int size, int write, uae_u32 value, uae_u32 old)
{
   int i;
   for (i = 0; i < watch_count; i++)
      if ((watches[i].mode & (write ? 2 : 1)) && addr < watches[i].addr + watches[i].len && addr + size > watches[i].addr)
         break;
   if (i == watch_count)
      return;
   for (i = 0; i < access_count; i++) {
      access_t *a = &accesses[i];
      const int had = a->kind >> 8;
      if (a->pc != (int32_t)current_pc)
         continue;
      if (a->addr == (int32_t)addr && had == size) { /* read, changed, written: one access */
         if (!write)
            return;
         if (a->kind & 1)
            old = a->old;
         a->kind = 1 | (size << 8);
         a->value = value;
         a->old = old;
         return;
      }
      if ((a->kind & 1) == write && size == 2 && had == 2) { /* the 68000 moves longwords in two halves, in either order */
         if (a->addr + 2 == (int32_t)addr) {
            a->value = (a->value << 16) | value;
            a->old = (a->old << 16) | old;
         } else if (a->addr == (int32_t)addr + 2) {
            a->value = (value << 16) | (a->value & 0xffff);
            a->old = (old << 16) | (a->old & 0xffff);
            a->addr = addr;
         } else
            continue;
         a->kind = write | (4 << 8);
         return;
      }
   }
   if (access_count < MAX_ACCESSES) {
      access_t *a = &accesses[access_count++];
      a->addr = addr;
      a->kind = write | (size << 8);
      a->value = value;
      a->old = old;
      a->pc = current_pc;
   }
}

#define WATCHED_GET(name, get, size) \
static uae_u32 REGPARAM2 name(uaecptr addr) \
{ \
   uae_u32 v = original_bank(addr)->get(addr); \
   note(mask_address(addr), size, 0, v, v); \
   return v; \
}
#define WATCHED_PUT(name, put, size) \
static void REGPARAM2 name(uaecptr addr, uae_u32 v) \
{ \
   uae_u32 old; \
   if (addr >= 0xdff000 && addr < 0xdff200) \
      read_custom(); \
   old = peek(addr, size); \
   original_bank(addr)->put(addr, v); \
   note(mask_address(addr), size, 1, size == 4 ? v : v & ((1u << (size * 8)) - 1), old); \
}
WATCHED_GET(watched_lget, lget, 4)
WATCHED_GET(watched_wget, wget, 2)
WATCHED_GET(watched_bget, bget, 1)
WATCHED_PUT(watched_lput, lput, 4)
WATCHED_PUT(watched_wput, wput, 2)
WATCHED_PUT(watched_bput, bput, 1)

/* The last blits, as the registers were when they started. */
#define MAX_BLITS 2048
#define BLIT_FIELDS 24
static int32_t blits[MAX_BLITS][BLIT_FIELDS];
static unsigned int blit_count = 0;

/* Called by do_blitter. pc: of the copper behind its instruction, that of the CPU may already be further. */
void frontend_debug_blit(int copper, uaecptr pc)
{
   int32_t *b = blits[blit_count++ % MAX_BLITS];
   *b++ = copper ? pc - 4 : regs.instruction_pc;
   *b++ = copper;
   *b++ = vsync_counter;
   *b++ = vpos;
   *b++ = bltcon0;
   *b++ = bltcon1;
   *b++ = blt_info.bltafwm;
   *b++ = blt_info.bltalwm;
   *b++ = bltapt;
   *b++ = bltbpt;
   *b++ = bltcpt;
   *b++ = bltdpt;
   *b++ = blt_info.bltamod;
   *b++ = blt_info.bltbmod;
   *b++ = blt_info.bltcmod;
   *b++ = blt_info.bltdmod;
   *b++ = blt_info.hblitsize;
   *b++ = blt_info.vblitsize;
   *b++ = blt_info.bltadat;
   *b++ = blt_info.bltbdat;
   *b++ = blt_info.bltcdat;
   *b++ = (dmacon & (DMA_MASTER | DMA_BLITTER)) == (DMA_MASTER | DMA_BLITTER);
}

/* The last ones, oldest first, 24 numbers each; returns how many. */
int frontend_debug_blits(int32_t *out, int max)
{
   unsigned int n = blit_count < MAX_BLITS ? blit_count : MAX_BLITS, i;
   if (n > (unsigned int)max)
      n = max;
   for (i = 0; i < n; i++)
      memcpy(out + i * BLIT_FIELDS, blits[(blit_count - n + i) % MAX_BLITS], sizeof(blits[0]));
   return n;
}

/* Number of the picture, as in the third field of a blit. */
int frontend_debug_picture(void) { return vsync_counter; }

static void (REGPARAM3 *original_dma_wput)(uaecptr, uae_u32) REGPARAM = NULL;

/* Written by DMA. Not put together with the word next to it, so that every access has its place. */
static void REGPARAM2 dma_wput(uaecptr addr, uae_u32 v)
{
   int i;
   for (i = 0; i < watch_count; i++)
      if ((watches[i].mode & 2) && addr < watches[i].addr + watches[i].len && addr + 2 > watches[i].addr)
         break;
   if (i < watch_count && access_count < MAX_ACCESSES) {
      const int32_t *b = blits[(blit_count - 1) % MAX_BLITS];
      access_t *a = &accesses[access_count++];
      uae_u32 disk;
      read_custom();
      disk = (custom_registers[4 + 0x20] << 24) | (custom_registers[4 + 0x21] << 16) | (custom_registers[4 + 0x22] << 8) | custom_registers[4 + 0x23];
      a->addr = addr;
      a->old = peek(addr, 2);
      a->value = v & 0xffff;
      if (!blit_count || addr == disk || addr + 2 == disk) {
         a->kind = 1 | 8 | (2 << 8);
         a->pc = current_pc;
      } else {
         a->kind = 1 | 2 | (b[1] ? 4 : 0) | (2 << 8);
         a->pc = b[0];
      }
   }
   original_dma_wput(addr, v);
}

/* Again before every instruction, because a reset, a restored state or the overlay of the ROM maps the banks anew. */
static void wrap_banks(void)
{
   int i;
   if (chipmem_wput_indirect != dma_wput) {
      original_dma_wput = chipmem_wput_indirect;
      chipmem_wput_indirect = dma_wput;
   }
   for (i = 0; i < wrapped_count; i++) {
      addrbank *now = mem_banks[wrapped[i].index];
      if (now == &wrapped[i].bank)
         continue;
      wrapped[i].original = now;
      wrapped[i].bank = *now;
      wrapped[i].bank.lget = watched_lget;
      wrapped[i].bank.wget = watched_wget;
      wrapped[i].bank.bget = watched_bget;
      wrapped[i].bank.lput = watched_lput;
      wrapped[i].bank.wput = watched_wput;
      wrapped[i].bank.bput = watched_bput;
      mem_banks[wrapped[i].index] = &wrapped[i].bank;
   }
}

static void unwrap_banks(void)
{
   int i;
   if (chipmem_wput_indirect == dma_wput)
      chipmem_wput_indirect = original_dma_wput;
   for (i = 0; i < wrapped_count; i++)
      if (mem_banks[wrapped[i].index] == &wrapped[i].bank)
         mem_banks[wrapped[i].index] = wrapped[i].original;
   wrapped_count = 0;
}

void frontend_debug_unwatch_all(void)
{
   unwrap_banks();
   watch_count = access_count = 0;
   update_active();
}

/* mode: 1 read, 2 write, 3 both. Returns 0 if there are too many. */
int frontend_debug_watch_range(unsigned int addr, unsigned int len, int mode)
{
   uae_u32 bank;
   if (watch_count == MAX_WATCHES || !len)
      return 0;
   for (bank = bankindex(addr); bank <= bankindex(addr + len - 1); bank++) {
      int i = 0;
      while (i < wrapped_count && wrapped[i].index != (int)bank)
         i++;
      if (i < wrapped_count)
         continue;
      if (wrapped_count == MAX_WRAPPED)
         return 0;
      wrapped[wrapped_count++].index = bank;
   }
   watches[watch_count].addr = addr;
   watches[watch_count].len = len;
   watches[watch_count++].mode = mode;
   if (libretro_runloop_active)
      wrap_banks();
   update_active();
   return 1;
}

int frontend_debug_take_accesses(int32_t *out)
{
   int n = access_count;
   memcpy(out, accesses, n * sizeof(access_t));
   access_count = 0;
   return n;
}

/* --- Copper */

/* Called by custom.c when an instruction of the copper has been executed. */
void frontend_debug_copper_at(uaecptr addr)
{
   int i;
   if (copper_reached == NOWHERE)
      for (i = 0; i < frontend_debug_copper_active; i++)
         if (copper_breakpoints[i] == addr)
            copper_reached = addr;
}

void frontend_debug_copper_breakpoint(unsigned int addr, int on)
{
   int i = 0;
   while (i < frontend_debug_copper_active && copper_breakpoints[i] != addr)
      i++;
   if (on && i == frontend_debug_copper_active && i < MAX_COPPER)
      copper_breakpoints[frontend_debug_copper_active++] = addr;
   else if (!on && i < frontend_debug_copper_active)
      copper_breakpoints[i] = copper_breakpoints[--frontend_debug_copper_active];
   if (!frontend_debug_copper_active)
      copper_reached = NOWHERE;
   update_active();
}

/* Which breakpoint the copper has reached, ~0: none. The CPU does not run on until this was asked. */
unsigned int frontend_debug_copper_reached(void)
{
   const uae_u32 addr = copper_reached;
   copper_reached = NOWHERE;
   return addr;
}

/* --- Sections */

/* mask: 0 for the bits that the loader changes. */
static int same(const uae_u8 *p, const uint8_t *bytes, const uint8_t *mask, int length)
{
   int i;
   for (i = 0; i < length; i++)
      if ((p[i] ^ bytes[i]) & mask[i])
         return 0;
   return 1;
}

/* length 0 removes it */
void frontend_debug_section(int index, const uint8_t *bytes, const uint8_t *mask, int length)
{
   if (index < 0 || index >= MAX_SECTIONS)
      return;
   if (length > MAX_SIGNATURE)
      length = MAX_SIGNATURE;
   sections_left += (length > 0) - (sections[index].length > 0);
   sections[index].length = length;
   memcpy(sections[index].bytes, bytes, length);
   memcpy(sections[index].mask, mask, length);
   update_active();
}

/* Which one the CPU has reached; it is no longer looked for. */
int frontend_debug_section_found(void) { return section_found; }

static int section_at(uae_u32 pc)
{
   int i;
   addrbank *bank = &get_mem_bank(pc);
   const uae_u8 *p;
   if (!(bank->flags & ABFLAG_RAM) || !bank->check(pc, MAX_SIGNATURE))
      return -1;
   p = bank->xlateaddr(pc);
   for (i = 0; i < MAX_SECTIONS; i++)
      if (sections[i].length && same(p, sections[i].bytes, sections[i].mask, sections[i].length))
         return i;
   return -1;
}

/* Where these bytes are in RAM, from this address on; ~0: nowhere. For programs that already run. */
unsigned int frontend_debug_find(unsigned int from, const uint8_t *bytes, const uint8_t *mask, int length)
{
   const uae_u32 banks = currprefs.address_space_24 ? 256 : MEMORY_BANKS;
   uae_u32 i;
   for (i = bankindex(from); i < banks; i++) {
      uae_u32 addr = i << 16, end = addr + 0x10000;
      addrbank *bank = mem_banks[i];
      if (!(bank->flags & ABFLAG_RAM) || !bank->check(addr, 0x10000))
         continue;
      /* Chip memory appears several times if there is less than 2 MB. */
      if ((bank->flags & ABFLAG_CHIPRAM) && addr >= chipmem_bank.allocated_size)
         continue;
      for (addr = addr < from ? from : addr; addr < end; addr += 2) {
         if (!bank->check(addr, length))
            break;
         if (same(bank->xlateaddr(addr), bytes, mask, length))
            return addr;
      }
   }
   return ~0u;
}

/* --- Running */

/* Called between two instructions. Returns 1 to halt. */
int frontend_debug_hook(void)
{
   const uae_u32 pc = m68k_getpc();
   if (savestate_state || quit_program) {
      /* A reset or a loaded state takes effect at the end of the picture. Until then the CPU has to run, but nothing of
         that is of interest; the hook is called again before the first instruction afterwards. */
      access_count = 0;
      copper_reached = NOWHERE;
      return 0;
   }
   if (halted)
      return 1;
   if (wrapped_count)
      wrap_banks();
   if (access_count)
      halted = STOP_WATCH;
   else if (copper_reached != NOWHERE)
      halted = STOP_COPPER;
   else if ((pc == stop_pc && get_cycles() == stop_cycles) || regs.stopped) {
      current_pc = pc;
      return 0; /* STOP waits for an interrupt; the step ends there */
   } else if (sections_left && (section_found = section_at(pc)) >= 0) {
      sections[section_found].length = 0;
      sections_left--;
      halted = STOP_SECTION;
   } else if (FILTER(pc)) {
      int i;
      for (i = 0; i < breakpoint_count; i++)
         if (breakpoints[i] == pc)
            halted = STOP_BREAKPOINT;
   }
   if (!halted && stepping)
      halted = STOP_STEP;
   if (!halted) {
      current_pc = pc;
      return 0;
   }
   stop_pc = pc;
   stop_cycles = get_cycles();
   return 1;
}

int frontend_debug_state(void) { return halted; }

void frontend_debug_halt(void)
{
   if (halted)
      return;
   halted = STOP_PAUSE;
   update_active();
   /* Executes no instruction, but a state that was just loaded takes effect. */
   if (libretro_runloop_active) {
      m68k_go(1, 1);
      stop_here();
   }
}

void frontend_debug_resume(void)
{
   halted = STOP_NONE;
   update_active();
}

int frontend_debug_step(void)
{
   frontend_debug_halt();
   if (!libretro_runloop_active)
      return halted;
   stepping = 1;
   frontend_debug_resume();
   stop_here();
   /* STOP waits for an interrupt, possibly for ever: give up after two seconds. */
   for (int pictures = 0; !halted && pictures < 100; pictures++)
      m68k_go(1, 1);
   if (!halted)
      halted = STOP_STEP;
   stepping = 0;
   update_active();
   return halted;
}

void frontend_debug_breakpoint(unsigned int addr, int on)
{
   int i = 0;
   while (i < breakpoint_count && breakpoints[i] != addr)
      i++;
   if (on && i == breakpoint_count && i < MAX_BREAKPOINTS)
      breakpoints[breakpoint_count++] = addr;
   else if (!on && i < breakpoint_count)
      breakpoints[i] = breakpoints[--breakpoint_count];
   memset(filter, 0, sizeof(filter));
   for (i = 0; i < breakpoint_count; i++)
      FILTER(breakpoints[i]) = 1;
   update_active();
}

/* --- Registers: d0 to d7, a0 to a7, pc, sr, usp, ssp, vbr, then the position of the beam */

void frontend_debug_registers(int32_t *out)
{
   int i;
   MakeSR();
   for (i = 0; i < 16; i++)
      out[i] = regs.regs[i];
   out[16] = m68k_getpc();
   out[17] = regs.sr;
   out[18] = regs.s ? regs.usp : m68k_areg(regs, 7);
   out[19] = !regs.s ? regs.isp : regs.m ? regs.msp : m68k_areg(regs, 7);
   out[20] = currprefs.cpu_model > 68000 ? regs.vbr : 0;
   out[21] = vpos;
   out[22] = current_hpos();
}

void frontend_debug_set_register(int index, int value)
{
   frontend_debug_halt();
   if (index < 16)
      regs.regs[index] = value;
   else if (index == 16) {
      m68k_setpc_normal(value & ~1);
      fill_prefetch();
      stop_here();
   } else if (index == 17) {
      regs.sr = value;
      MakeFromSR();
   } else if (index == 18) {
      if (regs.s) regs.usp = value; else m68k_areg(regs, 7) = value;
   } else if (index == 19) {
      if (!regs.s) regs.isp = value; else m68k_areg(regs, 7) = value;
   }
}

/* CPU clocks since power-on */
double frontend_debug_clock(void) { return (double)get_cycles() / CYCLE_UNIT * 2; }

/* Text of the instruction at addr, for the CPU that is emulated; returns its length in bytes. */
int frontend_debug_disassemble(unsigned int addr, char *out, int size)
{
   const int flags = disasm_flags;
   uaecptr next = addr + 2;
   out[0] = 0;
   addr = mask_address(addr);
   if (!memory_at(addr)) /* reading registers would have side effects */
      return 2;
   disasm_flags = DISASM_FLAG_LC_MNEMO | DISASM_FLAG_LC_REG | DISASM_FLAG_LC_SIZE | DISASM_FLAG_LC_HEX;
   disasm_init();
   m68k_disasm_2(out, size, addr, NULL, 0, &next, 1, NULL, NULL, 0xffffffff, 1);
   disasm_flags = flags;
   return next - addr;
}

/* What the chip shows, 24 numbers each: picture, line, number of the sprite, x, address of its data, then what only this chip has. */
#define MAX_SPRITES_KEPT 2048
#define SPRITE_FIELDS 24
static int32_t sprites[MAX_SPRITES_KEPT][SPRITE_FIELDS];
static unsigned int sprite_count = 0;

/* Called when the DMA of a sprite reaches its first line: 5 SPRxPOS, 6 SPRxCTL, 7 dots in a line, 8 to 23 its colours as RGB. */
void frontend_debug_sprite(int num, uaecptr data, uae_u16 pos, uae_u16 ctl, int width, const struct color_entry *colors, int base)
{
   int32_t *s = sprites[sprite_count++ % MAX_SPRITES_KEPT];
   int i;
   s[0] = vsync_counter;
   s[1] = vpos;
   s[2] = num;
   s[3] = (pos & 0xff) << 1 | (ctl & 1);
   s[4] = data;
   s[5] = pos;
   s[6] = ctl;
   s[7] = width;
   for (i = 0; i < 16; i++) {
      if (aga_mode)
         s[8 + i] = colors->color_regs_aga[(base + i) & 255] & 0xffffff;
      else {
         const int c = colors->color_regs_ecs[16 + i];
         s[8 + i] = ((c >> 8 & 15) << 16 | (c >> 4 & 15) << 8 | (c & 15)) * 17;
      }
   }
}

/* The sprites on the screen, oldest first: those of this picture, and below the beam those of the one before. */
int frontend_debug_sprites(int32_t *out, int max)
{
   unsigned int n = sprite_count < MAX_SPRITES_KEPT ? sprite_count : MAX_SPRITES_KEPT, i;
   int found = 0;
   const int picture = vsync_counter;
   const int line = vpos;
   for (i = sprite_count - n; i != sprite_count && found < max; i++) {
      const int32_t *s = sprites[i % MAX_SPRITES_KEPT];
      if (s[0] == picture || (s[0] == picture - 1 && s[1] > line))
         memcpy(out + SPRITE_FIELDS * found++, s, sizeof(sprites[0]));
   }
   return found;
}
