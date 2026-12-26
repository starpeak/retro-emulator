// Common interface of all emulator cores (ADR-EMU-0003).
// Debug adapter, test runs and MCP server only talk to this interface.

export type RomKind = 'kernal' | 'basic' | 'chargen' | 'drive' | 'kickstart' | 'extension';

/** section: a part of the program that was looked for has been reached, see LibretroCore.findSections */
export type StopReason = 'breakpoint' | 'condition' | 'step' | 'pause' | 'watch' | 'section' | 'copper';

/** View of memory: cpu = what the CPU sees right now, otherwise the chip itself. vdc: C128, chipregs: registers of
 * the video chip that the CPU cannot read, VDC or CRTC; on the Amiga those of all custom chips. */
export type MemoryBank = 'cpu' | 'ram' | 'rom' | 'io' | 'cart' | 'vdc' | 'chipregs' | 'ram0' | 'ram1';

/** One access of the CPU to watched memory. old: value before a write; pc: the instruction; size: in bytes. */
export interface MemoryAccess {
  addr: number; size: 1 | 2 | 4; write: boolean; value: number; old: number; pc: number;
  /** Not the CPU itself. blitter, copper: pc is the instruction that has started the blitter, of the CPU or of the copper. */
  by?: 'blitter' | 'copper' | 'disk';
}

/** Memory that is watched. */
export interface WatchRange { addr: number; len: number; read: boolean; write: boolean }

export interface Registers {
  pc: number;
  [name: string]: number;
}

export interface EmulatorCore {
  loadRom(kind: RomKind, data: Uint8Array): void;
  insertMedia(name: string, data: Uint8Array): void;
  reset(hard: boolean): void;
  /** Runs to the next frame (null) or to a stop; continues after a stop. */
  runFrame(): StopReason | null;
  /** Halts the CPU before the next instruction. */
  halt(): void;
  /** Executes one CPU instruction and halts. If an interrupt arrives, the step ends in its handler. */
  step(): StopReason | null;
  setBreakpoint(addr: number): void;
  clearBreakpoint(addr: number): void;
  /** Halts the CPU after an instruction that reads or writes there, reason 'watch'. The list replaces the previous one. */
  watch(ranges: readonly WatchRange[]): void;
  /** Accesses to watched addresses since the last call. As long as they are not fetched, the CPU does not run on. */
  takeAccesses(): MemoryAccess[];
  /** Halts the CPU if it is running. */
  readRegisters(): Registers;
  writeRegister(name: string, value: number): void;
  /** Reads memory without side effects on I/O registers. */
  readMemory(addr: number, len: number, bank?: MemoryBank): Uint8Array;
  /** Without bank: into RAM, also below ROM and I/O. cpu: writes like the CPU, reaching I/O registers. */
  writeMemory(addr: number, data: Uint8Array, bank?: MemoryBank): void;
  /** Current picture as RGBA. */
  framebuffer(): Uint8Array;
  key(code: number, down: boolean): void;
  joystick(port: 1 | 2, state: number): void;
  saveSnapshot(): Uint8Array;
  loadSnapshot(data: Uint8Array): void;
}
