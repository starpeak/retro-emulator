# ADR-EMU-0012: Debug hook in PUAE, relocated symbols for the Amiga

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

The 8-bit computers have a debugger (ADR-EMU-0007, ADR-EMU-0008), the Amiga only ran programs. Three things are different
there:

- PUAE has one CPU loop per accuracy and model (68000, 68020, 68030, 68040 …) instead of one function per instruction.
- The operating system decides where a program is in memory. An address in a symbol file is worth nothing until then, and
  on another model or with another Kickstart it is a different one.
- Addresses have 32 bits, values are big-endian, and there are 16 registers with 32 bits.

## Considered options

For the core:

1. **The debugger of WinUAE inside PUAE** (`debug.c`) – breakpoints, disassembler, copper and blitter tracing. Cost: a text
   console that blocks the caller, the same problem as the monitor of VICE.
2. **Our own hook, as in VICE** – one patch, one C file with the same exports. All CPU loops go through
   `do_specialties()` between two instructions as soon as a special flag is set. Cost: a patch to a second submodule.

For the addresses:

1. **Wait for LoadSeg and read the segment list** – right for plain executables. Does not help with disks that load
   themselves, such as our demo, and needs knowledge about each version of the system.
2. **Recognise the parts of the program by their first bytes** once the CPU executes them. Independent of who loaded them.
   Cost: the assembler has to say which parts there are; two parts with the same beginning cannot be told apart.
3. **A magic instruction in the program** that reports its address – changes the program that is debugged.

## Decision

Option 2 in both cases.

[`puae-debug.patch`](../../wasm/patches/puae-debug.patch) keeps a special flag set while the debugger is active and calls
the hook in [`puae_debug.c`](../../wasm/frontend/puae_debug.c). Watched memory gets its own access functions per 64 KB
bank, so nothing else becomes slower. The disassembler of PUAE is used, because it knows the emulated CPU;
[`disasm68000.ts`](../../src/debug/disasm68000.ts) turns its text into the usual syntax.

What depends on the CPU is in [`cpu.ts`](../../src/debug/cpu.ts): registers, calls, interrupts, stack, byte order. The
controller, the debug adapter, tests and MCP server use it for 6502 and 68000 alike.

[`scripts/asm68k.mjs`](../../scripts/asm68k.mjs) writes a `.dbg` file next to the disk: sections (`section NAME`) with their
first 16 bytes, labels, constants and lines. When the CPU reaches a section, the core halts, the controller reports the
address, the debug adapter places labels and breakpoints and lets it go on. Until then breakpoints are shown as not
verified.

## Consequences

- F5, breakpoints, steps, data breakpoints, expressions, test files and the MCP tools work on the Amiga as on the C64,
  tested with 68000, 68020, 68030 and 68040 (`test/amiga-debugger.cjs`).
- With a breakpoint set there is no measurable difference in speed.
- A program can be found again after a reset, and in memory when attaching to a running one.
- Executables ([`hunks.ts`](../../src/debug/hunks.ts)) combine options 1 and 2: the first hunk is recognised by its first
  32 bytes, without those that the loader relocates; the others, which may never be executed, are found through the segment
  list in front of it. Labels and lines come from HUNK_SYMBOL and HUNK_DEBUG LINE. PUAE only starts media, so
  [`amigaDisk.ts`](../../src/core/libretro/amigaDisk.ts) writes a bootable disk around the program.
- gcc 16 for m68k-amigaos appends a debug hunk with 14 DWARF sections in a fixed order, each with its length.
  [`dwarf.ts`](../../src/debug/dwarf.ts) reads lines, functions and variables with a fixed address, compared with gdb.
- Local variables of C: [`frames.ts`](../../src/debug/frames.ts) unwinds the stack with the call frame information and
  evaluates location expressions, next to the debug adapter and not to the core; [`ctypes.ts`](../../src/debug/ctypes.ts)
  knows the types. For conditions a location becomes an expression that the controller computes, so that no question goes
  back and forth at every hit. gcc 16 sometimes names a place that is off by the size of pushed arguments, and gdb shows the
  same wrong value. Places among saved registers or below the stack pointer cannot be right and count as optimized away.
- Not covered: stabs of older versions of gcc.
- The hook sees only the CPU. Writes of blitter and disk pass a function pointer that data breakpoints replace, so they need no
  patch; a line in the core writes down every blit. A second, small patch reports instructions of the copper that have a
  breakpoint; the CPU then halts behind its current instruction. Outside of C the call list is estimated from the stack.
- Cost: a second patch that has to fit with every update of the submodule.
- Follow-up: the view of the copper list is done (`src/debug/copper.ts`); the 65816 of the SuperCPU.
