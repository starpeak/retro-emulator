// Atari BASIC: our tokens against those of the ROM, the debugger with breakpoints in lines, tests, the example. With Altirra BASIC,
// and with the original one if it is installed.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { atariVariablesInLine, decimalBytes, decimalFrom, fromAtascii } = require('../out/atariBasic');
const { dialectOf, tokenize } = require('../out/basic');
const { planFor } = require('../out/build');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { programFor } = require('../out/manifest');
const { atariRoms, romFolder } = require('../out/roms');
const { screenRows } = require('../out/debug/screen');
const { runTestFile } = require('../out/test/runner');
const { Client } = require('./debug-client.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-atari-basic-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const atari = dialectOf({ machine: 'atari' });
const hex = (b) => Buffer.from(b).toString('hex');
const word = (b, at) => b[at] | (b[at + 1] << 8);

const roms = [['Altirra BASIC', path.join(dir, 'none')]];
if (atariRoms()['basic-c.rom']) roms.push(['Atari BASIC', romFolder()]); else console.log('--  without the original BASIC: npm run install:roms -- atari');

/** The tokens of a line without its number; undefined if there is a mistake. */
function ours(text) {
  const { program: p, mistakes } = tokenize(`10 ${text}`, atari);
  if (mistakes.length) return undefined;
  const at = word(p, 8) + 14 - word(p, 2);
  return hex(p.subarray(at + 2, at + p[at + 2]));
}

const LINES = `REM HELLO WORLD|REM  X|DATA 1,2, THREE ,"FOUR"|DIM A$(20),B(3,4),C(5)|A$="HI":A$(3,4)="XY":D$=A$(1,1)|LET X=5+3*(2-1)^2/4
  IF X<=5 AND A$<>"NO" THEN PRINT "OK";X,B(1,2)|IF NOT X THEN 100|FOR I=1 TO 10 STEP 0.5:NEXT I|FORI=1TO3|PRINTER=5|LETTER=5|ENDE=1|GETX=1
  IFA=1THENPRINT"X"|A=INTER|INT=5|NOT=5|A=NOTB(1)|ANDY=1|A=B ANDC|ON X GOTO 10,20,30:ON X+1 GOSUB 100|? #6;"A";:PRINT #6:?|READ X,A$:RESTORE 100:RESTORE
  OPEN #1,4,0,"K:":GET #1,X:PUT #1,65:CLOSE #1|POKE 710,PEEK(711)+INT(RND(0)*16):SOUND 0,121,10,8|GRAPHICS 7+16:COLOR 1:PLOT 0,0:DRAWTO 10,1.5E-3
  SETCOLOR 2,3,4:POSITION 2,3:LOCATE 1,2,X:TRAP 40000:DEG:RAD|X=USR(1536,ADR(A$),LEN(A$)):A$=STR$(X):A$=CHR$(ASC("A")+1)
  C(3)=(A$="B")+(X=123456789)+(X>0)*(X<99)|INPUT A$,X:INPUT #1;A$:XIO 18,#6,0,0,"S:"|STOP:POP:END:RETURN|GO TO 10|LIST "D:X",1,2|LIST:LIST 10,20
  STATUS #1,X:NOTE #1,X,I|X=.5:X=1000:X=0.01:X=100:X=12345.678:X=1E10|X=1E98|X=1E99|X=1.23456789012|X=0.000123|X=1E|COM Z(2):LPRINT "X":CLR|PR.1|G.10|.HELLO|GR.8
  A$="X"+"Y"|X=(A$)|X=1+A$="B"|X=NOT A$="B"|X=1.2.3|DIM A|READ A(1),B$|INPUT A$(2)|NEXT A(1)|PRINT A B|PRINT "A" "B"|PRINT 1"A"|X=A(1)(2)|X==1
  A$=5|A=B$|PRINT A(1,2|PRINT A)|SO.0,1,2,3|? "ABC|:PRINT|PRINT ::PRINT|1A=2|A%=1|PRINT TAB(5)`.split(/\||\n\s*/);

const SOURCE = `; no line of the program
10 dim a(3,2),t$(20),u$(20):counter=1.5:i=-7
20 t$="Hello":u$=t$:u$(6)="!"
30 for i=1 to 3:gosub 100:next i
40 a(2,1)=42:b=0.1
50 for t=1 to 100:next t
60 print "done":goto 60

100 x=x+i
110 for k=1 to 2:gosub 200:next k:return
200 y=x*2:if y=2 then z=5:z=z+1
210 return
`;
const LINE = Object.fromEntries(SOURCE.split('\n').map((l, i) => [parseInt(l), i + 1]));
const write = (name, text) => { const file = path.join(dir, name); fs.writeFileSync(file, text); return file; };

const run = async (file) => { const results = []; await runTestFile(nodeCores, file, undefined, (e) => { if (e.event !== 'started') results.push(e); }); return results; };

(async () => {
  await test('Numbers, characters, variables in a line', () => {
    for (const [text, bytes] of [['1', '400100000000'], ['100', '410100000000'], ['-0.5', 'bf5000000000'], ['12345.678', '420123456780'], ['0', '000000000000'], ['1e-99', '000000000000']]) assert.equal(hex(decimalBytes(text)), bytes, text);
    assert.equal(decimalBytes('1e99'), undefined);
    for (const v of [1, -1, 0.1, 0.007, 1e30, -32768, 1234567.89, 1e-20]) assert.equal(decimalFrom(decimalBytes(String(v))), v);
    assert.equal(fromAtascii(Uint8Array.from([0x41, 0xc1, 0xc2, 0x61, 0x7d, 0x9b])), 'A{inv}AB{norm}a{clear}{$9b}');
    assert.equal(ours('? "{clear}{2 down}{down*2}{$05}{125}{inv}Ab{norm}c"'), '1212280f0a' + '7d1d1d1d1d057d' + 'c1e263' + '16');
    const names = (text) => atariVariablesInLine(text).map((v) => v.name + (v.array ? '()' : ''));
    assert.deepEqual(names('10 FORI=1TOAB:IF A THEN B$(I)=STR$(C(1)):REM Z'), ['I', 'AB', 'A', 'B$', 'I', 'C()']);
    assert.deepEqual(names('10 X=1E5+NOTB:DATA A,B'), ['X', 'B']);
  });
  await test('Mistakes name the line', () => {
    const { mistakes } = tokenize('10 END\n10 END\n20 A$=5\n30 READ A(1)\n40 FOR I=1\n50 ? "ä"\n60 ? "{foo}"\n32768 END', atari);
    assert.deepEqual(mistakes.map((m) => [m.line, m.message]), [
      [2, 'Line 10 exists twice.'], [3, 'A text is expected here, not a number.'], [4, 'Only a variable is possible here, no element.'], [5, 'TO is missing.'],
      [6, 'The Atari does not have the character "ä".'], [7, 'Unknown control code: {foo}'], [8, 'The highest line number is 32767.'],
    ]);
  });
  for (const [name, folder] of roms) {
    process.env.RETRO_EMULATOR_ROMS = folder;
    const original = name === 'Atari BASIC';
    await test(`${name}: the same tokens as from the ROM`, async () => {
      const { machine: m } = await Machine.start(nodeCores, { emulation: { machine: 'atari' } });
      const at = (addr) => word(m.core.readMemory(addr, 2), 0);
      const different = [];
      for (const text of LINES) {
        m.type(`NEW\n10 ${text}\n`);
        m.run(14);
        const [line, length] = [at(0x88), m.core.readMemory(at(0x88) + 2, 1)[0]];
        const data = m.core.readMemory(line, length);
        const rom = word(data, 0) === 10 && data[4] !== 0x37 ? hex(data.subarray(2)) : undefined; // $37: the ROM found a mistake
        if (rom !== ours(text)) different.push(text);
      }
      assert.deepEqual(different, []);
    });
    for (const model of original ? ['800XL', '800'] : ['800XL', '800', '130XE']) await test(`${name}, ${model}: breakpoints, steps, GOSUB, variables`, async () => {
      const own = fs.mkdtempSync(path.join(dir, 'p-'));
      const file = path.join(own, 'game.bas');
      fs.writeFileSync(file, SOURCE);
      fs.writeFileSync(path.join(own, 'retro.json'), JSON.stringify({ machine: 'atari', model }));
      const program = programFor(file);
      assert.equal(path.basename(program), 'game.sav');
      assert.equal((await planFor(program).run()).code, 0);
      const c = new Client();
      const set = (list) => c.req('setBreakpoints', { source: { path: file }, breakpoints: list.map((l) => (typeof l === 'number' ? { line: LINE[l] } : { ...l, line: LINE[l.line] })) });
      const where = async () => (await c.top()).map((f) => f.name.replace('Line ', '')).join('<');
      const at = async () => { await c.event('stopped'); return where(); };
      const go = async () => { await c.req('continue', { threadId: 1 }); return at(); };
      const step = async (command) => { await c.step(command); return where(); };
      const value = async (expression) => (await c.req('evaluate', { expression, frameId: 1 })).result;
      await c.req('initialize', {});
      await c.req('launch', { program, stopOnEntry: true });
      await c.event('initialized');
      const { breakpoints } = await set([100, { line: 210, logMessage: 'x is {x}, a tenth {x*0.1}' }]);
      assert.deepEqual(breakpoints.map((b) => [b.verified, b.line]), [[true, LINE[100]], [true, LINE[210]]]);
      await c.req('configurationDone');
      assert.equal(await at(), '10');
      assert.equal(await go(), '100<30');
      assert.deepEqual((await c.top()).map((f) => f.line), [LINE[100], LINE[30]]);
      assert.equal(await step('next'), '110<30');
      assert.equal(await step('stepIn'), '200<110<30');
      assert.equal(await step('stepOut'), '110<30');
      assert.equal(await step('stepOut'), '30');
      assert.equal(await go(), '100<30');
      assert.deepEqual(c.events.filter((e) => e.event === 'output' && e.body.category === 'stdout').map((e) => e.body.output), ['x is 1, a tenth 0.1\n', 'x is 1, a tenth 0.1\n']);
      assert.deepEqual(await Promise.all(['i', 'x', 'counter', 't$', 'u$', 't$(2,3)', 'I*2+X', 'z'].map(value)), ['2', '1', '1.5', '"Hello"', '"Hello!"', '"el"', '5', '6']);
      await set([{ line: 200, condition: 'x=6 and k=2' }]);
      assert.equal(await go(), '200<110<30');
      assert.equal(await value('i'), '3');
      await set([50]);
      assert.equal(await go(), '50');
      assert.deepEqual(await Promise.all(['a(2,1)', 'a(1,2)', 'a(i-2,1)', 'b'].map(value)), ['42', '0', '42', '0.1']);
      const { scopes } = await c.req('scopes', { frameId: 1 });
      const all = async () => Object.fromEntries((await c.req('variables', { variablesReference: scopes[0].variablesReference })).variables.map((v) => [v.name, v]));
      const { COUNTER, U$, 'A(3,2)': array } = await all();
      assert.deepEqual([COUNTER.value, U$.value, array.value], ['1.5', '"Hello!"', '12 elements']);
      const elements = (await c.req('variables', { variablesReference: array.variablesReference })).variables;
      assert.deepEqual(elements.filter((v) => v.value !== '0').map((v) => [v.name, v.value]), [['A(2,1)', '42']]);
      const change = async (name, text, reference = scopes[0].variablesReference) => (await c.req('setVariable', { variablesReference: reference, name, value: text })).value;
      assert.deepEqual([await change('COUNTER', '-2.25'), await change('A(0,2)', '9', array.variablesReference), await value('counter'), await value('a(0,2)')], ['-2.25', '9', '-2.25', '9']);
      // The loop in one line is one step; a pause anywhere shows the line.
      assert.equal(await step('next'), '60');
      await set([]);
      await c.req('continue', { threadId: 1 });
      await new Promise((r) => setTimeout(r, 50));
      await c.req('pause', { threadId: 1 });
      assert.equal(await at(), '60');
      await c.req('restart');
      c.events.length = 0;
      await set([40]);
      let line = await at();
      while (line !== '40') line = await go();
      assert.equal(await value('x'), '6');
      await c.close();
    });
    await test(`${name}: test steps, the end of the program, a mistake while it runs`, async () => {
      write('sub.bas', '10 dim t$(9),h(3)\n20 t$="Abc":n=1\n30 end\n40 z=1/0\n100 for i=1 to 5:n=n+k:if n>20 then return\n110 next i:gosub 200:return\n200 m=n:return\n');
      write('retro.json', '{ "machine": "atari" }');
      const file = write('sub.c64test', `program sub.sav
test "calls"
  run to 20
  run to 30
  expect t$ == "abc"
  expect t$ != "x"
  set k = 2
  call 100
  expect n = 11 and m = 11
  set k = 100
  set h(2) = 0.5
  call 100
  expect n = 111 and m = 11 and h(2) = 0.5
  call 200
  expect m = 111
test "wrong"
  run to 30
  set q = 1
test "return"
  run to 20
  call 100 within 100 frames
  expect n = 2
`);
      const results = await run(file);
      assert.deepEqual(results.map((r) => [r.event, r.message]), [['passed', undefined], ['failed', 'The variable q does not exist yet.'], ['failed', 'n = 2: is 0']]);
      const { machine: m } = await Machine.start(nodeCores, { program: path.join(dir, 'sub.bas').replace('.bas', '.sav'), data: tokenize(fs.readFileSync(path.join(dir, 'sub.bas'), 'utf8'), atari).program });
      m.run(20);
      assert.equal(m.state().basic, undefined);
      m.type('GOTO 40\n');
      m.run(30);
      assert.match(screenRows(m.core).join('\n'), /error.* 11/i);
      assert.equal(m.state().basic, undefined);
    });
    await test(`${name}: the tests of the example`, async () => {
      const results = await run(path.join(__dirname, '..', 'examples', 'atari', 'demo-bas', 'demo.c64test'));
      assert.deepEqual([results.length, results.filter((r) => r.event !== 'passed')], [4, []]);
    });
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
