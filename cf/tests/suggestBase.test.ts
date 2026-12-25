import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { diffContent, emptyContent, type Content } from '../shared/content';
import { Repo } from '../worker/repo';

const shim = (db: DatabaseSync) => ({
  exec(q: string, ...b: unknown[]) {
    const rows = /^\s*(CREATE|PRAGMA)/i.test(q) && b.length === 0 ? (db.exec(q), []) : (db.prepare(q).all(...(b as never[])) as unknown[]);
    return { toArray: () => rows, one: () => rows[0] };
  },
});
const mk = () => {
  const repo = new Repo(shim(new DatabaseSync(':memory:')) as never);
  repo.init();
  return repo;
};
const card = (text: string) => ({ kind: 'note', fields: { text }, stamp: 's' }) as never;
const withCard = (c: Content, id: string): Content => ({ ...c, cards: { ...c.cards, [id]: card(id) } });
const commit = (repo: Repo, c: Content, parents: string[], message: string, branch = 'main') =>
  repo.putCommit({ tree: repo.putContent(c, null), parents, author: 'a', message, time: 1, branch });

describe('ana dal boşken öneri tabanı', () => {
  it('rootOf: ilk ebeveynleri izleyip kök commit\'i bulur', () => {
    const repo = mk();
    const root = commit(repo, emptyContent(), [], 'Branch: s-1');
    const c1 = commit(repo, withCard(emptyContent(), 'a'), [root], 'one');
    const c2 = commit(repo, withCard(emptyContent(), 'b'), [c1], 'two');
    expect(repo.rootOf(c2)).toBe(root);
    expect(repo.rootOf(root)).toBe(root);
    expect(repo.rootOf('0'.repeat(64))).toBeNull();
  });

  it('eski dal: kök commit ana dalın ucu olunca ortak ata bulunur ve fark yalnız eklenen kart olur', () => {
    const repo = mk();
    const base = withCard(emptyContent(), 'old');
    const root = commit(repo, base, [], 'Branch: s-1');
    const head = commit(repo, withCard(base, 'added'), [root], 'Suggested changes');
    expect(repo.ref('heads/main')).toBeNull();
    expect(repo.mergeBase('x'.repeat(64), head)).toBeNull(); // taban yokken ortak ata yok
    expect(repo.cas('heads/main', null, repo.rootOf(head)!)).toBe(true);
    const main = repo.ref('heads/main')!;
    const mb = repo.mergeBase(main, head);
    expect(mb).toBe(root);
    expect(mb).not.toBe(head); // up_to_date değil: gönderilebilir
    const d = diffContent(repo.content(repo.commit(mb!)!.tree), repo.content(repo.commit(head)!.tree));
    expect(d.entries).toHaveLength(1);
    expect(JSON.stringify(d.entries)).toContain('added');
  });

  it('yeni akış: ana dala başlangıç commit\'i, dal ondan çıkar', () => {
    const repo = mk();
    const base = withCard(emptyContent(), 'old');
    const init = commit(repo, base, [], 'Initial version');
    repo.cas('heads/main', null, init);
    const head = commit(repo, withCard(base, 'added'), [init], 'Suggested changes');
    expect(repo.mergeBase(init, head)).toBe(init);
  });

  it('forkBase: dal ana dalın eski kayıtlı ucundan çıkmışsa gerçek taban dalın kök commit\'idir', () => {
    const repo = mk();
    const saved = withCard(emptyContent(), 'old');
    const m1 = commit(repo, saved, [], 'Initial version');
    repo.cas('heads/main', null, m1);
    // Ana dalın canlı hâli kayıtsız bir kart daha taşıyordu; dal o içerikle, ebeveyni m1 olarak açıldı.
    const live = withCard(saved, 'unsaved');
    const root = commit(repo, live, [m1], 'Branch: s-1', 's-1');
    const head = commit(repo, withCard(live, 'added'), [root], 'Suggested changes', 's-1');
    expect(repo.mergeBase(m1, head)).toBe(m1); // eski davranış: bayat taban
    expect(repo.forkBase(m1, head)).toBe(root);
    // dalda hiç değişiklik yoksa taban dalın ucudur (up_to_date)
    expect(repo.forkBase(m1, root)).toBe(root);
  });

  it('forkBase: birleşmiş dalda yeni commit\'ler taban sayılmaz; taban son birleşen uçtur', () => {
    const repo = mk();
    const m1 = commit(repo, withCard(emptyContent(), 'old'), [], 'Initial version');
    const root = commit(repo, withCard(emptyContent(), 'old'), [m1], 'Branch: ad', 'ad');
    const d1 = commit(repo, withCard(emptyContent(), 'd1'), [root], 'd1', 'ad');
    const merged = commit(repo, withCard(emptyContent(), 'd1'), [m1, d1], 'Merge');
    const d2 = commit(repo, withCard(emptyContent(), 'd2'), [d1], 'd2', 'ad');
    const d3 = commit(repo, withCard(emptyContent(), 'd3'), [d2], 'd3', 'ad');
    expect(repo.forkBase(merged, d2)).toBe(d1); // d2 dönerse "yeni değişiklik yok" denir
    expect(repo.forkBase(merged, d3)).toBe(d1); // d2 dönerse d2'deki iş sessizce kaybolur
  });
});
