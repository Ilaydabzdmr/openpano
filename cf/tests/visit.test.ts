import { describe, expect, it } from 'vitest';

import type { Op } from '../shared/doc';
import { countVisit, dueAt, IDLE_MS, LEAVE_GRACE_MS, sentence } from '../shared/visit';

const s = 'x';
const create = (id: string, kind: string): Op => ({ type: 'card.create', id, kind, fields: {}, stamp: s });
const set = (id: string, fields: Record<string, unknown>): Op => ({ type: 'card.set', id, fields: fields as never, stamp: s });
const del = (id: string): Op => ({ type: 'card.delete', id, stamp: s });
const kinds: Record<string, string> = { old1: 'note', old2: 'note', old3: 'todo', pic: 'drawing' };
const kindOf = (id: string) => kinds[id];

describe('countVisit', () => {
  it('ornek cumle: 3 not, 1 cizim, 2 dosya, 4 duzenleme', () => {
    const lists: Op[][] = [
      [create('n1', 'note'), create('n2', 'note')],
      [create('n3', 'note')],
      [create('d1', 'drawing')],
      [set('d1', { 'd.strokes': [1] })],
      [set('d1', { 'd.strokes': [1, 2] })],
      [create('f1', 'file'), create('f2', 'image')],
      [set('old1', { 'd.text': 'a' })],
      [set('old1', { 'd.text': 'ab' })],
      [set('old2', { 'd.text': 'x' })],
      [set('old3', { 'd.items': [] })],
      [set('n1', { 'd.text': 'yeni notu duzenledi' })],
    ];
    const c = countVisit(lists, kindOf);
    expect(c).toMatchObject({ added: { note: 3 }, drew: true, uploaded: 2, edited: 3, deleted: 0 });
    expect(sentence('Ali', 'Plan', { ...c, edited: 4 })).toBe("Ali added 3 notes, drew 1 drawing, uploaded 2 files, edited 4 cards on 'Plan'");
  });

  it('kartlar sayilir, op degil; tasima ve tepki sayilmaz', () => {
    const c = countVisit([[set('old1', { pos: { x: 1, y: 1 } })], [set('old1', { 'd.reactions': [] })], [set('old1', { 'd.text': 'a' })], [set('old1', { 'd.text': 'b' })]], kindOf);
    expect(c.edited).toBe(1);
    expect(sentence('Ali', 'P', countVisit([[set('old1', { pos: { x: 1, y: 1 } })]], kindOf))).toBeNull();
  });

  it('cizgi cizmek tek madde: var olan cizimi cok kez degistirmek de', () => {
    const c = countVisit([[set('pic', { 'd.strokes': [1] })], [set('pic', { 'd.strokes': [1, 2] })], [set('pic', { 'd.strokes': [1, 2, 3] })]], kindOf);
    expect(c.drew).toBe(true);
    expect(c.edited).toBe(0);
    expect(sentence('Ali', 'P', c)).toBe("Ali drew 1 drawing on 'P'");
  });

  it('ziyarette eklenip silinen kart eklenmis sayilmaz; eskiyi silmek sayilir', () => {
    const c = countVisit([[create('t', 'note')], [del('t')], [del('old1')]], kindOf);
    expect(c.added).toEqual({});
    expect(c.deleted).toBe(1);
  });

  it('tur adi cogul olur, bilinmeyen tur kart olur, yuklenen proje dosyalari eklenir', () => {
    const c = countVisit([[create('l', 'link')], [create('x', 'zzz')]], kindOf, 1);
    expect(sentence('Ali', 'P', c)).toBe("Ali added 1 link, 1 card, uploaded 1 file on 'P'");
  });

  it('yorum ayri sayilir', () => {
    expect(sentence('Ali', 'P', countVisit([[set('old1', { 'd.comments': [1] })], [set('old2', { 'd.comments': [1] })]], kindOf))).toBe("Ali commented on 2 cards on 'P'");
  });
});

describe('dueAt', () => {
  it('cikistan 2 dk, baglantida son yazidan 30 dk', () => {
    expect(dueAt({ lastWrite: 1000, leftAt: 5000 })).toBe(5000 + LEAVE_GRACE_MS);
    expect(dueAt({ lastWrite: 1000, leftAt: null })).toBe(1000 + IDLE_MS);
  });
});
