// libretro frontend for cores built to WebAssembly with wasm/build.sh.
// No dependency on Node or VS Code: runs in the webview and headless.
// See ADR-EMU-0005.

import { blitFrom, type Blit } from './blit';
import { t } from '../../l10n';
import { MACHINES, machineName, type Computer, type VideoChip } from './machines';
import { cpuOf, Z80, type Cpu, type Size } from '../../debug/cpu';
import type { Signature } from '../../debug/protocol';
import type { EmulatorCore, MemoryAccess, MemoryBank, Registers, RomKind, StopReason, WatchRange } from '../EmulatorCore';

/** The part of the Emscripten module we use (exports from wasm/build.sh). */
export interface CoreModule {
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  HEAP16: Int16Array;
  FS: {
    /** with those above; it may be there already */
    mkdirTree(path: string): void;
    writeFile(path: string, data: Uint8Array): void;
  };
  addFunction(fn: (...args: number[]) => number | void, sig: string): number;
  getValue(ptr: number, type: string): number;
  setValue(ptr: number, value: number, type: string): void;
  UTF8ToString(ptr: number): string;
  stringToNewUTF8(s: string): number;
  _malloc(n: number): number;
  _free(ptr: number): void;
  _frontend_log_callback(): number;
  _frontend_keyboard_event(fn: number, down: number, keycode: number, character: number, mods: number): void;
  // Debugger, only in cores with our own exports (wasm/frontend/vice_debug.c and puae_debug.c).
  _frontend_debug_state?(): number;
  _frontend_debug_halt?(): void;
  _frontend_debug_resume?(): void;
  _frontend_debug_step?(): number;
  _frontend_debug_breakpoint?(addr: number, on: number): void;
  _frontend_debug_watch?(addr: number, mode: number): void;
  _frontend_debug_watch_range?(addr: number, len: number, mode: number): number;
  _frontend_debug_unwatch_all?(): void;
  _frontend_debug_section?(index: number, bytes: number, mask: number, len: number): void;
  _frontend_debug_section_found?(): number;
  _frontend_debug_copper_breakpoint?(addr: number, on: number): void;
  _frontend_debug_copper_reached?(): number;
  _frontend_debug_blits?(out: number, max: number): number;
  _frontend_debug_sprites?(out: number, max: number): number;
  _frontend_debug_picture?(): number;
  _frontend_debug_find?(from: number, bytes: number, mask: number, len: number): number;
  _frontend_debug_disassemble?(addr: number, out: number, size: number): number;
  _frontend_debug_take_accesses?(out: number): number;
  _frontend_debug_registers?(out: number): void;
  _frontend_debug_set_register?(index: number, value: number): void;
  _frontend_debug_clock?(): number;
  _frontend_debug_peek?(bank: number, addr: number, len: number, out: number): void;
  _frontend_debug_poke?(bank: number, addr: number, len: number, data: number): void;
  _frontend_autostart_busy?(): number;
  /** Puts a disk into a drive from 2 on. Returns 0 if that is none. */
  _frontend_mount?(drive: number, path: number): number;
  _frontend_columns?(columns: number): number;
  _frontend_debug_z80?(): number;
  _frontend_picture?(columns: number, out: number): void;
  [name: `_retro_${string}`]: (...args: number[]) => number;
}

export type CoreFactory = (opts: {
  print?: (s: string) => void;
  printErr?: (s: string) => void;
  locateFile?: (path: string, prefix: string) => string;
}) => Promise<CoreModule>;

export interface LibretroOptions {
  /** Overrides defaults of the core options, such as { puae_model: 'A1200' }. */
  options?: Record<string, string>;
  /** Content the core starts with. Without content it starts empty (BASIC prompt, Kickstart). */
  content?: { name: string; data: Uint8Array };
  /** Files in the system directory of the core, such as Kickstart ROMs under their expected name. */
  system?: Record<string, Uint8Array>;
  /** What this core emulates, for its video chip and its texts. */
  computer?: Computer;
  /** Which device port is connected to the first and second libretro port. VICE: [2, 1]. */
  joystickPorts?: [1 | 2, 1 | 2];
  /** What the core calls the devices at its ports; without it both are a joypad. */
  devices?: number[];
  /** The button of a joypad that is fire, if it is not B; see {@link JOY}. */
  fire?: number;
  /** Keys (RETROK_*) that are buttons of the first joypad for the core, and switches with two positions. */
  buttons?: Record<number, number>;
  toggles?: Record<number, Toggle>;
  /** LEDs of the core, see {@link LED}. */
  onLed?: (led: number, state: number) => void;
  log?: (line: string) => void;
  locateFile?: (path: string, prefix: string) => string;
}

/** Bits of the joypad for both positions; at: the first one. Without it the core decides until the first press, which is on. */
export interface Toggle { on: number; off: number; at?: boolean }

export interface AvInfo {
  width: number;
  height: number;
  maxWidth: number;
  maxHeight: number;
  fps: number;
  sampleRate: number;
}

// libretro.h
const ENV = {
  GET_CAN_DUPE: 3,
  GET_SYSTEM_DIRECTORY: 9,
  SET_PIXEL_FORMAT: 10,
  GET_VARIABLE: 15,
  SET_VARIABLES: 16,
  GET_VARIABLE_UPDATE: 17,
  SET_KEYBOARD_CALLBACK: 12,
  SET_SUPPORT_NO_GAME: 18,
  GET_LOG_INTERFACE: 27,
  GET_SAVE_DIRECTORY: 31,
  GET_CORE_OPTIONS_VERSION: 52,
  GET_LED_INTERFACE: 46 | 0x10000,
} as const;
const PIXEL_0RGB1555 = 0;
const PIXEL_XRGB8888 = 1;
const PIXEL_RGB565 = 2;
const DEVICE_JOYPAD = 1;
const DEVICE_MOUSE = 2;
const DEVICE_KEYBOARD = 3;
const MEMORY_SYSTEM_RAM = 2;

/** Joystick bits for {@link LibretroCore.joystick}, same as RETRO_DEVICE_ID_JOYPAD_*. */
export const JOY = { B: 1 << 0, Y: 1 << 1, SELECT: 1 << 2, START: 1 << 3, UP: 1 << 4, DOWN: 1 << 5, LEFT: 1 << 6, RIGHT: 1 << 7, A: 1 << 8, X: 1 << 9 } as const;

const STOP_REASONS: (StopReason | null)[] = [null, 'step', 'breakpoint', 'pause', 'watch', 'section', 'copper'];
const MAX_ACCESSES = 16; // as in vice_debug.c, five numbers each
/** In the order of _frontend_debug_registers. */
const REGISTERS: Record<string, string[]> = {
  6502: ['pc', 'a', 'x', 'y', 'sp', 'p', 'rasterLine', 'rasterCycle'],
  Z80: ['pc', ...'afbcdehl', 'ix', 'iy', 'sp', 'bc', 'de', 'hl', 'af', "af'", "bc'", "de'", "hl'", 'i', 'r', 'im', 'iff', 'rasterLine', 'rasterCycle'],
  68000: [...'01234567'].map((n) => `d${n}`).concat([...'01234567'].map((n) => `a${n}`), 'pc', 'sr', 'usp', 'ssp', 'vbr', 'rasterLine', 'rasterCycle'),
};
const NOWHERE = 0xffffffff;
const MAX_BLITS = 2048;
const BLIT_FIELDS = 24;
const MAX_SPRITES = 8192;
const SPRITE_FIELDS = 24;
const MAX_TEXT = 256;
const BANKS: Record<MemoryBank, number> = { cpu: 0, ram: 1, rom: 2, io: 3, cart: 4, vdc: 5, chipregs: 6, ram0: 7, ram1: 8 };

/** LED numbers of VICE. PUAE also uses 1 for the drives. */
export const LED = { POWER: 0, DRIVE: 1, TAPE: 2 } as const;

/** Video chip of the C128 by its columns: VIC-II (40) or VDC (80). */
export type Columns = 40 | 80;

/** The picture of the PET and the 80-column one of the C128 have pixels twice as tall as wide: every line twice. */
const rowScale = (f: Frame): 1 | 2 => (f.w > 2 * f.h ? 2 : 1);

/** The Atari 2600 has pixels twice as wide as tall. */
const columnScale = (f: Frame): 1 | 2 => (f.w < 200 ? 2 : 1);

interface Frame { ptr: number; w: number; h: number; pitch: number }
export interface Picture { width: number; height: number; /** RGBA, valid until the next call */ data: Uint8Array }

/** Files that a core looks for in its system directory: ROMs. Before it starts. */
export function writeSystem({ FS }: Pick<CoreModule, 'FS'>, files: Record<string, Uint8Array>): void {
  for (const [name, data] of Object.entries(files)) {
    const file = `/system/${name}`;
    FS.mkdirTree(file.slice(0, file.lastIndexOf('/')));
    FS.writeFile(file, data);
  }
}

export class LibretroCore implements EmulatorCore {
  private pixelFormat = PIXEL_0RGB1555;
  private readonly optionValues = new Map<string, number>();
  private frame: Frame | null = null;
  private readonly rgba: Record<Columns, Uint8Array> = { 40: new Uint8Array(0), 80: new Uint8Array(0) };
  private both = false;
  private audio: Int16Array[] = [];
  private readonly keys = new Set<number>();
  private keyboardCallback = 0;
  private readonly joy = [0, 0]; // by libretro port
  /** Moved since the last frame, and what the core sees in this one; index as RETRO_DEVICE_ID_MOUSE_X and _Y. */
  private readonly moved = [0, 0];
  private mouseNow = [0, 0];
  private buttons = 0;
  private readonly joystickPorts: [1 | 2, 1 | 2];
  private readonly fire: number;
  private readonly buttonKeys: Record<number, number>;
  private readonly toggles: Map<number, Toggle>;
  private switches = 0; // of a console, as buttons of the first joypad
  readonly av: AvInfo;
  readonly computer: Computer;
  /** Watched addresses of VICE: 1 read, 2 write. */
  private watched = new Map<number, number>();
  private sectionCount = 0;

  static async create(factory: CoreFactory, opts: LibretroOptions = {}): Promise<LibretroCore> {
    const log = opts.log ?? (() => {});
    const M = await factory({ print: log, printErr: log, locateFile: opts.locateFile });
    return new LibretroCore(M, opts);
  }

  private constructor(private readonly M: CoreModule, opts: LibretroOptions) {
    const { FS } = M;
    this.computer = opts.computer ?? { machine: 'c64' };
    this.joystickPorts = opts.joystickPorts ?? [1, 2];
    this.fire = opts.fire ?? JOY.B;
    this.buttonKeys = opts.buttons ?? {};
    this.toggles = new Map(Object.entries(opts.toggles ?? {}).map(([key, toggle]) => [Number(key), { ...toggle }]));
    this.setSwitches();
    const led = M.addFunction((n: number, state: number) => opts.onLed?.(n, state), 'vii');
    for (const d of ['/system', '/save', '/content']) FS.mkdirTree(d);
    writeSystem(M, opts.system ?? {});

    const str = (s: string) => M.stringToNewUTF8(s);
    const dirs: Record<number, number> = {
      [ENV.GET_SYSTEM_DIRECTORY]: str('/system'),
      [ENV.GET_SAVE_DIRECTORY]: str('/save'),
    };
    const overrides = opts.options ?? {};

    const env = M.addFunction((cmd: number, data: number) => {
      switch (cmd) {
        case ENV.GET_SYSTEM_DIRECTORY:
        case ENV.GET_SAVE_DIRECTORY:
          M.setValue(data, dirs[cmd], 'i32');
          return 1;
        case ENV.SET_PIXEL_FORMAT:
          this.pixelFormat = M.getValue(data, 'i32');
          return this.pixelFormat <= PIXEL_RGB565 ? 1 : 0;
        case ENV.GET_LOG_INTERFACE:
          M.setValue(data, M._frontend_log_callback(), 'i32');
          return 1;
        case ENV.GET_CAN_DUPE:
          M.setValue(data, 1, 'i8');
          return 1;
        case ENV.SET_SUPPORT_NO_GAME:
          return 1;
        case ENV.GET_LED_INTERFACE:
          // struct retro_led_interface { retro_set_led_state_t set_led_state; }
          M.setValue(data, led, 'i32');
          return 1;
        case ENV.SET_KEYBOARD_CALLBACK:
          // struct retro_keyboard_callback { retro_keyboard_event_t callback; }
          this.keyboardCallback = M.getValue(data, 'i32');
          return 1;
        case ENV.GET_CORE_OPTIONS_VERSION:
          // Version 0: the core reports its options through SET_VARIABLES, default first.
          M.setValue(data, 0, 'i32');
          return 1;
        case ENV.SET_VARIABLES:
          // struct retro_variable { const char *key; const char *value; }[]; value = "Text; a|b|c"
          for (let p = data; M.getValue(p, 'i32'); p += 8) {
            const key = M.UTF8ToString(M.getValue(p, 'i32'));
            const desc = M.UTF8ToString(M.getValue(p + 4, 'i32'));
            const def = desc.slice(desc.indexOf(';') + 1).trim().split('|')[0];
            this.optionValues.set(key, str(overrides[key] ?? def));
          }
          return 1;
        case ENV.GET_VARIABLE: {
          const key = M.UTF8ToString(M.getValue(data, 'i32'));
          if (!this.optionValues.has(key) && overrides[key]) this.optionValues.set(key, str(overrides[key])); // one of our patches
          const v = this.optionValues.get(key);
          M.setValue(data + 4, v ?? 0, 'i32');
          return v ? 1 : 0;
        }
        case ENV.GET_VARIABLE_UPDATE:
          M.setValue(data, 0, 'i8');
          return 1;
        default:
          return 0;
      }
    }, 'iii');

    const video = M.addFunction((ptr: number, w: number, h: number, pitch: number) => {
      if (ptr) this.frame = { ptr, w, h, pitch };
    }, 'viiii');
    const sample = M.addFunction((l: number, r: number) => {
      this.audio.push(Int16Array.of(l, r));
    }, 'vii');
    const batch = M.addFunction((ptr: number, frames: number) => {
      this.audio.push(M.HEAP16.slice(ptr >> 1, (ptr >> 1) + frames * 2));
      return frames;
    }, 'iii');
    const poll = M.addFunction(() => { this.mouseNow = this.moved.map(Math.trunc); this.moved.forEach((v, i) => { this.moved[i] = v - this.mouseNow[i]; }); }, 'v');
    const input = M.addFunction((port: number, device: number, _index: number, id: number) => {
      if (device === DEVICE_JOYPAD) return ((this.joy[port] | (port ? 0 : this.switches)) >> id) & 1;
      if (device === DEVICE_MOUSE && port === 0) return id < 2 ? this.mouseNow[id] : (this.buttons >> (id - 2)) & 1;
      if (device === DEVICE_KEYBOARD) return this.keys.has(id) ? 1 : 0;
      return 0;
    }, 'iiiii');

    M._retro_set_environment(env);
    M._retro_set_video_refresh(video);
    M._retro_set_audio_sample(sample);
    M._retro_set_audio_sample_batch(batch);
    M._retro_set_input_poll(poll);
    M._retro_set_input_state(input);
    M._retro_init();

    // struct retro_game_info { const char *path; const void *data; size_t size; const char *meta; }
    let info = 0;
    let content = 0;
    if (opts.content) {
      const path = `/content/${opts.content.name.replace(/[/\\]/g, '_')}`;
      FS.writeFile(path, opts.content.data);
      info = M._malloc(16);
      M.HEAPU8.fill(0, info, info + 16);
      M.setValue(info, str(path), 'i32');
      // struct retro_system_info: 3 pointers, then bool need_fullpath. Cores without it read the content from memory.
      const system = M._malloc(20);
      M._retro_get_system_info(system);
      if (!M.HEAPU8[system + 12]) {
        content = M._malloc(opts.content.data.length || 1);
        M.HEAPU8.set(opts.content.data, content);
        M.setValue(info + 4, content, 'i32');
        M.setValue(info + 8, opts.content.data.length, 'i32');
      }
      M._free(system);
    }
    const loaded = M._retro_load_game(info);
    if (content) M._free(content);
    if (!loaded) throw new Error(t('The core did not load the content (retro_load_game).'));
    if (info) M._free(info);
    for (const name of Object.keys(opts.system ?? {})) {
      const drive = /^disks\/(\d)/.exec(name)?.[1]; // customRoms.ts
      if (drive && !M._frontend_mount?.(+drive, str(`/system/${name}`))) throw new Error(t('The file for drive {0} is not a disk.', drive));
    }
    (opts.devices ?? [DEVICE_JOYPAD, DEVICE_JOYPAD]).forEach((device, port) => M._retro_set_controller_port_device(port, device));

    // struct retro_system_av_info: geometry (5 × 4 bytes), padding, double fps, double sample_rate
    const av = M._malloc(40);
    M._retro_get_system_av_info(av);
    this.av = {
      width: M.getValue(av, 'i32'),
      height: M.getValue(av + 4, 'i32'),
      maxWidth: M.getValue(av + 8, 'i32'),
      maxHeight: M.getValue(av + 12, 'i32'),
      fps: M.getValue(av + 24, 'double'),
      sampleRate: M.getValue(av + 32, 'double'),
    };
    M._free(av);
  }

  loadRom(_kind: RomKind, _data: Uint8Array): void {
    throw new Error('libretro cores read ROMs at startup: use LibretroOptions.system.');
  }

  insertMedia(_name: string, _data: Uint8Array): void {
    // Cores keep global state; new content means a new instance (LibretroCore.create).
    throw new Error('Start new content with LibretroCore.create and content.');
  }

  reset(_hard: boolean): void {
    this.M._retro_reset();
  }

  runFrame(): StopReason | null {
    const { M } = this;
    if (M._frontend_debug_state?.()) M._frontend_debug_resume!();
    M._retro_run();
    return STOP_REASONS[M._frontend_debug_state?.() ?? 0];
  }

  halt(): void {
    this.debug('_frontend_debug_halt')();
  }

  step(): StopReason | null {
    return STOP_REASONS[this.debug('_frontend_debug_step')()];
  }

  setBreakpoint(addr: number): void {
    this.debug('_frontend_debug_breakpoint')(addr, 1);
  }

  clearBreakpoint(addr: number): void {
    this.debug('_frontend_debug_breakpoint')(addr, 0);
  }

  watch(ranges: readonly WatchRange[]): void {
    const mode = (r: WatchRange) => (r.read ? 1 : 0) | (r.write ? 2 : 0);
    const { M } = this;
    if (M._frontend_debug_unwatch_all) {
      M._frontend_debug_unwatch_all();
      for (const r of ranges) if (!M._frontend_debug_watch_range!(r.addr, r.len, mode(r))) throw new Error(t('Too much memory in data breakpoints.'));
      return;
    }
    const watch = this.debug('_frontend_debug_watch');
    const next = new Map<number, number>();
    for (const r of ranges) {
      for (let a = r.addr; a < Math.min(r.addr + r.len, this.cpu.memory); a++) next.set(a, (next.get(a) ?? 0) | mode(r));
    }
    for (const a of this.watched.keys()) if (!next.has(a)) watch(a, 0);
    for (const [a, m] of next) watch(a, m);
    this.watched = next;
  }

  /** Halts the CPU, reason 'copper': Amiga once the copper has executed the instruction there, Atari when ANTIC reads it from the display list. */
  setCopperBreakpoint(addr: number, on: boolean): void {
    this.M._frontend_debug_copper_breakpoint?.(addr, on ? 1 : 0);
  }

  /** Amiga: the last operations of the blitter, oldest first, and which picture this is. */
  blits(): { picture: number; blits: Blit[] } {
    const { M } = this;
    if (!M._frontend_debug_blits) return { picture: 0, blits: [] };
    const ptr = M._malloc(MAX_BLITS * BLIT_FIELDS * 4);
    try {
      const n = M._frontend_debug_blits(ptr, MAX_BLITS);
      return { picture: M._frontend_debug_picture!(), blits: Array.from({ length: n }, (_, i) => blitFrom((f) => M.getValue(ptr + (i * BLIT_FIELDS + f) * 4, 'i32'))) };
    } finally {
      M._free(ptr);
    }
  }

  /** The sprites on the screen, oldest first: numbers that only the chip explains, see src/debug/sprites.ts. */
  sprites(): number[][] {
    const { M } = this;
    if (!M._frontend_debug_sprites) return [];
    const ptr = M._malloc(MAX_SPRITES * SPRITE_FIELDS * 4);
    try {
      const n = M._frontend_debug_sprites(ptr, MAX_SPRITES);
      return Array.from({ length: n }, (_, i) => Array.from(M.HEAP32.subarray(ptr / 4 + i * SPRITE_FIELDS, ptr / 4 + (i + 1) * SPRITE_FIELDS)));
    } finally {
      M._free(ptr);
    }
  }

  /** The breakpoint that the copper or ANTIC has reached since the last call. */
  takeCopper(): number | undefined {
    const at = (this.M._frontend_debug_copper_reached?.() ?? NOWHERE) >>> 0;
    return at === NOWHERE ? undefined : at;
  }

  takeAccesses(): MemoryAccess[] {
    const { M } = this;
    const take = this.debug('_frontend_debug_take_accesses');
    const ptr = M._malloc(MAX_ACCESSES * 5 * 4);
    try {
      return Array.from({ length: take(ptr) }, (_, i) => {
        // kind: 1 write, Amiga: 2 by the blitter, 4 started by the copper, 8 by the disk; from bit 8 on the size if it is not a single byte
        const [addr, kind, value, old, pc] = [0, 1, 2, 3, 4].map((n) => M.getValue(ptr + (i * 5 + n) * 4, 'i32') >>> 0);
        return { addr, size: (kind >> 8 || 1) as Size, write: (kind & 1) !== 0, value, old, pc, ...(kind & 14 && { by: kind & 8 ? 'disk' as const : kind & 4 ? 'copper' as const : 'blitter' as const }) };
      });
    } finally {
      M._free(ptr);
    }
  }

  /**
   * Makes the CPU halt, reason 'section', once it executes one of these parts of a program. They are recognised by their
   * first bytes, because the operating system decides where they are. Each one is found once.
   */
  findSections(signatures: readonly Signature[]): void {
    const { M } = this;
    const section = this.debug('_frontend_debug_section');
    signatures.forEach((s, i) => this.withSignature(s, (bytes, mask, length) => section(i, bytes, mask, length)));
    for (let i = signatures.length; i < this.sectionCount; i++) M._frontend_debug_section!(i, 0, 0, 0);
    this.sectionCount = signatures.length;
  }

  /** Which of them it was. */
  sectionFound(): number {
    return this.debug('_frontend_debug_section_found')();
  }

  /** Where these bytes are in RAM from an address on, for programs that already run. */
  find(signature: Signature, from = 0): number | undefined {
    const at = this.withSignature(signature, (bytes, mask, length) => this.debug('_frontend_debug_find')(from, bytes, mask, length)) >>> 0;
    return at === NOWHERE ? undefined : at;
  }

  /** One instruction as text of the core. */
  decode(addr: number): { length: number; text: string } {
    const { M } = this;
    const out = M._malloc(MAX_TEXT);
    try {
      const length = this.debug('_frontend_debug_disassemble')(addr, out, MAX_TEXT);
      return { length, text: M.UTF8ToString(out) };
    } finally {
      M._free(out);
    }
  }

  private withSignature<T>({ bytes, mask = new Uint8Array(bytes.length).fill(0xff) }: Signature, use: (bytes: number, mask: number, length: number) => T): T {
    return this.withBytes(bytes, (b) => this.withBytes(mask, (m) => use(b, m, bytes.length)));
  }

  private withBytes<T>(bytes: Uint8Array, use: (ptr: number) => T): T {
    const ptr = this.M._malloc(bytes.length || 1);
    try {
      this.M.HEAPU8.set(bytes, ptr);
      return use(ptr);
    } finally {
      this.M._free(ptr);
    }
  }

  /** The one that runs: the C128 switches between two of them. */
  get cpu(): Cpu { return this.M._frontend_debug_z80?.() ? Z80 : cpuOf(this.computer.machine); }
  private get registers(): string[] { return REGISTERS[this.cpu.name]; }

  /** Those that can be written are in {@link Cpu.registers}; plus rasterLine, rasterCycle and on the Amiga vbr. */
  readRegisters(): Registers {
    const { M } = this;
    const read = this.debug('_frontend_debug_registers');
    this.halt();
    const { registers } = this;
    const ptr = M._malloc(registers.length * 4);
    try {
      read(ptr);
      const regs: Registers = { pc: 0 };
      registers.forEach((name, i) => { regs[name] = M.getValue(ptr + i * 4, 'i32') >>> 0; });
      regs.sp ??= regs.a7;
      return regs;
    } finally {
      M._free(ptr);
    }
  }

  writeRegister(name: string, value: number): void {
    this.halt(); // which CPU it is can change until then
    const index = this.registers.indexOf(name === 'sp' && this.cpu.bigEndian ? 'a7' : name);
    if (index < 0 || !(name in this.cpu.registers)) throw new Error(t('Register {0} cannot be written.', name));
    this.debug('_frontend_debug_set_register')(index, value);
  }

  /** CPU cycles since power-on. */
  cycles(): number {
    return this.debug('_frontend_debug_clock')();
  }

  /** C128: whose picture is shown, VIC-II (40) or VDC (80). The others always have 40. */
  columns(show?: Columns): Columns {
    return (this.M._frontend_columns?.(show ?? 0) || 40) as Columns;
  }

  /** C128: which pictures are wanted. 'both' leaves the 40/80 key of the C128 as it is. */
  show(what: Columns | 'both'): void {
    this.both = what === 'both' && this.chips.includes('vdc');
    if (what !== 'both') this.columns(what);
  }

  /** The chips whose picture is shown. */
  get shown(): Columns[] {
    return this.both ? [40, 80] : [this.columns()];
  }

  /** Last picture of one chip, whether shown or not. Undefined if there is none yet. */
  picture(of: Columns): Picture | undefined {
    const { M } = this;
    let { frame } = this;
    if (M._frontend_picture) {
      const out = M._malloc(12);
      M._frontend_picture(of, out);
      const [ptr, w, h] = [0, 4, 8].map((n) => M.getValue(out + n, 'i32'));
      M._free(out);
      if (ptr) frame = w ? { ptr, w, h, pitch: w * (this.pixelFormat === PIXEL_XRGB8888 ? 4 : 2) } : null;
    }
    if (!frame) return undefined;
    return { width: frame.w * columnScale(frame), height: frame.h * rowScale(frame), data: this.convert(frame, of) };
  }

  /** The video chips; the second one is that of the C128. */
  get chips(): VideoChip[] {
    return MACHINES[this.computer.machine].chips;
  }

  /** Registers, breakpoints and steps are available. */
  get canDebug(): boolean {
    return this.M._frontend_debug_state !== undefined;
  }

  /** Autostart is still running; a snapshot would lose the typed LOAD and RUN. */
  get autostartBusy(): boolean {
    return Boolean(this.M._frontend_autostart_busy?.());
  }

  /** Without debug exports of the core only RAM is available. */
  readMemory(addr: number, len: number, bank: MemoryBank = 'cpu'): Uint8Array {
    const { M } = this;
    if (M._frontend_debug_peek) {
      this.checkRange(addr, len);
      const out = M._malloc(len || 1);
      try {
        M._frontend_debug_peek(BANKS[bank], addr, len, out);
        return M.HEAPU8.slice(out, out + len);
      } finally {
        M._free(out);
      }
    }
    if (bank !== 'cpu' && bank !== 'ram') throw new Error(t('Memory bank {0} needs exports of our own in the core.', bank));
    const { ptr, size } = this.ram();
    if (addr < 0 || addr + len > size) throw new RangeError(t('Address outside of the RAM ({0} bytes)', size));
    return M.HEAPU8.slice(ptr + addr, ptr + addr + len);
  }

  private checkRange(addr: number, len: number): void {
    if (addr < 0 || addr + len > this.cpu.memory) throw new RangeError(t('Outside of memory: {0}', this.cpu.address(Math.max(addr, 0))));
  }

  writeMemory(addr: number, data: Uint8Array, bank: MemoryBank = 'ram'): void {
    // Fuse has its RAM in pages, and that of the 2600 begins at $80.
    if (bank !== 'ram' || MACHINES[this.computer.machine].console || !this.M._retro_get_memory_data(MEMORY_SYSTEM_RAM)) {
      const poke = this.debug('_frontend_debug_poke');
      this.checkRange(addr, data.length);
      this.withBytes(data, (ptr) => poke(BANKS[bank], addr, data.length, ptr));
      return;
    }
    const { ptr, size } = this.ram();
    if (addr < 0 || addr + data.length > size) throw new RangeError(t('Address outside of the RAM ({0} bytes)', size));
    this.M.HEAPU8.set(data, ptr + addr);
  }

  /** Last picture as RGBA; width and height from {@link frameSize}. */
  framebuffer(): Uint8Array {
    return this.frame ? this.convert(this.frame, this.columns()) : new Uint8Array(0);
  }

  private convert(f: Frame, buffer: Columns): Uint8Array {
    const wide = columnScale(f);
    const n = f.w * wide * f.h * 4 * rowScale(f);
    if (this.rgba[buffer].length !== n) this.rgba[buffer] = new Uint8Array(n);
    const src = this.M.HEAPU8;
    const dst = this.rgba[buffer];
    for (let y = 0; y < f.h; y++) {
      let s = f.ptr + y * f.pitch;
      let d = y * f.w * wide * 4;
      for (let x = 0; x < f.w; x++, d += 4) {
        if (this.pixelFormat === PIXEL_XRGB8888) {
          dst[d] = src[s + 2]; dst[d + 1] = src[s + 1]; dst[d + 2] = src[s];
          s += 4;
        } else if (this.pixelFormat === PIXEL_RGB565) {
          const v = src[s] | (src[s + 1] << 8);
          dst[d] = (v >> 11) << 3; dst[d + 1] = ((v >> 5) & 63) << 2; dst[d + 2] = (v & 31) << 3;
          s += 2;
        } else {
          const v = src[s] | (src[s + 1] << 8);
          dst[d] = ((v >> 10) & 31) << 3; dst[d + 1] = ((v >> 5) & 31) << 3; dst[d + 2] = (v & 31) << 3;
          s += 2;
        }
        dst[d + 3] = 255;
        if (wide === 2) { dst.copyWithin(d + 4, d, d + 4); d += 4; }
      }
    }
    if (rowScale(f) === 2) {
      const row = f.w * 4;
      for (let y = f.h - 1; y >= 0; y--) { // from the bottom, in place
        dst.copyWithin(2 * y * row, y * row, (y + 1) * row);
        dst.copyWithin((2 * y + 1) * row, 2 * y * row, (2 * y + 1) * row);
      }
    }
    return dst;
  }

  frameSize(): { width: number; height: number } {
    return { width: this.frame ? this.frame.w * columnScale(this.frame) : 0, height: this.frame ? this.frame.h * rowScale(this.frame) : 0 };
  }

  /** Stereo samples produced since the last call (16 bit, interleaved). */
  takeAudio(): Int16Array {
    const total = this.audio.reduce((n, a) => n + a.length, 0);
    const out = new Int16Array(total);
    let o = 0;
    for (const a of this.audio) { out.set(a, o); o += a.length; }
    this.audio = [];
    return out;
  }

  /** code: RETROK_* from libretro.h, see keymap.ts. */
  key(code: number, down: boolean): void {
    if (down === this.keys.has(code)) return;
    if (down) this.keys.add(code); else this.keys.delete(code);
    const toggle = this.toggles.get(code);
    if (toggle && down) toggle.at = !toggle.at;
    this.setSwitches();
    // Cores with a keyboard callback (VICE) get the event, all others poll keys.
    this.M._frontend_keyboard_event(this.keyboardCallback, down ? 1 : 0, code, 0, this.modifiers());
  }

  private setSwitches(): void {
    const held = Object.entries(this.buttonKeys).map(([key, bits]) => (this.keys.has(Number(key)) ? bits : 0));
    this.switches = [...held, ...[...this.toggles.values()].map(({ on, off, at }) => (at === undefined ? 0 : at ? on : off))].reduce((all, bits) => all | bits, 0);
  }

  /** RETROKMOD_* from the pressed state of Shift, Ctrl, Alt, Meta. */
  private modifiers(): number {
    const has = (...k: number[]) => k.some((c) => this.keys.has(c));
    return (has(303, 304) ? 1 : 0) | (has(305, 306) ? 2 : 0) | (has(307, 308) ? 4 : 0) | (has(309, 310) ? 8 : 0);
  }

  /** state: bits from {@link JOY}. Ports 1 and 2 as labelled on the machine. */
  joystick(port: 1 | 2, state: number): void {
    const known = MACHINES[this.computer.machine].fireButtons ? state : state & ~JOY.A;
    this.joy[this.joystickPorts.indexOf(port)] = (known & ~JOY.B) | (state & JOY.B ? this.fire : 0);
  }

  /** The mouse of the Amiga: movement in pixels since the last call, buttons: 1 left, 2 right. */
  mouse(dx: number, dy: number, buttons: number): void {
    this.moved[0] += dx;
    this.moved[1] += dy;
    this.buttons = buttons;
  }

  saveSnapshot(): Uint8Array {
    const size = this.M._retro_serialize_size();
    const ptr = this.M._malloc(size);
    try {
      if (!this.M._retro_serialize(ptr, size)) throw new Error(t('{0} failed', 'retro_serialize'));
      return this.M.HEAPU8.slice(ptr, ptr + size);
    } finally {
      this.M._free(ptr);
    }
  }

  loadSnapshot(data: Uint8Array): void {
    const ptr = this.M._malloc(data.length);
    try {
      this.M.HEAPU8.set(data, ptr);
      if (!this.M._retro_unserialize(ptr, data.length)) throw new Error(t('{0} failed', 'retro_unserialize'));
    } finally {
      this.M._free(ptr);
    }
  }

  private debug<K extends `_frontend_debug_${string}` & keyof CoreModule>(name: K): NonNullable<CoreModule[K]> {
    const fn = this.M[name];
    if (!fn) throw new Error(t('There is no debugger for the {0} yet.', machineName(this.computer)));
    return fn as NonNullable<CoreModule[K]>;
  }

  private ram(): { ptr: number; size: number } {
    const ptr = this.M._retro_get_memory_data(MEMORY_SYSTEM_RAM);
    const size = this.M._retro_get_memory_size(MEMORY_SYSTEM_RAM);
    if (!ptr) throw new Error(t('The core does not expose its RAM (RETRO_MEMORY_SYSTEM_RAM).'));
    return { ptr, size };
  }
}
