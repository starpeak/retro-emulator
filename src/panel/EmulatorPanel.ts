import * as vscode from 'vscode';
import type { HostMessage, WebviewMessage } from './messages';

/** Emulator tab. The core runs in the webview (ADR-EMU-0006), this only controls it. */
export class EmulatorPanel {
  private static current: EmulatorPanel | undefined;
  private ready = false;
  private pending: HostMessage[] = [];

  static show(extensionUri: vscode.Uri): EmulatorPanel {
    if (EmulatorPanel.current) {
      EmulatorPanel.current.panel.reveal();
      return EmulatorPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      'retroEmulator',
      'Retro Emulator',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(extensionUri, 'media'),
          vscode.Uri.joinPath(extensionUri, 'out', 'webview'),
        ],
      }
    );
    EmulatorPanel.current = new EmulatorPanel(panel, extensionUri);
    return EmulatorPanel.current;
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
      }
    });
    panel.onDidDispose(() => {
      EmulatorPanel.current = undefined;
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
  body { display: flex; flex-direction: column; background: var(--vscode-editor-background); }
  #app { flex: 1; display: flex; align-items: center; justify-content: center; min-height: 0; }
  #screen { max-width: 100%; max-height: 100%; aspect-ratio: 384 / 272; image-rendering: pixelated; outline: none; }
  #screen:focus { box-shadow: 0 0 0 1px var(--vscode-focusBorder); }
  #status { font: 12px var(--vscode-font-family); color: var(--vscode-descriptionForeground); padding: 4px 8px; }
</style>
</head>
<body>
<div id="app" data-cores="${uri('media', 'cores')}/" data-worklet="${uri('out', 'webview', 'audio-worklet.js')}"><canvas id="screen" tabindex="0"></canvas></div>
<div id="status">Loading core …</div>
<script nonce="${nonce}" src="${uri('media', 'cores', 'vice_x64sc.js')}"></script>
<script nonce="${nonce}" src="${uri('out', 'webview', 'main.js')}"></script>
</body>
</html>`;
  }
}
