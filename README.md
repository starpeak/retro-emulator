# retro-emulator

VS Code extension that emulates the 8-bit computers of Commodore (C64, C128, VIC-20, C16, C116, Plus/4, PET), with
debugger, tests and MCP server; an Amiga core is built but not in the tab yet. Working title. License: GPL-3.0-or-later (because of the emulator cores).

- `src/panel/`, `src/webview/` emulator tab
- `src/core/` interface `EmulatorCore`, adapter for the libretro cores
- `src/debug/` debug adapter, symbols and line information
- `src/headless/` computer without a window, for tests and MCP server
- `src/test/` test files, test explorer, command line
- `src/mcp/` MCP server
- `media/cores/` built WASM cores (not checked in)
- `wasm/` cores as submodules, build, our own exports
- `l10n/`, `package.nls.*.json` translations

Sister project with the tools that need no emulator: `../retro-tools` (MIT). This project may include
retro-tools, not the other way round. Decisions: [docs/adr](docs/adr/README.md).

## Status

- The tab ("Retro Emulator: Open") starts a C64 with BASIC prompt, sound and keyboard; "Retro Emulator: Start
  Computer …" offers all computers.
- "Retro Emulator: Run Program" (also in the context menu of the explorer) loads PRG, D64, T64, TAP,
  CRT or P00.
- Which computer a program gets, see [below](#which-computer-a-program-gets). Debugger, tests and MCP server work with
  all of them.
- C128: both video chips always run; the toolbar shows the picture of the VIC-II (40 columns), the VDC (80 columns)
  or both at the same time. Not covered: the Z80, so no debugging in CP/M.
- PET: no joystick, because it has no port for one; no SuperPET (6809).
- Toolbar: pause, reset, sound, speed (50 %, 100 %, 200 %, maximum), joystick, drive LED, fullscreen.
- Fullscreen: button, double click on the picture or Cmd+Enter (Ctrl+Enter). It uses the zen mode of
  VS Code; whether the tab bar stays depends on the setting `zenMode.showTabs`.
- After reloading the window the tab continues where it was (state saved every 2 seconds). What a
  program writes to a disk image does not end up in the file.
- The interface follows the display language of VS Code: English and German.
- PUAE (Amiga, AGA) runs headless, but not in the tab yet.
- Tests for programs, see below.

## Which computer a program gets

`retro.json` decides, then the file name (`*_vic20.*` or `* (vic20).*`), then the load address of a PRG:

| Computer | Core (VICE) | Video chip | Name | Load address |
|---|---|---|---|---|
| C64 | x64sc | VIC-II | `c64` | all others |
| C128 | x128 | VIC-II and VDC | `c128` | `$1C01` |
| VIC-20 | xvic | VIC | `vic20`, `vc20` | `$1001`; `$1201` with 8 KB expansion |
| C16, C116, Plus/4 | xplus4 | TED | `c16`, `c116`, `plus4` | `$1001`, if too long for the VIC-20: Plus/4 |
| PET, CBM | xpet | CRTC, or the fixed logic of the 2001 and 3000 | `pet` | `$0401` |

Short programs for the C16 load to the same address as those for the VIC-20: name them or use a `retro.json`.

## retro.json: which computer a program needs

A file `retro.json` in the folder of a program defines the emulation, for the tab, the debugger, the tests and the MCP
server. All entries are optional; VS Code suggests them and marks mistakes.

    { "machine": "c128", "program": "demo.prg", "columns": "both" }

| Entry | |
|---|---|
| `machine` | `"c64"`, `"c128"`, `"vic20"`, `"c16"`, `"c116"`, `"plus4"` or `"pet"`; if omitted, file name and load address decide |
| `model` | PET: `"2001"`, `"3008"`, `"3016"`, `"3032"`, `"4016"`, `"4032"`, `"8032"` (default), `"8096"`, `"8296"`; `"3032B"` and `"4032B"` have the business keyboard |
| `program`, `symbols` | relative to the folder; F5 in any source file there starts this program |
| `video` | `"pal"` (default) or `"ntsc"` |
| `sid` | C64, C128: `"6581"` or `"8580"` |
| `ramExpansion` | in KB. C64, C128: REU, 128 to 16384. VIC-20: 3, 8, 16, 24 or 35; if omitted, the load address decides |
| `columns` | C128: picture at the start, 40 (VIC-II), 80 (VDC) or `"both"` at the same time; `expect screen` and the MCP server then use both, too |
| `joystick` | port for the cursor keys at the start, 0: they stay cursor keys |

It applies to every program in the folder. It can also be started itself: play and bug button at the top right, context
menu in the explorer, or as `program` of a launch configuration.

## Keys

The typed character counts, independent of the layout of the host keyboard. In addition:

| Host | Emulated computer |
|---|---|
| Esc | RUN/STOP |
| Page Up | RESTORE |
| Tab | CTRL |
| Left Ctrl | Commodore key |
| Home | CLR/HOME |
| End | ESC on the C128, C16, C116, Plus/4 and PET with business keyboard |
| Help | HELP on the C128, C16, C116 and Plus/4 |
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
| cc65 | `ca65 -g`, `ld65 --dbgfile` | `.dbg` | yes |
| ACME, 64tass, ld65 | VICE labels | `.vs`, `.lbl`, `.labels` | no, names only |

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
- The call list is estimated: the 6502 has no stack frames, so return addresses are searched.
- **Data breakpoints** answer "who writes to this address?": right-click a symbol or VIC register in the variables view
  and choose "Break on Value Change" (every write counts, even of the same value), "… Read" or "… Access"; or add an
  address with the button in the breakpoints view. The computer halts behind the instruction; the debug console names it,
  with the old and the new value. Conditions also know `new` and `old`: `new != old`. They are off while a program is
  loading, because the memory test of the KERNAL writes everywhere. Only the CPU is watched, not the video chip.

To try it, open a source file and press F5:

| Example | Shows |
|---|---|
| [examples/c64/demo-asm](examples/c64/demo-asm/demo.asm) | sprites, raster bars, scroller, music; with tests |
| [examples/c64/demo-bas](examples/c64/demo-bas/demo.bas) | BASIC V2: sprites, music, joystick (built with `petcat` from VICE) |
| [examples/c128/demo-asm](examples/c128/demo-asm/demo.asm) | two pictures at once: raster bars and sprites by the VIC-II, plasma and scroller by the VDC; RAM bank 1, 2 MHz in the border |
| [examples/vic20/demo-asm](examples/vic20/demo-asm/demo.asm) | unexpanded VIC-20: raster bars exact to the cycle, scroller with single pixels, four voices; with tests |
| [examples/vic20/demo-bas](examples/vic20/demo-bas/demo.bas) | a ball that paints, steered by joystick |
| [examples/plus4/demo-asm](examples/plus4/demo-asm/demo.asm) | plasma in all 121 colours, fine scroller, music; also runs on the C16; with tests |
| [examples/c16/demo-bas](examples/c16/demo-bas/demo.bas) | the graphics and sound commands of BASIC 3.5 |
| [examples/pet/demo-asm](examples/pet/demo-asm/demo.asm) | CBM 8032: plasma in 80 columns, melody on the CB2 line; with tests |
| [examples/pet/demo-bas](examples/pet/demo-bas/demo.bas) | PET 4032: kaleidoscope of graphics characters |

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
| `run until [state] == 2` | checked after every frame |
| `call sub a=5 x=$10` | registers are optional; interrupts keep running |
| `set x = 3`, `set [addr] = 3`, `set w[addr] = $1234`, `set bytes addr = 1 2 $ff` | registers and memory |
| `type "run\n"` | special keys in braces: `{F1}`, `{HOME}`, `{ESC}`, `{HELP}` |
| `joystick 2 up fire for 10 frames` | 10 frames and the usual port if omitted (1 on the VIC-20, otherwise 2), then released |
| `expect [lives] == 2`, `expect a < 5 && x == 0` | expressions as in the debugger |
| `expect bytes addr == 1 2 $ff` | several bytes |
| `expect screen contains "text"`, `expect screen lacks "text"` | one line of the text screen, case does not count |

- `run to`, `run until` and `call` fail after 500 frames, or as many as `within 100 frames` says.
- `cycles` are the CPU cycles of the last `run` or `call`, including interrupts and what the video chip takes.
- As in C, `&` binds weaker than `==`: write `([$d800] & 15) == 1`.
- The tests run the built program; assembling is up to you. With "continuous run" in the test explorer they
  start again after every build.
- **Debug a test:** right-click its icon beside the line, "Debug Test". It runs in the emulator tab and stops at your
  breakpoints, in the program and in the test file. F10 executes one step of the test, F11 goes into the
  routine that `call` starts. If the test fails, the computer halts at that line, so that you can look at memory and
  registers; continuing ends the test.
- Without VS Code, also for CI: `node out/test/cli.js main.c64test`. Exit code 1 if something fails.

## MCP server

A computer without a window for language models: choose one, start a program, let it run, type, use the joystick, read
the screen as text or picture, set breakpoints and logpoints, step, read and change memory and
registers, save and restore the state, run test files. The computer is halted between calls, so results do not depend on
how fast the model answers. It is separate from the one in the tab.

In this repo [.mcp.json](.mcp.json) sets it up (after `npm run compile`). In other projects, with the
absolute path to this repo:

    { "mcpServers": { "retro-emulator": { "command": "node", "args": ["/path/to/retro-emulator/out/mcp/server.js"] } } }

## Open before a release

- Add the full GPL text as `LICENSE` (https://www.gnu.org/licenses/gpl-3.0.txt)
- The ROMs of all computers are embedded in the VICE cores; settle whether they may be distributed
  ([ADR-EMU-0005](docs/adr/0005-use-libretro-cores-vice-for-commodore-puae-for-amiga.md))

## Development

    git submodule update --init --depth 1
    npm install
    npm run build:cores    # needs Emscripten, writes to media/cores/; single ones: sh wasm/build.sh pet
    npm run compile
    npm test
    npm run test:vscode    # debugger in the real VS Code, briefly opens a window

Then F5 in VS Code (launch configuration "Develop extension"). New interface texts go through `t()`
with an English literal and need an entry in `l10n/bundle.l10n.de.json`; `test/l10n.cjs` checks that.

Icons: [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, CC BY 4.0.
