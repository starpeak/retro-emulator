# ADR-EMU-0007: Own debug hook in VICE instead of its monitor

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

Debugger, test run and MCP server need halt, single step, breakpoints, registers and memory from the
C64 core. The libretro interface knows none of that. VICE has a monitor, but in the libretro core it
is only a dummy (`retrodep/monitor/monitor.c`). `maincpu_mainloop()` executes exactly one instruction
per call in this core.

## Considered options

1. **Bring the VICE monitor into the core** – comes with conditional breakpoints, watchpoints and a
   disassembler. Cost: many files that the libretro build has excluded, a text interface, an input
   loop that blocks the caller.
2. **Our own hook in the CPU loop** – a small patch and one C file. Cost: a patch to the submodule,
   watchpoints and conditions are ours to build.
3. **No patch, frame by frame** – registers only at frame boundaries, no single step, no breakpoints.

## Decision

Option 2. [`wasm/patches/vice-debug.patch`](../../wasm/patches/vice-debug.patch) puts the hook after
the interrupt handling and before the next instruction is fetched;
[`wasm/frontend/vice_debug.c`](../../wasm/frontend/vice_debug.c) contains the logic.
[`LibretroCore`](../../src/core/libretro/LibretroCore.ts) offers it through `EmulatorCore`
(ADR-EMU-0003). On a halt `runFrame()` ends early and returns the reason.

## Consequences

- Breakpoints also stop at the first instruction of an interrupt routine. Memory can be read without
  side effects, including I/O registers.
- Without a debugger the hook costs one check per instruction; no difference measured
  (`test/debug.cjs`).
- Cost: the patch has to fit with every update of the submodule; otherwise `wasm/build.sh` aborts.
- Follow-up: watchpoints, conditions, messages for the core in the tab (ADR-EMU-0006), the same for
  PUAE.
