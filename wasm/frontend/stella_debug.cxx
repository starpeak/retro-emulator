/* Debugger access to Stella 2014: an Atari 2600. See debug_6502.h and patches/stella-debug.patch. */
#include "libretro.h"

#include "Cart.hxx"
#include "Console.hxx"
#include "M6502.hxx"
#include "M6532.hxx"
#include "OSystem.hxx"
#include "System.hxx"
#include "TIA.hxx"

extern Console *frontend_console(void); /* of the running cartridge */

extern "C" {

double frontend_debug_cycles = 0; /* of the pictures before this one */

/* The 6507 has 13 address lines. Without the highest the chips are there again and again: RAM from $80 and $180, the TIA from 0. */
static uint16_t same_place(uint16_t addr)
{
   addr &= 0x1fff;
   return addr & 0x1000 ? addr : addr & 0x80 ? (addr & 0x200 ? addr & 0x29f : addr & 0xff) : addr & 0x3f;
}
#define SAME_PLACE(addr) same_place(addr)
#define CPU_PC (frontend_console()->system().m6502().getPC())
#include "debug_6502.h"

} /* extern "C" */

/* A friend of the chips. */
struct FrontendDebug {
   static System &system() { return frontend_console()->system(); }

   static void registers(int32_t *out)
   {
      const M6502 &cpu = system().m6502();
      const TIA &tia = frontend_console()->tia();
      const int32_t clock = (int32_t)system().cycles() * 3 - tia.myClockWhenFrameStarted;
      const int32_t all[] = { cpu.PC, cpu.A, cpu.X, cpu.Y, cpu.SP, cpu.PS(), clock / 228, clock % 228 / 3 };
      memcpy(out, all, sizeof(all));
   }

   static void set(int index, int value)
   {
      M6502 &cpu = system().m6502();
      switch (index) {
         case 0: cpu.PC = value; stop_pc = cpu.PC; break;
         case 1: cpu.A = value; break;
         case 2: cpu.X = value; break;
         case 3: cpu.Y = value; break;
         case 4: cpu.SP = value; break;
         case 5: cpu.PS(value); break;
      }
   }

   /* What the CPU would read, without switching banks, stopping the timer or changing what floats on the bus. */
   static uint8_t peek(uint16_t addr)
   {
      System &s = system();
      const System::PageAccess &page = s.getPageAccess((addr & 0x1fff) >> s.pageShift());
      if (page.directPeekBase)
         return page.directPeekBase[addr & ((1 << s.pageShift()) - 1)];
      M6532 &riot = s.m6532();
      Cartridge &cart = frontend_console()->cartridge();
      const uint8_t bus = s.myDataBusState, flag = riot.myInterruptFlag;
      const bool valid = riot.myTimerFlagValid;
      const uint16_t bank = cart.bank();
      cart.lockBank();
      const uint8_t value = s.peek(addr);
      cart.unlockBank();
      if (cart.bank() != bank)
         cart.bank(bank);
      s.myDataBusState = bus;
      riot.myInterruptFlag = flag;
      riot.myTimerFlagValid = valid;
      return value;
   }

   /* The TIA as it was written, most of it the CPU cannot read: from 0 in the order of its registers, from 64 where its objects are
      (two players, two missiles, ball), from 72 the ports and the timer of the RIOT, from 76 1 for PAL, the bank and the number of banks. */
   static void chips(uint8_t *r)
   {
      const Console &console = *frontend_console();
      const TIA &tia = console.tia();
      const int x[] = { tia.myPOSP0, tia.myPOSP1, tia.myPOSM0, tia.myPOSM1, tia.myPOSBL };
      const uint16_t bank = console.cartridge().bank();
      const uint8_t written[] = {
         tia.myVSYNC, tia.myVBLANK, 0, 0, tia.myNUSIZ0, tia.myNUSIZ1,
         tia.myColor[P0Color], tia.myColor[P1Color], tia.myColor[PFColor], tia.myColor[BKColor], tia.myCTRLPF,
         (uint8_t)(tia.myREFP0 ? 8 : 0), (uint8_t)(tia.myREFP1 ? 8 : 0),
         (uint8_t)(tia.myPF << 4), (uint8_t)(tia.myPF >> 4), (uint8_t)(tia.myPF >> 12), 0, 0, 0, 0, 0,
         tia.myAUDC0, tia.myAUDC1, tia.myAUDF0, tia.myAUDF1, tia.myAUDV0, tia.myAUDV1, tia.myGRP0, tia.myGRP1,
         (uint8_t)(tia.myENAM0 ? 2 : 0), (uint8_t)(tia.myENAM1 ? 2 : 0), (uint8_t)(tia.myENABL ? 2 : 0),
         tia.myHMP0, tia.myHMP1, tia.myHMM0, tia.myHMM1, tia.myHMBL,
         tia.myVDELP0, tia.myVDELP1, tia.myVDELBL, (uint8_t)(tia.myRESMP0 ? 2 : 0), (uint8_t)(tia.myRESMP1 ? 2 : 0) };
      memset(r, 0, CHIP_REGISTERS);
      memcpy(r, written, sizeof(written));
      for (int i = 0; i < 5; i++)
         r[64 + i] = (uint8_t)(((x[i] % 160) + 160) % 160);
      r[72] = peek(0x280);
      r[73] = peek(0x282);
      r[74] = peek(0x284);
      r[76] = console.getFramerateNum() < 55 * console.getFramerateDen();
      r[77] = (uint8_t)bank;
      r[78] = (uint8_t)console.cartridge().bankCount();
   }
   static const unsigned int CHIP_REGISTERS = 79;
};

extern "C" {

/* pc, a, x, y, sp, p, raster line, cycle within the line */
void frontend_debug_registers(int32_t *out) { FrontendDebug::registers(out); }

/* Same order as frontend_debug_registers, only 0 to 5. */
void frontend_debug_set_register(int index, int value)
{
   frontend_debug_halt();
   FrontendDebug::set(index, value);
}

double frontend_debug_clock(void) { return frontend_debug_cycles + FrontendDebug::system().cycles(); }

/* bank: 6 = the registers of the chips as they were written, all others as the CPU sees it. No side effects. */
void frontend_debug_peek(int bank, unsigned int addr, unsigned int len, uint8_t *out)
{
   uint8_t regs[FrontendDebug::CHIP_REGISTERS];
   if (bank == 6)
      FrontendDebug::chips(regs);
   for (unsigned int i = 0; i < len; i++) {
      const uint16_t a = (uint16_t)(addr + i);
      out[i] = bank != 6 ? FrontendDebug::peek(a) : a < sizeof(regs) ? regs[a] : 0;
   }
}

/* Writes like the CPU and thus also reaches the registers and switches banks. */
void frontend_debug_poke(int, unsigned int addr, unsigned int len, const uint8_t *in)
{
   for (unsigned int i = 0; i < len; i++)
      FrontendDebug::system().poke((uint16_t)(addr + i), in[i]);
}

} /* extern "C" */
