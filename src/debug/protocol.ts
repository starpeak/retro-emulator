// Between debug adapter (extension host) and DebugController (next to the core).
import type { MemoryAccess, MemoryBank, Registers } from '../core/EmulatorCore';
import type { Blit } from '../core/libretro/blit';
import type { MachineKind, VideoChip } from '../core/libretro/machines';
import type { Instruction } from './disasm6502';
import type { ScriptFailure, ScriptStep } from '../test/script';
import type { Expr } from './expression';
import type { Interpreter } from './interpreter';

export type StepMode = 'in' | 'over' | 'out';

export interface BreakpointSpec {
  addr: number;
  condition?: Expr;
  /** From which hit on (from) or every how many hits (every). */
  hit?: { from?: number; every?: number };
  /** Logpoint: text and expressions, does not stop. */
  log?: (string | Expr)[];
}

/** Stops after an access to addr to addr + len - 1. Conditions also know `new` and `old`. */
export interface DataBreakpointSpec extends BreakpointSpec {
  len: number;
  access: DataAccess;
}
export type DataAccess = 'read' | 'write' | 'readWrite';

/** How to recognise a part of a program in memory. */
export interface Signature {
  bytes: Uint8Array;
  /** 0 for bits that the loader changes */
  mask?: Uint8Array;
  /** AmigaDOS loads it as the first of hunks with these sizes and links them. */
  hunks?: number[];
}

/** Addresses of the entries of consecutive parts; null: unknown. */
export type Entries = (number | null)[];

export type DebugRequest =
  /** Answer: the MachineKind that runs, if any. */
  | { op: 'attach' }
  /** Removes breakpoints, the computer keeps running. */
  | { op: 'detach' }
  /**
   * entry: one-time stop at the program start; null clears it, omitted keeps it.
   * copper: instructions of the copper of the Amiga, or of the display list of ANTIC. data, copper: omitted keeps them. start: they take effect once a newly loaded program gets there, because
   * the memory test of the KERNAL writes everywhere; null: a while after loading.
   */
  | { op: 'breakpoints'; list: BreakpointSpec[]; entry?: number | null; data?: DataBreakpointSpec[]; start?: number | null; copper?: BreakpointSpec[] }
  /**
   * The operating system decides where the parts of the program are. As soon as the CPU gets to one of them, the event
   * 'section' follows and the computer waits for 'located'. running: look for them in memory, too; answer: the entries
   * as in the event, or null. hold: false does not wait.
   */
  | { op: 'sections'; signatures: Signature[]; running?: boolean; hold?: boolean }
  | { op: 'located' }
  /** Where they are in memory now, without waiting for them. Answer: (Entries | null)[] */
  | { op: 'find'; signatures: Signature[] }
  /** A program in BASIC from the next one on: breakpoints within its text mean the statement there. */
  | { op: 'basic'; program: BasicProgram | null }
  | { op: 'continue' }
  | { op: 'pause' }
  /**
   * range: current source line, otherwise a single instruction is executed.
   * code: areas with source; with "in", subroutines outside of them are stepped over.
   */
  | { op: 'step'; mode: StepMode; range?: [number, number]; code?: [number, number][]; /** range is a line of BASIC */ basic?: boolean }
  /**
   * Steps of a test. They start with the next program, at its entry or once it is loaded; now: at the
   * current place.
   */
  | { op: 'script'; steps: ScriptStep[]; now?: boolean }
  /** Breakpoints in the test file. */
  | { op: 'scriptBreakpoints'; lines: number[] }
  | { op: 'state' }
  | { op: 'read'; addr: number; len: number; bank?: MemoryBank }
  /** Several pieces of memory at once; answer: Uint8Array[] */
  | { op: 'cells'; list: [addr: number, len: number][] }
  /** Answer: number[] */
  | { op: 'evaluate'; list: Expr[] }
  /** starts: places before addr where an instruction is known to begin. Answer: DisassembledCode */
  | { op: 'disassemble'; addr: number; offset: number; count: number; starts?: number[] }
  /** Amiga: the last operations of the blitter. Answer: Blits */
  | { op: 'blits' }
  /** What the video chip shows of its sprites, see src/debug/sprites.ts. Answer: number[][] */
  | { op: 'sprites' }
  | { op: 'write'; addr: number; data: Uint8Array; bank?: MemoryBank }
  | { op: 'register'; name: string; value: number };

export interface Blits { picture: number; blits: Blit[] }

/** undefined: outside of the address space */
export type DisassembledCode = (Instruction | undefined)[];
export type AttachedTo = MachineKind | undefined;

export type StopCause = 'entry' | 'breakpoint' | 'step' | 'pause' | 'test' | 'data' | 'copper';

export type DebugEvent =
  /** The first instruction of a part of the program is at entry; the computer waits. */
  /** index: which signature; entries: where this part is, and with {@link Signature.hunks} the following ones (null: unknown) */
  | { event: 'section'; index: number; entries: Entries }
  /** The test is over; after a failure the computer is halted, reason 'test'. */
  | { event: 'script'; failure?: ScriptFailure }
  | { event: 'stopped'; reason: StopCause; access?: MemoryAccess; /** reason 'copper': the address of its instruction */ copper?: number } | { event: 'continued' } | { event: 'log'; lines: { addr: number; text: string }[]; dropped: number };

/** Call site of a subroutine, found on the stack. */
export interface CallFrame {
  /** address of the JSR or BSR */
  call: number;
  /** missing if it depended on registers */
  target?: number;
  ret: number;
  /** stack pointer after the return */
  sp: number;
}

export interface DebugState {
  registers: Registers;
  cycles: number;
  calls: CallFrame[];
  /** BASIC is running: where, then the GOSUBs that led there. */
  basic?: BasicPlace[];
  /** Video chips of the computer. */
  chips: VideoChip[];
  /**
   * Running test: its current step. before: halted in front of it (or at the failure), not in the program.
   * callSp: stack pointer after the return of a running `call`; what lies above was there before the test.
   */
  test?: { line: number; before: boolean; callSp?: number; /** the same for a GOSUB: how many were open before */ callDepth?: number };
}

/** first, last: where its text is. */
export interface BasicProgram { interpreter: Interpreter; first: number; last: number }

/** A place in a program in BASIC: number of the line, address in its text. */
export interface BasicPlace { number: number; text: number }

/** How the debug adapter sees the emulator, be it the tab or the headless core. */
export interface DebugTarget {
  request(req: DebugRequest): Promise<unknown>;
  /** Restarts the program; breakpoints stay. */
  load(program: string, configuration?: string): Promise<void>;
  onEvent(listener: (e: DebugEvent) => void): void;
  /** Tab closed or another program loaded. */
  onEnd(listener: () => void): void;
  dispose(): void;
}
