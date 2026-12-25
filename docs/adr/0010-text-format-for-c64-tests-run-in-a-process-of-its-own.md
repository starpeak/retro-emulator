# ADR-EMU-0010: Text format for C64 tests, run in a process of its own

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

C64 programs should be testable from the test explorer of VS Code, on the command line and by the MCP
server. A test has to load a program, run it or a single subroutine, and check memory, registers or the
screen. The authors write assembler, not necessarily TypeScript. The core computes without a break and
would block the extension host, which all extensions share.
[ADR-EMU-0002](0002-split-into-gpl-emulator-and-mit-tools-extension.md) wants the test format to be written
in retro-tools (MIT), which is only a scaffold so far.

## Considered options

1. **Tests in JavaScript with a library** – any logic possible. Cost: Node project and test framework in
   every C64 project, two languages, the test explorer needs that framework's extension.
2. **Tests inside of the assembler source** (as in KickAssembler's `.assert` or 64spec) – close to the
   code. Cost: tied to one assembler, test code takes up memory of the C64.
3. **YAML or JSON** – parser and schema exist. Cost: a sequence of steps gets noisy, expressions need
   quotes.
4. **A small text format of our own** – one step per line, reads like a description. Cost: parser, syntax
   colours and documentation are ours; no loops or variables.

## Decision

Option 4: `*.c64test`, parsed by [`src/test/format.ts`](../../src/test/format.ts). Expressions are those of
the debugger. [`runner.ts`](../../src/test/runner.ts) starts one C64 per file, saves its state at the first
instruction of the program and returns to it before every test.
[`explorer.ts`](../../src/test/explorer.ts) starts [`cli.ts`](../../src/test/cli.ts) as a process per file,
which reports in JSON lines; the same file is the command line tool.

Deviating from ADR-EMU-0002, the parser lives here for now, because retro-tools can neither be built nor
included yet. It has no dependencies, contains no GPL code and is marked MIT in its header, so that it can
move without a licensing question.

The steps themselves are played by [`script.ts`](../../src/test/script.ts) as part of the debug controller,
next to the core (see [ADR-EMU-0008](0008-debug-logic-next-to-the-core-inline-debug-adapter.md)). To debug a
test, the same code runs in the emulator tab; the debug adapter shows the test as a frame of the call list.

## Consequences

- Tests are independent of each other and fast: loading happens once per file, after that a test costs
  only the C64 time it needs.
- An endless loop in a program ends with its frame limit, a crash of the core with its process.
- Single subroutines can be tested without a frame around them; `call` pushes a return address and waits
  for the RTS. Routines that manipulate the stack or never return fail.
- In BASIC, `call 200` puts a GOSUB in front of the next statement, with the entry on the stack that the ROM would make; the
  variables it needs can be added before. This depends on the ROM like the debugger does (ADR-EMU-0008).
- Cost: the tests run the built program and do not assemble it; only BASIC is built, in memory. They warn if a source is newer.
- A test behaves the same in the test run and in the debugger, down to the frame.
- Debugging loads the program anew for every test instead of returning to a saved state, which takes longer.
- Follow-up: move the parser to retro-tools. The same format works for the Amiga (ADR-EMU-0012).
- Affects **retro-tools**
