# ADR-EMU-0011: retro.json in the program's folder defines the emulated computer

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

A `.prg` file does not say which computer it needs. The load address tells a C128 BASIC program from a C64
one, but not whether the program draws on the 80 column screen, is timed for NTSC, needs a memory expansion
or was composed for one of the two SID chips. Four places start programs: the emulator tab, the debugger,
the tests and the MCP server. The result has to be the same in all of them.

## Considered options

1. **Entries in `launch.json`** – no new file. Cost: only the debugger reads it; tests, command line and MCP
   server do not know it.
2. **Settings of VS Code** – suggestions for free. Cost: per workspace instead of per program, not available
   outside of VS Code.
3. **Hints in the file name** (`game_ntsc.prg`), as VICE's libretro core does – works for downloaded files.
   Cost: few options, the build has to produce the name.
4. **A manifest next to the program** – travels with the project, readable by everything. Cost: one more
   file format to maintain.
5. **Do nothing** – guess from load address and name; the rest is set by hand after every start.

## Decision

Option 4: `retro.json`, read by [`src/manifest.ts`](../../src/manifest.ts). It names the computer (machine,
PAL or NTSC, SID, memory expansion, columns, joystick port) and optionally the program and its symbols. It
applies to every program in its folder, not to folders below. Without it, guessing stays as it was.

[`schemas/retro.schema.json`](../../schemas/retro.schema.json) is the only list of entries: VS Code uses it
for suggestions, the reader checks against it. Unknown entries and wrong values are errors that prevent the
start, because a misspelled entry that is ignored would look like a bug of the emulator.

## Consequences

- F5 in any source file of the folder starts the right program on the right computer.
- A test runs on the same computer in the test explorer, on the command line and in the debugger.
- New machines and options need an entry in the schema and its mapping to the core
  ([`viceOptions.ts`](../../src/core/libretro/viceOptions.ts)).
- Cost: two programs in one folder cannot use different computers; they need separate folders.
- Cost: a manifest written for a newer version of the extension is refused by an older one.
