import { expect, type Page } from '@playwright/test';
import { test } from './test';

import { api, homeId, open, rawSendTo, serverCards, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

const put = (page: Page, id: string, path: string, body: string | number[], len?: number) =>
  page.evaluate(
    async ({ id, path, body, len }) => {
      const data = typeof body === 'string' ? body : new Uint8Array(body);
      const res = await fetch(`/api/p/${id}/files?path=${encodeURIComponent(path)}`, { method: 'PUT', headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}` }, body: len ? 'x'.repeat(len) : data });
      return { status: res.status, body: (await res.json().catch(() => null)) as { hash?: string; deduped?: boolean; code?: string } | null };
    },
    { id, path, body, len },
  );
const commit = (page: Page, id: string, message: string) => api(page, 'POST', `/api/boards/${id}/vc/commit`, { message });
const tree = (page: Page, id: string, q = '') => api<{ entries: { name: string; kind: string }[]; changes: { path: string; status: string }[]; count: number }>(page, 'GET', `/api/p/${id}/tree${q}`);
const card = (id: string, text: string) => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 100, y: 100 }, size: { w: 240 }, 'd.text': text }, stamp: stamp(0) });

test('dosya yukle, tekrar eden icerik tek nesne; ikili 503, tur/boyut reddi', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const r1 = await put(a, id, 'src/a.ts', 'export const a = 1;\n');
  expect(r1.status).toBe(200);
  const r2 = await put(a, id, 'kopya/b.ts', 'export const a = 1;\n');
  expect(r2.body?.hash).toBe(r1.body?.hash);
  expect(r2.body?.deduped).toBe(true);

  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const bin = await put(a, id, 'logo.png', png);
  expect(bin.status).toBe(503);
  expect(bin.body?.code).toBe('binary_disabled');
  expect((await put(a, id, 'sahte.txt', png)).status).toBe(415);
  expect((await put(a, id, 'buyuk.txt', 'x', 1024 * 1024 + 1)).status).toBe(413);
  expect((await put(a, id, '../kacis.txt', 'x')).status).toBe(400);
  expect((await put(a, id, 'a.exe', 'x')).status).toBe(415);

  const t = await tree(a, id);
  expect(t.body.entries.map((e) => e.name)).toEqual(['kopya', 'src']);
});

test('tek commit pano ve dosyayi birlikte alir; geri alma ikisini birlikte dondurur', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  expect(await rawSendTo(a, id, 'main', [card('f1', 'ilk')])).toBe('commit');
  await put(a, id, 'not.md', '# bir\n');
  const c1 = await commit(a, id, 'ilk');
  expect(c1.status).toBe(200);
  const first = (c1.body as { hash?: string; commit?: string }).hash ?? (c1.body as { commit?: string }).commit;
  expect(first).toBeTruthy();

  expect(await rawSendTo(a, id, 'main', [card('f2', 'ikinci')])).toBe('commit');
  await put(a, id, 'not.md', '# iki\n');
  await put(a, id, 'yeni.txt', 'yeni');
  expect((await tree(a, id)).body.changes.map((c) => c.status).sort()).toEqual(['modified', 'new']);
  expect((await commit(a, id, 'ikinci')).status).toBe(200);
  expect((await tree(a, id)).body.changes).toEqual([]);

  const rev = await api(a, 'POST', `/api/boards/${id}/vc/revert`, { to: first });
  expect(rev.status).toBe(200);
  const t = await tree(a, id);
  expect(t.body.entries.map((e) => e.name)).toEqual(['not.md']);
  expect((await serverCards(a, id)).map((c) => c.id)).toEqual(['f1']);
});

test('SVG ve HTML dosyasi kaynak olarak kalir; ham uc guvenlik basliklariyla gelir', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__xss=1"><script>window.__xss=1</script></svg>';
  const r = await put(a, id, 'cizim.svg', svg);
  expect(r.status).toBe(200);
  await put(a, id, 'sayfa.html', '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>');

  const h = await a.evaluate(async (u) => {
    const res = await fetch(u, { headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}` } });
    return { ct: res.headers.get('content-type'), nosniff: res.headers.get('x-content-type-options'), csp: res.headers.get('content-security-policy'), cd: res.headers.get('content-disposition'), text: await res.text() };
  }, `/api/p/${id}/raw/${r.body!.hash}?name=cizim.svg`);
  expect(h.ct).toContain('text/plain');
  expect(h.nosniff).toBe('nosniff');
  expect(h.csp).toContain('sandbox');
  expect(h.cd).toContain('attachment');
  expect(h.text).toBe(svg);
  // Projede olmayan hash ya da dosya olmayan nesne verilmez.
  expect((await api(a, 'GET', `/api/p/${id}/raw/${'0'.repeat(64)}`)).status).toBe(404);

  await a.goto(`/p/${id}`);
  await a.getByTestId('file-row').filter({ hasText: 'sayfa.html' }).click();
  await expect(a.getByTestId('file-text')).toContainText('<script>window.__xss=1</script>');
  await a.getByTestId('file-row').filter({ hasText: 'cizim.svg' }).click();
  await expect(a.getByTestId('file-text')).toContainText('onload=');
  expect(await a.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(await a.locator('[data-testid="file-viewer"] script, [data-testid="file-viewer"] img, [data-testid="file-viewer"] svg').count()).toBe(0);
});

test('markdown onizleme: HTML kapali, javascript baglantisi yok', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  await put(a, id, 'oku.md', '# Baslik\n\n<script>window.__xss=1</script>\n\n[kotu](javascript:alert(1)) ve [iyi](https://example.com)\n');
  await a.goto(`/p/${id}`);
  await a.getByTestId('file-row').filter({ hasText: 'oku.md' }).click();
  await a.getByRole('button', { name: 'Preview' }).click();
  const md = a.getByTestId('md-preview');
  await expect(md.locator('h2')).toHaveText('Baslik');
  await expect(md).toContainText('<script>window.__xss=1</script>');
  expect(await md.locator('script').count()).toBe(0);
  await expect(md.locator('a')).toHaveCount(1);
  await expect(md.locator('a')).toHaveAttribute('href', 'https://example.com');
});

test('uye olmayan: acik projede okur, yazamaz; ozel projede 404', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const r = await put(a, id, 'a.txt', 'merhaba');
  const x = await open(browser, `Yabanci${uid()}`);
  expect((await put(x, id, 'z.txt', 'x')).status).toBeGreaterThanOrEqual(403);
  const t = await api(x, 'GET', `/api/p/${id}/tree`);
  const raw = await api(x, 'GET', `/api/p/${id}/raw/${r.body!.hash}`);
  expect([t.status, raw.status]).toEqual(t.status === 200 ? [200, 200] : [404, 404]);
});

test('dosya gezgini arayuzu: yukleme, kaydet, gorunum', async ({ browser }, info) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  await put(a, id, 'README.md', '# openpano\n\nProje notlari.\n');
  await put(a, id, 'src/main.ts', Array.from({ length: 24 }, (_, i) => `export const v${i} = ${i};`).join('\n'));
  await put(a, id, 'src/util.py', 'def f(x):\n    return x * 2\n');
  await put(a, id, 'config.json', '{\n  "ad": "pano"\n}\n');
  await a.setViewportSize({ width: 1280, height: 1000 });
  await a.goto(`/p/${id}`);
  const ex = a.getByTestId('file-explorer');
  await expect(ex.getByTestId('file-row')).toHaveCount(3);
  await ex.getByTestId('file-row').filter({ hasText: 'src' }).click();
  await ex.getByTestId('file-row').filter({ hasText: 'main.ts' }).click();
  await expect(a.getByTestId('file-text')).toContainText('export const v23 = 23;');
  await ex.getByTestId('files-commit').click();
  await expect(ex.getByRole('status')).toContainText('saved together');
  await ex.scrollIntoViewIfNeeded();
  await ex.screenshot({ path: process.env.SHOT ?? info.outputPath('dosyalar.png') });
});
