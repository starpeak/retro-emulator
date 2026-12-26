// Restoring the tab after "Reload Window", with a fake vscode module.
'use strict';
const assert = require('assert/strict');
const path = require('path');
const Module = require('module');

let serializer;
class Uri {
  constructor(p) { this.path = p; }
  toString() { return `file://${this.path}`; }
  get scheme() { return 'file'; }
  get fsPath() { return this.path; }
  static file(p) { return new Uri(p); }
  static from({ path }) { return new Uri(path); }
  static parse(s) { return new Uri(s.replace('file://', '')); }
  static joinPath(b, ...p) { return new Uri([b.path, ...p].join('/')); }
}
const warnings = [];
const fake = {
  ...require('./fake-vscode.cjs'),
  Uri, ViewColumn: { Beside: -2 },
  commands: { executeCommand: async () => {}, registerCommand: () => ({ dispose() {} }) },
  window: {
    ...require('./fake-vscode.cjs').window,
    createOutputChannel: () => ({ dispose() {} }),
    visibleTextEditors: [], onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    registerWebviewPanelSerializer: (type, s) => { assert.equal(type, 'retroEmulator'); serializer = s; return { dispose() {} }; },
    showWarningMessage: (m) => warnings.push(m),
  },
  workspace: { ...require('./fake-vscode.cjs').workspace, fs: { readFile: async (u) => { if (u.path.includes('gone')) throw new Error('ENOENT'); return Buffer.from([1, 8]); } } },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'vscode' ? fake : load(id, ...rest));

function makePanel() {
  const p = { sent: [], disposed: false, webview: {
    html: '', options: {}, cspSource: 'x', asWebviewUri: (u) => u,
    onDidReceiveMessage: (f) => { p.receive = f; }, postMessage: (m) => p.sent.push(m),
  }, onDidDispose: (f) => { p.onDispose = f; }, dispose() { p.disposed = true; p.onDispose?.(); }, reveal() {} };
  return p;
}

(async () => {
  assert.ok(require('../package.json').activationEvents.includes('onWebviewPanel:retroEmulator'));
  require('../out/extension').activate({ extension: { id: 'x.retro-emulator' }, environmentVariableCollection: { clear() {}, append() {}, replace() {} }, extensionUri: new Uri('/ext'), subscriptions: [] });

  const a = makePanel();
  await serializer.deserializeWebviewPanel(a, undefined);
  assert.match(a.webview.html, /id="screen"/);
  assert.equal(a.webview.options.enableScripts, true);
  a.receive({ type: 'ready' });
  assert.deepEqual(a.sent.map(({ type, computer, restore }) => [type, computer.machine, restore]), [['boot', 'c64', true]]);
  assert.ok(a.sent[0].system['vice/C64/basic-901226-01.bin'] instanceof Uint8Array, 'with its ROMs');

  const extra = makePanel();
  await serializer.deserializeWebviewPanel(extra, undefined);
  assert.ok(extra.disposed && !a.disposed, 'second tab is closed');
  a.dispose();

  const b = makePanel();
  await serializer.deserializeWebviewPanel(b, { file: 'file:///games/game.prg' });
  assert.equal(b.sent.length, 0, 'waits for ready');
  b.receive({ type: 'ready' });
  assert.equal(b.sent[0].name, 'game.prg');
  assert.equal(b.sent[0].file, 'file:///games/game.prg');
  assert.equal(b.sent[0].restore, true);
  assert.ok(!Buffer.isBuffer(b.sent[0].data), 'a Buffer does not survive postMessage of the webview');
  assert.deepEqual([...b.sent[0].data], [1, 8]);
  b.dispose();

  const c = makePanel();
  await serializer.deserializeWebviewPanel(c, { file: 'file:///gone.prg' });
  assert.match(c.webview.html, /id="screen"/);
  assert.equal(warnings.length, 1);
  c.receive({ type: 'ready' });
  assert.deepEqual(c.sent.map(({ type, computer, restore }) => [type, computer.machine, restore]), [['boot', 'c64', false]]);
  c.dispose();

  // The Kickstart comes from the host, so an Amiga without a program cannot start by itself.
  const d = makePanel();
  await serializer.deserializeWebviewPanel(d, { computer: { machine: 'amiga', model: 'A1200' } });
  d.receive({ type: 'ready' });
  assert.deepEqual(d.sent.map(({ type, computer, restore }) => [type, computer.model, restore]), [['boot', 'A1200', true]]);
  d.dispose();

  // Without ROMs the tab says so instead of starting, and only then.
  process.env.RETRO_EMULATOR_ROMS = path.join(__dirname, 'no-such-folder');
  const f = makePanel();
  await serializer.deserializeWebviewPanel(f, { computer: { machine: 'vic20' } });
  f.receive({ type: 'ready' });
  assert.deepEqual(f.sent, [{ type: 'missing', name: 'VIC-20' }]);
  f.dispose();
  delete process.env.RETRO_EMULATOR_ROMS;

  const demo = path.join(__dirname, '..', 'examples', 'amiga', 'demo-asm', 'demo.adf');
  const e = makePanel();
  await serializer.deserializeWebviewPanel(e, { file: `file://${demo}`, configuration: 'AGA (A1200)' });
  e.receive({ type: 'ready' });
  assert.deepEqual([e.sent[0].configuration, e.sent[0].configurations.length, e.sent[0].emulation], ['AGA (A1200)', 3, { ...e.sent[0].emulation, machine: 'amiga', model: 'A1200', video: 'pal' }]);
  // Choosing another one in the toolbar starts the same program again.
  e.receive({ type: 'configure', name: 'ECS (A600)' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([e.sent[1].type, e.sent[1].configuration, e.sent[1].emulation.model], ['load', 'ECS (A600)', 'A600']);
  console.log('ok  Tab after reload: empty, with program, program deleted, second tab, Amiga, configurations');
})().catch((e) => { console.error(e); process.exit(1); });
