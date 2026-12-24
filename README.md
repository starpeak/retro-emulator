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

Scaffold only: the command "Retro Emulator: Open" shows an empty tab.
No core included. According to the draft the next step is the prototype:
load a core in Node, start a PRG, review the existing exports.

## Open before a release

- Add the full GPL text as `LICENSE` (https://www.gnu.org/licenses/gpl-3.0.txt)
- ROMs are not shipped

## Development

    npm install
    npm run compile

Then F5 in VS Code (launch configuration "Start extension").
