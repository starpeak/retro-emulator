// Text to key presses, for tests and the MCP server.
import { t } from '../l10n';
import type { KeyInput } from './Keyboard';

/** Special keys as browser key codes, see keymap.ts. */
const KEYS: Record<string, string> = {
  RETURN: 'Enter', RUNSTOP: 'Escape', RESTORE: 'PageUp', HOME: 'Home', DEL: 'Backspace', SPACE: 'Space', CTRL: 'Tab', CBM: 'ControlLeft', ESC: 'End', HELP: 'Help',
  OPTION: 'F2', SELECT: 'F3', START: 'F4', PAUSE: 'F2', RESET: 'F5', BREAK: 'End',
  UP: 'ArrowUp', DOWN: 'ArrowDown', LEFT: 'ArrowLeft', RIGHT: 'ArrowRight',
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`F${n}`, `F${n}`])),
};
export const KEY_NAMES = Object.keys(KEYS);
/** Frames a key is held, and frames until the next one. */
export const KEY_FRAMES = 4;

/** {F1} and other special keys in braces, a line break is RETURN. */
export function parseKeys(text: string): KeyInput[] {
  return [...text.matchAll(/\{(\w+)\}|\r?\n|[^]/gu)].map((m) => {
    if (m[1] !== undefined) {
      const code = KEYS[m[1].toUpperCase()];
      if (!code) throw new Error(t('Unknown key {0}. Available: {1}', m[0], KEY_NAMES.join(', ')));
      return { code, key: code };
    }
    if (m[0].endsWith('\n')) return { code: 'Enter', key: 'Enter' };
    const key = m[0]; // upper case is the normal case on most of these machines, see Keyboard.ts
    return { code: `char ${key}`, key };
  });
}

export const unknownCharacter = (key: string, typed: number) => new Error(t('This computer has no character "{0}" ({1} keys typed).', key, typed));
