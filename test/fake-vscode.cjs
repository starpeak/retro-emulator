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
exports.debug = { registerDebugAdapterDescriptorFactory: nothing, registerDebugConfigurationProvider: nothing };
exports.languages = { registerInlineValuesProvider: nothing, registerEvaluatableExpressionProvider: nothing };
