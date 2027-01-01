// What a core needs to know to become a certain computer; shared by the tab and headless.
import { t } from '../../l10n';
import type { LibretroOptions } from './LibretroCore';
import { familyOf, MACHINES, type Computer } from './machines';
import { atariOptions } from './atariOptions';
import { consoleOptions } from './consoleOptions';
import { puaeOptions } from './puaeOptions';
import { spectrumOptions } from './spectrumOptions';
import { viceOptions } from './viceOptions';

/** system: ROM files, because the cores contain none of the originals: a Kickstart, or those of romsFor() in roms.ts. */
export const coreOptions = (computer: Computer, content?: { name: string; data: Uint8Array }, system?: Record<string, Uint8Array>): LibretroOptions => {
  const { name, console } = MACHINES[computer.machine];
  if (console && !content) throw new Error(t('The {0} needs a cartridge: it does nothing without one.', name));
  return (computer.machine === 'amiga' ? puaeOptions(computer, content, system) : computer.machine === 'atari2600' || computer.machine === 'atari7800' ? consoleOptions(computer, content, system) : familyOf(computer.machine) === 'atari' ? atariOptions(computer, content, system) : computer.machine === 'spectrum' ? spectrumOptions(computer, content) : { ...viceOptions(computer, content), system });
};
