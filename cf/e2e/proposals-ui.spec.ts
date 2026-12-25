import { expect } from '@playwright/test';
import { test } from './test';

import { api, rawSendTo } from './login';
import { setText, setup } from './proposalsFixture';

const SHOTS = process.env.SHOTS ?? '';

// Çok oturum açıldığı için önceki spec'lerden kalan hız sınırı ilk açılışı vurabilir; bir yeniden deneme yeter.
test.describe.configure({ retries: 1 });

test('arayüz: liste, satıra yorum, onay, çakışma seçimi, birleştirme, tuval vurgusu', async ({ browser }) => {
  const t = await setup(browser, 'SahipUi');
  const { owner, editor, other, pid } = t;
  await t.settings({ protectMain: false, editorSelfMerge: false });

  // editor önerisini arayüzden açar
  await editor.goto(`/p/${pid}`);
  await editor.getByTestId('prop-new').click();
  await editor.getByLabel('Title').fill('Dal işi arayüzden');
  await editor.getByLabel('Description').fill('k2 eklendi, a.txt değişti');
  await editor.getByRole('button', { name: 'Open proposal' }).click();
  await expect(editor.getByTestId('prop-row')).toHaveCount(1);
  await editor.getByTestId('prop-row').click();
  await expect(editor.getByTestId('prop-state')).toHaveText('open');

  // satıra çapalı yorum
  const diff = editor.getByTestId('text-diff');
  await expect(diff).toContainText('İKİ');
  await diff.getByText('bir', { exact: true }).hover();
  await diff.getByTestId('anchor-comment').first().click();
  await editor.getByLabel('Comment', { exact: true }).fill('bu satır neden büyük harf');
  await editor.getByRole('button', { name: 'Post comment' }).first().click();
  await expect(editor.getByTestId('comment').first()).toContainText('bu satır neden büyük harf');
  await editor.screenshot({ path: SHOTS ? `${SHOTS}/oneri-metin.png` : undefined, fullPage: true });

  // yazar kendi önerisini inceleyemez; başkası onaylar
  await expect(editor.getByTestId('approve')).toHaveCount(0);
  await other.goto(`/p/${pid}/oneri/1`);
  await expect(other.getByTestId('board-diff')).toContainText('k2');
  await other.getByTestId('approve').click();
  await expect(other.getByTestId('reviewers')).toContainText('approved');

  // araya main'de çakışma
  await rawSendTo(owner, pid, 'ad', [setText('k1', 'dalda', 40)]);
  await api(owner, 'POST', `${t.vc}/commit`, { branch: 'ad', message: 'k1 dalda' });
  await rawSendTo(owner, pid, 'main', [setText('k1', 'ana', 50)]);
  await api(owner, 'POST', `${t.vc}/commit`, { message: 'ana' });

  // öneri ilerledi: onay eski sürümde, yeniden yükleyince "eski sürümde" etiketi
  await owner.goto(`/p/${pid}/oneri/1`);
  await expect(owner.getByTestId('reviewers')).toContainText('older version');
  await owner.getByTestId('merge').click();
  await expect(owner.getByTestId('conflict-dialog')).toBeVisible();
  await expect(owner.getByTestId('conflict-apply')).toBeDisabled();
  for (const row of await owner.getByTestId('conflict-row').all()) await row.getByLabel('Keep the proposal').check();
  await owner.getByTestId('conflict-apply').click();
  await expect(owner.getByTestId('prop-state')).toHaveText('merged');
  const st = await api(owner, 'GET', `/api/boards/${pid}?branch=main`);
  expect(st.body.state.cards.k1.fields['d.text'].v).toBe('dalda');
});

test('tuval: ?oneri=N eklenen karti boyar', async ({ browser }) => {
  const t = await setup(browser, 'SahipUi2');
  const { owner, pid } = t;
  const r = await api(owner, 'POST', `/api/p/${pid}/proposals`, { title: 'Tuval', branch: 'ad' });
  expect(r.status).toBe(201);
  await owner.goto(`/pano/${pid}?dal=ad&oneri=${r.body.id}`);
  await expect(owner.getByTestId('proposal-highlight')).toContainText('Proposal #');
  const node = owner.locator('.react-flow__node[data-id="k2"]');
  await expect(node).toBeVisible();
  await expect(node).toHaveCSS('outline-style', 'solid');
  await owner.screenshot({ path: SHOTS ? `${SHOTS}/oneri-pano.png` : undefined });
});
