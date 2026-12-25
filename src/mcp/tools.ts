// Tools of the MCP server. Answers are concise text, only screenshot returns an image.
import * as fs from 'fs';
import * as path from 'path';
import type { MemoryBank } from '../core/EmulatorCore';
import { machineName, MACHINES, type Cores, type Emulation, type MachineKind } from '../core/libretro/machines';
import { hex } from '../debug/disasm6502';
import { M68000, MOS6502, sized } from '../debug/cpu';
import { describeAccess } from '../debug/access';
import type { DataAccess, StepMode } from '../debug/protocol';
import type { Columns } from '../core/libretro/LibretroCore';
import { chipOf, readVideo, screenRows } from '../debug/screen';
import { CHIP_NAMES } from '../debug/video';
import { Machine, type Breakpoints, type RunResult } from '../headless/Machine';
import { DIRECTIONS } from '../input/joystick';
import { KEY_NAMES } from '../input/typing';
import { needsBuild, planFor } from '../build';
import { arrayName } from '../debug/basicVariables';
import type { LineRange } from '../debug/symbols';
import { programFor } from '../manifest';
import { runTestFile } from '../test/runner';
import { encodePng } from './png';

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Args = Record<string, any>; // validated by check()
interface Property { /** missing: enum decides */ type?: string; description?: string; enum?: readonly (string | number)[]; items?: object; default?: unknown; minimum?: number; maximum?: number }
interface Tool {
  description: string;
  properties: Record<string, Property>;
  required?: string[];
  readOnly?: boolean;
  run(a: Args): Promise<string | Content[]> | string | Content[];
}

const MAX_FRAMES = 15000; // five minutes of emulated time
const AT = 'Label, $address, expression (counter + 1) or source line (demo.asm:42)';
const AT_BREAKPOINT = `${AT}. In a BASIC program the number of a line: 100`;
const MANIFEST_FORMAT = '{"machine": "c64"|"scpu64"|"c128"|"vic20"|"c16"|"c116"|"plus4"|"pet"|"amiga", "model": "C64C"|"A1200"|"8032"|…, "program": "main.prg", "symbols", "video": "pal"|"ntsc", "sid": "6581"|"8580", "ramExpansion": KB (REU, or VIC-20: 3|8|16|24|35), "columns": 40|80|"both" (C128), "joystick": 0|1|2, "configurations": {"PAL": {…}, "NTSC": {…}}}, all optional. Each configuration adds to the common entries or replaces them; the first one is the default.';
const WITH_MODELS = Object.entries(MACHINES).filter(([, { models }]) => models);
const MODELS = [...new Set(WITH_MODELS.flatMap(([, { models }]) => models!))];
const pick = (a: Args, ...names: string[]) => Object.fromEntries(names.filter((n) => a[n] !== undefined).map((n) => [n, a[n]]));
const BREAKPOINTS: Property = {
  type: 'array',
  description: 'Complete list, replaces all previous ones. An empty list deletes all.',
  items: {
    type: 'object',
    required: ['at'],
    properties: {
      at: { type: 'string', description: AT_BREAKPOINT },
      on: { type: 'string', enum: ['execute', 'write', 'read', 'access'], description: 'Default execute. Otherwise a data breakpoint: stops after an instruction that writes or reads the byte at this address (access: both), and says which one it was. Not active while the program is loading.' },
      length: { type: 'integer', minimum: 1, maximum: 65536, description: 'data breakpoint: number of bytes, default 1' },
      condition: { type: 'string', description: 'e.g. a == $05 && [counter] > 3. [x] reads a byte, w[x] a word, l[x] a longword; a label alone is its address. Amiga: d0.w == 3 && w[frame(a5)] > 100, values are unsigned. BASIC: i=5 and a(i,2)<>0. Data breakpoints also know new and old: new != old.' },
      hit: { type: 'string', description: '5 = from the fifth hit on, % 50 = every fiftieth' },
      log: { type: 'string', description: 'Logpoint: does not stop, writes this text. {expression} is replaced by its value.' },
    },
  },
};

const TEST_FORMAT = `Format, one step per line, // for comments:
program main.prg
setup
  set [lives] = 3
test "name"
  call sub a=5 x=$10 within 100 frames
  run 50 frames | run to label | run to main.asm:42 | run until [state] == 2 within 200 frames
  set x = 3 | set [addr] = 3 | set w[addr] = $1234 | set bytes addr = 1 2 $ff
  type "run\\n" | joystick 2 up fire for 10 frames
  expect ([addr] & 15) == 1 | expect cycles < 200 | expect bytes addr == 1 2 $ff | expect screen contains "text" | expect screen lacks "text"
Every test starts with the program loaded, before its first instruction.`;

export function createTools(cores: Cores): Record<string, Tool> {
  let machine: Machine | undefined;
  const m = (): Machine => {
    if (!machine) throw new Error('No computer is running. Call start first.');
    return machine;
  };

  const ACCESS: Record<string, DataAccess> = { write: 'write', read: 'read', access: 'readWrite' };
  const breakpoints = (list: Args[], on: Machine = m()): Breakpoints => {
    const out: Breakpoints = { list: [], data: [] };
    for (const b of list) {
      if (typeof b?.at !== 'string') throw new Error('Every breakpoint needs at.');
      const conditions = { condition: b.condition, hitCondition: b.hit === undefined ? undefined : String(b.hit), logMessage: b.log };
      const kind = b.on ?? 'execute';
      if (kind === 'execute') { out.list.push(...on.breakpoint(b.at, conditions)); continue; }
      if (!Object.hasOwn(ACCESS, kind)) throw new Error(`on: only execute, ${Object.keys(ACCESS).join(', ')}.`);
      const length = b.length ?? 1;
      if (!Number.isInteger(length) || length < 1) throw new Error('length: only integers from 1 on.');
      out.data.push(on.dataBreakpoint(b.at, ACCESS[kind], length, conditions));
    }
    return out;
  };

  // --- Texts

  const place = (addr: number): string => m().symbols.place(addr);

  function source(addr: number, around = 3, line: LineRange | undefined = m().symbols.lineAt(addr)): string[] {
    if (!line || !fs.existsSync(line.file)) return listing(addr, 0, 5);
    const text = fs.readFileSync(line.file, 'utf8').split('\n');
    const from = Math.max(1, line.line - around);
    return text.slice(from - 1, line.line + around).map((t, i) => `${from + i === line.line ? '>' : ' '} ${String(from + i).padStart(4)}  ${t}`);
  }

  function listing(addr: number, offset: number, count: number): string[] {
    const { symbols, core: { cpu } } = m();
    const pc = m().state().registers.pc;
    const width = cpu === MOS6502 ? 8 : 20;
    return m().disassemble(addr, offset, count).flatMap((i) => {
      if (!i) return [];
      const label = symbols.labelAt(i.addr);
      const target = i.target !== undefined && symbols.labelAt(i.target);
      const bytes = i.bytes.map((b) => hex(b, 2)).join(' ');
      return [...(label ? [`${label}:`] : []), `${i.addr === pc ? '>' : ' '} ${cpu.address(i.addr)}  ${bytes.replace(/ /g, cpu === MOS6502 ? ' ' : '').padEnd(width)}  ${i.text}${target ? `  ; ${target}` : ''}`];
    });
  }

  async function state(): Promise<string> {
    const { registers: r, cycles, calls } = m().state();
    const c = await m().levels();
    const basic = m().basicLines();
    if (basic) {
      return [
        `BASIC ${basic.map((l) => l.name).join(' < ')}`,
        `Variables: ${(await variables(20)).join(', ') || 'none'}`,
        `PC ${place(r.pc)}, raster line ${r.rasterLine}, total ${cycles}`,
        '',
        ...(basic[0].line ? source(r.pc, 3, basic[0].line) : []),
      ].join('\n');
    }
    return [
      ...(m().basic ? ['No line of the BASIC program is running: it is not started yet, or it has ended; screen_text shows a message of BASIC.'] : []),
      `PC ${place(r.pc)}`,
      ...`${m().core.cpu.line(r)}  raster line ${r.rasterLine}, cycle ${r.rasterCycle}, total ${cycles}`.split(/  (?=A0-7|SR)/),
      ...(c ? [`Calls: ${c.slice(0, 8).map(({ addr, level }) => (level ? `${m().core.cpu.address(addr)} ${level.name}${level.line ? ` (${path.basename(level.line.file)}:${level.line.line})` : ''}` : place(addr))).join(' < ')}`]
        : calls.length ? [`Calls (estimated): ${calls.slice(0, 8).map((x) => place(x.call)).join(' < ')}`] : []),
      ...(c?.[0].level?.variables.length ? [`Locals of ${c[0].level.name}: ${(await m().locals(c[0].level)).map((v) => `${v.type}${v.type.endsWith('*') ? '' : ' '}${v.name} = ${v.value}`).join(', ')}`] : []),
      '',
      ...source(r.pc),
    ].join('\n');
  }

  /** The variables of BASIC with their values, arrays with what is not 0 or empty. */
  async function variables(limit: number, filter = ''): Promise<string[]> {
    const basic = m().basic!;
    const all = (await basic.all()).filter((v) => v.name.includes(filter));
    const out = await Promise.all(all.slice(0, limit).map(async (v) => {
      if (!v.array) return `${v.name} = ${await basic.value(v)}`;
      const used = (await basic.elements(v)).filter((e) => e.value !== '0' && e.value !== '""');
      const shown = used.slice(0, limit).map((e) => `${e.name} = ${e.value}`);
      return `${arrayName(v)}: ${v.array.count} elements${shown.length ? ` (${shown.join(', ')}${used.length > shown.length ? ', …' : ''})` : ''}`;
    }));
    return [...out, ...(all.length > limit ? [`… ${all.length - limit} more`] : [])];
  }

  /** What each program was last built for, as another machine needs another program. */
  const builds = new Map<string, string>();
  /** The program for a file; one in BASIC is built if its source is newer. Commands from a retro.json do not run here. */
  async function prepare(file: string, configuration: string | undefined, emulation: Emulation): Promise<{ program: string; note?: string }> {
    const program = /\.bas$/i.test(file) ? programFor(file, configuration) ?? file : file;
    const plan = planFor(program, configuration, emulation);
    if (!plan || plan.command !== undefined) return { program };
    const last = builds.get(plan.program) ?? (Object.keys(emulation).length ? '' : undefined);
    if (!needsBuild(plan, last, new Set(plan.sources()))) return { program };
    const { code, output } = await plan.run(undefined, new AbortController().signal, () => {});
    if (code !== 0) throw new Error(`${path.basename(plan.sources()[0])} has mistakes:\n${output.trim()}`);
    builds.set(plan.program, plan.key);
    return { program, note: `${path.basename(plan.program)} built from ${path.basename(plan.sources()[0])}.` };
  }

  const STOPS = { entry: 'Stopped at program start', breakpoint: 'Stopped at breakpoint', step: 'Step done', pause: 'Paused', test: 'Test failed', data: 'Stopped at data breakpoint' };
  async function report(r: RunResult): Promise<string> {
    const log = r.log.slice(-50);
    return [
      `${r.stop ? STOPS[r.stop] : 'No stop'} after ${r.frames} frames (${(r.frames / m().core.av.fps).toFixed(1)} s). Peak volume ${Math.round(r.peak * 100)} %.`,
      ...(r.access ? [describeAccess(r.access, m().symbols)] : []),
      ...(log.length ? [`Log${log.length < r.log.length ? ` (last ${log.length} of ${r.log.length})` : ''}:`, ...log.map((l) => `  ${l}`)] : []),
      ...(m().core.canDebug ? ['', await state()] : []),
    ].join('\n');
  }

  const screenText = () => m().core.shown.map(textOf).join('\n');
  function textOf(of: Columns): string {
    const rows = screenRows(m().core, of);
    const edge = '+' + '-'.repeat(rows[0].length) + '+';
    const text = [edge, ...rows.map((r) => `|${r}|`), edge];
    const chip = chipOf(m().core, of);
    const video = readVideo(m().core, chip);
    const notes = [
      ...(video.bitmap ? [`Note: the ${CHIP_NAMES[chip]} is showing a bitmap right now, the text is not visible.`] : []),
      ...(video.ownChars === undefined ? [] : [`Custom character set at $${hex(video.ownChars, 4)}, the characters may look different.`]),
    ];
    return [...notes, ...text].join('\n');
  }

  const frames = { type: 'integer', minimum: 1, maximum: MAX_FRAMES } as const;

  return {
    start: {
      description: 'Starts a C64 (also with SuperCPU), C128, VIC-20, C16, C116, Plus/4, PET or Amiga without a window, with a program or at the BASIC prompt, and replaces the previous one. Without machine the retro.json next to the program decides, then its name (*_vic20.prg, *.adf) or that it is an Amiga executable, then its load address: $0401 PET, $0801 C64, $1001 VIC-20 or Plus/4, $1201 VIC-20 with expansion, $1C01 C128. Returns once the program is running or stopped. The computer is halted between calls; time only passes in run, type, joystick, mouse and step. The SuperCPU has no debugger yet: only run, screenshot, type, joystick, mouse and snapshot. The Amiga starts with the free Kickstart replacement AROS unless RETRO_EMULATOR_KICKSTARTS names a folder with ROMs.',
      properties: {
        program: { type: 'string', description: 'Path to a PRG, BAS (BASIC as text, becomes the .prg next to it), D64, T64, TAP, CRT or P00, ADF or another Amiga disk, or to a retro.json. If omitted: BASIC. A retro.json in the folder of the program defines the emulation: ' + MANIFEST_FORMAT },
        symbols: { type: 'string', description: 'Symbol file (.dbg from KickAssembler, cc65 or scripts/asm68k.mjs for the Amiga, VICE labels). If omitted, it is looked up next to the program. A BASIC program without one is debugged by its lines if its .bas is next to it: breakpoints at line numbers, step per line, variables in evaluate.' },
        configuration: { type: 'string', description: 'Which of the configurations of the retro.json, default the first one' },
        machine: { type: 'string', enum: Object.keys(MACHINES) },
        model: { type: 'string', enum: MODELS, description: 'Variant of the computer, also without machine: ' + WITH_MODELS.map(([name, { models }]) => `${name}: ${models!.join(', ')}`).join('; ') },
        video: { type: 'string', enum: ['pal', 'ntsc'] },
        sid: { type: 'string', enum: ['6581', '8580'] },
        columns: { enum: [40, 80, 'both'], description: 'C128: picture of the VIC-II (40, default), the VDC (80) or both for screenshot and screen_text' },
        stop_at_entry: { type: 'boolean', description: 'Stop at the first instruction of the program' },
        breakpoints: BREAKPOINTS,
      },
      async run(a) {
        // A model names its machine; the C64 comes before the SuperCPU.
        const machineFor = a.machine ?? (a.model && WITH_MODELS.find(([, { models }]) => models!.includes(a.model))![0]);
        if (a.model && !MACHINES[machineFor as MachineKind].models?.includes(a.model)) throw new Error(`model: the ${MACHINES[machineFor as MachineKind].name} has ${MACHINES[machineFor as MachineKind].models?.join(', ') ?? 'no variants'}.`);
        const emulation = { ...(machineFor && { machine: machineFor }), ...pick(a, 'model', 'video', 'sid') } as Emulation;
        const prepared = a.program ? await prepare(path.resolve(a.program), a.configuration, emulation) : undefined;
        const { machine: next, result } = await Machine.start(cores, {
          program: prepared?.program,
          symbols: a.symbols && path.resolve(a.symbols),
          configuration: a.configuration,
          emulation,
          entry: a.stop_at_entry,
          breakpoints: (on) => breakpoints(a.breakpoints ?? [], on),
        });
        if (a.columns) next.core.show(a.columns);
        machine = next;
        const symbols = next.symbolFile ? `Symbols: ${path.basename(next.symbolFile)}, ${next.symbols.labels.size} labels` : next.basic ? `BASIC: ${next.symbols.ranges.length} lines with source` : 'No symbol file';
        const what = next.program ? path.basename(next.program) : next.computer.machine === 'amiga' ? 'Kickstart' : 'BASIC';
        const configuration = next.configuration === undefined ? '' : `, configuration "${next.configuration}"`;
        return `${prepared?.note ? `${prepared.note} ` : ''}${what} started on ${/^A/.test(machineName(next.computer)) ? 'an' : 'a'} ${machineName(next.computer)}${configuration}. ${next.core.canDebug ? symbols : 'No debugger for this one yet'}.\n${await report(result)}`;
      },
    },
    run: {
      description: 'Runs the computer for at most this many frames (50 per second), stops earlier at a breakpoint. Returns the reason for the stop, logpoint output, registers and source.',
      properties: { frames: { ...frames, description: 'frames, default 50', default: 50 } },
      run: (a) => report(m().run(a.frames ?? 50)),
    },
    breakpoints: {
      description: 'Sets breakpoints, data breakpoints (who writes to this address?) and logpoints.',
      properties: { list: BREAKPOINTS },
      required: ['list'],
      run(a) {
        const all = breakpoints(a.list);
        m().setBreakpoints(all);
        const lines = [
          ...all.list.map((b) => `  ${place(b.addr)}`),
          ...all.data.map((b) => `  ${{ write: 'write to', read: 'read from', readWrite: 'access to' }[b.access]} ${place(b.addr)}${b.len > 1 ? `, ${b.len} bytes` : ''}`),
        ];
        return lines.length ? `Set:\n${lines.join('\n')}` : 'No breakpoints left.';
      },
    },
    step: {
      description: 'Single steps. One source line per step, also in BASIC, where subroutines are those of GOSUB; one instruction where there is no source. Interrupts are skipped.',
      properties: {
        mode: { type: 'string', enum: ['over', 'in', 'out'], description: 'over: subroutines in one go (default), in: into them, out: until the return' },
        count: { type: 'integer', minimum: 1, maximum: 1000, description: 'number of steps, default 1. Shows the path taken.' },
        instruction: { type: 'boolean', description: 'instructions instead of source lines' },
      },
      async run(a) {
        const way: string[] = [];
        let r: RunResult = { frames: 0, log: [], peak: 0 };
        const count = a.count ?? 1;
        for (let i = 0; i < count; i++) {
          if (count > 1) {
            const { registers: g } = m().state();
            const basic = !a.instruction && m().basicLines()?.[0];
            if (basic) way.push(`  ${basic.name}  ${basic.line ? source(g.pc, 0, basic.line)[0].slice(8).trim() : ''}`);
            else {
              const line = m().symbols.lineAt(g.pc);
              const text = !a.instruction && line ? source(g.pc, 0)[0].slice(8).trim() : m().disassemble(g.pc, 0, 1)[0]!.text;
              way.push(`  ${place(g.pc)}  ${text}  | ${m().core.cpu.line(g, true).replace(/\$/g, '').replace(/ {2}/g, ' ')}`);
            }
          }
          const s = m().step((a.mode ?? 'over') as StepMode, Boolean(a.instruction));
          r = { ...s, frames: r.frames + s.frames, log: [...r.log, ...s.log], peak: Math.max(r.peak, s.peak) };
          if (s.stop !== 'step') break;
        }
        return [...(way.length ? ['Path:', ...way, ''] : []), await report(r)].join('\n');
      },
    },
    run_tests: {
      description: 'Runs a test file (*.c64test) on a computer of its own, in every configuration of the retro.json; the one from start is not touched. ' + TEST_FORMAT,
      properties: { file: { type: 'string', description: 'Path to the .c64test file' }, names: { type: 'array', items: { type: 'string' }, description: 'only these tests' } },
      required: ['file'],
      async run(a) {
        const out: string[] = [];
        let passed = 0;
        let failed = 0;
        await runTestFile(cores, path.resolve(a.file), a.names, (e) => {
          const variant = 'configuration' in e && e.configuration !== undefined ? ` [${e.configuration}]` : '';
          if (e.event === 'passed') { passed++; out.push(`ok    ${e.name}${variant}`); }
          else if (e.event === 'failed') { failed++; out.push(`FAIL  ${e.name}${variant}\n  line ${e.line}: ${e.message}${e.expected ? `\n  expected ${e.expected}` : ''}\n  ${e.state}`); }
          else if (e.event === 'error') { failed++; out.push(`ERROR ${e.line ? `line ${e.line}: ` : ''}${e.message}`); }
          else if (e.event === 'note') out.push(`note  ${e.message}`);
        });
        return `${passed} passed, ${failed} failed\n${out.join('\n')}`;
      },
    },
    screenshot: {
      description: 'The current picture as PNG, with border; on the C128 with columns: both two of them, VIC-II first. For plain text screen_text is cheaper.',
      properties: { scale: { type: 'integer', minimum: 1, maximum: 4, description: 'scale, default 2 (768 × 544)' } },
      readOnly: true,
      run(a) {
        const { core } = m();
        const pictures = core.shown.map((of) => core.picture(of)).filter((p) => p !== undefined);
        if (!pictures.length) throw new Error('There is no picture yet. Call run first.');
        return pictures.map((p) => ({ type: 'image', data: encodePng(p.data, p.width, p.height, a.scale ?? 2).toString('base64'), mimeType: 'image/png' }));
      },
    },
    screen_text: { description: 'The text screen as characters, 40 × 25 on most machines, 80 × 25 on the big PETs, 22 × 23 on the VIC-20. C128: the picture chosen with columns, with both one after the other.', properties: {}, readOnly: true, run: screenText },
    type: {
      description: `Types on the keyboard while it runs. A line break is RETURN. Special keys: ${KEY_NAMES.map((k) => `{${k}}`).join(' ')}`,
      properties: { text: { type: 'string' }, frames: { ...frames, description: 'frames to run afterwards, default 25' } },
      required: ['text'],
      async run(a) {
        const t = m().type(a.text);
        if (t.stop) return `Interrupted after ${t.typed} keys.\n${await report(t)}`;
        const r = m().run(a.frames ?? 25);
        return `${t.typed} keys typed.\n${await report({ ...r, frames: r.frames + t.frames, log: [...t.log, ...r.log], peak: Math.max(r.peak, t.peak) })}`;
      },
    },
    joystick: {
      description: 'Presses the joystick while the computer runs, then releases it. The PET has none.',
      properties: {
        press: { type: 'array', items: { type: 'string', enum: Object.keys(DIRECTIONS) }, description: 'directions and fire, at the same time' },
        port: { type: 'integer', minimum: 1, maximum: 2, description: 'default 2, on the VIC-20 1' },
        frames: { ...frames, description: 'frames to hold it, default 10' },
        hold: { type: 'boolean', description: 'do not release until the next call for this port' },
      },
      required: ['press'],
      run(a) {
        const { ports } = MACHINES[m().computer.machine];
        const port = (a.port ?? ports[0]) as 1 | 2;
        if (!ports.includes(port)) throw new Error(`The ${machineName(m().computer)} has ${ports.length ? `only joystick port ${ports.join(', ')}` : 'no joystick port'}.`);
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
    mouse: {
      description: 'Moves the mouse of the Amiga while it runs, then releases the buttons.',
      properties: {
        dx: { type: 'integer', minimum: -1000, maximum: 1000, description: 'to the right, in mouse steps' },
        dy: { type: 'integer', minimum: -1000, maximum: 1000, description: 'downwards' },
        buttons: { type: 'array', items: { type: 'string', enum: ['left', 'right'] } },
        frames: { ...frames, description: 'frames to spread it over, default 10' },
      },
      run(a) {
        const n = a.frames ?? 10;
        const buttons = (a.buttons ?? []).reduce((b: number, name: string) => b | (name === 'left' ? 1 : 2), 0);
        for (let i = 0; i < n; i++) { m().mouse((a.dx ?? 0) / n, (a.dy ?? 0) / n, buttons); m().run(1); }
        m().mouse(0, 0, 0);
        return report(m().run(5));
      },
    },
    state: { description: 'Registers, raster position, call chain and source at the current position.', properties: {}, readOnly: true, run: state },
    video: {
      description: 'The video chip in readable form: colours, mode, addresses of screen and character set, sprites of the VIC-II, sound of VIC, TED and PET. C128: VIC-II and VDC. Amiga: the custom chips, with DMA, copper, blitter and audio. As of the current raster position.',
      properties: {},
      readOnly: true,
      run() {
        const { core } = m();
        return core.chips.map((chip) => {
          const { general, sprites = [] } = readVideo(core, chip);
          const title = CHIP_NAMES[chip] + (chip === 'vdc' ? ' (addresses in its own memory, read_memory bank vdc)' : '');
          return [title, ...[...general, ...sprites].map((x) => `${x.name}: ${x.value}`)].join('\n');
        }).join('\n\n');
      },
    },
    evaluate: {
      description: 'Evaluates an expression of registers, labels and memory: [counter] + x, w[$0314], on the Amiga l[4], w[frame(a5)]. In C programs also variables of the current function and of the program: node->points[2], *p, count > 3. In a BASIC program as BASIC writes it: a(i,2), t$, x*2+1.',
      properties: { expression: { type: 'string' } },
      required: ['expression'],
      readOnly: true,
      async run(a) {
        const { basic } = m();
        if (basic) return basic.evaluate(a.expression);
        const c = await m().cValue(a.expression);
        if (c) return `${c.value}  ${c.type}`;
        const v = m().evaluate(a.expression, await m().cNumbers(a.expression));
        const label = m().symbols.labelAt(v);
        return `${v < 0 ? v : `${sized(v, v > 0xffff ? 4 : v > 0xff ? 2 : 1)} (${v})`}${label ? ` = ${label}` : ''}`;
      },
    },
    symbols: {
      description: 'Labels with addresses, optionally filtered. In a BASIC program its variables with their values.',
      properties: { filter: { type: 'string', description: 'part of the name, case does not matter' } },
      readOnly: true,
      async run(a) {
        const f = (a.filter ?? '').toLowerCase();
        if (m().basic) return (await variables(300, f)).join('\n') || 'No matching variable.';
        const list = [...m().symbols.labels].filter(([n]) => n.toLowerCase().includes(f)).sort((x, y) => x[1] - y[1]);
        if (!list.length) return !m().symbolFile ? 'No symbol file loaded.' : m().symbols.complete ? 'No matching label.' : 'No matching label. The program is not completely in memory yet; its labels get their addresses then.';
        return [...list.slice(0, 300).map(([n, v]) => `${m().core.cpu.address(v)} ${n}`), ...(list.length > 300 ? [`… ${list.length - 300} more`] : [])].join('\n');
      },
    },
    disassemble: {
      description: 'Disassembly from a position on.',
      properties: { at: { type: 'string', description: `${AT}. Default: current position` }, count: { type: 'integer', minimum: 1, maximum: 500, description: 'instructions, default 20' } },
      readOnly: true,
      run: (a) => listing(a.at ? m().address(a.at)[0] : m().state().registers.pc, 0, a.count ?? 20).join('\n'),
    },
    read_memory: {
      description: 'Memory as a hex dump, without side effects on I/O registers.',
      properties: {
        at: { type: 'string', description: AT },
        length: { type: 'integer', minimum: 1, maximum: 4096, description: 'bytes, default 64' },
        bank: { type: 'string', enum: ['cpu', 'ram', 'rom', 'io', 'vdc'], description: 'cpu: what the CPU sees right now (default); vdc: C128, memory of the 80-column chip' },
      },
      required: ['at'],
      readOnly: true,
      run(a) {
        const start = m().address(a.at)[0];
        const data = m().core.readMemory(start, Math.min(a.length ?? 64, m().core.cpu.memory - start), (a.bank ?? 'cpu') as MemoryBank);
        const rows: string[] = [];
        for (let i = 0; i < data.length; i += 16) rows.push(`${m().core.cpu.address(start + i)}  ${Array.from(data.subarray(i, i + 16), (b) => hex(b, 2)).join(' ')}`);
        return rows.join('\n');
      },
    },
    write_memory: {
      description: 'Writes bytes as the CPU would: also reaches the I/O registers, and the RAM below the ROM.',
      properties: { at: { type: 'string', description: AT }, bytes: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 255 } } },
      required: ['at', 'bytes'],
      run(a) {
        if (!a.bytes.every((b: unknown) => Number.isInteger(b) && (b as number) >= 0 && (b as number) <= 255)) throw new Error('bytes: only integers from 0 to 255.');
        const start = m().address(a.at)[0];
        m().core.writeMemory(start, Uint8Array.from(a.bytes), 'cpu');
        return `${a.bytes.length} bytes written from ${place(start)} on.`;
      },
    },
    set_register: {
      description: 'Changes a CPU register.',
      properties: { name: { type: 'string', enum: [...new Set([MOS6502, M68000].flatMap((c) => Object.keys(c.registers)))], description: '6502: pc, a, x, y, sp, p; Amiga: d0 to d7, a0 to a7, pc, sr, usp, ssp' }, value: { type: 'string', description: 'number or expression, e.g. $1000 or start' } },
      required: ['name', 'value'],
      run(a) {
        const size = m().core.cpu.registers[a.name];
        if (!size) throw new Error(`The ${m().core.cpu.name} has no register ${a.name}.`);
        const v = m().evaluate(a.value);
        if (v < 0 || v >= 256 ** size) throw new Error(`${a.value} does not fit into ${a.name}.`);
        m().core.writeRegister(a.name, v);
        return state();
      },
    },
    set_variable: {
      description: 'Changes a number in a BASIC program: a variable or an element of an array. For labels use write_memory.',
      properties: { name: { type: 'string', description: 'x, n% or a(3,1); it must exist already' }, value: { type: 'number' } },
      required: ['name', 'value'],
      async run(a) {
        const { basic } = m();
        if (!basic) throw new Error('This is no BASIC program with its .bas next to it.');
        const v = await basic.find(a.name);
        if (!v) throw new Error(`Not a variable: ${a.name}`);
        return `${v.name} = ${await basic.change(v, String(a.value))}`;
      },
    },
    snapshot: {
      description: 'Saves the whole state or returns to it, to try something several times. Kept until the next start.',
      properties: { action: { type: 'string', enum: ['save', 'load'] }, name: { type: 'string', description: 'default: "default"' } },
      required: ['action'],
      async run(a) {
        const name = a.name ?? 'default';
        if (a.action === 'save') return `Saved as "${name}" (${Math.round(m().saveSnapshot(name) / 1024)} KB).`;
        m().loadSnapshot(name);
        return `Back at "${name}".\n${await state()}`;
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
    const ok = p.type === 'integer' ? Number.isInteger(v) : p.type === 'array' ? Array.isArray(v) : !p.type || typeof v === p.type;
    if (!ok) throw new Error(`${name}: expected ${p.type}.`);
    if (p.enum && !p.enum.includes(v)) throw new Error(`${name}: must be one of ${p.enum.join(', ')}.`);
    if ((p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum)) throw new Error(`${name}: allowed is ${p.minimum} to ${p.maximum}.`);
  }
}
