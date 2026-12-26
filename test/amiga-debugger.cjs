// Debugger for the 68000 family: programs that the operating system loads somewhere, on several CPUs.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DebugSession } = require('../out/debug/DebugSession');
const { HeadlessTarget } = require('../out/debug/HeadlessTarget');
const { M68000 } = require('../out/debug/cpu');
const { instruction68000 } = require('../out/debug/disasm68000');
const { evaluateExpression, parseExpression } = require('../out/debug/expression');
const { loadSymbols } = require('../out/debug/symbols');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { runTestFile } = require('../out/test/runner');

const root = path.join(__dirname, '..');
const demo = path.join(root, 'examples', 'amiga', 'demo-asm');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-amiga-debugger-'));
const at = (f) => path.join(dir, f);
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const lineOf = (text, part) => text.split('\n').findIndex((l) => l.includes(part)) + 1;

/** Boot block that loads a second part, which counts and has an interrupt in every picture. */
const SOURCE = `counter = 0                    ; variables behind a5
total   = 4
        dc.b "DOS",0
        dc.l 0,880
boot:   move.l a1,-(sp)
        move.l #END-MAIN+64,d0
        move.l #$10002,d1
        jsr -198(a6)            ; AllocMem
        move.l (sp)+,a1
        move.l d0,a4
        move.w #2,28(a1)
        move.l d0,40(a1)
        move.l #512,36(a1)
        move.l #1024,44(a1)
        jsr -456(a6)            ; DoIO
        jmp (a4)
        dcb.b 1024-*,0

        section MAIN
MAIN:   lea vectors(pc),a5
        jsr -30(a6)             ; Supervisor
        move.l d0,a4
        lea END(pc),a5
        lea $dff000,a6
        move.w #$7fff,$9a(a6)
        move.w #$7fff,$9c(a6)
        lea irq(pc),a0
        move.l a0,$6c(a4)
        move.w #$c020,$9a(a6)
loop:   moveq #3,d0
        bsr add
        bsr.s twice
        lea twice(pc),a2
        jsr (a2)
        bra.s loop
vectors: moveq #0,d0
        btst #0,297(a6)
        beq.s .no
        dc.w $4e7a,$0801        ; movec vbr,d0
.no:    rte
add:    add.l d0,total(a5)      ; d0 = how much
        addq.w #1,calls+2
        lea calls(pc),a1
        addq.w #1,(a1)
        rts
twice:  move.w value(pc),d1
        add.w d1,d1
        move.w d1,d2
        rts
irq:    move.w #$20,$dff09c
        move.w #$20,$dff09c
        addq.w #1,ticks-END(a5)
        rte
value:  dc.w 21
calls:  dc.w 0
ticks:  dc.w 0
bytes:  dc.b 1,2,3,4
        even
END:
`.replace('        addq.w #1,calls+2\n', ''); // absolute addresses do not work here

async function build(name, source) {
  const { assemble, bootDisk } = await import('../scripts/asm68k.mjs');
  const { code, debug } = assemble(source);
  fs.writeFileSync(at(`${name}.asm`), source);
  fs.writeFileSync(at(`${name}.adf`), bootDisk(code));
  fs.writeFileSync(at(`${name}.dbg`), JSON.stringify(debug(`${name}.asm`)));
}

/** Debug adapter client with a computer without a window. */
class Client {
  constructor(cores = nodeCores) {
    this.target = new HeadlessTarget(cores);
    this.seq = 1;
    this.events = [];
    this.waiting = [];
    this.replies = new Map();
    this.session = new DebugSession(this.target, (m) => this.receive(m), async (f) => fs.promises.readFile(f));
  }
  receive(m) {
    if (m.type === 'response') { this.replies.get(m.request_seq)(m); return; }
    this.events.push(m);
    this.waiting = this.waiting.filter((w) => !w(m));
  }
  async req(command, args) {
    const seq = this.seq++;
    const reply = new Promise((resolve) => this.replies.set(seq, resolve));
    void this.session.handle({ seq, type: 'request', command, arguments: args });
    const r = await reply;
    if (!r.success) throw new Error(r.message);
    return r.body;
  }
  next(event, filter = () => true) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no event ${event}; ${JSON.stringify(this.events.slice(-3))}`)), 40_000);
      this.waiting.push((m) => { if (m.event !== event || !filter(m)) return false; clearTimeout(timer); resolve(m.body); return true; });
    });
  }
  async stop(command, args = { threadId: 1 }) {
    const stopped = this.next('stopped');
    await this.req(command, args);
    return { ...(await stopped), frames: (await this.req('stackTrace', { threadId: 1 })).stackFrames };
  }
  async registers() { return Object.fromEntries((await this.req('variables', { variablesReference: 1 })).variables.map((v) => [v.name, v.value])); }
  async evaluate(expression) { return (await this.req('evaluate', { expression })).result; }
  dispose() { this.target.dispose(); }
}

(async () => {
  await build('count', SOURCE);

  await test('Instructions: usual syntax, targets, data', async () => {
    const one = (addr, bytes, raw) => { const i = instruction68000(addr, bytes, raw); return [i.text, i.target]; };
    assert.deepEqual(one(0x4000e, [0x61, 0, 0xff, 0xfe], '0004000e bsr.w #$fffe\n'), ['bsr.w $04000E', 0x4000e]);
    assert.deepEqual(one(0x40014, [0x51, 0xcb, 0xff, 0xf8], '00040014 dbf.w d3,#$fff8\n'), ['dbf.w d3,$04000E', 0x4000e]);
    assert.deepEqual(one(0x4001c, [0x41, 0xfa, 0xff, 0xf0], '0004001c lea.l (pc,$fff0),a0\n'), ['lea.l $04000E(pc),a0', 0x4000e]);
    assert.deepEqual(one(0x4003c, [8, 0x3a, 0, 3, 0xff, 0xce], '0004003c btst.b #$0003,(pc,$ffce)\n'), ['btst.b #$0003,$04000E(pc)', 0x4000e]);
    assert.deepEqual(one(0x4004c, [0x4c, 0xba, 0, 0xe, 0xff, 0xbe], '0004004c movem.w (pc,$ffbe),d1-d3\n'), ['movem.w $04000E(pc),d1-d3', 0x4000e]);
    assert.deepEqual(one(0x40020, [0x41, 0xfb, 0x10, 0xec], '00040020 lea.l (pc,d1.w,$ec=$0004000e),a0\n'), ['lea.l $04000E(pc,d1.w),a0', 0x4000e]);
    assert.deepEqual(one(0, [0x4e, 0xae, 0xfe, 0x38], '0004005c jsr (a6,-$01c8)\n'), ['jsr -$1C8(a6)', undefined]);
    assert.deepEqual(one(0, [0x41, 0xf0, 0x18, 0x10], '00040024 lea.l (a0,d1.l,$10),a0\n'), ['lea.l $10(a0,d1.l),a0', undefined]);
    assert.deepEqual(one(0, [0x41, 0xf9, 0, 0xdf, 0xf0, 0], '0004002c lea.l $00dff000,a0\n'), ['lea.l $DFF000,a0', 0xdff000]);
    assert.deepEqual(one(0, [0x2f, 0x3c, 0x12, 0x34, 0x56, 0x78], '00040036 move.l #$12345678,-(a7)\n'), ['move.l #$12345678,-(a7)', undefined]);
    assert.deepEqual(one(0, [0xa1, 0x23], '00040092 illegal \n'), ['dc.w $A123', undefined]);
  });

  await test('Expressions: big-endian, 32 bits, displacements, constants', async () => {
    const mem = Uint8Array.from({ length: 256 }, (_, i) => i);
    const scope = { labels: new Map([['buffer', 0x10]]), constants: new Map([['frame', 4]]), cpu: M68000 };
    const regs = { a5: 0x20, d0: 0xffffffff, d1: 0x12345678, sp: 0x40, pc: 0 };
    const run = (t) => evaluateExpression(parseExpression(t, scope), { reg: (n) => regs[n], read: (a, n) => mem.slice(a, a + n) }, M68000);
    assert.equal(run('frame'), 4);
    assert.equal(run('frame(a5)'), 0x24);
    assert.equal(run('-4(A5)'), 0x1c);
    assert.equal(run('w[frame(a5)]'), 0x2425);
    assert.equal(run('l[buffer]'), 0x10111213);
    assert.equal(run('[buffer+1]'), 0x11);
    assert.equal(run('d1.w'), 0x5678);
    assert.equal(run('D1.b + 1'), 0x79);
    assert.equal(run('d0 == -1'), 1);
    assert.equal(run('d0 & $ff000000'), 0xff000000);
    assert.throws(() => run('x'), /Unknown: x/);
    assert.throws(() => run('buffer(d0)'));
  });

  await test('Debug file: parts, unknown addresses at first; the one of the demo is up to date', async () => {
    const s = loadSymbols(at('count.dbg'));
    assert.deepEqual(s.sections.map((x) => x.name), ['boot', 'MAIN']);
    assert.equal(s.labels.size, 0);
    assert.equal(s.complete, false);
    assert.equal(s.constants.get('total'), 4);
    const line = lineOf(SOURCE, 'bsr add');
    assert.equal(s.addressesFor(at('count.asm'), line), undefined);
    assert.equal(s.expects(at('count.asm'), line), line);
    const both = s.located(0, [0x1000c]).located(1, [0x20000]);
    assert.ok(both.complete);
    assert.equal(both.labels.get('boot'), 0x1000c);
    assert.equal(both.labels.get('MAIN'), 0x20000);
    assert.equal(both.lineAt(both.addressesFor(at('count.asm'), line).addrs[0]).line, line);
    assert.equal(both.sizeOf('value'), 2);
    assert.equal(both.sizeOf('loop'), 0);
    const { assemble } = await import('../scripts/asm68k.mjs');
    const made = assemble(fs.readFileSync(path.join(demo, 'demo.asm'), 'utf8')).debug('demo.asm');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(demo, 'demo.dbg'), 'utf8')), made, 'npm run build:examples');
  });

  // One loop of the CPU emulation each: 68000, 68020, 68030, 68040.
  for (const [i, emulation] of [{ model: 'A500' }, { model: 'A1200' }, { model: 'A1200', cpu: '68030' }, { model: 'A4000' }].entries()) {
    const name = `${emulation.model}${emulation.cpu ? ` with ${emulation.cpu}` : ''}`;
    await test(`${name}: entry, breakpoints, steps, calls, interrupts, data breakpoints, snapshot`, async () => {
      const { machine: m, result } = await Machine.start(nodeCores, { program: at('count.adf'), emulation, entry: true });
      assert.equal(result.stop, 'entry');
      assert.equal(m.symbols.nearest(m.state().registers.pc), 'boot');
      const value = (t) => m.evaluate(t);
      const pc = () => m.state().registers.pc;
      const addr = (l) => m.symbols.labels.get(l);
      const line = () => m.symbols.lineAt(pc())?.line;

      // The first steps are in the boot block; AllocMem and DoIO are stepped over because they have no source.
      for (let n = 0; n < 11 && m.symbols.nearest(pc()) === 'boot'; n++) assert.equal(m.step('in', false).stop, 'step');
      assert.equal(line(), lineOf(SOURCE, 'jmp (a4)'));
      assert.equal(m.step('over', false).stop, 'step');
      assert.equal(line(), lineOf(SOURCE, 'MAIN:   lea'), 'from one part into the other');
      assert.ok(m.symbols.complete);

      m.setBreakpoints({ list: m.breakpoint(`count.asm:${lineOf(SOURCE, 'bsr add')}`), data: [] });
      assert.equal(m.run(100).stop, 'breakpoint');
      assert.equal(value('d0'), 3);
      const total = value('l[total(a5)]');

      // Into the subroutine, call list, out again
      assert.equal(m.step('in', false).stop, 'step');
      assert.equal(pc(), addr('add'));
      const [frame] = m.state().calls;
      assert.equal(frame.target, addr('add'));
      assert.equal(m.symbols.lineAt(frame.call).line, lineOf(SOURCE, 'bsr add'));
      assert.equal(m.step('out', false).stop, 'step');
      assert.equal(line(), lineOf(SOURCE, 'bsr.s twice'));
      assert.equal(value('l[total(a5)]'), total + 3);
      assert.equal(m.step('over', false).stop, 'step');
      assert.equal(line(), lineOf(SOURCE, 'lea twice(pc)'));
      assert.equal(value('d2'), 42);
      m.step('over', false);
      assert.equal(m.step('in', false).stop, 'step');
      assert.equal(pc(), addr('twice'), 'JSR (a2)');
      assert.equal(m.state().calls[0].ret, m.symbols.addressesFor(at('count.asm'), lineOf(SOURCE, 'bra.s loop')).addrs[0]);
      m.step('out', false);

      // Steps do not end in the interrupt, but it runs
      m.setBreakpoints({ list: m.breakpoint('loop').map((b) => ({ ...b, condition: { t: 'bin', op: '>', a: { t: 'reg', name: 'rasterLine' }, b: { t: 'num', v: 308 } } })), data: [] });
      assert.equal(m.run(5).stop, 'breakpoint');
      m.setBreakpoints({ list: [], data: [] });
      const ticks = value('w[ticks]');
      const seen = new Set();
      let steps = 0;
      while (value('w[ticks]') === ticks && steps++ < 20000) {
        assert.equal(m.step('in', false).stop, 'step');
        seen.add(line());
      }
      assert.equal(value('w[ticks]'), ticks + 1, 'an interrupt happened');
      assert.ok(![...seen].some((l) => l >= lineOf(SOURCE, 'irq:') && l < lineOf(SOURCE, 'value:')), 'and were skipped');

      // A breakpoint in the interrupt with a condition
      m.setBreakpoints({ list: m.breakpoint('irq', { condition: 'w[ticks] > 0' }), data: [] });
      assert.equal(m.run(5).stop, 'breakpoint');
      assert.equal(pc(), addr('irq'));
      assert.ok(value('sr') & 0x2000);
      assert.equal((value('sr') >> 8) & 7, 3);

      // Who writes there?
      m.setBreakpoints({ list: [], data: [m.dataBreakpoint('calls', 'write', 2)] });
      const calls = value('w[calls]');
      const written = m.run(5);
      assert.equal(written.stop, 'data');
      assert.deepEqual([written.access.addr, written.access.size, written.access.old, written.access.value], [addr('calls'), 2, calls, calls + 1]);
      assert.equal(m.symbols.lineAt(written.access.pc).line, lineOf(SOURCE, 'addq.w #1,(a1)'));
      m.setBreakpoints({ list: [], data: [m.dataBreakpoint('total(a5)', 'write', 4, { condition: 'new == old + 3' })] });
      const long = m.run(5);
      assert.equal(long.stop, 'data');
      assert.equal(long.access.size, 4);
      m.setBreakpoints({ list: [], data: [m.dataBreakpoint('value+1', 'read', 1)] });
      const read = m.run(5);
      assert.equal(read.access.write, false);
      assert.equal(m.symbols.lineAt(read.access.pc).line, lineOf(SOURCE, 'twice:'));

      // Registers, memory, a snapshot in the middle of a picture
      m.setBreakpoints({ list: m.breakpoint('twice'), data: [] });
      assert.equal(m.run(5).stop, 'breakpoint');
      m.saveSnapshot('here');
      const before = m.state().registers;
      m.core.writeRegister('d5', 0xdeadbeef);
      m.core.writeMemory(addr('value'), Uint8Array.of(0, 5), 'cpu');
      m.step('over', false);
      m.step('over', false);
      m.step('over', false);
      assert.equal(value('d2'), 10, 'the changed value');
      assert.equal(value('d5'), 0xdeadbeef);
      m.loadSnapshot('here');
      const after = m.state().registers;
      for (const r of ['pc', 'sr', 'sp', 'd0', 'd1', 'd5', 'a5', 'usp']) assert.equal(after[r], before[r], r);
      assert.equal(value('w[value]'), 21);

      const list = m.disassemble(addr('add'), -2, 5);
      assert.deepEqual(list.map((x) => m.symbols.lineAt(x.addr)?.line), [-2, -1, 0, 1, 2].map((d) => lineOf(SOURCE, 'add:') + d));
      assert.match(list[2].text, /^add\.l d0,\$4\(a5\)$/);
      if (i === 0) assert.throws(() => m.core.readMemory(0xffffffff, 2), RangeError);
    });
  }

  await test('Debug adapter: breakpoints wait for the program, variables, restart', async () => {
    const c = new Client();
    await c.req('initialize', { adapterID: 'c64' });
    const ready = c.next('initialized');
    await c.req('launch', { program: at('count.adf') });
    await ready;
    const source = { path: at('count.asm') };
    const line = lineOf(SOURCE, 'bsr add');
    const { breakpoints: [b] } = await c.req('setBreakpoints', { source, breakpoints: [{ line }] });
    assert.deepEqual([b.verified, b.line], [false, line]);
    const placed = c.next('breakpoint', (m) => m.body.breakpoint.verified);
    const stopped = c.next('stopped');
    await c.req('configurationDone');
    const { reason, breakpoint } = await placed;
    assert.deepEqual([reason, breakpoint.id, breakpoint.line], ['changed', b.id, line]);
    assert.equal((await stopped).reason, 'breakpoint');
    const { stackFrames } = await c.req('stackTrace', { threadId: 1 });
    assert.deepEqual([stackFrames[0].name, stackFrames[0].line, stackFrames[0].source.path], ['loop', line, at('count.asm')]);

    const r = await c.registers();
    assert.equal(r.D0, '$00000003 (3)');
    assert.match(r.SR, /^\$[0-9A-F]{4} t[Ss]0 /);
    assert.ok(r.A5 && r.USP && r.VBR && r.PC);
    const { scopes } = await c.req('scopes', { frameId: 1 });
    assert.deepEqual(scopes.map((s) => s.name), ['Registers', 'Symbols', 'Custom chips']);
    const symbols = (await c.req('variables', { variablesReference: 2 })).variables;
    assert.equal(symbols.find((v) => v.name === 'value').value, '$0015 (21)');
    assert.match(symbols.find((v) => v.name === 'loop').value, /^\$[0-9A-F]{6,8}$/);
    const chips = (await c.req('variables', { variablesReference: 3 })).variables;
    assert.match(chips.find((v) => v.name === 'INTENA').value, /^\$4020 VERTB INTEN$/);

    assert.match(await c.evaluate('total(a5)'), /^\$[0-9A-F]+: \$\w\w \(\d+\), word \$\w{4}, long \$\w{8}$/);
    assert.equal(await c.evaluate('w[value]'), '$15 (21)');
    assert.equal(await c.evaluate('d0'), '$00000003 (3)');
    assert.equal(await c.evaluate('total'), '$04 (4)');
    assert.deepEqual(Object.keys((await c.req('inlineValues', { expressions: ['w[value]', 'w[counter(a5)]', 'w[nothing]'] })).values), ['w[value]', 'w[counter(a5)]']);
    assert.equal((await c.req('setVariable', { variablesReference: 2, name: 'value', value: '$1234' })).value, '$1234 (4660)');
    await assert.rejects(c.req('setVariable', { variablesReference: 2, name: 'value', value: '65536' }));
    assert.equal((await c.req('setVariable', { variablesReference: 1, name: 'D3', value: '$89ABCDEF' })).value.slice(0, 9), '$89ABCDEF');

    const info = await c.req('dataBreakpointInfo', { name: 'calls', variablesReference: 2 });
    assert.deepEqual([info.dataId, info.accessTypes[0]], ['calls:2', 'write']);
    await c.req('setDataBreakpoints', { breakpoints: [{ dataId: 'calls:2', accessType: 'write' }] });
    const data = await c.stop('continue');
    assert.equal(data.reason, 'data breakpoint');
    assert.match(data.text, /^calls \(\$\w+\) written: \$0000 → \$0001 by \$\w+ add \(count\.asm:\d+\)$/);
    await c.req('setDataBreakpoints', { breakpoints: [] });

    const code = (await c.req('disassemble', { memoryReference: data.frames[0].instructionPointerReference, instructionOffset: -3, instructionCount: 8 })).instructions;
    assert.equal(code.length, 8);
    assert.ok(code.some((x) => x.symbol === 'add' || /add\.l d0/.test(x.instruction)));

    // The program is loaded again, maybe somewhere else: the breakpoint waits and comes back
    const again = c.stop('restart', {});
    await c.next('breakpoint', (m) => !m.body.breakpoint.verified);
    const second = await again;
    assert.deepEqual([second.reason, second.frames[0].line], ['breakpoint', line]);
    c.dispose();
  });

  await test('Debug adapter: stop at the start, attach to a running program, reset', async () => {
    const c = new Client();
    let ready = c.next('initialized');
    await c.req('launch', { program: at('count.adf'), stopOnEntry: true });
    await ready;
    const entry = await c.stop('configurationDone', {});
    assert.deepEqual([entry.reason, entry.frames[0].line], ['entry', lineOf(SOURCE, 'boot:')]);
    await c.req('disconnect', {});

    const running = new Client();
    await running.target.load(at('count.adf'));
    const { core, controller } = running.target;
    // It is in memory for a moment while it is loaded, too: wait until the CPU is in it.
    const main = loadSymbols(at('count.dbg')).sections[1];
    const runs = () => { const from = core.find(main.signature), { pc } = core.readRegisters(); return from !== undefined && pc >= from && pc < from + main.size; };
    for (let i = 0; !runs(); i++) {
      assert.ok(i < 800);
      await new Promise((r) => setTimeout(r, 50));
    }
    ready = running.next('initialized');
    await running.req('attach', { symbols: at('count.dbg') });
    await ready;
    const line = lineOf(SOURCE, 'addq.w #1,(a1)');
    const { breakpoints: [b] } = await running.req('setBreakpoints', { source: { path: at('count.asm') }, breakpoints: [{ line }] });
    assert.equal(b.verified, true);
    const hit = await running.stop('configurationDone', {});
    assert.deepEqual([hit.reason, hit.frames[0].line], ['breakpoint', line]);
    // The button "Reset" of the tab: found again, wherever it is loaded then
    const placed = running.next('breakpoint', (m) => m.body.breakpoint.verified);
    const again = running.next('stopped');
    core.writeMemory(running.session.symbols.labels.get('MAIN'), new Uint8Array(256), 'cpu');
    controller.resume();
    core.reset(true);
    controller.lookForSections();
    await placed;
    assert.equal((await again).reason, 'breakpoint');
    running.dispose();
  });

  await test('Tests run on the Amiga, in the test run and in the debugger', async () => {
    fs.writeFileSync(at('count.c64test'), `program count.adf
setup
  set d5 = 0
test "adds to the total"
  run to loop
  set w[calls] = 0
  set a5 = END
  set l[total(a5)] = $ffff
  call add d0=5 a1=0
  expect l[total(a5)] == $10004
  expect w[calls] == 1
  expect cycles < 1000
test "fails"
  set w[value] = 4
  call twice
  expect d2.w == 9
test "in every picture"
  run to loop
  run 10 frames
  expect w[ticks] > 8
  expect w[ticks] < 12
`);
    const events = [];
    await runTestFile(nodeCores, at('count.c64test'), undefined, (e) => events.push(e));
    const brief = events.filter((e) => e.event !== 'started').map((e) => `${e.event} ${e.name ?? e.message} ${e.event === 'failed' ? `${e.line} ${e.expected} ${e.actual} ${/^PC \$\w+ MAIN .*D0-7 /.test(e.state)}` : ''}`.trim());
    assert.deepEqual(brief, ['passed adds to the total', 'failed fails 16 $09 (9) $08 (8) true', 'passed in every picture']);

    const c = new Client();
    const result = c.next('retroEmulator.test');
    const ready = c.next('initialized');
    await c.req('launch', { test: { file: at('count.c64test'), name: 'fails' } });
    await ready;
    await c.req('setBreakpoints', { source: { path: at('count.asm') }, breakpoints: [{ line: lineOf(SOURCE, 'add.w d1,d1') }] });
    const inside = c.next('stopped');
    await c.req('configurationDone');
    assert.equal((await inside).reason, 'breakpoint');
    const { stackFrames } = await c.req('stackTrace', { threadId: 1 });
    assert.deepEqual(stackFrames.slice(0, 2).map((f) => f.name), ['twice', 'test "fails"']);
    const failed = await c.stop('continue');
    assert.equal(failed.reason, 'exception');
    assert.equal((await result).event, 'failed');
    c.dispose();
  });

  fs.rmSync(dir, { recursive: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
