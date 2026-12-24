# ADR-EMU-0004: Emulator cores as WebAssembly, built outside the repo

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

The cores have to run in two places: in the webview of the emulator tab and headless in Node for
tests and MCP server. A VS Code extension runs on macOS, Windows and Linux, also in remote and web
environments. ROMs (Kernal, BASIC, Kickstart) are protected by copyright.

The options below are reconstructed from a draft
and `README.md`.

## Considered options

1. **Native modules (N-API)** – fast, but one build per platform and architecture, not usable in the
   webview.
2. **External emulator as a process** (for example through a remote monitor) – no build of our own,
   but the user has to install it, the picture gets into the tab only by detours, control through a
   foreign protocol.
3. **Port the cores to JavaScript** – one code base, but unjustifiable effort and lower accuracy.
4. **Cores as WebAssembly** – one build for all platforms, runs in webview and Node. Cost: Emscripten
   toolchain, exports of our own needed for debugger access.

## Decision

Option 4. The sources of the cores are Git submodules under `wasm/`, together with the build script
and our own exports. The built `.wasm` files go to `media/cores/` and are not checked in
(`.gitignore`). ROMs are not shipped; the user provides them through `EmulatorCore.loadRom`
([ADR-EMU-0003](0003-common-emulatorcore-interface-for-all-cores.md)).

## Consequences

- One package for all platforms, the same core in the tab and in the headless run.
- Risk: the speed in the webview is not enough for the Amiga. Measure in the prototype.
- Nothing starts without ROMs; the extension needs a dialog or a setting for the ROM path.
- Open: which core per system. That choice follows after the prototype (load a core in Node, start a
  PRG, review the existing exports) as an ADR of its own.
