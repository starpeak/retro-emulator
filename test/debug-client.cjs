// What VS Code does in a debug session, for tests of the debug adapter on a computer without a window.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const { DebugSession } = require('../out/debug/DebugSession');
const { HeadlessTarget } = require('../out/debug/HeadlessTarget');
const { nodeCores } = require('../out/headless/nodeCores');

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

module.exports = { Client };
