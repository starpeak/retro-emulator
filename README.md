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
- Toolbar: pause, reset, sound, speed (50 %, 100 %, 200 %, maximum), joystick, drive LED.
- After reloading the window the tab continues where it was (state saved every 2 seconds). What a
  program writes to a disk image does not end up in the file.
- The C64 core offers halt, single step, breakpoints, registers and memory (`EmulatorCore`), without
  a user interface so far.
- PUAE (Amiga, AGA) is built and runs headless, but not in the tab yet.
- Debug adapter, test run and MCP server are still missing.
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

## Open before a release

- Add the full GPL text as `LICENSE` (https://www.gnu.org/licenses/gpl-3.0.txt)
- ROMs are not shipped

## Development

    git submodule update --init --depth 1
    npm install
    npm run build:cores    # needs Emscripten, writes to media/cores/
    npm run compile
    npm run test:smoke

Then F5 in VS Code (launch configuration "Start extension").
