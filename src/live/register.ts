// The emulator tab for the MCP server, as long as the setting allows it.
import * as vscode from 'vscode';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { serveTab, type LiveHost } from './server';

const SETTING = 'retroEmulator.mcpAccess';

export function registerLive(context: vscode.ExtensionContext): void {
  const tab = (): EmulatorPanel => {
    if (!EmulatorPanel.active) throw new Error('The emulator tab is closed. In VS Code, open it with the command "Retro Emulator: Open", or start a program with tab: true.');
    return EmulatorPanel.active;
  };
  let clients = false;
  let told: EmulatorPanel | undefined;
  /** The tab may be opened later than the connection. */
  const tell = () => {
    const panel = EmulatorPanel.active;
    if (!panel || panel === told) return;
    told = panel;
    panel.post({ type: 'connected', on: true });
    // Breakpoints of the model belong to the program that it knew.
    panel.onDidLoad(() => { if (clients && !panel.debugging) void panel.debug({ op: 'breakpoints', list: [], data: [], copper: [], entry: null }).catch(() => {}); });
  };
  const host: LiveHost = {
    info: async () => { const panel = tab(); tell(); return panel.info(); },
    async start({ program, configuration, computer }) {
      const panel = EmulatorPanel.show(context.extensionUri, true);
      tell();
      if (program) await panel.load(vscode.Uri.file(program), { configuration });
      else panel.boot(computer ?? { machine: 'c64' });
    },
    debug: async (r) => tab().debug(r),
    live: async (r) => tab().live(r),
    connected(on) {
      clients = on;
      if (on) return;
      const panel = EmulatorPanel.active;
      told = undefined;
      if (!panel) return;
      panel.post({ type: 'connected', on: false });
      if (!panel.debugging) void panel.debug({ op: 'detach' }).catch(() => {}); // the user goes on without its breakpoints
    },
  };

  let end: Promise<() => void> | undefined;
  const update = () => {
    const wanted = vscode.workspace.getConfiguration().get<boolean>(SETTING, true);
    if (wanted && !end) {
      end = serveTab(host, (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath));
      end.catch((e: Error) => console.warn('No access for the MCP server', e.message));
    } else if (!wanted) stop();
  };
  const stop = () => { void end?.then((f) => f(), () => {}); end = undefined; };
  update();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration(SETTING)) update(); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { stop(); update(); }),
    { dispose: stop }
  );
}
