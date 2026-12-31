// What a core needs to know to become a certain computer; shared by the tab and headless.
import type { LibretroOptions } from './LibretroCore';
import type { Computer } from './machines';
import { atariOptions } from './atariOptions';
import { puaeOptions } from './puaeOptions';
import { spectrumOptions } from './spectrumOptions';
import { viceOptions } from './viceOptions';

/** system: ROM files, because the cores contain none of the originals: a Kickstart, or those of romsFor() in roms.ts. */
export const coreOptions = (computer: Computer, content?: { name: string; data: Uint8Array }, system?: Record<string, Uint8Array>): LibretroOptions =>
  (computer.machine === 'amiga' ? puaeOptions(computer, content, system) : computer.machine === 'atari' ? atariOptions(computer, content, system) : computer.machine === 'spectrum' ? spectrumOptions(computer, content) : { ...viceOptions(computer, content), system });
