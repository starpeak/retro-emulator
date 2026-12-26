// An operation of the blitter of the Amiga: its registers at the start, in the order of frontend_debug_blit in puae_debug.c.
export interface Blit {
  /** the instruction that has started it, of the CPU or of the copper */
  pc: number;
  copper: boolean;
  /** pictures since power-on, and the line of the picture */
  picture: number;
  line: number;
  con0: number;
  con1: number;
  /** masks for the first and the last word of a row */
  first: number;
  last: number;
  /** A, B, C, D */
  pointers: [number, number, number, number];
  modulos: [number, number, number, number];
  /** in words and rows */
  width: number;
  height: number;
  /** A, B, C: used instead of memory if the channel is off */
  data: [number, number, number];
  /** DMA of the blitter was on; otherwise it waits */
  on: boolean;
}

export function blitFrom(f: (field: number) => number): Blit {
  const u = (n: number) => f(n) >>> 0;
  return {
    pc: u(0), copper: f(1) !== 0, picture: f(2), line: f(3), con0: f(4) & 0xffff, con1: f(5) & 0xffff, first: f(6) & 0xffff, last: f(7) & 0xffff,
    pointers: [u(8), u(9), u(10), u(11)], modulos: [f(12), f(13), f(14), f(15)], width: f(16), height: f(17), data: [f(18) & 0xffff, f(19) & 0xffff, f(20) & 0xffff], on: f(21) !== 0,
  };
}
