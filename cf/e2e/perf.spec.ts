import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, type Page } from '@playwright/test';
import { test } from './test';

import { homeId, open, rawSendTo, stamp } from './login';

/** Ölçüm: kalabalık panoda fare gezdirme ve kaydırma sırasında kare süreleri ile uzun görevler. */
const measure = async (page: Page, run: () => Promise<void>) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const m0 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await page.evaluate(() => {
    const w = window as unknown as { __f: number[]; __long: number; __stop: boolean };
    w.__f = [];
    w.__long = 0;
    w.__stop = false;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__long += e.duration;
    }).observe({ entryTypes: ['longtask'] });
    let last = performance.now();
    const tick = (t: number) => {
      w.__f.push(t - last);
      last = t;
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await run();
  const m1 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const cost = Object.fromEntries(['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration'].map((k) => [k, Math.round((m1[k] - m0[k]) * 1000)]));
  const r = await page.evaluate(() => {
    const w = window as unknown as { __f: number[]; __long: number; __stop: boolean };
    w.__stop = true;
    const f = [...w.__f].sort((a, b) => a - b);
    const avg = f.reduce((s, v) => s + v, 0) / f.length;
    return { frames: f.length, avgMs: +avg.toFixed(1), p95Ms: +f[Math.floor(f.length * 0.95)].toFixed(1), maxMs: +f[f.length - 1].toFixed(1), longTaskMs: Math.round(w.__long) };
  });
  return { ...r, cpuMs: cost };
};

test.skip(!process.env.PERF, 'olcum yalniz PERF=1 ile');

test('olcum: 80 kartli panoda fare ve kaydirma', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await open(browser, `Olcum${Math.random().toString(36).slice(2, 6)}`);
  const id = await homeId(page);
  const ops = [];
  for (let i = 0; i < Number(process.env.CARDS || 80); i++) ops.push({ type: 'card.create', id: `p${i}`, kind: 'note', fields: { pos: { x: (i % 10) * 280, y: Math.floor(i / 10) * 220 }, size: { w: 240 }, 'd.text': `kart ${i}` }, stamp: stamp(i) });
  for (let i = 0; i < Math.min(30, Number(process.env.CARDS || 80) - 1); i++) ops.push({ type: 'edge.create', id: `e${i}`, from: `p${i}`, to: `p${i + 1}`, fields: {}, stamp: stamp(100 + i) });
  expect(await rawSendTo(page, id, 'main', ops)).toBe('commit');
  await page.reload();
  await expect(page.locator('.react-flow__node')).not.toHaveCount(0);
  await page.waitForTimeout(800);
  if (process.env.STYLE) await page.addStyleTag({ content: process.env.STYLE });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU_RATE || 6) });

  await browser.startTracing(page, { path: join(tmpdir(), 'openpano-trace.json'), categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
  const hover = await measure(page, async () => {
    for (let r = 0; r < 4; r++) {
      await page.mouse.move(200, 200 + r * 120);
      await page.mouse.move(1200, 260 + r * 120, { steps: 80 });
    }
  });
  const pan = await measure(page, async () => {
    await page.mouse.move(600, 500);
    await page.mouse.down();
    await page.mouse.move(300, 300, { steps: 80 });
    await page.mouse.move(700, 600, { steps: 80 });
    await page.mouse.up();
  });
  await browser.stopTracing();
  console.log('PERF hover', JSON.stringify(hover), 'pan', JSON.stringify(pan));
});
