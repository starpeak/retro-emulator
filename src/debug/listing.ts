// Lines of a document that shows the state of the chips, and what the editor can do with them.
export interface ShownLine {
  text: string;
  /** an instruction that a breakpoint in this line means, of the copper or of the CPU; missing for titles */
  addr?: number;
  copper?: boolean;
  /** $rgb */
  colour?: number;
  /** the chip is here */
  current?: boolean;
  /** where this is in the program; line from 1 on */
  source?: { file: string; line: number };
}

/** Schemes of these documents in VS Code. */
export const COPPER_SCHEME = 'retro-copper';
export const BLITTER_SCHEME = 'retro-blitter';
export const isListing = (path = ''): boolean => [COPPER_SCHEME, BLITTER_SCHEME].some((s) => path.startsWith(`${s}:`));
