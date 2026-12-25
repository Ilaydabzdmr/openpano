import { expect } from '@playwright/test';
import { test } from './test';

import { api, open, rawSendTo, stamp } from './login';

const note = (id: string, text: string) => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 10, y: 10 }, size: { w: 240 }, 'd.text': text }, stamp: stamp(0) });

/** Açık projede üye olmayan ziyaretçi: ana dala yazamaz, kendi öneri dalına yazar, öneriyi sahip birleştirir. */
test('uye olmayan ziyaretci kendi dalina yazar, sahip birlestirir', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `Sahip${tag}`);
  const guest = await open(browser, `Misafir${tag}`);
  const other = await open(browser, `Baska${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik${tag}`, description: 'x', visibility: 'public' });
  const pid = made.body.id;
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]);
  await api(owner, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'taban' });

  // Ana dala yazamaz.
  expect(await rawSendTo(guest, pid, 'main', [note('x1', 'sizma')])).toMatch(/^reject|^error/);
  // Dal acmadan baska dala da yazamaz; baskasinin kendi dali yok.
  const s = await api<{ branch: string; created: boolean }>(guest, 'POST', `/api/boards/${pid}/suggest`);
  expect(s.status).toBe(200);
  expect(s.body.branch).toMatch(/^s-/);
  const br = s.body.branch;
  // Kendi dalina yazar.
  expect(await rawSendTo(guest, pid, br, [note('g1', 'oneri')])).toBe('commit');
  // Baskasi o dala yazamaz; ana dal degismedi.
  expect(await rawSendTo(other, pid, br, [note('y1', 'baskasi')])).toMatch(/^reject|^error/);
  const main = await api<{ cards: Record<string, unknown> | { id: string }[] }>(owner, 'GET', `/api/boards/${pid}`);
  expect(JSON.stringify(main.body)).not.toContain('sizma');
  expect(JSON.stringify(main.body)).not.toContain('oneri');
  // Uye olmayan vc ile ana dali commit/dal acamaz, oneri dalini disaridan acamaz.
  expect((await api(guest, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'x' })).status).toBe(403);
  expect((await api(guest, 'POST', `/api/p/${pid}/proposals`, { title: 'x', branch: br })).status).toBe(403);
  // Girissiz ziyaretci /suggest ve /suggestions kullanamaz.
  expect((await api(owner, 'POST', `/api/boards/${pid}/suggest`)).status).toBe(403); // uye
  expect((await api(owner, 'POST', `/api/p/${pid}/suggestions`, { title: 'x' })).status).toBe(403);

  // Gonder: oneri acilir, sahibe bildirim gider.
  const sent = await api<{ proposal: { id: number; branch: string; state: string }; updated: boolean }>(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'Yeni kart', body: 'ekledim' });
  expect(sent.status).toBe(201);
  expect(sent.body.proposal.branch).toBe(br);
  const feed = (await api<{ items: { text: string }[] }>(owner, 'GET', '/api/notifications')).body;
  expect(feed.items.some((i) => i.text.includes('suggested changes'))).toBe(true);
  // Yeniden gonderince ikinci oneri acilmaz.
  const again = await api<{ updated: boolean }>(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'Yeni kart' });
  expect(again.status).toBe(200);
  expect(again.body.updated).toBe(true);

  // Sahip birlestirir (ana dal korumasiz).
  const list = (await api<{ proposals: { id: number }[] }>(owner, 'GET', `/api/p/${pid}/proposals?state=open`)).body.proposals;
  expect(list).toHaveLength(1);
  const n = list[0].id;
  const view = (await api<{ head: string }>(owner, 'GET', `/api/p/${pid}/proposals/${n}`)).body;
  const merged = await api(owner, 'POST', `/api/p/${pid}/proposals/${n}/merge`, { head: view.head, picks: [] });
  expect(merged.status).toBe(200);
  expect(JSON.stringify((await api(owner, 'GET', `/api/boards/${pid}`)).body)).toContain('oneri');
  // Birlesmis oneriden sonra dal ana daldan yeniden baslar.
  const fresh = await api<{ created: boolean }>(guest, 'POST', `/api/boards/${pid}/suggest`);
  expect(fresh.body.created).toBe(true);
});

test('girissiz ziyaretci oneri dali acamaz', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `Sahip2${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik2${tag}`, description: 'x', visibility: 'public' });
  const anon = await (await browser.newContext()).newPage();
  await anon.goto('/');
  const r = await anon.evaluate(async (id) => (await fetch(`/api/boards/${id}/suggest`, { method: 'POST' })).status, made.body.id);
  expect(r).toBe(401);
});

test('arayuz: Suggest changes dala gecirir, Send for review sahibe oneri acar', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `Sahip3${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik3${tag}`, description: 'x', visibility: 'public' });
  const pid = made.body.id;
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]);
  await api(owner, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'taban' });
  const guest = await open(browser, `Misafir3${tag}`);
  await guest.goto(`/pano/${pid}`);
  await expect(guest.getByText('You can only read this board. Want to change something?')).toBeVisible();
  await guest.getByRole('status').getByRole('button', { name: 'Suggest changes' }).click();
  await expect(guest).toHaveURL(/dal=s-/);
  await expect(guest.getByLabel('Suggestion title')).toBeVisible();
  const br = new URL(guest.url()).searchParams.get('dal')!;
  expect(await rawSendTo(guest, pid, br, [note('g1', 'oneri')])).toBe('commit');
  await guest.getByLabel('Suggestion title').fill('Benim onerim');
  await guest.getByRole('button', { name: 'Send for review' }).click();
  await expect(guest.getByText('Sent for review.')).toBeVisible();
  // Serit kisa sure sonra kapanir, kullanici normal panoya doner.
  await expect(guest.getByLabel('Suggestion title')).toHaveCount(0, { timeout: 8000 });
  await expect(guest).not.toHaveURL(/dal=/);
  const open_ = (await api<{ proposals: { title: string; authorName: string }[] }>(owner, 'GET', `/api/p/${pid}/proposals?state=open`)).body.proposals;
  expect(open_.map((p) => p.title)).toEqual(['Benim onerim']);
});

test('arayuz: sag ustteki Suggest changes de dala gecirir, uyede ve dalda gorunmez', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `Sahip4${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik4${tag}`, description: 'x', visibility: 'public' });
  const pid = made.body.id;
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]);
  await owner.goto(`/pano/${pid}`);
  await expect(owner.getByText('taban')).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Suggest changes' })).toHaveCount(0);
  const guest = await open(browser, `Misafir4${tag}`);
  await guest.goto(`/pano/${pid}`);
  const top = guest.locator('header').getByRole('button', { name: 'Suggest changes' });
  await expect(top).toBeVisible();
  await top.click();
  await expect(guest).toHaveURL(/dal=s-/);
  await expect(guest.getByRole('button', { name: 'Suggest changes' })).toHaveCount(0);
});

test('arayuz: ana dalda hic kayitli surum yokken de oneri gonderilir', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `Sahip5${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik5${tag}`, description: 'x', visibility: 'public' });
  const pid = made.body.id;
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]); // commit YOK
  const guest = await open(browser, `Misafir5${tag}`);
  await guest.goto(`/pano/${pid}`);
  await guest.getByRole('status').getByRole('button', { name: 'Suggest changes' }).click();
  await expect(guest).toHaveURL(/dal=s-/);
  const br = new URL(guest.url()).searchParams.get('dal')!;
  expect(await rawSendTo(guest, pid, br, [note('g1', 'oneri')])).toBe('commit');
  await guest.getByLabel('Suggestion title').fill('test');
  await guest.getByRole('button', { name: 'Send for review' }).click();
  await expect(guest.getByText('Sent for review.')).toBeVisible();
  await expect(guest.getByLabel('Suggestion title')).toHaveCount(0, { timeout: 8000 });
  const open_ = (await api<{ proposals: { id: number; title: string }[] }>(owner, 'GET', `/api/p/${pid}/proposals?state=open`)).body.proposals;
  expect(open_.map((p) => p.title)).toEqual(['test']);
  const diff = await api<{ files: { result: { entries: unknown[] } }[] }>(owner, 'GET', `/api/p/${pid}/proposals/${open_[0].id}/diff`);
  expect(JSON.stringify(diff.body)).toContain('oneri');
  expect(JSON.stringify(diff.body.files[0].result.entries)).not.toContain('taban');
});

/** Sahip: bildirime tiklar, oneri dali acilir, sag ustte Merge/Reject gorunur. */
for (const action of ['Merge', 'Reject'] as const) {
  test(`arayuz: bildirimden oneri dali acilir, ${action} karari verilir`, async ({ browser }) => {
    const tag = Date.now().toString(36);
    const owner = await open(browser, `Sahip6${action}${tag}`);
    const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik6${tag}`, description: 'x', visibility: 'public' });
    const pid = made.body.id;
    await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]);
    await api(owner, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'taban' });
    const guest = await open(browser, `Misafir6${action}${tag}`);
    const s = await api<{ branch: string }>(guest, 'POST', `/api/boards/${pid}/suggest`);
    const br = s.body.branch;
    expect(await rawSendTo(guest, pid, br, [note('g1', 'onerimetni')])).toBe('commit');
    expect((await api(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'Yeni kart' })).status).toBe(201);
    // Uye olmayan Merge/Reject gormez.
    await guest.goto(`/pano/${pid}?dal=${br}`);
    await expect(guest.getByLabel('Suggestion title')).toBeVisible();
    await expect(guest.getByTestId('branch-decision')).toHaveCount(0);

    await owner.goto(`/pano/${pid}`);
    await owner.getByRole('button', { name: /^Notifications/ }).click();
    await owner.getByRole('link', { name: 'Open suggestion' }).first().click();
    await expect(owner).toHaveURL(new RegExp(`dal=${br}`));
    const bar = owner.locator('header').getByTestId('branch-decision');
    await expect(bar.getByRole('button', { name: 'Merge' })).toBeVisible();
    await bar.getByRole('button', { name: action }).click();
    if (action === 'Reject') {
      // Gerekce istege bagli: dialog acilir, yazilir, onaylanir.
      await owner.getByLabel('Reason (optional)').fill('kapsam disi');
      await owner.screenshot({ path: '/tmp/claude-1000/s/275160609562/scratchpad/reject-gerekce.png' });
      await owner.getByTestId('reject-confirm').click();
    }
    await expect(owner).not.toHaveURL(/dal=/);
    await expect(owner.getByText(action === 'Merge' ? 'Merged into Main.' : 'Suggestion rejected.')).toBeVisible();
    const main = JSON.stringify((await api(owner, 'GET', `/api/boards/${pid}`)).body);
    if (action === 'Merge') expect(main).toContain('onerimetni');
    else {
      expect(main).not.toContain('onerimetni');
      expect((await api<{ proposals: unknown[] }>(owner, 'GET', `/api/p/${pid}/proposals?state=open`)).body.proposals).toHaveLength(0);
      // Gerekce oneride ve onerenin bildiriminde gorunur.
      const pv = await api<{ proposal: { state: string; closeReason: string } }>(owner, 'GET', `/api/p/${pid}/proposals/1`);
      expect(pv.body.proposal).toMatchObject({ state: 'closed', closeReason: 'kapsam disi' });
      const feed = await api<{ items: { text: string }[] }>(guest, 'GET', '/api/notifications');
      expect(feed.body.items.map((i) => i.text).join('|')).toContain('rejected your suggestion: Yeni kart. Reason: kapsam disi');
      await owner.goto(`/p/${pid}/oneri/1`);
      await expect(owner.getByTestId('close-reason')).toContainText('kapsam disi');
    }
  });
}

test('Reject: gerekce bos birakilabilir', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `Sahip8${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik8${tag}`, description: 'x', visibility: 'public' });
  const pid = made.body.id;
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]);
  await api(owner, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'taban' });
  const guest = await open(browser, `Misafir8${tag}`);
  const br = (await api<{ branch: string }>(guest, 'POST', `/api/boards/${pid}/suggest`)).body.branch;
  expect(await rawSendTo(guest, pid, br, [note('g1', 'x')])).toBe('commit');
  expect((await api(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'Bos' })).status).toBe(201);
  expect((await api(owner, 'POST', `/api/p/${pid}/proposals/1/close`, {})).status).toBe(200);
  const pv = await api<{ proposal: { state: string; closeReason: string | null } }>(owner, 'GET', `/api/p/${pid}/proposals/1`);
  expect(pv.body.proposal).toMatchObject({ state: 'closed', closeReason: null });
  const feed = await api<{ items: { text: string }[] }>(guest, 'GET', '/api/notifications');
  expect(feed.body.items.map((i) => i.text)).toContain('rejected your suggestion: Bos.');
});

test('arayuz: Rework oneren kisiye gider, dalda not gorunur, tekrar gonderince sahip yeni bildirim alir', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `Sahip7${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `Acik7${tag}`, description: 'x', visibility: 'public' });
  const pid = made.body.id;
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]);
  await api(owner, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'taban' });
  const guest = await open(browser, `Misafir7${tag}`);
  const br = (await api<{ branch: string }>(guest, 'POST', `/api/boards/${pid}/suggest`)).body.branch;
  expect(await rawSendTo(guest, pid, br, [note('g1', 'ilkhal')])).toBe('commit');
  expect((await api(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'Yeni kart' })).status).toBe(201);

  // Sahip dala girer, Rework not ile geri yollar.
  await owner.goto(`/pano/${pid}?dal=${br}`);
  await owner.getByRole('button', { name: 'Rework' }).click();
  await owner.getByLabel('What should change?').fill('rengi degistir');
  await owner.screenshot({ path: '/tmp/claude-1000/s/275160609562/scratchpad/rework-diyalog.png' });
  await owner.getByRole('button', { name: 'Send back' }).click();
  await expect(owner).not.toHaveURL(/dal=/);
  await expect(owner.getByText('Sent back for rework.')).toBeVisible();

  // Oneren: zilde bildirim, dogrudan kendi dalina.
  await guest.goto(`/pano/${pid}`);
  await guest.getByRole('button', { name: /^Notifications/ }).click();
  await expect(guest.getByText(/requested rework: Yeni kart/)).toBeVisible();
  await guest.getByRole('link', { name: 'Open suggestion' }).first().click();
  await expect(guest).toHaveURL(new RegExp(`dal=${br}`));
  await expect(guest.getByTestId('rework-note')).toContainText('rengi degistir');
  await expect(guest.getByText('ilkhal')).toBeVisible();
  await guest.screenshot({ path: '/tmp/claude-1000/s/275160609562/scratchpad/rework-onerenin-dali.png' });

  // Dalda duzenler, tekrar gonderir; sahip yeni bildirim alir ve birlestirebilir.
  expect(await rawSendTo(guest, pid, br, [note('g2', 'ikinci')])).toBe('commit');
  expect((await api(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'Yeni kart' })).status).toBe(200);
  await owner.goto(`/pano/${pid}`);
  await owner.getByRole('button', { name: /^Notifications/ }).click();
  await expect(owner.getByText(/updated suggestion: Yeni kart/)).toBeVisible();
  const view = await api<{ can: { merge: { ok: boolean } } }>(owner, 'GET', `/api/p/${pid}/proposals/1`);
  expect(view.body.can.merge.ok).toBe(true);
});

const setText = (id: string, text: string, off: number) => ({ type: 'card.set', id, fields: { 'd.text': text }, stamp: stamp(off) });
const branchCards = async (p: Parameters<typeof api>[0], pid: string, br: string) =>
  JSON.stringify(((await api<{ state: unknown }>(p, 'GET', `/api/boards/${pid}?branch=${br}`)).body as { state: unknown }).state);

/** Hata: dal bos aciliyordu. Dokunulmamis bayat dal ve reddedilmis dal, yeniden "Suggest changes"te ana dalin guncel icerigiyle baslar. */
test('Suggest changes: bayat bos dal ve reddedilmis dal ana dalin guncel icerigiyle yeniden acilir', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `SahipB${tag}`);
  const guest = await open(browser, `MisafirB${tag}`);
  const pid = (await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `AcikB${tag}`, description: 'x', visibility: 'public' })).body.id;
  // Ana dal bos iken acilan dal hic dokunulmadan kalir.
  const first = await api<{ branch: string }>(guest, 'POST', `/api/boards/${pid}/suggest`);
  const br = first.body.branch;
  expect(await branchCards(guest, pid, br)).not.toContain('taban');
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban')]);
  const again = await api<{ branch: string; created: boolean }>(guest, 'POST', `/api/boards/${pid}/suggest`);
  expect(again.body.created).toBe(true);
  expect(await branchCards(guest, pid, br)).toContain('taban');
  // Gonder, sahip reddeder, ana dal ilerler: yeni Suggest changes yeni icerigi getirir.
  expect(await rawSendTo(guest, pid, br, [note('g1', 'oneri')])).toBe('commit');
  const sent = await api<{ proposal: { id: number } }>(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'x' });
  expect((await api(owner, 'POST', `/api/p/${pid}/proposals/${sent.body.proposal.id}/close`)).status).toBe(200);
  await rawSendTo(owner, pid, 'main', [note('k2', 'sonradan')]);
  const third = await api<{ created: boolean }>(guest, 'POST', `/api/boards/${pid}/suggest`);
  expect(third.body.created).toBe(true);
  const cards = await branchCards(guest, pid, br);
  expect(cards).toContain('taban');
  expect(cards).toContain('sonradan');
});

/** Hata: Merge ana dala eklenmiyordu (ana dalin kayitsiz degisikligi tabani bayatlatip sahte cakisma uretiyordu). */
test('Merge: ana dalda kayitsiz degisiklik varken de oneri ana dala eklenir', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `SahipM${tag}`);
  const guest = await open(browser, `MisafirM${tag}`);
  const pid = (await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `AcikM${tag}`, description: 'x', visibility: 'public' })).body.id;
  await rawSendTo(owner, pid, 'main', [note('k1', 'v1')]);
  await api(owner, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'v1' });
  await rawSendTo(owner, pid, 'main', [setText('k1', 'v2-sahip', 10)]); // kayitsiz
  const br = (await api<{ branch: string }>(guest, 'POST', `/api/boards/${pid}/suggest`)).body.branch;
  expect(await rawSendTo(guest, pid, br, [setText('k1', 'v3-misafir', 20), note('g1', 'yeni')])).toBe('commit');
  expect((await api(guest, 'POST', `/api/p/${pid}/suggestions`, { title: 'Duzenleme' })).status).toBe(201);
  const n = (await api<{ proposals: { id: number }[] }>(owner, 'GET', `/api/p/${pid}/proposals?state=open`)).body.proposals[0].id;
  const head = (await api<{ head: string }>(owner, 'GET', `/api/p/${pid}/proposals/${n}`)).body.head;
  const merged = await api(owner, 'POST', `/api/p/${pid}/proposals/${n}/merge`, { head, picks: [] });
  expect(merged.status).toBe(200);
  const main = JSON.stringify((await api(owner, 'GET', `/api/boards/${pid}`)).body);
  expect(main).toContain('v3-misafir');
  expect(main).toContain('yeni');
});
