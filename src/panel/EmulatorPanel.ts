import * as path from 'path';
import * as vscode from 'vscode';
import type { DebugEvent, DebugRequest } from '../debug/protocol';
import type { HostMessage, WebviewMessage, WebviewState } from './messages';

/** Emulator tab. The core runs in the webview (ADR-EMU-0006), this only controls it. */
export class EmulatorPanel {
  static readonly viewType = 'retroEmulator';
  private static current: EmulatorPanel | undefined;
  private ready = false;
  private pending: HostMessage[] = [];
  private readonly calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private nextCall = 1;
  private readonly debugEvents = new vscode.EventEmitter<DebugEvent>();
  readonly onDebugEvent = this.debugEvents.event;
  private readonly loaded = new vscode.EventEmitter<void>();
  /** A program was started. */
  readonly onDidLoad = this.loaded.event;
  private readonly disposed = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposed.event;

  static show(extensionUri: vscode.Uri, preserveFocus = false): EmulatorPanel {
    if (EmulatorPanel.current) {
      EmulatorPanel.current.panel.reveal(undefined, preserveFocus);
      return EmulatorPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      EmulatorPanel.viewType,
      'Retro Emulator',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus },
      { ...EmulatorPanel.webviewOptions(extensionUri), retainContextWhenHidden: true }
    );
    EmulatorPanel.current = new EmulatorPanel(panel, extensionUri);
    return EmulatorPanel.current;
  }

  /** Refills the tab that VS Code restored empty after a window reload. */
  static async restore(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, state: WebviewState | undefined): Promise<void> {
    if (EmulatorPanel.current) { // there is only one emulator tab
      panel.dispose();
      return;
    }
    panel.webview.options = EmulatorPanel.webviewOptions(extensionUri);
    const restored = new EmulatorPanel(panel, extensionUri);
    EmulatorPanel.current = restored;
    if (!state?.file) return;
    try {
      await restored.load(vscode.Uri.parse(state.file, true), true);
    } catch {
      restored.post({ type: 'restoreFailed' });
      void vscode.window.showWarningMessage(`Retro Emulator: ${state.file} can no longer be read, the C64 starts without a program.`);
    }
  }

  private static webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
    return {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(extensionUri, 'media'),
        vscode.Uri.joinPath(extensionUri, 'out', 'webview'),
      ],
    };
  }

  static get active(): EmulatorPanel | undefined {
    return EmulatorPanel.current;
  }

  private constructor(private readonly panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    panel.webview.html = this.html(extensionUri);
    panel.webview.onDidReceiveMessage((msg: WebviewMessage) => {
      switch (msg.type) {
        case 'ready':
          this.ready = true;
          for (const m of this.pending.splice(0)) void panel.webview.postMessage(m);
          break;
        case 'error':
          void vscode.window.showErrorMessage(`Retro Emulator: ${msg.message}`);
          break;
        case 'toggleFullscreen':
          void this.toggleFullscreen();
          break;
        case 'fullscreenSize':
          void this.onFullscreenSize(msg.fills);
          break;
        case 'debugEvent':
          this.debugEvents.fire(msg.event);
          break;
        case 'debugResult': {
          const call = this.calls.get(msg.id);
          this.calls.delete(msg.id);
          if (msg.error === undefined) call?.resolve(msg.result); else call?.reject(new Error(msg.error));
          break;
        }
      }
    });
    panel.onDidDispose(() => {
      if (this.fullscreen !== 'off') void vscode.commands.executeCommand('workbench.action.toggleZenMode');
      if (EmulatorPanel.current === this) EmulatorPanel.current = undefined;
      for (const c of this.calls.values()) c.reject(new Error('The emulator tab is closed.'));
      this.calls.clear();
      this.disposed.fire();
      for (const e of [this.debugEvents, this.loaded, this.disposed]) e.dispose();
    });
  }

  private fullscreen: 'off' | 'starting' | 'on' = 'off';
  private maximized = false;

  /**
   * Webviews of extensions may not use the browser's fullscreen mode. Hence zen mode and a maximized
   * editor group; the webview hides the tab's own toolbar.
   */
  async toggleFullscreen(): Promise<void> {
    const run = (command: string) => vscode.commands.executeCommand(command);
    if (this.fullscreen !== 'off') {
      this.fullscreen = 'off';
      this.post({ type: 'fullscreen', on: false });
      await run('workbench.action.toggleZenMode');
      await this.restoreGroups();
      return;
    }
    this.panel.reveal(undefined, false);
    this.fullscreen = 'starting';
    await run('workbench.action.toggleZenMode');
    if (vscode.window.tabGroups.all.length > 1) {
      await run('workbench.action.toggleMaximizeEditorGroup');
      this.maximized = true;
    }
    this.post({ type: 'fullscreen', on: true });
  }

  private async onFullscreenSize(fills: boolean): Promise<void> {
    if (this.fullscreen === 'starting') {
      this.fullscreen = 'on';
      // Depending on the settings, zen mode centres the editor with wide margins.
      if (!fills) await vscode.commands.executeCommand('workbench.action.toggleCenteredLayout');
    } else if (this.fullscreen === 'on' && !fills) {
      // Zen mode was left from outside (Esc Esc, menu): just clean up.
      this.fullscreen = 'off';
      this.post({ type: 'fullscreen', on: false });
      await this.restoreGroups();
    }
  }

  private async restoreGroups(): Promise<void> {
    if (!this.maximized) return;
    this.maximized = false;
    await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
  }

  /** Reads a program from disk and starts it in the C64. */
  async load(file: vscode.Uri, restore = false): Promise<void> {
    // readFile returns a Buffer, which postMessage transfers as a JSON object instead of bytes.
    const data = new Uint8Array(await vscode.workspace.fs.readFile(file));
    this.post({ type: 'load', name: path.basename(file.path), file: file.toString(), data, restore });
    this.loaded.fire();
  }

  /** Request to the DebugController in the webview. */
  debug(request: DebugRequest): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextCall++;
      this.calls.set(id, { resolve, reject });
      this.post({ type: 'debug', id, request });
    });
  }

  post(msg: HostMessage): void {
    if (this.ready) void this.panel.webview.postMessage(msg);
    else this.pending.push(msg);
  }

  private html(extensionUri: vscode.Uri): string {
    const webview = this.panel.webview;
    const uri = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...p));
    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const csp = [
      `default-src 'none'`,
      // cspSource for audioWorklet.addModule: worklet modules carry no nonce.
      `script-src 'nonce-${nonce}' ${webview.cspSource} 'wasm-unsafe-eval'`,
      `connect-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>Retro Emulator</title>
<style>
  html, body { height: 100%; margin: 0; }
  /* Otherwise VS Code gives the body a margin of 20px on both sides. */
  body { padding: 0; display: flex; flex-direction: column; background: var(--vscode-editor-background); overflow: hidden; }
  #app { flex: 1; min-height: 0; position: relative; }
  #screen { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; image-rendering: pixelated; outline: none; }
  #bar {
    display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 4px 8px;
    font: 12px var(--vscode-font-family); color: var(--vscode-foreground);
    border-top: 1px solid var(--vscode-panel-border, transparent);
  }
  #app:focus-within + #bar { border-top-color: var(--vscode-focusBorder); }
  #bar button, #bar select {
    font: inherit; height: 22px; padding: 0 8px; border-radius: 2px; cursor: pointer;
    color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground);
    border: 1px solid var(--vscode-button-border, transparent);
  }
  #bar select { color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border-color: var(--vscode-dropdown-border); padding: 0 4px; }
  #bar button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  #bar button[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  #bar button:focus-visible, #bar select:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  /* Fullscreen: picture only; the toolbar appears when the mouse moves. */
  body.fullscreen { background: #000; }
  body.fullscreen #bar { position: absolute; left: 0; right: 0; bottom: 0; background: var(--vscode-editor-background); transition: opacity .2s; }
  body.fullscreen.idle { cursor: none; }
  body.fullscreen.idle #bar:not(:focus-within) { opacity: 0; pointer-events: none; }
  .led { display: inline-flex; align-items: center; gap: 4px; }
  .led i { width: 14px; height: 6px; border-radius: 1px; background: #500; }
  .led.on i { background: #f33; box-shadow: 0 0 5px #f33; }
  #status { flex: 1; min-width: 0; text-align: right; color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
</head>
<body>
<div id="app" data-cores="${uri('media', 'cores')}/" data-worklet="${uri('out', 'webview', 'audio-worklet.js')}"><canvas id="screen" tabindex="0"></canvas></div>
<div id="bar" role="toolbar" aria-label="Emulator">
  <button id="pause" aria-pressed="false" title="Pause and continue">Pause</button>
  <button id="reset" title="Reset C64">Reset</button>
  <button id="sound" aria-pressed="false" title="Turn sound on and off">Sound</button>
  <select id="speed" aria-label="Speed" title="Speed">
    <option value="0.5">50 %</option><option value="1" selected>100 %</option><option value="2">200 %</option><option value="0">Maximum</option>
  </select>
  <select id="joystick" aria-label="Joystick" title="Cursor keys control the joystick, Alt/Option is fire. Gamepads always work.">
    <option value="0">Cursor keys: Cursor</option><option value="2">Cursor keys: Joystick 2</option><option value="1">Cursor keys: Joystick 1</option>
  </select>
  <span id="drive" class="led" role="img" aria-label="Drive idle"><i></i>Drive</span>
  <button id="fullscreen" aria-pressed="false" title="Fullscreen: double click on the picture, Cmd+Enter or Ctrl+Enter">Fullscreen</button>
  <span id="status">Loading core …</span>
</div>
<script nonce="${nonce}" src="${uri('media', 'cores', 'vice_x64sc.js')}"></script>
<script nonce="${nonce}" src="${uri('out', 'webview', 'main.js')}"></script>
</body>
</html>`;
  }
}
