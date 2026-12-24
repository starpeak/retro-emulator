# ADR-EMU-0006: Run the core in the webview, headless in Node

- **Status:** Proposed
- **Date:** 2026-12-24

## Context

The emulator tab needs 50 frames per second, sound and keyboard without noticeable delay. Debugger,
test run and MCP server run in the extension host (Node). A C64 frame is 384 × 272 RGBA, about
420 KB, at 50 Hz about 20 MB/s. Webview and extension host only talk through `postMessage`.

## Considered options

1. **Core in the extension host, send frames to the webview** – one core for everything, the debugger
   has direct access. Cost: 20 MB/s through `postMessage`, a detour for sound and keyboard, stutter
   when the extension host is busy (other extensions share it).
2. **Core in the webview, control by message** – picture straight to the canvas, sound through
   WebAudio, keyboard without a detour. Cost: debugger and MCP server reach the core in the tab only
   through messages, asynchronously.
3. **Core in a worker of the extension host** – takes load off the host, does not solve the transport
   of the picture.

## Decision

Option 2 for the tab. The same class
[`LibretroCore`](../../src/core/libretro/LibretroCore.ts) runs in the webview
([`src/webview/main.ts`](../../src/webview/main.ts), bundled with esbuild) and headless in Node
(`test/smoke.cjs`); it does not depend on Node or VS Code. The extension host
([`src/panel/EmulatorPanel.ts`](../../src/panel/EmulatorPanel.ts)) sends content and commands
(`src/panel/messages.ts`). Test runs and the MCP server without a tab use an instance of their own
in Node.

## Consequences

- Picture, sound and keyboard without transport; the tab stays smooth even when the extension host is
  busy.
- Cost: the debugger for the tab needs a message protocol (halt, registers, memory) instead of direct
  calls. Follow-up work for the debug adapter.
- Risk: the webview allows `wasm-unsafe-eval` in the CSP; required for WebAssembly.
- Sound only starts after a user action in the tab (click or key), a rule of the browsers.
