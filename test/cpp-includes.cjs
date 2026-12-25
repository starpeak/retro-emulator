// The includes of the Amiga for the C/C++ extension: which files we answer for, and when we offer the setting.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 're-cpp-includes-'));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
os.homedir = () => home;
const uri = (f) => ({ scheme: 'file', fsPath: f, toString: () => `file://${f}` });
const settings = {}, state = {};
let provider, offers = [], answer;
const fake = {
  ConfigurationTarget: { WorkspaceFolder: 3 },
  extensions: { getExtension: () => ({ activate: async () => ({ getApi: () => ({ registerCustomConfigurationProvider: (p) => { provider = p; }, notifyReady() {}, dispose() {} }) }) }) },
  window: { onDidChangeActiveTextEditor: () => ({ dispose() {} }), showInformationMessage: async (m) => { offers.push(m); return answer; }, showErrorMessage: (m) => { throw new Error(m); } },
  workspace: {
    getWorkspaceFolder: () => ({ uri: uri(home), name: 'demo' }),
    getConfiguration: () => ({ get: (k) => settings[k], update: async (k, v) => { settings[k] = v; } }),
  },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'vscode' ? fake : load(id, ...rest));
const { registerCppIncludes } = require('../out/cppIncludes');
const { VERSION } = require('../out/toolchain');

const bin = path.join(home, '.retro-emulator', 'amiga-tools', VERSION, 'bin');
const file = (name, text = '') => { const f = path.join(home, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return uri(f); };
const amiga = file('amiga/demo.c'), c64 = file('c64/demo.c');
file('amiga/retro.json', '{ "machine": "amiga" }');
file('c64/retro.json', '{ "machine": "c64" }');

const later = setTimeout;
const pause = () => new Promise((r) => later(r, 20));
/** Starts anew with this file open; the wait for the C/C++ extension is over when wake is called. */
async function open(document) {
  provider = undefined;
  offers = [];
  let wake = () => {};
  global.setTimeout = (f) => { wake = f; };
  fake.window.activeTextEditor = { document: { languageId: 'c', uri: document } };
  registerCppIncludes({ extension: { id: 'x.retro-emulator' }, subscriptions: [], workspaceState: { get: (k, d) => state[k] ?? d, update: async (k, v) => { state[k] = v; } } });
  await pause();
  return async () => { wake(); await pause(); };
}
const test = async (name, fn) => { await fn(); console.log(`ok  ${name}`); };

(async () => {
  await test('Without the tools and for other computers it stays out', async () => {
    await open(amiga);
    assert.equal(provider, undefined);
    for (const name of ['vasmm68k_mot', 'm68k-amigaos-gcc']) file(path.relative(home, path.join(bin, name)));
    await open(c64);
    assert.equal(provider, undefined);
  });
  await test('Answers for C of the Amiga and the includes, not for other files', async () => {
    await open(amiga);
    const [one, ...more] = await provider.provideConfigurations([c64, amiga]);
    assert.deepEqual([one.uri, one.configuration.compilerPath, more], [amiga, path.join(bin, 'm68k-amigaos-gcc'), []]);
    assert.deepEqual(await Promise.all([amiga, c64, uri(path.join(bin, '..', 'include', 'x.h'))].map((u) => provider.canProvideConfiguration(u))), [true, false, true]);
  });
  await test('No offer if the C/C++ extension asks us by itself', async () => {
    const wake = await open(amiga);
    await provider.canProvideConfiguration(amiga);
    await wake();
    assert.deepEqual(offers, []);
  });
  await test('Otherwise an offer: again after closing it, never after "No", the setting after "Set Up"', async () => {
    for (const [reply, count] of [[undefined, 1], ['No', 1], ['No', 0]]) {
      answer = reply;
      await (await open(amiga))();
      assert.equal(offers.length, count);
      assert.deepEqual(settings, {});
    }
    for (const k of Object.keys(state)) delete state[k];
    answer = 'Set Up';
    await (await open(amiga))();
    assert.deepEqual(settings, { 'default.configurationProvider': 'x.retro-emulator' });
    await (await open(amiga))();
    assert.equal(offers.length, 0);
  });
})().catch((e) => { console.error(e); process.exit(1); });
