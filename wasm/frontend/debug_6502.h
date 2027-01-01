/* What the debugger access of the consoles has in common, the counterpart of vice_debug.c with the same exports. Included once by
   stella_debug.cxx and prosystem_debug.c, which define before it:
   CPU_PC        the address of the next instruction
   SAME_PLACE(a) addresses that reach the same memory become one
   and after it frontend_debug_registers() and everything else that knows the chips.

   If the hook halts, the loops of the CPU and retro_run() return at once, and the next call goes on at the same instruction. */
#include <stdint.h>
#include <string.h>

enum { STOP_NONE = 0, STOP_STEP, STOP_BREAKPOINT, STOP_PAUSE, STOP_WATCH };

int frontend_debug_active = 0;
int frontend_debug_halted = STOP_NONE;
int frontend_debug_watching = 0; /* number of watched addresses */

static int stepping = 0;
static int breakpoint_count = 0;
static uint8_t breakpoints[0x10000];
static uint8_t watched[0x10000]; /* 1 read, 2 write */
static uint16_t watched_as[0x10000]; /* the address that the debugger has named */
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
int frontend_debug_hook(uint16_t pc)
{
   if (access_count)
      frontend_debug_halted = STOP_WATCH;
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

int frontend_debug_watches(uint16_t addr, int kind)
{
   return watched[SAME_PLACE(addr)] & (kind ? 2 : 1);
}

/* kind: 0 read, 1 write. For a write before it happens. Only if frontend_debug_watches(). */
void frontend_debug_access(uint16_t addr, int kind, uint8_t value, uint8_t old)
{
   access_t *a = accesses;
   const int32_t named = watched_as[SAME_PLACE(addr)];
   /* INC and the like read and then write: one access. */
   while (a < accesses + access_count && !(a->addr == named && a->pc == (int32_t)current_pc))
      a++;
   if (a == accesses + access_count) {
      if (access_count == MAX_ACCESSES)
         return;
      access_count++;
      a->addr = named;
      a->pc = current_pc;
      a->old = old;
   }
   a->kind = kind;
   a->value = value;
}

/* mode: 0 off, 1 read, 2 write, 3 both */
void frontend_debug_watch(unsigned int addr, int mode)
{
   const unsigned int place = SAME_PLACE(addr & 0xffff);
   if (!mode && watched_as[place] != (addr & 0xffff))
      return; /* another name of this place is still watched */
   frontend_debug_watching += (mode != 0) - (watched[place] != 0);
   watched[place] = (uint8_t)mode;
   watched_as[place] = (uint16_t)addr;
   if (!frontend_debug_watching)
      access_count = 0;
   update_active();
}

/* addr, kind, value, value before, pc of the instruction; five numbers each. Returns how many and forgets them. */
int frontend_debug_take_accesses(int32_t *out)
{
   const int n = access_count;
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
   stop_pc = CPU_PC;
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
