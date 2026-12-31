// Cores from extensions of their own: which folder is taken, and that the packages have what is needed. Run: node test/packs.cjs
const assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { INTERFACE, coresFor, missingPack, packId } = require('../out/packs.js');
const { MACHINES, familyOf } = require('../out/core/libretro/machines.js');

const extensions = fs.mkdtempSync(path.join(os.tmpdir(), 're-packs-'));
const root = path.join(extensions, 'base-1.0.0');
const add = (folder, version = INTERFACE, core = 'puae') => {
  const at = path.join(extensions, folder, 'cores');
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(extensions, folder, 'package.json'), JSON.stringify({ retroEmulator: { interface: version } }));
  fs.writeFileSync(path.join(at, `${core}.js`), '');
  return at;
};
const found = () => coresFor('amiga', { root, extensions });
const id = packId('amiga');
try {
  assert.equal(found(), undefined);
  assert.equal(coresFor('amiga', { root, extensions: path.join(extensions, 'missing') }), undefined);
  assert.match(missingPack('amiga'), new RegExp(id.replaceAll('.', '\\.')));
  console.log('ok  Without a pack: nothing, and its name in the message');

  const nine = add(`${id}-0.0.9`), ten = add(`${id}-0.0.10`);
  add(`${id}-extra-9.0.0`);
  add(`${id}-1.0.0`, INTERFACE + 1);
  assert.equal(found(), ten);
  console.log('ok  Newest version that fits, compared as numbers');

  fs.writeFileSync(path.join(extensions, '.obsolete'), JSON.stringify({ [`${id}-0.0.10`]: true }));
  assert.equal(found(), nine);
  console.log('ok  Not one that VS Code has removed');

  assert.equal(coresFor(Object.keys(MACHINES).find((m) => familyOf(m) === 'atari'), { root, extensions }), undefined);
  const own = path.join(root, 'media', 'cores');
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, 'puae.js'), '');
  assert.equal(found(), own);
  console.log('ok  Only for its own family; a core built here goes first');

  const packs = path.join(__dirname, '..', 'packs');
  for (const machine of Object.keys(MACHINES)) {
    const { retroEmulator, name } = JSON.parse(fs.readFileSync(path.join(packs, familyOf(machine), 'package.json'), 'utf8'));
    assert.ok(packId(familyOf(machine)).endsWith(`.${name}`), name);
    assert.equal(retroEmulator.interface, INTERFACE, name);
    assert.ok(retroEmulator.cores.includes(MACHINES[machine].core), `${name}: ${MACHINES[machine].core}`);
  }
  console.log('ok  Every computer has its core in the pack of its family');
} finally { fs.rmSync(extensions, { recursive: true, force: true }); }
