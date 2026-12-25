# ADR-EMU-0013: Install the Amiga toolchain on request

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

The debugger reads executables of vasm and gcc ([ADR-EMU-0012](0012-debug-hook-in-puae-relocated-symbols-for-the-amiga.md)),
but getting these tools is hard: neither is in Homebrew's main repository, and the author of vasm no longer offers the
source publicly, only binaries for Linux, Windows and Amiga systems, none for macOS. The license of vasm allows passing on
unmodified copies only and forbids use for training AI, so it does not fit into a GPL extension.

## Considered options

1. **Ship the tools in the extension** – nothing to install. Cost: over 50 MB per platform, license of vasm.
2. **Build vasm from a mirror of the source** – ignores the wish of its author, needs a compiler.
3. **Docker images** – every platform. Cost: Docker, slow starts, paths that differ between container and host.
4. **Packages of AmigaPorts** – gcc, vasm and vlink in one archive, native for Apple silicon, Linux and Windows, with
   checksums, maintained. Cost: release candidates; no archive for Intel Macs and Linux on ARM.
5. **Do nothing** – describe it in the README.

## Decision

Option 4, on request only: a command asks, downloads a fixed version with a fixed checksum and unpacks it into
`~/.retro-emulator` ([`toolchain.ts`](../../src/toolchain.ts)), because gcc cannot link if there is a space in its path, as in
the global storage of the extension on macOS. The programs are appended to the `PATH` of VS Code's
terminals, so tools that the user already has win. On Windows and where there is no archive, the web page opens.

The same command fetches the autodocs. They belong to Hyperion Entertainment, which offers the NDK 3.2 for download on Aminet;
we do not pass them on either. Prototypes, registers and offsets come from the `.sfd` files in the package
([`amigaDocs.ts`](../../src/amigaDocs.ts)), so the help on hover works without autodocs, only shorter.

The C/C++ extension of Microsoft gets the includes through its interface for configuration providers
([`cppIncludes.ts`](../../src/cppIncludes.ts)), per file, instead of a compiler in the settings, which would hold for all C
files of the folder.

KickAssembler is installed in the same way by a command of its own. It is free to download but comes without a license, so we
do not pass it on. Its address has no version: a new release makes the checksum wrong until the extension follows. BASIC needs no
tool, [`basic.ts`](../../src/basic.ts) replaces petcat of VICE.

## Consequences

- One command instead of a build. Outside of VS Code there is only the folder `~/.retro-emulator`;
  uninstalling the extension leaves it behind.
- A new version of the tools needs a new version of the extension, because the checksum is part of it.
- If the release is withdrawn, the command fails until the address is updated.
