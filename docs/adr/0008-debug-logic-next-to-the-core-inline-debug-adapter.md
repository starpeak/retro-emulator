# ADR-EMU-0008: Debug logic next to the core, inline debug adapter

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

The core in the tab runs in the webview (ADR-EMU-0006), VS Code talks to a debug adapter in the
extension host. A line step can span thousands of instructions: skipping subroutines, letting
interrupts pass, macros. Test run and MCP server should use the same logic headless.

## Considered options

1. **Logic in the adapter, one message per instruction** – simple protocol, but a round trip between
   the processes for every instruction.
2. **Logic next to the core, the adapter only translates** – a step is one message. Cost: a small
   protocol of our own, the controller must use neither Node nor DOM.
3. **Adapter as a process of its own** – common for native debuggers; here it would still have to go
   through the extension host to the webview.

## Decision

Option 2. [`DebugController`](../../src/debug/DebugController.ts) runs next to the core and replaces
`runFrame()` there. [`DebugSession`](../../src/debug/DebugSession.ts) speaks the Debug Adapter
Protocol, reads the symbols and knows the emulator only as a `DebugTarget`
([`protocol.ts`](../../src/debug/protocol.ts)): `PanelTarget` in the tab, `HeadlessTarget` without
one. VS Code loads it as an inline adapter ([`register.ts`](../../src/debug/register.ts)), without a
runtime dependency.

## Consequences

- The same adapter runs in the test against the core in Node (`test/debugger.cjs`) and in a test
  instance of VS Code (`npm run test:vscode`).
- Returns and call list come from a search on the stack; programs that use the stack in unusual ways
  show wrong frames.
- While debugging, the C64 also runs in a hidden tab, in larger steps.
- The controller evaluates conditions and logpoints; the adapter sends them already parsed.
- BASIC works in the same way: one breakpoint at the place in the ROM that every statement passes, and the controller compares the
  pointer to the text ([`interpreter.ts`](../../src/debug/interpreter.ts)). This depends on addresses of each ROM, and other
  ROMs or BASIC extensions do not stop.
- Follow-up: watchpoints; the same for the Amiga is ADR-EMU-0012.
