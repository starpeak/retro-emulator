// Disassembler for 6502/6510 including the undocumented instructions VICE executes.

type Mode = 'imp' | 'acc' | 'imm' | 'zp' | 'zpx' | 'zpy' | 'izx' | 'izy' | 'abs' | 'abx' | 'aby' | 'ind' | 'rel';

const LENGTH: Record<Mode, number> = { imp: 1, acc: 1, imm: 2, zp: 2, zpx: 2, zpy: 2, izx: 2, izy: 2, abs: 3, abx: 3, aby: 3, ind: 3, rel: 2 };

// 16 opcodes per row. Addressing mode by column, exceptions below.
const NAMES = `
BRK ORA JAM SLO NOP ORA ASL SLO PHP ORA ASL ANC NOP ORA ASL SLO
BPL ORA JAM SLO NOP ORA ASL SLO CLC ORA NOP SLO NOP ORA ASL SLO
JSR AND JAM RLA BIT AND ROL RLA PLP AND ROL ANC BIT AND ROL RLA
BMI AND JAM RLA NOP AND ROL RLA SEC AND NOP RLA NOP AND ROL RLA
RTI EOR JAM SRE NOP EOR LSR SRE PHA EOR LSR ALR JMP EOR LSR SRE
BVC EOR JAM SRE NOP EOR LSR SRE CLI EOR NOP SRE NOP EOR LSR SRE
RTS ADC JAM RRA NOP ADC ROR RRA PLA ADC ROR ARR JMP ADC ROR RRA
BVS ADC JAM RRA NOP ADC ROR RRA SEI ADC NOP RRA NOP ADC ROR RRA
NOP STA NOP SAX STY STA STX SAX DEY NOP TXA ANE STY STA STX SAX
BCC STA JAM SHA STY STA STX SAX TYA STA TXS TAS SHY STA SHX SHA
LDY LDA LDX LAX LDY LDA LDX LAX TAY LDA TAX LXA LDY LDA LDX LAX
BCS LDA JAM LAX LDY LDA LDX LAX CLV LDA TSX LAS LDY LDA LDX LAX
CPY CMP NOP DCP CPY CMP DEC DCP INY CMP DEX SBX CPY CMP DEC DCP
BNE CMP JAM DCP NOP CMP DEC DCP CLD CMP NOP DCP NOP CMP DEC DCP
CPX SBC NOP ISC CPX SBC INC ISC INX SBC NOP SBC CPX SBC INC ISC
BEQ SBC JAM ISC NOP SBC INC ISC SED SBC NOP ISC NOP SBC INC ISC
`.trim().split(/\s+/);

const EVEN: Mode[] = ['imm', 'izx', 'imm', 'izx', 'zp', 'zp', 'zp', 'zp', 'imp', 'imm', 'imp', 'imm', 'abs', 'abs', 'abs', 'abs'];
const ODD: Mode[] = ['rel', 'izy', 'imp', 'izy', 'zpx', 'zpx', 'zpx', 'zpx', 'imp', 'aby', 'imp', 'aby', 'abx', 'abx', 'abx', 'abx'];

function modeOf(op: number): Mode {
  if (NAMES[op] === 'JAM') return 'imp';
  switch (op) {
    case 0x00: case 0x40: case 0x60: return 'imp';
    case 0x20: return 'abs';
    case 0x6c: return 'ind';
    case 0x0a: case 0x2a: case 0x4a: case 0x6a: return 'acc';
    case 0x96: case 0x97: case 0xb6: case 0xb7: return 'zpy';
    case 0x9e: case 0x9f: case 0xbe: case 0xbf: return 'aby';
  }
  return (op & 0x10 ? ODD : EVEN)[op & 15];
}
const MODES = Array.from({ length: 256 }, (_, op) => modeOf(op));

export const hex = (v: number, digits: number) => v.toString(16).toUpperCase().padStart(digits, '0');

export interface Instruction {
  addr: number;
  bytes: number[];
  text: string;
  /** Jump or memory address in the operand, if absolute or relative. */
  target?: number;
}

export const instructionLength = (op: number) => LENGTH[MODES[op]];

/** mem: whole address space (64 KB). */
export function disassemble(mem: Uint8Array, addr: number): Instruction {
  const at = (i: number) => mem[(addr + i) & 0xffff];
  const op = at(0);
  const mode = MODES[op];
  const bytes = Array.from({ length: LENGTH[mode] }, (_, i) => at(i));
  const b = '$' + hex(at(1), 2);
  const word = at(1) | (at(2) << 8);
  const w = '$' + hex(word, 4);
  const branch = (addr + 2 + ((at(1) << 24) >> 24)) & 0xffff;
  const operand: Record<Mode, string> = {
    imp: '', acc: '', imm: '#' + b, zp: b, zpx: b + ',X', zpy: b + ',Y', izx: `(${b},X)`, izy: `(${b}),Y`,
    abs: w, abx: w + ',X', aby: w + ',Y', ind: `(${w})`, rel: '$' + hex(branch, 4),
  };
  const target = mode === 'rel' ? branch : bytes.length === 3 ? word : undefined;
  return { addr, bytes, text: `${NAMES[op]} ${operand[mode]}`.trim(), target };
}

/**
 * count instructions from the one at addr, shifted by offset instructions. Backwards, code is
 * ambiguous; we look for a start from which the instructions line up exactly with addr.
 * undefined marks places outside the address space.
 */
export function disassembleRange(mem: Uint8Array, addr: number, offset: number, count: number, decode = disassemble): (Instruction | undefined)[] {
  const before: Instruction[] = [];
  if (offset < 0) {
    let best: Instruction[] = [];
    // Up to 16 attempts; the further ahead the start, the safer the sequence has synchronised.
    for (let start = Math.max(0, addr + offset * 3 - 16), n = 0; n < 16 && start < addr; start++, n++) {
      const list: Instruction[] = [];
      let p = start;
      while (p < addr) { const i = decode(mem, p); list.push(i); p += i.bytes.length; }
      if (p === addr) { best = list; break; }
    }
    before.push(...best);
  }
  const out: (Instruction | undefined)[] = [];
  let p = addr;
  let index = 0;
  const first = offset;
  const last = offset + count;
  for (let i = first; i < Math.min(0, last); i++) out.push(before[before.length + i]);
  for (; index < last; index++) {
    if (p > 0xffff) { if (index >= first) out.push(undefined); continue; }
    const i = decode(mem, p);
    if (index >= first) out.push(i);
    p += i.bytes.length;
  }
  return out;
}

/** Processor status as letters, set flags in upper case. */
export const flags = (p: number) => [...'NV-BDIZC'].map((f, i) => (p & (0x80 >> i) ? f : f.toLowerCase())).join('');
