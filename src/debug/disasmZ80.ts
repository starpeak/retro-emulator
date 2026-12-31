// Disassembler for the Z80 including the undocumented instructions. Decoded by the bit fields of the opcode, x yyy zzz.
import { hex, type Instruction } from './disasm6502';

const R = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
const RP = ['BC', 'DE', 'HL', 'SP'];
const RP2 = ['BC', 'DE', 'HL', 'AF'];
const CC = ['NZ', 'Z', 'NC', 'C', 'PO', 'PE', 'P', 'M'];
const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];
const ROT = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SLL', 'SRL'];
const BIT = ['', 'BIT', 'RES', 'SET'];
const SINGLE = ['RLCA', 'RRCA', 'RLA', 'RRA', 'DAA', 'CPL', 'SCF', 'CCF'];
const BLOCK = [['LDI', 'CPI', 'INI', 'OUTI'], ['LDD', 'CPD', 'IND', 'OUTD'], ['LDIR', 'CPIR', 'INIR', 'OTIR'], ['LDDR', 'CPDR', 'INDR', 'OTDR']];
const IM = ['0', '0', '1', '2', '0', '0', '1', '2'];

/** at: a byte of the address space, for addresses beyond its end, too. */
export function disassembleZ80(at: (addr: number) => number, addr: number): Instruction {
  let p = addr;
  let target: number | undefined;
  const byte = () => at(p++ & 0xffff) & 0xff;
  const signed = (v: number) => (v << 24) >> 24;
  const n = () => `$${hex(byte(), 2)}`;
  const word = () => byte() | (byte() << 8);
  const nn = () => { target = word(); return `$${hex(target, 4)}`; };
  const relative = () => { const d = signed(byte()); target = (p + d) & 0xffff; return `$${hex(target, 4)}`; };
  const instruction = (text: string): Instruction => {
    const bytes = Array.from({ length: p - addr }, (_, i) => at((addr + i) & 0xffff) & 0xff);
    return { addr, bytes, text, target };
  };

  let op = byte();
  /** IX or IY instead of HL. Of several prefixes in a row only the last one counts; the others are shown as data. */
  let index: 'IX' | 'IY' | undefined;
  if (op === 0xdd || op === 0xfd) {
    const next = at(p & 0xffff) & 0xff;
    if (next === 0xdd || next === 0xfd || next === 0xed) return instruction(`DB $${hex(op, 2)}`);
    index = op === 0xdd ? 'IX' : 'IY';
    op = byte();
  }
  let displaced: string | undefined;
  /** (IX+5): the distance is read once, right behind the opcode. */
  const memory = () => {
    if (!index) return '(HL)';
    if (displaced === undefined) { const d = signed(byte()); displaced = `(${index}${d < 0 ? '-' : '+'}$${hex(Math.abs(d), 2)})`; }
    return displaced;
  };
  const pair = (names: string[], i: number) => (i === 2 && index ? index : names[i]);
  /** withMemory: the instruction also uses (IX+d), so H and L are the normal ones */
  const reg = (i: number, withMemory = false) => (i === 6 ? memory() : index && !withMemory && (i === 4 || i === 5) ? `${index}${R[i]}` : R[i]);

  if (op === 0xcb) {
    if (index) memory();
    const c = byte();
    const [x, y, z] = [c >> 6, (c >> 3) & 7, c & 7];
    // The undocumented ones also put the result into a register.
    const operand = index ? `${memory()}${z !== 6 && x !== 1 ? `,${R[z]}` : ''}` : R[z];
    return instruction(x ? `${BIT[x]} ${y},${operand}` : `${ROT[y]} ${operand}`);
  }
  if (op === 0xed) {
    const c = byte();
    const [x, y, z] = [c >> 6, (c >> 3) & 7, c & 7];
    const [rp, q] = [RP[y >> 1], y & 1];
    if (x === 2 && z < 4 && y > 3) return instruction(BLOCK[y - 4][z]);
    if (x !== 1) return instruction(`DB $ED,$${hex(c, 2)}`);
    switch (z) {
      case 0: return instruction(y === 6 ? 'IN (C)' : `IN ${R[y]},(C)`);
      case 1: return instruction(`OUT (C),${y === 6 ? '0' : R[y]}`);
      case 2: return instruction(`${q ? 'ADC' : 'SBC'} HL,${rp}`);
      case 3: return instruction(q ? `LD ${rp},(${nn()})` : `LD (${nn()}),${rp}`);
      case 4: return instruction('NEG');
      case 5: return instruction(y === 1 ? 'RETI' : 'RETN');
      case 6: return instruction(`IM ${IM[y]}`);
      default: return instruction(['LD I,A', 'LD R,A', 'LD A,I', 'LD A,R', 'RRD', 'RLD', 'DB $ED,$77', 'DB $ED,$7F'][y]);
    }
  }

  const [x, y, z] = [op >> 6, (op >> 3) & 7, op & 7];
  const [half, q] = [y >> 1, y & 1];
  const text = (): string => {
    if (x === 1) {
      if (op === 0x76) return 'HALT';
      const withMemory = y === 6 || z === 6;
      return `LD ${reg(y, withMemory)},${reg(z, withMemory)}`;
    }
    if (x === 2) return `${ALU[y]}${reg(z)}`;
    if (x === 0) {
      switch (z) {
        case 0:
          if (y === 0) return 'NOP';
          if (y === 1) return "EX AF,AF'";
          return y === 2 ? `DJNZ ${relative()}` : y === 3 ? `JR ${relative()}` : `JR ${CC[y - 4]},${relative()}`;
        case 1: return q ? `ADD ${pair(RP, 2)},${pair(RP, half)}` : `LD ${pair(RP, half)},${nn()}`;
        case 2:
          if (half === 0) return q ? 'LD A,(BC)' : 'LD (BC),A';
          if (half === 1) return q ? 'LD A,(DE)' : 'LD (DE),A';
          if (half === 2) return q ? `LD ${pair(RP, 2)},(${nn()})` : `LD (${nn()}),${pair(RP, 2)}`;
          return q ? `LD A,(${nn()})` : `LD (${nn()}),A`;
        case 3: return `${q ? 'DEC' : 'INC'} ${pair(RP, half)}`;
        case 4: return `INC ${reg(y)}`;
        case 5: return `DEC ${reg(y)}`;
        case 6: { const to = reg(y); return `LD ${to},${n()}`; }
        default: return SINGLE[y];
      }
    }
    switch (z) {
      case 0: return `RET ${CC[y]}`;
      case 1: return q ? ['RET', 'EXX', `JP (${pair(RP, 2)})`, `LD SP,${pair(RP, 2)}`][half] : `POP ${pair(RP2, half)}`;
      case 2: return `JP ${CC[y]},${nn()}`;
      case 3:
        switch (y) {
          case 0: return `JP ${nn()}`;
          case 2: return `OUT (${n()}),A`;
          case 3: return `IN A,(${n()})`;
          case 4: return `EX (SP),${pair(RP, 2)}`;
          case 5: return 'EX DE,HL';
          default: return y === 6 ? 'DI' : 'EI';
        }
      case 4: return `CALL ${CC[y]},${nn()}`;
      case 5: return q ? `CALL ${nn()}` : `PUSH ${pair(RP2, half)}`;
      case 6: return `${ALU[y]}${n()}`;
      default: target = y * 8; return `RST $${hex(y * 8, 2)}`;
    }
  };
  return instruction(text());
}

/** S Z 5 H 3 P/V N C, set ones in upper case. */
export const flagsZ80 = (f: number): string => [...'SZ5H3PNC'].map((c, i) => (f & (0x80 >> i) ? c : /\d/.test(c) ? '-' : c.toLowerCase())).join('');
