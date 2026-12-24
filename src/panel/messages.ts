// Messages between extension host and emulator webview.

export type HostMessage =
  | { type: 'load'; name: string; file?: string; data: Uint8Array }
  | { type: 'reset' }
  | { type: 'pause'; paused: boolean };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'error'; message: string };

/** Survives a window reload (setState of the webview, deserializeWebviewPanel in the host). */
export interface WebviewState {
  /** URI of the last started program. */
  file?: string;
}
