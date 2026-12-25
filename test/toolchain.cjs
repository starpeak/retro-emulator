// Installing the Amiga tools, with a small archive from a local server instead of the real one.
'use strict';
const assert = require('assert/strict');
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { AmigaDocs, readSfd } = require('../out/amigaDocs');
const { install, installAutodocs, installedAutodocs, installedBin, NDK, PACKAGES } = require('../out/toolchain');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-toolchain-test-'));
const test = async (name, fn) => { await fn(); console.log(`ok  ${name}`); };

/** Archive with one folder and these programs. */
function archive(name, programs) {
  const bin = path.join(dir, name, 'tools-1.0', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const p of programs) fs.writeFileSync(path.join(bin, p), '#!/bin/sh\n', { mode: 0o755 });
  execFileSync('tar', ['-cf', path.join(dir, `${name}.tar`), '-C', path.join(dir, name), 'tools-1.0']);
  return fs.readFileSync(path.join(dir, `${name}.tar`));
}

(async () => {
  const files = { good: archive('good', ['vasmm68k_mot', 'm68k-amigaos-gcc']), other: archive('other', ['vlink']) };
  const server = http.createServer((req, res) => {
    const data = files[req.url.slice(1)];
    if (req.url === '/slow') { res.write('x'); return; }
    res.writeHead(data ? 200 : 404).end(data);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const pack = (name, data = files[name] ?? Buffer.alloc(9)) => ({ url: `${base}/${name}`, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
  const storage = path.join(dir, 'with space');
  const none = new AbortController().signal;
  const left = () => fs.readdirSync(path.join(storage, 'amiga-tools'));

  await test('The packages have https addresses, checksums and sizes', () => {
    for (const p of [...Object.values(PACKAGES), NDK]) assert.ok(p.url.startsWith('https://') && /^[0-9a-f]{64}$/.test(p.sha256) && p.size > 8e6);
  });
  await test('Failures leave nothing behind: missing, wrong checksum, wrong content, no server, cancelled', async () => {
    await assert.rejects(install(storage, pack('missing'), none, () => {}), /HTTP 404/);
    await assert.rejects(install(storage, { ...pack('good'), sha256: '0'.repeat(64) }, none, () => {}), /checksum/);
    await assert.rejects(install(storage, pack('other'), none, () => {}), /expected programs/);
    await assert.rejects(install(storage, { ...pack('good'), url: 'http://127.0.0.1:1/' }, none, () => {}), /Download failed/);
    const abort = new AbortController();
    await assert.rejects(install(storage, pack('slow'), abort.signal, () => abort.abort()), { name: 'AbortError' });
    assert.deepEqual(left(), []);
    assert.equal(installedBin(storage), undefined);
  });
  await test('Installs, reports progress, can be repeated', async () => {
    for (let i = 0; i < 2; i++) {
      let part = 0;
      const bin = await install(storage, pack('good'), none, (p) => { part = p; });
      assert.equal(part, 1);
      assert.equal(installedBin(storage), bin);
      fs.accessSync(path.join(bin, 'vasmm68k_mot'), fs.constants.X_OK);
      assert.equal(left().length, 1);
    }
  });
  await test('Autodocs: unpacked by the lha of the tools, the tools stay', async () => {
    const lha = path.join(installedBin(storage), 'lha');
    const script = (doc) => fs.writeFileSync(lha, `#!/bin/sh\nfolder="\${1#xqw=}"\nmkdir "$folder/Autodocs"\ntest -f "$2" && echo x > "$folder/Autodocs/${doc}"\n`, { mode: 0o755 });
    script('other.doc');
    await assert.rejects(installAutodocs(storage, pack('good'), none, () => {}), /expected files/);
    assert.equal(installedAutodocs(storage), undefined);
    script('exec.doc');
    assert.equal(await installAutodocs(storage, pack('good'), none, () => {}), installedAutodocs(storage));
    assert.equal(left().length, 2);
    assert.ok(installedBin(storage));
  });
  await test('Functions of the system: offsets, registers, variants, description of the right library', () => {
    const sfd = path.join(dir, 'sfd');
    fs.mkdirSync(sfd);
    fs.writeFileSync(path.join(sfd, 'demo_lib.sfd'), `==id made for this test
==libname demo.library
==bias 30
==public
* a comment
LONG First( struct Thing *thing,
\tCONST UBYTE *name, LONG (*hook)(LONG a, LONG b) )
\t(A0,A1,D0)
==reserve 2
VOID Second() ()
==private
VOID\tList(struct Tag *tags)(a0)
==varargs
VOID ListTags(ULONG first, ...) (A0)
==public
APTR Last(VOID)()
==end
`);
    const list = readSfd(fs.readFileSync(path.join(sfd, 'demo_lib.sfd'), 'latin1'));
    assert.deepEqual(list.map((f) => [f.name, f.offset]), [['First', -30], ['Second', -48], ['List', -54], ['ListTags', -54], ['Last', -60]]);
    assert.deepEqual(list[0].parameters.map((p) => [p.name, p.register]), [['thing', 'A0'], ['name', 'A1'], ['hook', 'D0']]);
    assert.deepEqual(list[4].parameters, []);
    fs.writeFileSync(path.join(sfd, 'demo.doc'), 'TABLE OF CONTENTS\n\nother.class/First\n\fother.class/First      other.class/First\n\n  wrong\n\fdemo.library/First      demo.library/First\n\n   NAME\n\tFirst -- right\n\fdemo.library/List      demo.library/List\n\n  tags\n');
    const docs = new AmigaDocs(sfd, [path.join(dir, 'missing'), sfd]);
    const text = docs.describe('_LVOFirst');
    assert.match(text, /LONG First\(struct Thing \*thing, CONST UBYTE \*name, LONG \(\*hook\)\(LONG a, LONG b\)\)/);
    assert.match(text, /demo\.library, `-30\(a6\)`: A0 = thing, A1 = name, D0 = hook/);
    assert.match(text, /First -- right/);
    assert.doesNotMatch(text, /wrong/);
    assert.match(docs.describe('ListTags'), /tags\n```$/);
    assert.equal(docs.describe('nothing'), undefined);
  });
  fs.rmSync(dir, { recursive: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
