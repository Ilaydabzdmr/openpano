import { describe, expect, it } from 'vitest';
import { binaryDiffer, defaultDiffers, DifferRegistry, myers, textDiffer, textHunks, type Differ } from '../shared/differ';
import { emptyContent } from '../shared/content';

const enc = (s: string) => new TextEncoder().encode(s);

describe('Myers metin farki', () => {
  it('ekleme, silme ve baglam satirlari', () => {
    const r = textHunks('a\nb\nc\nd\ne\n', 'a\nb\nX\nd\ne\nf\n');
    expect(r.added).toBe(2);
    expect(r.removed).toBe(1);
    const ops = r.hunks.flatMap((h) => h.lines.map((l) => l.op + l.text));
    expect(ops).toContain('-c');
    expect(ops).toContain('+X');
    expect(ops).toContain('+f');
  });
  it('ayni metin fark uretmez', () => {
    expect(textHunks('x\ny\n', 'x\ny\n').hunks).toEqual([]);
  });
  it('duzenleme betigi a den b yi uretir', () => {
    const a = 'k l m n o p q'.split(' ');
    const b = 'k m n Z o q r'.split(' ');
    const out: string[] = [];
    for (const e of myers(a, b)) if (e.op !== '-') out.push(e.op === '+' ? b[e.b! - 1] : a[e.a! - 1]);
    expect(out).toEqual(b);
  });
  it('cok farkli buyuk girdi cokmez, tum ortayi degistirir', () => {
    const a = Array.from({ length: 1800 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 1800 }, (_, i) => `b${i}`);
    const r = textHunks(a.join('\n'), b.join('\n'));
    expect(r.removed).toBe(1800);
    expect(r.added).toBe(1800);
  });
  it('2000 satir ustu kesilir', () => {
    const big = Array.from({ length: 2500 }, (_, i) => `l${i}`).join('\n');
    expect(textHunks(big, big + '\nx').truncated).toBe(true);
  });
});

describe('Differ kaydi', () => {
  it('NUL iceren dosya binary a duser', () => {
    const r = defaultDiffers().run('a.bin', { path: 'a.bin', bytes: new Uint8Array([1, 0, 2]) }, { path: 'a.bin', bytes: new Uint8Array([1, 0, 3]) });
    expect(r?.differ.id).toBe('binary');
    expect(r?.result).toMatchObject({ kind: 'binary', changed: true });
  });
  it('metin ve pano dogru differ e gider', () => {
    const reg = defaultDiffers();
    expect(reg.run('a.ts', null, { path: 'a.ts', text: 'x' })?.differ.id).toBe('text');
    expect(reg.run('@board', { path: '@board', content: emptyContent() }, { path: '@board', content: emptyContent() })?.differ.id).toBe('board');
  });
  it('yeni differ yalniz register ile eklenir, cekirdek degismez', () => {
    const reg = defaultDiffers();
    const png: Differ = {
      id: 'image',
      priority: 30,
      anchors: ['file'],
      accepts: (p) => p.endsWith('.png'),
      diff: (a, b) => ({ kind: 'image', before: !!a, after: !!b }),
    };
    expect(reg.run('x.png', null, { path: 'x.png', bytes: new Uint8Array([1, 0]) })?.differ.id).toBe('binary');
    reg.register(png);
    expect(reg.run('x.png', null, { path: 'x.png', bytes: new Uint8Array([1, 0]) })?.result).toEqual({ kind: 'image', before: false, after: true });
    expect(reg.run('x.ts', null, { path: 'x.ts', text: 'a' })?.differ.id).toBe('text');
    // varsayilan nesneler dokunulmadi
    expect(textDiffer.id).toBe('text');
    expect(binaryDiffer.priority).toBe(0);
    expect(new DifferRegistry().ids()).toEqual([]);
  });
  it('null donen differ sonrakine birakir', () => {
    const reg = new DifferRegistry()
      .register({ id: 'hep-null', priority: 50, anchors: [], accepts: () => true, diff: () => null })
      .register(binaryDiffer);
    expect(reg.run('a', null, null)?.differ.id).toBe('binary');
  });
});
