// Debug adapter through the Debug Adapter Protocol, with the core in Node. Subjects: test/fixtures,
// built with KickAssembler 5 and cc65 (the commands are in the sources).
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { DebugSession, entryPoint } = require('../out/debug/DebugSession');
const { HeadlessTarget } = require('../out/debug/HeadlessTarget');
const { disassemble, disassembleRange } = require('../out/debug/disasm6502');
const { loadSymbols } = require('../out/debug/symbols');
const { parseExpression, evaluateExpression } = require('../out/debug/expression');
const { nodeCores } = require('../out/headless/nodeCores');

const dir = path.join(__dirname, 'fixtures');
const file = (f) => path.join(dir, f);
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };

class Client {
  constructor() {
    this.target = new HeadlessTarget(nodeCores);
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    this.noSource = 0;
    this.session = new DebugSession(this.target, (m) => {
      if (m.type === 'response') this.pending.get(m.request_seq)(m);
      else { this.events.push(m); this.wake?.(); }
    }, (f) => fs.promises.readFile(f), () => { this.noSource++; });
  }
  async raw(command, args) {
    const seq = ++this.seq;
    const answer = new Promise((r) => this.pending.set(seq, r));
    void this.session.handle({ seq, type: 'request', command, arguments: args });
    return answer;
  }
  async req(command, args) {
    const r = await this.raw(command, args);
    assert.ok(r.success, `${command}: ${r.message}`);
    return r.body;
  }
  async event(name, ms = 20000) {
    const end = Date.now() + ms;
    for (;;) {
      const i = this.events.findIndex((e) => e.event === name);
      if (i >= 0) return this.events.splice(i, 1)[0].body;
      if (Date.now() > end) throw new Error(`event ${name} did not arrive`);
      await new Promise((r) => { this.wake = r; setTimeout(r, 100); });
    }
  }
  async launch(args, lines, source) {
    await this.req('initialize', {});
    await this.req('launch', args);
    await this.event('initialized');
    const { breakpoints } = await this.req('setBreakpoints', { source: { path: source }, breakpoints: lines.map((line) => ({ line })) });
    await this.req('configurationDone');
    return breakpoints;
  }
  async top() { return (await this.req('stackTrace', { threadId: 1 })).stackFrames; }
  async line() { return (await this.top())[0].line; }
  async step(command, granularity) { await this.req(command, { threadId: 1, granularity }); return (await this.event('stopped')).reason; }
  async regs() { return Object.fromEntries((await this.req('variables', { variablesReference: 1 })).variables.map((v) => [v.name, v.value])); }
  close() { return this.req('disconnect', {}); }
}

(async () => {
  await test('Disassembler: addressing modes, undocumented instructions, backwards', async () => {
    const mem = new Uint8Array(0x10000);
    const text = (...b) => { mem.set(b, 0x1000); const i = disassemble(mem, 0x1000); return `${i.text}|${i.bytes.length}`; };
    const cases = [
      [[0xa9, 5], 'LDA #$05|2'], [[0xb1, 0xfb], 'LDA ($FB),Y|2'], [[0xa1, 0xfb], 'LDA ($FB,X)|2'], [[0x6c, 0x14, 3], 'JMP ($0314)|3'],
      [[0xd0, 0xfe], 'BNE $1000|2'], [[0x10, 0x02], 'BPL $1004|2'], [[0xb6, 1], 'LDX $01,Y|2'], [[0xbe, 1, 2], 'LDX $0201,Y|3'], [[0x0a], 'ASL|1'],
      [[0x9d, 0, 4], 'STA $0400,X|3'], [[0x99, 0, 4], 'STA $0400,Y|3'], [[0x20, 0xd2, 0xff], 'JSR $FFD2|3'], [[0x00], 'BRK|1'], [[0xea], 'NOP|1'], [[0x1a], 'NOP|1'],
      [[0xa7, 2], 'LAX $02|2'], [[0x0c, 1, 2], 'NOP $0201|3'], [[0xcb, 1], 'SBX #$01|2'], [[0x02], 'JAM|1'], [[0x24, 1], 'BIT $01|2'], [[0x94, 1], 'STY $01,X|2'], [[0x9a], 'TXS|1'], [[0x97, 1], 'SAX $01,Y|2'],
    ];
    for (const [b, want] of cases) assert.equal(text(...b), want);
    mem.fill(0xea, 0, 0x2000);
    mem.set([0xa9, 1, 0x8d, 0x20, 0xd0, 0x60], 0x1000);
    assert.deepEqual(disassembleRange(mem, 0x1005, -2, 3).map((i) => i.addr), [0x1000, 0x1002, 0x1005]);
    assert.deepEqual(disassembleRange(mem, 0, -2, 3).map((i) => i?.addr), [undefined, undefined, 0]);
    assert.equal(disassembleRange(mem, 0xfffe, 0, 5).length, 5);
    assert.deepEqual(disassembleRange(mem, 0x1000, 1, 2).map((i) => i.addr), [0x1002, 0x1005]);
    assert.equal(disassembleRange(mem, 0x1005, -400, 200).length, 200);
  });

  await test('Symbols: KickAssembler, cc65, VICE labels, SYS line', async () => {
    const k = loadSymbols(file('demo.dbg'));
    assert.equal(k.labels.get('count'), 0x81f);
    assert.equal(k.lineAt(0x81f).line, 19);
    assert.equal(k.lineAt(0x81f).file, file('demo.asm'), 'moved file found');
    assert.deepEqual(k.addressesFor(file('demo.asm'), 12), { line: 13, addrs: [0x815] }); // macro call: next line with code
    const c = loadSymbols(file('demo65.dbg'));
    assert.equal(c.labels.get('count'), 0x81b);
    assert.deepEqual(c.addressesFor(file('demo65.s'), 24), { line: 24, addrs: [0x81b] });
    assert.equal(c.lineAt(0x80f).line, 3, 'inside a macro its own line counts');
    assert.ok(![...c.labels.keys()].some((l) => l.startsWith('CPU_')));
    assert.equal(loadSymbols(file('demo65.lbl')).labels.get('start'), 0x80d);
    assert.equal(entryPoint(fs.readFileSync(file('demo.prg'))), 0x80e);
    assert.equal(entryPoint(fs.readFileSync(file('demo65.prg'))), 0x80d);
  });

  await test('Launch with stop at entry, line steps, call chain, step out', async () => {
    const c = new Client();
    const bps = await c.launch({ program: file('demo.prg'), stopOnEntry: true }, [19, 200], file('demo.asm'));
    assert.deepEqual(bps.map((b) => [b.verified, b.line]), [[true, 19], [false, undefined]]);
    assert.equal((await c.event('stopped')).reason, 'entry');
    let top = await c.top();
    assert.deepEqual([top[0].name, top[0].line, top[0].source.path], ['start', 10, file('demo.asm')]);
    assert.equal(await c.step('next'), 'step');
    assert.equal(await c.line(), 5);
    await c.step('next');
    await c.step('next');
    assert.equal(await c.line(), 13);
    assert.equal(await c.step('next'), 'breakpoint', 'breakpoint in the subroutine takes precedence');
    top = await c.top();
    assert.deepEqual(top.slice(0, 2).map((f) => [f.name, f.line]), [['count', 19], ['loop', 13]]);
    await c.req('setBreakpoints', { source: { path: file('demo.asm') }, breakpoints: [] });
    await c.step('next');
    assert.equal(await c.line(), 20);
    await c.step('stepIn');
    assert.equal(await c.line(), 24);
    assert.deepEqual((await c.top()).slice(0, 3).map((f) => f.name), ['delay', 'count', 'loop']);
    await c.step('stepOut');
    assert.equal(await c.line(), 21);
    await c.step('stepOut');
    assert.equal(await c.line(), 14);
    await c.step('stepIn'); // GETIN has no source
    assert.equal(await c.line(), 15);
    assert.equal(c.noSource, 0);
    await c.close();
  });

  await test('Steps skip interrupts, even over thousands of lines', async () => {
    const c = new Client();
    await c.launch({ program: file('demo.prg'), stopOnEntry: true }, [], file('demo.asm'));
    await c.event('stopped');
    const seen = new Set();
    for (let i = 0; i < 2500; i++) {
      await c.step('stepIn');
      const f = (await c.top())[0];
      assert.ok(f.source, `step ${i} ends without source at ${f.instructionPointerReference}`);
      seen.add(f.line);
    }
    assert.deepEqual([...seen].sort((a, b) => a - b), [5, 6, 13, 14, 15, 16, 19, 20, 21, 24, 26, 27, 28]);
    await c.close();
  });

  await test('Instruction steps, changing registers and memory, evaluation, disassembly', async () => {
    const c = new Client();
    await c.launch({ program: file('demo65.prg') }, [16], file('demo65.s'));
    assert.equal((await c.event('stopped')).reason, 'breakpoint');
    await c.step('next', 'instruction');
    assert.equal((await c.regs()).PC, '$080F');
    assert.equal((await c.req('setVariable', { variablesReference: 1, name: 'X', value: '$42' })).value, '$42 (66)');
    assert.equal((await c.regs()).X, '$42 (66)');
    assert.equal((await c.raw('setVariable', { variablesReference: 1, name: 'A', value: '256' })).success, false);
    assert.equal((await c.req('setVariable', { variablesReference: 2, name: 'counter', value: '7' })).value, '$07 (7)');
    assert.match((await c.req('evaluate', { expression: 'counter' })).result, /^\$081F: \$07 \(7\)/);
    assert.match((await c.req('evaluate', { expression: '$A000' })).result, /word \$E394/);
    assert.equal((await c.raw('evaluate', { expression: 'nosuchlabel' })).success, false);
    await c.req('writeMemory', { memoryReference: '0xD020', data: Buffer.of(2).toString('base64') });
    const m = await c.req('readMemory', { memoryReference: '0xD020', count: 1 });
    assert.equal(Buffer.from(m.data, 'base64')[0] & 15, 2, 'border colour changed in the VIC');
    const end = await c.req('readMemory', { memoryReference: '0xFFFF', offset: 0, count: 4 });
    assert.deepEqual([Buffer.from(end.data, 'base64').length, end.unreadableBytes], [1, 3]);
    const { instructions } = await c.req('disassemble', { memoryReference: '0x080F', instructionOffset: -1, instructionCount: 4 });
    assert.deepEqual(instructions.map((i) => i.instruction), ['LDX #$00', 'LDA #$05', 'STA $D020', 'JSR $081B  ; count']);
    assert.equal(instructions[1].symbol, 'loop');
    const { breakpoints } = await c.req('setInstructionBreakpoints', { breakpoints: [{ instructionReference: '0x081B' }] });
    assert.ok(breakpoints[0].verified);
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    assert.equal((await c.regs()).PC, '$081B');
    await c.close();
  });

  await test('Expressions: precedence, memory, labels, error messages', async () => {
    const labels = new Map([['counter', 0x82c], ['zp', 0xfb]]);
    const run = (t) => evaluateExpression(parseExpression(t, { labels }), { reg: (n) => ({ a: 5, x: 0x10, pc: 0x810 })[n], read: (a, len) => Uint8Array.from({ length: len }, (_, i) => a + i) });
    const cases = [['1 + 2 * 3', 7], ['(1 + 2) * 3', 9], ['A == $05 && x > %11', 1], ['a==5||[1/0', null], ['[counter]', 0x2c], ['w[$1234]', 0x3534], ['counter + 1', 0x82d],
      ['pc == counter', 0], ['!a', 0], ['-1', -1], ['a & 4 == 4', 1], ['a & 4 == 5', 0], ['(a & 4) == 4', 1], ['1 << 4', 16], ['[counter + x] == $3c', 1], ['0xff', 255], ['zp == 3', 0]];
    for (const [t, want] of cases) if (want === null) assert.throws(() => run(t)); else assert.equal(run(t), want, t);
    assert.throws(() => run('counter == 3'), /\[counter\]/);
    assert.throws(() => run('foo'), /Unknown: foo/);
    assert.throws(() => run('a =='), /Incomplete/);
    assert.throws(() => run('(a'), /\) is missing/);
  });

  await test('Conditional breakpoints, hit count, logpoints, VIC view, inline values', async () => {
    const c = new Client();
    await c.launch({ program: file('demo.prg') }, [], file('demo.asm'));
    const set = async (bp) => (await c.req('setBreakpoints', { source: { path: file('demo.asm') }, breakpoints: [{ line: 19, ...bp }] })).breakpoints[0];
    const value = async (expression) => (await c.req('evaluate', { expression })).result;
    assert.equal((await set({ condition: '[counter] == $20' })).verified, true);
    await c.event('stopped');
    assert.equal(await value('[counter]'), '$20 (32)');
    assert.equal(await value('[counter] + 1'), '$21 (33)');
    await set({ hitCondition: '% 10' });
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    const count = async () => Number.parseInt((await value('[counter]')).slice(1), 16);
    const from = await count();
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    assert.equal(((await count()) - from) & 0xff, 10, 'every tenth time');
    for (const [bp, text] of [[{ condition: 'counter == 3' }, /\[counter\]/], [{ hitCondition: 'often' }, /Hit count/], [{ logMessage: 'x {foo}' }, /foo/]]) {
      const r = await set(bp);
      assert.equal(r.verified, false);
      assert.match(r.message, text);
    }
    c.events.length = 0;
    await set({ logMessage: 'Counter {[counter]}, X {x}' });
    await c.req('continue', { threadId: 1 });
    let out;
    do out = await c.event('output'); while (out.category !== 'stdout');
    assert.match(out.output, /^Counter \$[0-9A-F]{2}, X \$[0-9A-F]{2}\n$/);
    assert.equal(out.line, 19);
    assert.ok(!c.events.some((e) => e.event === 'stopped'));
    await set({});
    await c.event('stopped');
    const vars = async (ref) => Object.fromEntries((await c.req('variables', { variablesReference: ref })).variables.map((v) => [v.name, v.value]));
    const vic = await vars(3);
    assert.equal(vic.Border, '5 Green');
    assert.equal(vic.Background, '6 Blue');
    assert.equal(vic.Screen, '$0400');
    assert.equal(vic['Character set'], '$1000 (ROM)');
    assert.match(vic.Size, /^40 columns, 25/);
    assert.match((await vars(4))['Sprite 7'], /^off, x 0/);
    const inline = await c.req('inlineValues', { expressions: ['[counter]', '[nosuchlabel]'] });
    assert.deepEqual(Object.keys(inline.values), ['[counter]']);
    assert.match(inline.registers, /^A \$05  X \$/);
    await c.close();
  });

  await test('Test file in the debugger: breakpoints, steps into and over the test, failure, restart', async () => {
    const own = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 're-debug.')), 'own.c64test');
    const text = `program ${file('demo.prg')}
setup
  set [counter] = 5
test "good"
  call count
  expect [counter] == 6
  run to loop
  run 2 frames
test "bad"
  call count x=1
  expect [counter] == 9
`;
    fs.writeFileSync(own, text);
    const start = async (name, testLines, codeLines = []) => {
      const c = new Client();
      await c.req('initialize', {});
      await c.req('launch', { test: { file: own, name } });
      await c.event('initialized');
      const t = await c.req('setBreakpoints', { source: { path: own }, breakpoints: testLines.map((line) => ({ line })) });
      await c.req('setBreakpoints', { source: { path: file('demo.asm') }, breakpoints: codeLines.map((line) => ({ line })) });
      await c.req('configurationDone');
      return [c, t.breakpoints.map((b) => b.verified && b.line)];
    };
    const where = async (c) => (await c.top()).slice(0, 2).map((f) => `${f.name}:${f.line}`);
    const result = async (c) => { const e = await c.event('retroEmulator.test'); return [e.event, e.name, e.line, e.message]; };

    // Without breakpoints: runs through and ends.
    const [quiet] = await start('good', []);
    assert.deepEqual((await result(quiet)).slice(0, 2), ['passed', 'good']);
    await quiet.event('terminated');
    assert.ok(!quiet.events.some((e) => e.event === 'stopped'));
    await quiet.close();

    // Line 4 is the head of the test: next step. Line 10 belongs to the other test.
    const [c, lines] = await start('good', [4, 10], [20]);
    assert.deepEqual(lines, [5, false]);
    assert.equal((await c.event('stopped')).reason, 'breakpoint');
    assert.deepEqual(await where(c), ['test "good":5', 'start:10']);
    assert.equal(await c.step('stepIn'), 'step');
    assert.deepEqual(await where(c), ['count:19', 'test "good":5']);
    assert.equal(await c.step('next'), 'breakpoint'); // there is one, too
    assert.equal(await c.line(), 20);
    assert.equal(await c.step('stepOut'), 'step'); // the RTS leads back to the test
    assert.deepEqual(await where(c), ['test "good":6', 'start:10']);
    await c.step('next');
    assert.deepEqual(await where(c), ['test "good":7', 'start:10']);
    await c.step('next'); // run to loop
    assert.deepEqual(await where(c), ['test "good":8', 'loop:5']);
    await c.req('continue', { threadId: 1 });
    assert.equal((await c.event('stopped')).reason, 'breakpoint'); // in the program, during "run 2 frames"
    assert.equal((await c.top())[0].line, 20);
    assert.equal((await c.top()).at(-1).name, 'test "good"');
    await c.req('setBreakpoints', { source: { path: file('demo.asm') }, breakpoints: [] });
    await c.req('continue', { threadId: 1 });
    assert.equal((await result(c))[0], 'passed');
    await c.close();

    // On the very first instruction of the called routine.
    const [first] = await start('good', [], [19]);
    assert.equal((await first.event('stopped')).reason, 'breakpoint');
    assert.deepEqual(await where(first), ['count:19', 'test "good":5']);
    await first.close();

    const [bad] = await start('bad', []);
    assert.deepEqual(await result(bad), ['failed', 'bad', 11, '[counter] == 9: is $06 (6)']);
    assert.equal((await bad.event('stopped')).reason, 'exception');
    assert.match((await bad.req('exceptionInfo', { threadId: 1 })).description, /is \$06 \(6\)\nexpected: \$09/);
    assert.deepEqual(await where(bad), ['test "bad":11', 'start:10']);
    assert.equal((await bad.req('evaluate', { expression: '[counter]' })).result, '$06 (6)');
    fs.writeFileSync(own, text.replace('== 9', '== 6'));
    await bad.req('restart', {});
    assert.equal((await result(bad))[0], 'passed');
    await bad.close();

    fs.writeFileSync(own, text.replace('call count x=1', 'call nowhere'));
    const wrong = new Client();
    assert.match((await wrong.raw('launch', { test: { file: own, name: 'bad' } })).message, /own\.c64test:10: Unknown: nowhere/);
    fs.rmSync(path.dirname(own), { recursive: true });
  });

  await test('Data breakpoints: who writes, read, condition, steps, rebuilt program, info', async () => {
    const c = new Client();
    await c.req('initialize', {});
    await c.req('launch', { program: file('demo.prg') });
    await c.event('initialized');
    const set = async (...list) => (await c.req('setDataBreakpoints', { breakpoints: list })).breakpoints.map((b) => b.verified || b.message);
    const stopped = async () => { const e = await c.event('stopped'); return [e.reason, e.text]; };
    // Set before the start: neither the memory test nor loading the program may stop.
    assert.deepEqual(await set({ dataId: 'counter:1', accessType: 'write' }, { dataId: 'gone:1' }), [true, 'Unknown: gone']);
    await c.req('configurationDone');
    assert.deepEqual(await stopped(), ['data breakpoint', 'counter ($082C) written: $00 → $01 by $081F count (demo.asm:19)']);
    assert.equal(await c.line(), 20); // halted behind the instruction
    const outputs = c.events.filter((e) => e.event === 'output').map((e) => [e.body.line, e.body.output]);
    assert.ok(outputs.some(([line, text]) => line === 19 && /written/.test(text)));
    await set({ dataId: 'counter:1', accessType: 'write', condition: 'new == 5 && old == 4' });
    await c.req('continue', { threadId: 1 });
    assert.match((await stopped())[1], /\$04 → \$05/);
    await set(); // the count belongs to the breakpoint and would go on
    await set({ dataId: 'counter:1', accessType: 'write', hitCondition: '3' });
    await c.req('continue', { threadId: 1 });
    assert.match((await stopped())[1], /\$07 → \$08/);
    // Stepping over the call that writes.
    await set({ dataId: '$082C:1', accessType: 'write' });
    await c.req('setBreakpoints', { source: { path: file('demo.asm') }, breakpoints: [{ line: 13 }] });
    await c.req('continue', { threadId: 1 });
    assert.equal((await stopped())[0], 'breakpoint');
    assert.equal(await c.step('next'), 'data breakpoint');
    await c.req('setBreakpoints', { source: { path: file('demo.asm') }, breakpoints: [] });
    // Border: the read half of nothing, only writes; the program sets it once per round.
    assert.deepEqual(await set({ dataId: '$D020:1', accessType: 'read' }), [true]);
    await c.req('continue', { threadId: 1 });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!c.events.some((e) => e.event === 'stopped'));
    await set({ dataId: '$D01F:2', accessType: 'write' });
    assert.match((await stopped())[1], /^\$D020 written: \$.. → \$05 by /);
    // What can be watched.
    const info = async (name, variablesReference, more = {}) => { const i = await c.req('dataBreakpointInfo', { name, variablesReference, ...more }); return [i.dataId, i.description]; };
    assert.deepEqual(await info('counter', 2), ['counter:1', 'counter ($082C)']);
    assert.deepEqual(await info('A', 1), [null, 'A is not in memory.']);
    assert.deepEqual(await info('Border', 3), ['$D020:1', '$D020']);
    assert.deepEqual(await info('0x0400', undefined, { asAddress: true, bytes: 40 }), ['$0400:40', '$0400, 40 bytes']);
    assert.deepEqual(await info('w[$0314]'), ['$0314:2', '$0314, 2 bytes']);
    assert.deepEqual(await info('[counter + 1]'), ['$082D:1', '$082D']);
    assert.equal((await info('0xFFFF', undefined, { asAddress: true, bytes: 2 }))[0], null);
    assert.match((await set({ dataId: 'counter:1', condition: 'nope' }))[0], /Unknown: nope/);
    // Restart: off while loading, then on again.
    await set({ dataId: 'counter:1', accessType: 'write' });
    await c.req('restart', {});
    c.events.length = 0;
    assert.match((await stopped())[1], /\$00 → \$01/);
    await set();
    await c.req('continue', { threadId: 1 });
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!c.events.some((e) => e.event === 'stopped'));
    await c.close();
  });

  await test('Pause, continue, restart, disconnect; a stop in the KERNAL reports missing source', async () => {
    const c = new Client();
    await c.launch({ program: file('demo.prg'), stopOnEntry: true }, [], file('demo.asm'));
    await c.event('stopped');
    assert.equal((await c.raw('stepOut', { threadId: 1 })).success, true, 'SYS comes from the BASIC ROM');
    await c.req('pause', { threadId: 1 });
    assert.equal((await c.event('stopped')).reason, 'pause');
    await c.req('setInstructionBreakpoints', { breakpoints: [{ instructionReference: '0xFF48' }] });
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    assert.equal((await c.top())[0].source, undefined);
    assert.equal(c.noSource, 1);
    await c.req('setInstructionBreakpoints', { breakpoints: [] });
    await c.req('restart', {});
    assert.equal((await c.event('stopped')).reason, 'entry');
    assert.equal(await c.line(), 10);
    await c.close();
    const bad = new Client();
    assert.match((await bad.raw('launch', { program: file('missing.prg') })).message, /not found/);
  });
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
