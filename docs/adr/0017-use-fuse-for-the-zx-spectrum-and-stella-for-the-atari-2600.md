# ADR-EMU-0017: Use Fuse for the ZX Spectrum and Stella for the Atari 2600

- **Status:** Proposed
- **Date:** 2026-12-31

## Context

The next computers are the ZX Spectrum and the Atari 2600. The Spectrum brings a new CPU for debugger, tests and MCP server, the Z80; the 2600
has a 6507, which is a 6502 with fewer address lines. Needed are, as for every core: a compatible license, a build as WebAssembly, ROMs that
may be shipped or none at all, and a way to halt the CPU at every instruction, also within a picture.

## Considered options

1. **Fuse as a libretro core** (`fuse-libretro`) – all models from 48K to +3. Fuse is GPL-2.0-or-later, the part for libretro GPL-3.0. The ROMs
   are included; Amstrad allows their distribution with emulators. Cost: GPL-3.0 does not go together with code that is only under GPL-2.0.
2. **A small Z80 emulator of our own or a permissive one** – free choice of license. Cost: contended memory, tape formats and the AY are left to us.
3. **Stella 2014 as a libretro core** – GPL-2.0 without "or later", plain C++, maintained for libretro. Its CPU loop already ends early for a debugger.
4. **The current Stella** – more exact, with a large debugger. Cost: needs C++20 and threads, much larger.

## Decision

Options 1 and 3, as submodules `wasm/fuse-libretro` and `wasm/stella2014-libretro`, with the interface of
[ADR-EMU-0003](0003-common-emulatorcore-interface-for-all-cores.md) and the exports of the hook in VICE
([ADR-EMU-0007](0007-own-debug-hook-in-vice-instead-of-its-monitor.md)).

A trial has shown that both build with Emscripten and run with our adapter. In Fuse, a hook in front of every instruction leaves the loop of the
CPU and `retro_run()` with it; the next call goes on there. 117 halts within 200 pictures left time and picture as they were without.

## Consequences

- The Spectrum starts without installing ROMs.
- Licenses: Stella and some files of PUAE are GPL-2.0 only, the libretro part of Fuse (`src/`) is GPL-3.0. Every core is a program of its own, a
  WebAssembly module that only knows the libretro interface, so they may be seen as separate works in one package. To be on the safe side,
  open until the user has decided: replace `src/` by an interface of our own, because Fuse itself is GPL-2.0-or-later.
- Neither core needs its CPU calls made resumable as in Atari800 ([ADR-EMU-0016](0016-use-atari800-for-the-atari-8-bit-computers.md)).
- Both cores read the program from memory, not from a file; the adapter passes it when a core asks for that.
- The debugger gets a third CPU. Disassembler and registers of the Z80 can serve the C128 later, whose Z80 is in VICE.
- The 2600 has 128 bytes of RAM, no operating system and no text screen: tests and MCP server have only picture, memory and registers there.
