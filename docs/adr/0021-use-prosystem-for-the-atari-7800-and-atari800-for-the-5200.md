# ADR-EMU-0021: Use ProSystem for the Atari 7800 and Atari800 for the 5200

- **Status:** Proposed
- **Date:** 2027-01-01

## Context

With the 2600 ([ADR-EMU-0017](0017-use-fuse-for-the-zx-spectrum-and-stella-for-the-atari-2600.md)) the other consoles of Atari with a 6502 come, too: 5200 and 7800. Needed are, as for every
core: a compatible license, a build as WebAssembly, no ROMs that have to be installed, and a way to halt the CPU at every instruction.

## Considered options

1. **Atari800 for the 5200** – the core is there already, with its hook and a free BIOS. Cost: none worth mentioning.
2. **ProSystem for the 7800** – GPL-2.0-or-later, plain C, small (90 KB), made for libretro. It starts cartridges without a BIOS. Cost: it draws a line of the
   picture at once, not in steps of a cycle, and its games for the 2600 do not run.
3. **MAME or a7800 for the 7800** – more exact. Cost: many times the size, hard to build for the web, and a hook in its scheduler.
4. **Lynx and Jaguar as well** – other CPUs or chips, each a project of its own; nobody has asked for them yet.

## Decision

Options 1 and 2. The consoles are machines of their own (`atari2600`, `atari5200`, `atari7800`), not models of `atari`: they differ in memory map, controllers and
files. They belong to the same family and so to the same extension ([ADR-EMU-0018](0018-one-extension-per-family-of-computers.md)).

`prosystem_ExecuteFrame()` calls the CPU from two places. The patch makes it resumable there as in Atari800: if the hook halts, the function returns, and the next call
jumps to the place where it was. The hook in Stella ends its loop of the CPU the same way. Both share `wasm/frontend/debug_6502.h`.

## Consequences

- No console starts without a cartridge; the settings of the tab offer them only for a program that is one.
- Halting at every instruction changes neither time nor picture, sound or memory; `test/consoles.cjs` compares both ways.
- The CPU cannot read most registers of the chips, so the cores pass what was written last, and "Hardware" describes that.
- MARIA has no sprites with registers but lists of objects in memory. We read them as MARIA does; what a program changes while the picture is drawn is not seen.
- A state saved by ProSystem has no place for the timer of its RIOT, so that one is wrong for a moment after loading.
- The switches of the consoles are buttons of a joypad for the cores. The adapter keeps their position.
