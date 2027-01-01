# License and components of others

The code of this project is under the GNU General Public License, version 2 or later (SPDX: GPL-2.0-or-later), see
[LICENSE](LICENSE). It comes without any warranty. The built extension and the extensions with the emulators
(Retro Emulator: Commodore, Amiga, Atari, Sinclair) also contain:

| Component | License | Source |
|---|---|---|
| VICE, as vice-libretro (`cores/vice_*`) | GPL-2.0-or-later | <https://github.com/libretro/vice-libretro> |
| PUAE, as libretro-uae (`cores/puae.*`) | GPL-2.0, some files without "or later" | <https://github.com/libretro/libretro-uae> |
| Atari800, as libretro-atari800 (`cores/atari800.*`) | GPL-2.0-or-later | <https://github.com/libretro/libretro-atari800> |
| Stella, as stella2014-libretro (`cores/stella2014.*`) | GPL-2.0 | <https://github.com/libretro/stella2014-libretro> |
| ProSystem, as prosystem-libretro (`cores/prosystem.*`) | GPL-2.0-or-later; BupBoop by Osman Celimli inside of it: zlib license | <https://github.com/libretro/prosystem-libretro> |
| Fuse with libspectrum, as fuse-libretro (`cores/fuse.*`, only in Retro Emulator: Sinclair) | GPL-2.0-or-later, its part for libretro GPL-3.0, so together GPL-3.0 | <https://github.com/libretro/fuse-libretro> |
| The ROMs of the ZX Spectrum inside `fuse.wasm` | copyright Amstrad, who allow their distribution with emulators but not their sale | `fuse/roms/README.copyright` in its source |
| AltirraOS and Altirra BASIC by Avery Lee, the replacements of the Atari ROMs inside `atari800.wasm` | all-permissive: copying and distribution with or without modification, if the notice is kept | <https://www.virtualdub.org/altirra.html> |
| AROS, the replacement of the Kickstart inside `puae.wasm` | AROS Public License 1.1 | <https://github.com/aros-development-team/AROS> |
| sjasmplus, the assembler for the Z80 (`media/tools/sjasmplus.*`) | BSD-3-Clause, see `media/tools/sjasmplus-LICENSE.md` | <https://github.com/z00m128/sjasmplus> |
| Codicons (`out/webview/codicon.*`) | CC BY 4.0 | <https://github.com/microsoft/vscode-codicons> |

PUAE contains further libraries under their own free licenses (7-Zip, libchdr, zlib, zstd, libmpeg2, libretro-common), see `deps` in
its source. The source of everything built from this project is at <https://github.com/starpeak/retro-emulator>. The exact versions are the submodules in `wasm/`, our changes are in `wasm/patches/` and `wasm/frontend/`, and
`wasm/build.sh` builds the cores from them.

The notice of the Altirra ROMs: Copyright (C) 2008-2018 Avery Lee. Copying and distribution of this file, with or without modification, are
permitted in any medium without royalty provided the copyright notice and this notice are preserved. This file is offered as-is, without
any warranty.

The extensions contain no ROMs of Commodore or Atari. The user installs them from elsewhere; they are under the copyright of Commodore and Atari and
their successors and not covered by the GPL ([ADR-EMU-0014](docs/adr/0014-no-commodore-roms-in-the-published-extension.md)).
