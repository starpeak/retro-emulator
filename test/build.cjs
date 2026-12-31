// "build" in the retro.json: when it runs, which messages it shows, and that it does not run where it must not.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-build-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
os.homedir = () => dir;
const said = [], saved = [], state = {};
let answer, inside = true, cancel;
const problems = new Map();
const fake = {
  Uri: { file: (f) => ({ fsPath: f, scheme: 'file' }) }, ProgressLocation: { Notification: 15 },
  Range: class { constructor(...a) { this.at = a; } }, Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { at: range.at, message, severity }); } },
  commands: { executeCommand: async (c) => { said.push(c); } },
  languages: { createDiagnosticCollection: () => ({ clear: () => problems.clear(), set: (u, list) => problems.set(path.relative(dir, u.fsPath), list), dispose() {} }) },
  window: {
    createOutputChannel: () => ({ clear() {}, append() {}, appendLine() {}, show: () => said.push('output'), dispose() {} }),
    withProgress: (_, f) => f({}, { onCancellationRequested: (g) => { cancel = g; } }),
    showErrorMessage: async (m, { detail } = {}, ...buttons) => { said.push([m, detail, buttons]); return answer; },
    showTextDocument: async () => {},
  },
  workspace: { isTrusted: true, getWorkspaceFolder: () => (inside ? {} : undefined), textDocuments: [], onDidSaveTextDocument: () => ({ dispose() {} }) },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'vscode' ? fake : load(id, ...rest));
const { forShell, needsBuild, problemsIn, sourcesIn } = require('../out/build');
const { ensureBuilt, registerBuild } = require('../out/buildCommand');
registerBuild({ subscriptions: [], workspaceState: { get: (k, d) => state[k] ?? d, update: async (k, v) => { state[k] = v; } } });

const at = (f) => path.join(dir, f);
const write = (f, text = '', age = 0) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), text); const time = Date.now() / 1000 - age; fs.utimesSync(at(f), time, time); };
// The "compiler" copies the source and counts its calls; it fails if the source says so.
write('tool/cc.cjs', `const fs = require('fs'); const s = fs.readFileSync('main.c', 'utf8'); fs.appendFileSync('calls', process.argv[2] ?? '-');
if (s.includes('wrong')) { console.error('main.c:3:7: error: this is wrong'); process.exit(1); }
if (s.includes('slow')) setTimeout(() => {}, 60000); else if (!s.includes('nothing')) fs.writeFileSync('main.prg', s);`);
const command = (option = '') => `"${process.execPath}" ../tool/cc.cjs ${option}`.trim();
const manifest = (build) => write('p/retro.json', JSON.stringify({ machine: 'c64', program: 'main.prg', build }));
const calls = () => (fs.existsSync(at('p/calls')) ? fs.readFileSync(at('p/calls'), 'utf8') : '');
const program = () => fs.readFileSync(at('p/main.prg'), 'utf8');
const test = async (name, fn) => { await fn(); console.log(`ok  ${name}`); };

(async () => {
  await test('Variables of the command in the way of the shell', () => {
    assert.equal(forShell('java -jar "$KICKASS" $x -I${AMIGA_INCLUDE} $KICKASS2', true), 'java -jar "%KICKASS%" $x -I%AMIGA_INCLUDE% $KICKASS2');
    assert.equal(forShell('java -jar "$KICKASS"', false), 'java -jar "$KICKASS"');
  });

  await test('A build is needed if a source is newer, the program is missing or the command is another one', () => {
    write('n/a.prg', '', 100);
    write('n/a.asm', '', 200);
    const needs = (last, edited, program = 'n/a.prg') => needsBuild({ program: at(program), key: 'x', sources: () => sourcesIn(at('n')) }, last, edited);
    assert.equal(needs(), false);
    assert.equal(needs('y'), true);
    write('n/other/retro.json');
    write('n/other/b.asm');
    write('n/notes.txt');
    assert.equal(needs('x'), false);
    write('n/inc/a.i', '', 95); // within the tolerance for a checkout, but not after a build of our own
    assert.deepEqual([needs(), needs('x')], [false, true]);
    assert.equal(needs(undefined, new Set([at('n/inc/a.i')])), true);
    write('n/inc/a.i');
    assert.equal(needs(), true);
    assert.deepEqual(sourcesIn(at('n')).map((f) => path.relative(at('n'), f)).sort(), ['a.asm', path.join('inc', 'a.i')]);
    assert.equal(needs(undefined, undefined, 'n/none.prg'), true);
  });
  await test('Messages of gcc, vasm and our assembler', () => {
    const text = "a.c: In function 'f':\na.c:1:28: error: 'x' undeclared\n    1 | int f;\na.c:1:18: warning: unused\nerror 2 in line 2 of \"a.asm\": unknown mnemonic <foo>\n> foo d0\nfatal error 13 in line 4 of \"b.asm\": could not open <x.i>\nc.asm, line 7: Unknown symbol: y\n  foo d0\n/usr/x.h:3: note: here\n";
    assert.deepEqual(problemsIn(text, dir).map((p) => [path.dirname(p.file) === dir ? path.basename(p.file) : p.file, p.line, p.column, p.severity, p.message]), [
      ['a.c', 1, 28, 'error', "'x' undeclared"], ['a.c', 1, 18, 'warning', 'unused'], ['a.asm', 2, undefined, 'error', 'unknown mnemonic <foo>'],
      ['b.asm', 4, undefined, 'error', 'could not open <x.i>'], ['c.asm', 7, undefined, 'error', 'Unknown symbol: y'], [path.resolve(dir, '/usr/x.h'), 3, undefined, 'note', 'here'],
    ]);
  });
  await test('Messages of KickAssembler, a single one and several', () => {
    const several = "Got 2 errors and 0 warnings while executing:\n  (/x y/k.asm 3:2) Error: Pseudo command 'foo' not defined\n  (/x y/k.asm 4:6) Error: Unknown symbol 'n'\n\n foo #2\n ^\n\nError: Pseudo command 'foo' not defined\nat line 3, column 2 in k.asm\n";
    assert.deepEqual(problemsIn(several, '/x y').map((p) => [p.file, p.line, p.column, p.message]), [[path.resolve('/x y/k.asm'), 3, 2, "Pseudo command 'foo' not defined"], [path.resolve('/x y/k.asm'), 4, 6, "Unknown symbol 'n'"]]);
    assert.deepEqual(problemsIn("Error: Unknown symbol 'n'\r\nat line 3, column 6 in k.asm\r\n", '/x').map((p) => [p.file, p.line, p.column, p.severity]), [[path.resolve('/x/k.asm'), 3, 6, 'error']]);
  });
  await test('Builds what is missing or old, once for two starts at the same time, saves open sources before', async () => {
    write('p/main.c', 'one', 100);
    manifest(command());
    fake.workspace.textDocuments = [{ isDirty: true, uri: fake.Uri.file(at('p/main.c')), save: async () => saved.push('main') }, { isDirty: true, uri: fake.Uri.file(at('n/a.asm')), save: async () => saved.push('other') }];
    assert.deepEqual(await Promise.all([ensureBuilt(at('p/main.prg')), ensureBuilt(at('p/retro.json'))]), [true, true]);
    assert.deepEqual([program(), calls(), new Set(saved)], ['one', '-', new Set(['main'])]);
    fake.workspace.textDocuments = [];
    assert.equal(await ensureBuilt(at('p/main.prg')), true);
    assert.equal(calls(), '-');
    manifest(command('O'));
    assert.equal(await ensureBuilt(at('p/main.prg')), true);
    assert.equal(calls(), '-O');
  });
  await test('A mistake is shown in the source; the old program starts only on request', async () => {
    write('p/main.c', 'wrong', -5);
    assert.equal(await ensureBuilt(at('p/main.prg')), false);
    assert.deepEqual(said.pop(), ['Building main.prg failed.', 'main.c:3: this is wrong', ['Show Output', 'Start Old Program']]);
    assert.deepEqual({ ...problems.get(path.join('p', 'main.c'))[0] }, { at: [2, 6, 2, 7], message: 'this is wrong', severity: 0 });
    answer = 'Start Old Program';
    assert.equal(await ensureBuilt(at('p/main.prg')), true);
    assert.equal(program(), 'one');
    answer = undefined;
    write('p/main.c', 'two', -5);
    assert.equal(await ensureBuilt(at('p/main.prg')), true);
    assert.deepEqual([program(), problems.size], ['two', 0]);
  });
  await test('A command that writes nothing, a missing tool, cancelling', async () => {
    said.length = 0;
    fs.rmSync(at('p/main.prg'));
    write('p/main.c', 'nothing');
    assert.equal(await ensureBuilt(at('p/main.prg')), false);
    assert.deepEqual(said.pop(), ['Building main.prg failed.', 'The command has ended without writing main.prg.', ['Show Output']]);
    manifest('m68k-amigaos-gcc-is-not-here main.c');
    answer = 'Install Amiga Tools';
    assert.equal(await ensureBuilt(at('p/main.prg')), false);
    assert.equal(said.pop(), 'retroEmulator.installAmigaTools');
    answer = undefined;
    said.length = 0;
    write('p/main.c', 'slow');
    manifest(command());
    const start = Date.now(), job = ensureBuilt(at('p/main.prg'));
    setTimeout(() => cancel(), 300);
    assert.equal(await job, false);
    assert.ok(Date.now() - start < 5000);
    assert.deepEqual(said, []);
  });
  await test('BASIC next to its program needs no command, and builds again for another computer', async () => {
    write('b/game.bas', '10 print"hi"\n');
    const word = () => fs.readFileSync(at('b/game.prg')).readUInt16LE(0);
    assert.equal(await ensureBuilt(at('b/game.prg')), true);
    assert.equal(word(), 0x801);
    write('b/retro.json', '{ "machine": "plus4", "program": "game.prg" }');
    assert.equal(await ensureBuilt(at('b/retro.json')), true);
    assert.equal(word(), 0x1001);
    write('b/game.bas', '10 print"hi"\n10 end\n', -5);
    assert.equal(await ensureBuilt(at('b/game.prg')), false);
    assert.equal(said.pop()[1], 'game.bas:2: Line 10 exists twice.');
    write('b/old.bas', '\x01\x08\0');
    assert.equal(await ensureBuilt(at('b/old.prg')), true);
    assert.equal(fs.existsSync(at('b/old.prg')), false);
  });
  await test('Not outside of a trusted workspace, and not for other programs in the folder', async () => {
    const before = calls();
    inside = false;
    fs.rmSync(at('p/main.prg'), { force: true });
    said.length = 0;
    assert.equal(await ensureBuilt(at('p/main.prg')), false, 'there is nothing to start');
    assert.match(said[0][0], /main\.prg is not built yet/);
    write('p/main.prg');
    assert.equal(await ensureBuilt(at('p/main.prg')), true);
    inside = true;
    fake.workspace.isTrusted = false;
    assert.equal(await ensureBuilt(at('p/main.prg')), true);
    fake.workspace.isTrusted = true;
    write('p/other.prg');
    assert.equal(await ensureBuilt(at('p/other.prg')), true);
    assert.equal(calls(), before);
  });
})().catch((e) => { console.error(e); process.exit(1); });
