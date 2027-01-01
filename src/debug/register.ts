// Registers the debug adapter with VS Code: type "c64", F5 with and without launch.json.
import { t } from '../l10n';
import * as fs from 'fs';
import { ensureBuilt } from '../buildCommand';
import { computerFor, machineName, MACHINES } from '../core/libretro/machines';
import { programFor as builtProgram, resolveProgram } from '../manifest';
import * as path from 'path';
import * as vscode from 'vscode';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { registerEditorSupport } from './editor';
import { listedAt } from './chipViews';
import { DebugSession } from './DebugSession';
import { PanelTarget } from './PanelTarget';

const TYPE = 'c64';

class InlineAdapter implements vscode.DebugAdapter {
  private readonly output = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
  readonly onDidSendMessage = this.output.event;
  private readonly target: PanelTarget;
  private readonly session: DebugSession;
  private disassembly: NodeJS.Timeout | undefined;

  constructor(extensionUri: vscode.Uri) {
    this.target = new PanelTarget(EmulatorPanel.show(extensionUri, true));
    this.session = new DebugSession(
      this.target,
      (m) => this.output.fire(m),
      async (file) => vscode.workspace.fs.readFile(vscode.Uri.file(file)),
      () => this.showDisassembly(),
      listedAt
    );
  }

  handleMessage(message: vscode.DebugProtocolMessage): void {
    void this.session.handle(message as Parameters<DebugSession['handle']>[0]);
  }

  /** When the computer stops without source (KERNAL, foreign program), VS Code itself shows nothing. */
  private showDisassembly(): void {
    if (vscode.window.tabGroups.all.some((g) => g.activeTab?.label === 'Disassembly')) return;
    // Wait a moment: the command needs the selected stack frame. Not beyond the session, or it covers the source of the next one.
    clearTimeout(this.disassembly);
    this.disassembly = setTimeout(() => void vscode.commands.executeCommand('debug.action.openDisassemblyView').then(undefined, () => {}), 200);
  }

  dispose(): void {
    clearTimeout(this.disassembly);
    void this.target.request({ op: 'detach' }).catch(() => {});
    this.target.dispose();
    this.output.dispose();
  }
}

/** The built program for a source file. */
function programFor(file: vscode.Uri | undefined): string | undefined {
  return file?.scheme === 'file' ? builtProgram(file.fsPath, EmulatorPanel.choiceFor(file.fsPath)) : undefined;
}

/** The text editor used last: activeTextEditor is empty while the emulator tab has the focus. */
let lastFile: vscode.Uri | undefined;
const openFile = () => vscode.window.activeTextEditor?.document.uri ?? lastFile;

async function pickProgram(): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({ canSelectMany: false, title: t('Debug program'), filters: { [t('Programs')]: ['prg', 'd64', 'crt', 'adf', 'exe', 'xex', 'atr', 'a26', 'a52', 'a78', 'sav', 'sna', 'tap'], [t('All files')]: ['*'] } });
  return picked?.[0].fsPath;
}

/** Without a configuration of our own: stop at the start if there is no other breakpoint. */
const noBreakpoints = () => !vscode.debug.breakpoints.some((b) => b.enabled);

/** Source changed without a new build: lines and program no longer match. */
function warnIfStale(program: string): void {
  const source = vscode.window.activeTextEditor?.document;
  if (!source || source.uri.scheme !== 'file' || programFor(source.uri) !== program || source.uri.fsPath === program || resolveProgram(program).manifest?.build) return;
  if (source.isDirty || fs.statSync(source.uri.fsPath).mtimeMs > fs.statSync(program).mtimeMs) {
    void vscode.window.showWarningMessage(t('Retro Emulator: {0} is newer than the built program. Build it again, otherwise the lines will not match; with "build" in the retro.json that happens by itself.', vscode.workspace.asRelativePath(source.uri)));
  }
}

/** Computers without a debugger just run the program. Returns whether that is the case. */
async function runOnly(extensionUri: vscode.Uri, file: string, configuration?: string): Promise<boolean> {
  const { program, manifest } = resolveProgram(file, configuration);
  const { machine } = manifest ?? {};
  // Only a program that is there can tell; the debugger reports a missing one.
  const computer = computerFor(path.basename(program), machine || !fs.existsSync(program) ? undefined : fs.readFileSync(program), manifest);
  if (!MACHINES[computer.machine].noDebugger) return false;
  await EmulatorPanel.show(extensionUri).load(vscode.Uri.file(file), { configuration });
  vscode.window.setStatusBarMessage(t('There is no debugger for the {0} yet, the program just runs.', machineName(computer)), 5000);
  return true;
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
        if (config.request === 'launch') {
          config.configuration ??= EmulatorPanel.choiceFor(config.program);
          if (!await ensureBuilt(config.program, config.configuration)) return undefined;
          warnIfStale(config.program);
          if (await runOnly(context.extensionUri, config.program, config.configuration)) return undefined;
        }
        return config;
      },
    }),
    // Another variant of the retro.json: in the same way as before, with or without debugger.
    EmulatorPanel.onDidConfigure(async (program) => {
      try {
        const session = vscode.debug.activeDebugSession;
        if (!session || !running.has(session.id)) { if (await ensureBuilt(program, EmulatorPanel.choiceFor(program))) await EmulatorPanel.active?.load(vscode.Uri.file(program)); return; }
        const { configuration, workspaceFolder } = session;
        // stopDebugging may return before the end is reported, and until then a new session is refused.
        const ended = new Promise<void>((resolve) => {
          const sub = vscode.debug.onDidTerminateDebugSession((x) => { if (x.id === session.id) { sub.dispose(); resolve(); } });
        });
        await vscode.debug.stopDebugging(session);
        await ended;
        const { __sessionId: _id, configuration: _old, symbols: _symbols, ...rest } = configuration as vscode.DebugConfiguration;
        await vscode.debug.startDebugging(workspaceFolder, { ...rest, type: TYPE, request: 'launch', name: session.name, program } as vscode.DebugConfiguration);
      } catch (e) {
        void vscode.window.showErrorMessage(`Retro Emulator: ${(e as Error).message}`);
      }
    }),
    vscode.commands.registerCommand('retroEmulator.debug', async (file?: vscode.Uri) => {
      const program = programFor(file instanceof vscode.Uri ? file : openFile()) ?? await pickProgram();
      if (program) await vscode.debug.startDebugging(undefined, { type: TYPE, request: 'launch', name: 'Retro Emulator', program, stopOnEntry: noBreakpoints() });
    })
  );
}
