// Programs for the 8-bit computers of Atari: segments with start and end address, $ffff in front of the first one.

const RUN = 0x02e0;
const INIT = 0x02e2;

/** Where the program begins: its run address, otherwise the first segment. undefined: this is no such file. */
export function xexEntry(data: Uint8Array): number | undefined {
  const word = (at: number) => data[at] | (data[at + 1] << 8);
  if (data.length < 7 || word(0) !== 0xffff) return undefined;
  let run: number | undefined;
  let first: number | undefined;
  for (let at = 0; at + 4 < data.length;) {
    if (word(at) === 0xffff) { at += 2; continue; }
    const [start, end] = [word(at), word(at + 2)];
    if (end < start) break;
    at += 4;
    if (start <= RUN && end > RUN && at + RUN - start + 1 < data.length) run = word(at + RUN - start);
    if (start < RUN || start > INIT + 1) first ??= start;
    at += end - start + 1;
  }
  return run ?? first;
}
