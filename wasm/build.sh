#!/bin/sh
# Builds the libretro cores with Emscripten and links them to loadable modules in media/cores/.
# Usage: wasm/build.sh [vice] [puae]
set -eu
cd "$(dirname "$0")"
OUT=../media/cores
BUILD=build
mkdir -p "$OUT" "$BUILD"
JOBS=$(sysctl -n hw.ncpu 2>/dev/null || nproc)

EXPORTS='["_retro_api_version","_retro_init","_retro_deinit","_retro_get_system_info","_retro_get_system_av_info","_retro_set_environment","_retro_set_video_refresh","_retro_set_audio_sample","_retro_set_audio_sample_batch","_retro_set_input_poll","_retro_set_input_state","_retro_set_controller_port_device","_retro_reset","_retro_run","_retro_serialize_size","_retro_serialize","_retro_unserialize","_retro_load_game","_retro_unload_game","_retro_get_memory_data","_retro_get_memory_size","_malloc","_free","_frontend_log_callback","_frontend_keyboard_event"]'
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
    o="$BUILD/$1-$(echo "$f" | tr / _).o"
    emcc -O3 -I"$2/include" -c "$2/$f" -o "$o"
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
    -sEXPORTED_FUNCTIONS="$EXPORTS" -sEXPORTED_RUNTIME_METHODS="$RUNTIME" \
    -sFORCE_FILESYSTEM=1 -sEXIT_RUNTIME=0
}

vice() {
  (cd vice-libretro && emmake make platform=emscripten EMUTYPE=x64sc -j"$JOBS")
  cp vice-libretro/vice_x64sc_libretro_emscripten.bc "$BUILD/vice_x64sc.a"
  common vice vice-libretro/libretro-common
  link vice_x64sc "$BUILD/vice_x64sc.a" "$BUILD/vice-common.a"
}

# Apply patches from patches/<core>-*.patch once in the submodule.
patch_core() { # name dir
  for p in patches/"$1"-*.patch; do
    [ -e "$p" ] || continue
    if git -C "$2" apply --check "../$p" 2>/dev/null; then git -C "$2" apply "../$p"; fi
  done
}

puae() {
  patch_core puae libretro-uae
  rm -f libretro-uae/puae_libretro_emscripten.bc libretro-uae/puae_libretro_emscripten.wasm
  (cd libretro-uae && emmake make platform=emscripten STATIC_LINKING_LINK=1 -j"$JOBS")
  cp libretro-uae/puae_libretro_emscripten.bc "$BUILD/puae.a"
  common puae libretro-uae/libretro-common
  link puae "$BUILD/puae.a" "$BUILD/puae-common.a"
}

for core in "${@:-vice}"; do "$core"; done
