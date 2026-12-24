// Browser key codes (KeyboardEvent.code) to RETROK_* from libretro.h.
// Positional: the place of the key counts, not the character of the host layout.

const RETROK: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, Space: 32,
  Quote: 39, Comma: 44, Minus: 45, Period: 46, Slash: 47, Semicolon: 59, Equal: 61,
  BracketLeft: 91, Backslash: 92, BracketRight: 93, Backquote: 96, IntlBackslash: 60,
  Delete: 127,
  ArrowUp: 273, ArrowDown: 274, ArrowRight: 275, ArrowLeft: 276,
  Insert: 277, Home: 278, End: 279, PageUp: 280, PageDown: 281,
  F1: 282, F2: 283, F3: 284, F4: 285, F5: 286, F6: 287, F7: 288, F8: 289,
  F9: 290, F10: 291, F11: 292, F12: 293,
  ShiftRight: 303, ShiftLeft: 304, ControlRight: 305, ControlLeft: 306,
  AltRight: 307, AltLeft: 308, MetaRight: 309, MetaLeft: 310,
};
for (let i = 0; i < 26; i++) RETROK[`Key${String.fromCharCode(65 + i)}`] = 97 + i;
for (let i = 0; i < 10; i++) RETROK[`Digit${i}`] = 48 + i;

/** RETROK code for a KeyboardEvent.code, undefined if there is none. */
export function retroKey(code: string): number | undefined {
  return RETROK[code];
}
