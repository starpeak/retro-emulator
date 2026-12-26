# ADR-EMU-0015: The MCP server can use the computer in the tab

- **Status:** Proposed
- **Date:** 2026-12-26

## Context

The MCP server has a computer of its own ([ADR-EMU-0009](0009-mcp-server-with-its-own-headless-c64-without-an-sdk.md)). The user
does not see it, and the model does not see what the user has in front of them: a game that hangs, a program halted in the
debugger. The core runs in the webview, and only the extension host can talk to it. The MCP server is a process of the client.

## Considered options

1. **An MCP server in the extension host** over HTTP – no second process. Cost: a port that every program and, without care, every
   web page can reach; a second configuration for the user; nothing without VS Code.
2. **The same server, connected to the extension host by a socket** – the same tools and the same configuration for both computers.
   Cost: a protocol between the two, and the tools have to be asynchronous.
3. **Mirror the state of the tab into the computer of the server** by a snapshot – simple. Cost: the user still sees nothing of what the
   model does.

## Decision

Option 2. The extension host listens on a socket in a folder that only the user can open, on Windows on a named pipe, and writes its
address with a random token into `~/.retro-emulator/tabs` (mode 0600). The first line of a client has to be the token
([`server.ts`](../../src/live/server.ts), [`client.ts`](../../src/live/client.ts)).

The tools use either [`Machine`](../../src/headless/Machine.ts) or [`TabMachine`](../../src/live/TabMachine.ts). Requests of the debugger go on
to the `DebugController` as those of the debug adapter do; for the rest (frames, keys, picture) there is
[`LiveControl`](../../src/live/LiveControl.ts) next to the core.

The computer in the tab belongs to the user:

- It keeps its clock and runs on between calls. Whoever wants registers has to halt it.
- A debug session of VS Code keeps its breakpoints; the model can look and step.
- When the model disconnects, its breakpoints go and the computer runs on.

Access is on by default: whoever can read the token file is already the user, and the model gets the tab only if the user has set up the
MCP server. The setting has the scope of the application, so that a workspace cannot turn it on.

## Consequences

- One set of tools and texts for both computers.
- Results in the tab depend on time and on what the user does; for tests the computer without a window stays the better choice.
- No stop at the entry and no breakpoints before the start in the tab. On the Amiga breakpoints
  need the program to have started: while it is being loaded, its bytes are also in buffers, and only the CPU tells which ones count.
- `start` in the tab never runs the `build` command of a `retro.json`, as before.
- One user, one tab: two models at the same time would get in each other's way; a second waiting call is refused.
