// Tablo formülleri: =A1+B2*3, =SUM(A1:A5), AVERAGE, MIN, MAX, COUNT, ROUND, ABS.
// eval kullanılmaz; küçük bir ayrıştırıcı. Döngüsel başvuru "#DÖNGÜ" döner.

export const colName = (index: number) => {
  let s = '';
  let n = index + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

const colIndex = (letters: string) => [...letters.toUpperCase()].reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0) - 1;

type Token = { t: 'num'; v: number } | { t: 'ref'; r: number; c: number } | { t: 'op'; v: string } | { t: 'fn'; v: string } | { t: 'str'; v: string };

const tokenize = (src: string): Token[] => {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const num = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (num) {
      out.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const ref = /^([A-Za-z]{1,2})(\d{1,4})(?![A-Za-z(])/.exec(src.slice(i));
    if (ref) {
      out.push({ t: 'ref', c: colIndex(ref[1]), r: Number(ref[2]) - 1 });
      i += ref[0].length;
      continue;
    }
    const fn = /^([A-Za-z]+)\s*\(/.exec(src.slice(i));
    if (fn) {
      out.push({ t: 'fn', v: fn[1].toUpperCase() });
      i += fn[0].length - 1;
      continue;
    }
    if ('+-*/(),:^'.includes(ch)) {
      out.push({ t: 'op', v: ch });
      i += 1;
      continue;
    }
    throw new Error('parse');
  }
  return out;
};

type Getter = (r: number, c: number) => number | string;

const toNum = (v: number | string | number[]) => {
  if (Array.isArray(v)) return v.reduce((a, b) => a + b, 0);
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

const parse = (tokens: Token[], get: Getter) => {
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = (v?: string) => {
    const tok = tokens[pos];
    if (v && !(tok && tok.t === 'op' && tok.v === v)) throw new Error('parse');
    pos += 1;
    return tok;
  };

  const rangeValues = (a: { r: number; c: number }, b: { r: number; c: number }) => {
    const vals: number[] = [];
    for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r += 1)
      for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c += 1) {
        const v = get(r, c);
        if (v !== '' && Number.isFinite(toNum(v))) vals.push(toNum(v));
      }
    return vals;
  };

  const args = (): (number | number[])[] => {
    const list: (number | number[])[] = [];
    eat('(');
    if (peek()?.t === 'op' && (peek() as { v: string }).v === ')') {
      eat(')');
      return list;
    }
    for (;;) {
      const a = tokens[pos];
      const b = tokens[pos + 1];
      if (a?.t === 'ref' && b?.t === 'op' && b.v === ':') {
        pos += 2;
        const end = eat();
        if (end?.t !== 'ref') throw new Error('parse');
        list.push(rangeValues(a, end));
      } else {
        list.push(expr());
      }
      const sep = eat();
      if (sep?.t === 'op' && sep.v === ')') break;
      if (!(sep?.t === 'op' && sep.v === ',')) throw new Error('parse');
    }
    return list;
  };

  const flat = (list: (number | number[])[]) => list.flatMap((x) => (Array.isArray(x) ? x : [x]));

  const primary = (): number => {
    const tok = eat();
    if (!tok) throw new Error('parse');
    if (tok.t === 'num') return tok.v;
    if (tok.t === 'ref') return toNum(get(tok.r, tok.c));
    if (tok.t === 'op' && tok.v === '(') {
      const v = expr();
      eat(')');
      return v;
    }
    if (tok.t === 'op' && tok.v === '-') return -primary();
    if (tok.t === 'fn') {
      const values = flat(args());
      switch (tok.v) {
        case 'SUM':
          return values.reduce((a, b) => a + b, 0);
        case 'AVERAGE':
        case 'AVG':
          return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
        case 'MIN':
          return values.length ? Math.min(...values) : 0;
        case 'MAX':
          return values.length ? Math.max(...values) : 0;
        case 'COUNT':
          return values.length;
        case 'ROUND': {
          const f = 10 ** (values[1] ?? 0);
          return Math.round((values[0] ?? 0) * f) / f;
        }
        case 'ABS':
          return Math.abs(values[0] ?? 0);
        default:
          throw new Error('fn');
      }
    }
    throw new Error('parse');
  };

  const power = (): number => {
    let v = primary();
    while (peek()?.t === 'op' && (peek() as { v: string }).v === '^') {
      eat();
      v = v ** primary();
    }
    return v;
  };

  const term = (): number => {
    let v = power();
    while (peek()?.t === 'op' && ['*', '/'].includes((peek() as { v: string }).v)) {
      const op = (eat() as { v: string }).v;
      const r = power();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };

  const expr = (): number => {
    let v = term();
    while (peek()?.t === 'op' && ['+', '-'].includes((peek() as { v: string }).v)) {
      const op = (eat() as { v: string }).v;
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };

  const result = expr();
  if (pos !== tokens.length) throw new Error('parse');
  return result;
};

/** Tablonun tüm hücrelerini hesaplar. Formül olmayan hücre kendi değerini döner. */
export const evaluateTable = (cells: string[][]): (number | string)[][] => {
  const cache = new Map<string, number | string>();
  const visiting = new Set<string>();

  const get = (r: number, c: number): number | string => {
    const key = `${r}:${c}`;
    if (cache.has(key)) return cache.get(key)!;
    const raw = cells[r]?.[c] ?? '';
    if (!raw.startsWith('=')) return raw;
    if (visiting.has(key)) return '#DÖNGÜ';
    visiting.add(key);
    let value: number | string;
    try {
      const v = parse(tokenize(raw.slice(1)), get);
      value = Number.isFinite(v) ? Math.round(v * 1e10) / 1e10 : '#HATA';
    } catch {
      value = '#HATA';
    }
    visiting.delete(key);
    cache.set(key, value);
    return value;
  };

  return cells.map((row, r) => row.map((_, c) => get(r, c)));
};
