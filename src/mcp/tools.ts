// Tools of the MCP server. Answers are concise text, only screenshot returns an image.
import * as fs from 'fs';
import * as path from 'path';
import type { MemoryBank } from '../core/EmulatorCore';
import { blitLines } from '../debug/blitter';
import { copperAt, copperLines, readCopper } from '../debug/copper';
import type { ShownLine } from '../debug/listing';
import { describeSprite, hasSprites, readSprites, sheet } from '../debug/sprites';
import { displayListAt, displayListLines, readDisplayList } from '../debug/displayList';
import { machineName, MACHINES, type Computer, type Cores, type Emulation, type MachineKind, type VideoChip } from '../core/libretro/machines';
import { hex } from '../debug/disasm6502';
import { M68000, MOS6502, sized, Z80 } from '../debug/cpu';
import { describeAccess } from '../debug/access';
import type { Blits, DataAccess, DebugRequest, StepMode } from '../debug/protocol';
import type { Columns } from '../core/libretro/LibretroCore';
import { chipFor, rowsOf } from '../debug/screen';
import { banksOf, CHIP_NAMES, describeVideo, type VideoState } from '../debug/video';
import type { Breakpoints } from '../debug/Inspector';
import { Machine } from '../headless/Machine';
import type { RunResult } from '../live/protocol';
import { TabMachine } from '../live/TabMachine';
import { checkButtons, DIRECTIONS } from '../input/joystick';
import { KEY_NAMES } from '../input/typing';
import { basicInMemory } from '../build';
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
const MANIFEST_FORMAT = '{"machine": "c64"|"scpu64"|"c128"|"vic20"|"c16"|"c116"|"plus4"|"pet"|"amiga"|"atari"|"atari2600"|"atari5200"|"atari7800"|"spectrum", "model": "C64C"|"A1200"|"8032"|…, "program": "main.prg", "symbols", "video": "pal"|"ntsc", "sid": "6581"|"8580", "ramExpansion": KB (REU, or VIC-20: 3|8|16|24|35), "disks": ["data.atr", …] (Atari: D2: to D8:), "columns": 40|80|"both" (C128), "joystick": 0|1|2, "roms": {"kernal": "own.bin", "drive1541": …, "bios": … (5200, 7800)} (instead of the original ones), "configurations": {"PAL": {…}, "NTSC": {…}}}, all optional. Each configuration adds to the common entries or replaces them; the first one is the default.';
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
      on: { type: 'string', enum: ['execute', 'write', 'read', 'access', 'copper', 'antic'], description: 'Default execute. copper: Amiga, stops once the copper has executed its instruction at this address (see the tool copper), a WAIT when it is over. antic: Atari, stops when ANTIC reads its instruction at this address from the display list, at the first line of the picture that it is for (see the tool display_list). Otherwise a data breakpoint: stops after an instruction that writes or reads the byte at this address (access: both), and says which one it was. On the Amiga, write also sees the blitter (with whoever has started it) and the disk. Not active while the program is loading.' },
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
Every test starts with the program loaded, before its first instruction.
A BASIC program with its .bas next to it (program game.prg, on the Atari game.sav; the file need not exist): call 200 does GOSUB 200, run to 100 goes to line 100, set score = 3 | set n%(2) = 3 sets variables, expect score == 3 | expect a(i,2) > 0 | expect t$ == "hello". All names are variables, there are no registers.`;

export function createTools(cores: Cores): Record<string, Tool> {
  let machine: Machine | TabMachine | undefined;
  const m = (): Machine | TabMachine => {
    if (!machine) throw new Error('No computer is running. Call start first, or tab for the one that the user sees in VS Code.');
    return machine;
  };

  const ACCESS: Record<string, DataAccess> = { write: 'write', read: 'read', access: 'readWrite' };
  /** Chips that work through a list, and in which computers they are. */
  const LISTS: Record<string, { chip: VideoChip; missing: string }> = { copper: { chip: 'custom', missing: 'on: only the Amiga has a copper.' }, antic: { chip: 'antic', missing: 'on: only the Atari 400 to XE and the 5200 have ANTIC.' } };
  /** The arguments of a breakpoint; length: of a data breakpoint. */
  const parse = (b: Args) => {
    if (typeof b?.at !== 'string') throw new Error('Every breakpoint needs at.');
    const kind = b.on ?? 'execute';
    if (kind !== 'execute' && !Object.hasOwn(LISTS, kind) && !Object.hasOwn(ACCESS, kind)) throw new Error(`on: only execute, ${[...Object.keys(ACCESS), ...Object.keys(LISTS)].join(', ')}.`);
    const length = b.length ?? 1;
    if (!Number.isInteger(length) || length < 1) throw new Error('length: only integers from 1 on.');
    return { at: b.at, access: Object.hasOwn(ACCESS, kind) ? ACCESS[kind] : undefined, copper: Object.hasOwn(LISTS, kind) ? kind : undefined, length, conditions: { condition: b.condition, hitCondition: b.hit === undefined ? undefined : String(b.hit), logMessage: b.log } };
  };
  const forChip = <T>(on: Machine | TabMachine, name: string, list: T): T => {
    if (!on.chips.includes(LISTS[name].chip)) throw new Error(LISTS[name].missing);
    return list;
  };
  /** At once, because the start asks for them while the computer waits. */
  const breakpoints = (list: Args[], on: Machine): Breakpoints => {
    const all = list.map(parse);
    return {
      list: all.flatMap((b) => (b.access || b.copper ? [] : on.breakpoint(b.at, b.conditions))),
      data: all.flatMap((b) => (b.access ? [on.dataBreakpoint(b.at, b.access, b.length, b.conditions)] : [])),
      copper: all.flatMap((b) => (b.copper ? forChip(on, b.copper, on.breakpoint(b.at, b.conditions)) : [])),
    };
  };
  const breakpointsInTab = async (list: Args[], on: TabMachine): Promise<Breakpoints> => {
    const out: Breakpoints = { list: [], data: [], copper: [] };
    for (const b of list.map(parse)) {
      if (b.access) out.data.push(await on.dataBreakpoint(b.at, b.access, b.length, b.conditions));
      else if (b.copper) out.copper.push(...forChip(on, b.copper, await on.breakpoint(b.at, b.conditions)));
      else out.list.push(...await on.breakpoint(b.at, b.conditions));
    }
    return out;
  };

  // --- Texts

  const place = (addr: number): string => m().symbols.place(addr);

  async function source(addr: number, around = 3, line: LineRange | undefined = m().symbols.lineAt(addr)): Promise<string[]> {
    if (!line || !fs.existsSync(line.file)) return listing(addr, 0, 5);
    const text = fs.readFileSync(line.file, 'utf8').split('\n');
    const from = Math.max(1, line.line - around);
    return text.slice(from - 1, line.line + around).map((t, i) => `${from + i === line.line ? '>' : ' '} ${String(from + i).padStart(4)}  ${t}`);
  }

  async function listing(addr: number, offset: number, count: number): Promise<string[]> {
    const { symbols, cpu } = m();
    const pc = m().halted ? (await m().state()).registers.pc : undefined;
    const width = cpu === M68000 ? 20 : cpu === Z80 ? 11 : 8;
    return (await m().disassemble(addr, offset, count)).flatMap((i) => {
      if (!i) return [];
      const label = symbols.labelAt(i.addr);
      const target = i.target !== undefined && symbols.labelAt(i.target);
      const bytes = i.bytes.map((b) => hex(b, 2)).join(' ');
      return [...(label ? [`${label}:`] : []), `${i.addr === pc ? '>' : ' '} ${cpu.address(i.addr)}  ${bytes.replace(/ /g, cpu === M68000 ? '' : ' ').padEnd(width)}  ${i.text}${target ? `  ; ${target}` : ''}`];
    });
  }

  const RUNS_ON = 'The computer in the tab runs on. tab with action pause halts it: then there are registers, calls and local variables.';
  async function state(): Promise<string> {
    if (!m().halted) return RUNS_ON;
    const { registers: r, cycles, calls } = await m().state();
    const c = await m().levels();
    const basic = await m().basicLines();
    if (basic) {
      return [
        `BASIC ${basic.map((l) => l.name).join(' < ')}`,
        `Variables: ${(await variables(20)).join(', ') || 'none'}`,
        `PC ${place(r.pc)}, raster line ${r.rasterLine}, total ${cycles}`,
        '',
        ...(basic[0].line ? await source(r.pc, 3, basic[0].line) : []),
      ].join('\n');
    }
    return [
      ...(m().basic ? ['No line of the BASIC program is running: it is not started yet, or it has ended; screen_text shows a message of BASIC.'] : []),
      `PC ${place(r.pc)}`,
      ...`${m().cpu.line(r)}  raster line ${r.rasterLine}, cycle ${r.rasterCycle}, total ${cycles}`.split(/  (?=A0-7|SR)/),
      ...(c ? [`Calls: ${c.slice(0, 8).map(({ addr, level }) => (level ? `${m().cpu.address(addr)} ${level.name}${level.line ? ` (${path.basename(level.line.file)}:${level.line.line})` : ''}` : place(addr))).join(' < ')}`]
        : calls.length ? [`Calls (estimated): ${calls.slice(0, 8).map((x) => place(x.call)).join(' < ')}`] : []),
      ...(c?.[0].level?.variables.length ? [`Locals of ${c[0].level.name}: ${(await m().locals(c[0].level)).map((v) => `${v.type}${v.type.endsWith('*') ? '' : ' '}${v.name} = ${v.value}`).join(', ')}`] : []),
      '',
      ...await source(r.pc),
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

  const STOPS = { entry: 'Stopped at program start', breakpoint: 'Stopped at breakpoint', step: 'Step done', pause: 'Paused', test: 'Test failed', data: 'Stopped at data breakpoint', copper: 'Stopped by the copper' };
  const atari = () => m().chips.includes('antic');
  const readBytes = async (r: DebugRequest) => (await m().request(r)) as Uint8Array;
  async function report(r: RunResult): Promise<string> {
    await m().refresh(); // the user may have halted it, or gone on
    const log = r.log.slice(-50);
    return [
      `${r.stop === 'copper' && atari() ? 'Stopped in the display list' : r.stop ? STOPS[r.stop] : 'No stop'} after ${r.frames} frames (${(r.frames / m().fps).toFixed(1)} s). Peak volume ${Math.round(r.peak * 100)} %.`,
      ...(r.access ? [describeAccess(r.access, m().symbols)] : []),
      ...(r.copper !== undefined ? [atari() ? `ANTIC begins with ${await displayListAt(readBytes, r.copper)}` : `It has executed ${await copperAt(readBytes, r.copper)}`] : []),
      ...(log.length ? [`Log${log.length < r.log.length ? ` (last ${log.length} of ${r.log.length})` : ''}:`, ...log.map((l) => `  ${l}`)] : []),
      ...(m().canDebug ? ['', await state()] : []),
    ].join('\n');
  }

  /** Lines of a list from from on, count of them. */
  function part(all: ShownLine[], { from = 0, count = 100 }: Args, chip: string): string {
    if (from >= all.length) throw new Error(`from: the list has ${all.length} lines.`);
    const current = all.findIndex((l) => l.current);
    const lines = all.slice(from, from + count).map((l) => l.text);
    if (from || all.length > lines.length) lines.push('', `Lines ${from} to ${from + lines.length - 1} of ${all.length}${current >= 0 ? `; ${chip} is at line ${current}` : ''}.`);
    return lines.join('\n');
  }

  /** For the shape of the picture and the text: as of now, also while the computer runs. */
  const video = async (chip: VideoChip): Promise<VideoState> =>
    describeVideo(chip, await Promise.all(banksOf(chip).map(async ({ addr, len, bank }) => (await m().request({ op: 'read', addr, len, bank })) as Uint8Array)));

  const screenText = async () => (await Promise.all(m().shown.map(textOf))).join('\n');
  async function textOf(of: Columns): Promise<string> {
    const chip = chipFor(m().chips, of);
    const state = await video(chip);
    const memory = (await m().request({ op: 'read', addr: 0, len: 0x10000, bank: chip === 'vdc' ? 'vdc' : 'ram' })) as Uint8Array;
    const rows = rowsOf(m().computer, state, memory);
    const edge = '+' + '-'.repeat(rows[0].length) + '+';
    const text = [edge, ...rows.map((r) => `|${r}|`), edge];
    const notes = [
      ...(state.bitmap ? [`Note: the ${CHIP_NAMES[chip]} is showing a bitmap right now, the text is not visible.`] : []),
      ...(state.ownChars === undefined ? [] : [`Custom character set at $${hex(state.ownChars, 4)}, the characters may look different.`]),
    ];
    return [...notes, ...text].join('\n');
  }

  const frames = { type: 'integer', minimum: 1, maximum: MAX_FRAMES } as const;

  // --- The computer in the tab

  /** What start had before; tab with release returns to it. */
  let own: Machine | undefined;
  async function inTab(): Promise<TabMachine> {
    if (machine instanceof TabMachine && machine.connected) return machine;
    const next = await TabMachine.connect(process.cwd());
    if (machine instanceof Machine) own = machine;
    return (machine = next);
  }
  function leaveTab(): void {
    if (machine instanceof TabMachine) machine.close();
    machine = own;
    own = undefined;
  }
  async function describeTab(tab: TabMachine): Promise<string> {
    await tab.refresh();
    const what = tab.program ? path.basename(tab.program) : tab.computer.machine === 'amiga' ? 'Kickstart' : 'BASIC';
    const symbols = tab.basic ? `BASIC: ${tab.symbols.ranges.length} lines with source` : tab.symbolFile ? `Symbols: ${path.basename(tab.symbolFile)}, ${tab.symbols.labels.size} labels` : 'No symbol file';
    return [
      `In the tab: ${what} on ${/^A/.test(machineName(tab.computer)) ? 'an' : 'a'} ${machineName(tab.computer)}${tab.configuration === undefined ? '' : `, configuration "${tab.configuration}"`}. ${tab.canDebug ? symbols : 'No debugger for this one yet'}.`,
      ...(tab.folders.length ? [`VS Code has open: ${tab.folders.join(', ')}`] : []),
      ...(tab.debugging ? ['The user is debugging it in VS Code. Breakpoints are theirs; steps and everything else work and are seen there.'] : []),
      '',
      tab.canDebug || !tab.halted ? await state() : 'Paused.',
    ].join('\n');
  }

  const tools: Record<string, Tool> = {
    tab: {
      description: 'The computer in the emulator tab of VS Code, which the user sees and plays with. attach: from now on all other tools use it, with whatever is running there; start with tab: true does the same with a new program. It runs in real time and goes on between calls until somebody halts it: pause (a breakpoint does it, too) and continue. run waits for that many frames; a halted computer is halted again afterwards. release: back to the computer of start, the tab goes on without breakpoints. Leave the tab running when you are done. Use it only if the user wants you to see or do something there; for tests of your own start is better, because it is faster and repeatable.',
      properties: { action: { type: 'string', enum: ['attach', 'pause', 'continue', 'release'] } },
      required: ['action'],
      async run(a) {
        if (a.action === 'attach') return describeTab(await inTab());
        if (!(machine instanceof TabMachine)) throw new Error('Not connected to the tab: call it with action attach first.');
        if (a.action === 'release') {
          leaveTab();
          return `The tab is released.${machine ? ' The tools use the computer of start again.' : ''}`;
        }
        if (a.action === 'pause') { await machine.halt(); await machine.refresh(); return `Paused.\n${await state()}`; }
        await machine.continue();
        return 'It runs on.';
      },
    },
    start: {
      description: 'Starts a C64 (also with SuperCPU), C128, VIC-20, C16, C116, Plus/4, PET, Amiga, Atari 400/800/XL/XE, Atari 2600, 5200 or 7800 or ZX Spectrum without a window, with a program or at the BASIC prompt (the consoles of Atari always need a cartridge), and replaces the previous one. Without machine the retro.json next to the program decides, then its name (*_vic20.prg, *.adf) or that it is an Amiga executable, then its load address: $0401 PET, $0801 C64, $1001 VIC-20 or Plus/4, $1201 VIC-20 with expansion, $1C01 C128. Returns once the program is running or stopped. The computer is halted between calls; time only passes in run, type, joystick, mouse and step. The SuperCPU has no debugger yet: only run, screenshot, type, joystick, mouse and snapshot. The Amiga starts with the free Kickstart replacement AROS unless RETRO_EMULATOR_KICKSTARTS names a folder with ROMs. Without a program, RETRO_EMULATOR_OWN_ROMS can name ROMs of the user for it.',
      properties: {
        program: { type: 'string', description: 'Path to a PRG, BAS (BASIC as text; it is built in memory, as is the one next to a PRG if it is newer; for Atari BASIC the retro.json next to it says "machine": "atari"), XEX, ATR, SAV (Atari BASIC, from SAVE), D64, T64, TAP, CRT or P00, ADF or another Amiga disk, TAP, TZX, Z80, SNA, SZX, DSK, TRD or SCL of the Spectrum, A26, A52 or A78 of the consoles of Atari (a BIN needs "machine" in the retro.json), or to a retro.json. If omitted: BASIC. A retro.json in the folder of the program defines the emulation: ' + MANIFEST_FORMAT },
        symbols: { type: 'string', description: 'Symbol file (.dbg from KickAssembler, cc65 or scripts/asm68k.mjs for the Amiga, VICE labels). If omitted, it is looked up next to the program. A BASIC program without one is debugged by its lines if its .bas is next to it: breakpoints at line numbers, step per line, variables in evaluate.' },
        configuration: { type: 'string', description: 'Which of the configurations of the retro.json, default the first one' },
        machine: { type: 'string', enum: Object.keys(MACHINES) },
        model: { type: 'string', enum: MODELS, description: 'Variant of the computer, also without machine: ' + WITH_MODELS.map(([name, { models }]) => `${name}: ${models!.join(', ')}`).join('; ') },
        video: { type: 'string', enum: ['pal', 'ntsc'] },
        sid: { type: 'string', enum: ['6581', '8580'] },
        columns: { enum: [40, 80, 'both'], description: 'C128: picture of the VIC-II (40, default), the VDC (80) or both for screenshot and screen_text' },
        tab: { type: 'boolean', description: 'In the emulator tab of VS Code instead, where the user sees and hears it, in real time; what runs there is replaced. Only with program, configuration, machine, model and video: everything else comes from the retro.json. See the tool tab.' },
        stop_at_entry: { type: 'boolean', description: 'Stop at the first instruction of the program' },
        breakpoints: BREAKPOINTS,
      },
      async run(a) {
        // A model names its machine; the C64 comes before the SuperCPU.
        const machineFor = a.machine ?? (a.model && WITH_MODELS.find(([, { models }]) => models!.includes(a.model))![0]);
        if (a.model && !MACHINES[machineFor as MachineKind].models?.includes(a.model)) throw new Error(`model: the ${MACHINES[machineFor as MachineKind].name} has ${MACHINES[machineFor as MachineKind].models?.join(', ') ?? 'no variants'}.`);
        const emulation = { ...(machineFor && { machine: machineFor }), ...pick(a, 'model', 'video', 'sid') } as Emulation;
        const file = a.program && path.resolve(a.program);
        if (a.tab) {
          const other = ['symbols', 'sid', 'columns', 'stop_at_entry', 'breakpoints'].filter((n) => a[n] !== undefined);
          if (other.length) throw new Error(`Not together with tab: ${other.join(', ')}. ${other.includes('breakpoints') || other.includes('stop_at_entry') ? 'Set breakpoints after the start; to see the very beginning, leave out tab.' : 'The retro.json decides.'}`);
          if (file && machineFor) throw new Error('With tab, the retro.json next to the program decides about the computer: leave out machine and model.');
          const program = file && /\.bas$/i.test(file) ? programFor(file, a.configuration) ?? file : file;
          const link = await inTab();
          await link.start({ program, configuration: a.configuration, computer: file ? undefined : { machine: 'c64', ...emulation } as Computer });
          return describeTab(link);
        }
        const program = file && /\.bas$/i.test(file) ? programFor(file, a.configuration) ?? file : file;
        const basic = program && basicInMemory(program, a.configuration, emulation);
        const { machine: next, result } = await Machine.start(cores, {
          program,
          data: basic?.data,
          symbols: a.symbols && path.resolve(a.symbols),
          configuration: a.configuration,
          emulation,
          entry: a.stop_at_entry,
          breakpoints: (on) => breakpoints(a.breakpoints ?? [], on),
        });
        if (a.columns) next.core.show(a.columns);
        leaveTab();
        machine = next;
        const symbols = next.symbolFile ? `Symbols: ${path.basename(next.symbolFile)}, ${next.symbols.labels.size} labels` : next.basic ? `BASIC: ${next.symbols.ranges.length} lines with source` : 'No symbol file';
        const what = next.program ? path.basename(next.program) : next.computer.machine === 'amiga' ? 'Kickstart' : 'BASIC';
        const configuration = next.configuration === undefined ? '' : `, configuration "${next.configuration}"`;
        return `${basic ? `Built from ${path.basename(basic.source)}: ` : ''}${what} started on ${/^A/.test(machineName(next.computer)) ? 'an' : 'a'} ${machineName(next.computer)}${configuration}. ${next.core.canDebug ? symbols : 'No debugger for this one yet'}.\n${await report(result)}`;
      },
    },
    run: {
      description: 'Runs the computer for at most this many frames (50 per second), stops earlier at a breakpoint. Returns the reason for the stop, logpoint output, registers and source.',
      properties: { frames: { ...frames, description: 'frames, default 50', default: 50 } },
      run: async (a) => report(await m().run(a.frames ?? 50)),
    },
    breakpoints: {
      description: 'Sets breakpoints, data breakpoints (who writes to this address?) and logpoints.',
      properties: { list: BREAKPOINTS },
      required: ['list'],
      async run(a) {
        const on = m();
        const all = on instanceof TabMachine ? await breakpointsInTab(a.list, on) : breakpoints(a.list, on);
        await on.setBreakpoints(all);
        const lines = [
          ...all.list.map((b) => `  ${place(b.addr)}`),
          ...all.data.map((b) => `  ${{ write: 'write to', read: 'read from', readWrite: 'access to' }[b.access]} ${place(b.addr)}${b.len > 1 ? `, ${b.len} bytes` : ''}`),
          ...all.copper.map((b) => `  ${atari() ? 'display list' : 'copper'} at ${place(b.addr)}`),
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
        if (!m().halted) throw new Error(RUNS_ON);
        for (let i = 0; i < count; i++) {
          if (count > 1) {
            const { registers: g } = await m().state();
            const basic = !a.instruction && (await m().basicLines())?.[0];
            if (basic) way.push(`  ${basic.name}  ${basic.line ? (await source(g.pc, 0, basic.line))[0].slice(8).trim() : ''}`);
            else {
              const line = m().symbols.lineAt(g.pc);
              const text = !a.instruction && line ? (await source(g.pc, 0))[0].slice(8).trim() : (await m().disassemble(g.pc, 0, 1))[0]!.text;
              way.push(`  ${place(g.pc)}  ${text}  | ${m().cpu.line(g, true).replace(/\$/g, '').replace(/ {2}/g, ' ')}`);
            }
          }
          const s = await m().step((a.mode ?? 'over') as StepMode, Boolean(a.instruction));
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
      async run(a) {
        const pictures = await m().pictures();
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
        const t = await m().type(a.text);
        if (t.stop) return `Interrupted after ${t.typed} keys.\n${await report(t)}`;
        const r = await m().run(a.frames ?? 25);
        return `${t.typed} keys typed.\n${await report({ ...r, frames: r.frames + t.frames, log: [...t.log, ...r.log], peak: Math.max(r.peak, t.peak) })}`;
      },
    },
    joystick: {
      description: 'Presses the joystick while the computer runs, then releases it. The PET has none.',
      properties: {
        press: { type: 'array', items: { type: 'string', enum: Object.keys(DIRECTIONS) }, description: 'directions and fire, at the same time; fire2: the second button of the Atari 5200 and 7800' },
        port: { type: 'integer', minimum: 1, maximum: 2, description: 'default 2, on the VIC-20 1' },
        frames: { ...frames, description: 'frames to hold it, default 10' },
        hold: { type: 'boolean', description: 'do not release until the next call for this port' },
      },
      required: ['press'],
      async run(a) {
        const { ports } = MACHINES[m().computer.machine];
        const port = (a.port ?? ports[0]) as 1 | 2;
        if (!ports.includes(port)) throw new Error(`The ${machineName(m().computer)} has ${ports.length ? `only joystick port ${ports.join(', ')}` : 'no joystick port'}.`);
        let bits = 0;
        for (const d of a.press) {
          if (!Object.hasOwn(DIRECTIONS, d)) throw new Error(`Unknown: ${d}. Available: ${Object.keys(DIRECTIONS).join(', ')}`);
          bits |= DIRECTIONS[d];
        }
        checkButtons(m().computer, bits);
        await m().joystick(port, bits);
        const r = await m().run(a.frames ?? 10);
        if (!a.hold) await m().joystick(port, 0);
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
      async run(a) {
        if (!MACHINES[m().computer.machine].mouse) throw new Error('Only the Amiga has a mouse.');
        const buttons = (a.buttons ?? []).reduce((b: number, name: string) => b | (name === 'left' ? 1 : 2), 0);
        return report(await m().moveMouse(a.dx ?? 0, a.dy ?? 0, buttons, a.frames ?? 10));
      },
    },
    state: { description: 'Registers, raster position, call chain and source at the current position.', properties: {}, readOnly: true, run: state },
    video: {
      description: 'The video chip in readable form: colours, mode, addresses of screen and character set, sprites of the VIC-II, sound of VIC, TED and PET. C128: VIC-II and VDC. Amiga: the custom chips, with DMA, copper, blitter and audio. Consoles of Atari: TIA and MARIA with their objects, voices, switches, bank. As of the current raster position.',
      properties: {},
      readOnly: true,
      async run() {
        return (await Promise.all(m().chips.map(async (chip) => {
          const { general, sprites = [] } = await video(chip);
          const title = CHIP_NAMES[chip] + (chip === 'vdc' ? ' (addresses in its own memory, read_memory bank vdc)' : '');
          return [title, ...[...general, ...sprites].map((x) => `${x.name}: ${x.value}`)].join('\n');
        }))).join('\n\n');
      },
    },
    copper: {
      description: 'Amiga: the list of the copper in readable form, from its start and through its jumps: registers by name, waits as lines of the picture (also beyond 255), addresses put together, > where the copper is now. The state right now; a program may change the list for every picture.',
      properties: {
        at: { type: 'string', description: '1 or 2 for the list that COP1LC or COP2LC points to, otherwise an address or label. Default 1: it begins every picture.' },
        from: { type: 'integer', minimum: 0, description: 'skip so many lines, default 0' },
        count: { type: 'integer', minimum: 1, maximum: 1000, description: 'lines, default 100' },
      },
      readOnly: true,
      async run(a) {
        if (!m().chips.includes('custom')) throw new Error('Only the Amiga has a copper.');
        const at = a.at?.trim() ?? '1';
        const start = at === '1' ? 1 : at === '2' ? 2 : { addr: (await m().address(at))[0] };
        return part(copperLines(await readCopper(readBytes, start)), a, 'the copper');
      },
    },
    display_list: {
      description: 'Atari, also the 5200: the display list of ANTIC in readable form, one line per instruction: address, bytes, first line of the picture, mode, address of the screen, height, interrupts (DLI), jumps; > what is shown now. The state right now; a program may change the list for every picture.',
      properties: {
        at: { type: 'string', description: 'address or label of another list; default: the one of the current picture' },
        from: { type: 'integer', minimum: 0, description: 'skip so many lines, default 0' },
        count: { type: 'integer', minimum: 1, maximum: 1000, description: 'lines, default 100' },
      },
      readOnly: true,
      async run(a) {
        if (!atari()) throw new Error('Only the Atari 400 to XE and the 5200 have a display list of ANTIC.');
        return part(displayListLines(await readDisplayList(readBytes, a.at === undefined ? undefined : (await m().address(a.at))[0])), a, 'ANTIC');
      },
    },
    blitter: {
      description: 'Amiga: what the blitter has done in this picture and the one before, one line per operation: line of the picture, kind and size in dots, source and destination ranges with modulos, function of A, B and C, and who has started it; > if it is still at work. To find out who overwrites memory, use a data breakpoint (on: write): it also sees the blitter and the disk.',
      properties: { count: { type: 'integer', minimum: 1, maximum: 1000, description: 'only the last ones, default 60 lines' } },
      readOnly: true,
      async run(a) {
        if (!m().chips.includes('custom')) throw new Error('Only the Amiga has a blitter.');
        const custom = await readBytes({ op: 'read', addr: 0, len: 4, bank: 'chipregs' });
        const lines = blitLines((await m().request({ op: 'blits' })) as Blits, m().symbols, Boolean(custom[2] & 0x40)).map((l) => l.text);
        const count = a.count ?? 60;
        return [...(lines.length > count ? [`${lines.length - count} lines before this left out.`] : []), ...lines.slice(-count)].join('\n');
      },
    },
    sprites: {
      description: 'C64, C128, Amiga, Atari: the sprites (players and missiles) on the screen as text and as a picture of all of them. One line per sprite: position as in the registers, first line, size in dots, address of the data, colours, properties. One that the program uses several times in a picture (multiplexer, copper) appears as often. What the CPU writes directly to the data registers of the Amiga is not seen.',
      properties: { count: { type: 'integer', minimum: 1, maximum: 256, description: 'only the first ones from the top, default 48' } },
      readOnly: true,
      async run(a) {
        if (m().chips.some((c) => c === 'tia' || c === 'maria')) throw new Error(`Not for the ${machineName(m().computer)}: the tool video describes its ${m().chips.includes('tia') ? 'players, missiles and ball' : 'objects'}.`);
        if (!hasSprites(m().chips)) throw new Error(`The ${machineName(m().computer)} has no sprites.`);
        const all = await readSprites(m().chips, async (r) => m().request(r));
        if (!all.length) return 'No sprite is on the screen.';
        const list = all.slice(0, a.count ?? 48);
        const grid = sheet(list, 8);
        const text = [`${all.length} on the screen${list.length < all.length ? `, the first ${list.length}` : ''}; the picture has them in this order, 8 per row:`, ...list.map((s) => describeSprite(s, (addr) => m().symbols.labelAt(addr)))].join('\n');
        return [{ type: 'text', text }, { type: 'image', data: encodePng(grid.data, grid.width, grid.height, 4).toString('base64'), mimeType: 'image/png' }];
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
        const v = await m().evaluate(a.expression, await m().cNumbers(a.expression));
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
        return [...list.slice(0, 300).map(([n, v]) => `${m().cpu.address(v)} ${n}`), ...(list.length > 300 ? [`… ${list.length - 300} more`] : [])].join('\n');
      },
    },
    disassemble: {
      description: 'Disassembly from a position on.',
      properties: { at: { type: 'string', description: `${AT}. Default: current position` }, count: { type: 'integer', minimum: 1, maximum: 500, description: 'instructions, default 20' } },
      readOnly: true,
      run: async (a) => (await listing(a.at ? (await m().address(a.at))[0] : (await m().state()).registers.pc, 0, a.count ?? 20)).join('\n'),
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
      async run(a) {
        const start = (await m().address(a.at))[0];
        const data = (await m().request({ op: 'read', addr: start, len: Math.min(a.length ?? 64, m().cpu.memory - start), bank: (a.bank ?? 'cpu') as MemoryBank })) as Uint8Array;
        const rows: string[] = [];
        for (let i = 0; i < data.length; i += 16) rows.push(`${m().cpu.address(start + i)}  ${Array.from(data.subarray(i, i + 16), (b) => hex(b, 2)).join(' ')}`);
        return rows.join('\n');
      },
    },
    write_memory: {
      description: 'Writes bytes as the CPU would: also reaches the I/O registers, and the RAM below the ROM.',
      properties: { at: { type: 'string', description: AT }, bytes: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 255 } } },
      required: ['at', 'bytes'],
      async run(a) {
        if (!a.bytes.every((b: unknown) => Number.isInteger(b) && (b as number) >= 0 && (b as number) <= 255)) throw new Error('bytes: only integers from 0 to 255.');
        const start = (await m().address(a.at))[0];
        await m().request({ op: 'write', addr: start, data: Uint8Array.from(a.bytes), bank: 'cpu' });
        return `${a.bytes.length} bytes written from ${place(start)} on.`;
      },
    },
    set_register: {
      description: 'Changes a CPU register.',
      properties: { name: { type: 'string', enum: [...new Set([MOS6502, M68000, Z80].flatMap((c) => Object.keys(c.registers)))], description: '6502: pc, a, x, y, sp, p; Amiga: d0 to d7, a0 to a7, pc, sr, usp, ssp; Z80 (Spectrum, C128 while it runs): pc, a, f, b, c, d, e, h, l, af, bc, de, hl, ix, iy, sp, the second set af\', bc\', de\', hl\', i, r, im, iff' }, value: { type: 'string', description: 'number or expression, e.g. $1000 or start' } },
      required: ['name', 'value'],
      async run(a) {
        const size = m().cpu.registers[a.name];
        if (!size) throw new Error(`The ${m().cpu.name} has no register ${a.name}.`);
        const v = await m().evaluate(a.value);
        if (v < 0 || v >= 256 ** size) throw new Error(`${a.value} does not fit into ${a.name}.`);
        await m().request({ op: 'register', name: a.name, value: v });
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
        if (a.action === 'save') return `Saved as "${name}" (${Math.round(await m().saveSnapshot(name) / 1024)} KB).`;
        await m().loadSnapshot(name);
        return `Back at "${name}".\n${await state()}`;
      },
    },
  };
  // In the tab the user can have started or halted something since the last call.
  for (const [name, tool] of Object.entries(tools)) {
    if (['tab', 'start', 'run_tests'].includes(name)) continue;
    const { run } = tool;
    tool.run = async (a) => { await m().refresh(); return run(a); };
  }
  return tools;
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
