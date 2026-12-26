# ADR-EMU-0002: Split into GPL emulator and MIT tools extension

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

The extension is meant to run, test and debug C64 and Amiga programs in an editor tab. The emulator
cores that come into question are under the GPL. A work that includes and distributes them must be
under the GPL as well. A large part of the planned features needs no emulator: PETSCII conversion,
graphics conversion, BASIC tokenizer, test format (`../retro-tools/README.md`).

The options below are reconstructed from a draft
and the two READMEs.

## Considered options

1. **One extension under the GPL** – simplest structure. All tools would be GPL, including those
   that touch no GPL code; reuse in other projects gets harder.
2. **One extension, core as a separately loaded plugin** – the line between "independent" and
   "derivative work" is unclear for parts that ship together, the risk remains.
3. **Two extensions** – retro-emulator (GPL-2.0-or-later) with the cores, retro-tools (MIT) without.
   Dependency in one direction only. Cost: two packages, two builds, shared types have to live in
   retro-tools.

## Decision

Option 3. retro-emulator is under GPL-2.0-or-later (`package.json`, `COPYING.md`), retro-tools under
MIT (`../retro-tools/LICENSE`). retro-emulator may include retro-tools, retro-tools must not contain
code from retro-emulator. Code needed in both (such as the test format) is written in retro-tools.

## Consequences

- The tools stay usable under MIT, even without the emulator.
- Risk: code is copied from retro-emulator to retro-tools by accident, which violates the GPL.
  Check the direction whenever code moves.
- The full GPL text is in `LICENSE`, the components of others are in `COPYING.md`.
- Until 2026-12-26 it was GPL-3.0-or-later. Some headers of UAE that PUAE compiles in (`include/uae/*.h`, `caps/uae_dlopen.h`,
  `qemuvga/qemumemory.h`) are under GPL version 2 without "or later", which does not combine with version 3. So code under
  version 3 only, or under the Apache License 2.0, must not come into the Amiga core.
- Affects **retro-tools**
