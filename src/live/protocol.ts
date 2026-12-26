// Between the MCP server, the extension host and the emulator tab: what goes beyond the requests of the debugger.
import type { MemoryAccess } from '../core/EmulatorCore';
import type { Columns } from '../core/libretro/LibretroCore';
import type { Computer, VideoChip } from '../core/libretro/machines';
import type { DebugRequest, Entries, StopCause } from '../debug/protocol';

export interface RunResult {
  frames: number;
  /** missing if the requested time passed without a stop */
  stop?: StopCause;
  /** reason 'data': the access that stopped it */
  access?: MemoryAccess;
  /** reason 'copper': where its instruction is */
  copper?: number;
  log: string[];
  /** loudest sample, 0 to 1 */
  peak: number;
}

export type LiveRequest =
  /** Answer: LiveState */
  | { op: 'info' }
  /** Waits for so many frames or a stop. A halted computer runs for that long, a running one goes on afterwards. Answer: RunResult */
  | { op: 'run'; frames: number }
  | { op: 'step'; request: Extract<DebugRequest, { op: 'step' }> }
  /** Answer: RunResult & { typed } */
  | { op: 'type'; text: string }
  /** Together with the joystick of the user, until the next call. */
  | { op: 'joystick'; port: 1 | 2; state: number }
  | { op: 'mouse'; dx: number; dy: number; buttons: number; frames: number }
  | { op: 'halt' }
  | { op: 'continue' }
  /** Answer: LivePicture[] */
  | { op: 'pictures' }
  /** Answer: size in bytes */
  | { op: 'save'; name: string }
  | { op: 'load'; name: string };

export interface LivePicture { width: number; height: number; data: Uint8Array }

/** What the tab knows. */
export interface LiveState {
  /** missing: nothing has started yet */
  computer?: Computer;
  /** grows with every start */
  start: number;
  fps: number;
  canDebug: boolean;
  shown: Columns[];
  chips: VideoChip[];
  halted: boolean;
  /** the program is still being loaded */
  loading: boolean;
  /** the controller knows the program in BASIC */
  basic: boolean;
  /** parts of the program that the CPU has reached: number of the signature and where they are */
  located: [index: number, entries: Entries][];
}

/** With what the extension host knows. */
export interface LiveInfo extends LiveState {
  /** path of the program that runs */
  file?: string;
  configuration?: string;
  /** VS Code is debugging in the tab: its breakpoints are the ones of the user. */
  debugging: boolean;
}

/** What to start in the tab; without a program the computer. */
export interface LiveStart { program?: string; configuration?: string; computer?: Computer }

/** Calls over the socket; the first line is the token. */
export type LiveCall =
  | { method: 'info' }
  | { method: 'start'; params: LiveStart }
  | { method: 'debug'; params: DebugRequest }
  | { method: 'live'; params: LiveRequest };

/** How another process finds the tab: one file for every window of VS Code, readable only by the user. */
export interface Registration { pid: number; address: string; token: string; folders: string[] }
