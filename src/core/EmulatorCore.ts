// Common interface of all emulator cores (ADR-EMU-0003).
// Debug adapter, test runs and MCP server only talk to this interface.

export type RomKind = 'kernal' | 'basic' | 'chargen' | 'drive' | 'kickstart' | 'extension';

export type StopReason = 'breakpoint' | 'condition' | 'step' | 'pause';

export interface Registers {
  pc: number;
  [name: string]: number;
}

export interface EmulatorCore {
  loadRom(kind: RomKind, data: Uint8Array): void;
  insertMedia(name: string, data: Uint8Array): void;
  reset(hard: boolean): void;
  /** Runs until the next frame or until a halt. */
  runFrame(): StopReason | null;
  /** Executes one CPU instruction. */
  step(): void;
  setBreakpoint(addr: number): void;
  clearBreakpoint(addr: number): void;
  readRegisters(): Registers;
  /** Reads memory without side effects on I/O registers. */
  readMemory(addr: number, len: number): Uint8Array;
  writeMemory(addr: number, data: Uint8Array): void;
  /** Current picture as RGBA. */
  framebuffer(): Uint8Array;
  key(code: number, down: boolean): void;
  joystick(port: 1 | 2, state: number): void;
  saveSnapshot(): Uint8Array;
  loadSnapshot(data: Uint8Array): void;
}
