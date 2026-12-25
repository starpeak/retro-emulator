import * as vscode from 'vscode';
import { registerDebugger } from './debug/register';
import { EmulatorPanel } from './panel/EmulatorPanel';
import { setBundle, t } from './l10n';
import { registerTests } from './test/explorer';
import type { WebviewState } from './panel/messages';

const C64_FILES = ['prg', 'd64', 't64', 'tap', 'crt', 'p00'];

export function activate(context: vscode.ExtensionContext): void {
  setBundle(vscode.l10n.bundle);
  const uri = context.extensionUri;
  registerDebugger(context);
  registerTests(context);
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(EmulatorPanel.viewType, {
      deserializeWebviewPanel: (panel, state: WebviewState | undefined) => EmulatorPanel.restore(panel, uri, state),
    }),
    vscode.commands.registerCommand('retroEmulator.open', () => {
      EmulatorPanel.show(uri);
    }),
    vscode.commands.registerCommand('retroEmulator.run', async (file?: vscode.Uri) => {
      if (!(file instanceof vscode.Uri)) {
        const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { [t('C64 programs')]: C64_FILES } });
        if (!picked) return;
        file = picked[0];
      }
      await EmulatorPanel.show(uri).load(file);
    }),
    vscode.commands.registerCommand('retroEmulator.fullscreen', () => EmulatorPanel.show(uri).toggleFullscreen()),
    vscode.commands.registerCommand('retroEmulator.reset', () => {
      EmulatorPanel.active?.post({ type: 'reset' });
    })
  );
}

export function deactivate(): void {}
