import * as vscode from 'vscode';
import { EmulatorPanel } from './panel/EmulatorPanel';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('retroEmulator.open', () => EmulatorPanel.show())
  );
}

export function deactivate(): void {}
