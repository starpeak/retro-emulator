import * as path from 'path';
import { t } from '../l10n';
import { configurationsOf, MANIFEST, readManifest, resolveProgram, saveManifest } from '../manifest';
import * as vscode from 'vscode';
import type { DebugEvent, DebugRequest } from '../debug/protocol';
import { hasSprites } from '../debug/sprites';
import { computerFor, machineName, MACHINES, type Computer, type Emulation } from '../core/libretro/machines';
import { ownFiles } from '../customRoms';
import { chooseForComputer, chooseForProgram, withRomsOfSetting } from './ownRoms';
import { missingMessage, romFolder, romsFor } from '../roms';
import { coreFolders, coresFor, missingPack } from '../packs';
import { installPack } from '../packsCommand';
import { changeRoms, installAtariRoms, installRoms } from '../romsCommand';
import type { LiveInfo, LiveRequest, LiveState } from '../live/protocol';
import { chooseKickstarts, describeKickstart, kickstartFor, setFolder } from './kickstart';
import type { HostMessage, WebviewMessage, WebviewState } from './messages';

/** ROMs for the core. undefined: it cannot start without them; the Amiga always can. */
function systemFor(computer: Computer): Record<string, Uint8Array> | undefined {
  const installed = computer.machine !== 'amiga' ? romsFor(computer.machine) : computer.roms?.kickstart ? {} : kickstartFor(computer) ?? {};
  return installed && { ...installed, ...ownFiles(computer) };
}
const kickstartInfo = (computer: Computer, system: Record<string, Uint8Array>) => computer.roms?.kickstart ? { ...describeKickstart(undefined), name: path.basename(computer.roms.kickstart) } : describeKickstart(computer.machine === 'amiga' && Object.keys(system).length ? system : undefined);

/** Emulator tab. The core runs in the webview (ADR-EMU-0006), this only controls it. */
export class EmulatorPanel {
  static readonly viewType = 'retroEmulator';
  private static current: EmulatorPanel | undefined;
  private ready = false;
  private pending: HostMessage[] = [];
  private readonly calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private nextCall = 1;
  /** What a page that began again has to start, until it says that it does. */
  private unseen: { start: HostMessage; timer: NodeJS.Timeout } | undefined;
  /** How long it may take for that. */
  static patience = 5000;
  private left = 3;
  private readonly debugEvents = new vscode.EventEmitter<DebugEvent>();
  readonly onDebugEvent = this.debugEvents.event;
  private readonly loaded = new vscode.EventEmitter<void>();
  /** A program was started. */
  readonly onDidLoad = this.loaded.event;
  private readonly disposed = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposed.event;
  /** Folder of a program -> variant of its retro.json that was chosen last. */
  private static readonly choices = new Map<string, string>();
  private static readonly configured = new vscode.EventEmitter<string>();
  /** Another variant was chosen in the tab; the file is to be started again. */
  static readonly onDidConfigure = EmulatorPanel.configured.event;
  /** Program -> settings from the tab that are not in the retro.json, and what was there when they were made. */
  private static readonly trials = new Map<string, { emulation: Emulation; instead: string }>();
  private file: string | undefined;
  private configuration: string | undefined;
  /** Sessions of the debugger of VS Code in this tab. */
  readonly sessions = new Set<object>();
  get debugging(): boolean { return this.sessions.size > 0; }
  /** what runs, if there is no program */
  private computer: Computer | undefined;
  /** the one for the program */
  private running: Computer | undefined;

  static show(extensionUri: vscode.Uri, preserveFocus = false): EmulatorPanel {
    if (EmulatorPanel.current) {
      EmulatorPanel.current.panel.reveal(undefined, preserveFocus);
      return EmulatorPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      EmulatorPanel.viewType,
      'Retro Emulator',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus },
      { ...EmulatorPanel.webviewOptions(extensionUri), retainContextWhenHidden: true }
    );
    EmulatorPanel.current = new EmulatorPanel(panel, extensionUri);
    return EmulatorPanel.current;
  }

  /** Refills the tab that VS Code restored empty after a window reload. */
  static async restore(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, state: WebviewState | undefined): Promise<void> {
    if (EmulatorPanel.current) { // there is only one emulator tab
      panel.dispose();
      return;
    }
    panel.webview.options = EmulatorPanel.webviewOptions(extensionUri);
    const restored = new EmulatorPanel(panel, extensionUri);
    EmulatorPanel.current = restored;
    if (!state?.file) {
      restored.boot(state?.computer ?? { machine: 'c64' }, true);
      return;
    }
    try {
      const file = vscode.Uri.parse(state.file, true);
      if (state.emulation && file.scheme === 'file') EmulatorPanel.try(file.fsPath, state.emulation, state.configuration);
      await restored.load(file, { restore: true, configuration: state.configuration });
    } catch {
      restored.boot({ machine: 'c64' });
      void vscode.window.showWarningMessage(t('Retro Emulator: {0} can no longer be read, the emulator starts without a program.', state.file));
    }
  }

  private static webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
    return {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(extensionUri, 'media'),
        vscode.Uri.joinPath(extensionUri, 'out', 'webview'),
        ...coreFolders().map((f) => vscode.Uri.file(f)),
      ],
    };
  }

  /** The variant chosen last for the programs in the folder of this file; undefined: the first one. */
  static choiceFor(file: string): string | undefined {
    const choice = EmulatorPanel.choices.get(path.dirname(file));
    return choice !== undefined && configurationsOf(path.dirname(file)).includes(choice) ? choice : undefined;
  }

  /** Other settings for a program until it gets new ones, in the tab or in its retro.json. */
  private static try(file: string, emulation: Emulation, configuration = EmulatorPanel.choiceFor(file)): void {
    EmulatorPanel.trials.set(file, { emulation, instead: EmulatorPanel.savedFor(file, configuration) });
  }

  private static savedFor(file: string, configuration?: string): string {
    const { program: _p, symbols: _s, build: _b, configurations: _c, ...rest } = resolveProgram(file, configuration).manifest ?? { configurations: [] };
    return JSON.stringify(rest);
  }

  static get active(): EmulatorPanel | undefined {
    return EmulatorPanel.current;
  }

  private constructor(private readonly panel: vscode.WebviewPanel, private readonly extensionUri: vscode.Uri) {
    panel.webview.html = this.html(extensionUri);
    panel.webview.onDidReceiveMessage((msg: WebviewMessage) => {
      switch (msg.type) {
        case 'ready':
          this.ready = true;
          this.flush();
          if (!this.file && !this.computer) this.startComputer({ machine: 'c64' }, false); // nobody has asked for anything yet
          break;
        case 'received':
          this.left = 3;
          this.seen();
          break;
        case 'error':
          void vscode.window.showErrorMessage(`Retro Emulator: ${msg.message}`);
          break;
        case 'toggleFullscreen':
          void this.toggleFullscreen();
          break;
        case 'fullscreenSize':
          void this.onFullscreenSize(msg.fills);
          break;
        case 'configure':
          this.configure(msg.name);
          break;
        case 'emulate':
          void this.report(this.emulate(msg.emulation, msg.save));
          break;
        case 'installPack':
          void this.report(this.installPack());
          break;
        case 'installRoms':
          void this.report(this.installRoms());
          break;
        case 'installAtariRoms':
          void this.report(installAtariRoms().then((changed) => { if (changed) this.restart(); }));
          break;
        case 'installCommodoreRoms':
          void this.report(changeRoms().then((changed) => { if (changed) this.restart(); }));
          break;
        case 'ownRoms':
          void this.report(this.ownRoms());
          break;
        case 'kickstarts':
          void this.report(this.changeKickstarts(msg.use));
          break;
        case 'open':
          if (msg.what === 'settings') void vscode.commands.executeCommand('workbench.action.openSettings', 'retroEmulator');
          else if (this.file) void vscode.window.showTextDocument(vscode.Uri.file(path.join(path.dirname(this.file), MANIFEST)), { viewColumn: vscode.ViewColumn.One });
          break;
        case 'debugEvent':
          this.debugEvents.fire(msg.event);
          break;
        case 'debugResult': {
          const call = this.calls.get(msg.id);
          this.calls.delete(msg.id);
          if (msg.error === undefined) call?.resolve(msg.result); else call?.reject(new Error(msg.error));
          break;
        }
      }
    });
    panel.onDidDispose(() => {
      if (this.fullscreen !== 'off') void vscode.commands.executeCommand('workbench.action.toggleZenMode');
      if (EmulatorPanel.current === this) EmulatorPanel.current = undefined;
      for (const c of this.calls.values()) c.reject(new Error(t('The emulator tab is closed.')));
      this.calls.clear();
      this.seen();
      this.disposed.fire();
      for (const e of [this.debugEvents, this.loaded, this.disposed]) e.dispose();
    });
  }

  private fullscreen: 'off' | 'starting' | 'on' = 'off';
  private maximized = false;

  /**
   * Webviews of extensions may not use the browser's fullscreen mode. Hence zen mode and a maximized
   * editor group; the webview hides the tab's own toolbar.
   */
  async toggleFullscreen(): Promise<void> {
    const run = (command: string) => vscode.commands.executeCommand(command);
    if (this.fullscreen !== 'off') {
      this.fullscreen = 'off';
      this.post({ type: 'fullscreen', on: false });
      await run('workbench.action.toggleZenMode');
      await this.restoreGroups();
      return;
    }
    this.panel.reveal(undefined, false);
    this.fullscreen = 'starting';
    await run('workbench.action.toggleZenMode');
    if (vscode.window.tabGroups.all.length > 1) {
      await run('workbench.action.toggleMaximizeEditorGroup');
      this.maximized = true;
    }
    this.post({ type: 'fullscreen', on: true });
  }

  private async onFullscreenSize(fills: boolean): Promise<void> {
    if (this.fullscreen === 'starting') {
      this.fullscreen = 'on';
      // Depending on the settings, zen mode centres the editor with wide margins.
      if (!fills) await vscode.commands.executeCommand('workbench.action.toggleCenteredLayout');
    } else if (this.fullscreen === 'on' && !fills) {
      // Zen mode was left from outside (Esc Esc, menu): just clean up.
      this.fullscreen = 'off';
      this.post({ type: 'fullscreen', on: false });
      await this.restoreGroups();
    }
  }

  private async restoreGroups(): Promise<void> {
    if (!this.maximized) return;
    this.maximized = false;
    await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
  }

  /** Reads a program from disk, or the one that a retro.json names, and starts it. */
  async load(file: vscode.Uri, { restore = false, configuration }: { restore?: boolean; configuration?: string } = {}): Promise<void> {
    const local = file.scheme === 'file';
    const found = local ? resolveProgram(file.fsPath, configuration ?? EmulatorPanel.choiceFor(file.fsPath)) : undefined;
    if (found && found.program !== file.fsPath) file = vscode.Uri.file(found.program);
    const { program: _p, symbols: _s, build: _b, configuration: chosen, configurations = [], ...saved } = found?.manifest ?? {};
    this.file = local ? file.fsPath : undefined;
    this.configuration = chosen;
    this.computer = undefined;
    const trial = this.file === undefined ? undefined : EmulatorPanel.trials.get(this.file);
    const unsaved = trial !== undefined && trial.instead === EmulatorPanel.savedFor(this.file!, chosen);
    if (trial && !unsaved) EmulatorPanel.trials.delete(this.file!); // the retro.json is newer
    const emulation = unsaved ? trial.emulation : saved;
    if (chosen !== undefined) EmulatorPanel.choices.set(path.dirname(file.fsPath), chosen);
    // readFile returns a Buffer, which postMessage transfers as a JSON object instead of bytes.
    const data = new Uint8Array(await vscode.workspace.fs.readFile(file));
    const name = path.basename(file.path);
    const computer = computerFor(name, data, emulation);
    this.running = computer;
    this.tellMachine(computer);
    if (!coresFor(computer.machine) && (restore || !await installPack(computer.machine))) {
      this.post({ type: 'missing', name: machineName(computer), pack: missingPack(computer.machine) });
      if (restore) return;
      throw new Error(missingPack(computer.machine));
    }
    const cores = this.coresUri(computer);
    let system = systemFor(computer);
    if (!system && !restore && await installRoms(computer.machine)) system = systemFor(computer);
    if (!system) {
      this.post({ type: 'missing', name: machineName(computer) });
      if (restore) return;
      throw new Error(missingMessage(computer.machine));
    }
    this.post({ type: 'load', cores, name, file: file.toString(), data, emulation, configuration: chosen, configurations, system, kickstart: kickstartInfo(computer, system), unsaved, manifest: found?.manifest !== undefined, restore });
    this.loaded.fire();
  }

  /** Starts a computer without a program. */
  boot(computer: Computer, restore = false): void {
    this.startComputer(computer, restore);
    this.loaded.fire();
  }

  /** For the buttons that only some computers have. */
  private tellMachine({ machine }: Computer): void {
    void vscode.commands.executeCommand('setContext', 'retroEmulator.amiga', machine === 'amiga');
    void vscode.commands.executeCommand('setContext', 'retroEmulator.atari', MACHINES[machine].chips.includes('antic'));
    void vscode.commands.executeCommand('setContext', 'retroEmulator.hasSprites', hasSprites(MACHINES[machine].chips));
  }

  /** Its ROMs always come from the setting, also after a reload of the window. */
  private startComputer({ roms: _, ...computer }: Computer, restore: boolean): void {
    this.file = this.configuration = undefined;
    this.computer = computer;
    this.tellMachine(computer);
    if (!coresFor(computer.machine)) {
      this.post({ type: 'missing', name: machineName(computer), pack: missingPack(computer.machine) });
      return;
    }
    const cores = this.coresUri(computer);
    let own = withRomsOfSetting(computer);
    let system: Record<string, Uint8Array> | undefined;
    try {
      system = systemFor(own);
    } catch (e) { // as with the folder of the Kickstart ROMs: worth a warning, but the computer can still start
      void vscode.window.showWarningMessage(t('Retro Emulator: {0} The {1} starts with the original ROMs.', (e as Error).message, machineName(computer)));
      system = systemFor(own = computer);
    }
    this.post(system ? { type: 'boot', cores, computer: own, system, kickstart: kickstartInfo(own, system), restore } : { type: 'missing', name: machineName(computer) });
  }

  /** Where the tab finds the core. An extension that was installed only now is new to it: the page begins again and reports ready. */
  private coresUri({ machine }: Computer): string {
    const folder = vscode.Uri.file(coresFor(machine)!);
    const { webview } = this.panel;
    if (!webview.options.localResourceRoots?.some((r) => r.fsPath === folder.fsPath)) {
      this.ready = false;
      this.left = 3;
      webview.options = EmulatorPanel.webviewOptions(this.extensionUri);
    }
    return `${webview.asWebviewUri(folder)}/`;
  }

  private async installPack(): Promise<void> {
    if (this.computer && await installPack(this.computer.machine, true)) this.restart();
  }

  /** From the tab, which cannot start its computer. */
  private async installRoms(): Promise<void> {
    if (await installRoms(this.computer?.machine)) this.restart();
  }

  private async report(action: Promise<void>): Promise<void> {
    try { await action; } catch (e) { void vscode.window.showErrorMessage(`Retro Emulator: ${(e as Error).message}`); }
  }

  /** Settings from the tab: only for now, or for good in the retro.json. */
  private async emulate(emulation: Computer, save?: 'here' | 'as'): Promise<void> {
    const { file } = this;
    if (!file) { this.boot(emulation); return; }
    const folder = path.dirname(file);
    const from = EmulatorPanel.choiceFor(file) ?? configurationsOf(folder)[0];
    if (!save) {
      EmulatorPanel.try(file, emulation);
    } else {
      const name = save === 'here' ? from : (await vscode.window.showInputBox({
        title: t('New configuration in the retro.json'), prompt: t('A name such as "AGA" or "NTSC". The tab offers all configurations, and tests run in every one.'),
        validateInput: (v) => (!v.trim() ? t('A name is needed.') : configurationsOf(folder).includes(v.trim()) ? t('This name already exists.') : undefined),
      }))?.trim();
      if (save === 'as' && !name) return;
      const manifest = saveManifest(folder, emulation, { configuration: name, from, program: path.basename(file) });
      EmulatorPanel.trials.delete(file);
      if (name) EmulatorPanel.choices.set(folder, name);
      vscode.window.setStatusBarMessage(t('Saved in {0}', vscode.workspace.asRelativePath(manifest)), 5000);
    }
    this.again(file);
  }

  private async changeKickstarts(use: 'folder' | 'aros'): Promise<void> {
    if (use === 'aros') await setFolder(undefined);
    else if (!(await chooseKickstarts())) return;
    this.restart();
  }

  private async ownRoms(): Promise<void> {
    const { file, running, computer } = this;
    if (computer) { if (await chooseForComputer(computer)) this.restart(); return; }
    if (file && running && await chooseForProgram(file, running, EmulatorPanel.choiceFor(file) ?? configurationsOf(path.dirname(file))[0])) this.again(file);
  }

  private restart(): void {
    if (this.file) this.again(this.file);
    else if (this.computer) this.boot(this.computer);
  }

  /** Starts the program again in the same way, with or without debugger. own: the program of the manifest before the change. */
  private again(file: string, own = readManifest(path.dirname(file), EmulatorPanel.choiceFor(file))?.program): void {
    EmulatorPanel.configured.fire(own && path.relative(own, file) === '' ? path.join(path.dirname(file), MANIFEST) : file);
  }

  /** The same program in another variant; the variants can also name different programs. */
  private configure(name: string): void {
    const { file } = this;
    if (!file) return;
    const folder = path.dirname(file);
    try {
      const own = readManifest(folder, EmulatorPanel.choiceFor(file))?.program;
      EmulatorPanel.trials.delete(file);
      EmulatorPanel.choices.set(folder, name);
      this.again(file, own);
    } catch (e) {
      void vscode.window.showErrorMessage(`Retro Emulator: ${(e as Error).message}`);
    }
  }

  /** Request to the DebugController in the webview. */
  debug(request: DebugRequest): Promise<unknown> {
    return this.call((id) => ({ type: 'debug', id, request }));
  }

  /** Request of the MCP server. */
  live(request: LiveRequest): Promise<unknown> {
    return this.call((id) => ({ type: 'live', id, request }));
  }

  async info(): Promise<LiveInfo> {
    return { ...(await this.live({ op: 'info' })) as LiveState, file: this.file, configuration: this.configuration, debugging: this.debugging };
  }

  private call(message: (id: number) => HostMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextCall++;
      this.calls.set(id, { resolve, reject });
      this.post(message(id));
    });
  }

  /**
   * To a page that is there again. VS Code can lose one that begins again, with all its messages, or load it twice. So it has to confirm
   * what it starts; otherwise it begins once more.
   */
  private flush(): void {
    const messages = this.pending.splice(0);
    const isStart = (m: HostMessage) => m.type === 'load' || m.type === 'boot';
    const start = messages.filter(isStart).at(-1) ?? this.unseen?.start;
    this.seen();
    if (start && !messages.includes(start)) messages.unshift(start);
    for (const m of messages) void this.panel.webview.postMessage(m);
    if (!start) return;
    const timer = setTimeout(() => {
      if (this.left-- <= 0) { this.seen(); return; }
      this.ready = false;
      this.panel.webview.html = this.html(this.extensionUri);
    }, EmulatorPanel.patience);
    timer.unref();
    this.unseen = { start, timer };
  }

  private seen(): void {
    clearTimeout(this.unseen?.timer);
    this.unseen = undefined;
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
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
    ].join('; ');
    const text = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const button = (id: string, icon: string, label: string) =>
      `<button id="${id}" title="${text(label)}" aria-label="${text(label)}"><i class="codicon codicon-${icon}"></i></button>`;
    return `<!DOCTYPE html>
<html lang="${text(vscode.env?.language ?? 'en')}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>Retro Emulator</title>
<link rel="stylesheet" href="${uri('out', 'webview', 'codicon.css')}">
<style>
  html, body { height: 100%; margin: 0; }
  /* Otherwise VS Code gives the body a margin of 20px on both sides. */
  body { padding: 0; display: flex; flex-direction: column; background: var(--vscode-editor-background); overflow: hidden; }
  #app { position: relative; flex: 1; min-height: 0; container-type: size; }
  #loading, #missing { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 16px; font: 13px var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background, Canvas); text-align: center; }
  #loading[hidden], #missing[hidden] { display: none; }
  #missing button { margin-top: 8px; padding: 4px 12px; font: inherit; border: none; border-radius: 2px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  #missing button:hover { background: var(--vscode-button-hoverBackground); }
  #missing button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
  #loadingName { font-size: 1.3em; overflow-wrap: anywhere; }
  #loadingComputer { color: var(--vscode-descriptionForeground); }
  #progress { width: min(260px, 80%); height: 4px; margin-top: 8px; border-radius: 2px; overflow: hidden; background: var(--vscode-widget-border, rgba(128, 128, 128, .3)); }
  #progress div { height: 100%; width: 0; background: var(--vscode-progressBar-background, #0e70c0); }
  #screens { display: flex; width: 100%; height: 100%; gap: 6px; }
  #screens canvas { flex: 1 1 0; min-width: 0; min-height: 0; width: 100%; height: 100%; object-fit: contain; image-rendering: pixelated; outline: none; }
  #screens canvas[hidden] { display: none; }
  /* Pixels that are not square: --ratio is width by height of the whole picture. */
  #screens canvas.shaped { flex: none; margin: auto; object-fit: fill; width: min(100cqw, 100cqh * var(--ratio)); height: min(100cqh, 100cqw / var(--ratio)); }
  /* Two pictures: next to each other with the same size, or one above the other where that makes them larger. */
  #screens #screen:has(+ #screen2:not([hidden])) { object-position: right; }
  #screens #screen2 { object-position: left; }
  @container (max-aspect-ratio: 3/2) {
    #screens { flex-direction: column; }
    #screens #screen:has(+ #screen2:not([hidden])) { object-position: bottom; }
    #screens #screen2 { object-position: top; }
  }
  #bar {
    display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 4px 8px;
    font: 12px var(--vscode-font-family); color: var(--vscode-foreground);
    border-top: 1px solid var(--vscode-panel-border, transparent);
  }
  #app:focus-within + #bar { border-top-color: var(--vscode-focusBorder); }
  #bar button, #bar label, #drive { display: inline-flex; align-items: center; height: 22px; color: var(--vscode-icon-foreground); }
  #bar button { justify-content: center; width: 22px; padding: 0; border: none; border-radius: 5px; background: none; cursor: pointer; }
  #bar button:hover { background: var(--vscode-toolbar-hoverBackground); }
  #bar button:active { background: var(--vscode-toolbar-activeBackground); }
  #bar label { gap: 4px; }
  #bar [hidden] { display: none; }
  #bar select {
    font: inherit; height: 22px; padding: 0 2px; border-radius: 2px; cursor: pointer;
    color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border, transparent);
  }
  #bar button:focus-visible, #bar select:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  #settings { max-height: 60%; overflow: auto; padding: 8px 12px; font: 13px var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); border-top: 1px solid var(--vscode-panel-border, transparent); }
  #settings[hidden], #settings [hidden] { display: none !important; }
  #settings .fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px 12px; }
  #settings label { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  #settings label span { color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #settings select { font: inherit; height: 26px; min-width: 0; padding: 0 4px; border-radius: 2px; color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border, transparent); }
  #settings select.changed { border-color: var(--vscode-focusBorder); }
  #settings .row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 10px; }
  #settings .row span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  #settings .note { color: var(--vscode-descriptionForeground); }
  #settings button { font: inherit; min-height: 26px; padding: 0 10px; border: none; border-radius: 2px; cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  #settings button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  #settings button[type=submit] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  #settings button[type=submit]:hover { background: var(--vscode-button-hoverBackground); }
  #settings button.link { padding: 0; background: none; color: var(--vscode-textLink-foreground); }
  #settings button:focus-visible, #settings select:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  body.fullscreen #settings { position: absolute; left: 0; right: 0; bottom: 32px; z-index: 1; }
  /* Fullscreen: picture only; the toolbar appears on mouse movement. */
  body.fullscreen { background: #000; }
  body.fullscreen #bar { position: absolute; left: 0; right: 0; bottom: 0; background: var(--vscode-editor-background); transition: opacity .2s; }
  body.fullscreen.idle { cursor: none; }
  body.fullscreen.idle #bar:not(:focus-within) { opacity: 0; pointer-events: none; }
  #drive { gap: 3px; }
  .led { width: 10px; height: 5px; border-radius: 1px; background: #500; }
  .on .led { background: #f33; box-shadow: 0 0 5px #f33; }
  #status { flex: 1; min-width: 0; text-align: right; color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
</head>
<body>
<div id="app" data-sound="${vscode.workspace.getConfiguration('retroEmulator').get<boolean>('sound', true)}" data-l10n="${text(JSON.stringify(vscode.l10n?.bundle ?? {}))}" data-worklet="${uri('out', 'webview', 'audio-worklet.js')}"><div id="screens"><canvas id="screen" tabindex="0"></canvas><canvas id="screen2" hidden></canvas></div>
  <div id="missing" hidden><div id="missingText" role="status"></div><button id="installRoms">${text(t('Install ROMs …'))}</button></div>
  <div id="loading" hidden><div id="loadingName" role="status"></div><div id="loadingComputer"></div><div id="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-label="${text(t('Loading the program'))}"><div></div></div></div></div>
<form id="settings" aria-label="${text(t('Settings'))}" hidden>
  <div class="fields" id="fields"></div>
  <div class="row" id="kickstart"><span id="rom"></span>
    <button type="button" id="romFolder">${text(t('Choose folder with ROMs …'))}</button>
    <button type="button" id="romNone">${text(t('Use AROS'))}</button></div>
  <div class="row" id="atariRoms" hidden><span id="atariRomNames"></span>
    <button type="button" id="installAtariRoms">${text(t('Atari ROMs …'))}</button></div>
  <div class="row" id="commodoreRoms" hidden><span>${text(t('Original ROMs by Commodore'))}</span>
    <button type="button" id="installCommodoreRoms" title="${text(romFolder())}">${text(t('Commodore ROMs …'))}</button></div>
  <div class="row" id="ownRoms" hidden><span id="ownRomNames"></span>
    <button type="button" id="chooseOwnRom" title="${text(t('Another kernal, character set, drive ROM … With a program it is written into its retro.json, otherwise into the settings of the extension.'))}">${text(t('Own ROMs …'))}</button></div>
  <div class="row">
    <button type="submit" title="${text(t('Starts the computer again with these settings, without writing them down.'))}">${text(t('Start'))}</button>
    <button type="button" id="save">${text(t('Save in retro.json'))}</button>
    <button type="button" id="saveAs">${text(t('Save as new configuration …'))}</button>
    <span class="note" id="unsaved" hidden>${text(t('These settings are not in the retro.json.'))}</span>
    <button type="button" class="link" id="openManifest">${text(t('Open retro.json'))}</button>
    <button type="button" class="link" id="openSettings">${text(t('All settings of the extension'))}</button>
  </div>
</form>
<div id="bar" role="toolbar" aria-label="Emulator">
  ${button('pause', 'debug-pause', t('Pause'))}
  ${button('reset', 'debug-restart', t('Reset'))}
  ${button('sound', 'mute', t('Turn sound on'))}
  <label title="${text(t('Speed'))}"><i class="codicon codicon-dashboard"></i><select id="speed" aria-label="${text(t('Speed'))}">
    <option value="0.5">50 %</option><option value="1" selected>100 %</option><option value="2">200 %</option><option value="0">${text(t('Maximum'))}</option>
  </select></label>
  <label id="configurationLabel" title="${text(t('Configuration from retro.json. Another one starts the program again.'))}" hidden><i class="codicon codicon-settings"></i><select id="configuration" aria-label="${text(t('Configuration'))}"></select></label>
  <label id="joystickLabel" title="${text(t('What the cursor keys control. Alt/Option is fire. Gamepads always work.'))}"><i class="codicon codicon-game"></i><select id="joystick" aria-label="${text(t('Cursor keys'))}">
    <option value="0">${text(t('Cursor'))}</option><option value="2">Joystick 2</option><option value="1">Joystick 1</option>
  </select></label>
  <label id="columnsLabel" title="${text(t('Picture of the C128: both video chips run all the time.'))}" hidden><i class="codicon codicon-vm"></i><select id="columns" aria-label="${text(t('Picture'))}">
    <option value="40">${text(t('40 columns (VIC-II)'))}</option><option value="80">${text(t('80 columns (VDC)'))}</option><option value="both">${text(t('Both pictures'))}</option>
  </select></label>
  <span id="drive" role="img" title="${text(t('Drive idle'))}" aria-label="${text(t('Drive idle'))}"><i class="codicon codicon-save"></i><i class="led"></i></span>
  <span id="status">${text(t('Loading core …'))}</span>
  ${button('settingsButton', 'settings-gear', t('Settings: computer, memory, ROMs'))}
  ${button('fullscreen', 'screen-full', t('Fullscreen'))}
</div>
<script nonce="${nonce}" src="${uri('out', 'webview', 'main.js')}"></script>
</body>
</html>`;
  }
}
