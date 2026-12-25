/* Debugger access to VICE. In the libretro core the VICE monitor is only a stub
   (retrodep/monitor/monitor.c), hence our own hook in the CPU loop, added by
   patches/vice-debug.patch: after interrupt handling, before fetching the next instruction.

   In the libretro core maincpu_mainloop() executes exactly one instruction. If the hook halts, it
   returns without executing one; interrupts and traps (snapshots) are still processed. */
#include "vice.h"

#include <string.h>

#include "autostart.h"
#include "kbdbuf.h"
#include "maincpu.h"
#include "mem.h"
#include "mos6510.h"
#include "viciitypes.h"

enum { STOP_NONE = 0, STOP_STEP, STOP_BREAKPOINT, STOP_PAUSE };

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

static void update_active(void)
{
   frontend_debug_active = frontend_debug_halted || stepping || breakpoint_count || frontend_debug_import;
}

/* Called from the CPU loop. Returns 1 to halt before the instruction at pc. */
int frontend_debug_hook(unsigned int pc)
{
   pc &= 0xffff;
   if (!frontend_debug_halted) {
      if (pc == stop_pc && maincpu_clk == stop_clk)
         return 0;
      if (breakpoints[pc])
         frontend_debug_halted = STOP_BREAKPOINT;
      else if (stepping)
         frontend_debug_halted = STOP_STEP;
      else
         return 0;
   }
   stop_pc = pc;
   stop_clk = maincpu_clk;
   update_active();
   return 1;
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

int frontend_debug_step(void)
{
   frontend_debug_halt();
   stepping = 1;
   frontend_debug_resume();
   while (!frontend_debug_halted)
      maincpu_mainloop();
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

/* pc, a, x, y, sp, p, raster line, cycle within the line. Only up to date while halted. */
void frontend_debug_registers(int32_t *out)
{
   out[0] = MOS6510_REGS_GET_PC(&maincpu_regs) & 0xffff;
   out[1] = MOS6510_REGS_GET_A(&maincpu_regs);
   out[2] = MOS6510_REGS_GET_X(&maincpu_regs);
   out[3] = MOS6510_REGS_GET_Y(&maincpu_regs);
   out[4] = MOS6510_REGS_GET_SP(&maincpu_regs);
   out[5] = MOS6510_REGS_GET_STATUS(&maincpu_regs);
   out[6] = vicii.raster_line;
   out[7] = vicii.raster_cycle;
}

/* Same order as frontend_debug_registers, only 0 to 5. */
void frontend_debug_set_register(int index, int value)
{
   frontend_debug_halt();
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

/* bank: 0 = as the CPU sees it, 1 = RAM, 2 = ROM, 3 = I/O, 4 = cartridge. No side effects. */
void frontend_debug_peek(int bank, unsigned int addr, unsigned int len, uint8_t *out)
{
   unsigned int i;
   for (i = 0; i < len; i++)
      out[i] = mem_bank_peek(bank, (uint16_t)(addr + i), NULL);
}

/* Banks as above. 0 writes like the CPU and thus also reaches the I/O registers. */
void frontend_debug_poke(int bank, unsigned int addr, unsigned int len, const uint8_t *in)
{
   unsigned int i;
   for (i = 0; i < len; i++)
      mem_bank_write(bank, (uint16_t)(addr + i), in[i], NULL);
}

/* Autostart and the keys it types are not part of a snapshot. */
int frontend_autostart_busy(void)
{
   return autostart_in_progress() || !kbdbuf_queue_is_empty();
}
