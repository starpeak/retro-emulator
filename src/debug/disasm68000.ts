// Instructions of the 68000 family. The core decodes them, because it knows which CPU it emulates; here the text gets
// the usual syntax, d(An) instead of (An,d), and jumps their target.
import { hex, type Instruction } from './disasm6502';

const s8 = (v: number) => (v << 24) >> 24;
const s16 = (v: number) => (v << 16) >> 16;
export const word = (b: ArrayLike<number>, i: number): number => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
export const long = (b: ArrayLike<number>, i: number): number => (word(b, i) * 0x10000 + word(b, i + 2)) >>> 0;

/** Target of a branch, also DBcc and BSR; undefined for all others. */
export function branchTarget(addr: number, b: ArrayLike<number>, length: number): number | undefined {
  const op = word(b, 0);
  if (op >> 12 === 6) {
    const short = op & 0xff;
    return (addr + 2 + (short === 0 ? s16(word(b, 2)) : short === 0xff && length === 6 ? long(b, 2) | 0 : s8(short))) >>> 0;
  }
  return (op & 0xf0f8) === 0x50c8 ? (addr + 2 + s16(word(b, 2))) >>> 0 : undefined;
}

/** Where the extension word of the first operand is; the displacement of (pc) counts from there. */
function extensionAt(op: number): number {
  if (op >> 12 === 0 && !(op & 0x100)) return (op & 0xff00) !== 0x0800 && (op & 0xc0) === 0x80 ? 6 : 4; // immediate value first
  return (op & 0xff80) === 0x4c80 || (op & 0xff80) === 0x4c00 ? 4 : 2; // list of registers first
}

/** raw: what the core writes, "00040058 jsr (pc,$ffb4)" */
export function instruction68000(addr: number, bytes: number[], raw: string): Instruction {
  const op = word(bytes, 0);
  let text = raw.trim().replace(/^[0-9a-f]{8}\s*/i, '');
  let target = branchTarget(addr, bytes, bytes.length);
  if (!text || (/^illegal/.test(text) && op !== 0x4afc)) return { addr, bytes, text: `dc.w $${hex(op, 4)}` };
  const place = (v: number) => (target = v >>> 0, `$${hex(target, 6)}`);
  if (target !== undefined) text = text.replace(/#\$[0-9a-f]+$/i, `$${hex(target, 6)}`);
  text = text
    .replace(/\(pc,\$([0-9a-f]+)\)/i, (_, d: string) => `${place(addr + extensionAt(op) + s16(parseInt(d, 16)))}(pc)`)
    .replace(/\(pc,([^,()]+),\$[0-9a-f]+=\$([0-9a-f]+)\)/i, (_, index: string, at: string) => `${place(parseInt(at, 16))}(pc,${index})`)
    .replace(/\((a\d),(-?)\$0*([0-9a-f]+)\)/gi, (_, reg: string, sign: string, d: string) => `${sign}$${d.toUpperCase()}(${reg})`)
    .replace(/\((a\d),([ad]\d\.[wl](?:\*\d)?),(-?)\$0*([0-9a-f]+)\)/gi, (_, reg: string, index: string, sign: string, d: string) => `${sign}$${d.toUpperCase()}(${reg},${index})`)
    .replace(/(^|[^#])\$([0-9a-f]{8})\b/gi, (_, before: string, at: string) => before + place(parseInt(at, 16)))
    .replace(/#?\$[0-9a-f]+/gi, (v) => v.toUpperCase());
  return { addr, bytes, text, target };
}
