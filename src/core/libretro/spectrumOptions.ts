// Settings for Fuse, the core for the ZX Spectrum. Its ROMs are part of it, Amstrad allows that.
import { JOY, type LibretroOptions } from './LibretroCore';
import { modelOf, type Computer } from './machines';

// externs.h of the core: subclasses of joypad and keyboard
const KEMPSTON = 0x201;
const SINCLAIR = 0x301;
const KEYBOARD = 0x103;

export function spectrumOptions(computer: Computer, content?: { name: string; data: Uint8Array }): LibretroOptions {
  return {
    computer,
    content,
    options: {
      fuse_machine: `Spectrum ${modelOf(computer)}`,
      fuse_auto_machine: computer.model ? 'disabled' : 'enabled', // for tapes that need 128 KB
      fuse_load_sound: 'disabled',
    },
    joystickPorts: [1, 2],
    devices: [KEMPSTON, SINCLAIR, KEYBOARD],
    fire: JOY.A,
  };
}
