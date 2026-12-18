// Fractional indexing, a port of server/internal/doc/frac.go. A key is a string over
// 0-9A-Za-z, compared as plain strings; between two keys there is always another.
// Both ports are checked against protocol/testdata/frac-vectors.json.
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const MAX_LEN = 64;

export const validKey = (s: string): boolean => s.length > 0 && s.length <= MAX_LEN && !s.endsWith('0') && [...s].every((c) => DIGITS.includes(c));

const mid = (a: string, b: string): string => {
  if (b !== '') {
    let n = 0;
    while (n < b.length && (n < a.length ? a[n] : '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + mid(a.slice(n), b.slice(n));
  }
  const da = a === '' ? 0 : DIGITS.indexOf(a[0]);
  const db = b === '' ? DIGITS.length : DIGITS.indexOf(b[0]);
  if (db - da > 1) {
    if (b === '') return DIGITS[da + 1];
    if (a === '') return DIGITS[db - 1];
    return DIGITS[Math.floor((da + db + 1) / 2)];
  }
  if (b.length > 1) return b[0];
  return DIGITS[da] + mid(a.slice(1), '');
};

/** A key strictly between a and b. '' for a means "before everything", '' for b "after everything". */
export const keyBetween = (a: string, b: string): string => {
  if ((a !== '' && !validKey(a)) || (b !== '' && !validKey(b))) throw new Error('bad key');
  if (b !== '' && a >= b) throw new Error('keys out of order');
  return mid(a, b);
};
