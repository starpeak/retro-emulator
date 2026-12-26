// The list of the copper of the Amiga made readable: registers by name, waits as lines of the picture, addresses put together.
import { t } from '../l10n';
import { CUSTOM_BYTES, REGISTERS } from './custom';
import { hex } from './disasm6502';
import { long, word } from './disasm68000';
import type { DebugRequest } from './protocol';

/** Of the document in VS Code. */
export const COPPER_SCHEME = 'retro-copper';

const four = (from: number, names: string) => names.split(' ').map((name, i): [number, string] => [from + i * 2, name]);
const each = (count: number, f: (n: number) => [number, string][]) => Array.from({ length: count }, (_, n) => f(n)).flat();

/** Names of the custom registers from $dff000 on; H and L at the end are the halves of an address. */
export const REGISTER_NAMES: ReadonlyMap<number, string> = new Map([
  ...four(0x000, 'BLTDDAT DMACONR VPOSR VHPOSR DSKDATR JOY0DAT JOY1DAT CLXDAT ADKCONR POT0DAT POT1DAT POTGOR SERDATR DSKBYTR INTENAR INTREQR'),
  ...four(0x020, 'DSKPTH DSKPTL DSKLEN DSKDAT REFPTR VPOSW VHPOSW COPCON SERDAT SERPER POTGO JOYTEST STREQU STRVBL STRHOR STRLONG'),
  ...four(0x040, 'BLTCON0 BLTCON1 BLTAFWM BLTALWM BLTCPTH BLTCPTL BLTBPTH BLTBPTL BLTAPTH BLTAPTL BLTDPTH BLTDPTL BLTSIZE BLTCON0L BLTSIZV BLTSIZH'),
  ...four(0x060, 'BLTCMOD BLTBMOD BLTAMOD BLTDMOD'),
  ...four(0x070, 'BLTCDAT BLTBDAT BLTADAT'),
  ...four(0x078, 'SPRHDAT BPLHDAT DENISEID DSKSYNC COP1LCH COP1LCL COP2LCH COP2LCL COPJMP1 COPJMP2 COPINS DIWSTRT DIWSTOP DDFSTRT DDFSTOP DMACON CLXCON INTENA INTREQ ADKCON'),
  ...each(4, (n) => four(0x0a0 + n * 16, `AUD${n}LCH AUD${n}LCL AUD${n}LEN AUD${n}PER AUD${n}VOL AUD${n}DAT`)),
  ...each(8, (n) => four(0x0e0 + n * 4, `BPL${n + 1}PTH BPL${n + 1}PTL`)),
  ...four(0x100, 'BPLCON0 BPLCON1 BPLCON2 BPLCON3 BPL1MOD BPL2MOD BPLCON4 CLXCON2'),
  ...each(8, (n) => four(0x110 + n * 2, `BPL${n + 1}DAT`)),
  ...each(8, (n) => four(0x120 + n * 4, `SPR${n}PTH SPR${n}PTL`)),
  ...each(8, (n) => four(0x140 + n * 8, `SPR${n}POS SPR${n}CTL SPR${n}DATA SPR${n}DATB`)),
  ...each(32, (n) => four(0x180 + n * 2, `COLOR${String(n).padStart(2, '0')}`)),
  ...four(0x1c0, 'HTOTAL HSSTOP HBSTRT HBSTOP VTOTAL VSSTOP VBSTRT VBSTOP SPRHSTRT SPRHSTOP BPLHSTRT BPLHSTOP HHPOSW HHPOSR BEAMCON0 HSSTRT VSSTRT HCENTER DIWHIGH BPLHMOD SPRHPTH SPRHPTL BPLHPTH BPLHPTL'),
  ...four(0x1fc, 'FMODE NO-OP'),
]);

const [VPOSR, VHPOSR] = [0x04, 0x06];
const [COPCON, COP1LC, COP2LC, COPJMP1, COPJMP2, BPLCON3, COLOR00, COLOR31] = [0x2e, 0x80, 0x84, 0x88, 0x8a, 0x106, 0x180, 0x1be];
const OCS_AGNUS = 1; // bit that a newer one has
const AGA = 4;
const LIMIT = 8192; // more do not fit into a picture

export interface CopperInstruction {
  addr: number;
  words: [number, number];
  text: string;
  /** what the value means */
  note?: string;
  /** WAIT: the position from which on it goes on, as line * 256 + column */
  until?: number;
  /** $rgb; on AGA with the bank, and only half of the bits at a time */
  colour?: number;
}

/** A piece of the list that runs without a jump. */
export interface CopperBlock { title: string; code: CopperInstruction[]; /** more would follow */ cut?: boolean }

export interface CopperList {
  blocks: CopperBlock[];
  /** the instruction that comes next, or the WAIT that has not passed; undefined: outside of what is shown, or the core does not tell */
  at?: number;
}

type Read = (r: Extract<DebugRequest, { op: 'read' }>) => Promise<Uint8Array>;

/** start: 1 or 2 for the list in COP1LC or COP2LC (default 1, which begins every picture), or an address. */
export async function readCopper(read: Read, start: 1 | 2 | { addr: number } = 1): Promise<CopperList> {
  const custom = await read({ op: 'read', addr: 0, len: CUSTOM_BYTES, bank: 'chipregs' });
  const chips = custom[REGISTERS + 3];
  const aga = Boolean(chips & AGA);
  // What the list itself changes on the way.
  const pointers = new Map([[COP1LC, long(custom, COP1LC)], [COP2LC, long(custom, COP2LC)]]);
  let bank = word(custom, BPLCON3);
  /** Below, a move stops the copper until the next picture. */
  const lowest = !(word(custom, COPCON) & 2) ? 0x80 : chips & OCS_AGNUS ? 0 : 0x40;

  const pages = new Map<number, Uint8Array>();
  const wordAt = async (addr: number): Promise<number> => {
    const page = addr & ~0xfff;
    if (!pages.has(page)) pages.set(page, await read({ op: 'read', addr: page, len: 0x1000 }));
    return word(pages.get(page)!, addr - page);
  };

  const blocks: CopperBlock[] = [];
  const seen = new Set<number>();
  const open: { addr: number; title: string }[] = [typeof start === 'object' ? { addr: start.addr & ~1, title: `$${hex(start.addr & ~1, 6)}` } : { addr: pointers.get(start === 1 ? COP1LC : COP2LC)!, title: `COP${start}LC` }];
  let left = LIMIT;
  for (let next = open.shift(); next; next = open.shift()) {
    if (seen.has(next.addr)) continue;
    const block: CopperBlock = { title: next.title, code: [] };
    blocks.push(block);
    let line = 0; // of the last wait
    let skipped = false; // the instruction before was a SKIP
    for (let addr = next.addr; ; addr += 4) {
      if (seen.has(addr)) break;
      if (!left-- || addr + 4 > 0x200000) { block.cut = true; left = Math.max(left, 0); break; } // it only reaches chip memory
      seen.add(addr);
      const words: [number, number] = [await wordAt(addr), await wordAt(addr + 2)];
      const [a, b] = words;
      const add = (text: string, more?: Partial<CopperInstruction>) => { block.code.push({ addr, words, text, ...more }); };
      const conditional = skipped;
      skipped = false;
      if (a & 1) {
        if (a === 0xffff && b === 0xfffe) { add('END'); break; }
        const mask = (b >> 8) & 0x7f;
        const row = (a >> 8) & (mask | 0x80);
        // The copper only knows eight bits of a line: going back means that line 255 has passed.
        const full = mask === 0x7f;
        let place: string;
        if (full) {
          const now = row + (row < (line & 0xff) || line > 255 ? 256 : 0);
          if (!(b & 1)) line = now;
          place = t('line {0}', now);
        } else place = t('line & ${0} = ${1}', hex(mask | 0x80, 2), hex(row, 2));
        const column = a & b & 0xfe;
        if (column) place += `, ${t('column ${0}', hex(column, 2))}`;
        if ((b & 0xfe) !== 0xfe && b & 0xfe) place += ` & $${hex(b & 0xfe, 2)}`;
        add(`${b & 1 ? 'SKIP' : 'WAIT'} ${place}`, { ...(!(b & 0x8000) && { note: t('and the blitter is ready') }), ...(full && !(b & 1) && { until: line * 256 + column }) });
        // After $FFDF the next lines count from 0 again.
        if (!(b & 1) && full && row === 0xff && column >= 0xde && line < 256) line = 256;
        skipped = Boolean(b & 1);
        continue;
      }
      const reg = a & 0x1fe;
      const name = REGISTER_NAMES.get(reg) ?? `$${hex(reg, 3)}`;
      if (reg < lowest) {
        add(`MOVE $${hex(b, 4)},${name}`, { note: t('forbidden: the copper stops here') });
        if (conditional) continue;
        break;
      }
      let note: string | undefined;
      let colour: number | undefined;
      if (reg >= COLOR00 && reg <= COLOR31) {
        colour = b & 0xfff;
        const number = (reg - COLOR00) / 2 + (aga ? (bank >> 13) * 32 : 0);
        if (aga && (number > 31 || bank & 0x200)) note = t('colour {0}', number) + (bank & 0x200 ? `, ${t('lower halves')}` : '');
      }
      if (reg === BPLCON3) bank = b;
      const before = block.code.at(-1);
      // Both halves of an address, in either order.
      if (/[HL]$/.test(name) && REGISTER_NAMES.get(reg ^ 2)?.slice(0, -1) === name.slice(0, -1) && before && !(before.words[0] & 1) && (before.words[0] & 0x1fe) === (reg ^ 2)) {
        const value = reg & 2 ? ((before.words[1] << 16) | b) >>> 0 : ((b << 16) | before.words[1]) >>> 0;
        note = `${name.slice(0, -1)} = $${hex(value, 6)}`;
      }
      for (const [at, value] of pointers) {
        if (reg === at) pointers.set(at, ((b << 16) | (value & 0xffff)) >>> 0);
        if (reg === at + 2) pointers.set(at, ((value & 0xffff0000) | (b & 0xfffe)) >>> 0);
      }
      if (reg === COPJMP1 || reg === COPJMP2) {
        const which = reg === COPJMP1 ? 1 : 2;
        const target = pointers.get(which === 1 ? COP1LC : COP2LC)!;
        add(`MOVE $${hex(b, 4)},${name}`, { note: conditional ? t('jumps to ${0}, unless skipped', hex(target, 6)) : t('jumps to ${0}', hex(target, 6)) });
        open.push({ addr: target, title: `COP${which}LC` });
        if (!conditional) break;
        continue;
      }
      add(`MOVE $${hex(b, 4)},${name}`, { note, colour });
    }
  }
  // The copper may have read one of the two words already.
  const now = long(custom, REGISTERS + 4) & ~1;
  const code = blocks.flatMap((block) => block.code);
  const next = code.findIndex((i) => i.addr === now || i.addr === now - 2);
  const beam = (word(custom, VPOSR) & 7) * 0x10000 + word(custom, VHPOSR);
  // While it waits, it has already read the WAIT.
  const waits = next > 0 && code[next - 1].addr === now - 4 && beam < (code[next - 1].until ?? 0);
  return { blocks, at: code[waits ? next - 1 : next]?.addr };
}

/** The instruction at an address, for example where the copper has stopped the computer: "$01CA5E  WAIT line 44". */
export async function copperAt(read: Read, addr: number): Promise<string> {
  const { blocks } = await readCopper(read);
  const found = blocks.flatMap((b) => b.code).find((i) => i.addr === addr) ?? (await readCopper(read, { addr })).blocks[0].code[0]; // maybe another list by now
  return `$${hex(addr, 6)}  ${found.text}`;
}

/** One line for every instruction. */
export function copperLines({ blocks, at }: CopperList, from = 0, count = Infinity): { text: string; /** missing for titles */ addr?: number; colour?: number; current: boolean }[] {
  return blocks.flatMap(({ title, code, cut }, i) => [
    ...(i ? [{ text: '', current: false }] : []),
    { text: `${title}:`, current: false },
    ...code.map(({ addr, words, text, note, colour }) => ({
      text: `${addr === at ? '>' : ' '} $${hex(addr, 6)}  ${hex(words[0], 4)} ${hex(words[1], 4)}  ${note ? `${text.padEnd(24)}; ${note}` : text}`,
      addr,
      colour,
      current: addr === at,
    })),
    ...(cut ? [{ text: '  …', current: false }] : []),
  ]).slice(from, from + count);
}
