// Variables of C programs: types, places, call list, changing them, conditions. The program is fixtures/locals.c.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { DebugSession } = require('../out/debug/DebugSession');
const { HeadlessTarget } = require('../out/debug/HeadlessTarget');
const { nodeCores } = require('../out/headless/nodeCores');
const { createTools } = require('../out/mcp/tools');

const fixtures = path.join(__dirname, 'fixtures');
const SOURCE = path.join(fixtures, 'locals.c');
const lines = fs.readFileSync(SOURCE, 'utf8').split('\n');
const lineOf = (part) => lines.findIndex((l) => l.includes(part)) + 1;
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };

/** Debug adapter with a computer without a window. */
class Client {
  constructor() {
    this.target = new HeadlessTarget(nodeCores);
    this.seq = 1;
    this.replies = new Map();
    this.waiting = [];
    this.session = new DebugSession(this.target, (m) => {
      if (m.type === 'response') this.replies.get(m.request_seq)(m);
      else this.waiting = this.waiting.filter(([event, resolve]) => event !== m.event || resolve(m.body));
    }, async (f) => fs.promises.readFile(f));
  }
  async req(command, args = {}) {
    const seq = this.seq++;
    const reply = new Promise((resolve) => this.replies.set(seq, resolve));
    void this.session.handle({ seq, type: 'request', command, arguments: args });
    const r = await reply;
    if (!r.success) throw new Error(r.message);
    return r.body;
  }
  next(event) { return new Promise((resolve) => this.waiting.push([event, (body) => { resolve(body); return false; }])); }
  async start(program, breakpoints) {
    const ready = this.next('initialized');
    await this.req('launch', { program: path.join(fixtures, program) });
    await ready;
    await this.breakpoints(breakpoints);
    return this.go('configurationDone');
  }
  breakpoints(breakpoints) { return this.req('setBreakpoints', { source: { path: SOURCE }, breakpoints }); }
  async go(command = 'continue') {
    const stopped = this.next('stopped');
    await this.req(command, { threadId: 1 });
    await stopped;
    this.frames = (await this.req('stackTrace', { threadId: 1 })).stackFrames;
    return this.frames;
  }
  async locals(frame) {
    const { scopes } = await this.req('scopes', { frameId: this.frames[frame].id });
    assert.deepEqual([scopes[0].name, scopes[0].presentationHint], ['Locals', 'locals']);
    this.scope = scopes[0].variablesReference;
    return this.open(this.scope);
  }
  async open(variablesReference, more) {
    const { variables } = await this.req('variables', { variablesReference, ...more });
    return Object.fromEntries(variables.map((v) => [v.name, v]));
  }
  async evaluate(expression, frame = 0) { return (await this.req('evaluate', { expression, frameId: this.frames[frame].id })).result; }
  dispose() { this.target.dispose(); }
}
const values = (list) => Object.fromEntries(Object.entries(list).map(([k, v]) => [k, v.value.replace(/\$2[0-9A-F]{5}\b/g, '$…')]));
const where = (frames) => frames.slice(0, 4).map((f) => `${f.name}:${f.line}`);

(async () => {
  await test('Locals of every kind, exact call list, inlined function, hidden name', async () => {
    const c = new Client();
    const frames = await c.start('amiga-locals', [{ line: lineOf('total += level') }, { line: lineOf('total += result') }]);
    const [inner, recursion, call] = [lineOf('total += level'), lineOf('return depth('), lineOf('sum += depth')];
    assert.deepEqual(where(frames).slice(0, 3), [`depth:${inner}`, `depth:${recursion}`, `main:${call}`]);
    assert.deepEqual(values(await c.locals(0)), { level: '1000 ($3E8)', node: '$…', calls: '2', small: '-1 ($FF)' });
    assert.deepEqual(values(await c.locals(1)), { node: '$…', level: '0', calls: '2', small: '0' });
    const main = await c.locals(2);
    assert.deepEqual(values(main), {
      i: '0', argc: '1', argv: '$…', none: 'NULL', letter: "65 'A'", half: '0.5', sum: '0', text: '$… "Hello, Amiga"',
      first: '{next: $…, kind: 120, mood: HAPPY, low: 2, middle: 64, minus: 6, points: [10, -20, 30]}',
      both: '{whole: 305419896, halves: [4660, 22136]}', grid: '[[1, 2, 3], [-4, 5, 6]]',
    });
    assert.deepEqual([main.first.type, main.grid.type, main.text.type, main.none.variablesReference], ['struct Node', 'WORD[2][3]', 'char *', 0]);
    // Opened: fields, bit fields, a pointer to the next structure, arrays in arrays
    const first = await c.open(main.first.variablesReference);
    assert.equal(first.mood.value, 'HAPPY (5)');
    const next = await c.open(first.next.variablesReference);
    assert.deepEqual(values(next), { next: 'NULL', kind: '7', mood: 'ANGRY (6)', low: '5', middle: '100 ($64)', minus: '-3 ($D)', points: '[-1, 2, -3]' });
    assert.equal(next.points.evaluateName, 'first.next->points');
    const row = await c.open((await c.open(main.grid.variablesReference))['[1]'].variablesReference);
    assert.deepEqual(values(row), { '[0]': '-4 ($FFFC)', '[1]': '5', '[2]': '6' });

    const inside = await c.go();
    assert.deepEqual(where(inside), [`twice:${lineOf('total += result')}`, `depth:${lineOf('return twice(')}`, `depth:${recursion}`, `main:${call}`]);
    assert.deepEqual(values(await c.locals(0)), { once: '-1 ($FFFFFFFF)', result: '-2 ($FFFFFFFE)' });
    assert.equal((await c.locals(1)).level.value, '1');

    // Expressions as under the mouse pointer, and with operators
    const text = async (e, frame = 3) => (await c.evaluate(e, frame)).replace(/\$2[0-9A-F]{5}\b/g, '$…');
    assert.equal(await text('first.next->points[2]'), '-3 ($FFFD)');
    await assert.rejects(text('grid[1][i + 0]'), /Unknown/); // no arithmetic in the brackets
    assert.equal(await text('grid[1][i]'), '-4 ($FFFC)');
    assert.equal(await text('*first.next'), '{next: NULL, kind: 7, mood: ANGRY, low: 5, middle: 100, minus: -3, points: [-1, 2, -3]}');
    assert.equal(await text('letter'), "65 'A'");
    await assert.rejects(text('small'), /Unknown: small/); // not in main
    assert.equal(await text('level', 1), '1');
    assert.equal(await text('level + 4', 1), '$05 (5)');
    assert.equal(await text('total'), '1000 ($3E8)');
    assert.equal(await text('l[total]'), '$03E8 (1000)');
    assert.equal(await text('level < 0', 1), '$00 (0)');

    // A long array comes in pieces.
    const big = (await c.req('variables', { variablesReference: 2 })).variables.find((v) => v.name === 'big');
    assert.deepEqual([big.indexedVariables, big.value], [300, '[0, 0, 0, 0, 0, 0, …]']);
    assert.deepEqual(Object.keys(await c.open(big.variablesReference, { start: 298, count: 100 })), ['[298]', '[299]']);

    const inline = await c.req('cValues', { frameId: c.frames[3].id, names: ['i', 'first', 'nothing', 'letter', 'total'] });
    assert.deepEqual(inline, { from: lineOf('int main('), values: { i: '0', letter: "65 'A'", total: '1000 ($3E8)' } });
    c.dispose();
  });

  await test('Change locals: number, sign, enum, bit field, item, float; what does not fit', async () => {
    const c = new Client();
    await c.start('amiga-locals', [{ line: lineOf('big[i] = i') }]);
    const main = await c.locals(0);
    const set = async (variablesReference, name, value) => (await c.req('setVariable', { variablesReference, name, value })).value;
    assert.equal(await set(c.scope, 'i', '-3'), '-3 ($FFFD)');
    assert.equal(await set(c.scope, 'half', '1.25'), '1.25');
    assert.equal(await set(main.first.variablesReference, 'mood', 'ANGRY'), 'ANGRY (6)');
    assert.equal(await set(main.first.variablesReference, 'middle', '127'), '127 ($7F)');
    assert.equal(await set(main.first.variablesReference, 'minus', '-8'), '-8');
    const first = await c.open(main.first.variablesReference);
    assert.equal(await set(first.points.variablesReference, '[1]', '$7F'), '127 ($7F)');
    assert.equal((await c.locals(0)).first.value.replace(/\$\w+/, '$…'), '{next: $…, kind: 120, mood: ANGRY, low: 2, middle: 127, minus: -8, points: [10, 127, 30]}');
    await assert.rejects(set(c.scope, 'i', '40000'), /does not fit/);
    await assert.rejects(set(main.first.variablesReference, 'low', '8'), /does not fit/);
    await assert.rejects(set(c.scope, 'grid', '1'), /cannot be changed/);
    // A data breakpoint on a field of a structure on the stack
    const info = await c.req('dataBreakpointInfo', { variablesReference: main.first.variablesReference, name: 'kind' });
    assert.match(info.dataId, /^\$[0-9A-F]+:1$/);
    c.dispose();
  });

  await test('Conditions and logpoints with names of C, also where the variable is in a register', async () => {
    for (const program of ['amiga-locals', 'amiga-locals-og']) {
      const c = new Client();
      await c.start(program, [{ line: lineOf('big[i] = i'), condition: 'i == 5 && total > 1000' }]);
      const { i } = await c.locals(0);
      assert.equal(i.value, '5', program);
      if (program.endsWith('og')) {
        // In a register: changing it reaches the program.
        assert.equal(i.memoryReference, undefined);
        assert.equal((await c.req('setVariable', { variablesReference: c.scope, name: 'i', value: '7' })).value, '7');
        assert.equal((await c.locals(0)).i.value, '7');
      }
      c.dispose();
    }
  });

  await test('MCP: locals and exact calls in the state, names of C in evaluate and conditions', async () => {
    const tools = createTools(nodeCores);
    const line = `locals.c:${lineOf('total += level')}`;
    const start = await tools.start.run({ program: path.join(fixtures, 'amiga-locals'), breakpoints: [{ at: line, condition: 'small == -3' }] });
    const text = /breakpoint/.test(start) ? start : await tools.run.run({ frames: 100 });
    assert.match(text, /Calls: .*depth .* < .*depth .* < .*main /);
    assert.match(text, /Locals of depth: LONG level = 1000 \(\$3E8\), struct Node \*node = \$\w+, UWORD calls = 6, BYTE small = -3 \(\$FD\)/);
    assert.match(await tools.evaluate.run({ expression: 'node->points[2]' }), /^-3 \(\$FFFD\) {2}WORD$/);
    assert.match(await tools.evaluate.run({ expression: 'w[calls]' }).catch((e) => e.message), /\$|Unknown/);
  });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
