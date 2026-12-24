# ADR-EMU-0003: Common EmulatorCore interface for all cores

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

There are at least two cores (C64, Amiga) and four consumers: emulator tab, debug adapter, headless
test run and MCP server (`README.md`). Every core has exports of its own; how much they cover only
becomes clear in the prototype.

The options below are reconstructed from a draft.

## Considered options

1. **Consumers talk to the core exports directly** – no step in between, but every consumer needs
   code per core (4 × 2 combinations), and changing a core affects everything.
2. **Common interface, one adapter per core** – consumers only know the interface. Cost: features
   that only one core has (Amiga chipset, floppy CPU) need extensions or are left out.

## Decision

Option 2. The interface `EmulatorCore` is in
[`src/core/EmulatorCore.ts`](../../src/core/EmulatorCore.ts): load ROM, insert medium, reset, run
frame by frame or instruction by instruction, breakpoints, read and write registers and memory,
framebuffer as RGBA, keyboard and joystick, snapshots. `readMemory` reads without side effects on
I/O registers, so that debugger and tests do not change the run. The adapters per core go under
`src/core/`.

## Consequences

- Debugger, tests and MCP server are written once and work with every core.
- Risk: the prototype shows that a core does not offer a feature (such as reading without side
  effects). Then the interface changes, by a new ADR.
- Follow-up: adapter for the first core, see [ADR-EMU-0004](0004-emulator-cores-as-webassembly-built-outside-the-repo.md).
