// MCP server as a process of its own over stdin and stdout.
'use strict';
const assert = require('assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const demo = path.join(root, 'examples', 'c64', 'demo-asm', 'demo.prg');
const fixture = path.join(__dirname, 'fixtures', 'demo.prg');
const lines = fs.readFileSync(path.join(root, 'examples', 'c64', 'demo-asm', 'demo.asm'), 'utf8').split('\n');
const lineOf = (text) => lines.findIndex((l) => l.startsWith(text)) + 1;

const child = spawn(process.execPath, [path.join(root, 'out', 'mcp', 'server.js')], { cwd: '/', stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let rest = '';
child.stdout.setEncoding('utf8').on('data', (d) => {
  const parts = (rest + d).split('\n');
  rest = parts.pop();
  for (const p of parts) { const m = JSON.parse(p); waiting.get(m.id)(m); waiting.delete(m.id); } // throws on foreign output
});
let id = 0;
const rpc = (method, params) => new Promise((r) => { waiting.set(++id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const raw = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
const call = async (name, args) => { const r = await raw(name, args); assert.ok(!r.isError, `${name}: ${r.content[0].text}`); return r.content[0].text ?? r.content[0]; };
const fails = async (name, args, text) => { const r = await raw(name, args); assert.equal(r.isError, true, r.content[0].text); assert.match(r.content[0].text, text); };
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };

(async () => {
  await test('Protocol: initialize, tool list, errors', async () => {
    const { result } = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(result.protocolVersion, '2025-06-18');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const { tools } = (await rpc('tools/list')).result;
    for (const t of tools) { assert.ok(t.description); assert.equal(t.inputSchema.type, 'object'); }
    assert.ok(tools.length >= 15);
    assert.equal((await rpc('nosuchmethod')).error.code, -32601);
    assert.equal((await rpc('tools/call', { name: 'toString' })).error.code, -32602);
    await fails('state', {}, /Call start first/);
    await fails('start', { programm: 'x' }, /Unknown argument/);
    await fails('start', { program: '/no/such/file.prg' }, /ENOENT/);
  });

  await test('BASIC: type, read the screen, save and return', async () => {
    await call('start', {});
    assert.match(await call('screen_text', {}), /\*\*\*\* COMMODORE 64 BASIC V2 \*\*\*\*/);
    await call('snapshot', { action: 'save' });
    await call('type', { text: '10 FOR I=1 TO 3:PRINT "HELLO";I*2:NEXT\nrun\n' });
    const text = await call('screen_text', {});
    assert.match(text, /HELLO 2 +\|\n\|HELLO 4 +\|\n\|HELLO 6/);
    await call('snapshot', { action: 'load' });
    await call('run', { frames: 5 });
    assert.doesNotMatch(await call('screen_text', {}), /HELLO/);
    await fails('type', { text: 'ab€' }, /This computer has no character/);
    await fails('type', { text: '{F9}' }, /Unknown key/);
    await call('type', { text: 'x{DEL}y' });
    assert.match(await call('screen_text', {}), /ABY|\|Y/);
    // Joystick 2 is at $DC00, pressed is 0.
    await call('joystick', { press: ['up', 'fire'], hold: true });
    assert.match(await call('evaluate', { expression: '[$dc00] & %10001' }), /^\$00/);
    await call('joystick', { press: [] });
    assert.match(await call('evaluate', { expression: '[$dc00] & %10001' }), /^\$11/);
  });

  await test('Debugging: entry, breakpoints, logpoints, steps, registers, memory', async () => {
    assert.match(await call('start', { program: fixture, stop_at_entry: true }), /Stopped at program start[^]*\$080E start \(demo\.asm:10\)[^]*> +10 +ldx #0/);
    assert.match(await call('breakpoints', { list: [{ at: 'demo.asm:19', condition: '[counter] == 5' }] }), /\$081F count \(demo\.asm:19\)/);
    assert.match(await call('run', { frames: 200 }), /Stopped at breakpoint/);
    assert.match(await call('evaluate', { expression: '[counter]' }), /^\$05/);
    assert.match(await call('state', {}), /Calls \(estimated\): \$0815 loop/);
    await call('write_memory', { at: 'counter', bytes: [9] });
    assert.match(await call('step', { count: 2 }), /Path:[^]*inc counter[^]*jsr delay[^]*Step done/);
    assert.match(await call('read_memory', { at: 'counter', length: 1 }), /^\$082C {2}0A$/);
    assert.match(await call('step', { mode: 'out' }), /demo\.asm:14/);
    assert.match(await call('set_register', { name: 'x', value: '$42' }), /X \$42/);
    assert.match(await call('disassemble', { at: 'count', count: 2 }), /^count:\n +\$081F +EE 2C 08 +INC \$082C +; counter\n/);
    await call('breakpoints', { list: [{ at: 'count', log: 'Counter {[counter]}', hit: '% 100' }] });
    assert.match(await call('run', { frames: 100 }), /No stop after 100 frames[^]*Log \(last 50 of \d+\):\n +Counter \$/);
    assert.match(await call('breakpoints', { list: [{ at: 'counter', on: 'write' }, { at: '$0400', on: 'access', length: 40 }] }), /write to \$082C counter[^]*access to \$0400, 40 bytes/);
    assert.match(await call('run', {}), /Stopped at data breakpoint[^]*counter \(\$082C\) written: [^]* by \$081F count \(demo\.asm:19\)/);
    await call('breakpoints', { list: [{ at: 'counter', on: 'write', log: '{old} to {new}' }] });
    assert.match(await call('run', {}), /No stop[^]*\$.. to \$../);
    assert.match(await call('start', { program: fixture, breakpoints: [{ at: 'counter', on: 'write' }] }), /Stopped at data breakpoint[^]*\$00 → \$01/);
    await fails('breakpoints', { list: [{ at: 'counter', on: 'jump' }] }, /only execute/);
    await fails('breakpoints', { list: [{ at: 'nowhere' }] }, /Unknown: nowhere/);
    await fails('breakpoints', { list: [{ at: 'other.asm:3' }] }, /Available: demo\.asm/);
    await fails('write_memory', { at: '$0400', bytes: [256] }, /0 to 255/);
    await fails('run', { frames: 0 }, /allowed/);
  });

  await test('BASIC with source: built, lines, steps, variables, mistakes', async () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 're-mcp-'));
    try {
      const file = path.join(dir, 'game.bas');
      const write = (text) => fs.writeFileSync(file, text);
      write('10 dim a(3,2):t$="Hello"\n20 for i=1 to 3:gosub 100:next\n30 print x\n40 end\n100 x=x+i:a(i,2)=x\n110 poke 53280,i\n120 return\n');
      assert.match(await call('start', { program: file, stop_at_entry: true }), /^Built from game\.bas: game\.prg started on a C64\. BASIC: 7 lines with source\.\nStopped at program start[^]*BASIC line 10 \(game\.bas:1\)\nVariables: none\n[^]*> +1  10 dim/);
      assert.match(await call('breakpoints', { list: [{ at: '100', condition: 'i=2' }, { at: 'game.bas:7', log: 'x is {x}' }] }), /Set:\n  line 100 \(game\.bas:5\)\n  line 120 \(game\.bas:7\)/);
      assert.match(await call('run', {}), /Stopped at breakpoint[^]*x is 1\n[^]*BASIC line 100 \(game\.bas:5\) < line 20 \(game\.bas:2\)\nVariables: t\$ = "Hello", i = 2, x = 1, a\(3,2\): 12 elements \(a\(1,2\) = 1\)/);
      assert.match(await call('step', { count: 2 }), /Path:\n  line 100 \(game\.bas:5\)  100 x=x\+i:a\(i,2\)=x\n  line 110 [^]*Step done[^]*BASIC line 120/);
      assert.deepEqual([await call('evaluate', { expression: 'a(i,2)' }), await call('evaluate', { expression: 't$' }), await call('evaluate', { expression: 'x*2+1' }), await call('evaluate', { expression: '[$d020] & 15' })], ['3', '"Hello"', '7', '2']);
      assert.equal(await call('set_variable', { name: 'x', value: 10.5 }), 'x = 10.5');
      assert.match(await call('symbols', { filter: 'x' }), /^x = 10\.5$/);
      assert.match(await call('step', { mode: 'out' }), /BASIC line 20 /);
      assert.match(await call('step', { instruction: true }), /Step done/);
      assert.match(await call('breakpoints', { list: [{ at: '$d020', on: 'write' }] }), /write to \$D020/);
      assert.match(await call('run', {}), /Stopped at data breakpoint[^]*BASIC line 110 /);
      await call('breakpoints', { list: [{ at: '110', condition: 'a(i,2)>13' }] });
      assert.match(await call('run', {}), /No line of the BASIC program is running/);
      assert.match(await call('screen_text', {}), / 13\.5 [^]*READY\./);
      await fails('breakpoints', { list: [{ at: '105' }] }, /no line 105/);
      await fails('evaluate', { expression: 'zz' }, /does not exist yet/);
      await fails('set_variable', { name: 't$', value: 1 }, /cannot be changed/);
      assert.deepEqual(fs.readdirSync(dir), ['game.bas']);
      assert.match(await call('start', { program: file, machine: 'vic20', breakpoints: [{ at: 'line 30' }] }), /Built from[^]*on a VIC-20[^]*BASIC line 30 /);
      assert.match(await call('start', { program: path.join(dir, 'game.prg'), breakpoints: [{ at: '30' }] }), /Built from[^]*on a C64[^]*BASIC line 30 /);
      assert.match(await call('start', { program: file, breakpoints: [{ at: '$d020', on: 'write' }] }), /Stopped at data breakpoint[^]*BASIC line 110 [^]*i = 1/);
      write('10 print "{nonsense}"\n');
      const now = new Date(Date.now() + 2000);
      fs.utimesSync(file, now, now);
      await fails('start', { program: file }, /^(Error: )?game\.bas:1: /);
      await fails('set_variable', { name: 'x', value: 'a' }, /expected number/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  await test('Test files: result, failure with line, own C64', async () => {
    const before = await call('state', {});
    const file = path.join(__dirname, 'fixtures', 'demo.c64test');
    assert.match(await call('run_tests', { file }), /^5 passed, 0 failed\n/);
    assert.match(await call('run_tests', { file, names: ['every test starts from the same state'] }), /^1 passed, 0 failed\n/);
    assert.match(await call('run_tests', { file: '/no/such.c64test' }), /^0 passed, 1 failed\nERROR ENOENT/);
    assert.equal(await call('state', {}), before);
  });

  await test('Demo: stop at a source line on start, picture, sound, VIC', async () => {
    const line = lineOf('nextRow:') + 1;
    assert.match(await call('start', { program: demo, breakpoints: [{ at: `demo.asm:${line}` }] }), new RegExp(`Stopped at breakpoint[^]*demo\\.asm:${line}`));
    await call('breakpoints', { list: [] });
    const ran = await call('run', { frames: 200 });
    assert.ok(Number(/Peak volume (\d+) %/.exec(ran)[1]) > 20, ran);
    assert.match(await call('video', {}), /Sprite 0: on/);
    const shot = await call('screenshot', { scale: 1 });
    assert.equal(shot.mimeType, 'image/png');
    const png = Buffer.from(shot.data, 'base64');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [384, 272]);
    const raw = zlib.inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    assert.equal(raw.length, 272 * (384 * 3 + 1));
    assert.ok(new Set(raw).size > 10, 'several colours');
  });
  await test('C128: both pictures as screenshots and text', async () => {
    await call('start', { program: path.join(root, 'examples', 'c128', 'demo-asm', 'retro.json') });
    await call('run', { frames: 100 });
    const { content } = await raw('screenshot', { scale: 1 });
    const size = (c) => { const png = Buffer.from(c.data, 'base64'); return [png.readUInt32BE(16), png.readUInt32BE(20)]; };
    assert.deepEqual([content.length, size(content[0])], [2, [384, 272]]);
    assert.ok(size(content[1])[0] > 700);
    assert.match(await call('screen_text', {}), /TWO VIDEO CHIPS[^]*80 COLUMNS BY THE VDC/);
    await call('start', { program: path.join(root, 'examples', 'c128', 'demo-asm', 'demo.prg'), columns: 80 });
    assert.equal((await raw('screenshot', { scale: 1 })).content.length, 1);
    await fails('start', { columns: 60 }, /must be one of 40, 80, both/);
  });
  await test('Amiga: breakpoints before the program is in memory, steps, disassembly, custom chips', async () => {
    const program = path.join(root, 'examples', 'amiga', 'demo-asm', 'retro.json');
    const text = await call('start', { program, breakpoints: [{ at: 'showCube' }, { at: 'w[0]', on: 'write', log: 'x' }] });
    assert.match(text, /demo\.adf started on an Amiga 500, configuration "OCS \(A500\)"\. Symbols: demo\.dbg, \d+ labels/);
    assert.match(text, /Stopped at breakpoint[^]*PC \$\w+ showCube \(demo\.asm:\d+\)[^]*Calls \(estimated\): \$\w+ irq[^]*> +\d+  showCube: tst\.b ready\(a5\)/);
    assert.match(await call('evaluate', { expression: 'w[frame(a5)]' }), /^\$01 \(1\)/);
    assert.match(await call('disassemble', { at: 'irq', count: 2 }), /irq:\n  \$\w+  48E7FFFE +movem\.l d0-d7\/a0-a6,-\(a7\)\n  \$\w+  4BFA\w{4} +lea\.l \$\w+\(pc\),a5  ; END/);
    assert.match(await call('step', { mode: 'over', count: 3 }), /Path:\n  \$\w+ showCube \(demo\.asm:\d+\)  showCube: tst\.b ready\(a5\)  \| D0 /);
    assert.match(await call('breakpoints', { list: [{ at: 'draw(a5)', on: 'write', length: 2 }] }), /write to \$\w+/);
    assert.match(await call('run', { frames: 500 }), /Stopped at data breakpoint[^]*written: \$0000 → \$0001 by \$\w+ showCube/);
    assert.match(await call('video', {}), /^Custom chips\nMode: .*\nWindow: 320 x 256 from line 44\n[^]*INTENA: \$4020 VERTB INTEN\n/);
    assert.match(await call('copper', { count: 30 }), /^COP1LC:\n[^]*MOVE \$2C81,DIWSTRT\n[^]*; SPR0PT = \$\w{6}\n[^]*Lines 0 to 29 of \d+/);
    assert.match(await call('copper', { from: 500 }), /WAIT line 299[^]*  END\n/);
    await fails('copper', { from: 5000 }, /the list has \d+ lines/);
    const [, wait] = /(\$\w{6}) .*WAIT line 299/.exec(await call('copper', { from: 480 }));
    assert.equal(await call('breakpoints', { list: [{ at: wait, on: 'copper' }] }), `Set:\n  copper at ${wait}`);
    assert.match(await call('run', { frames: 5 }), /^Stopped by the copper after \d frames[^]*\nIt has executed \$\w{6}  WAIT line 299/);
    await call('breakpoints', { list: [] });
    assert.match(await call('blitter', {}), /^The picture before: \d+ blits\n[^]*clear +160 x 272 +D \$\w{6}-\w{6} modulo 20 {2}; \$\w{6} clearCube \(demo\.asm:\d+\)/);
    await fails('start', { program, breakpoints: [{ at: 'nowhere' }] }, /Unknown: nowhere/);
  });

  await test('Other machines: chosen, by model or by retro.json', async () => {
    assert.match(await call('start', { machine: 'vic20' }), /BASIC started on a VIC-20/);
    assert.match(await call('screen_text', {}), /\|\*{4} CBM BASIC V2 \*{4}\|/); // 22 columns
    await fails('copper', {}, /Only the Amiga/);
    await fails('blitter', {}, /Only the Amiga/);
    await fails('display_list', {}, /Only the Atari/);
    await fails('sprites', {}, /The VIC-20 has no sprites/);
    await fails('breakpoints', { list: [{ at: '$1000', on: 'antic' }] }, /only the Atari 400 to XE and the 5200 have ANTIC/);
    await fails('breakpoints', { list: [{ at: '$1000', on: 'copper' }] }, /only the Amiga has a copper/);
    assert.match(await call('video', {}), /^VIC\n[^]*Size: 22 columns, 23 rows/);
    await call('joystick', { press: ['fire'] });
    await fails('joystick', { press: ['fire'], port: 2 }, /The VIC-20 has only joystick port 1/);
    assert.match(await call('start', { model: '4032' }), /started on a PET 4032/);
    assert.match(await call('screen_text', {}), /COMMODORE BASIC 4\.0/);
    await fails('joystick', { press: ['fire'] }, /The PET 4032 has no joystick port/);
    assert.match(await call('start', { program: path.join(root, 'examples', 'plus4', 'demo-asm', 'retro.json') }), /demo\.prg started on a Plus\/4/);
    assert.match(await call('video', {}), /^TED\n/);
    await call('start', { program: path.join(root, 'examples', 'atari', 'demo-asm', 'retro.json') });
    assert.match(await call('display_list', { count: 5 }), /^Display list \$2C00:\n[^]*\$2C02  F0 +24  BLANK DLI +; 8 lines, interrupt in line 31\n.*MODE 7 LMS \$28C0[^]*Lines 0 to 4 of 153/);
    await fails('display_list', { from: 5000 }, /the list has 153 lines/);
    const { content: [players, sheet] } = await raw('sprites', { count: 3 });
    assert.match(players.text, /^4 on the screen, the first 3; the picture has them in this order, 8 per row:\nPlayer \d: x \d+, line \d+, 16 x 28, data \$3\w{3}.*, \$\w\w #\w{6}, double width\n/);
    assert.equal(players.text.split('\n').length, 4);
    assert.equal(Buffer.from(sheet.data, 'base64').toString('latin1', 1, 4), 'PNG');
    // Several colours of the VIC-II at once
    await call('start', { machine: 'c64' });
    await call('write_memory', { at: '$d020', bytes: [2, 5] });
    await call('run', { frames: 3 });
    const png = Buffer.from((await raw('screenshot', { scale: 1 })).content[0].data, 'base64');
    const picture = zlib.inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    const at = (x, y) => picture.toString('hex', y * (384 * 3 + 1) + 1 + x * 3, y * (384 * 3 + 1) + 4 + x * 3);
    assert.deepEqual([at(2, 2), at(192, 200)], ['814738', '67ab62']); // red, green
    await call('start', { program: path.join(root, 'examples', 'atari', 'demo-asm', 'retro.json') });
    await fails('breakpoints', { list: [{ at: '$2C02', on: 'copper' }] }, /only the Amiga has a copper/);
    assert.equal(await call('breakpoints', { list: [{ at: '$2C02', on: 'antic' }] }), 'Set:\n  display list at $2C02');
    assert.match(await call('run', { frames: 5 }), /^Stopped in the display list after \d frames[^]*\nANTIC begins with \$2C02  line 24: BLANK DLI/);
    assert.match(await call('display_list', { count: 4 }), /\n> \$2C02 /);
    await fails('start', { machine: 'zx81' }, /must be one of c64, scpu64, c128, vic20/);
    await fails('start', { machine: 'c64', model: 'A1200' }, /the C64 has C64, C64C, SX-64/);
    assert.match(await call('start', { model: 'A1200' }), /Kickstart started on an Amiga 1200\. No symbol file/);
    assert.match(await call('mouse', { dx: 20, dy: 10, buttons: ['left'] }), /No stop after 5 frames/);
    assert.match(await call('state', {}), /^PC \$[0-9A-F]{6}.*\nD0-7 .*\nA0-7 .*\nSR \$/);
    await fails('set_register', { name: 'x', value: '1' }, /The 68000 has no register x/);
    assert.match(await call('start', { machine: 'scpu64' }), /No debugger for this one yet/);
    await fails('state', {}, /There is no debugger for the C64 \+ SuperCPU yet/);
    await fails('mouse', { dx: 1, dy: 'x' }, /dy/);
    assert.match(await call('start', { program: path.join(root, 'examples', 'c64', 'demo-asm', 'retro.json'), configuration: 'C64C (SID 8580)' }), /demo\.prg started on a C64C, configuration "C64C \(SID 8580\)"/);
  });

})().then(() => { child.stdin.end(); child.on('exit', (c) => process.exit(c ?? 1)); }, (e) => { console.error(e); child.kill(); process.exit(1); });
