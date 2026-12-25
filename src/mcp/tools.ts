// Tools of the MCP server. Answers are concise text, only screenshot returns an image.
import * as fs from 'fs';
import * as path from 'path';
import type { MemoryBank } from '../core/EmulatorCore';
import type { CoreFactory } from '../core/libretro/LibretroCore';
import { parseConditions } from '../debug/conditions';
import { flags } from '../debug/DebugSession';
import { disassembleRange, hex } from '../debug/disasm6502';
import { evaluateExpression, parseExpression } from '../debug/expression';
import type { BreakpointSpec, StepMode } from '../debug/protocol';
import { describeVic } from '../debug/vic';
import { DIRECTIONS, KEY_NAMES, Machine, type RunResult } from './Machine';
import { encodePng } from './png';

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Args = Record<string, any>; // validated by check()
interface Property { type: string; description?: string; enum?: string[]; items?: object; default?: unknown; minimum?: number; maximum?: number }
interface Tool {
  description: string;
  properties: Record<string, Property>;
  required?: string[];
  readOnly?: boolean;
  run(a: Args): Promise<string | Content[]> | string | Content[];
}

const MAX_FRAMES = 15000; // five minutes of C64 time
const FPS = 50;
const AT = 'Label, $address, expression (counter + 1) or source line (demo.asm:42)';
const BREAKPOINTS: Property = {
  type: 'array',
  description: 'Complete list, replaces all previous ones. An empty list deletes all.',
  items: {
    type: 'object',
    required: ['at'],
    properties: {
      at: { type: 'string', description: AT },
      condition: { type: 'string', description: 'e.g. a == $05 && [counter] > 3. [x] reads a byte, w[x] a word; a label alone is its address.' },
      hit: { type: 'string', description: '5 = from the fifth hit on, % 50 = every fiftieth' },
      log: { type: 'string', description: 'Logpoint: does not stop, writes this text. {expression} is replaced by its value.' },
    },
  },
};

export function createTools(factory: CoreFactory): Record<string, Tool> {
  let machine: Machine | undefined;
  const m = (): Machine => {
    if (!machine) throw new Error('No C64 is running. Call start first.');
    return machine;
  };

  // --- Addresses

  function address(at: string, on: Machine = m()): number[] {
    const line = /^(.+):(\d+)$/.exec(at.trim());
    if (line) {
      const files = [...new Set(on.symbols.ranges.map((r) => r.file))];
      const file = files.find((f) => f === line[1]) ?? files.find((f) => f.endsWith(path.sep + line[1]));
      if (!file) throw new Error(`No source file ${line[1]} in the symbols. Available: ${files.map((f) => path.basename(f)).join(', ') || 'none'}`);
      const found = on.symbols.addressesFor(file, Number(line[2]));
      if (!found) throw new Error(`${line[1]} has no code from line ${line[2]} on.`);
      return found.addrs;
    }
    const v = evaluate(at, on);
    if (v < 0 || v > 0xffff) throw new Error(`${at} is outside of memory.`);
    return [v];
  }

  function evaluate(text: string, on: Machine = m()): number {
    const regs = () => on.state().registers;
    return evaluateExpression(parseExpression(text, on.symbols.labels), { reg: (n) => regs()[n], byte: (a) => on.core.readMemory(a, 1)[0] });
  }

  const breakpoints = (list: Args[], on: Machine = m()): BreakpointSpec[] => list.flatMap((b) => {
    if (typeof b?.at !== 'string') throw new Error('Every breakpoint needs at.');
    const extra = parseConditions({ condition: b.condition, hitCondition: b.hit === undefined ? undefined : String(b.hit), logMessage: b.log }, on.symbols.labels);
    return address(b.at, on).map((addr) => ({ addr, ...extra }));
  });

  // --- Texts

  function place(addr: number): string {
    const { symbols } = m();
    const line = symbols.lineAt(addr);
    const name = symbols.nearest(addr);
    return `$${hex(addr, 4)}${name ? ` ${name}` : ''}${line ? ` (${path.basename(line.file)}:${line.line})` : ''}`;
  }

  function source(addr: number, around = 3): string[] {
    const line = m().symbols.lineAt(addr);
    if (!line || !fs.existsSync(line.file)) return listing(addr, 0, 5);
    const text = fs.readFileSync(line.file, 'utf8').split('\n');
    const from = Math.max(1, line.line - around);
    return text.slice(from - 1, line.line + around).map((t, i) => `${from + i === line.line ? '>' : ' '} ${String(from + i).padStart(4)}  ${t}`);
  }

  function listing(addr: number, offset: number, count: number): string[] {
    const { core, symbols } = m();
    const pc = m().state().registers.pc;
    return disassembleRange(core.readMemory(0, 0x10000), addr, offset, count).flatMap((i) => {
      if (!i) return [];
      const label = symbols.labelAt(i.addr);
      const target = i.target !== undefined && symbols.labelAt(i.target);
      const bytes = i.bytes.map((b) => hex(b, 2)).join(' ');
      return [...(label ? [`${label}:`] : []), `${i.addr === pc ? '>' : ' '} $${hex(i.addr, 4)}  ${bytes.padEnd(8)}  ${i.text}${target ? `  ; ${target}` : ''}`];
    });
  }

  function state(): string {
    const { registers: r, cycles, calls } = m().state();
    return [
      `PC ${place(r.pc)}`,
      `A $${hex(r.a, 2)}  X $${hex(r.x, 2)}  Y $${hex(r.y, 2)}  SP $${hex(r.sp, 2)}  ${flags(r.p)}  raster line ${r.rasterLine}, cycle ${r.rasterCycle}, total ${cycles}`,
      ...(calls.length ? [`Calls (estimated): ${calls.slice(0, 8).map((c) => place(c.call)).join(' < ')}`] : []),
      '',
      ...source(r.pc),
    ].join('\n');
  }

  const STOPS = { entry: 'Stopped at program start', breakpoint: 'Stopped at breakpoint', step: 'Step done', pause: 'Paused' };
  function report(r: RunResult): string {
    const log = r.log.slice(-50);
    return [
      `${r.stop ? STOPS[r.stop] : 'No stop'} after ${r.frames} frames (${(r.frames / FPS).toFixed(1)} s). Peak volume ${Math.round(r.peak * 100)} %.`,
      ...(log.length ? [`Log${log.length < r.log.length ? ` (last ${log.length} of ${r.log.length})` : ''}:`, ...log.map((l) => `  ${l}`)] : []),
      '',
      state(),
    ].join('\n');
  }

  /** Screen codes as text. Graphics characters become ▒, solid cells █. */
  function screenText(): string {
    const { core } = m();
    const vic = describeVic(core.readMemory(0xd000, 0x1000, 'io'), core.readMemory(0, 0x10000, 'ram'));
    const lower = (vic.chars & 0xfff) === 0x800;
    const char = (code: number): string => {
      const c = code & 0x7f;
      if (code === 0xa0) return '█';
      if (c === 0) return '@';
      if (c <= 26) return String.fromCharCode((lower ? 96 : 64) + c);
      if (c < 32) return '[£]↑←'[c - 27];
      if (c < 64) return String.fromCharCode(c);
      if (lower && c > 64 && c <= 90) return String.fromCharCode(c);
      return c === 0x60 ? ' ' : '▒';
    };
    const screen = core.readMemory(vic.screen, 1000, 'ram');
    const rows = Array.from({ length: 25 }, (_, y) => Array.from(screen.subarray(y * 40, y * 40 + 40), char).join('').trimEnd());
    const notes = [
      ...(vic.bitmap ? ['Note: the VIC is showing a bitmap right now, the text is not visible.'] : []),
      ...(vic.romChars ? [] : [`Custom character set at $${hex(vic.chars, 4)}, the characters may look different.`]),
    ];
    return [...notes, '+' + '-'.repeat(40) + '+', ...rows.map((r) => `|${r.padEnd(40)}|`), '+' + '-'.repeat(40) + '+'].join('\n');
  }

  const frames = { type: 'integer', minimum: 1, maximum: MAX_FRAMES } as const;

  return {
    start: {
      description: 'Starts a C64 without a window, with a program or at the BASIC prompt, and replaces the previous one. Returns once the program is running or stopped. The C64 is halted between calls; time only passes in run, type, joystick and step.',
      properties: {
        program: { type: 'string', description: 'Path to a PRG, D64, T64, TAP, CRT or P00. If omitted: BASIC.' },
        symbols: { type: 'string', description: 'Symbol file (.dbg from KickAssembler or cc65, VICE labels). If omitted, it is looked up next to the program.' },
        stop_at_entry: { type: 'boolean', description: 'Stop at the first instruction of the program' },
        breakpoints: BREAKPOINTS,
      },
      async run(a) {
        const { machine: next, result } = await Machine.start(factory, {
          program: a.program && path.resolve(a.program),
          symbols: a.symbols && path.resolve(a.symbols),
          entry: a.stop_at_entry,
          breakpoints: (on) => breakpoints(a.breakpoints ?? [], on),
        });
        machine = next;
        const symbols = next.symbolFile ? `Symbols: ${path.basename(next.symbolFile)}, ${next.symbols.labels.size} labels` : 'No symbol file';
        return `${next.program ? path.basename(next.program) : 'BASIC'} started. ${symbols}.\n${report(result)}`;
      },
    },
    run: {
      description: 'Runs the C64 for at most this many frames (50 per second), stops earlier at a breakpoint. Returns the reason for the stop, logpoint output, registers and source.',
      properties: { frames: { ...frames, description: 'frames, default 50', default: 50 } },
      run: (a) => report(m().run(a.frames ?? 50)),
    },
    breakpoints: {
      description: 'Sets breakpoints and logpoints.',
      properties: { list: BREAKPOINTS },
      required: ['list'],
      run(a) {
        const list = breakpoints(a.list);
        m().setBreakpoints(list);
        return list.length ? `Set:\n${list.map((b) => `  ${place(b.addr)}`).join('\n')}` : 'No breakpoints left.';
      },
    },
    step: {
      description: 'Single steps. One source line per step, one instruction where there is no source. Interrupts are skipped.',
      properties: {
        mode: { type: 'string', enum: ['over', 'in', 'out'], description: 'over: subroutines in one go (default), in: into them, out: until the return' },
        count: { type: 'integer', minimum: 1, maximum: 1000, description: 'number of steps, default 1. Shows the path taken.' },
        instruction: { type: 'boolean', description: 'instructions instead of source lines' },
      },
      run(a) {
        const way: string[] = [];
        let r: RunResult = { frames: 0, log: [], peak: 0 };
        const count = a.count ?? 1;
        for (let i = 0; i < count; i++) {
          if (count > 1) {
            const { registers: g } = m().state();
            const line = m().symbols.lineAt(g.pc);
            const text = !a.instruction && line ? source(g.pc, 0)[0].slice(8).trim() : listing(g.pc, 0, 1).at(-1)!.slice(19);
            way.push(`  ${place(g.pc)}  ${text}  | A ${hex(g.a, 2)} X ${hex(g.x, 2)} Y ${hex(g.y, 2)} ${flags(g.p)}`);
          }
          const s = m().step((a.mode ?? 'over') as StepMode, Boolean(a.instruction));
          r = { ...s, frames: r.frames + s.frames, log: [...r.log, ...s.log], peak: Math.max(r.peak, s.peak) };
          if (s.stop !== 'step') break;
        }
        return [...(way.length ? ['Path:', ...way, ''] : []), report(r)].join('\n');
      },
    },
    screenshot: {
      description: 'The current picture as PNG, with border. For plain text screen_text is cheaper.',
      properties: { scale: { type: 'integer', minimum: 1, maximum: 4, description: 'scale, default 2 (768 × 544)' } },
      readOnly: true,
      run(a) {
        const { core } = m();
        const { width, height } = core.frameSize();
        if (!width) throw new Error('There is no picture yet. Call run first.');
        return [{ type: 'image', data: encodePng(core.framebuffer(), width, height, a.scale ?? 2).toString('base64'), mimeType: 'image/png' }];
      },
    },
    screen_text: { description: 'The text screen as 40 × 25 characters.', properties: {}, readOnly: true, run: screenText },
    type: {
      description: `Types on the keyboard of the C64 while it runs. A line break is RETURN. Special keys: ${KEY_NAMES.map((k) => `{${k}}`).join(' ')}`,
      properties: { text: { type: 'string' }, frames: { ...frames, description: 'frames to run afterwards, default 25' } },
      required: ['text'],
      run(a) {
        const t = m().type(a.text);
        if (t.stop) return `Interrupted after ${t.typed} keys.\n${report(t)}`;
        const r = m().run(a.frames ?? 25);
        return `${t.typed} keys typed.\n${report({ ...r, frames: r.frames + t.frames, log: [...t.log, ...r.log], peak: Math.max(r.peak, t.peak) })}`;
      },
    },
    joystick: {
      description: 'Presses the joystick while the C64 runs, then releases it.',
      properties: {
        press: { type: 'array', items: { type: 'string', enum: Object.keys(DIRECTIONS) }, description: 'directions and fire, at the same time' },
        port: { type: 'integer', minimum: 1, maximum: 2, description: 'default 2' },
        frames: { ...frames, description: 'frames to hold it, default 10' },
        hold: { type: 'boolean', description: 'do not release until the next call for this port' },
      },
      required: ['press'],
      run(a) {
        const port = (a.port ?? 2) as 1 | 2;
        let bits = 0;
        for (const d of a.press) {
          if (!Object.hasOwn(DIRECTIONS, d)) throw new Error(`Unknown: ${d}. Available: ${Object.keys(DIRECTIONS).join(', ')}`);
          bits |= DIRECTIONS[d];
        }
        m().joystick(port, bits);
        const r = m().run(a.frames ?? 10);
        if (!a.hold) m().joystick(port, 0);
        return report(r);
      },
    },
    state: { description: 'Registers, raster position, call chain and source at the current position.', properties: {}, readOnly: true, run: state },
    vic: {
      description: 'The VIC-II in readable form: colours, mode, addresses of screen and character set, sprites. As of the current raster position.',
      properties: {},
      readOnly: true,
      run() {
        const { core } = m();
        const v = describeVic(core.readMemory(0xd000, 0x1000, 'io'), core.readMemory(0, 0x10000, 'ram'));
        return [...v.general, ...v.sprites].map((x) => `${x.name}: ${x.value}`).join('\n');
      },
    },
    evaluate: {
      description: 'Evaluates an expression of registers, labels and memory: [counter] + x, w[$0314].',
      properties: { expression: { type: 'string' } },
      required: ['expression'],
      readOnly: true,
      run(a) {
        const v = evaluate(a.expression);
        const label = v >= 0 && v <= 0xffff && m().symbols.labelAt(v);
        return `${v < 0 ? v : `$${hex(v, v > 0xff ? 4 : 2)} (${v})`}${label ? ` = ${label}` : ''}`;
      },
    },
    symbols: {
      description: 'Labels with addresses, optionally filtered.',
      properties: { filter: { type: 'string', description: 'part of the name, case does not matter' } },
      readOnly: true,
      run(a) {
        const f = (a.filter ?? '').toLowerCase();
        const list = [...m().symbols.labels].filter(([n]) => n.toLowerCase().includes(f)).sort((x, y) => x[1] - y[1]);
        if (!list.length) return m().symbolFile ? 'No matching label.' : 'No symbol file loaded.';
        return [...list.slice(0, 300).map(([n, v]) => `$${hex(v, 4)} ${n}`), ...(list.length > 300 ? [`… ${list.length - 300} more`] : [])].join('\n');
      },
    },
    disassemble: {
      description: 'Disassembly from a position on.',
      properties: { at: { type: 'string', description: `${AT}. Default: current position` }, count: { type: 'integer', minimum: 1, maximum: 500, description: 'instructions, default 20' } },
      readOnly: true,
      run: (a) => listing(a.at ? address(a.at)[0] : m().state().registers.pc, 0, a.count ?? 20).join('\n'),
    },
    read_memory: {
      description: 'Memory as a hex dump, without side effects on I/O registers.',
      properties: {
        at: { type: 'string', description: AT },
        length: { type: 'integer', minimum: 1, maximum: 4096, description: 'bytes, default 64' },
        bank: { type: 'string', enum: ['cpu', 'ram', 'rom', 'io'], description: 'cpu: what the CPU sees right now (default)' },
      },
      required: ['at'],
      readOnly: true,
      run(a) {
        const start = address(a.at)[0];
        const data = m().core.readMemory(start, Math.min(a.length ?? 64, 0x10000 - start), (a.bank ?? 'cpu') as MemoryBank);
        const rows: string[] = [];
        for (let i = 0; i < data.length; i += 16) rows.push(`$${hex(start + i, 4)}  ${Array.from(data.subarray(i, i + 16), (b) => hex(b, 2)).join(' ')}`);
        return rows.join('\n');
      },
    },
    write_memory: {
      description: 'Writes bytes as the CPU would: also reaches VIC, SID and CIA, and the RAM below the ROM.',
      properties: { at: { type: 'string', description: AT }, bytes: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 255 } } },
      required: ['at', 'bytes'],
      run(a) {
        if (!a.bytes.every((b: unknown) => Number.isInteger(b) && (b as number) >= 0 && (b as number) <= 255)) throw new Error('bytes: only integers from 0 to 255.');
        const start = address(a.at)[0];
        m().core.writeMemory(start, Uint8Array.from(a.bytes), 'cpu');
        return `${a.bytes.length} bytes written from ${place(start)} on.`;
      },
    },
    set_register: {
      description: 'Changes a CPU register.',
      properties: { name: { type: 'string', enum: ['pc', 'a', 'x', 'y', 'sp', 'p'] }, value: { type: 'string', description: 'number or expression, e.g. $1000 or start' } },
      required: ['name', 'value'],
      run(a) {
        const v = evaluate(a.value);
        if (v < 0 || v > (a.name === 'pc' ? 0xffff : 0xff)) throw new Error(`${a.value} does not fit into ${a.name}.`);
        m().core.writeRegister(a.name, v);
        return state();
      },
    },
    snapshot: {
      description: 'Saves the whole state or returns to it, to try something several times. Kept until the next start.',
      properties: { action: { type: 'string', enum: ['save', 'load'] }, name: { type: 'string', description: 'default: "default"' } },
      required: ['action'],
      run(a) {
        const name = a.name ?? 'default';
        if (a.action === 'save') return `Saved as "${name}" (${Math.round(m().saveSnapshot(name) / 1024)} KB).`;
        m().loadSnapshot(name);
        return `Back at "${name}".\n${state()}`;
      },
    },
  };
}

/** Checks arguments against our own simple schemas. */
export function check(tool: Tool, args: Args): void {
  for (const r of tool.required ?? []) if (args[r] === undefined) throw new Error(`Missing: ${r}`);
  for (const [name, v] of Object.entries(args)) {
    const p = tool.properties[name];
    if (!p) throw new Error(`Unknown argument: ${name}. Available: ${Object.keys(tool.properties).join(', ') || 'none'}`);
    const ok = p.type === 'integer' ? Number.isInteger(v) : p.type === 'array' ? Array.isArray(v) : typeof v === p.type;
    if (!ok) throw new Error(`${name}: expected ${p.type}.`);
    if (p.enum && !p.enum.includes(v)) throw new Error(`${name}: must be one of ${p.enum.join(', ')}.`);
    if ((p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum)) throw new Error(`${name}: allowed is ${p.minimum} to ${p.maximum}.`);
  }
}
