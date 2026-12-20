import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, parsePrefs } from '../shared/prefs';
import { PrefsStore } from '../worker/prefsStore';
import type { Sql } from '../worker/projectStore';

const shim = (db: DatabaseSync): Sql => ({
  exec(q, ...b) {
    const rows = /^\s*(CREATE|PRAGMA)/i.test(q) && b.length === 0 ? (db.exec(q), []) : (db.prepare(q).all(...b) as unknown[]);
    return { toArray: () => rows, one: () => rows[0] };
  },
});

describe('parsePrefs', () => {
  it('beyaz listedeki değerleri kabul eder', () => {
    expect(parsePrefs({ theme: 'light', accent: 'pink' })).toEqual({ theme: 'light', accent: 'pink' });
    expect(parsePrefs({ theme: 'system', accent: 'ice' })).toEqual({ theme: 'system', accent: 'ice' });
  });
  it('eksik alan mevcut değerde kalır', () => {
    expect(parsePrefs({ accent: 'cyan' }, { theme: 'light', accent: 'lime' })).toEqual({ theme: 'light', accent: 'cyan' });
  });
  it('bilinmeyen değer, bilinmeyen alan ve yanlış gövde reddedilir', () => {
    expect(parsePrefs({ theme: 'neon' })).toBeNull();
    expect(parsePrefs({ accent: '#ff0000' })).toBeNull();
    expect(parsePrefs({ theme: 'dark', extra: 1 })).toBeNull();
    expect(parsePrefs({ theme: { toString: 'dark' } })).toBeNull();
    expect(parsePrefs(null)).toBeNull();
    expect(parsePrefs([])).toBeNull();
    expect(parsePrefs('dark')).toBeNull();
  });
});

describe('PrefsStore', () => {
  const setup = () => new PrefsStore(shim(new DatabaseSync(':memory:')));
  it('kayıt yokken varsayılanı verir', () => {
    expect(setup().get('u1')).toEqual(DEFAULT_PREFS);
  });
  it('yazar, günceller ve kullanıcıları ayırır', () => {
    const s = setup();
    s.set('u1', { theme: 'light', accent: 'violet' });
    s.set('u2', { theme: 'dark', accent: 'orange' });
    s.set('u1', { theme: 'system', accent: 'violet' });
    expect(s.get('u1')).toEqual({ theme: 'system', accent: 'violet' });
    expect(s.get('u2')).toEqual({ theme: 'dark', accent: 'orange' });
  });
});
