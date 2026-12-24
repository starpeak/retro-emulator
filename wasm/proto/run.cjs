// Prototype: load a libretro core in Node, start content, measure the speed, save a frame.
// Usage: node wasm/proto/run.cjs [--core vice_x64sc] [--content file|test-prg|none]
//         [--frames 300] [--warmup 0] [--opt key=value ...] [--png wasm/build/proto-frame.png]
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '../..');

function args() {
  const a = { core: 'vice_x64sc', content: 'test-prg', frames: 300, warmup: 0, opt: {}, png: 'wasm/build/proto-frame.png' };
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) {
    const k = v[i].replace(/^--/, '');
    if (k === 'opt') { const [ok, ...ov] = v[++i].split('='); a.opt[ok] = ov.join('='); }
    else if (k in a) a[k] = typeof a[k] === 'number' ? Number(v[++i]) : v[++i];
    else throw new Error(`Unknown argument ${v[i]}`);
  }
  return a;
}

// Small test PRG: 10 PRINT "HELLO VS CODE"
function testPrg() {
  const text = Buffer.from('"HELLO VS CODE"', 'latin1');
  const line = Buffer.concat([Buffer.from([0, 0, 10, 0, 0x99, 0x20]), text, Buffer.from([0])]);
  line.writeUInt16LE(0x0801 + line.length, 0);
  return Buffer.concat([Buffer.from([0x01, 0x08]), line, Buffer.from([0, 0])]);
}

const ENV = {
  GET_CAN_DUPE: 3,
  GET_SYSTEM_DIRECTORY: 9,
  SET_PIXEL_FORMAT: 10,
  GET_VARIABLE: 15,
  GET_VARIABLE_UPDATE: 17,
  GET_LOG_INTERFACE: 27,
  GET_SAVE_DIRECTORY: 31,
  SET_VARIABLES: 16,
  GET_CORE_OPTIONS_VERSION: 52,
};
const PIXEL = { 0: '0RGB1555', 1: 'XRGB8888', 2: 'RGB565' };
const RETRO_MEMORY_SYSTEM_RAM = 2;

async function main() {
  const A = args();
  const OPTIONS = A.opt;
  const createCore = require(path.join(ROOT, 'media/cores', `${A.core}.js`));
  const log = [];
  const M = await createCore({ print: (s) => log.push(s), printErr: (s) => log.push(s) });
  const { FS } = M;
  for (const d of ['/system', '/save', '/content']) FS.mkdir(d);
  let contentPath = null;
  if (A.content === 'test-prg') {
    contentPath = '/content/test.prg';
    FS.writeFile(contentPath, testPrg());
  } else if (A.content !== 'none') {
    contentPath = `/content/${path.basename(A.content)}`;
    FS.writeFile(contentPath, fs.readFileSync(A.content));
  }

  const str = (s) => M.stringToNewUTF8(s);
  const dirs = { [ENV.GET_SYSTEM_DIRECTORY]: str('/system'), [ENV.GET_SAVE_DIRECTORY]: str('/save') };
  let pixelFormat = 0;
  const unknownEnv = new Set();
  const options = new Map();

  const env = M.addFunction((cmd, data) => {
    switch (cmd) {
      case ENV.GET_SYSTEM_DIRECTORY:
      case ENV.GET_SAVE_DIRECTORY:
        M.setValue(data, dirs[cmd], 'i32');
        return 1;
      case ENV.SET_PIXEL_FORMAT:
        pixelFormat = M.getValue(data, 'i32');
        return 1;
      case ENV.GET_LOG_INTERFACE:
        M.setValue(data, M._frontend_log_callback(), 'i32');
        return 1;
      case ENV.GET_CAN_DUPE:
        M.setValue(data, 1, 'i8');
        return 1;
      case ENV.GET_CORE_OPTIONS_VERSION:
        M.setValue(data, 0, 'i32'); // old interface: SET_VARIABLES with the default in first place
        return 1;
      case ENV.SET_VARIABLES:
        // struct retro_variable { const char *key; const char *value; }[], value = "description; a|b|c"
        for (let p = data; M.getValue(p, 'i32'); p += 8) {
          const key = M.UTF8ToString(M.getValue(p, 'i32'));
          const desc = M.UTF8ToString(M.getValue(p + 4, 'i32'));
          const def = desc.slice(desc.indexOf(';') + 1).trim().split('|')[0];
          options.set(key, str(OPTIONS[key] ?? def));
        }
        return 1;
      case ENV.GET_VARIABLE: {
        const key = M.UTF8ToString(M.getValue(data, 'i32'));
        const v = options.get(key);
        M.setValue(data + 4, v ?? 0, 'i32');
        return v ? 1 : 0;
      }
      case ENV.GET_VARIABLE_UPDATE:
        M.setValue(data, 0, 'i8');
        return 1;
      default:
        unknownEnv.add(cmd);
        return 0;
    }
  }, 'iii');

  let frame = null;
  const video = M.addFunction((data, w, h, pitch) => {
    if (data) frame = { w, h, pitch, pixels: M.HEAPU8.slice(data, data + pitch * h) };
  }, 'viiii');
  let audioFrames = 0;
  const sample = M.addFunction(() => { audioFrames++; }, 'vii');
  const batch = M.addFunction((_d, n) => { audioFrames += n; return n; }, 'iii');
  const poll = M.addFunction(() => {}, 'v');
  const input = M.addFunction(() => 0, 'iiiii');

  M._retro_set_environment(env);
  M._retro_set_video_refresh(video);
  M._retro_set_audio_sample(sample);
  M._retro_set_audio_sample_batch(batch);
  M._retro_set_input_poll(poll);
  M._retro_set_input_state(input);
  M._retro_init();

  // struct retro_game_info { const char *path; const void *data; size_t size; const char *meta; }
  let info = 0;
  if (contentPath) {
    info = M._malloc(16);
    M.HEAPU8.fill(0, info, info + 16);
    M.setValue(info, str(contentPath), 'i32');
  }
  if (!M._retro_load_game(info)) throw new Error('retro_load_game failed');

  // struct retro_system_av_info: geometry (5 × 4 bytes), padding, double fps, double sample_rate
  const av = M._malloc(40);
  M._retro_get_system_av_info(av);
  const geo = [0, 4, 8, 12].map((o) => M.getValue(av + o, 'i32'));
  const fps = M.getValue(av + 24, 'double');
  const rate = M.getValue(av + 32, 'double');

  const tw = process.hrtime.bigint();
  for (let i = 0; i < A.warmup; i++) M._retro_run();
  const msWarm = Number(process.hrtime.bigint() - tw) / 1e6;
  const frames = A.frames;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < frames; i++) M._retro_run();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;

  const ramPtr = M._retro_get_memory_data(RETRO_MEMORY_SYSTEM_RAM);
  const ramSize = M._retro_get_memory_size(RETRO_MEMORY_SYSTEM_RAM);

  console.log(`Core:        ${A.core}, API ${M._retro_api_version()}`);
  console.log(`Geometry:    ${geo.join(' × ')}  ${fps.toFixed(3)} fps  ${rate} Hz`);
  console.log(`Pixel format: ${PIXEL[pixelFormat]}`);
  if (A.warmup) console.log(`Warm-up:     ${A.warmup} frames in ${msWarm.toFixed(0)} ms`);
  console.log(`Run:         ${frames} frames in ${ms.toFixed(0)} ms = ${(frames / (ms / 1000)).toFixed(0)} fps (${((frames / fps) / (ms / 1000)).toFixed(1)}× real time)`);
  console.log(`Audio:       ${audioFrames} frames`);
  console.log(`RAM:         ${ramPtr ? `${ramSize} bytes through retro_get_memory_data` : 'not exported'}`);
  console.log(`Options:     ${options.size}`);
  console.log(`Unknown env: ${[...unknownEnv].sort((a, b) => a - b).join(', ')}`);

  if (A.core.startsWith('vice_x64') && ramPtr && ramSize >= 0x800) {
    const scr = M.HEAPU8.slice(ramPtr + 0x400, ramPtr + 0x400 + 1000);
    console.log('Screen ($0400):');
    for (let y = 0; y < 25; y++) {
      const row = Array.from(scr.subarray(y * 40, y * 40 + 40), screenCodeToAscii).join('').trimEnd();
      if (row) console.log(`  |${row}`);
    }
  }

  if (frame) {
    const out = path.resolve(ROOT, A.png);
    fs.writeFileSync(out, png(frame, pixelFormat));
    console.log(`Frame:       ${frame.w}×${frame.h} → ${path.relative(ROOT, out)}`);
  }
  if (process.env.CORE_LOG) console.log(log.join('\n'));
}

function screenCodeToAscii(c) {
  c &= 0x7f;
  if (c === 0) return '@';
  if (c < 27) return String.fromCharCode(64 + c);
  if (c >= 32 && c < 64) return String.fromCharCode(c);
  return ' ';
}

function png({ w, h, pitch, pixels }, fmt) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r, g, b;
      if (fmt === 1) {
        const o = y * pitch + x * 4;
        b = pixels[o]; g = pixels[o + 1]; r = pixels[o + 2];
      } else {
        const v = pixels[y * pitch + x * 2] | (pixels[y * pitch + x * 2 + 1] << 8);
        if (fmt === 2) { r = (v >> 11) << 3; g = ((v >> 5) & 63) << 2; b = (v & 31) << 3; }
        else { r = ((v >> 10) & 31) << 3; g = ((v >> 5) & 31) << 3; b = (v & 31) << 3; }
      }
      raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

main().catch((e) => { console.error(e); process.exit(1); });
