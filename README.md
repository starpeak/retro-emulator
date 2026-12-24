# retro-emulator

VS Code extension with an embedded C64 and Amiga emulator, tests, debugger and MCP server.
Working title, license: GPL-3.0-or-later (because of the emulator cores).

## Planned content

- `src/panel/` emulator tab (webview)
- `src/core/` interface `EmulatorCore`, adapters for the cores
- `src/debug/` debug adapter, symbol and line information
- `src/test/` headless run, test explorer
- `src/mcp/` MCP server for the tab and a headless core
- `media/cores/` built WASM cores (not checked in)
- `wasm/` cores as submodules, build, our own exports

Sister project with the tools that need no emulator: `../retro-tools` (MIT).
This project may include retro-tools, not the other way round.

## Status

- The tab ("Retro Emulator: Open") starts a C64 (VICE x64sc as WASM) with BASIC prompt, sound and
  keyboard.
- "Retro Emulator: Run Program" (also in the context menu of the explorer) loads PRG, D64, T64, TAP,
  CRT or P00.
- Toolbar: pause, reset, sound, speed (50 %, 100 %, 200 %, maximum), joystick, drive LED, fullscreen.
- Fullscreen: button, double click on the picture or Cmd+Enter (Ctrl+Enter). It uses the zen mode of
  VS Code; whether the tab bar stays depends on the setting `zenMode.showTabs`.
- After reloading the window the tab continues where it was (state saved every 2 seconds). What a
  program writes to a disk image does not end up in the file.
- Debugger for the C64, see below.
- PUAE (Amiga, AGA) is built and runs headless, but not in the tab yet.
- Test run and MCP server are still missing.
- Decisions: [docs/adr](docs/adr/README.md).

## Keys in the C64

The typed character counts, independent of the layout of the host keyboard. In addition:

| Host | C64 |
|---|---|
| Esc | RUN/STOP |
| Page Up | RESTORE |
| Tab | CTRL |
| Left Ctrl | Commodore key |
| Home | CLR/HOME |
| `^` / `_` | up arrow / left arrow |
| Cursor keys, Alt/Option | cursor, or joystick and fire (selectable in the toolbar) |

Gamepads: the first one on the selected port (otherwise port 2), the second one on the other.

## Debugging in the C64

The bug button at the top right of an assembler file (or F5 without a `launch.json`) starts the `.prg`
of the same name next to it. Without breakpoints it stops at the first instruction. As a launch
configuration:

    { "type": "c64", "request": "launch", "name": "C64", "program": "${workspaceFolder}/main.prg",
      "stopOnEntry": true, "preLaunchTask": "build" }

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
- When stopped, registers and memory values are shown at the end of the source lines, and a red line in
  the picture marks the raster beam. The variables contain registers, symbols and the VIC-II with its
  sprites; registers and bytes at labels can be changed.
- While debugging, F5, F6, F10 and F11 control the debugger even when the C64 has the focus.
- Expressions work in watch, debug console, conditions and logpoints (`X is {x}`):
  `a == $05 && [counter] > 3`. A label is its address, `[counter]` the byte there, `w[$0314]` the word.
  Hit count: `5` from the fifth time on, `% 50` every fiftieth time.
- The call list is estimated: the 6502 has no stack frames, so return addresses are searched.
- Not yet: watchpoints.

To try it: [examples/demo](examples/demo/demo.asm) with sprites, raster bars, scroller and music, launch
configuration "C64: Debug demo".

## Open before a release

- Add the full GPL text as `LICENSE` (https://www.gnu.org/licenses/gpl-3.0.txt)
- ROMs are not shipped

## Development

    git submodule update --init --depth 1
    npm install
    npm run build:cores    # needs Emscripten, writes to media/cores/
    npm run compile
    npm test
    npm run test:vscode    # debugger in the real VS Code, briefly opens a window

Then F5 in VS Code (launch configuration "Develop extension").
