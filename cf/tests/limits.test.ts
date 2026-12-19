import { describe, expect, it } from 'vitest';
import { Bucket } from '../shared/bucket';
import { checkLimit, type Limiter } from '../worker/limits';

/** Pencere başına `max` isteğe izin veren sahte sayaç (anahtar başına). */
const fake = (max: number): Limiter => {
  const n = new Map<string, number>();
  return {
    async limit({ key }) {
      const c = (n.get(key) ?? 0) + 1;
      n.set(key, c);
      return { success: c <= max };
    },
  };
};

describe('checkLimit', () => {
  it('binding yoksa geçirir', async () => {
    expect(await checkLimit({}, 'write', 'u1')).toBeNull();
  });
  it('aşımda 429 ve Retry-After verir; başka anahtar etkilenmez', async () => {
    const env = { RATE_WRITE: fake(2) };
    expect(await checkLimit(env, 'write', 'u1')).toBeNull();
    expect(await checkLimit(env, 'write', 'u1')).toBeNull();
    const res = await checkLimit(env, 'write', 'u1');
    expect(res?.status).toBe(429);
    expect(res?.headers.get('Retry-After')).toBe('60');
    expect(await checkLimit(env, 'write', 'u2')).toBeNull();
  });
  it('sayaç hata verirse kullanıcıyı kilitlemez', async () => {
    const env = { RATE_WS: { limit: async () => Promise.reject(new Error('x')) } };
    expect(await checkLimit(env, 'ws', 'u1')).toBeNull();
  });
});

describe('Bucket', () => {
  it('ani yük kapasiteyle sınırlı, zamanla dolar', () => {
    const b = new Bucket(3, 1, 0);
    expect([b.take(0), b.take(0), b.take(0), b.take(0)]).toEqual([true, true, true, false]);
    expect(b.take(1000)).toBe(true);
    expect(b.take(1000)).toBe(false);
  });
});
