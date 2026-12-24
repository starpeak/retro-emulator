import * as path from 'path';
import * as vscode from 'vscode';
import { EmulatorPanel } from './panel/EmulatorPanel';

const C64_FILES = { 'C64 programs': ['prg', 'd64', 't64', 'tap', 'crt', 'p00'] };

export function activate(context: vscode.ExtensionContext): void {
  const uri = context.extensionUri;
  context.subscriptions.push(
    vscode.commands.registerCommand('retroEmulator.open', () => {
      EmulatorPanel.show(uri);
    }),
    vscode.commands.registerCommand('retroEmulator.run', async (file?: vscode.Uri) => {
      if (!(file instanceof vscode.Uri)) {
        const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: C64_FILES });
        if (!picked) return;
        file = picked[0];
      }
      const data = await vscode.workspace.fs.readFile(file);
      EmulatorPanel.show(uri).post({ type: 'load', name: path.basename(file.path), data });
    }),
    vscode.commands.registerCommand('retroEmulator.reset', () => {
      EmulatorPanel.active?.post({ type: 'reset' });
    })
  );
}

export function deactivate(): void {}
