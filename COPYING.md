# License and components of others

The code of this project is under the GNU General Public License, version 3 or later (SPDX: GPL-3.0-or-later), see
[LICENSE](LICENSE). It comes without any warranty. The built extension also contains:

| Component | License | Source |
|---|---|---|
| VICE, as vice-libretro (`media/cores/vice_*`) | GPL-2.0-or-later | <https://github.com/libretro/vice-libretro> |
| PUAE, as libretro-uae (`media/cores/puae.*`) | GPL-2.0, some files without "or later" | <https://github.com/libretro/libretro-uae> |
| AROS, the replacement of the Kickstart inside `puae.wasm` | AROS Public License 1.1 | <https://github.com/aros-development-team/AROS> |
| Codicons (`out/webview/codicon.*`) | CC BY 4.0 | <https://github.com/microsoft/vscode-codicons> |

PUAE contains further libraries under their own free licenses (7-Zip, libchdr, zlib, zstd, libmpeg2, libretro-common), see `deps` in
its source. The exact versions are the submodules in `wasm/`, our changes are in `wasm/patches/` and `wasm/frontend/`, and
`wasm/build.sh` builds the cores from them.

**Not free:** the VICE cores contain the ROMs of the Commodore computers and drives. They are under the copyright of
Commodore and its successors and not covered by the GPL. Until that is settled
([ADR-EMU-0014](docs/adr/0014-no-commodore-roms-in-the-published-extension.md)), do not publish the built extension.
