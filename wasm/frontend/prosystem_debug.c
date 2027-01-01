/* Debugger access to ProSystem: an Atari 7800. See debug_6502.h and patches/prosystem-debug.patch. */
#include "libretro.h"

#include "Cartridge.h"
#include "Equates.h"
#include "Maria.h"
#include "Memory.h"
#include "Pokey.h"
#include "ProSystem.h"
#include "Region.h"
#include "Sally.h"
#include "Tia.h"

/* Parts of the RAM are there twice: $40 to $ff and $140 to $1ff also from $2040 and $2140 on. */
static uint16_t same_place(uint16_t addr)
{
   return addr >= 0x2040 && addr < 0x2200 && (addr & 0xff) >= 0x40 ? addr & 0x1ff : addr;
}
#define SAME_PLACE(addr) same_place(addr)
#define CPU_PC (sally_pc.w)
#include "debug_6502.h"

double frontend_debug_lines = 0; /* begun since power-on */
extern uint32_t frontend_line_clocks(void); /* of the dots in this line; four are a cycle of the CPU */
extern uint8_t cartridge_bank;

/* pc, a, x, y, sp, p, raster line, cycle within the line */
void frontend_debug_registers(int32_t *out)
{
   out[0] = sally_pc.w;
   out[1] = sally_a;
   out[2] = sally_x;
   out[3] = sally_y;
   out[4] = sally_s;
   out[5] = sally_p;
   out[6] = maria_scanline > prosystem_scanlines ? 0 : maria_scanline;
   out[7] = frontend_line_clocks() / 4;
}

/* Same order as frontend_debug_registers, only 0 to 5. */
void frontend_debug_set_register(int index, int value)
{
   frontend_debug_halt();
   switch (index) {
      case 0: sally_pc.w = value; stop_pc = sally_pc.w; break;
      case 1: sally_a = value; break;
      case 2: sally_x = value; break;
      case 3: sally_y = value; break;
      case 4: sally_s = value; break;
      case 5: sally_p = value | 0x20; break;
   }
}

double frontend_debug_clock(void) { return (frontend_debug_lines * 456 + frontend_line_clocks()) / 4; }

/* From 0 TIA and MARIA as they were written; from 64 the ports and the timer of the RIOT, from 68 1 for PAL, the bank at $8000, the
   first visible line, 1 with a POKEY; from 72 its registers. */
#define CHIP_REGISTERS 82
static void chip_registers(uint8_t *r)
{
   int i;
   memcpy(r, memory_ram, 64);
   for (i = 0; i < 2; i++) {
      r[AUDC0 + i] = tia_audc[i];
      r[AUDF0 + i] = tia_audf[i];
      r[AUDV0 + i] = tia_audv[i];
   }
   r[64] = memory_ram[SWCHA];
   r[65] = memory_ram[SWCHB];
   r[66] = memory_ram[INTIM];
   r[67] = 0;
   r[68] = prosystem_scanlines > 300;
   r[69] = cartridge_bank;
   r[70] = (uint8_t)maria_displayArea.top;
   r[71] = cartridge_pokey_address != 0;
   for (i = 0; i < 4; i++) {
      r[72 + 2 * i] = pokey_audf[i];
      r[73 + 2 * i] = pokey_audc[i];
   }
   r[80] = pokey_audctl;
   r[81] = pokey_skctl;
}

static uint8_t byte_at(uint16_t a)
{
   return cartridge_type == CARTRIDGE_TYPE_SOUPER && a >= 0x4000 && a < 0x8000 ? memory_Read(a) : memory_ram[a];
}

/* bank: 6 = the registers of the chips as they were written, all others as the CPU sees it. No side effects. */
void frontend_debug_peek(int bank, unsigned int addr, unsigned int len, uint8_t *out)
{
   unsigned int i;
   uint8_t regs[CHIP_REGISTERS];
   if (bank == 6)
      chip_registers(regs);
   for (i = 0; i < len; i++) {
      const uint16_t a = (uint16_t)(addr + i);
      out[i] = bank != 6 ? byte_at(a) : a < sizeof(regs) ? regs[a] : 0;
   }
}

/* Writes like the CPU and thus also reaches the registers and switches banks. */
void frontend_debug_poke(int bank, unsigned int addr, unsigned int len, const uint8_t *in)
{
   unsigned int i;
   (void)bank;
   for (i = 0; i < len; i++)
      memory_Write((uint16_t)(addr + i), in[i]);
}
