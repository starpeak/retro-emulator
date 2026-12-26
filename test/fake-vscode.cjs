// The parts of the vscode module that tab and debugger need when loading.
'use strict';
exports.EventEmitter = class {
  constructor() { this.listeners = new Set(); this.event = (f) => { this.listeners.add(f); return { dispose: () => this.listeners.delete(f) }; }; }
  fire(v) { for (const f of this.listeners) f(v); }
  dispose() { this.listeners.clear(); }
};
exports.l10n = {};
exports.env = { language: 'en' };
const nothing = () => ({ dispose() {} });
exports.tests = { createTestController: () => ({ items: new Map(), createRunProfile: nothing, dispose() {} }) };
exports.TestRunProfileKind = { Run: 1, Debug: 2 };
exports.ThemeColor = class {};
exports.window = { visibleTextEditors: [], createTextEditorDecorationType: nothing, onDidChangeVisibleTextEditors: nothing };
exports.workspace = {
  registerTextDocumentContentProvider: nothing,
  onDidChangeConfiguration: () => ({ dispose() {} }), onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
  getConfiguration: () => ({ get: () => '' }),
  textDocuments: [], onDidOpenTextDocument: nothing, onDidSaveTextDocument: nothing, onDidChangeTextDocument: nothing,
  createFileSystemWatcher: () => ({ onDidCreate: nothing, onDidChange: nothing, onDidDelete: nothing, dispose() {} }),
};
exports.debug = { onDidChangeActiveDebugSession: nothing, onDidStartDebugSession: nothing, onDidTerminateDebugSession: nothing, registerDebugAdapterDescriptorFactory: nothing, registerDebugConfigurationProvider: nothing };
exports.languages = { createDiagnosticCollection: () => ({ clear() {}, set() {}, dispose() {} }), registerInlineValuesProvider: nothing, registerColorProvider: nothing, registerDocumentLinkProvider: nothing, registerHoverProvider: nothing, registerEvaluatableExpressionProvider: nothing };
