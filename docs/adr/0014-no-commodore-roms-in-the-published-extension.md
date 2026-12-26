# ADR-EMU-0014: No Commodore ROMs in the published extension

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

The VICE cores had the ROMs of the 8-bit computers and their drives compiled in, which contradicts
[ADR-EMU-0004](0004-emulator-cores-as-webassembly-built-outside-the-repo.md) and was left open in
[ADR-EMU-0005](0005-use-libretro-cores-vice-for-commodore-puae-for-amiga.md). The README of VICE names Commodore Business
Machines as their copyright holder; the GPL does not cover them. VICE passes them on all the same. Debian removes them from
its source package and keeps VICE in "contrib". Who holds the rights today is not certain from public sources; Cloanto is
named most often. We found no license for emulators.

VICE looks for each ROM in its embedded table first and then in the folder `vice/<machine>/` of the system directory
(`sysfile_load`). Without the table entries the extension can pass them in, as it does with a Kickstart.

Free replacements: [Open ROMs](https://github.com/MEGA65/open-roms) (LGPL-3.0-or-later, some BASIC files MIT) for the C64.
We found none for the C128, VIC-20, Plus/4 and PET. The BASIC debugger depends on addresses inside the original ROMs.

## Considered options

1. **Ship them as VICE does** – everything runs at once. We would distribute files without a license, at our own risk.
2. **No ROMs, the user chooses a folder** – clean, as for the Kickstart. Nothing starts until the user has found ROMs.
3. **No ROMs, a command fetches them on request** from the VICE project, or takes a folder – one click before the
   first start, as for the toolchain ([ADR-EMU-0013](0013-install-the-amiga-toolchain-on-request.md)). We do not distribute
   them, but we point to them.
4. **Open ROMs for the C64, own ROMs for the rest** – the C64 starts at once, as the Amiga does with AROS. Programs that use
   undocumented parts of the ROM and the BASIC debugger need the original.

## Decision

Option 3. "Install Commodore ROMs" downloads 61 files, each checked against its SHA-256, from a fixed revision of the official
Git mirror of VICE, or takes them from a folder by checksum. They come to `~/.retro-emulator/roms`. The extension host passes them
to the tab, `nodeCores` to tests and MCP server. If they are missing, the tab shows a button for it, and starting a program asks.
Option 4 can be added later without changing this.

## Consequences

- `wasm/patches/vice-no-roms.patch` empties the tables of VICE. `test/roms.cjs` searches the built cores for pieces of every ROM.
- All 37 combinations of model and video standard show the same picture as before, except the PET 4032B: its editor ROM was
  missing in the table, and it ran with a wrong one.
- The tab no longer starts a C64 by itself; the host always says what to start.
- Whoever builds from source runs `npm run install:roms` before the tests.
- The history of this repository contains no ROMs; the submodule of VICE does, but we only refer to it.
- Not legal advice; before a commercial use, ask the holder of the rights.
