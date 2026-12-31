// Reproduces the webview in a normal browser: page on port 8641, resources on port 8642
// (foreign origin with CORS, like vscode-resource), same CSP as EmulatorPanel.ts.
// Run: node test/webview-server.cjs, then open http://127.0.0.1:8641. The host says what to start; here boot({ machine: 'vic20' })
// in the console does, and a C64 starts by itself. ?missing shows the page without ROMs.
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const RES = 'http://127.0.0.1:8642';

// Load EmulatorPanel with a minimal vscode replacement so that the real HTML is tested.
// Language as an argument: node test/webview-server.cjs de
const language = process.argv[2] ?? 'en';
const bundle = path.join(ROOT, 'l10n', `bundle.l10n.${language}.json`);
const l10n = { bundle: fs.existsSync(bundle) ? JSON.parse(fs.readFileSync(bundle, 'utf8')) : undefined };
require('../out/l10n').setBundle(l10n.bundle);
let html = '';
const fake = {
  ...require('./fake-vscode.cjs'),
  l10n,
  env: { language },
  ViewColumn: { Beside: -2 },
  Uri: { joinPath: (_b, ...p) => p.join('/'), file: (f) => f },
  window: {
    createWebviewPanel: () => ({
      webview: { cspSource: RES, asWebviewUri: (p) => `${RES}/${p}`, set html(v) { html = v; }, onDidReceiveMessage() {}, postMessage() {} },
      onDidDispose() {}, reveal() {},
    }),
  },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'vscode' ? fake : load(id, ...rest));
require('../out/panel/EmulatorPanel').EmulatorPanel.show('');

const nonce = /nonce="([^"]+)"/.exec(html)[1];
html = html.replace('<div id="app"', `<script nonce="${nonce}">window.hostMessages=[];window.acquireVsCodeApi=()=>({postMessage:(m)=>hostMessages.push(m),setState:(s)=>sessionStorage.setItem('state',JSON.stringify(s)),getState:()=>JSON.parse(sessionStorage.getItem('state'))??undefined});
window.boot=async(computer)=>{const files=await(await fetch('${RES}/roms/'+computer.machine)).json();const system=Object.fromEntries(Object.entries(files).map(([n,d])=>[n,Uint8Array.from(atob(d),(c)=>c.charCodeAt(0))]));window.postMessage({type:'boot',cores:'${RES}/media/cores/',computer,system},'*');};
addEventListener('load',()=>location.search==='?missing'?window.postMessage({type:'missing',name:'C64'},'*'):boot({machine:'c64'}));</script><div id="app"`);

http.createServer((_q, r) => { r.setHeader('Content-Type', 'text/html; charset=utf-8'); r.end(html); }).listen(8641, '127.0.0.1');

const TYPES = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.ttf': 'font/ttf' };
http.createServer((q, r) => {
  const rel = path.normalize(decodeURIComponent(new URL(q.url, RES).pathname)).slice(1);
  if (rel.startsWith('roms/')) {
    r.setHeader('Access-Control-Allow-Origin', '*');
    r.end(JSON.stringify(Object.fromEntries(Object.entries(require('../out/roms').romsFor(rel.slice(5)) ?? {}).map(([n, d]) => [n, Buffer.from(d).toString('base64')]))));
    return;
  }
  const ok = rel.startsWith('media/cores/') || rel.startsWith('out/webview/') || rel.startsWith('examples/');
  if (!ok || !fs.existsSync(path.join(ROOT, rel))) { r.statusCode = 404; r.end(); return; }
  r.setHeader('Access-Control-Allow-Origin', '*');
  r.setHeader('Content-Type', TYPES[path.extname(rel)] ?? 'application/octet-stream');
  fs.createReadStream(path.join(ROOT, rel)).pipe(r);
}).listen(8642, '127.0.0.1', () => console.log('ready: http://127.0.0.1:8641'));
