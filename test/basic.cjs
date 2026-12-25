// BASIC from text to a program: tokens, control codes, mistakes; the programs start on the emulated computers.
'use strict';
const assert = require('assert/strict');
const { dialectOf, tokenize } = require('../out/basic');

const test = async (name, fn) => { await fn(); console.log(`ok  ${name}`); };
const on = (machine, more) => dialectOf({ machine, ...more });
/** The bytes of the first line behind its number. */
const line = (text, dialect = on('c64')) => { const r = tokenize(`10 ${text}`, dialect); assert.deepEqual(r.mistakes, []); return Buffer.from(r.program.subarray(6, -3)).toString('hex'); };
const wrong = (text) => tokenize(text, on('c64')).mistakes.map((m) => [m.line, m.message]);

(async () => {
  await test('Lines are linked, start and version depend on the computer', () => {
    assert.equal(Buffer.from(tokenize('10 print\r\n\n; left out\n20 goto10\n', on('c64')).program).toString('hex'), '0108' + '07080a009900' + '0f0814008931' + '3000' + '0000');
    assert.deepEqual([on('vic20'), on('vic20', { ramExpansion: 3 }), on('vic20', { ramExpansion: 8 }), on('c128'), on('pet', { model: '3032' }), on('pet'), on('plus4'), on('amiga')].map((d) => d && [d.version, d.address]),
      [['2', 0x1001], ['2', 0x401], ['2', 0x1201], ['7', 0x1c01], ['2', 0x401], ['4', 0x401], ['3.5', 0x1001], undefined]);
  });
  await test('Tokens as the ROM makes them, not in text, DATA and REM', () => {
    assert.equal(line('fori=1to9'), '8149b231a439');
    assert.equal(line('print"print"'), '99225052494e5422');
    assert.equal(line('?a'), '9941');
    assert.equal(line('data on,":":end'), '8320' + '4f4e2c223a22' + '3a80');
    assert.equal(line('rem to ö'), '8f20544f203f');
    assert.equal(line('pO1'), '9731');
    assert.equal(line('print#1:input#1:goto1'), '98313a84313a8931');
    assert.equal(line('PRINT"A"'), line('print"a"'));
    assert.equal(line('print"Ab~π"'), '9922c142ffff22');
    assert.equal(line('box:do', on('plus4')), 'e13aeb');
    assert.equal(line('bank1:pot(1):print', on('c128')), 'fe02313ace022831293a99');
    assert.equal(line('dopen#1', on('pet')), 'cd2331');
    assert.equal(line('dopen#1', on('pet', { model: '3032' })), '449f2331');
  });
  await test('Control codes: names, numbers, repeated, other colours of the C16', () => {
    assert.equal(line('"{clr}{CLR}{3 down}{down*2}{$05}{147}{reverse on}{light blue}"'), '22' + '9393' + '111111' + '1111' + '05' + '93' + '12' + '9a' + '22');
    assert.deepEqual([line('"{pink}"'), line('"{pink}"', on('c16'))], ['229622', '229722']);
  });
  await test('Mistakes name the line', () => {
    assert.deepEqual(wrong('10 end\nend\n10 end\n5 end\n64000 end\n20 ?"{foo}"\n30 ?"{clr"\n40 ?"ä"\n50 ?"' + 'x'.repeat(260)), [
      [2, 'The line has no number.'], [3, 'Line 10 exists twice.'], [4, 'Line 5 has to be before line 10.'], [5, 'The highest line number is 63999.'],
      [6, 'Unknown control code: {foo}'], [7, 'Unknown control code: {clr"'], [8, 'Commodore computers do not have the character "ä".'], [9, 'The line is too long: 262 bytes, at most 250.'],
    ]);
  });
})().catch((e) => { console.error(e); process.exit(1); });
