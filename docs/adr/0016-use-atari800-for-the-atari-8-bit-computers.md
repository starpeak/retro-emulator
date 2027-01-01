# ADR-EMU-0016: Use Atari800 for the Atari 8-bit computers

- **Status:** Proposed
- **Date:** 2026-12-26

## Context

The extension emulates the computers of Commodore. The Atari 400, 800, XL and XE have the same CPU, so debugger, tests and MCP server would
serve them with little change. Needed are a core with a compatible license that builds as WebAssembly, ROMs that may be shipped, and access
for the debugger to every instruction.

## Considered options

1. **Atari800 as a libretro core** – GPL-2.0-or-later, plain C, a target for Emscripten, a picture per call without threads. AltirraOS and
   Altirra BASIC are built in and may be distributed. Cost: a picture is computed in one call, so the CPU cannot simply be halted.
2. **Altirra** – the more exact emulation. Cost: C++ for Windows, no libretro core.
3. **An emulation of our own** – full control. Cost: ANTIC, GTIA and POKEY to the cycle are a project of their own.

## Decision

Option 1, as the submodule `wasm/libretro-atari800`, with the interface of [ADR-EMU-0003](0003-common-emulatorcore-interface-for-all-cores.md) and the
exports of the hook in VICE ([ADR-EMU-0007](0007-own-debug-hook-in-vice-instead-of-its-monitor.md)).

To halt within a picture, the patch makes the loop of ANTIC resumable: the CPU is called from 22 places, each has a number. If the hook halts,
`CPU_GO()` and everything above it return at once. The next call jumps to the place with the last number; the few local variables are static.
Asyncify of Emscripten would do the same without a patch, but slows down the loop of the CPU, which is where the time goes.

The machine is one kind, `atari`, with the computers as models. The console 5200 has a kind of its own, see
[ADR-EMU-0021](0021-use-prosystem-for-the-atari-7800-and-atari800-for-the-5200.md).

## Consequences

- No ROMs have to be installed. Programs that depend on addresses inside of the original ROMs need these: "Install Atari ROMs" fetches them on
  request, as in [ADR-EMU-0014](0014-no-commodore-roms-in-the-published-extension.md). The source is the archive of PC Xformer 2.5 on the
  page of Atari800, which that project names for this purpose. Its authors allow passing it on unchanged; who may license the ROMs inside is as
  unclear as for Commodore. The core takes originals if they are there and Altirra for the rest, so a test can behave differently
  on a computer with them; `test/atari.cjs` therefore chooses.
- The operating system for the 800 in that archive differs from the known dump of revision B (CRC-32 3e28a1fe instead of 0e86d61d). BASIC,
  our example and DOS 2.5 run with it. The known one is preferred if a folder has both.
- Breakpoints, data breakpoints and steps are exact to the instruction and do not change the timing; `test/atari.cjs` compares both ways.
- ANTIC reports every instruction of the display list before it reads it. Breakpoints in the list use the channel of those for the copper of the
  Amiga, which is why it has that name in the protocol. `test/display-list.cjs` compares our line numbers with those of ANTIC.
- Atari BASIC is debugged by its lines like the BASIC of Commodore. The original and Altirra BASIC have the same tables in memory, but not the same code
  and not the same stack; the debugger finds the loop of the statements in the ROM by its pattern and learns from it which one it is. Our
  tokens are compared with those of both ROMs in `test/atari-basic.cjs`. The program is written as `SAVE` does it, and the core types `RUN "E:"`.
  The patch corrects that for Altirra: its table of devices is searched, because the addresses in Atari800 belong to an older version.
- A state saved while halted in the middle of a picture goes on with the start of one: the format of the core knows no place within it.
- With a new version of the core, `antic.c` needs a look: a new call of the CPU has to get a number.
- The chips are described from what was written last, because the CPU cannot read those registers.
