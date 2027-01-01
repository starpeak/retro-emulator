# Architecture Decision Records — retro-emulator

Identifiers are `ADR-EMU-NNNN`; the prefix keeps references from the sister project retro-tools unambiguous.

Process: [ADR-EMU-0001](0001-record-architecture-decisions.md) · Template: [0000-template.md](0000-template.md)

| ADR | Title | Status | Date |
|---|---|---|---|
| [ADR-EMU-0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted | 2026-12-24 |
| [ADR-EMU-0002](0002-split-into-gpl-emulator-and-mit-tools-extension.md) | Split into GPL emulator and MIT tools extension | Accepted | 2026-12-24 |
| [ADR-EMU-0003](0003-common-emulatorcore-interface-for-all-cores.md) | Common EmulatorCore interface for all cores | Accepted | 2026-12-24 |
| [ADR-EMU-0004](0004-emulator-cores-as-webassembly-built-outside-the-repo.md) | Emulator cores as WebAssembly, built outside the repo | Accepted | 2026-12-24 |
| [ADR-EMU-0005](0005-use-libretro-cores-vice-for-commodore-puae-for-amiga.md) | Use libretro cores: VICE for Commodore, PUAE for Amiga | Proposed | 2026-12-24 |
| [ADR-EMU-0006](0006-run-the-core-in-the-webview-headless-in-node.md) | Run the core in the webview, headless in Node | Proposed | 2026-12-24 |
| [ADR-EMU-0007](0007-own-debug-hook-in-vice-instead-of-its-monitor.md) | Own debug hook in VICE instead of its monitor | Proposed | 2026-12-25 |
| [ADR-EMU-0008](0008-debug-logic-next-to-the-core-inline-debug-adapter.md) | Debug logic next to the core, inline debug adapter | Proposed | 2026-12-25 |
| [ADR-EMU-0009](0009-mcp-server-with-its-own-headless-c64-without-an-sdk.md) | MCP server with its own headless C64, without an SDK | Proposed | 2026-12-25 |
| [ADR-EMU-0010](0010-text-format-for-c64-tests-run-in-a-process-of-its-own.md) | Text format for C64 tests, run in a process of its own | Proposed | 2026-12-25 |
| [ADR-EMU-0011](0011-retro-json-defines-the-emulated-computer.md) | retro.json in the program's folder defines the emulated computer | Proposed | 2026-12-25 |
| [ADR-EMU-0012](0012-debug-hook-in-puae-relocated-symbols-for-the-amiga.md) | Debug hook in PUAE, relocated symbols for the Amiga | Proposed | 2026-12-25 |
| [ADR-EMU-0013](0013-install-the-amiga-toolchain-on-request.md) | Install the Amiga toolchain on request | Proposed | 2026-12-25 |
| [ADR-EMU-0014](0014-no-commodore-roms-in-the-published-extension.md) | No Commodore ROMs in the published extension | Accepted | 2026-12-26 |
| [ADR-EMU-0015](0015-mcp-server-can-use-the-computer-in-the-tab.md) | The MCP server can use the computer in the tab | Proposed | 2026-12-26 |
| [ADR-EMU-0016](0016-use-atari800-for-the-atari-8-bit-computers.md) | Use Atari800 for the Atari 8-bit computers | Proposed | 2026-12-26 |
| [ADR-EMU-0017](0017-use-fuse-for-the-zx-spectrum-and-stella-for-the-atari-2600.md) | Use Fuse for the ZX Spectrum and Stella for the Atari 2600 | Proposed | 2026-12-31 |
| [ADR-EMU-0018](0018-one-extension-per-family-of-computers.md) | One extension per family of computers, and a base for all | Proposed | 2026-12-31 |
| [ADR-EMU-0019](0019-publish-from-github-actions-without-a-token.md) | Publish from GitHub Actions, without a token | Proposed | 2026-12-31 |
| [ADR-EMU-0020](0020-ship-sjasmplus-as-the-assembler-for-the-z80.md) | Ship sjasmplus as the assembler for the Z80 | Proposed | 2026-12-31 |
| [ADR-EMU-0021](0021-use-prosystem-for-the-atari-7800-and-atari800-for-the-5200.md) | Use ProSystem for the Atari 7800 and Atari800 for the 5200 | Proposed | 2027-01-01 |
