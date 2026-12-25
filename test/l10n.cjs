// Every text of the interface has a translation, and no translation is left over.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const json = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const placeholders = (s) => [...new Set(s.match(/\{\d+\}/g))].sort();
const test = (name, fn) => { fn(); console.log(`ok  ${name}`); };

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));
}
const keys = new Set();
const literals = [];
for (const file of sources(path.join(root, 'src'))) {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const at = (n) => `${path.relative(root, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  (function visit(n) {
    if (ts.isCallExpression(n) && n.expression.getText() === 't') {
      const [first, ...args] = n.arguments;
      assert.ok(ts.isStringLiteral(first), `${at(n)}: t() needs a literal`);
      assert.equal(args.length, placeholders(first.text).length, `${at(n)}: number of arguments`);
      keys.add(first.text);
    }
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) literals.push([at(n), n.text]);
    ts.forEachChild(n, visit);
  })(sf);
}

test('German bundle: complete, nothing left over, same placeholders', () => {
  const de = json('l10n/bundle.l10n.de.json');
  assert.deepEqual([...keys].filter((k) => !(k in de)), [], 'missing');
  assert.deepEqual(Object.keys(de).filter((k) => !keys.has(k)), [], 'left over');
  for (const [k, v] of Object.entries(de)) assert.deepEqual(placeholders(v), placeholders(k), k);
});

test('package.json: every %key% exists in both languages', () => {
  const used = [...fs.readFileSync(path.join(root, 'package.json'), 'utf8').matchAll(/"%([\w.]+)%"/g)].map((m) => m[1]).sort();
  const unique = [...new Set(used)];
  for (const f of ['package.nls.json', 'package.nls.de.json']) assert.deepEqual(Object.keys(json(f)).sort(), unique, f);
});

test('Source texts are English', () => {
  assert.deepEqual(literals.filter(([, s]) => /[äöüßÄÖÜ]|\b(der|die|das|nicht|kein|keine|und|ist)\b/.test(s)), []);
});

test('Translation is applied, English without a bundle', () => {
  const { setBundle, t } = require('../out/l10n');
  const { describeVic } = require('../out/debug/vic');
  const border = () => describeVic(new Uint8Array(0x10000), new Uint8Array(0x10000)).general[0];
  assert.deepEqual([border().name, border().value], ['Border', '0 Black']);
  setBundle(json('l10n/bundle.l10n.de.json'));
  assert.deepEqual([border().name, border().value], ['Rahmen', '0 Schwarz']);
  assert.equal(t('{0} is the address ${1}. Use [{0}] to read its content.', 'x', '10'), 'x ist die Adresse $10. Den Inhalt liest [x].');
  setBundle(undefined);
  assert.equal(t('Error: {0}', '{0}'), 'Error: {0}');
});
