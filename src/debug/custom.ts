// Registers of the custom chips of the Amiga (Agnus or Alice, Denise or Lisa, Paula) made readable.
import { t } from '../l10n';
import { hex } from './disasm6502';
import { long, word } from './disasm68000';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

const BASE = 0xdff000;
export const REGISTERS = 512;
/** All registers, also those that the CPU cannot read, then what the chips can do and where the copper reads next (wasm/frontend/puae_debug.c). */
export const CUSTOM_BYTES = REGISTERS + 8;
const AGA = 4;

const DMA = ['AUD0', 'AUD1', 'AUD2', 'AUD3', 'DISK', 'SPRITE', 'BLITTER', 'COPPER', 'BITPLANE', 'DMA'];
const INTERRUPTS = ['TBE', 'DSKBLK', 'SOFT', 'PORTS', 'COPER', 'VERTB', 'BLIT', 'AUD0', 'AUD1', 'AUD2', 'AUD3', 'RBF', 'DSKSYN', 'EXTER', 'INTEN'];

const names = (list: readonly string[], bits: number) => list.filter((_, i) => (bits >> i) & 1).join(' ') || '-';
const pointer = (v: number) => `$${hex(v, 6)}`;

export function describeCustom(r: Uint8Array): VideoState {
  const w = (n: number) => word(r, n);
  const l = (n: number) => long(r, n);
  const aga = Boolean(r[REGISTERS + 3] & AGA);
  const at = (name: string, value: string, reg: number): HardwareValue => ({ name, value, addr: BASE + reg });

  const control = w(0x100);
  const planes = aga && control & 0x10 ? 8 : (control >> 12) & 7;
  const ham = Boolean(control & 0x800);
  const dual = Boolean(control & 0x400);
  const colours = ham ? (planes === 8 ? 'HAM8' : 'HAM6') : planes === 6 && !dual && !aga ? 'EHB' : t('{0} colours', 1 << (dual ? Math.ceil(planes / 2) : planes));
  const resolution = control & 0x8000 ? 'HIRES' : control & 0x40 ? 'SHRES' : 'LORES';
  const mode = planes
    ? [resolution, t('{0} bitplanes', planes), colours, dual && t('two playfields'), control & 4 && t('interlaced')].filter(Boolean).join(', ')
    : t('no bitplanes');
  const [top, bottom] = [w(0x8e) >> 8, w(0x90) >> 8];
  const [left, right] = [w(0x8e) & 0xff, (w(0x90) & 0xff) + 256];
  const lines = (bottom < 0x80 ? bottom + 256 : bottom) - top;
  const dma = w(0x002);
  const scroll = w(0x102);

  return {
    general: [
      at(t('Mode'), mode, 0x100),
      at(t('Window'), t('{0} x {1} from line {2}', right - left, lines, top), 0x8e),
      at(t('Fine scroll'), `${scroll & 15}, ${(scroll >> 4) & 15}`, 0x102),
      ...Array.from({ length: planes }, (_, i) => at(t('Bitplane {0}', i + 1), pointer(l(0xe0 + i * 4)), 0xe0 + i * 4)),
      at(t('Modulo'), `${(w(0x108) << 16) >> 16}, ${(w(0x10a) << 16) >> 16}`, 0x108),
      at('Copper 1', pointer(l(0x80)), 0x80),
      at('Copper 2', pointer(l(0x84)), 0x84),
      at('DMACON', `$${hex(dma, 4)} ${names(DMA, dma)}`, 0x002),
      at('INTENA', `$${hex(w(0x01c), 4)} ${names(INTERRUPTS, w(0x01c))}`, 0x01c),
      at('INTREQ', `$${hex(w(0x01e), 4)} ${names(INTERRUPTS, w(0x01e))}`, 0x01e),
      at('Blitter', `${dma & 0x4000 ? t('busy') : t('ready')}, BLTCON0 $${hex(w(0x40), 4)}, BLTCON1 $${hex(w(0x42), 4)}`, 0x40),
      ...[0, 1, 2, 3].map((n) => {
        const reg = 0xa0 + n * 16;
        return at(t('Audio {0}', n), `${(dma >> n) & 1 ? t('on') : t('off')}, ${pointer(l(reg))}, ${t('{0} words, period {1}, volume {2}', w(reg + 4), w(reg + 6), w(reg + 8) & 127)}`, reg);
      }),
      // On AGA these are the upper halves of the first of eight banks.
      ...[0, 1, 2, 3].map((n) => at(t('Colours {0} to {1}', n * 8, n * 8 + 7), Array.from({ length: 8 }, (_, i) => hex(w(0x180 + (n * 8 + i) * 2) & 0xfff, 3)).join(' '), 0x180 + n * 16)),
    ],
    sprites: Array.from({ length: 8 }, (_, i) => at(`Sprite ${i}`, pointer(l(0x120 + i * 4)), 0x120 + i * 4)),
    spritesOn: dma & 0x20 && dma & 0x200 ? 8 : 0,
    bitmap: true, screen: 0, columns: 0, rows: 0, lower: false,
  };
}
