// Debug target in the emulator tab: requests go to the webview as messages.
import * as vscode from 'vscode';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import type { DebugEvent, DebugRequest, DebugTarget } from './protocol';

export class PanelTarget implements DebugTarget {
  private readonly subscriptions: vscode.Disposable[] = [];
  private loading = false;

  constructor(private readonly panel: EmulatorPanel) { panel.sessions.add(this); }

  request(req: DebugRequest): Promise<unknown> {
    return this.panel.debug(req);
  }

  async load(program: string, configuration?: string): Promise<void> {
    this.loading = true;
    try {
      await this.panel.load(vscode.Uri.file(program), { configuration });
    } finally {
      this.loading = false;
    }
  }

  onEvent(listener: (e: DebugEvent) => void): void {
    this.subscriptions.push(this.panel.onDebugEvent(listener));
  }

  onEnd(listener: () => void): void {
    this.subscriptions.push(
      this.panel.onDidDispose(listener),
      this.panel.onDidLoad(() => { if (!this.loading) listener(); })
    );
  }

  dispose(): void {
    this.panel.sessions.delete(this); // VS Code may dispose twice
    for (const s of this.subscriptions.splice(0)) s.dispose();
  }
}
