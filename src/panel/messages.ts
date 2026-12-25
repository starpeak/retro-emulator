// Messages between extension host and emulator webview.

import type { Computer, Emulation } from '../core/libretro/machines';
import type { DebugEvent, DebugRequest } from '../debug/protocol';

export type HostMessage =
  | { type: 'load'; name: string; file?: string; data: Uint8Array; /** from retro.json */ emulation?: Emulation; /** variant of the retro.json, and all it has */ configuration?: string; configurations?: string[]; /** ROM files that the core does not bring along */ system?: Record<string, Uint8Array>; /** after a reload: continue the saved state */ restore?: boolean }
  /** without a program, to the BASIC prompt */
  | { type: 'boot'; computer: Computer; system?: Record<string, Uint8Array>; restore?: boolean }
  | { type: 'restoreFailed' }
  | { type: 'reset' }
  | { type: 'pause'; paused: boolean }
  | { type: 'fullscreen'; on: boolean }
  | { type: 'debug'; id: number; request: DebugRequest };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'toggleFullscreen' }
  /** The user wants another variant of the retro.json. */
  | { type: 'configure'; name: string }
  /** In fullscreen: does the tab fill the width of the window? */
  | { type: 'fullscreenSize'; fills: boolean }
  | { type: 'debugResult'; id: number; result?: unknown; error?: string }
  | { type: 'debugEvent'; event: DebugEvent };

/** Survives a window reload (setState of the webview, deserializeWebviewPanel in the host). */
export interface WebviewState {
  /** URI of the last started program. */
  file?: string;
  /** variant of the retro.json */
  configuration?: string;
  /** without a program: the computer at its prompt */
  computer?: Computer;
  /** Saved state, gzip and Base64. */
  snapshot?: string;
  paused?: boolean;
  speed?: string;
  joystick?: string;
  sound?: boolean;
  /** C128: picture of the VIC-II (40) or the VDC (80). */
  columns?: string;
}
