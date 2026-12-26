# ADR-EMU-0005: Use libretro cores: VICE for Commodore, PUAE for Amiga

- **Status:** Proposed
- **Date:** 2026-12-24

## Context

[ADR-EMU-0004](0004-emulator-cores-as-webassembly-built-outside-the-repo.md) settles on
WebAssembly but leaves open which core per system. Requirements: C64 as accurate as possible, Amiga
with AGA (A1200/A4000), access to registers, memory and breakpoints for the debugger
([ADR-EMU-0003](0003-common-emulatorcore-interface-for-all-cores.md)).

Prototype on 2026-12-24 (`wasm/build.sh`, `wasm/proto/run.cjs`), Emscripten 7.0.5, Node 26, Apple
Silicon:

| Core | `.wasm` | Run | Speed in Node |
|---|---|---|---|
| vice-libretro x64sc | 2.3 MB | BASIC PRG by autostart, screen read through `retro_get_memory_data` | 5× real time |
| PUAE, A1200, normal | 14.5 MB | AROS Kickstart up to "Waiting for bootable media", `chipset=aga`, 68020 | 6× real time |
| PUAE, A1200, `exact` | 14.5 MB | the same, cycle-exact | 4.8× real time |

For the C64 debugger the archive contains `maincpu_regs`, `mem_bank_peek`,
`monitor_check_breakpoints` and `machine_write_snapshot`, not exported yet. The PUAE measurement ran
on the AROS waiting screen, so without a real AGA load; the webview was not measured.

## Considered options

1. **VirtualC64 + vAmiga** – same author, same structure, web builds exist. vAmiga cannot do AGA,
   which rules it out.
2. **VICE (libretro) + PUAE (libretro)** – both GPL, both reachable through the same libretro API,
   both already built to WASM for the RetroArch web player. VICE is considered the most accurate C64
   emulation, PUAE can do AGA and 68020–68060. Cost: libretro knows no breakpoints, no single step,
   no registers; that takes exports of our own per core.
3. **VICE + Amiberry** – Amiberry can do AGA, but is built around SDL and a JIT for ARM, hard to
   extract as a WASM library.
4. **Cores of our own** – unjustifiable.

## Decision

Option 2. The cores are submodules under `wasm/vice-libretro` and `wasm/libretro-uae`.
`wasm/build.sh` builds them with `platform=emscripten`, adds the libretro-common parts that
RetroArch otherwise provides and `wasm/frontend/stubs.c` (`retro_sleep`, log function), applies
`wasm/patches/<core>-*.patch` and links with `em++` to `media/cores/`.
A libretro frontend in TypeScript (derived from `wasm/proto/run.cjs`) implements `EmulatorCore` for
all libretro cores; what libretro does not cover is added through exports of our own per core.

## Consequences

- One frontend for all cores. More systems from the same VICE code (PET, VC20, C16/Plus/4)
  cost another build with a different `EMUTYPE`; other libretro cores (Atari 800, ZX Spectrum)
  each need debug exports of their own.
- The C128 (x128) was the first of them. It uses a different CPU loop in VICE, so the debug hook had to be
  patched in there as well; the other machines share this loop. The core is chosen by the program (load address `$1C01`,
  otherwise the file name), and the tab loads it only when needed. It adds 2.4 MB to the extension.
- VICE has the Commodore ROMs embedded (`include/embedded`). That deviates from
  [ADR-EMU-0004](0004-emulator-cores-as-webassembly-built-outside-the-repo.md) ("ROMs are not
  shipped") and has to be settled before a release: turn the embedding off or check whether the ROMs
  may be distributed.
- PUAE needs a patch of its own (`wasm/patches/puae-wasm-signatures.patch`): four stubs with a wrong
  signature that pass natively but produce invalid code in WebAssembly. With every update of the
  submodule, check whether the patch still applies or upstream has fixed it.
- A second one, `wasm/patches/puae-sound-clock.patch`: after a write to VPOSW, as AROS does once on OCS, PUAE took one
  long frame for the refresh rate and produced only 55 % of the samples. The A500 stuttered, the A1200 did not.
- A third one, `wasm/patches/puae-aros-ocs-window.patch`, corrects AROS when it is loaded: at the top of its copper list it needs
  a register that OCS does not have, so on an A500 one bitplane lost its pointer and the shell was torn apart.
- The tab hides that shell behind a loading screen until the CPU executes the first bytes of the program (the mechanism of
  ADR-0012), or until a limit of frames that depends on the size of the program.
- `wasm/patches/puae-no-whdload.patch` leaves out an archive that PUAE has compiled in: WHDLoad and programs of the Workbench,
  which may not be passed on freely and which we do not use.
- PUAE is large at 14 MB, which affects package size and loading time of the tab.
- The tab runs our own OCS/AGA demo at full speed on A500 and A1200 with cycle-exact settings (2026-12-25). With real
  Kickstart ROMs (1.3 to 3.1), which we do not ship, the examples, the debugger and several disks work, among them a game.
- The SuperCPU (xscpu64) is one more VICE core, 2.4 MB. Its 65816 has another CPU loop, so there is no debugger.
  That of the Amiga: ADR-EMU-0012.
- The frontend sets the core options itself (defaults from `SET_VARIABLES`); without them VICE
  crashes with a sample rate of 0.
