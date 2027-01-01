// Settings in the emulator tab: what can be chosen for a computer, writing the retro.json, starting without saving, Kickstart folder.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 're-settings-')));
const at = (...f) => path.join(root, ...f);
class Uri {
  constructor(p) { this.path = this.fsPath = p; this.scheme = 'file'; }
  toString() { return `file://${this.path}`; }
  static file(f) { return new Uri(f); }
  static from({ path }) { return new Uri(path); }
  static parse(s) { return new Uri(s.replace(/^file:\/\//, '')); }
  static joinPath(b, ...p) { return new Uri([b.path, ...p].join('/')); }
}
const settings = {};
const said = { input: undefined, folder: undefined, warnings: [], infos: [], errors: [] };
const base = require('./fake-vscode.cjs');
const fake = {
  ...base, Uri, ViewColumn: { Beside: -2, One: 1 }, ConfigurationTarget: { Global: 1, Workspace: 2 },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
  window: {
    ...require('./fake-vscode.cjs').window,
    createOutputChannel: () => ({ dispose() {} }),
    visibleTextEditors: [], onDidChangeActiveTextEditor: () => ({ dispose() {} }), registerWebviewPanelSerializer: () => ({ dispose() {} }),
    createWebviewPanel: (_type, _title, _column, options) => { panel.webview.options = options; return panel; }, setStatusBarMessage: () => {},
    withProgress: (_o, f) => f({ report() {} }, { onCancellationRequested() {} }),
    showWarningMessage: (m) => said.warnings.push(m), showInformationMessage: (m) => { said.infos.push(m); return said.answer; }, showErrorMessage: (m) => said.errors.push(m),
    showInputBox: async ({ validateInput }) => (validateInput(said.input ?? '') ? undefined : said.input),
    showOpenDialog: async () => (said.folder ? [Uri.file(said.folder)] : undefined),
  },
  workspace: {
    ...base.workspace, asRelativePath: (f) => path.relative(root, f), fs: { readFile: async (u) => fs.promises.readFile(u.path) },
    getConfiguration: () => ({ get: (k) => settings[k] ?? '', inspect: () => ({}), update: async (k, v) => { settings[k] = v; } }),
  },
};
const sent = [];
let receive;
const panel = {
  webview: { html: '', cspSource: 'x', asWebviewUri: (u) => u, onDidReceiveMessage: (f) => { receive = f; }, postMessage: (m) => sent.push(m) },
  onDidDispose() {}, reveal() {}, dispose() {},
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'vscode' ? fake : load(id, ...rest));

const { choicesFor, fitting } = require('../out/core/libretro/choices');
const { changeManifest, readManifest } = require('../out/manifest');
const { MACHINES } = require('../out/core/libretro/machines');
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const until = async (what) => { for (let i = 0; i < 200; i++) { if (what()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error(`timeout: ${what}; ${JSON.stringify(said)}`); };

(async () => {
  await test('Settings of the extension: every computer to start with exists, links lead to commands', () => {
    const { contributes } = require('../package.json');
    const { COMPUTERS, machineName } = require('../out/core/libretro/machines');
    assert.deepEqual([...contributes.configuration.properties['retroEmulator.defaultComputer'].enum].sort(), [...new Set(COMPUTERS.map(machineName))].sort());
    const commands = contributes.commands.map((c) => c.command);
    for (const f of ['package.nls.json', 'package.nls.de.json']) {
      for (const [, command] of fs.readFileSync(path.join(__dirname, '..', f), 'utf8').matchAll(/\(command:([\w.]+)\)/g)) assert.ok(commands.includes(command), command);
    }
  });

  await test('Names in a line of C for the values behind it', () => {
    const { namesInC } = require('../out/debug/editor');
    assert.deepEqual(namesInC('    x += f(p->next, m.y[i]) * "text i"; // later'), ['x', 'p', 'm', 'i']);
    assert.deepEqual(namesInC('for (UWORD n = 0x1f; n < 3; n++) /* a */ b = \'c\';'), ['UWORD', 'n', 'b']);
    assert.deepEqual([namesInC('#define A b'), namesInC(' * a comment')], [[], []]);
  });

  await test('Choices: only what the computer has, and all of it is allowed in a retro.json', () => {
    const keys = (c, p = false) => choicesFor(c, p).map((x) => x.key);
    assert.deepEqual(keys({ machine: 'pet' }), ['machine', 'model']);
    assert.deepEqual(keys({ machine: 'c64' }), ['machine', 'model', 'video', 'sid', 'ramExpansion']);
    assert.ok(!keys({ machine: 'amiga', model: 'A500' }).includes('zorro3Ram') && keys({ machine: 'amiga', model: 'A1200' }).includes('zorro3Ram'));
    assert.ok(!keys({ machine: 'amiga', model: 'A4000' }).includes('cpuClock'));
    assert.deepEqual(choicesFor({ machine: 'amiga' }, true)[0].values, ['amiga']);
    assert.ok(!choicesFor({ machine: 'c64' }, true)[0].values.includes('amiga'));
    fs.writeFileSync(at('x.prg'), '');
    for (const machine of Object.keys(MACHINES)) {
      for (const { key, values } of choicesFor({ machine }, false)) {
        for (const v of values) {
          const computer = fitting({ machine, [key]: v, ...(key === 'zorro3Ram' && { cpu: '68030' }) }, false);
          fs.writeFileSync(at('retro.json'), changeManifest(undefined, computer));
          assert.equal(readManifest(root)[key], v);
        }
      }
    }
    fs.rmSync(at('retro.json'));
    // Another computer: what it does not have goes away.
    assert.deepEqual(fitting({ machine: 'c128', model: 'C64C', sid: '8580', columns: 80, video: 'ntsc' }, false), { machine: 'c128', model: 'C128', sid: '8580', columns: 80, video: 'ntsc' });
    assert.deepEqual(fitting({ machine: 'amiga', model: 'A500', cpu: undefined, zorro3Ram: 16384 }, false), { machine: 'amiga', model: 'A500', cpu: undefined });
  });

  await test('retro.json: other entries and the indent stay, variants keep only what differs', () => {
    const change = (data, ...rest) => JSON.parse(changeManifest(JSON.stringify(data), ...rest));
    assert.equal(changeManifest(undefined, { machine: 'c64', model: 'C64', video: 'ntsc' }, { program: 'a.prg' }), '{\n  "machine": "c64",\n  "model": "C64",\n  "video": "ntsc",\n  "program": "a.prg"\n}\n');
    assert.match(changeManifest('{\n\t"program": "a.prg"\n}', { machine: 'pet' }), /^\{\n\t"program": "a\.prg",\n\t"machine": "pet"\n\}\n$/);
    assert.deepEqual(change({ joystick: 1, video: 'ntsc' }, { machine: 'c64' }), { joystick: 1, machine: 'c64' });
    const two = { machine: 'amiga', video: 'ntsc', program: 'a', configurations: { OCS: { model: 'A500', joystick: 1 }, AGA: { model: 'A1200', video: 'pal' } } };
    assert.deepEqual(change(two, { machine: 'amiga', model: 'A600', video: 'ntsc', chipRam: 1024 }, { configuration: 'OCS' }).configurations.OCS, { model: 'A600', joystick: 1, chipRam: 1024 });
    // Back to the default although it is set for all: the others keep it.
    assert.deepEqual(change(two, { machine: 'amiga', model: 'A1200' }, { configuration: 'AGA' }), { machine: 'amiga', program: 'a', configurations: { OCS: { model: 'A500', joystick: 1, video: 'ntsc' }, AGA: { model: 'A1200' } } });
    assert.deepEqual(change(two, { machine: 'amiga', model: 'A500', cpu: '68010', video: 'ntsc' }, { configuration: 'Turbo', from: 'OCS' }).configurations.Turbo, { joystick: 1, model: 'A500', cpu: '68010' });
    // The first variant: what was there before gets a name, too.
    assert.deepEqual(change({ machine: 'c64', program: 'a' }, { machine: 'c64', video: 'ntsc' }, { configuration: 'NTSC' }), { machine: 'c64', program: 'a', configurations: { Default: {}, NTSC: { video: 'ntsc' } } });
  });

  await test('In the tab: try without saving, save, new configuration, a newer retro.json wins', async () => {
    require('../out/extension').activate({ extension: { id: 'x.retro-emulator' }, environmentVariableCollection: { clear() {}, append() {}, replace() {} }, extensionUri: new Uri('/ext'), subscriptions: [] });
    const { EmulatorPanel } = require('../out/panel/EmulatorPanel');
    fs.mkdirSync(at('game'));
    fs.writeFileSync(at('game', 'game.prg'), Buffer.from([1, 8, 0]));
    const tab = EmulatorPanel.show(new Uri('/ext'));
    receive({ type: 'ready' });
    const last = () => sent[sent.length - 1];
    /** Sends a message and waits for the next start. */
    const start = async (msg) => { const n = sent.length; receive(msg); await until(() => sent.length > n); return last(); };
    await tab.load(Uri.file(at('game', 'game.prg')));
    assert.deepEqual([last().unsaved, last().manifest], [false, false]);
    const ntsc = { machine: 'c64', model: 'C64', video: 'ntsc' };
    let m = await start({ type: 'emulate', emulation: ntsc });
    assert.deepEqual([m.type, m.unsaved, m.manifest, m.emulation], ['load', true, false, ntsc]);
    assert.ok(!fs.existsSync(at('game', 'retro.json')));
    await tab.load(Uri.file(at('game', 'game.prg'))); // started again by hand
    assert.equal(last().unsaved, true);

    m = await start({ type: 'emulate', emulation: ntsc, save: 'here' });
    assert.deepEqual([m.unsaved, m.manifest, m.emulation], [false, true, ntsc]);
    assert.deepEqual(JSON.parse(fs.readFileSync(at('game', 'retro.json'), 'utf8')), { ...ntsc, program: 'game.prg' });

    said.input = 'C128';
    m = await start({ type: 'emulate', emulation: { machine: 'c128', model: 'C128', columns: 80 }, save: 'as' });
    assert.deepEqual([m.configuration, m.configurations, m.emulation], ['C128', ['Default', 'C128'], { machine: 'c128', model: 'C128' }]);

    await start({ type: 'emulate', emulation: { machine: 'c128', model: 'C128D' } });
    assert.deepEqual([last().unsaved, last().emulation.model], [true, 'C128D']);
    const file = at('game', 'retro.json');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/"C128"\s*\}/, '"C128DCR" }'));
    await tab.load(Uri.file(at('game', 'game.prg')));
    assert.deepEqual([last().unsaved, last().emulation.model], [false, 'C128DCR']);

    await start({ type: 'emulate', emulation: { machine: 'c128', model: 'C128D' } });
    m = await start({ type: 'configure', name: 'Default' });
    assert.deepEqual([m.configuration, m.unsaved, m.emulation], ['Default', false, ntsc]);

    // A mistake does not reach the file.
    const before = fs.readFileSync(file, 'utf8');
    receive({ type: 'emulate', emulation: { machine: 'pet', model: 'A500' }, save: 'here' });
    await until(() => said.errors.length);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });

  await test('Kickstart: folder dialog, a folder without ROMs, back to AROS', async () => {
    const { EmulatorPanel } = require('../out/panel/EmulatorPanel');
    const rom = Buffer.alloc(256 * 1024);
    rom.writeUInt16BE(0x1111, 0);
    rom.writeUInt16BE(34, 12);
    rom.writeUInt16BE(5, 14);
    fs.mkdirSync(at('roms'));
    fs.writeFileSync(at('roms', 'any.bin'), rom);
    const tab = EmulatorPanel.active;
    tab.boot({ machine: 'amiga', model: 'A500' });
    assert.deepEqual(sent.at(-1).kickstart, { name: undefined, folder: undefined });
    said.folder = at('game');
    receive({ type: 'kickstarts', use: 'folder' });
    await until(() => said.warnings.length);
    assert.equal(settings.kickstartFolder, undefined);
    said.folder = at('roms');
    const n = sent.length;
    receive({ type: 'kickstarts', use: 'folder' });
    await until(() => sent.length > n);
    assert.deepEqual([sent.at(-1).type, sent.at(-1).computer.model, sent.at(-1).kickstart], ['boot', 'A500', { name: '1.3 (34.5)', folder: at('roms') }]);
    assert.match(said.infos.at(-1), /1\.3 \(34\.5\)/);
    tab.boot({ machine: 'amiga', model: 'A1200' });
    assert.deepEqual(sent.at(-1).kickstart, { name: undefined, folder: at('roms') });
    receive({ type: 'kickstarts', use: 'aros' });
    await until(() => sent.at(-1).kickstart.folder === undefined);
  });

  await test('A page that begins again confirms its start; one that is lost or loaded twice gets it again', async () => {
    const { EmulatorPanel } = require('../out/panel/EmulatorPanel');
    const tab = EmulatorPanel.active;
    const before = EmulatorPanel.patience;
    EmulatorPanel.patience = 30;
    const boots = () => sent.filter((m) => m.type === 'boot').length;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      panel.webview.options = { localResourceRoots: [] }; // as if the extension with the core was installed only now
      let n = boots();
      tab.boot({ machine: 'c64' });
      assert.equal(boots(), n, 'waits for the page');
      receive({ type: 'ready' });
      receive({ type: 'ready' }); // twice
      assert.equal(boots(), n + 2);
      panel.webview.html = '';
      await until(() => panel.webview.html); // nothing came back: a new page
      receive({ type: 'ready' });
      assert.equal(boots(), n + 3);
      receive({ type: 'received' });
      panel.webview.html = '';
      await wait(80);
      assert.equal(panel.webview.html, '');
      receive({ type: 'ready' });
      assert.equal(boots(), n + 3, 'nothing left to start');
    } finally { EmulatorPanel.patience = before; panel.webview.html = tab.html(new Uri('/ext')); }
  });

  await test('Atari ROMs: removing them starts the computer again, closing the dialog does not', async () => {
    const { EmulatorPanel } = require('../out/panel/EmulatorPanel');
    const before = process.env.RETRO_EMULATOR_ROMS;
    process.env.RETRO_EMULATOR_ROMS = at('atari');
    fs.mkdirSync(at('atari', 'ATARI'), { recursive: true });
    fs.writeFileSync(at('atari', 'ATARI', 'basic-c.rom'), new Uint8Array(8192));
    EmulatorPanel.active.boot({ machine: 'atari', model: '800' });
    assert.deepEqual(Object.keys(sent.at(-1).system), ['basic-c.rom']);
    const n = sent.length;
    said.infos.length = 0;
    receive({ type: 'installAtariRoms' });
    await until(() => said.infos.length);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sent.length, n);
    said.answer = 'Remove';
    receive({ type: 'installAtariRoms' });
    await until(() => sent.length > n);
    assert.deepEqual([sent.at(-1).type, sent.at(-1).computer.model, sent.at(-1).system], ['boot', '800', {}]);
    if (before === undefined) delete process.env.RETRO_EMULATOR_ROMS; else process.env.RETRO_EMULATOR_ROMS = before;
    // A row has a display of its own, which must not win over hidden.
    assert.match(panel.webview.html, /#settings \[hidden\] \{ display: none !important; \}/);
  });

  await test('Own ROMs: chosen for a program, wrong size, back to the original', async () => {
    const { EmulatorPanel } = require('../out/panel/EmulatorPanel');
    fs.mkdirSync(at('own'));
    fs.writeFileSync(at('own', 'game.prg'), Buffer.from([1, 8, 0]));
    fs.writeFileSync(at('own', 'jiffy.bin'), Buffer.alloc(8192, 7));
    fs.writeFileSync(at('own', 'short.bin'), Buffer.alloc(100));
    const manifest = () => JSON.parse(fs.readFileSync(at('own', 'retro.json'), 'utf8'));
    const picks = [];
    fake.window.showQuickPick = async (items) => { const want = picks.shift(); return items.find((i) => i === want || i.role === want); };
    fake.window.showOpenDialog = async () => [Uri.file(said.folder)];
    await EmulatorPanel.active.load(Uri.file(at('own', 'game.prg')));
    const choose = async (...wanted) => { const n = sent.length; picks.push(...wanted); receive({ type: 'ownRoms' }); await until(() => sent.length > n); return sent.at(-1); };
    said.folder = at('own', 'short.bin');
    said.errors.length = 0;
    picks.push('kernal');
    receive({ type: 'ownRoms' });
    await until(() => said.errors.length);
    assert.match(said.errors[0], /short\.bin has 100 bytes/);
    assert.ok(!fs.existsSync(at('own', 'retro.json')));
    said.folder = at('own', 'jiffy.bin');
    let m = await choose('kernal');
    assert.deepEqual(manifest(), { machine: 'c64', program: 'game.prg', roms: { kernal: 'jiffy.bin' } });
    assert.deepEqual([m.type, m.emulation.roms.kernal, m.system['vice/C64/kernal-901227-03.bin'][0]], ['load', at('own', 'jiffy.bin'), 7]);
    m = await choose('kernal', 'Use the original again');
    assert.equal(manifest().roms, undefined);
    assert.notEqual(m.system['vice/C64/kernal-901227-03.bin'][0], 7);

    // Without a program: for this model, in the setting; a program does without them.
    const tab = EmulatorPanel.active;
    const kernal = () => sent.at(-1).system['vice/C64/kernal-901227-03.bin'][0];
    tab.boot({ machine: 'c64' });
    m = await choose('kernal');
    assert.deepEqual(settings.ownRoms, { C64: { kernal: at('own', 'jiffy.bin') } });
    assert.deepEqual([m.type, m.computer.roms, kernal()], ['boot', { kernal: at('own', 'jiffy.bin') }, 7]);
    await choose('basic');
    assert.deepEqual(Object.keys(settings.ownRoms.C64), ['kernal', 'basic']);
    receive({ type: 'emulate', emulation: { ...sent.at(-1).computer, model: 'C64C' } }); // from the settings: another model, with what the tab knows
    assert.deepEqual([sent.at(-1).computer, kernal() === 7], [{ machine: 'c64', model: 'C64C' }, false]);
    await tab.load(Uri.file(at('own', 'game.prg')));
    assert.notEqual(kernal(), 7);
    tab.boot({ machine: 'c64' });
    assert.equal(kernal(), 7);

    // A file that is gone: a warning, and the originals.
    said.warnings.length = 0;
    fs.renameSync(at('own', 'jiffy.bin'), at('own', 'gone.bin'));
    tab.boot({ machine: 'c64' });
    assert.match(said.warnings[0], /jiffy\.bin cannot be read.*original/);
    assert.deepEqual([sent.at(-1).type, sent.at(-1).computer, kernal() === 7], ['boot', { machine: 'c64' }, false]);
    await choose('kernal', 'Use the original again');
    await choose('basic', 'Use the original again');
    assert.equal(settings.ownRoms, undefined);
  });
})().then(() => 0, (e) => { console.error(e); return 1; }).then((code) => { fs.rmSync(root, { recursive: true }); process.exit(code); });
