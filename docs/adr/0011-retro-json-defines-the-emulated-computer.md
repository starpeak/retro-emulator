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

`configurations` holds several variants under free names, each one adding to the common entries or replacing them. The
first one is the default. They are in the same file and not in several (`retro.ntsc.json`), so that the common part is
written once and every reader finds all of them. Tests run in every configuration.

`roms` names files of the user that replace single ROMs, by their role and not by the names of the originals
([`romRoles.ts`](../../src/core/libretro/romRoles.ts)). They belong to the program and not to a folder for all, because a demo that needs
another kernal should not change every other program. The core gets them under the names of all originals of that role, so it needs no option and
no patch. The list of a configuration replaces the common one as a whole; otherwise a variant could not go back to the original.

`build` is a command line that F5 and the play button run if a source is newer ([`build.ts`](../../src/build.ts)). Tasks of VS Code
could do the same with `preLaunchTask`, but need two more files, know nothing about the variant and always run. The command is
one line for the shell and not a build system; for more than that it calls `make`. Because opening a program must not run
commands from an unknown folder, it only runs for files in a trusted workspace; tests on the
command line and the MCP server never build.

## Consequences

- F5 in any source file of the folder starts the right program on the right computer.
- A test runs on the same computer in the test explorer, on the command line and in the debugger.
- The settings in the tab write this file and have no storage of their own. Trying them without saving is kept in the tab,
  until the file changes.
- New machines and options need an entry in the schema, one in [`choices.ts`](../../src/core/libretro/choices.ts) and the mapping to the core
  ([`viceOptions.ts`](../../src/core/libretro/viceOptions.ts), [`puaeOptions.ts`](../../src/core/libretro/puaeOptions.ts)).
- Two programs in one folder that need different computers take one configuration each, or separate folders.
- Cost: with several configurations the tests take as many times longer.
- Cost: a manifest written for a newer version of the extension is refused by an older one.
