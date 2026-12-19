// Mantıksal saat (hybrid logical clock). Damga düz bir dizedir; dize sırası zaman sırasıdır.
//   "<wall ms, 15 hane>.<sayaç, 4 hane hex>.<yazan>"
// Böylece SQLite'ta da, tarayıcıda da `<` ile karşılaştırılır; ayrı bir çözümleyici gerekmez.

export type Stamp = string;

export const NODE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const STAMP = /^(\d{15})\.([0-9a-f]{4})\.([A-Za-z0-9_-]{1,40})$/;

export const makeStamp = (wall: number, counter: number, node: string): Stamp =>
  `${String(wall).padStart(15, '0')}.${counter.toString(16).padStart(4, '0')}.${node}`;

export const parseStamp = (s: string): { wall: number; counter: number; node: string } | null => {
  const m = STAMP.exec(s);
  return m ? { wall: Number(m[1]), counter: parseInt(m[2], 16), node: m[3] } : null;
};

export const cmp = (a: Stamp, b: Stamp) => (a < b ? -1 : a > b ? 1 : 0);
export const maxStamp = (a: Stamp | null, b: Stamp | null): Stamp | null => (a === null ? b : b === null ? a : a >= b ? a : b);

/** Her yazıda `tick`, sunucudan gördüğü her damgada `observe`: bir sonraki damga gördüğü hepsinden büyük olur. */
export class Clock {
  private wall = 0;
  private counter = 0;
  constructor(
    readonly node: string,
    private readonly now: () => number = Date.now,
  ) {}

  tick(): Stamp {
    const t = this.now();
    if (t > this.wall) {
      this.wall = t;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return makeStamp(this.wall, this.counter, this.node);
  }

  observe(s: Stamp) {
    const p = parseStamp(s);
    if (!p) return;
    if (p.wall > this.wall || (p.wall === this.wall && p.counter > this.counter)) {
      this.wall = p.wall;
      this.counter = p.counter;
    }
  }
}
