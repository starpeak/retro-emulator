// Restoring the tab after "Reload Window", with a fake vscode module.
'use strict';
const assert = require('assert/strict');
const Module = require('module');

let serializer;
class Uri {
  constructor(p) { this.path = p; }
  toString() { return `file://${this.path}`; }
  static parse(s) { return new Uri(s.replace('file://', '')); }
  static joinPath(b, ...p) { return new Uri([b.path, ...p].join('/')); }
}
const warnings = [];
const fake = {
  ...require('./fake-vscode.cjs'),
  Uri, ViewColumn: { Beside: -2 },
  commands: { registerCommand: () => ({ dispose() {} }) },
  window: {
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
  require('../out/extension').activate({ extensionUri: new Uri('/ext'), subscriptions: [] });

  const a = makePanel();
  await serializer.deserializeWebviewPanel(a, undefined);
  assert.match(a.webview.html, /id="screen"/);
  assert.equal(a.webview.options.enableScripts, true);
  a.receive({ type: 'ready' });
  assert.deepEqual(a.sent, []);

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
  assert.deepEqual(c.sent, [{ type: 'restoreFailed' }]);
  console.log('ok  Tab after reload: empty, with program, program deleted, second tab');
})().catch((e) => { console.error(e); process.exit(1); });
