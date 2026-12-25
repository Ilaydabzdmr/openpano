import { expect } from '@playwright/test';
import { test } from './test';

import { homeId, joinAs, open, rawSendTo, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

test('sag tik: karti kim ekledi, en son kim duzenledi ve tasidi; gecmis listesi', async ({ browser }) => {
  const tag = uid();
  const owner = await open(browser, `Ekleyen${tag}`);
  const id = await homeId(owner);
  const member = await joinAs(browser, `Duzenleyen${tag}`, owner, id);
  const cid = `info${tag}`;

  expect(await rawSendTo(owner, id, 'main', [{ type: 'card.create', id: cid, kind: 'note', fields: { pos: { x: 120, y: 120 }, size: { w: 240 }, 'd.text': 'ilk' }, stamp: stamp(0) }])).toBe('commit');
  expect(await rawSendTo(member, id, 'main', [{ type: 'card.set', id: cid, fields: { 'd.text': 'ikinci' }, stamp: stamp(10, 'rawm') }], 'rawm')).toBe('commit');
  expect(await rawSendTo(owner, id, 'main', [{ type: 'card.set', id: cid, fields: { pos: { x: 160, y: 140 } }, stamp: stamp(20) }])).toBe('commit');

  const node = owner.locator(`.react-flow__node[data-id="${cid}"]`);
  await expect(node).toBeVisible();
  await node.click({ button: 'right' });
  const info = owner.getByRole('dialog', { name: 'Card details' });
  await expect(info).toBeVisible();
  await expect(info).toContainText('Note');
  await expect(info.getByText('Added by').locator('..')).toContainText(`Ekleyen${tag}`);
  await expect(info.getByText('Last edited').locator('..')).toContainText(`Duzenleyen${tag}`);
  await expect(info.getByText('Last moved').locator('..')).toContainText(`Ekleyen${tag}`);
  await expect(info).toContainText('3 changes · 2 people');
  await expect(info.getByRole('listitem')).toHaveCount(3);
  await owner.keyboard.press('Escape');
  await expect(info).toHaveCount(0);

  // Okuyabilen herkes gorur; uye de ayni bilgiyi alir.
  const mnode = member.locator(`.react-flow__node[data-id="${cid}"]`);
  await mnode.click({ button: 'right' });
  await expect(member.getByRole('dialog', { name: 'Card details' })).toContainText(`Ekleyen${tag}`);
  // disari tiklayinca kapanir
  await member.mouse.click(1300, 120);
  await expect(member.getByRole('dialog', { name: 'Card details' })).toHaveCount(0);
});
