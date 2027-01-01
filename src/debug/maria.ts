// MARIA of the Atari 7800 made readable: it shows lists of objects, a list for each zone of the picture. Registers as the core
// passes them (wasm/frontend/prosystem_debug.c).
import { t } from '../l10n';
import { hex } from './disasm6502';
import { color, tiaVoices } from './tia';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

const PORTS = 64, PAL = 68, BANK = 69, POKEY = 71;
const CTRL = 0x3c;

/** What MARIA draws in a zone: characters through a list, or graphics directly. */
export interface MariaObject { at: number; data: number; indirect: boolean; palette: number; width: number; x: number; write?: 0 | 1 }
/** first: line of the picture, from 0 on */
export interface Zone { at: number; first: number; lines: number; list: number; interrupt: boolean; objects: MariaObject[] }

const MAX_OBJECTS = 64;
const LINES = { ntsc: 243, pal: 293 };

/** mem: as the CPU sees it. */
export function objectsOf(mem: Uint8Array, list: number): MariaObject[] {
  const out: MariaObject[] = [];
  const b = (a: number) => mem[a & 0xffff];
  for (let at = list; b(at + 1) & 0x5f && out.length < MAX_OBJECTS;) {
    const mode = b(at + 1);
    const data = b(at) | (b(at + 2) << 8);
    const long = (mode & 31) === 0;
    const size = b(at + (long ? 3 : 1));
    out.push({ at, data, indirect: long && (mode & 0x20) !== 0, palette: size >> 5, width: 32 - (size & 31), x: b(at + (long ? 4 : 3)), ...(long && { write: (mode >> 7) as 0 | 1 }) });
    at += long ? 5 : 4;
  }
  return out;
}

/** The list of the lists, one for each zone. */
export function zones(mem: Uint8Array, start: number, pal = false): Zone[] {
  const out: Zone[] = [];
  for (let first = 0, at = start; first < (pal ? LINES.pal : LINES.ntsc); at = (at + 3) & 0xffff) {
    const [head, high, low] = [0, 1, 2].map((n) => mem[(at + n) & 0xffff]);
    const list = (high << 8) | low;
    const lines = (head & 15) + 1;
    out.push({ at, first, lines, list, interrupt: (head & 0x80) !== 0, objects: objectsOf(mem, list) });
    first += lines;
  }
  return out;
}

/** regs: the bank chipregs, mem: as the CPU sees it. */
export function describeMaria(regs: Uint8Array, mem: Uint8Array): VideoState {
  const r = (n: number) => regs[n];
  const at = (name: string, value: string, addr: number): HardwareValue => ({ name, value, addr });
  const ctrl = r(CTRL);
  const on = (ctrl & 0x60) === 0x40;
  const start = (r(0x2c) << 8) | r(0x30);
  const pal = r(PAL) === 1;
  const all = on ? zones(mem, start, pal) : [];
  const objects = all.flatMap((z) => z.objects.map((o) => ({ ...o, zone: z })));
  const swchb = r(PORTS + 1);
  const mode = ['160', '–', '320B/D', '320A/C'][ctrl & 3];
  const pokey = (n: number) => `${r(POKEY + 2 + 2 * n) & 15 ? `$${hex(r(POKEY + 1 + 2 * n), 2)}, ${t('Volume')} ${r(POKEY + 2 + 2 * n) & 15}` : t('off')}`;
  return {
    general: [
      at(t('Background'), color(r(0x20)), 0x20),
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((n) => at(t('Palette {0}', n), [1, 2, 3].map((c) => `$${hex(r(0x20 + 4 * n + c), 2)}`).join(' '), 0x21 + 4 * n)),
      at(t('Display list'), `$${hex(start, 4)}${on ? `, ${t('{0} zones, {1} objects', all.length, objects.length)}` : ` (${t('display off')})`}`, 0x2c),
      at(t('Mode'), `${mode}${ctrl & 0x80 ? `, ${t('without colour')}` : ''}${ctrl & 4 ? ', Kangaroo' : ''}`, CTRL),
      at(t('Character set'), `$${hex(r(0x34) << 8, 4)}, ${ctrl & 0x10 ? t('two bytes wide') : t('one byte wide')}`, 0x34),
      ...tiaVoices(regs, pal),
      ...(r(POKEY) ? [0, 1, 2, 3].map((n) => at(`POKEY ${n + 1}`, pokey(n), 0)) : []),
      at(t('Joysticks'), `SWCHA $${hex(r(PORTS), 2)}`, 0x280),
      at(t('Switches'), [swchb & 1 ? '' : 'RESET', swchb & 2 ? '' : 'SELECT', swchb & 8 ? '' : 'PAUSE', `${t('left')} ${swchb & 0x40 ? 'A' : 'B'}`, `${t('right')} ${swchb & 0x80 ? 'A' : 'B'}`].filter(Boolean).join(', '), 0x282),
      at(t('Timer'), `$${hex(r(PORTS + 2), 2)}`, 0x284),
      at(t('Bank'), String(r(BANK)), 0x8000),
    ],
    sprites: objects.map((o, i) => at(t('Object {0}', i), `${t('lines {0} to {1}', o.zone.first, o.zone.first + o.zone.lines - 1)}, x ${o.x}, ${t('{0} bytes', o.width)}, $${hex(o.data, 4)}${o.indirect ? ` (${t('characters')})` : ''}, ${t('Palette {0}', o.palette)}`, o.at)),
    spritesOn: objects.length,
    bitmap: false, screen: start, columns: 0, rows: 0, lower: false,
  };
}
