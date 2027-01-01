# Changelog

## 0.0.5

- The consoles Atari 2600, 5200 and 7800, in the extension Retro Emulator: Atari: cartridges, joysticks with both buttons, switches and keypad, debugger with source, "Hardware" for TIA and MARIA, display list of the 5200, tests and MCP server. With an example for each.
- ZX Spectrum: F5 on an assembler source builds and debugs it, with breakpoints, steps and values in the source. The assembler (sjasmplus) comes with the extension. With an example and tests.
- C128: programs for its Z80, too. F5 builds them with the same assembler, and the debugger follows the CPU that runs, 8502 or Z80. With an example and tests.
- Your own ROMs without a program, too: "Own ROMs …" in the settings of the tab then counts for the computer, for example a C64 that always starts with JiffyDOS. For the MCP server there is `RETRO_EMULATOR_OWN_ROMS`.
- Atari: disks in the drives `D2:` to `D8:`, with `disks` in the `retro.json`.
- Atari 400 and 800: more memory, as the cards Axlon RAMdisk (up to 4 MB) and Mosaic RAM Select; the 400 also with 48 KB.
- Fixed: a C128 program that stayed in the Z80 froze the emulator.
- Fixed: the tab could stay empty after the extension for a computer was installed.

## 0.0.4

- ZX Spectrum 16K, 48K, 128K, +2, +2A and +3, in an extension of its own (Retro Emulator: Sinclair): tapes, snapshots and disks, Kempston and Sinclair joystick, debugger with disassembler for the Z80, text screen and chips for the MCP server.
- The emulators come in extensions of their own, one each for Commodore, Amiga and Atari. Only those that you need are installed: the first time that you start a computer, its extension is offered.

## 0.0.3

- Atari 400, 800, 800XL and 130XE, with free replacements of operating system and BASIC, debugger, tests and an example. "Install Atari ROMs" fetches the original ones on request or takes them from a folder.
- Atari BASIC: programs as text (`demo.bas`), debugger with breakpoints in lines, steps over `GOSUB` and variables, tests and an example.
- Atari: the display list as a document with lines, modes and addresses, and breakpoints in it; also for the MCP server (tool `display_list`, `on: "antic"`).
- C64, C128, Amiga and Atari: "Show Sprites" shows all sprites on the screen as pictures, also those that a program uses several times; also for the MCP server (tool `sprites`).
- C64: several colour registers written at once by debugger or MCP server all arrive in the picture, not only the last one.
- Your own ROMs for every computer and the drives: `roms` in the `retro.json`, or "Own ROMs …" in the settings of the tab.
- C16 and Plus/4: disks (D64) load; they have a 1541 now, because the 1551 of VICE does not find its tracks.
- Settings in the tab: the line about the Kickstart only appears for the Amiga; Commodore and Atari computers have one for their ROMs.
- The MCP server can use the computer in the emulator tab: see what runs there, start programs, type, set breakpoints and step while you watch. The setting `retroEmulator.mcpAccess` turns it off.
- Amiga: the copper list as a document with register names, lines, addresses and colours; also for the MCP server (tool `copper`).
- Amiga: the operations of the blitter as a document and for the MCP server (tool `blitter`); data breakpoints also see what blitter and disk write.
- Amiga: breakpoints for the copper, in that list or with `on: "copper"` in the MCP server.

## 0.0.2

- `build` in the `retro.json` can use `$KICKASS` and `$AMIGA_INCLUDE` on Windows too.
- Cancelling a build on Windows also ends the compiler, not only the shell.
- Icon.

## 0.0.1

First version: C64, C128, VIC-20, C16, C116, Plus/4, PET and Amiga in a tab, debugger for assembler, C and BASIC, tests, MCP server.
