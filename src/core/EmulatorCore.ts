// Common interface of all emulator cores (ADR-EMU-0003).
// Debug adapter, test runs and MCP server only talk to this interface.

export type RomKind = 'kernal' | 'basic' | 'chargen' | 'drive' | 'kickstart' | 'extension';

export type StopReason = 'breakpoint' | 'condition' | 'step' | 'pause';

/** View of memory: cpu = what the CPU sees right now, otherwise the chip itself. */
export type MemoryBank = 'cpu' | 'ram' | 'rom' | 'io' | 'cart';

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
  step(): void;
  setBreakpoint(addr: number): void;
  clearBreakpoint(addr: number): void;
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
