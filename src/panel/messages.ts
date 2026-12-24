// Messages between extension host and emulator webview.

export type HostMessage =
  | { type: 'load'; name: string; file?: string; data: Uint8Array; /** after a reload: continue the saved state */ restore?: boolean }
  | { type: 'restoreFailed' }
  | { type: 'reset' }
  | { type: 'pause'; paused: boolean };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'error'; message: string };

/** Survives a window reload (setState of the webview, deserializeWebviewPanel in the host). */
export interface WebviewState {
  /** URI of the last started program. */
  file?: string;
  /** Saved state, gzip and Base64. */
  snapshot?: string;
  paused?: boolean;
  speed?: string;
  joystick?: string;
  sound?: boolean;
}
