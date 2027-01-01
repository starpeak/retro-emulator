// ANTIC, GTIA and POKEY of the 8-bit computers of Atari made readable. The CPU cannot read most of their registers, so the core
// passes what was written last (wasm/frontend/atari_debug.c).
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

const GTIA = 0, POKEY = 32, PIA = 48, ANTIC = 64, KIND = 82;
/** Bytes per line with a normal playfield, and scan lines, by the mode of ANTIC. */
const MODES: Record<number, { text: boolean; bytes: number; lines: number }> = {
  2: { text: true, bytes: 40, lines: 8 }, 3: { text: true, bytes: 40, lines: 10 }, 4: { text: true, bytes: 40, lines: 8 }, 5: { text: true, bytes: 40, lines: 16 },
  6: { text: true, bytes: 20, lines: 8 }, 7: { text: true, bytes: 20, lines: 16 },
  8: { text: false, bytes: 10, lines: 8 }, 9: { text: false, bytes: 10, lines: 4 }, 10: { text: false, bytes: 20, lines: 4 }, 11: { text: false, bytes: 20, lines: 2 },
  12: { text: false, bytes: 20, lines: 1 }, 13: { text: false, bytes: 40, lines: 2 }, 14: { text: false, bytes: 40, lines: 1 }, 15: { text: false, bytes: 40, lines: 1 },
};
/** Lines of the picture that the display list describes, as the raster line counts them. */
const [FIRST, END] = [8, 248];

/** An instruction of the display list. */
export interface DisplayInstruction {
  at: number;
  code: number[];
  /** the first line of the picture, and how many */
  line: number;
  lines: number;
  /** 0 empty lines, 1 jump, otherwise what ANTIC shows */
  mode: number;
  /** of a jump. waits: until the next picture, which begins there */
  target?: number;
  waits?: boolean;
  /** what a mode shows: where it is, how many bytes in each line; load: the instruction itself has the address */
  screen: number;
  bytes: number;
  text: boolean;
  load: boolean;
}

/** The list as ANTIC runs it in one picture. width: DMACTL, 1 narrow, 2 normal, 3 wide. vscroll: the register, which also changes heights. */
export function displayList(mem: Uint8Array, start: number, width: number, vscroll = 0): DisplayInstruction[] {
  const out: DisplayInstruction[] = [];
  let pc = start;
  let screen = 0;
  let scrolling = false; // the lines above scroll vertically
  for (let line = FIRST; line < END;) {
    const at = pc;
    const code: number[] = [];
    // The counter for the display list stays within 1 KB, the one for the screen within 4 KB.
    const next = () => { const b = mem[pc]; pc = (pc & 0xfc00) | ((pc + 1) & 0x3ff); code.push(b); return b; };
    const word = () => next() | (next() << 8);
    const op = next();
    const mode = op & 15;
    const m = mode > 1 ? MODES[mode] : undefined;
    const load = m !== undefined && (op & 0x40) !== 0;
    const waits = mode === 1 && (op & 0x40) !== 0;
    const target = mode === 1 ? word() : undefined;
    if (load) screen = word();
    const vertical = m !== undefined && (op & 0x20) !== 0;
    const last = m ? m.lines - 1 : mode ? 0 : (op >> 4) & 7;
    // The first line of a part that scrolls begins further down, and the one behind it is cut.
    let lines = last + 1;
    if (vertical && !scrolling) lines = ((last - vscroll) & 15) + 1;
    else if (!vertical && scrolling) lines = (vscroll & 15) + 1;
    scrolling = vertical;
    const scrolled = op & 0x10 && width && width < 3 ? width + 1 : width; // with fine scrolling ANTIC reads more
    const bytes = m ? (m.bytes * [0, 4, 5, 6][scrolled]) / 5 : 0;
    out.push({ at, code, line, lines: waits ? END - line : Math.min(lines, END - line), mode, target, waits, screen, bytes, text: m?.text ?? false, load });
    if (waits) break;
    if (target !== undefined) pc = target;
    screen = (screen & 0xf000) | ((screen + bytes) & 0xfff);
    line += lines;
  }
  return out;
}

/** The instructions that show something. */
export const displayLines = (mem: Uint8Array, start: number, width: number, vscroll?: number): DisplayInstruction[] => displayList(mem, start, width, vscroll).filter((i) => i.mode > 1);

/** Places in the bank chipregs: what is needed to read the list. */
export const LIST_REGISTERS = { width: ANTIC, start: ANTIC + 2, vscroll: ANTIC + 5, now: ANTIC + 16, len: ANTIC + 18 };

const color = (v: number) => `$${hex(v, 2)}, ${t('hue')} ${v >> 4}, ${t('brightness')} ${v & 14}`;

/** regs: the bank chipregs, mem: as the CPU sees it. */
export function describeAntic(regs: Uint8Array, mem: Uint8Array): VideoState {
  const console = (regs[KIND] & 1) !== 0;
  const clock = regs[KIND] & 2 ? 1789773 : 1773447;
  const [gtia, pokey, font] = console ? [0xc000, 0xe800, 0xf800] : [0xd000, 0xd200, 0xe000];
  const g = (n: number) => regs[GTIA + n];
  const a = (n: number) => regs[ANTIC + n];
  const dmactl = a(0);
  const width = dmactl & 3;
  const list = a(2) | (a(3) << 8);
  const on = Boolean(dmactl & 0x20) && width > 0;
  const shown = on ? displayLines(mem, list, width, a(5) & 15) : [];
  const texts = shown.filter((l) => l.text);
  const chars = (a(9) & 0xfe) << 8;
  const inRom = chars >= font && chars < font + 0x400;
  const at = (name: string, value: string, addr: number): HardwareValue => ({ name, value, addr });
  const modes = [...new Set(shown.map((l) => l.mode))].map((m) => `${m} (${MODES[m].text ? t('Text') : t('Bitmap')})`).join(', ');
  const gtiaMode = g(27) >> 6;
  const audctl = regs[POKEY + 8];
  const voice = (n: number) => {
    const [f, c] = [regs[POKEY + 2 * n], regs[POKEY + 2 * n + 1]];
    const fast = (n === 0 && audctl & 0x40) || (n === 2 && audctl & 0x20);
    const base = fast ? clock : clock / (audctl & 1 ? 114 : 28);
    const joined = (n === 1 && audctl & 0x10) || (n === 3 && audctl & 8);
    const [low, quick] = n === 1 ? [regs[POKEY], audctl & 0x40] : [regs[POKEY + 4], audctl & 0x20];
    const hz = joined ? (quick ? clock / (2 * (f * 256 + low + 7)) : base / (2 * (f * 256 + low + 1))) : base / (2 * (f + (fast ? 4 : 1)));
    const pure = (c & 0xa0) === 0xa0;
    const value = !(c & 15) ? t('off') : c & 0x10 ? `${t('Volume')} ${c & 15}` : `${pure ? t('on, {0} Hz', Math.round(hz)) : t('Noise')}, ${t('Volume')} ${c & 15}`;
    return at(t('Voice {0}', n + 1), value, pokey + 2 * n);
  };
  const sizes = [t('normal'), t('double'), t('normal'), t('four times')];
  const player = (n: number) => at(t('Player {0}', n), `x ${g(n)}, ${sizes[g(8 + n) & 3]}, ${color(g(18 + n))}`, gtia + n);
  return {
    general: [
      at(t('Background'), color(g(26)), gtia + 0x1a),
      ...[0, 1, 2, 3].map((n) => at(t('Playfield {0}', n), color(g(22 + n)), gtia + 0x16 + n)),
      at(t('Display list'), `$${hex(list, 4)}${on ? '' : ` (${t('display off')})`}`, 0xd402),
      at(t('Mode'), `${modes || t('display off')}${gtiaMode ? `, GTIA ${8 + gtiaMode}` : ''}`, 0xd400),
      at(t('Screen'), shown.length ? `$${hex(shown[0].screen, 4)}` : '–', 0xd402),
      at(t('Character set'), `$${hex(chars, 4)}${inRom ? ' (ROM)' : ''}`, 0xd409),
      at(t('Fine scroll'), `x ${a(4) & 15}, y ${a(5) & 15}`, 0xd404),
      at(t('Player memory'), dmactl & 0x0c ? `$${hex((a(7) & (dmactl & 0x10 ? 0xf8 : 0xfc)) << 8, 4)}` : t('off'), 0xd407),
      ...[0, 1, 2, 3].map(voice),
      ...(console ? [] : [at('PORTB', `$${hex(regs[PIA + 1], 2)}`, 0xd301)]),
    ],
    sprites: [0, 1, 2, 3].map(player),
    spritesOn: g(29) & 2 ? 4 : 0,
    bitmap: shown.length > 0 && !texts.length,
    screen: shown[0]?.screen ?? 0,
    columns: texts.length ? Math.max(...texts.map((l) => l.bytes)) : 0,
    rows: texts.length,
    lines: texts.map((l) => ({ addr: l.screen, columns: l.bytes, sixBit: l.mode > 5 })),
    lower: (chars & 0x200) !== 0,
    ownChars: inRom ? undefined : chars,
  };
}

/** A cell of the screen, whose codes are in another order than ASCII. sixBit: modes 6 and 7, where the upper bits are the colour. */
export function atariCharacter(code: number, sixBit: boolean, lower: boolean): string {
  if (code === 0x80 && !sixBit) return '█';
  const c = sixBit ? (code & 63) + (lower ? 64 : 0) : code & 0x7f;
  if (c < 64) return String.fromCharCode(c + 32);
  return c > 96 && c < 123 ? String.fromCharCode(c) : c === 124 ? '|' : '▒';
}
