import type { Stamp } from './types';

/** Hybrid logical clock: wall time, but never goes backwards and always passes what it has seen. */
export class Clock {
  private w = 0;
  private c = 0;
  constructor(
    private readonly client: string,
    private readonly now: () => number = Date.now,
  ) {}

  tick(): Stamp {
    const t = this.now();
    if (t > this.w) {
      this.w = t;
      this.c = 0;
    } else {
      this.c += 1;
    }
    return { w: this.w, c: this.c, n: this.client };
  }

  /** Call for every stamp that arrives from the server so our next stamp is later than it. */
  observe(s: Stamp): void {
    if (s.w > this.w || (s.w === this.w && s.c > this.c)) {
      this.w = s.w;
      this.c = s.c;
    }
  }
}
