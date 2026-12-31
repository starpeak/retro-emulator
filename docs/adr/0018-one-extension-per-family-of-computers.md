# ADR-EMU-0018: One extension per family of computers, and a base for all

- **Status:** Proposed
- **Date:** 2026-12-31

## Context

The extension has eight cores. ZX Spectrum and Atari 2600 come next ([ADR-EMU-0017](0017-use-fuse-for-the-zx-spectrum-and-stella-for-the-atari-2600.md)),
Atari ST and DOS are planned. The cores are nearly all of the package (7 of 7.4 MB), and whoever writes for the C64 gets all of them. The
licenses also differ: some parts are GPL-2.0 only, others GPL-3.0.

Tab, debugger, tests and MCP server are the same for all computers and know each of them (chips, memory, symbols).
Tests and MCP server run in Node, outside of VS Code, and need the cores too.

## Considered options

1. **One extension with everything** – as now. Simple, but grows with every computer, and all licenses are in one package.
2. **Download the cores on request**, as the toolchain ([ADR-EMU-0013](0013-install-the-amiga-toolchain-on-request.md)) – small. Cost: our own
   hosting, updates and checksums for something that the Marketplace already does.
3. **A base and one extension per family that brings code and cores** – families would be independent. Cost: a public API between
   extensions, although debugger and tab change together with the computers.
4. **A base with all the code, and one extension per family with only its cores** – the interface is what the cores export.

## Decision

Option 4. The base stays `retro-emulator`; `retro-emulator-commodore`, `-amiga`, `-atari` and `-sinclair` are the first packs, in `packs/`.

- A pack has no code: `cores/` and a `package.json` with `"retroEmulator": { "interface": 1, "cores": […] }`. The number goes up when cores and
  base no longer fit together; the base ignores packs with another one.
- The base finds packs in the folder in which VS Code has installed it (`src/packs.ts`). So MCP server and tests find them without VS Code.
  `RETRO_EMULATOR_PACKS` names another folder. Cores in `media/cores/`, built from this repository, go first.
- If a pack is missing, the tab shows a button that installs it, starting a program asks, and tests and MCP server name it.
- The base brings no pack along, not even as `extensionPack`: every family is installed on request. There are no users yet who would lose a computer.
- All have the same version. `scripts/package.mjs` builds them from the `package.json` of the base, the table of computers in the code and
  `packs/packs.json`, which only has what differs.

## Consequences

- A new version means an upload to the Marketplace for the base and for every pack, the packs first.
- Whoever installs from `.vsix` files needs the base and at least one pack.
- Whoever installs a pack gets the base with it (`extensionDependencies`), but no other family.
- After installing only the base, the first start of a computer needs one more click and a download.
- The GPL-3.0 part of Fuse is only in the pack for Sinclair, not in one package with code that is GPL-2.0 only.
- An update from 0.0.3 leaves no computer until its pack is installed. The button for that could not be tried before the packs are in the Marketplace.
- Code of all computers stays in the base; a new computer still needs a new version of it.
