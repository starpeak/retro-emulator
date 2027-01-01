#!/bin/sh
# Builds the libretro cores with Emscripten and links them to loadable modules in media/cores/.
# Usage: wasm/build.sh [vice] [vice128] [pet] [vic20] [plus4] [superc64] [puae] [atari] [atari2600] [atari7800] [spectrum] [sjasmplus]
set -eu
cd "$(dirname "$0")"
OUT=../media/cores
BUILD=build
mkdir -p "$OUT" "$BUILD"
JOBS=$(sysctl -n hw.ncpu 2>/dev/null || nproc)

EXPORTS='["_retro_api_version","_retro_init","_retro_deinit","_retro_get_system_info","_retro_get_system_av_info","_retro_set_environment","_retro_set_video_refresh","_retro_set_audio_sample","_retro_set_audio_sample_batch","_retro_set_input_poll","_retro_set_input_state","_retro_set_controller_port_device","_retro_reset","_retro_run","_retro_serialize_size","_retro_serialize","_retro_unserialize","_retro_load_game","_retro_unload_game","_retro_get_memory_data","_retro_get_memory_size","_malloc","_free","_frontend_log_callback","_frontend_keyboard_event"]'
VICE_EXPORTS='"_frontend_debug_z80","_frontend_debug_sprites","_frontend_debug_state","_frontend_debug_halt","_frontend_debug_resume","_frontend_debug_step","_frontend_debug_breakpoint","_frontend_debug_watch","_frontend_debug_take_accesses","_frontend_debug_registers","_frontend_debug_set_register","_frontend_debug_clock","_frontend_debug_peek","_frontend_debug_poke","_frontend_autostart_busy","_frontend_columns","_frontend_picture"'
RUNTIME='["addFunction","FS","HEAPU8","HEAPU32","HEAP32","UTF8ToString","stringToNewUTF8","getValue","setValue","HEAP16"]'

# With platform=emscripten the cores build as a static archive without libretro-common because
# RetroArch normally brings it. We bring it ourselves, from the submodule of each core.
COMMON_SRC="compat/compat_strl.c compat/compat_strcasestr.c compat/fopen_utf8.c
  encodings/encoding_utf.c file/file_path.c file/file_path_io.c file/retro_dirent.c
  streams/file_stream.c streams/file_stream_transforms.c string/stdstring.c time/rtime.c
  vfs/vfs_implementation.c"

common() { # name libretro-common-dir -> $BUILD/name-common.a
  objs=""
  for f in $COMMON_SRC; do
    [ -e "$2/$f" ] || continue # Atari800 has only what it needs
    o="$BUILD/$1-$(echo "$f" | tr / _).o"
    emcc -O3 -I"$2/include" ${COMMON_FLAGS:-} -c "$2/$f" -o "$o"
    objs="$objs $o"
  done
  emcc -O3 -c frontend/stubs.c -o "$BUILD/$1-stubs.o"
  objs="$objs $BUILD/$1-stubs.o"
  rm -f "$BUILD/$1-common.a"
  emar rcs "$BUILD/$1-common.a" $objs
}

link() { # name archive...
  name=$1; shift
  em++ -O3 ${LINKFLAGS:-} "$@" -o "$OUT/$name.js" \
    -sMODULARIZE=1 -sEXPORT_NAME=createCore -sENVIRONMENT=node,web \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=134217728 -sALLOW_TABLE_GROWTH=1 \
    -sEXPORTED_FUNCTIONS="${EXPORTS%]}${EXTRA:+,$EXTRA}]" -sEXPORTED_RUNTIME_METHODS="$RUNTIME" \
    -sFORCE_FILESYSTEM=1 -sEXIT_RUNTIME=0
}

# Apply patches from patches/<core>-*.patch once in the submodule.
patch_core() { # name dir
  for p in patches/"$1"-*.patch; do
    [ -e "$p" ] || continue
    if git -C "$2" apply --check "../$p" 2>/dev/null; then git -C "$2" apply "../$p"
    elif ! git -C "$2" apply --reverse --check "../$p" 2>/dev/null; then echo "Patch does not apply: $p" >&2; exit 1; fi
  done
}

# The debugger hooks into the CPU loop of the 6502; the SuperCPU has another one.
SCPU_EXPORTS='"_frontend_debug_sprites","_frontend_debug_peek","_frontend_debug_poke","_frontend_autostart_busy","_frontend_columns","_frontend_picture"'

vice_core() { # emutype define directories-of-the-video-chip-and-machine...
  type=$1; define=$2; shift 2
  patch_core vice vice-libretro
  # Objects depend on the machine, hence a directory of their own; x64sc keeps the default.
  [ "$type" = x64sc ] && objects=build || objects="build-$type"
  (cd vice-libretro && emmake make platform=emscripten EMUTYPE="$type" OBJDIR="$objects" -j"$JOBS")
  cp "vice-libretro/vice_${type}_libretro_emscripten.bc" "$BUILD/vice_$type.a"
  common vice vice-libretro/libretro-common
  V=vice-libretro/vice/src
  includes=""
  for d in "$@"; do includes="$includes -I$V/$d"; done
  emcc -O3 -D__LIBRETRO__ -D"$define" -DHAVE_CONFIG_H -Ivice-libretro/include -Ivice-libretro/libretro \
    -Ivice-libretro/libretro-common/include -Ivice-libretro/retrodep -I$V -I$V/arch/shared $includes -I$V/raster \
    -I$V/video -I$V/monitor -I$V/lib -c frontend/vice_debug.c -o "$BUILD/vice_debug_$type.o"
  [ "$type" = xscpu64 ] && EXTRA="$SCPU_EXPORTS" || EXTRA="$VICE_EXPORTS"
  EXTRA="$EXTRA" link "vice_$type" "$BUILD/vice_debug_$type.o" "$BUILD/vice_$type.a" "$BUILD/vice-common.a"
}

vice() { vice_core x64sc __X64SC__ viciisc c64; }
vice128() { vice_core x128 __X128__ vicii vdc c128 c64; }
pet() { vice_core xpet __XPET__ crtc pet; }
vic20() { vice_core xvic __XVIC__ vic20; }
superc64() { vice_core xscpu64 __XSCPU64__ scpu64 viciisc c64; } # C64 with SuperCPU, without debugger
plus4() { vice_core xplus4 __XPLUS4__ plus4; } # also C16 and C116

PUAE_EXPORTS='"_frontend_debug_sprites","_frontend_debug_state","_frontend_debug_halt","_frontend_debug_resume","_frontend_debug_step","_frontend_debug_breakpoint","_frontend_debug_watch_range","_frontend_debug_unwatch_all","_frontend_debug_take_accesses","_frontend_debug_registers","_frontend_debug_set_register","_frontend_debug_clock","_frontend_debug_peek","_frontend_debug_poke","_frontend_debug_section","_frontend_debug_section_found","_frontend_debug_find","_frontend_debug_disassemble","_frontend_debug_copper_breakpoint","_frontend_debug_copper_reached","_frontend_debug_blits","_frontend_debug_picture"'

puae() {
  patch_core puae libretro-uae
  rm -f libretro-uae/puae_libretro_emscripten.bc libretro-uae/puae_libretro_emscripten.wasm
  (cd libretro-uae && emmake make platform=emscripten STATIC_LINKING_LINK=1 -j"$JOBS")
  cp libretro-uae/puae_libretro_emscripten.bc "$BUILD/puae.a"
  common puae libretro-uae/libretro-common
  U=libretro-uae
  emcc -O3 -std=gnu99 -DINLINE=inline -D__LIBRETRO__ -DUSE_LIBRETRO_VFS -DHAVE_MEMALIGN -DHAVE_ASPRINTF -DHAVE_ZLIB -DHAVE_7ZIP \
    -D_7ZIP_ST -DWITH_MPEG2 -DWITH_CHD -I$U/sources/src -I$U/sources/src/include -I$U -I$U/retrodep -I$U/libretro \
    -I$U/deps/libz -I$U/deps/7zip -I$U/libretro-common/include -c frontend/puae_debug.c -o "$BUILD/puae_debug.o"
  EXTRA="$PUAE_EXPORTS" link puae "$BUILD/puae_debug.o" "$BUILD/puae.a" "$BUILD/puae-common.a"
}

ATARI_EXPORTS='"_frontend_mount","_frontend_debug_sprites","_frontend_debug_state","_frontend_debug_halt","_frontend_debug_resume","_frontend_debug_step","_frontend_debug_breakpoint","_frontend_debug_watch","_frontend_debug_take_accesses","_frontend_debug_registers","_frontend_debug_set_register","_frontend_debug_clock","_frontend_debug_peek","_frontend_debug_poke","_frontend_debug_copper_breakpoint","_frontend_debug_copper_reached","_frontend_autostart_busy"'

atari() { # Atari 400, 800, XL and XE, and the console 5200
  patch_core atari libretro-atari800
  A=libretro-atari800
  (cd $A && emmake make platform=emscripten -j"$JOBS")
  cp $A/atari800_libretro_emscripten.bc "$BUILD/atari800.a"
  common atari800 $A/libretro/libretro-common
  emcc -O3 -D__LIBRETRO__ -DHAVE_CONFIG_H -I$A/libretro -I$A/libretro/include -I$A/libretro/libretro-common/include -I$A/atari800/src \
    -c frontend/atari_debug.c -o "$BUILD/atari_debug.o"
  EXTRA="$ATARI_EXPORTS" link atari800 "$BUILD/atari_debug.o" "$BUILD/atari800.a" "$BUILD/atari800-common.a"
}

FUSE_EXPORTS='"_frontend_debug_state","_frontend_debug_halt","_frontend_debug_resume","_frontend_debug_step","_frontend_debug_breakpoint","_frontend_debug_watch","_frontend_debug_take_accesses","_frontend_debug_registers","_frontend_debug_set_register","_frontend_debug_clock","_frontend_debug_peek","_frontend_debug_poke","_frontend_autostart_busy"'

spectrum() { # ZX Spectrum
  patch_core fuse fuse-libretro
  F=fuse-libretro
  # Its library is not an archive of the objects, so that comes from the list of them.
  (cd $F && emmake make platform=emscripten -j"$JOBS" && rm -f "../$BUILD/fuse.a" && find src fuse libspectrum zlib bzip2 -name '*.o' | xargs emar rcs "../$BUILD/fuse.a")
  COMMON_FLAGS="-I$F/src" common fuse $F/deps/libretro-common
  emcc -O3 -DHAVE_CONFIG_H -I$F/deps/libretro-common/include -I$F -I$F/src -I$F/src/compat -I$F/fuse -I$F/fuse/compat -I$F/libspectrum \
    -c frontend/fuse_debug.c -o "$BUILD/fuse_debug.o"
  EXTRA="$FUSE_EXPORTS" link fuse "$BUILD/fuse_debug.o" "$BUILD/fuse.a" "$BUILD/fuse-common.a"
}

CONSOLE_EXPORTS='"_frontend_debug_state","_frontend_debug_halt","_frontend_debug_resume","_frontend_debug_step","_frontend_debug_breakpoint","_frontend_debug_watch","_frontend_debug_take_accesses","_frontend_debug_registers","_frontend_debug_set_register","_frontend_debug_clock","_frontend_debug_peek","_frontend_debug_poke"'

atari2600() {
  patch_core stella stella2014-libretro
  S=stella2014-libretro
  (cd $S && emmake make platform=emscripten -j"$JOBS")
  cp $S/stella2014_libretro_emscripten.bc "$BUILD/stella2014.a"
  common stella2014 $S/libretro-common
  em++ -O3 -D__LIBRETRO__ -DHAVE_INTTYPES -I$S -I$S/stella -I$S/stella/src -I$S/stella/stubs -I$S/stella/src/emucore -I$S/stella/src/common \
    -I$S/stella/src/gui -I$S/libretro-common/include -c frontend/stella_debug.cxx -o "$BUILD/stella_debug.o"
  EXTRA="$CONSOLE_EXPORTS" link stella2014 "$BUILD/stella_debug.o" "$BUILD/stella2014.a" "$BUILD/stella2014-common.a"
}

atari7800() {
  patch_core prosystem prosystem-libretro
  P=prosystem-libretro
  (cd $P && emmake make platform=emscripten -j"$JOBS")
  cp $P/prosystem_libretro_emscripten.bc "$BUILD/prosystem.a"
  common prosystem $P/libretro-common
  emcc -O3 -D__LIBRETRO__ -I$P/core -I$P/libretro-common/include -c frontend/prosystem_debug.c -o "$BUILD/prosystem_debug.o"
  EXTRA="$CONSOLE_EXPORTS" link prosystem "$BUILD/prosystem_debug.o" "$BUILD/prosystem.a" "$BUILD/prosystem-common.a"
}

sjasmplus() { # assembler for the Z80, a program for Node that works on the files of the user
  S=sjasmplus
  mkdir -p ../media/tools
  em++ -O2 -std=c++17 -DMAX_PATH=4096 -fexceptions -I$S/crc32c -I$S/sjasm $S/sjasm/*.cpp $S/crc32c/crc32c.cpp -o ../media/tools/sjasmplus.js \
    --pre-js frontend/sjasmplus-windows.js -sNODERAWFS=1 -sENVIRONMENT=node -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1MB
  cp $S/LICENSE.md ../media/tools/sjasmplus-LICENSE.md
}

for core in "${@:-vice}"; do "$core"; done
