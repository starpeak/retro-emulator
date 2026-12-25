// BASIC in the debugger, on every computer that has one: breakpoints in lines, steps, GOSUB, variables.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DebugSession } = require('../out/debug/DebugSession');
const { HeadlessTarget } = require('../out/debug/HeadlessTarget');
const { nodeCores } = require('../out/headless/nodeCores');
const { planFor } = require('../out/build');
const { variablesInLine } = require('../out/basic');
const { floatBytes, floatFrom } = require('../out/debug/interpreter');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-basic-debugger-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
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

const SOURCE = `; the first line is no line of the program
10 dim a(3,2),n%(2):counter=1.5:i%=-7
20 t$="Hello":u$=t$+"!"
30 fori=1to3:gosub100:next
40 a(2,1)=42:n%(1)=5
50 fort=1to300:next
60 print"done":goto60

100 x=x+i
110 gosub200:return
200 y=x*2
210 return
`;
const LINE = Object.fromEntries(SOURCE.split('\n').map((l, i) => [parseInt(l), i + 1]));

async function start(machine, model, lines, more = {}) {
  const folder = fs.mkdtempSync(path.join(dir, 'p-'));
  const file = path.join(folder, 'game.bas');
  fs.writeFileSync(file, SOURCE);
  fs.writeFileSync(path.join(folder, 'retro.json'), JSON.stringify({ machine, model, program: 'game.prg' }));
  assert.equal((await planFor(path.join(folder, 'retro.json')).run()).code, 0);
  const c = new Client();
  await c.req('initialize', {});
  await c.req('launch', { program: path.join(folder, 'game.prg'), ...more });
  await c.event('initialized');
  const { breakpoints } = await c.req('setBreakpoints', { source: { path: file }, breakpoints: lines.map((l) => (typeof l === 'number' ? { line: LINE[l] } : { ...l, line: LINE[l.line] })) });
  await c.req('configurationDone');
  c.at = async () => { await c.event('stopped'); return c.where(); };
  c.where = async () => (await c.top()).map((f) => f.name.replace('Line ', '')).join('<');
  c.go = async () => { await c.req('continue', { threadId: 1 }); return c.at(); };
  c.step2 = async (command) => { await c.step(command); return c.where(); };
  c.value = async (expression) => (await c.req('evaluate', { expression, frameId: 1 })).result;
  c.set = (list) => c.req('setBreakpoints', { source: { path: file }, breakpoints: list });
  c.close = () => c.req('disconnect');
  return { c, breakpoints };
}

(async () => {
  await test('Names in a line, numbers of the ROM', () => {
    const names = (text, version = '2') => variablesInLine(text, version).map((v) => v.name + (v.array ? '()' : ''));
    assert.deepEqual(names('10 fori=1toab:ifathenprint"x"a$;b%(i):rem z'), ['i', 'ab', 'a', 'a$', 'b%()', 'i']);
    assert.deepEqual(names('10 data a,b:c=fn d(e)'), ['c', 'e']);
    assert.deepEqual(names('10 PRINT A$'), ['A$']);
    for (const v of [1, -1, 0.5, 1 / 3, 1e30, -32768, 0, 10, 1e-20]) assert.ok(Math.abs(floatFrom(floatBytes(v)) - v) <= Math.abs(v) * 1e-9, String(v));
    assert.equal(Buffer.from(floatBytes(10)).toString('hex'), '8420000000');
    assert.equal(floatBytes(1e39), undefined);
  });
  for (const [machine, model] of [['c64'], ['vic20'], ['plus4'], ['c16'], ['c128'], ['pet', '2001'], ['pet', '3032'], ['pet', '4032'], ['pet', '8032']]) {
    await test(`${machine} ${model ?? ''}`, async () => {
      const { c, breakpoints } = await start(machine, model, [100, 50]);
      assert.deepEqual(breakpoints.map((b) => [b.verified, b.line]), [[true, LINE[100]], [true, LINE[50]]]);
      assert.equal(await c.at(), '100<30');
      const top = await c.top();
      assert.deepEqual(top.map((f) => f.line), [LINE[100], LINE[30]]);
      assert.equal(await c.step2('next'), '110<30');
      assert.equal(await c.step2('stepIn'), '200<110<30');
      assert.equal(await c.step2('stepOut'), '110<30');
      assert.equal(await c.step2('stepOut'), '30');
      assert.equal(await c.go(), '100<30');
      assert.equal(await c.value('i'), '2');
      assert.deepEqual([await c.value('x'), await c.value('counter'), await c.value('i%'), await c.value('t$'), await c.value('u$'), await c.value('i*2+x')], ['1', '1.5', '-7', '"Hello"', '"Hello!"', '5']);
      await c.set([{ line: LINE[50] }]);
      assert.equal(await c.go(), '50');
      assert.deepEqual([await c.value('a(2,1)'), await c.value('a(1,2)'), await c.value('n%(1)'), await c.value('a(i%+9,1)')], ['42', '0', '5', '42']);
      const { scopes } = await c.req('scopes', { frameId: 1 });
      assert.equal(scopes[0].name, 'BASIC variables');
      const { variables } = await c.req('variables', { variablesReference: scopes[0].variablesReference });
      const of = (name) => variables.find((v) => v.name === name);
      assert.deepEqual([of('co').value, of('i%').value, of('u$').value, of('a(3,2)').value], ['1.5', '-7', '"Hello!"', '12 elements']);
      const elements = (await c.req('variables', { variablesReference: of('a(3,2)').variablesReference })).variables;
      assert.deepEqual(elements.filter((v) => v.value !== '0').map((v) => [v.name, v.value]), [['a(2,1)', '42']]);
      const set = (name, value, reference = scopes[0].variablesReference) => c.req('setVariable', { variablesReference: reference, name, value });
      assert.deepEqual([(await set('co', '-2.25')).value, (await set('i%', '300')).value, (await set('a(0,2)', '9', of('a(3,2)').variablesReference)).value], ['-2.25', '300', '9']);
      assert.deepEqual([await c.value('counter'), await c.value('i%'), await c.value('a(0,2)')], ['-2.25', '300', '9']);
      // The loop in one line is one step; a pause anywhere shows the line.
      assert.equal(await c.step2('next'), '60');
      await c.set([]);
      await c.req('continue', { threadId: 1 });
      await new Promise((r) => setTimeout(r, 50));
      await c.req('pause', { threadId: 1 });
      assert.equal(await c.at(), '60');
      assert.equal(await c.step2('next'), '60');
      // END instead of PRINT in the memory: afterwards there is no line any more, but the variables stay.
      const { data } = await c.req('readMemory', { memoryReference: '0x0400', count: 0x2400 });
      const print = Buffer.from(data, 'base64').indexOf(Buffer.concat([Buffer.from([0x99]), Buffer.from('"DONE"')]));
      assert.ok(print > 0);
      await c.req('writeMemory', { memoryReference: `0x${(0x400 + print).toString(16)}`, data: Buffer.from([0x80, 0x3a]).toString('base64') });
      await c.req('next', { threadId: 1 });
      await new Promise((r) => setTimeout(r, 100));
      await c.req('pause', { threadId: 1 });
      await c.event('stopped');
      assert.ok(!(await c.top()).some((f) => /^Line/.test(f.name)), await c.where());
      assert.equal(await c.value('counter'), '-2.25');
      await c.close();
    });
  }
  await test('Start of the program, conditions, counters and log messages', async () => {
    const { c } = await start('c64', undefined, [{ line: 200, condition: 'i=2 and x<>9' }, { line: 210, logMessage: 'x is {x}, half {x*2}' }], { stopOnEntry: true });
    assert.equal(await c.at(), '10');
    assert.equal(await c.go(), '200<110<30');
    assert.equal(await c.value('i'), '2');
    await c.set([{ line: LINE[100], hitCondition: '1', condition: 'i=3' }, { line: LINE[210], logMessage: 'x is {x}' }]);
    assert.equal(await c.go(), '100<30');
    assert.deepEqual(c.events.filter((e) => e.event === 'output' && e.body.category === 'stdout').map((e) => e.body.output), ['x is 1, half 2\n', 'x is 3\n']);
    const wrong = await c.set([{ line: LINE[100], condition: 't$="a"' }]);
    assert.match(wrong.breakpoints[0].message, /Only numbers/);
    assert.match((await c.raw('evaluate', { expression: 'zz' })).message, /does not exist/);
    await c.req('restart');
    c.events.length = 0;
    await c.set([{ line: LINE[40] }]);
    let where = await c.at();
    while (where !== '40') where = await c.go();
    assert.equal(await c.value('x'), '6');
    await c.set([{ line: LINE[60], condition: 'a(2,i-3)=42 and a(1,1)<>7 and counter=1.5 and n%(1)>4.5' }]);
    assert.equal(await c.go(), '60');
    await c.close();
  });
  await test('Debugging a test: breakpoints in both files, steps, call list, failure', async () => {
    const folder = fs.mkdtempSync(path.join(dir, 't-'));
    const [bas, file] = ['game.bas', 'game.c64test'].map((f) => path.join(folder, f));
    fs.writeFileSync(bas, SOURCE);
    fs.writeFileSync(file, 'program game.prg\ntest "t"\n  set i = 4\n  call 100\n  expect x == 4\n  run to 40\n  expect x == 7\n');
    assert.equal((await planFor(path.join(folder, 'game.prg')).run()).code, 0);
    const c = new Client();
    await c.req('initialize', {});
    await c.req('launch', { test: { file, name: 't' } });
    await c.event('initialized');
    await c.req('setBreakpoints', { source: { path: bas }, breakpoints: [{ line: LINE[200] }] });
    await c.req('setBreakpoints', { source: { path: file }, breakpoints: [{ line: 4 }] });
    await c.req('configurationDone');
    const where = async () => (await c.top()).map((f) => `${path.basename(f.source.path)}:${f.line}`).join(' < ');
    const [l10, l30, l100, l110, l200] = [10, 30, 100, 110, 200].map((n) => `game.bas:${LINE[n]}`);
    await c.event('stopped');
    assert.equal(await where(), `game.c64test:4 < ${l10}`);
    await c.step('stepIn');
    assert.equal(await where(), `${l100} < game.c64test:4`);
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    assert.equal(await where(), `${l200} < ${l110} < game.c64test:4`);
    await c.step('stepOut');
    assert.equal(await where(), `${l110} < game.c64test:4`);
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    assert.equal(await where(), `${l200} < ${l110} < ${l30} < game.c64test:6`);
    await c.req('setBreakpoints', { source: { path: bas }, breakpoints: [] });
    await c.req('continue', { threadId: 1 });
    await c.event('stopped');
    const { message, line, state } = c.events.find((e) => e.body?.event === 'failed' || e.body?.message)?.body ?? {};
    assert.deepEqual([line, message, state], [7, 'x == 7: is 10', `line 40 (${`game.bas:${LINE[40]}`})`]);
    await c.req('disconnect');
  });
  await test('Breakpoint beside the lines moves to the next one', async () => {
    const { c } = await start('c64', undefined, [60]);
    assert.equal(await c.at(), '60');
    const { breakpoints } = await c.set([{ line: 1 }, { line: LINE[60] + 1 }]);
    assert.deepEqual(breakpoints.map((b) => b.line), [LINE[10], LINE[100]]);
    await c.set([]);
    await c.close();
  });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
