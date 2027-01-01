// Messages between extension host and emulator webview.

import type { Computer, Emulation } from '../core/libretro/machines';
import type { DebugEvent, DebugRequest } from '../debug/protocol';
import type { LiveRequest } from '../live/protocol';

/** name: the ROM that runs, undefined: AROS */
export interface KickstartInfo { name?: string; folder?: string }

export type HostMessage =
  | { type: 'load'; /** URI of the folder with the core, with / at the end */ cores: string; name: string; file?: string; data: Uint8Array; /** from retro.json */ emulation?: Emulation; /** variant of the retro.json, and all it has */ configuration?: string; configurations?: string[]; /** ROM files that the core does not bring along */ system?: Record<string, Uint8Array>; kickstart?: KickstartInfo; /** the settings are not those of the retro.json */ unsaved?: boolean; /** there is a retro.json */ manifest?: boolean; /** after a reload: continue the saved state */ restore?: boolean }
  /** without a program, to the BASIC prompt */
  | { type: 'boot'; cores: string; computer: Computer; system?: Record<string, Uint8Array>; kickstart?: KickstartInfo; restore?: boolean }
  /** This computer cannot start without its ROMs, or without the extension with its core: then pack says so. */
  | { type: 'missing'; name: string; pack?: string }
  | { type: 'reset' }
  | { type: 'pause'; paused: boolean }
  | { type: 'fullscreen'; on: boolean }
  | { type: 'debug'; id: number; request: DebugRequest }
  /** From a language model through the MCP server; the answer is a debugResult, too. */
  | { type: 'live'; id: number; request: LiveRequest }
  /** An MCP server uses the tab. */
  | { type: 'connected'; on: boolean };

export type WebviewMessage =
  | { type: 'ready' }
  /** A load or boot has arrived. */
  | { type: 'received' }
  | { type: 'error'; message: string }
  | { type: 'toggleFullscreen' }
  /** The user wants another variant of the retro.json. */
  | { type: 'configure'; name: string }
  /** From the settings: start with them, or write them into the retro.json first; as: into a new variant. */
  | { type: 'emulate'; emulation: Computer; save?: 'here' | 'as' }
  | { type: 'installRoms' }
  | { type: 'installPack' }
  | { type: 'installAtariRoms' }
  | { type: 'installCommodoreRoms' }
  /** The user wants to use a ROM of their own, for this program or for the computer without one. */
  | { type: 'ownRoms' }
  | { type: 'kickstarts'; use: 'folder' | 'aros' }
  | { type: 'open'; what: 'settings' | 'manifest' }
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
  /** settings that are not in the retro.json */
  emulation?: Emulation;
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
