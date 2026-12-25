import { expect, type Page } from '@playwright/test';
import { test } from './test';

import { api, homeId, joinAs, open, rawSendTo, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

const serverEdges = async (page: Page, id: string) => {
  const r = await api<{ state: { edges: Record<string, { from: string; to: string; deleted: string | null }> } }>(page, 'GET', `/api/boards/${id}`);
  return Object.values(r.body.state.edges).filter((e) => e.deleted === null);
};

/** Handle noktasından (ya da karta gövdesine bırakarak) gerçek fare ile çizgi çeker. */
const drag = async (page: Page, from: string, side: string, to: string, body: boolean) => {
  const src = page.locator(`.react-flow__node[data-id="${from}"]`);
  await src.hover();
  const h = (await src.locator(`.react-flow__handle-${side}`).first().boundingBox())!;
  const d = (await page.locator(`.react-flow__node[data-id="${to}"]`).boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  if (body) await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 15 });
  else {
    await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 10 });
    const th = (await page.locator(`.react-flow__node[data-id="${to}"] .react-flow__handle-left`).first().boundingBox())!;
    await page.mouse.move(th.x + th.width / 2, th.y + th.height / 2, { steps: 5 });
  }
  await page.mouse.up();
};

const pairs = [
  ['note', 'todo', 'nt', 'td'],
  ['note', 'board', 'nt', 'bd'],
] as const;

for (const [, , a, b] of pairs) {
  for (const body of [false, true]) {
    test(`editor baglar (${a}->${b}, ${body ? 'govdeye' : 'noktaya'}): editorde, sahipte ve sunucuda 1 ok`, async ({ browser }) => {
      const owner = await open(browser, `Sahip${uid()}`);
      const id = await homeId(owner);
      const editor = await joinAs(browser, `Edit${uid()}`, owner, id);
      const warns: string[] = [];
      editor.on('console', (m) => (m.type() === 'warning' || m.type() === 'error') && warns.push(m.text()));
      const mk = (cardId: string, kind: string, x: number, extra: Record<string, unknown>) => ({
        type: 'card.create', id: cardId, kind, fields: { pos: { x, y: 100 }, size: { w: 240 }, ...extra }, stamp: stamp(x),
      });
      const cards = {
        nt: mk('nt', 'note', 100, { 'd.text': 'a' }),
        td: mk('td', 'todo', 700, { 'd.title': 'T', 'd.items': [] }),
        bd: mk('bd', 'board', 700, { 'd.title': 'Alt', 'd.boardId': 'child9', 'd.color': '' }),
      };
      // Kartları SAHİP yaratır: editör hiçbirini kendi yaratmadı.
      expect(await rawSendTo(owner, id, 'main', [cards[a], cards[b]])).toBe('commit');
      await expect(editor.locator('.react-flow__node')).toHaveCount(2, { timeout: 10_000 });

      await drag(editor, a, 'right', b, body);
      await expect(editor.locator('.react-flow__edge'), 'editorde').toHaveCount(1, { timeout: 5_000 });
      await expect(owner.locator('.react-flow__edge'), 'sahipte').toHaveCount(1, { timeout: 10_000 });
      await editor.waitForTimeout(800);
      expect(await serverEdges(owner, id), 'sunucuda').toHaveLength(1);
      await expect(editor.locator('.react-flow__edge'), 'editorde (sonra)').toHaveCount(1);
      expect(warns.filter((w) => /edge|handle/i.test(w))).toEqual([]);
    });
  }
}

/** Editor bağlarken sahip aynı anda başka bir kartı değiştirir (uzak op): editörün henüz yazılmamış oku silinmemeli. */
test('editor baglarken sahip kart oynatir: ok kaybolmaz', async ({ browser }) => {
  const owner = await open(browser, `Sahip${uid()}`);
  const id = await homeId(owner);
  const editor = await joinAs(browser, `Edit${uid()}`, owner, id);
  const mk = (cardId: string, x: number, y: number) => ({ type: 'card.create', id: cardId, kind: 'note', fields: { pos: { x, y }, size: { w: 240 }, 'd.text': cardId }, stamp: stamp(x) });
  expect(await rawSendTo(owner, id, 'main', [mk('a', 100, 100), mk('b', 700, 100), mk('c', 100, 500)])).toBe('commit');
  await expect(editor.locator('.react-flow__node')).toHaveCount(3, { timeout: 10_000 });
  await editor.waitForTimeout(500);

  const src = editor.locator('.react-flow__node[data-id="a"]');
  await src.hover();
  const h = (await src.locator('.react-flow__handle-right').first().boundingBox())!;
  const d = (await editor.locator('.react-flow__node[data-id="b"]').boundingBox())!;
  await editor.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await editor.mouse.down();
  await editor.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 15 });
  await editor.mouse.up();
  // Ok yerelde var, henüz yazılmadı (350 ms bekleme); tam bu aralıkta sahipten uzak op gelir.
  await expect(editor.locator('.react-flow__edge')).toHaveCount(1);
  expect(await rawSendTo(owner, id, 'main', [{ type: 'card.set', id: 'c', fields: { pos: { x: 120, y: 520 } }, stamp: stamp(50) }])).toBe('commit');
  await editor.waitForTimeout(1500);
  await expect(editor.locator('.react-flow__edge'), 'editorde').toHaveCount(1);
  await expect(owner.locator('.react-flow__edge'), 'sahipte').toHaveCount(1);
  expect(await serverEdges(owner, id), 'sunucuda').toHaveLength(1);
});
