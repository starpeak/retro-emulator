import * as vscode from 'vscode';

/** Emulator tab. No core yet: only shows a placeholder. */
export class EmulatorPanel {
  private static current: EmulatorPanel | undefined;

  static show(): void {
    if (EmulatorPanel.current) {
      EmulatorPanel.current.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'retroEmulator',
      'Retro Emulator',
      vscode.ViewColumn.Beside,
      { enableScripts: false, retainContextWhenHidden: true }
    );
    EmulatorPanel.current = new EmulatorPanel(panel);
  }

  private constructor(private readonly panel: vscode.WebviewPanel) {
    panel.webview.html = EmulatorPanel.html();
    panel.onDidDispose(() => {
      EmulatorPanel.current = undefined;
    });
  }

  private static html(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<title>Retro Emulator</title>
</head>
<body style="font-family: var(--vscode-font-family); padding: 1rem;">
<h2>Retro Emulator</h2>
<p>Scaffold: no emulator core is included yet.</p>
</body>
</html>`;
  }
}
