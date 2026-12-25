// Registers the debug adapter with VS Code: type "c64", F5 with and without launch.json.
import { t } from '../l10n';
import * as fs from 'fs';
import { programFor as builtProgram } from '../manifest';
import * as vscode from 'vscode';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { registerEditorSupport } from './editor';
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

/** When the computer stops without source (KERNAL, foreign program), VS Code itself shows nothing. */
function showDisassembly(): void {
  if (vscode.window.tabGroups.all.some((g) => g.activeTab?.label === 'Disassembly')) return;
  // Wait a moment: the command needs the selected stack frame.
  setTimeout(() => void vscode.commands.executeCommand('debug.action.openDisassemblyView').then(undefined, () => {}), 200);
}

/** The built program for a source file. */
function programFor(file: vscode.Uri | undefined): string | undefined {
  return file?.scheme === 'file' ? builtProgram(file.fsPath) : undefined;
}

/** The text editor used last: activeTextEditor is empty while the emulator tab has the focus. */
let lastFile: vscode.Uri | undefined;
const openFile = () => vscode.window.activeTextEditor?.document.uri ?? lastFile;

async function pickProgram(): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({ canSelectMany: false, title: t('Debug program'), filters: { [t('Commodore programs')]: ['prg', 'd64', 'crt'] } });
  return picked?.[0].fsPath;
}

/** Without a configuration of our own: stop at the start if there is no other breakpoint. */
const noBreakpoints = () => !vscode.debug.breakpoints.some((b) => b.enabled);

/** Source changed without a new build: lines and program no longer match. */
function warnIfStale(program: string): void {
  const source = vscode.window.activeTextEditor?.document;
  if (!source || source.uri.scheme !== 'file' || programFor(source.uri) !== program || source.uri.fsPath === program) return;
  if (source.isDirty || fs.statSync(source.uri.fsPath).mtimeMs > fs.statSync(program).mtimeMs) {
    void vscode.window.showWarningMessage(t('Retro Emulator: {0} is newer than the built program. Please assemble again, otherwise the lines will not match.', vscode.workspace.asRelativePath(source.uri)));
  }
}

export function registerDebugger(context: vscode.ExtensionContext): void {
  // Not activeDebugSession: that may still name a session for a moment after its end, and the next start would be refused.
  const running = new Set<string>();
  lastFile = (vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0])?.document.uri;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((e) => { if (e) lastFile = e.document.uri; }),
    vscode.debug.onDidStartDebugSession((s) => { if (s.type === TYPE) running.add(s.id); }),
    vscode.debug.onDidTerminateDebugSession((s) => { running.delete(s.id); }),
    ...registerEditorSupport(TYPE),
    vscode.debug.registerDebugAdapterDescriptorFactory(TYPE, {
      createDebugAdapterDescriptor: () => new vscode.DebugAdapterInlineImplementation(new InlineAdapter(context.extensionUri)),
    }),
    vscode.debug.registerDebugConfigurationProvider(TYPE, {
      resolveDebugConfiguration(_folder, config) {
        // F5 without launch.json passes an empty configuration.
        if (!config.type) Object.assign(config, { type: TYPE, request: 'launch', name: 'Retro Emulator' });
        return config;
      },
      async resolveDebugConfigurationWithSubstitutedVariables(_folder, config) {
        if (running.size) {
          void vscode.window.showWarningMessage(t('Retro Emulator: a debug session is already running.'));
          return undefined;
        }
        if (config.test) return config; // from the test explorer
        if (config.request === 'launch' && !config.program) {
          config.program = programFor(openFile()) ?? await pickProgram();
          if (!config.program) return undefined;
          config.stopOnEntry ??= noBreakpoints();
        }
        if (config.request === 'launch') warnIfStale(config.program);
        return config;
      },
    }),
    vscode.commands.registerCommand('retroEmulator.debug', async (file?: vscode.Uri) => {
      const program = programFor(file instanceof vscode.Uri ? file : openFile()) ?? await pickProgram();
      if (program) await vscode.debug.startDebugging(undefined, { type: TYPE, request: 'launch', name: 'Retro Emulator', program, stopOnEntry: noBreakpoints() });
    })
  );
}
