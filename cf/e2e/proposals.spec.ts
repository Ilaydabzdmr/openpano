import { expect } from '@playwright/test';
import { test } from './test';

import { api, rawSendTo } from './login';
import { putFile, setText, setup } from './proposalsFixture';

// Çok oturum açıldığı için önceki spec'lerden kalan hız sınırı ilk açılışı vurabilir; bir yeniden deneme yeter.
test.describe.configure({ retries: 1 });

test('yetki kuralları: acma, yorum, review, self-merge, changes_requested, protectMain', async ({ browser }) => {
  const t = await setup(browser, 'Sahip1');
  const { owner, editor, other, commenter, viewer, base } = t;
  await t.settings({ protectMain: false, editorSelfMerge: false });

  // açmak editor+
  expect((await api(viewer, 'POST', base, { title: 'x', branch: 'ad' })).status).toBe(403);
  expect((await api(commenter, 'POST', base, { title: 'x', branch: 'ad' })).status).toBe(403);
  expect((await api(editor, 'POST', base, { title: 'x', branch: 'main' })).status).toBe(400);
  expect((await api(editor, 'POST', base, { title: 'x', branch: 'yok' })).status).toBe(404);
  const opened = await api(editor, 'POST', base, { title: 'Dal işi', body: 'k1 değişti, k2 ve a.txt eklendi', branch: 'ad' });
  expect(opened.status).toBe(201);
  const n = opened.body.id as number;
  expect((await api(other, 'POST', base, { title: 'ikinci', branch: 'ad' })).status).toBe(409); // dal başına tek açık öneri
  const one = `${base}/${n}`;
  const head = await t.head(editor, n);

  // yorum commenter+
  expect((await api(viewer, 'POST', `${one}/comments`, { body: 'merhaba' })).status).toBe(403);
  expect((await api(commenter, 'POST', `${one}/comments`, { body: 'genel' })).status).toBe(201);
  expect((await api(commenter, 'POST', `${one}/comments`, { body: 'satır', anchor: { t: 'line', path: 'a.txt', side: 'b', line: 2 } })).status).toBe(201);
  expect((await api(commenter, 'POST', `${one}/comments`, { body: 'kötü', anchor: { t: 'line', path: 'a.txt', side: 'z', line: 2 } })).status).toBe(400);

  // review: editor+, yazar kendine veremez, commenter onay veremez
  expect((await api(commenter, 'POST', `${one}/reviews`, { state: 'approved', head })).status).toBe(403);
  expect((await api(viewer, 'POST', `${one}/reviews`, { state: 'approved', head })).status).toBe(403);
  expect((await api(editor, 'POST', `${one}/reviews`, { state: 'approved', head })).status).toBe(403);
  expect((await api(other, 'POST', `${one}/reviews`, { state: 'approved', head: 'a'.repeat(64) })).status).toBe(409); // eski kafa

  // merge: commenter / viewer olmaz
  expect((await api(commenter, 'POST', `${one}/merge`, { head })).status).toBe(403);
  expect((await api(viewer, 'POST', `${one}/merge`, { head })).status).toBe(403);
  // editor kendi önerisini editorSelfMerge kapalıyken birleştiremez
  const self = await api(editor, 'POST', `${one}/merge`, { head });
  expect([self.status, self.body.code]).toEqual([403, 'self_merge']);
  const view = await api(editor, 'GET', one);
  expect(view.body.can).toMatchObject({ comment: true, review: false, merge: { ok: false, code: 'self_merge' } });

  // açık changes_requested engeller
  expect((await api(other, 'POST', `${one}/reviews`, { state: 'changes_requested', head })).body.code).toBe('bad_body');
  expect((await api(other, 'POST', `${one}/reviews`, { state: 'changes_requested', head, body: 'a.txt satırı' })).status).toBe(201);
  const blocked = await api(owner, 'POST', `${one}/merge`, { head });
  expect([blocked.status, blocked.body.code]).toEqual([409, 'changes_requested']);
  // aynı kişi sonra onaylarsa engel kalkar
  expect((await api(other, 'POST', `${one}/reviews`, { state: 'approved', head })).status).toBe(201);

  // protectMain açık: onay güncel kafaya olmalı. Yazar editorSelfMerge ile bile onaysız birleştiremez.
  await t.settings({ protectMain: true, editorSelfMerge: true });
  expect((await api(editor, 'POST', `${one}/merge`, { head: 'b'.repeat(64) })).body.code).toBe('head_moved');
  // dal ilerleyince eski onay geçersiz
  await rawSendTo(owner, t.pid, 'ad', [setText('k2', 'yeni2', 20)]);
  await api(owner, 'POST', `${t.vc}/commit`, { branch: 'ad', message: 'ikinci' });
  const head2 = await t.head(editor, n);
  expect(head2).not.toBe(head);
  expect((await api(owner, 'POST', `${one}/merge`, { head })).body.code).toBe('head_moved');
  const stale = await api(owner, 'POST', `${one}/merge`, { head: head2 });
  expect([stale.status, stale.body.code]).toEqual([409, 'needs_approval']);
  expect((await api(other, 'POST', `${one}/reviews`, { state: 'approved', head: head2 })).status).toBe(201);
  // editorSelfMerge açık: yazar kendi önerisini, onayla birlikte birleştirir
  const merged = await api(editor, 'POST', `${one}/merge`, { head: head2 });
  expect([merged.status, merged.body]).toEqual([200, { merged: true, hash: expect.any(String) }]);
  expect((await api(editor, 'GET', one)).body.proposal.state).toBe('merged');
  expect((await api(owner, 'POST', `${one}/merge`, { head: head2 })).body.code).toBe('not_open');
  // birleşmiş önerinin farkı dondu: kart + dosya
  const diff = await api(owner, 'GET', `${one}/diff`);
  expect(diff.body.files.map((f: any) => f.path).sort()).toEqual(['@board', 'a.txt']);
  // main'e uygulandı
  const st = await api(owner, 'GET', `/api/boards/${t.pid}?branch=main`);
  expect(st.body.state.cards.k2).toBeTruthy();
  const tree = await api(owner, 'GET', `/api/p/${t.pid}/tree?ref=main`);
  expect(tree.body.entries.find((e: any) => e.name === 'a.txt').size).toBe(Buffer.byteLength('bir\nİKİ\nüç\ndört\n'));
});

test('çakışma: 409 listesi, hiçbir şey uygulanmaz; açık seçimle birleşir; kapat/yeniden aç', async ({ browser }) => {
  const t = await setup(browser, 'Sahip2');
  const { owner, editor, other, base } = t;
  await t.settings({ protectMain: false, editorSelfMerge: false });
  // dal k1'i de değiştirsin; main de aynı kartı ve aynı dosyayı değiştirsin
  await rawSendTo(owner, t.pid, 'ad', [setText('k1', 'dalda', 10)]);
  await api(owner, 'POST', `${t.vc}/commit`, { branch: 'ad', message: 'k1 dalda' });
  await rawSendTo(owner, t.pid, 'main', [setText('k1', 'ana', 30)]);
  await putFile(owner, t.pid, 'main', 'a.txt', 'bir\niki\nÜÇ\n');
  await api(owner, 'POST', `${t.vc}/commit`, { message: 'ana işi' });

  const o2 = await api(editor, 'POST', base, { title: 'Çakışan', branch: 'ad' });
  expect([o2.status, o2.body.code]).toEqual([201, undefined]);
  const n = o2.body.id as number;
  const one = `${base}/${n}`;
  const head = await t.head(editor, n);
  const r1 = await api(other, 'POST', `${one}/merge`, { head });
  expect([r1.status, r1.body]).toEqual([409, r1.body]);
  expect(r1.body.code).toBe('conflicts');
  expect(r1.body.conflicts).toMatchObject([{ kind: 'card', id: 'k1', field: 'd.text', ours: 'ana', theirs: 'dalda' }]);
  expect(r1.body.fileConflicts).toEqual(['a.txt']);
  expect((await api(owner, 'GET', `/api/boards/${t.pid}?branch=main`)).body.state.cards.k2).toBeUndefined(); // hiçbir şey uygulanmadı
  expect((await api(editor, 'GET', one)).body.proposal.state).toBe('open');

  // yalnız kart seçilirse dosya hâlâ çakışır
  const r2 = await api(other, 'POST', `${one}/merge`, { head, picks: [{ kind: 'card', id: 'k1', field: 'd.text', side: 'theirs' }] });
  expect([r2.status, r2.body.conflicts, r2.body.fileConflicts]).toEqual([409, [], ['a.txt']]);

  // ana pano araya girerse CAS
  const stale = await api(other, 'POST', `${one}/merge`, { head, main: 'c'.repeat(64) });
  expect(stale.body.code).toBe('ref_moved');

  // kapat -> birleşmez; yeniden aç
  expect((await api(other, 'POST', `${one}/close`)).status).toBe(403); // editor yazar değil
  expect((await api(owner, 'POST', `${one}/close`)).status).toBe(200);
  expect((await api(other, 'POST', `${one}/merge`, { head })).body.code).toBe('not_open');
  expect((await api(owner, 'POST', `${one}/reopen`)).status).toBe(200);
  // açık öneri varken dal silinemez
  expect((await api(owner, 'DELETE', `${t.vc}/branch?name=ad`)).status).toBe(409);

  const ok = await api(other, 'POST', `${one}/merge`, { head, picks: [{ kind: 'card', id: 'k1', field: 'd.text', side: 'theirs' }], filePicks: { 'a.txt': 'theirs' } });
  expect([ok.status, ok.body.merged]).toEqual([200, true]);
  const st = await api(owner, 'GET', `/api/boards/${t.pid}?branch=main`);
  expect(st.body.state.cards.k1.fields['d.text'].v).toBe('dalda');
  const files = await api(owner, 'GET', `/api/p/${t.pid}/tree?ref=main`);
  expect(files.body.entries.find((e: any) => e.name === 'a.txt').size).toBeGreaterThan(14);
  const list = await api(owner, 'GET', `${base}?state=merged`);
  expect(list.body.proposals.map((p: any) => p.id)).toEqual([n]);

  // birleşmiş dalda çalışmaya devam: iki taraf da aynı yeri yeniden değiştirirse çakışma yine yakalanır
  await rawSendTo(owner, t.pid, 'ad', [setText('k1', 'dalda 2', 50)]);
  await putFile(owner, t.pid, 'ad', 'a.txt', 'dal 2\n');
  await api(owner, 'POST', `${t.vc}/commit`, { branch: 'ad', message: 'dal 2' });
  await rawSendTo(owner, t.pid, 'main', [setText('k1', 'ana 2', 70)]);
  await putFile(owner, t.pid, 'main', 'a.txt', 'ana 2\n');
  await api(owner, 'POST', `${t.vc}/commit`, { message: 'ana 2' });
  const o3 = await api(editor, 'POST', base, { title: 'Yine çakışan', branch: 'ad' });
  expect([o3.status, o3.body.code]).toEqual([201, undefined]);
  const again = await api(other, 'POST', `${base}/${o3.body.id}/merge`, { head: await t.head(editor, o3.body.id) });
  expect([again.status, again.body.code]).toEqual([409, 'conflicts']);
  expect(again.body.conflicts).toMatchObject([{ kind: 'card', id: 'k1', field: 'd.text', ours: 'ana 2', theirs: 'dalda 2' }]);
  expect(again.body.fileConflicts).toEqual(['a.txt']);
  expect((await api(owner, 'GET', `/api/boards/${t.pid}?branch=main`)).body.state.cards.k1.fields['d.text'].v).toBe('ana 2');
});
