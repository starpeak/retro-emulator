// Adds the debug adapter to VS Code: type "c64", F5 with and without launch.json.
import * as fs from 'fs';
import * as vscode from 'vscode';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { DebugSession } from './DebugSession';
import { PanelTarget } from './PanelTarget';

const TYPE = 'c64';

class InlineAdapter implements vscode.DebugAdapter {
  private readonly output = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
  readonly onDidSendMessage = this.output.event;
  private readonly target: PanelTarget;
  private readonly session: DebugSession;

  constructor(extensionUri: vscode.Uri) {
    this.target = new PanelTarget(EmulatorPanel.show(extensionUri, true));
    this.session = new DebugSession(
      this.target,
      (m) => this.output.fire(m),
      async (file) => vscode.workspace.fs.readFile(vscode.Uri.file(file)),
      showDisassembly
    );
  }

  handleMessage(message: vscode.DebugProtocolMessage): void {
    void this.session.handle(message as Parameters<DebugSession['handle']>[0]);
  }

  dispose(): void {
    void this.target.request({ op: 'detach' }).catch(() => {});
    this.target.dispose();
    this.output.dispose();
  }
}

/** When the C64 stops without source (KERNAL, foreign program), VS Code itself shows nothing. */
function showDisassembly(): void {
  if (vscode.window.tabGroups.all.some((g) => g.activeTab?.label === 'Disassembly')) return;
  // Wait a moment: the command needs the selected stack frame.
  setTimeout(() => void vscode.commands.executeCommand('debug.action.openDisassemblyView').then(undefined, () => {}), 200);
}

/** The built program next to a source file. */
function programFor(file: vscode.Uri | undefined): string | undefined {
  if (file?.scheme !== 'file') return undefined;
  if (/\.(prg|d64|crt)$/i.test(file.fsPath)) return file.fsPath;
  const prg = file.fsPath.replace(/\.[^./\\]+$/, '.prg');
  return prg !== file.fsPath && fs.existsSync(prg) ? prg : undefined;
}

async function pickProgram(): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({ canSelectMany: false, title: 'Debug C64 program', filters: { 'C64 programs': ['prg', 'd64', 'crt'] } });
  return picked?.[0].fsPath;
}

export function registerDebugger(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory(TYPE, {
      createDebugAdapterDescriptor: () => new vscode.DebugAdapterInlineImplementation(new InlineAdapter(context.extensionUri)),
    }),
    vscode.debug.registerDebugConfigurationProvider(TYPE, {
      resolveDebugConfiguration(_folder, config) {
        // F5 without launch.json passes an empty configuration.
        if (!config.type) Object.assign(config, { type: TYPE, request: 'launch', name: 'C64' });
        return config;
      },
      async resolveDebugConfigurationWithSubstitutedVariables(_folder, config) {
        if (vscode.debug.activeDebugSession?.type === TYPE) {
          void vscode.window.showWarningMessage('Retro Emulator: a debug session is already running in the C64.');
          return undefined;
        }
        if (config.request === 'launch' && !config.program) {
          config.program = programFor(vscode.window.activeTextEditor?.document.uri) ?? await pickProgram();
          if (!config.program) return undefined;
        }
        return config;
      },
    }),
    vscode.commands.registerCommand('retroEmulator.debug', async (file?: vscode.Uri) => {
      const program = programFor(file instanceof vscode.Uri ? file : vscode.window.activeTextEditor?.document.uri) ?? await pickProgram();
      if (program) await vscode.debug.startDebugging(undefined, { type: TYPE, request: 'launch', name: 'C64', program, stopOnEntry: true });
    })
  );
}
