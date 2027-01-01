# retro-emulator

[![Tests](https://github.com/starpeak/retro-emulator/actions/workflows/tests.yml/badge.svg)](https://github.com/starpeak/retro-emulator/actions/workflows/tests.yml)

VS Code extension that emulates the computers of Commodore in an editor tab: C64 (also with SuperCPU), C128, VIC-20, C16, C116,
Plus/4, PET and Amiga, the Atari 400, 800, XL and XE, the consoles Atari 2600, 5200 and 7800 and the ZX Spectrum. With a debugger for assembler, C and BASIC in the source, tests for your programs and an MCP server.

| C64 | Amiga | Atari |
|---|---|---|
| ![Demo on the C64: logo, raster bars and scrolling text](docs/images/c64.png) | ![Demo on the Amiga: balls above their reflection](docs/images/amiga.png) | ![Demo on the Atari: four balls in front of a plasma](docs/images/atari.png) |

All three are [examples](#examples) in this repository.

## Installation

An early version. The automated tests, also those in VS Code, run on Linux, macOS and Windows; used by hand it has been on macOS only so far.
It needs VS Code 1.102 or later.

1. Install [Retro Emulator](https://marketplace.visualstudio.com/items?itemName=starpeak.retro-emulator) from the Marketplace:
   in VS Code under Extensions, or in a terminal with `code --install-extension starpeak.retro-emulator`.
   The emulators are in extensions of their own: Retro Emulator: Commodore, Amiga, Atari and Sinclair. The first time that you start a computer,
   its extension is offered for installation.
   Without the Marketplace: download the `.vsix` files of Retro Emulator and of the computers you want from the [latest release](https://github.com/starpeak/retro-emulator/releases)
   and choose "Install from VSIX…" for each in the menu `…` of the Extensions.
2. Run "Retro Emulator: Open". For the 8-bit computers of Commodore it asks for the ROMs, because they are under copyright and not
   included: a download from the VICE project or a folder of yours. The Amiga starts with the free AROS, or with your own Kickstart,
   the Atari with the free AltirraOS or, if you install them, the original ROMs.
3. Open a program with "Retro Emulator: Run Program", or press F5 in a source file.

To write programs there are "Retro Emulator: Install KickAssembler" (6502, needs Java) and "Install Amiga Tools" (vasm, gcc; macOS with
Apple chip and Linux x64). BASIC needs nothing else.

## Status

- The tab ("Retro Emulator: Open") starts a C64 with BASIC prompt, sound and keyboard; "Retro Emulator: Start
  Computer …" offers all computers.
- "Retro Emulator: Run Program" (also in the context menu of the explorer) loads PRG, D64, T64, TAP,
  CRT or P00, for the Amiga ADF, ADZ, DMS, IPF, FDI, HDF, HDZ
  or a plain executable, for the Atari XEX, ATR, ATX, XFD, DCM, CAS, CAR and SAV, a program from `SAVE` of Atari BASIC,
  for its consoles A26, A52, A78, CAR and BIN.
- Which computer a program gets, see [below](#which-computer-a-program-gets). Debugger, tests and MCP server work with
  all of them, except that the SuperCPU has no debugger yet: F5 just runs its programs.
- Sound starts with the first click or key in the picture, because browsers do not allow it earlier.
- C128: both video chips always run; the toolbar shows the picture of the VIC-II (40 columns), the VDC (80 columns)
  or both at the same time. The debugger follows the CPU that runs, 8502 or Z80, see [below](#z80-of-the-c128).
- PET: no joystick, because it has no port for one; no SuperPET (6809).
- Toolbar: pause, reset, sound, speed (50 %, 100 %, 200 %, maximum), joystick, drive LED, fullscreen.
- Fullscreen: button, double click on the picture or Cmd+Enter (Ctrl+Enter). It uses the zen mode of
  VS Code; whether the tab bar stays depends on the setting `zenMode.showTabs`.
- After reloading the window the tab continues where it was (state saved every 2 seconds). What a
  program writes to a disk image does not end up in the file.
- The interface follows the display language of VS Code: English and German.
- Amiga: see [below](#amiga). Atari: see [below](#atari), also for its [consoles](#atari-consoles).
- Tests for programs, see below.

## Which computer a program gets

`retro.json` decides, then the file name (`*_vic20.*` or `* (vic20).*`, or an Amiga extension such as `.adf`), then the load address of a PRG:

| Computer | Core | Video chip | Name | Load address |
|---|---|---|---|---|
| C64 | x64sc | VIC-II | `c64` | all others |
| C64 with SuperCPU | xscpu64 | VIC-II | `scpu64` | – |
| C128 | x128 | VIC-II and VDC | `c128` | `$1C01` |
| VIC-20 | xvic | VIC | `vic20`, `vc20` | `$1001`; `$1201` with 8 KB expansion |
| C16, C116, Plus/4 | xplus4 | TED | `c16`, `c116`, `plus4` | `$1001`, if too long for the VIC-20: Plus/4 |
| PET, CBM | xpet | CRTC, or the fixed logic of the 2001 and 3000 | `pet` | `$0401` |
| Amiga | PUAE | OCS, ECS or AGA | extension | – |
| Atari 400, 800, XL, XE | Atari800 | ANTIC and GTIA | `atari`, extension | – |
| Atari 2600 | Stella 2014 | TIA | `atari2600`, extension | – |
| Atari 5200 | Atari800 | ANTIC and GTIA | `atari5200`, extension | – |
| Atari 7800 | ProSystem | MARIA and TIA | `atari7800`, extension | – |
| ZX Spectrum | Fuse | ULA and AY | `spectrum`, extension | – |

The Amiga is an A500; hard disks and names with `AGA` or `A1200` get an A1200. The Atari is an 800XL. All other cores are
from VICE.

Short programs for the C16 load to the same address as those for the VIC-20: name them or use a `retro.json`.

## retro.json: which computer a program needs

A file `retro.json` in the folder of a program defines the emulation, for the tab, the debugger, the tests and the MCP
server. All entries are optional; VS Code suggests them and marks mistakes.

    { "machine": "c128", "program": "demo.prg", "columns": "both" }

| Entry | |
|---|---|
| `machine` | `"c64"`, `"scpu64"` (C64 with SuperCPU), `"c128"`, `"vic20"`, `"c16"`, `"c116"`, `"plus4"`, `"pet"`, `"amiga"`, `"atari"`, `"atari2600"`, `"atari5200"`, `"atari7800"` or `"spectrum"`; if omitted, file name and load address decide |
| `model` | variant with its chips, see the next table |
| `program`, `symbols` | relative to the folder; F5 in any source file there starts this program |
| `build` | command that builds the program, see below |
| `video` | `"pal"` (default) or `"ntsc"`; the Atari 2600 and 7800 follow the cartridge if omitted |
| `sid` | C64, C128: `"6581"` or `"8580"` |
| `ramExpansion` | in KB. C64, C128: REU, 128 to 16384. SuperCPU: its own memory, 1024 to 16384. Amiga: fast memory, 1024 to 8192. Atari 800XL and 130XE: 256 (320 KB in all), 512 or 1024; 400 and 800: see [Atari](#atari). VIC-20: 3, 8, 16, 24 or 35; if omitted, the load address decides |
| `columns` | C128: picture at the start, 40 (VIC-II), 80 (VDC) or `"both"` at the same time; `expect screen` and the MCP server then use both, too |
| `roms` | your own ROMs instead of the original ones, see [below](#your-own-roms) |
| `disks` | Atari: disks in the drives `D2:` to `D8:`, for example `["data.atr"]` |
| `joystick` | port for the cursor keys at the start, 0: they stay cursor keys |
| `cpu`, `fpu`, `cpuClock`, `chipRam`, `slowRam`, `zorro3Ram` | [Amiga](#amiga) only |
| `configurations` | several variants, see below |

| Computer | `model`, the first one is the default |
|---|---|
| C64 | `"C64"` (VIC-II 6569, SID 6581), `"C64C"` (8565, SID 8580), `"SX-64"` |
| C128 | `"C128"`, `"C128D"`, `"C128DCR"` (SID 8580, VDC with 64 KB) |
| Amiga | `"A500"` and `"A2000"` (OCS), `"A500+"` and `"A600"` (ECS), `"A1200"` and `"A4000"` (AGA) |
| PET | `"8032"`, `"2001"`, `"3008"`, `"3016"`, `"3032"`, `"4016"`, `"4032"`, `"8096"`, `"8296"`; `"3032B"` and `"4032B"` have the business keyboard |
| Atari | `"800XL"` (64 KB), `"400"` (16 KB), `"800"` (48 KB), `"130XE"` (128 KB) |
| ZX Spectrum | `"48K"`, `"16K"`, `"128K"`, `"+2"`, `"+2A"`, `"+3"` (with disk drive) |

It applies to every program in the folder.

**Without writing JSON:** the gear in the toolbar of the tab opens the settings of the computer: model, video standard, SID,
CPU, memory and the folder with Kickstart ROMs. "Start" only tries them, also with F5, until the `retro.json` changes or
another configuration is chosen; "Save in retro.json" writes them down, "Save as new configuration …" next to the ones that
are there.

<a id="your-own-roms"></a>**Your own ROMs:** put JiffyDOS, another character set or a system of your own next to the program and name it in `roms`:

    { "machine": "c64", "program": "game.prg", "roms": { "kernal": "jiffydos.bin", "drive1541": "jiffydos-1541.bin" } }

Or choose the file with "Own ROMs …" behind the gear. It counts for this program in the tab, the debugger, the tests and the MCP server; a
configuration with `roms` replaces the whole list, so one variant can run with the original and another one with yours.

Without a program, "Own ROMs …" is about the computer in the tab: the file goes into the setting `retroEmulator.ownRoms`, for each model on its own, and
this computer starts with it from then on. Programs keep to their `retro.json`, so that they run the same everywhere.
The MCP server does not see the settings of VS Code; for its own computers the environment variable `RETRO_EMULATOR_OWN_ROMS` takes the same JSON.

| Computer | Entries in `roms` |
|---|---|
| C64 | `kernal`, `basic`, `chargen` |
| C64 with SuperCPU | `supercpu`, `chargen` |
| C128 | `kernal`, `basicLo`, `basicHi`, `chargen`, for the C64 mode `kernal64`, `basic64` |
| VIC-20 | `kernal`, `basic`, `chargen` |
| C16, C116, Plus/4 | `kernal`, `basic`, Plus/4 also `functionLo`, `functionHi` |
| PET | `kernal`, `basic`, `editor`, `chargen`, drives `drive2031` (D64), `drive8050` (D80, D82) |
| Drives of all others | `drive1541` (D64), `drive1571` (D71, on the C128 also D64), `drive1581` (D81) |
| Amiga | `kickstart` |
| Atari | `os`, `basic` (is then switched on for programs, too) |
| Atari 5200, 7800 | `bios` |

The size has to be that of the original; a load address in front is left out. The drives check the sum of their ROM when they are switched
on and do nothing if it is wrong. The BASIC debugger needs the original BASIC.

**Building before the start:** with `build`, F5, the bug button and the play button first build the program if a source in the
folder is newer, the program is missing or the command has changed. The test explorer does so, too:

    { "machine": "amiga", "program": "demo", "build": "m68k-amigaos-gcc -mcrt=nix13 -O0 -g -o demo demo.c" }

The command runs in a shell in the folder of the `retro.json` and finds the Amiga tools that the extension has installed.
`$KICKASS` is the path of [KickAssembler](https://www.theweb.dk/KickAssembler), which "Retro Emulator: Install KickAssembler" downloads
to `~/.retro-emulator`, unless the environment names another one; it needs Java (`java -jar "$KICKASS" demo.asm -debugdump`, also on Windows).
Messages of gcc, vasm, KickAssembler, cc65 and ACME appear in the source, everything else in the output "Retro Emulator". It only runs for
files in a trusted workspace. Tests on the command line and the MCP server do not build; only BASIC, which needs no command, and
that in memory.

**BASIC** needs no command: `demo.bas` becomes the `demo.prg` next to it, for the computer that `retro.json` or the name says
(BASIC 2, 3.5, 4 or 7). It is text with line numbers in small letters, or in capitals throughout; `{clr}`, `{5 down}` and
`{$93}` are control codes, with the names that `petcat` uses. Capital letters among small ones are shifted ones, so abbreviations
such as `pO` work. Lines that start with `;` are left out. Mistakes in numbers and control codes appear in the source.
For the Atari, `demo.bas` becomes `demo.sav`: see [there](#atari).

**Several configurations**, to support more than one computer or to compare them:

    {
      "machine": "c64",
      "program": "demo.prg",
      "configurations": {
        "PAL": { "model": "C64", "video": "pal" },
        "NTSC, new SID": { "model": "C64C", "video": "ntsc" }
      }
    }

Each one adds to the common entries or replaces them, also `machine` and `program`. The first one is the default. The
toolbar of the tab offers all of them; choosing one starts the program again, during a debug session with the debugger.
A launch configuration can name one with `"configuration": "PAL"`, as can `start` of the MCP server. Tests run in every
configuration.

`retro.json` can also be started itself: play and bug button at the top right, context
menu in the explorer, or as `program` of a launch configuration.

## Amiga

[PUAE](https://github.com/libretro/libretro-uae) emulates it, up to the 68020 exact to the cycle. Starting without a
program shows the boot screen.

- **Commodore ROMs:** C64, C128, VIC-20, C16, C116, Plus/4 and PET need them, and they may not be shipped. "Retro Emulator: Install
  Commodore ROMs" downloads them from the VICE project (about 0.7 MB) or takes them from a folder, by content, whatever the
  files are called. They come to `~/.retro-emulator/roms`; tests and the MCP server use them too. `RETRO_EMULATOR_ROMS` names
  another folder for these two.
- **Kickstart:** the ROMs may not be shipped. Without one the free replacement [AROS](https://aros.org) starts, which is
  enough for demos and programs that boot by themselves, but not for many games. The setting
  `retroEmulator.kickstartFolder` names a folder with your own ROMs, for tests and MCP server the environment variable
  `RETRO_EMULATOR_KICKSTARTS`; the right version is found by content. Tested with 1.3, 2.04, 2.05 and 3.1
  on A500, A500+, A600, A1200 and A4000: examples, debugger and a handful of disks.
- **Mouse:** a click on the picture catches the pointer, Esc releases it. It is in port 1, the joystick in port 2.
- **Debugger:** see [below](#debugging). With source for disks of our assembler
  [scripts/asm68k.mjs](scripts/asm68k.mjs), which writes `demo.adf` and `demo.dbg`; for all other programs registers,
  memory and disassembly.

The settings of the extension (search for "Retro Emulator" in the settings of VS Code, or the command "Retro Emulator:
Settings") have links to choose the folders, the computer that starts without a program, and whether sound is on.

What `retro.json` can change besides the model:

| Entry | Values |
|---|---|
| `cpu` | `"68000"`, `"68010"`, `"68020"`, `"68030"`, `"68040"`, `"68060"` |
| `fpu` | `"none"`, `"68881"`, `"68882"`, `"internal"` (68040, 68060) |
| `cpuClock` | MHz, up to the 68020: 7, 14, 28, 35, 43 or 57; the larger ones run as fast as the host allows |
| `chipRam` | KB: 512, 1024, 1536 or 2048 |
| `slowRam` | KB in the trapdoor of the A500: 0, 512, 1024, 1536 or 1792 |
| `ramExpansion` | KB of fast memory (Zorro II): 1024, 2048, 4096 or 8192 |
| `zorro3Ram` | KB of 32 bit memory, from the 68020 on: 16384, 32768, 65536 or 131072 |
| `video` | `"pal"` or `"ntsc"` |

## Keys

The typed character counts, independent of the layout of the host keyboard. In addition:

| Host | Emulated computer |
|---|---|
| Esc | RUN/STOP; ESC on the Amiga |
| Page Up | RESTORE; left Amiga key |
| Page Down | right Amiga key |
| Tab | CTRL |
| Left Ctrl | Commodore key; CTRL on the Amiga |
| Home | CLR/HOME |
| End | ESC on the C128, C16, C116, Plus/4, PET with business keyboard and Amiga (while the mouse is caught, Esc releases it) |
| Help | HELP on the C128, C16, C116, Plus/4 and Amiga |
| `^` / `_` | up arrow / left arrow |
| Cursor keys, Alt/Option | cursor, or joystick and fire (selectable in the toolbar) |

The PET has neither Commodore key nor RESTORE. Gamepads: the first one on the selected port (otherwise port 2), the second one on the other.

## Debugging

The bug button at the top right of an assembler file (or F5) starts the program that belongs to the open
file: the one named by `retro.json`, otherwise the `.prg` of the same name next to it. Without breakpoints
it stops at the first instruction. The type is called `c64` for every computer. With a `launch.json`, F5 starts the selected configuration; it also takes
the open file as long as `program` is missing:

    { "type": "c64", "request": "launch", "name": "Debug the open file", "preLaunchTask": "build" }

`"request": "attach"` attaches to the running tab. The symbol file is looked up next to the program or
given with `symbols`:

| Assembler | Call | File | Source lines |
|---|---|---|---|
| KickAssembler | `-debugdump` | `.dbg` | yes |
| sjasmplus (Z80) | `--sld`, happens by itself | `.sld` | yes |
| cc65 | `ca65 -g`, `ld65 --dbgfile` | `.dbg` | yes |
| ACME, 64tass, ld65 | VICE labels | `.vs`, `.lbl`, `.labels` | no, names only |
| asm68k (Amiga) | `node scripts/asm68k.mjs demo.asm` | `.dbg` | yes |
| vasm (Amiga) | `vasmm68k_mot -Fhunkexe -kick1hunks -linedebug -o demo demo.asm` | the program | yes |
| gcc (Amiga) | `m68k-amigaos-gcc -mcrt=nix13 -g -o demo demo.c` | the program | yes |
| vlink and others (Amiga) | executable with HUNK_SYMBOL | the program | no, names only |

- Steps skip interrupts and subroutines without source (KERNAL). A breakpoint in an interrupt routine
  does stop.
- Where there is no source, the disassembly opens, with breakpoints and steps per instruction.
- When stopped, registers and memory values are shown at the end of the source lines. With the VIC-II, a red
  line in the picture marks the raster beam. The variables contain registers, symbols and the video chip, for the
  VIC-II with its sprites, on the C128 also the VDC; registers and bytes at labels can be changed.
- While debugging, F5, F6, F10 and F11 control the debugger even when the emulator has the focus.
- Expressions work in watch, debug console, conditions and logpoints (`X is {x}`):
  `a == $05 && [counter] > 3`. A label is its address, `[counter]` the byte there, `w[$0314]` the word.
  Hit count: `5` from the fifth time on, `% 50` every fiftieth time.
- The call list is estimated: there are no stack frames, so return addresses are searched on the stack. In C programs for the
  Amiga it is exact.
- **Data breakpoints** answer "who writes to this address?": right-click a symbol or VIC register in the variables view
  and choose "Break on Value Change" (every write counts, even of the same value), "… Read" or "… Access"; or add an
  address with the button in the breakpoints view. The computer halts behind the instruction; the debug console names it,
  with the old and the new value. Conditions also know `new` and `old`: `new != old`. They are off while a program is
  loading, because the memory test of the KERNAL writes everywhere. Only the CPU is watched, not the video chip.

### Sprites

"Show Sprites" (button of the emulator tab on C64, C128, Amiga and Atari) shows all sprites on the screen as pictures, with position, colours and
the address of their data. It follows the computer while it runs, and every stop.

![The eight sprites of the C64 demo with their colours and addresses](docs/images/sprites.png)

- One that the program uses several times in a picture, by a multiplexer or the copper, appears as often. The core writes down each sprite when the chip begins it.
- When stopped in the middle of the picture, those below the beam are still from the picture before.
- Attached sprites of the Amiga are one with 15 colours. A sprite that the CPU writes directly to the data registers, without DMA, is missing.
- On the Atari, a shape is what a player or missile shows without a larger gap; every line has the colour that it had at that moment.
- The shapes are read from memory when you look; if the program has changed them since, you see the new ones. Only on the Atari they are written down, too.

### BASIC

F5 or the bug button in `demo.bas` debugs the program line by line, on the C64, VIC-20, C16, C116, Plus/4, C128, PET and Atari.

- Breakpoints on lines, steps over, into and out of `GOSUB`, and the call list shows the open ones. A loop within one line is one step.
- The variables view has the variables of the program with their arrays; numbers can be changed, texts not. Their values are also at
  the end of the lines and on hover. As in the ROM of Commodore, only the first two letters of a name count.
- Watch, conditions and logpoints take numbers and elements as BASIC writes them: `i=5 and a(i,2)<>0`, `x is {x*2}`. Texts can be
  shown, but only tests can compare them.
- It needs the `.bas` next to the `.prg` or `.sav`, and no symbol file. `"request": "attach"` does not know the lines; [tests](#testing-programs) and the
  [MCP server](#mcp-server) do.

### Amiga

- The operating system decides where a program is in memory. Breakpoints therefore stay grey until the program is there,
  and "Break on start" halts in the boot block. `section NAME` in the source marks every part that is loaded on its own;
  it is recognised by its first 16 bytes.
- Expressions: `d0`, `d0.w`, `a5`, `sr`; `[x]` byte, `w[x]` word, `l[x]` longword; `w[frame(a5)]` as in the source, with
  constants such as `frame = 0`. Values are unsigned, only `d0 == -1` is understood.
- Hovering `frame(a5)` shows address, byte, word and longword; at the end of the lines are the values behind `a5` and
  `a6`, in the current line those of all registers.
- The variables view has the custom chips: display mode, DMA, interrupts, copper lists, blitter, audio, colours, sprites;
  also what the CPU cannot read. On AGA the colours are the first 32 with 12 bits.
- "Show Copper List" (button of the emulator tab) opens the whole list as a document: registers by name, waits as lines of the
  picture, addresses put together, colours. It follows jumps, marks where the copper is and is read again at every stop; without
  the debugger, the command shows the current state.
- A click beside a line of that list sets a breakpoint for the copper: the computer halts once the copper has executed the
  instruction, a `WAIT` when it is over; the CPU finishes its current instruction. Conditions, hit counts and log messages work,
  too. The address counts: a program with two lists that take turns only halts in the one where the breakpoint is.
- "Show Blits" lists what the blitter has done in this picture and the one before: line of the picture, kind (copy, clear, fill, line,
  combine) and size, memory ranges with modulos, the function of A, B and C in readable form, and who has started it, with a link to
  the source. A breakpoint in such a line halts right before the next blit from the same place. Suspicious settings are noted, for
  example a fill that does not go backwards.
- Data breakpoints also see what the blitter and the disk write, with the place that has started the blitter. What DMA reads
  does not count.
- `.asm` files get the language "68000 Assembler" if the `retro.json` next to them says `"machine": "amiga"`; `.m68k` and
  `.68k` always.
- Data breakpoints see only the CPU, not blitter, copper or disk.
- While AmigaDOS loads an executable, the tab shows a loading screen and the computer runs as fast as possible, without
  sound: two to four seconds instead of up to 25. If the program does not start, the shell appears with its message.
- Executables start without a disk: the emulator puts them on one that boots and runs them from the shell, at most about
  850 KB. Unless `ramExpansion` says otherwise, they get 8 MB of fast memory with AROS, which leaves little room on an
  A500. The extension `.exe` appears in the menus; F5 in a source file also finds a program without extension.
- Kickstart 1.x loads only the older kinds of hunks. "Unable to load program: Error code 121" means that vasm needs
  `-kick1hunks`, for gcc `-mcrt=nix13` is the right library. AROS and Kickstart 2.0 or later do not mind.
- Labels and lines of executables are read from the program itself: HUNK_SYMBOL, HUNK_DEBUG in the format LINE (vasm) and
  DWARF (gcc). C programs stop in `main()`; functions, global and static variables have the names of the source.
- **Assembler and C compiler:** "Retro Emulator: Install Amiga Tools" downloads vasm, vlink and gcc from
  [AmigaPorts](https://github.com/AmigaPorts/m68k-amigaos-gcc) (macOS on Apple silicon, Linux x86-64; on Windows it opens
  the page with the installer), checks the checksum and adds the programs to the `PATH` of the terminals in VS Code. They are
  in `~/.retro-emulator`. The autodocs come from the [NDK 3.2](https://aminet.net/package/dev/misc/NDK3.2) that Hyperion
  publishes.
- **System functions:** pointing at one (`OpenLibrary`, `_LVOWaitTOF`) shows prototype, registers, offset and its autodoc, in
  assembler and, next to a `retro.json` for the Amiga, in C. Other autodocs: setting `retroEmulator.autodocFolder`.
- **Includes:** gcc finds them by itself; for vasm `$AMIGA_INCLUDE` names the folder in the terminals:
  `vasmm68k_mot -I$AMIGA_INCLUDE …`, then `include "lvo/exec_lib.i"`. The C/C++ extension of Microsoft gets
  them from us for C files next to a `retro.json` for the Amiga. If CMake Tools or a similar extension is active, too, it needs
  the setting `"C_Cpp.default.configurationProvider": "undefined_publisher.retro-emulator"`, which we offer to add.
- **Variables of C:** the variables view has the locals of every function in the call list, with structures, arrays and pointers
  to open; they can be changed. Inlined functions are levels of their own. Hover, watch and the debug console understand
  `node->points[2]`, `*p`, `&x` and `count + 1`, conditions and logpoints numbers and pointers such as `i == 5`. Compile with
  `-O0` to see everything. With `-Og` or `-O2` some variables are "optimized away", and because of a mistake in gcc 16 for
  the Amiga a value can rarely be wrong while arguments are on the stack; `-gdwarf-4` loses the places of most locals.
- Not covered: stabs (gcc 6 and older), overlays, and programs started from Workbench.

## Atari

[Atari800](https://github.com/libretro/libretro-atari800) emulates the 400, 800, 800XL and 130XE. The free AltirraOS and Altirra BASIC by
Avery Lee are included, so nothing has to be installed; a few old programs that jump into the original ROMs do not run with them.

- **Original ROMs:** "Retro Emulator: Install Atari ROMs" downloads them from a page of the Atari800 project, inside the freeware PC Xformer 2.5
  (185 KB): the operating systems of the 800 (revision B) and the 800XL, and Atari BASIC (revision C). Or it takes them, also in other
  revisions, from a folder, by content. They come to `~/.retro-emulator/roms/ATARI` and are used from the next start on, by tests and the MCP server,
  too; what is missing still comes from Altirra. "Remove" in the same dialog brings back the free ones.
  The gear in the toolbar shows which are in use, and has a button for the dialog.
- **Keys:** F2 is OPTION, F3 SELECT, F4 START, F5 RESET, F6 HELP, End BREAK, Page Down the key for inverse characters. In tests and for the
  MCP server they are `{OPTION}`, `{SELECT}`, `{START}`, `{F5}`, `{HELP}` and `{BREAK}`.
- **Programs:** a XEX starts at its run address, disks and cassettes boot by themselves. BASIC is off then, as with OPTION held while
  switching on; without a program there is the BASIC prompt.
- **More drives:** `"disks": ["data.atr", "save.atr"]` in the `retro.json` puts disks into `D2:` and `D3:`, up to `D8:`. What a program writes stays in
  the emulator and is gone with the next start; your files do not change.
- **More memory for the 400 and 800:** `"ramExpansion"` from 128 to 4096 is an Axlon RAMdisk (16 KB at $4000, chosen by $CFFF), 16, 80 or 144 a Mosaic
  RAM Select (4 KB at $C000, chosen by a write to $FFC0 and up). The computer has 48 KB besides; for the 400 there is also 32, just that.
- **Atari BASIC:** with `"machine": "atari"` in the `retro.json`, F5 on `demo.bas` builds `demo.sav`, starts and debugs it as in [BASIC](#basic), with
  the original BASIC and Altirra. The text is as `LIST` shows it. Lower case is allowed, `;` in front leaves a line out, and characters without a key are
  written as `{clear}`, `{up}`, `{3 down}`, `{esc}`, `{ctrl-a}`, `{heart}` or `{$7d}`; `{inv}` and `{norm}` go around inverse ones. What the ROM would
  answer with an error when typing appears as a mistake in the source: a missing comma, a text in place of a number, `READ A(1)`. Watch and tests also
  know parts of texts, `t$(2,3)`. `set` in a test changes only variables that the program has.
- **Debugger:** as for the other computers with a 6502, with source for programs by KickAssembler and cc65. "Hardware" shows display list,
  modes, colours, players and voices as they were last written, which the CPU itself cannot read.
- **Players and missiles:** as pictures with "Show Sprites", see [above](#sprites).
- **Display list:** "Show Display List" (button of the emulator tab) opens it as a document: line of the picture, mode, height, address of the screen,
  scrolling, interrupts and jumps. It marks what ANTIC shows now and is read again at every stop. A click beside a line sets a breakpoint: the
  computer halts when ANTIC begins with that instruction, once per picture; conditions, hit counts and log messages work, too. The MCP server
  has the tool `display_list`, and breakpoints with `on: "antic"`.
- **Example:** [demo.asm](examples/atari/demo-asm/demo.asm) shows how to write a XEX with KickAssembler.

## Atari consoles

[Stella 2014](https://github.com/libretro/stella2014-libretro) emulates the 2600, [Atari800](https://github.com/libretro/libretro-atari800) the 5200 and
[ProSystem](https://github.com/libretro/prosystem-libretro) the 7800. They come in the extension "Retro Emulator: Atari" and need no ROMs, only a cartridge.

- **Cartridges:** A26, A52, A78, and CAR for the 5200. A `.bin` needs a name such as `game (atari7800).bin`, or `"machine"` in the `retro.json`. The cores recognize
  the kind of bank switching themselves.
- **Joystick:** the cursor keys or a gamepad. The second button of the 5200 and 7800 is Shift, in tests and for the MCP server `fire2`. The stick of the 5200 is
  analog in the original; here it is in the middle or all the way to one side.
- **Keypad of the 5200:** 0 to 9, `*` and `#`; F4 is START, P or F2 PAUSE, F5 RESET.
- **Switches of the 2600 and 7800:** F3 SELECT, F4 or F5 RESET, F7 and F8 the difficulty of the left and right player (A or B). On the 2600 F6 changes between
  colour and black and white, on the 7800 F2 is PAUSE. In tests and for the MCP server `{F3}` and so on.
- **Debugger:** as for the other computers with a 6502, with source for programs by KickAssembler and cc65. "Hardware" shows what was last written to the chips:
  players, missiles and playfield of the TIA, the lists of MARIA with all their objects, voices, switches and the bank. The 5200 has the display list and
  "Show Sprites" like the computers, see [above](#atari).
- **BIOS:** the 5200 starts with the free one by Avery Lee, the 7800 goes straight to the cartridge. Your own is `bios` in [`roms`](#your-own-roms).
- **Not there:** the keypad and driving controllers, light guns, and paddles as a knob: games for paddles are steered with the cursor keys. "Show Sprites" for the 2600
  and 7800. A breakpoint does not tell banks at the same address apart.

## ZX Spectrum

[Fuse](https://github.com/libretro/fuse-libretro) emulates the 16K, 48K, 128K, +2, +2A and +3. It comes in the extension "Retro Emulator: Sinclair". The ROMs are included; Amstrad allows that.

- **Programs:** TAP and TZX load and start by themselves, snapshots (Z80, SNA, SZX) and disks (DSK, TRD, SCL) too. A `.tap` that begins as one of the
  C64 or C16 is for those.
- **Model:** a 48K, unless the program needs another one or the `retro.json` names it.
- **Keys:** characters as you type them; Ctrl is Symbol Shift, Esc is BREAK, Tab the extended mode. On the 48K a letter at the beginning of a command
  is a keyword: P writes `PRINT`.
- **Joysticks:** a Kempston in port 1, a Sinclair joystick (keys 6 to 0) in port 2.
- **Debugger:** breakpoints at addresses and for data, steps, registers of the Z80 with the second set, disassembly with the undocumented instructions.
  An LDIR is one step, and so is a HALT together with its interrupt. Expressions know `a` to `l`, `bc`, `de`, `hl`, `ix`, `iy`, `sp` and flags in `f`.
  BASIC is not there yet.
- **Assembler:** [sjasmplus](https://z00m128.github.io/sjasmplus/documentation.html) comes with the extension. F5 on an `.asm`, `.s` or `.a80` builds it and stops
  at breakpoints in the source, if the `retro.json` next to it says `"machine": "spectrum"` or the source has a `DEVICE ZXSPECTRUM…`. The program
  begins at the label `start` or `main`, otherwise at the first `ORG`, and becomes a snapshot, or a tape if the `program` of the `retro.json` ends in `.tap`.
  A source with `SAVESNA` or `SAVETAP` decides that itself. In the 128K, breakpoints do not tell RAM pages at the same address apart.

## Z80 of the C128

F5 on an assembler source for the Z80 builds and debugs it on the C128, too, if the `retro.json` next to it says `"machine": "c128"`. It is
taken for one if it uses instructions such as `ld a,1`, `djnz`, `ldir` or `exx`; others are for the 8502.

- **Program:** a PRG for `RUN`. We add the BASIC line and the part for the 8502 that starts the Z80 at the label `start` or `main`, otherwise at
  the first instruction. Up to $1C3F the memory belongs to them; without `ORG` the source begins at $1C40. A source with `SAVEBIN "….prg"` writes
  its program itself.
- **Memory:** RAM bank 0 and the chips. The chips are ports: `out (c),a` with the address in `bc`. Below $1000 the Z80 sees its own ROM, so the screen
  at $0400 is out of reach; the example has one at $2C00.
- **Back to BASIC:** `ld bc,$d505`, `ld a,$b1`, `out (c),a`. The next `SYS 7181` lets the Z80 go on behind that.
- **Debugger:** registers, call stack, steps and disassembly are those of the CPU that runs at that moment. Breakpoints are addresses and hold for both.

## Examples

To try one, open its source file and press F5; the first time that builds the program:

| Example | Shows |
|---|---|
| [examples/c64/demo-asm](examples/c64/demo-asm/demo.asm) | sprites, raster bars, scroller, music; with tests |
| [examples/c64/demo-bas](examples/c64/demo-bas/demo.bas) | BASIC V2: sprites, music, joystick |
| [examples/c128/demo-asm](examples/c128/demo-asm/demo.asm) | two pictures at once: raster bars and sprites by the VIC-II, plasma and scroller by the VDC; RAM bank 1, 2 MHz in the border |
| [examples/c128/demo-z80](examples/c128/demo-z80/demo.asm) | the other CPU of the C128: colour bars, fine scroller and a tune by the Z80; the space bar goes back to BASIC; with tests |
| [examples/vic20/demo-asm](examples/vic20/demo-asm/demo.asm) | unexpanded VIC-20: raster bars exact to the cycle, scroller with single pixels, four voices; with tests |
| [examples/vic20/demo-bas](examples/vic20/demo-bas/demo.bas) | a ball that paints, steered by joystick |
| [examples/plus4/demo-asm](examples/plus4/demo-asm/demo.asm) | plasma in all 121 colours, fine scroller, music; also runs on the C16; with tests |
| [examples/c16/demo-bas](examples/c16/demo-bas/demo.bas) | the graphics and sound commands of BASIC 3.5 |
| [examples/pet/demo-asm](examples/pet/demo-asm/demo.asm) | CBM 8032: plasma in 80 columns, melody on the CB2 line; with tests |
| [examples/pet/demo-bas](examples/pet/demo-bas/demo.bas) | PET 4032: kaleidoscope of graphics characters |
| [examples/atari/demo-asm](examples/atari/demo-asm/demo.asm) | plasma in the 16 hues of the GTIA, four players, a title with a colour per line, fine scroller, three voices; runs on a 400 with 16 KB, too; with tests |
| [examples/atari/demo-bas](examples/atari/demo-bas/demo.bas) | Atari BASIC: a fan whose colours wander, two players, melody and bass, joystick; with tests |
| [examples/atari2600/demo-asm](examples/atari2600/demo-asm/demo.asm) | Atari 2600: a saucer, a star and mountains below an evening sky, drawn line by line in 4 KB; with tests |
| [examples/atari5200/demo-asm](examples/atari5200/demo-asm/demo.asm) | Atari 5200: a ship that follows the stick, both buttons and the keypad; with tests |
| [examples/atari7800/demo-asm](examples/atari7800/demo-asm/demo.asm) | Atari 7800: a double helix of 26 balls by MARIA, a colour for every line, two voices; with tests |
| [examples/spectrum/demo-asm](examples/spectrum/demo-asm/demo.asm) | ZX Spectrum 48K and 128K: colours that run through a title, fine scroller, stripes in the border, a tune by the beeper; with tests |
| [examples/amiga/demo-asm](examples/amiga/demo-asm/demo.asm) | OCS and AGA in one: glass cube by the blitter, plasma in 32 or 256 colours, 192 stars, scroller with reflection, four voices; the mouse turns the cube |
| [examples/amiga/demo-vasm](examples/amiga/demo-vasm/demo.asm) | program for the shell, by vasm: 14 balls by the blitter, sky and moving reflection by the copper, three voices |
| [examples/amiga/demo-c](examples/amiga/demo-c/demo.c) | the same in C, by gcc: 180 points turn and change from torus to sphere to cube, copper bars, music in an interrupt |

## Testing programs

Files named `*.c64test` appear in the test explorer of VS Code and run in a computer without a window,
the one from `retro.json` or by the load address. Example:
[examples/c64/demo-asm/demo.c64test](examples/c64/demo-asm/demo.c64test).

    program main.prg                    // relative to this file; "symbols file" if not next to it

    setup                               // optional, before every test
      set [lives] = 3

    test "a hit costs a life"
      call hit x=2                      // runs one subroutine until its RTS
      expect [lives] == 2
      expect cycles < 200

    test "the title appears"
      run until [ready] == 1 within 200 frames
      expect screen contains "press fire"

Every test starts from the same state: program loaded, stopped before its first instruction (address from
the SYS line; without one, shortly after the start).

| Step | |
|---|---|
| `run 50 frames` | 50 frames are one second |
| `run to label`, `run to main.asm:42` | until the program gets there |
| `run to 100`, `call 200`, `set score = 3`, `expect t$ == "over"` | in [BASIC](#tests-of-a-basic-program) |
| `run until [state] == 2` | checked after every frame |
| `call sub a=5 x=$10` | registers are optional; interrupts keep running |
| `set x = 3`, `set [addr] = 3`, `set w[addr] = $1234`, `set l[addr] = 1`, `set bytes addr = 1 2 $ff` | registers and memory |
| `type "run\n"` | special keys in braces: `{F1}`, `{HOME}`, `{ESC}`, `{HELP}` |
| `joystick 2 up fire for 10 frames` | 10 frames and the usual port if omitted (1 on the VIC-20, otherwise 2), then released |
| `expect [lives] == 2`, `expect a < 5 && x == 0` | expressions as in the debugger |
| `expect bytes addr == 1 2 $ff` | several bytes |
| `expect screen contains "text"`, `expect screen lacks "text"` | one line of the text screen, case does not count |

- `run to`, `run until` and `call` fail after 500 frames, or as many as `within 100 frames` says.
- `cycles` are the CPU cycles of the last `run` or `call`, including interrupts and what the video chip takes.
- As in C, `&` binds weaker than `==`: write `([$d800] & 15) == 1`.
- The tests run the built program; assembling is up to you. With "continuous run" in the test explorer they
  start again after every build, in BASIC whenever the source is saved.
- **Debug a test:** right-click its icon beside the line, "Debug Test". It runs in the emulator tab and stops at your
  breakpoints, in the program and in the test file. F10 executes one step of the test, F11 goes into the
  routine that `call` starts. If the test fails, the computer halts at that line, so that you can look at memory and
  registers; continuing ends the test.
- If `retro.json` has `configurations`, every test runs in each of them.
- Amiga: a test starts at the first instruction of the last `section`; registers are `d0` to `d7`, `a0` to `a7`, `pc`,
  `sr`, `usp` and `ssp`: `call add d0=5`. There is no text screen to compare. While the program has not taken over the
  computer yet, `cycles` includes the interrupts of the system.
- <a id="tests-of-a-basic-program"></a>**Tests of a BASIC program** name the `.prg` as usual, on the Atari the `.sav`; without it, or if the `.bas` next to it is newer, that is built in memory.
  Places are numbers of lines: `run to 100`, and `call 200` is a `GOSUB 200`, at the next statement of the program.
  `set score = 3` and `set n%(2) = 3` change variables and add missing ones, so that a subroutine can be tested alone; arrays
  must have been dimensioned. Conditions are written as in BASIC (`x=3 and a(i,2)>0`), and texts can be compared with a
  text in quotes, where case does not count. There are no registers: `a` and `x` are variables. Example:
  [examples/c64/demo-bas/demo.c64test](examples/c64/demo-bas/demo.c64test).
- Without VS Code, also for CI: `node out/test/cli.js main.c64test`, with `--configuration NAME` in only one. Exit code 1 if something fails.

## MCP server

A computer without a window for language models: choose one, start a program, let it run, type, use joystick and mouse, read
the screen as text or picture, set breakpoints and logpoints, step, read and change memory and
registers, save and restore the state, run test files. The computer is halted between calls, so results do not depend on
how fast the model answers.

It can also use the computer in the emulator tab, so that you watch or play along: ask for it ("look at what is running in my
emulator tab", "start the demo in the tab"). The tool `tab` attaches to what is running there, `start` with `tab: true` starts a
program there. All other tools then work on it, with these differences:

- It runs in real time and goes on between calls, until you or the model halt it. The toolbar of the tab shows "MCP".
- While you debug with F5, the model can look, step and evaluate, but it cannot change your breakpoints.
- Its own breakpoints are gone when you start another program, or when it disconnects.
- The model finds the window of VS Code with the folder it was started in, otherwise the one opened last.
- Only programs of your own user on this computer can connect. The setting `retroEmulator.mcpAccess` turns it off.

`start` also takes a `.bas`, and builds it in memory if the `.prg` next to it is older or missing. Breakpoints are then numbers of lines, `step`
goes line by line, and the answers have the variables, which `set_variable` changes. More on this [above](#basic).

In this repo [.mcp.json](.mcp.json) sets it up (after `npm run compile`). In other projects, with the
absolute path to this repo:

    { "mcpServers": { "retro-emulator": { "command": "node", "args": ["/path/to/retro-emulator/out/mcp/server.js"] } } }

## Development

- `src/panel/`, `src/webview/` emulator tab
- `src/core/` interface `EmulatorCore`, adapter for the libretro cores
- `src/debug/` debug adapter, symbols and line information
- `src/headless/` computer without a window, for tests and MCP server
- `src/test/` test files, test explorer, command line
- `src/mcp/` MCP server
- `src/live/` its way into the emulator tab
- `media/cores/` built WASM cores (not checked in)
- `packs/` the extensions that bring the cores to the user, one per family of computers
- `wasm/` cores as submodules, build, our own exports
- `l10n/`, `package.nls.*.json` translations

Decisions: [docs/adr](docs/adr/README.md).

    git submodule update --init --depth 1
    npm install
    npm run build:cores    # needs Emscripten, writes to media/cores/ and media/tools/; single ones: sh wasm/build.sh pet
    npm run compile
    npm run install:roms   # Commodore ROMs from the VICE project, or from a folder: npm run install:roms -- /path
    npm run install:roms -- atari   # optional: those of the Atari, or from a folder: npm run install:roms -- atari /path
    npm run install:tools  # KickAssembler, and vasm and gcc for the Amiga, to build the examples; KickAssembler needs Java
    npm test
    npm run build:examples   # what is missing or old in examples/, also part of npm test; needs the tools of both "Install …" commands and Java
    npm run build:fixtures   # programs in test/fixtures for the tests of C; needs m68k-amigaos-gcc in the PATH
    npm run package        # all extensions as .vsix
    npm run test:vscode    # debugger in the real VS Code, briefly opens a window

Then F5 in VS Code (launch configuration "Develop extension"). New interface texts go through `t()`
with an English literal and need an entry in `l10n/bundle.l10n.de.json`; `test/l10n.cjs` checks that.

License: [LICENSE](LICENSE); components of others, among them AROS and the Codicons: [COPYING.md](COPYING.md).
