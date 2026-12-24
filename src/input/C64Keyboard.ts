// Translates key events of the host into C64 keys, without DOM.
//
// The typed character counts, not the position: Shift+Plus on a German keyboard gives "*", which is
// a key of its own without Shift on the C64. So Shift is set or suppressed to match the character.
// The RETROK codes refer to VICE's positional mapping
// (vice_keyboard_keymap=positional, retrodep/arch_keymap.c).

import { retroKey } from '../core/libretro/keymap';

const SHIFT_LEFT = 304;
const SHIFT_RIGHT = 303;
const DEL = 8;

/** shift: true = with Shift, false = without, null = as pressed on the host. */
interface Target { k: number; shift: boolean | null }

const CHARS = new Map<string, Target>();
const define = (chars: string, codes: number[], shift: boolean | null) =>
  [...chars].forEach((c, i) => CHARS.set(c, { k: codes[i], shift }));
const DIGITS = [48, 49, 50, 51, 52, 53, 54, 55, 56, 57];
define('0123456789', DIGITS, false);
define('!"#$%&\'()', DIGITS.slice(1), true);
//      +   -   @   *   £    ^    _   :   ;   =   ,   .   /     (^ = up arrow, _ = left arrow)
define('+-@*£^_:;=,./', [45, 61, 91, 93, 277, 127, 96, 59, 39, 92, 44, 46, 47], false);
define('<>?[]', [44, 46, 47, 59, 39], true);
CHARS.set(' ', { k: 32, shift: null });

export interface KeyInput {
  code: string;
  key: string;
  altKey?: boolean;
}

function translate(e: KeyInput): Target | null {
  if (/^[a-z]$/i.test(e.key)) return { k: e.key.toLowerCase().charCodeAt(0), shift: null };
  const char = CHARS.get(e.key);
  if (char) return char;
  // On German keyboards ^ is a dead key and reports no character.
  if (e.key === 'Dead') return /^(Backquote|IntlBackslash)$/.test(e.code) && !e.altKey ? CHARS.get('^')! : null;
  if (e.key.length === 1) return null; // character unknown to the C64 (ä, €, …)
  if (e.key === 'Delete') return { k: DEL, shift: false };
  if (e.key === 'Insert') return { k: DEL, shift: true };
  if (e.key === 'Enter') return { k: 13, shift: null };
  if (/^(Alt|Meta|CapsLock|Shift)/.test(e.code)) return null;
  const k = retroKey(e.code);
  return k === undefined ? null : { k, shift: null };
}

// The C64 scans the keyboard 60 times per second; keys pressed for less would be lost.
const MIN_FRAMES = 3;
// VICE delays every key event randomly by up to one frame (KEYBOARD_RAND in keyboard.c).
// When Shift changes, the new keys have to follow this many frames later, otherwise the C64 reads
// them with the old Shift.
const SHIFT_LEAD = 2;

export class C64Keyboard {
  private readonly held = new Map<string, Target & { since: number; released: boolean }>();
  private readonly hostShift = new Set<number>();
  private down = new Set<number>();
  private frameNo = 0;
  private shiftChangedAt = -Infinity;
  private deferred = false; // keys are waiting for a changed Shift

  constructor(private readonly send: (retrok: number, down: boolean) => void, private readonly shiftLead = SHIFT_LEAD) {}

  /** Returns true if the key has a counterpart on the C64. */
  press(e: KeyInput): boolean {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      this.hostShift.add(e.code === 'ShiftLeft' ? SHIFT_LEFT : SHIFT_RIGHT);
      this.apply();
      return true;
    }
    const t = translate(e);
    if (!t) return false;
    // A key still held with another Shift state would change its character: release it.
    for (const [code, h] of this.held) {
      if (h.shift !== t.shift && (h.shift !== null || t.shift !== null) && h.k !== 9 && h.k !== 306) this.held.delete(code);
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
    for (const h of this.held.values()) {
      want.add(h.k);
      if (h.shift !== null) shift = h.shift;
    }
    if (shift === true) want.add(SHIFT_LEFT);
    else if (shift === null) for (const s of this.hostShift) want.add(s);
    const isShift = (k: number) => k === SHIFT_LEFT || k === SHIFT_RIGHT;
    const shifted = (set: Set<number>) => set.has(SHIFT_LEFT) || set.has(SHIFT_RIGHT);
    if (shifted(want) !== shifted(this.down)) this.shiftChangedAt = this.frameNo;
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
