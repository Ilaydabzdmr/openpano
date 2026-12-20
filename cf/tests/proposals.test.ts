import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { canCommentProposal, canOpenProposal, canReviewProposal, latestByReviewer, mergeVerdict, vcMainVerdict, type MergeCtx } from '../shared/proposalRules';
import { isPErr, ProposalStore, parseAnchor } from '../worker/proposals';
import { mergeFiles } from '../worker/files';

const shim = (db: DatabaseSync) => ({
  exec(q: string, ...b: unknown[]) {
    const rows = /^\s*(CREATE|PRAGMA)/i.test(q) && b.length === 0 ? (db.exec(q), []) : (db.prepare(q).all(...(b as never[])) as unknown[]);
    return { toArray: () => rows, one: () => rows[0] };
  },
});
const store = () => {
  const s = new ProposalStore(shim(new DatabaseSync(':memory:')) as never);
  s.init();
  return s;
};
const ok = <T,>(r: T | { status: number }): T => {
  if (isPErr(r)) throw new Error(`${r.status} ${r.code}`);
  return r as T;
};

const H = 'h'.repeat(64);
const ctx = (o: Partial<MergeCtx> = {}): MergeCtx => ({ role: 'editor', isAuthor: false, editorSelfMerge: false, protectMain: false, head: H, reviews: [], ...o });

describe('öneri yetkisi', () => {
  it('öneri açmak editor+; yorum commenter+; viewer hiçbirini yapamaz', () => {
    expect(['viewer', 'commenter', 'editor', 'maintainer', 'owner'].map((r) => canOpenProposal(r as never))).toEqual([false, false, true, true, true]);
    expect(['viewer', 'commenter', 'editor', 'maintainer', 'owner'].map((r) => canCommentProposal(r as never))).toEqual([false, true, true, true, true]);
    expect(canCommentProposal(null)).toBe(false);
  });
  it('review editor+; commenter onay veremez; yazar kendi önerisini inceleyemez', () => {
    expect(canReviewProposal('commenter', false)).toBe(false);
    expect(canReviewProposal('viewer', false)).toBe(false);
    expect(canReviewProposal('editor', false)).toBe(true);
    expect(canReviewProposal('owner', true)).toBe(false);
    expect(canReviewProposal('editor', true)).toBe(false);
  });
  it('merge: commenter ve viewer birleştiremez, editor birleştirir', () => {
    expect(mergeVerdict(ctx({ role: 'commenter' }))).toMatchObject({ ok: false, status: 403, code: 'read_only' });
    expect(mergeVerdict(ctx({ role: 'viewer' }))).toMatchObject({ ok: false, status: 403 });
    expect(mergeVerdict(ctx())).toEqual({ ok: true });
  });
  it('editor kendi önerisini yalnız editorSelfMerge açıksa birleştirir', () => {
    expect(mergeVerdict(ctx({ isAuthor: true }))).toMatchObject({ ok: false, status: 403, code: 'self_merge' });
    expect(mergeVerdict(ctx({ isAuthor: true, editorSelfMerge: true }))).toEqual({ ok: true });
    // kısıt editor içindir: yönetici kendi önerisini birleştirebilir
    expect(mergeVerdict(ctx({ isAuthor: true, role: 'maintainer' }))).toEqual({ ok: true });
  });
  it('açık changes_requested birleştirmeyi engeller; aynı kişinin sonraki onayı kaldırır', () => {
    const cr = { reviewerId: 'u1', state: 'changes_requested' as const, head: H };
    expect(mergeVerdict(ctx({ reviews: [cr] }))).toMatchObject({ ok: false, status: 409, code: 'changes_requested' });
    expect(mergeVerdict(ctx({ reviews: [cr, { reviewerId: 'u2', state: 'approved', head: H }] }))).toMatchObject({ code: 'changes_requested' });
    expect(mergeVerdict(ctx({ reviews: [cr, { reviewerId: 'u1', state: 'approved', head: H }] }))).toEqual({ ok: true });
    expect(latestByReviewer([cr, { reviewerId: 'u1', state: 'approved' as const, head: H }]).map((r) => r.state)).toEqual(['approved']);
  });
  it('protectMain: güncel kafaya onay şart; eski kafaya verilen onay sayılmaz', () => {
    expect(mergeVerdict(ctx({ protectMain: true }))).toMatchObject({ ok: false, status: 409, code: 'needs_approval' });
    expect(mergeVerdict(ctx({ protectMain: true, reviews: [{ reviewerId: 'u1', state: 'approved', head: 'e'.repeat(64) }] }))).toMatchObject({ code: 'needs_approval' });
    expect(mergeVerdict(ctx({ protectMain: true, reviews: [{ reviewerId: 'u1', state: 'approved', head: H }] }))).toEqual({ ok: true });
    // koruma kapalıyken onaysız birleşir
    expect(mergeVerdict(ctx({ protectMain: false }))).toEqual({ ok: true });
  });
});

describe('ProposalStore', () => {
  const me = { id: 'u1', name: 'Vera' };
  it('aç: dal başına tek açık öneri; kapatınca yenisi açılır', () => {
    const s = store();
    const p = ok(s.open({ title: ' Başlık ', body: 'açıklama', branch: 'ad' }, me, 10));
    expect(p).toMatchObject({ id: 1, title: 'Başlık', state: 'open', authorId: 'u1' });
    expect(s.open({ title: 'x', body: '', branch: 'ad' }, me, 11)).toMatchObject({ status: 409, code: 'exists' });
    expect(s.open({ title: '  ', body: '', branch: 'b2' }, me, 11)).toMatchObject({ status: 400 });
    s.setState(1, 'closed', 12);
    expect(ok(s.open({ title: 'y', body: '', branch: 'ad' }, me, 13)).id).toBe(2);
    expect(s.list('open').map((x) => x.id)).toEqual([2]);
    expect(s.list().map((x) => x.id)).toEqual([2, 1]);
  });
  it('review kayıtları sırayla, karar ve değişiklik isteği açıklaması denetlenir', () => {
    const s = store();
    s.open({ title: 't', body: '', branch: 'ad' }, me, 1);
    expect(s.addReview(1, { id: 'u2', name: 'Mert' }, 'bilmem', H, '', 2)).toMatchObject({ status: 400 });
    expect(s.addReview(1, { id: 'u2', name: 'Mert' }, 'changes_requested', H, '', 2)).toMatchObject({ code: 'bad_body' });
    ok(s.addReview(1, { id: 'u2', name: 'Mert' }, 'changes_requested', H, 'şunu düzelt', 3));
    ok(s.addReview(1, { id: 'u2', name: 'Mert' }, 'approved', H, '', 4));
    expect(s.reviews(1).map((r) => r.state)).toEqual(['changes_requested', 'approved']);
  });
  it('yorum: satır / kart / dosya çapası ve genel yorum; kötü çapa ve boş metin reddedilir', () => {
    const s = store();
    s.open({ title: 't', body: '', branch: 'ad' }, me, 1);
    ok(s.addComment(1, me, { t: 'line', path: 'a.ts', side: 'b', line: 3 }, 'burası', H, 2));
    ok(s.addComment(1, me, { t: 'card', id: 'k1' }, 'kart', H, 3));
    ok(s.addComment(1, me, { t: 'file', path: 'a.ts' }, 'dosya', H, 4));
    ok(s.addComment(1, me, null, 'genel', H, 5));
    expect(s.addComment(1, me, { t: 'line', path: 'a.ts', side: 'x', line: 3 }, 'k', H, 6)).toMatchObject({ code: 'bad_anchor' });
    expect(s.addComment(1, me, { t: 'line', path: 'a.ts', side: 'a', line: 0 }, 'k', H, 6)).toMatchObject({ code: 'bad_anchor' });
    expect(s.addComment(1, me, { t: 'card', id: '../x' }, 'k', H, 6)).toMatchObject({ code: 'bad_anchor' });
    expect(s.addComment(1, me, null, '   ', H, 6)).toMatchObject({ code: 'bad_body' });
    const all = s.comments(1);
    expect(all.map((c) => c.anchor?.t ?? null)).toEqual(['line', 'card', 'file', null]);
    expect(s.commentCount(1)).toBe(4);
    expect(parseAnchor(undefined)).toBeNull();
  });
  it('birleştirilince uçlar donar', () => {
    const s = store();
    s.open({ title: 't', body: '', branch: 'ad' }, me, 1);
    s.markMerged(1, { hash: 'm', by: 'Mert', base: 'b', head: 'h' }, 9);
    expect(s.get(1)).toMatchObject({ state: 'merged', mergedHash: 'm', baseHash: 'b', headHash: 'h', mergedBy: 'Mert' });
  });
});

describe('mergeFiles seçimleri', () => {
  it('çakışmada açık seçim uygulanır, seçilmeyen unresolved kalır', () => {
    const base = { a: '1', b: '1' };
    const r = mergeFiles(base, { a: '2', b: '2' }, { a: '3', b: '3' }, false, { a: 'theirs' });
    expect(r.conflicts).toEqual(['a', 'b']);
    expect(r.unresolved).toEqual(['b']);
    expect(r.files).toEqual({ a: '3', b: '2' });
  });
  it('seçim yokken eski davranış: unresolved = conflicts', () => {
    const r = mergeFiles({ a: '1' }, { a: '2' }, { a: '3' }, false);
    expect(r.unresolved).toEqual(['a']);
  });
});

describe('vcMainVerdict: korumalı projede ana dala doğrudan yazma', () => {
  const prot = { protectMain: true, defaultBranch: 'main' };
  const open = { protectMain: false, defaultBranch: 'main' };
  it('korumalı + ana dal: commit, revert, merge 409 use_proposal', () => {
    for (const op of ['commit', 'revert', 'merge']) {
      expect(vcMainVerdict(op, 'main', prot)).toMatchObject({ ok: false, status: 409, code: 'use_proposal', error: 'ana pano korumalı: değişiklik için öneri aç' });
    }
  });
  it('korumalı + başka dal: serbest', () => {
    for (const op of ['commit', 'revert', 'merge']) expect(vcMainVerdict(op, 'taslak', prot)).toEqual({ ok: true });
  });
  it('korumasız: ana dal da serbest', () => {
    for (const op of ['commit', 'revert', 'merge']) expect(vcMainVerdict(op, 'main', open)).toEqual({ ok: true });
  });
  it('okuma ve dal uçlarına dokunmaz', () => {
    for (const op of ['log', 'branches', 'diff', 'branch']) expect(vcMainVerdict(op, 'main', prot)).toEqual({ ok: true });
  });
});
