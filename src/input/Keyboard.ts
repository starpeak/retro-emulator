// Translates key events of the host into keys of the emulated computer, without DOM.
//
// The typed character counts, not the position: Shift+Plus on a German keyboard gives "*", which is
// a key of its own without Shift on the C64. So Shift is set or suppressed to match the character.
// The RETROK codes refer to VICE's positional mapping of the machine
// (vice_keyboard_keymap=positional, retrodep/arch_keymap.c).

import { retroKey } from '../core/libretro/keymap';
import { modelOf, type Computer } from '../core/libretro/machines';

const SHIFT_LEFT = 304;
const SHIFT_RIGHT = 303;
const CTRL_LEFT = 306;
const CTRL_RIGHT = 305;
const DEL = 8;
const TAB = 9;
const ESC = 27;

/** shift: true = with Shift, false = without, null = as pressed on the host. symbol: with Symbol Shift, the second one of the Spectrum. */
interface Target { k: number; shift: boolean | null; symbol?: true }

interface Layout {
  chars: Map<string, Target>;
  /** host keys that mean another key than the one in their place; null: there is no such key */
  keys: Record<string, number | Target | null>;
  /** there are no others */
  only?: true;
}

function layout(keys: Layout['keys'], ...groups: [chars: string, codes: number[], shift: boolean | null][]): Layout {
  const chars = new Map<string, Target>([[' ', { k: 32, shift: null }]]);
  for (const [text, codes, shift] of groups) [...text].forEach((c, i) => chars.set(c, { k: codes[i], shift }));
  return { chars, keys };
}

const DIGITS = [48, 49, 50, 51, 52, 53, 54, 55, 56, 57];
const NUMPAD = DIGITS.map((k) => k + 208);
// ^ is the up arrow, _ the left arrow. End is ESC where there is such a key, because Esc is RUN/STOP everywhere.

/** C64, VIC-20, C128 */
const C64 = layout({},
  ['0123456789', DIGITS, false],
  ['!"#$%&\'()', DIGITS.slice(1), true],
  ['+-@*£^_:;=,./', [45, 61, 91, 93, 277, 127, 96, 59, 39, 92, 44, 46, 47], false],
  ['<>?[]', [44, 46, 47, 59, 39], true]);

/** VICE puts the keys that the C64 lacks on F1 to F8 and the function keys on F9 to F12. */
const C128: Layout = {
  chars: C64.chars,
  keys: {
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`F${n}`, { k: 290 + ((n - 1) >> 1), shift: n % 2 === 0 }])),
    End: 282, Help: 286,
  },
};

/** C16, C116, Plus/4 */
const TED = layout({ End: 96, Help: 289 },
  ['0123456789', DIGITS, false],
  ['!"#$%&\'()', DIGITS.slice(1), true],
  ['+-@*£:;=,./', [45, 61, 91, 93, 277, 59, 39, 92, 44, 46, 47], false],
  ['<>?[]^_', [44, 46, 47, 59, 39, 48, 92], true]);

/** PET with graphics keyboard: digits only in the number block, every other character on a key of its own */
const PET_GRAPHICS = layout({ Home: 127, Tab: CTRL_LEFT, End: null, PageUp: null, PageDown: null },
  ['0123456789', NUMPAD, false],
  ['!"#$%\'&\\()', [...DIGITS.slice(1), 48], false],
  ['_^:;?@[]<>,', [45, 91, 59, 46, 47, 277, 278, 280, 279, 281, 44], false],
  ['./*-+=', [266, 267, 268, 269, 270, 271], false]);

/** PET with business keyboard: 8032 and the B models */
const PET_BUSINESS = layout({ Escape: CTRL_RIGHT, End: ESC, PageUp: null, PageDown: null },
  ['0123456789', DIGITS, false],
  ['!"#$%&\'()', DIGITS.slice(1), true],
  [':-^_[];@\\,./', [45, 61, 127, 96, 91, 93, 59, 39, 92, 44, 46, 47], false],
  ['*=+<>?', [45, 61, 59, 44, 46, 47], true]);

/** Amiga with the American keymap, which its Kickstart starts with. The right Amiga key is Page Down. */
const AMIGA = layout({ Escape: ESC, End: ESC, Help: 315, Tab: TAB, Delete: 127, ControlLeft: CTRL_LEFT, PageUp: 311, PageDown: 312 },
  ['0123456789', DIGITS, false],
  [')!@#$%^&*(', DIGITS, true],
  ["`-=[]\\;',./", [96, 45, 61, 91, 93, 92, 59, 39, 44, 46, 47], false],
  ['~_+{}|:"<>?', [96, 45, 61, 91, 93, 92, 59, 39, 44, 46, 47], true]);

/** Atari: F2 OPTION, F3 SELECT, F4 START, F5 RESET, End is BREAK, Page Down the key for inverse characters. */
const ATARI = layout({ Escape: ESC, Tab: TAB, Delete: 127, ControlLeft: CTRL_LEFT, ControlRight: CTRL_LEFT, Help: 287, End: 19, Pause: 19, PageDown: 96, PageUp: null, F1: null, F12: null },
  ['0123456789', DIGITS, false],
  ['!"#$%&\'@()', [...DIGITS.slice(1), 48], true],
  ['+-*=<>[]\\_;,./', [43, 45, 42, 61, 60, 62, 91, 93, 92, 95, 59, 44, 46, 47], false],
  [':?|^', [59, 47, 92, 42], true]);

/** Atari 5200, the keys of its controllers: digits, * and #, F4 START, P, F2 or Pause PAUSE, R or F5 RESET. */
const ATARI_5200: Layout = {
  ...layout({ F4: 285, F2: 112, Pause: 112, F5: 114 }, ['0123456789*#', [...DIGITS, 42, 35], false], ['pPrR', [112, 112, 114, 114], false]),
  only: true,
};
ATARI_5200.chars.delete(' ');

/** Atari 2600 and 7800, the switches: F2 or Pause PAUSE (7800), F3 SELECT, F4 or F5 RESET, F6 colour or black and white (2600), F7 and F8 difficulty. */
const SWITCHED: Layout = { chars: new Map(), keys: { F2: 283, Pause: 283, F3: 284, F4: 286, F5: 286, F6: 287, F7: 288, F8: 289 }, only: true };

/** ZX Spectrum: Ctrl is Symbol Shift, Esc and End are BREAK, Tab the extended mode. */
const SPECTRUM: Layout = layout({
  ControlLeft: CTRL_RIGHT, ControlRight: CTRL_RIGHT, Tab: TAB, Escape: { k: 32, shift: true }, End: { k: 32, shift: true },
  ArrowLeft: { k: 53, shift: true }, ArrowDown: { k: 54, shift: true }, ArrowUp: { k: 55, shift: true }, ArrowRight: { k: 56, shift: true },
  Home: null, PageUp: null, PageDown: null, ...Object.fromEntries(DIGITS.map((_, n) => [`F${n + 1}`, null])), F11: null, F12: null,
}, ['0123456789', DIGITS, false]);
for (const [i, c] of [...'!@#$%&\'()_'].entries()) SPECTRUM.chars.set(c, { k: DIGITS[(i + 1) % 10], shift: false, symbol: true });
for (const [c, key] of ['<r', '>t', ';o', '"p', '^h', '-j', '+k', '=l', ':z', '£x', '?c', '/v', '*b', ',n', '.m']) SPECTRUM.chars.set(c, { k: key.charCodeAt(0), shift: false, symbol: true });
// Unlike the others it starts with small letters and has no graphics on Shift.
for (let c = 65; c <= 90; c++) SPECTRUM.chars.set(String.fromCharCode(c), { k: c + 32, shift: true });

function layoutOf(computer: Computer): Layout {
  switch (computer.machine) {
    case 'amiga': return AMIGA;
    case 'atari': return ATARI;
    case 'atari5200': return ATARI_5200;
    case 'atari2600': case 'atari7800': return SWITCHED;
    case 'spectrum': return SPECTRUM;
    case 'c16': case 'c116': case 'plus4': return TED;
    case 'pet': return /^8|B$/.test(modelOf(computer)!) ? PET_BUSINESS : PET_GRAPHICS;
    case 'c128': return C128;
    default: return C64;
  }
}

export interface KeyInput {
  code: string;
  key: string;
  altKey?: boolean;
}

function translate(e: KeyInput, { chars, keys, only }: Layout): Target | null {
  const char = chars.get(e.key);
  if (char) return char;
  if (only) { const k = keys[e.code]; return typeof k === 'number' ? { k, shift: false } : k ?? null; }
  if (/^[a-z]$/i.test(e.key)) return { k: e.key.toLowerCase().charCodeAt(0), shift: null };
  // On German keyboards ^ is a dead key and reports no character.
  if (e.key === 'Dead') return /^(Backquote|IntlBackslash)$/.test(e.code) && !e.altKey ? chars.get('^')! : null;
  if (e.key.length === 1) return null; // character unknown to the machine (ä, €, …)
  if (e.key === 'Delete' && !Object.hasOwn(keys, 'Delete')) return { k: DEL, shift: false };
  if (e.key === 'Insert') return { k: DEL, shift: true };
  if (e.key === 'Enter') return { k: 13, shift: null };
  if (/^(Alt|Meta|CapsLock|Shift)/.test(e.code)) return null;
  const k = Object.hasOwn(keys, e.code) ? keys[e.code] : retroKey(e.code);
  if (k === undefined || k === null) return null;
  return typeof k === 'number' ? { k, shift: null } : k;
}

// The machines scan the keyboard 60 times per second; keys pressed for less would be lost.
const MIN_FRAMES = 3;
// VICE delays every key event randomly by up to one frame (KEYBOARD_RAND in keyboard.c).
// When Shift changes, the new keys have to follow this many frames later, otherwise the C64 reads
// them with the old Shift.
const SHIFT_LEAD = 2;

export class Keyboard {
  private readonly held = new Map<string, Target & { since: number; released: boolean }>();
  private readonly hostShift = new Set<number>();
  private down = new Set<number>();
  private frameNo = 0;
  private symbol = false;
  private shiftChangedAt = -Infinity;
  private deferred = false; // keys are waiting for a changed Shift

  private readonly layout: Layout;

  constructor(private readonly send: (retrok: number, down: boolean) => void, computer: Computer = { machine: 'c64' }, private readonly shiftLead = SHIFT_LEAD) {
    this.layout = layoutOf(computer);
  }

  /** Returns true if the key has a counterpart on the machine. */
  press(e: KeyInput): boolean {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      this.hostShift.add(e.code === 'ShiftLeft' ? SHIFT_LEFT : SHIFT_RIGHT);
      this.apply();
      return true;
    }
    const t = translate(e, this.layout);
    if (!t) return false;
    // A key still held with another Shift state would change its character: release it.
    for (const [code, h] of this.held) {
      if ((h.shift !== t.shift && (h.shift !== null || t.shift !== null) && h.k !== TAB && h.k !== CTRL_LEFT) || h.symbol !== t.symbol) this.held.delete(code);
    }
    this.held.set(e.code, { ...t, since: this.frameNo, released: false });
    this.apply();
    return true;
  }

  release(code: string): void {
    if (code === 'ShiftLeft' || code === 'ShiftRight') {
      this.hostShift.delete(code === 'ShiftLeft' ? SHIFT_LEFT : SHIFT_RIGHT);
    } else {
      const h = this.held.get(code);
      if (!h) return;
      h.released = true;
      if (this.frameNo - h.since >= MIN_FRAMES) this.held.delete(code);
    }
    this.apply();
  }

  /** Call after every frame of the core. */
  frame(): void {
    this.frameNo++;
    let changed = this.deferred;
    for (const [code, h] of this.held) {
      if (h.released && this.frameNo - h.since >= MIN_FRAMES) { this.held.delete(code); changed = true; }
    }
    if (changed) this.apply();
  }

  releaseAll(): void {
    this.held.clear();
    this.hostShift.clear();
    this.apply();
  }

  private apply(): void {
    const want = new Set<number>();
    let shift: boolean | null = null;
    const symbol = [...this.held.values()].some((h) => h.symbol);
    if (symbol) want.add(CTRL_RIGHT);
    for (const h of this.held.values()) {
      want.add(h.k);
      if (h.shift !== null) shift = h.shift;
    }
    if (shift === true) want.add(SHIFT_LEFT);
    else if (shift === null) for (const s of this.hostShift) want.add(s);
    const isShift = (k: number) => k === SHIFT_LEFT || k === SHIFT_RIGHT || (symbol && k === CTRL_RIGHT);
    const shifted = (set: Set<number>) => set.has(SHIFT_LEFT) || set.has(SHIFT_RIGHT);
    if (shifted(want) !== shifted(this.down) || symbol !== this.symbol) this.shiftChangedAt = this.frameNo;
    this.symbol = symbol;
    this.deferred = false;
    if (this.frameNo - this.shiftChangedAt < this.shiftLead) {
      for (const k of want) if (!isShift(k) && !this.down.has(k)) { want.delete(k); this.deferred = true; }
    }

    for (const k of this.down) if (!want.has(k)) this.send(k, false);
    for (const k of want) if (!this.down.has(k)) this.send(k, true);
    this.down = want;
    if (this.deferred) for (const h of this.held.values()) if (!want.has(h.k)) h.since = this.frameNo + 1;
  }
}
