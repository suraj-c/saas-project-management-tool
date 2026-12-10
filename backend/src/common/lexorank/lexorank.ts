/**
 * LexoRank-style fractional indexing over a base-36 alphabet.
 *
 * Keys are plain strings ordered lexicographically. `between(a, b)` returns a
 * key strictly between `a` and `b` (either may be null meaning -inf / +inf).
 * Generated keys never end in '0', which guarantees a key can always be found
 * between any two distinct existing keys. Keys grow only when repeatedly
 * inserting at the same spot; callers rebalance when `needsRebalance` is true.
 */
export const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const BASE = ALPHABET.length;
export const MAX_KEY_LENGTH = 48;

function idx(ch: string): number {
  const i = ALPHABET.indexOf(ch);
  if (i < 0) throw new Error(`Invalid rank character: ${ch}`);
  return i;
}

export function between(prev: string | null | undefined, next: string | null | undefined): string {
  const a = prev ?? '';
  const b = next ?? '';
  if (a && b && a >= b) throw new Error(`Invalid rank bounds: "${a}" >= "${b}"`);
  if (b && b.endsWith('0')) throw new Error(`Invalid upper bound "${b}" (keys must not end in 0)`);

  let out = '';
  let i = 0;
  let boundedAbove = b !== '';
  for (;;) {
    const ca = i < a.length ? idx(a[i]) : 0;
    const cb = boundedAbove && i < b.length ? idx(b[i]) : BASE;
    if (cb - ca > 1) {
      out += ALPHABET[Math.floor((ca + cb) / 2)];
      return out;
    }
    out += ALPHABET[ca];
    if (ca !== cb) boundedAbove = false;
    i++;
  }
}

/** Key placed before everything (given the current first key). */
export function head(first: string | null | undefined): string {
  return between(null, first);
}

/** Key placed after everything (given the current last key). */
export function tail(last: string | null | undefined): string {
  return between(last, null);
}

export function needsRebalance(key: string): boolean {
  return key.length > MAX_KEY_LENGTH;
}

/** Evenly spaced keys for `count` items — used to rewrite a column after keys get too long. */
export function rebalance(count: number): string[] {
  if (count <= 0) return [];
  // Use a fixed width so the keys are short and well spaced: width grows with count.
  const width = Math.max(2, Math.ceil(Math.log(count + 2) / Math.log(BASE)) + 1);
  const span = Math.pow(BASE, width);
  const step = Math.floor(span / (count + 1));
  const keys: string[] = [];
  for (let n = 1; n <= count; n++) {
    let v = step * n;
    let s = '';
    for (let w = 0; w < width; w++) {
      s = ALPHABET[v % BASE] + s;
      v = Math.floor(v / BASE);
    }
    // Keys must not end with '0' — bump the last digit if needed (still strictly increasing because step > 1).
    if (s.endsWith('0')) s = s.slice(0, -1) + '1';
    keys.push(s);
  }
  return keys;
}

export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
