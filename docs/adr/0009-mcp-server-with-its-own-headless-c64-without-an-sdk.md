# ADR-EMU-0009: MCP server with its own headless C64, without an SDK

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

Language models should be able to run, look at and debug C64 programs, in any MCP client and not only
in VS Code. The core in the tab is reachable only through the extension host and runs against the
clock ([ADR-EMU-0006](0006-run-the-core-in-the-webview-headless-in-node.md)). A model needs seconds
to minutes between two calls; a C64 that keeps running meanwhile gives different results every time.

## Considered options

1. **Access to the live tab** – user and model see the same C64. Cost: works only with VS Code open,
   needs a channel from a foreign process into the extension host, and both control the same machine.
2. **Process of its own with a headless C64** – works everywhere, repeatable. Cost: the user does not
   see what the model does; the state is not shared with the tab.
3. **For the protocol: the official MCP SDK** – complete, but the first runtime dependency of the
   extension, for the few messages of a server that only offers tools.

## Decision

Option 2, without the SDK. [`src/mcp/server.ts`](../../src/mcp/server.ts) speaks JSON-RPC over stdin
and stdout. [`Machine`](../../src/headless/Machine.ts) holds one C64 with the `DebugController` of
[ADR-EMU-0008](0008-debug-logic-next-to-the-core-inline-debug-adapter.md); it is halted between calls,
time passes only in `run`, `type`, `joystick` and `step`. The tools are in
[`src/mcp/tools.ts`](../../src/mcp/tools.ts). Their texts are always English, whatever the language of
VS Code.

## Consequences

- Results do not depend on how fast the model answers; breakpoints, symbols and expressions behave as
  in the debugger of the tab.
- The server is part of the package and starts with `node out/mcp/server.js`; it needs no VS Code.
- Cost: new protocol versions are ours to follow. Resources, prompts and progress messages are missing.
- The server reads every program and symbol file the model names, with the rights of the user.
- It builds only BASIC, in memory and without writing a file. It never runs the `build` command of a `retro.json`; a folder that
  a model opens is not trusted.
- Follow-up: the Amiga is done; access to the live tab came with [ADR-EMU-0015](0015-mcp-server-can-use-the-computer-in-the-tab.md).
