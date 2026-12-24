// Messages between extension host and emulator webview.

export type HostMessage =
  | { type: 'load'; name: string; data: Uint8Array }
  | { type: 'reset' }
  | { type: 'pause'; paused: boolean };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'error'; message: string };
