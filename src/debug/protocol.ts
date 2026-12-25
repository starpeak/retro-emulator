// Between debug adapter (extension host) and DebugController (next to the core).
import type { MemoryBank, Registers } from '../core/EmulatorCore';
import type { ScriptFailure, ScriptStep } from '../test/script';
import type { Expr } from './expression';

export type StepMode = 'in' | 'over' | 'out';

export interface BreakpointSpec {
  addr: number;
  condition?: Expr;
  /** From which hit on (from) or every how many hits (every). */
  hit?: { from?: number; every?: number };
  /** Logpoint: text and expressions, does not stop. */
  log?: (string | Expr)[];
}

export type DebugRequest =
  | { op: 'attach' }
  /** Removes breakpoints, the C64 keeps running. */
  | { op: 'detach' }
  /** entry: one-time stop at the program start; null clears it, omitted keeps it. */
  | { op: 'breakpoints'; list: BreakpointSpec[]; entry?: number | null }
  | { op: 'continue' }
  | { op: 'pause' }
  /**
   * range: current source line, otherwise a single instruction is executed.
   * code: areas with source; with "in", subroutines outside of them are stepped over.
   */
  | { op: 'step'; mode: StepMode; range?: [number, number]; code?: [number, number][] }
  /**
   * Steps of a test. They start with the next program, at its entry or once it is loaded; now: at the
   * current place.
   */
  | { op: 'script'; steps: ScriptStep[]; now?: boolean }
  /** Breakpoints in the test file. */
  | { op: 'scriptBreakpoints'; lines: number[] }
  | { op: 'state' }
  | { op: 'read'; addr: number; len: number; bank?: MemoryBank }
  | { op: 'write'; addr: number; data: Uint8Array }
  | { op: 'register'; name: string; value: number };

export type StopCause = 'entry' | 'breakpoint' | 'step' | 'pause' | 'test';

export type DebugEvent =
  /** The test is over; after a failure the C64 is halted, reason 'test'. */
  | { event: 'script'; failure?: ScriptFailure }
  | { event: 'stopped'; reason: StopCause } | { event: 'continued' } | { event: 'log'; lines: { addr: number; text: string }[]; dropped: number };

/** Call site of a subroutine, found on the stack. */
export interface CallFrame {
  /** address of the JSR */
  call: number;
  target: number;
  ret: number;
  /** stack pointer after the return */
  sp: number;
}

export interface DebugState {
  registers: Registers;
  cycles: number;
  calls: CallFrame[];
  /** Running test: its current step. before: halted in front of it (or at the failure), not in the program. */
  /** callSp: stack pointer after the return of a running `call`; what lies above was there before the test. */
  test?: { line: number; before: boolean; callSp?: number };
}

/** How the debug adapter sees the emulator, be it the tab or the headless core. */
export interface DebugTarget {
  request(req: DebugRequest): Promise<unknown>;
  /** Restarts the program; breakpoints stay. */
  load(program: string): Promise<void>;
  onEvent(listener: (e: DebugEvent) => void): void;
  /** Tab closed or another program loaded. */
  onEnd(listener: () => void): void;
  dispose(): void;
}
