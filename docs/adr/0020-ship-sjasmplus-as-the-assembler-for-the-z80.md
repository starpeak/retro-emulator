# ADR-EMU-0020: Ship sjasmplus as the assembler for the Z80

- **Status:** Proposed
- **Date:** 2026-12-31

## Context

F5 on an assembler source should build and debug it, for the ZX Spectrum first. The C128 also has a Z80, and other computers with one may follow, so the
assembler must not be tied to the Spectrum. KickAssembler and the tools for the Amiga have to be installed first; for the Z80 we would like to avoid that.

## Considered options

1. **A small assembler of our own** – complete control. Cost: macros, structures, formats of programs and the habits of existing sources are left to us.
2. **Install sjasmplus on request**, as the Amiga tools ([ADR-EMU-0013](0013-install-the-amiga-toolchain-on-request.md)) – there are no builds for macOS and Linux.
3. **Ship sjasmplus as WebAssembly** – BSD license, macros, all common formats, and debug data (SLD) with a line for every instruction.

## Decision

Option 3. `wasm/build.sh sjasmplus` builds the unchanged submodule for Node, without Lua, into `media/tools/`. It belongs to the base, not to the
pack for Sinclair, because several families need it. `src/z80.ts` runs it in a process of its own, with the Node that is already there.

If a source does not say how to write its program, we add a device in front and a snapshot or tape at the end.

## Consequences

- Nothing to install, and the same assembler on all systems. The package of the base grows by about 200 KB.
- sjasmplus can run commands and write files, so sources are only built in a trusted workspace, as with `build` in the `retro.json`.
- The debug data have the RAM page of an address, but our symbols do not: code in different pages at the same address is not told apart.
- The C128 has a second CPU, so we patch VICE: its loop for the Z80 used to run until the 8502 took over, now it runs one instruction at a time, with our
  debugger in between and snapshots in the middle of a program. Which CPU runs can be told by the registers that the core returns.
- For the C128 we write the program from the HEX output of sjasmplus, with a BASIC line and a start by the 8502 in front. Sources for the two CPUs have
  the same extensions and are told apart by their instructions.
