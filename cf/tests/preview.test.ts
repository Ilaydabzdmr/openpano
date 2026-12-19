import { describe, expect, it, vi } from 'vitest';
import { checkPreviewUrl, clean, fetchPreview, handlePreview, isBlockedHost, parseHtml } from '../worker/preview';

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { Location: to } });

describe('isBlockedHost', () => {
  const blocked = [
    'localhost', 'LOCALHOST', 'localhost.', 'foo.localhost', 'printer.local', 'x.internal', 'metadata.google.internal', 'intranet',
    '127.0.0.1', '127.1', '127.255.255.254', '0.0.0.0', '0', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255',
    '2130706433', '0x7f000001', '0x7f.0.0.1', '017700000001', '0177.0.0.1', '0177.0.0.01', '127.0.1', '3232235521', '2852039166', '0xa9fea9fe',
    '[::1]', '::1', '::', '[::ffff:127.0.0.1]', '::ffff:7f00:1', '::ffff:169.254.169.254', '::ffff:a00:1', '::127.0.0.1', '64:ff9b::7f00:1', '[fe80::1]', 'fe80::1%eth0', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '2001:db8::1', '2002:7f00:1::', '2002:a9fe:a9fe::1', '0:0:0:0:0:0:0:1',
    '', 'zz::zz', '1:2:3:4:5:6:7:8:9',
  ];
  for (const h of blocked) it(`reddeder: ${JSON.stringify(h)}`, () => expect(isBlockedHost(h)).toBe(true));
  const allowed = ['example.com', 'www.github.com', 'sub.example.co.uk', '93.184.216.34', '8.8.8.8', '[2606:4700:4700::1111]', '2606:4700::6810:84e5', '172.32.0.1', '11.0.0.1'];
  for (const h of allowed) it(`geçirir: ${h}`, () => expect(isBlockedHost(h)).toBe(false));
});

describe('checkPreviewUrl', () => {
  it('şema, kimlik bilgisi ve port', () => {
    expect(checkPreviewUrl('https://example.com/a?b=1')?.hostname).toBe('example.com');
    expect(checkPreviewUrl('http://example.com:80/')).not.toBeNull();
    expect(checkPreviewUrl('https://example.com:443/')).not.toBeNull();
    for (const bad of ['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'gopher://example.com', 'https://u:p@example.com', 'https://example.com:8080/', 'http://example.com:22/', 'https://example.com:6379', 'not a url', '', 'data:text/html,hi'])
      expect(checkPreviewUrl(bad), bad).toBeNull();
  });
  it('URL ayrıştırıcının normalleştirdiği IP yazımlarını da reddeder', () => {
    for (const bad of ['http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://127.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://169.254.169.254/latest/meta-data', 'http://0.0.0.0/', 'http://localhost/', 'http://a.local/', 'http://[fe80::1]/', 'https://10.1.2.3/', 'http://metadata.google.internal/'])
      expect(checkPreviewUrl(bad), bad).toBeNull();
  });
});

describe('fetchPreview', () => {
  it('özel adrese hiç istek atmaz', async () => {
    const f = vi.fn();
    expect((await fetchPreview('http://127.0.0.1/', f as never)).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it('yönlendirme ile özel IP ye kaçmayı keser', async () => {
    for (const to of ['http://169.254.169.254/latest', 'http://127.0.0.1:80/', 'http://[::1]/', 'http://2130706433/', 'http://localhost/', 'ftp://example.com/', 'https://example.com:8443/', '//10.0.0.1/']) {
      const f = vi.fn().mockResolvedValueOnce(redirect(to));
      const r = await fetchPreview('https://example.com/', f as never);
      expect(r, to).toEqual({ ok: false, reason: 'blocked' });
      expect(f).toHaveBeenCalledTimes(1);
    }
  });
  it('yönlendirmeyi manuel izler ve her adımda doğrular', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(redirect('https://a.example.com/x'))
      .mockResolvedValueOnce(redirect('/y'))
      .mockResolvedValueOnce(html('<title>Son</title>'));
    const r = await fetchPreview('https://example.com/', f as never);
    expect(r).toMatchObject({ ok: true, preview: { title: 'Son', site: 'a.example.com' } });
    expect(f.mock.calls[1][0]).toBe('https://a.example.com/x');
    expect(f.mock.calls[2][0]).toBe('https://a.example.com/y');
    for (const c of f.mock.calls) expect(c[1].redirect).toBe('manual');
  });
  it('en çok 3 yönlendirme', async () => {
    const f = vi.fn().mockImplementation(async () => redirect('https://example.com/loop'));
    expect(await fetchPreview('https://example.com/', f as never)).toEqual({ ok: false, reason: 'redirects' });
    expect(f).toHaveBeenCalledTimes(4);
  });
  it('3 yönlendirmeden sonra sayfa varsa kabul eder', async () => {
    const f = vi.fn().mockResolvedValueOnce(redirect('/1')).mockResolvedValueOnce(redirect('/2')).mockResolvedValueOnce(redirect('/3')).mockResolvedValueOnce(html('<title>T</title>'));
    expect((await fetchPreview('https://example.com/', f as never)).ok).toBe(true);
  });
  it('yalnız text/html', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{"a":1}', { headers: { 'Content-Type': 'application/json' } }));
    expect(await fetchPreview('https://example.com/', f as never)).toEqual({ ok: false, reason: 'not-html' });
    const g = vi.fn().mockResolvedValue(new Response('x', { headers: { 'Content-Type': 'image/png' } }));
    expect((await fetchPreview('https://example.com/a.png', g as never)).ok).toBe(false);
  });
  it('hata ve 404 ağ hatası: unreachable', async () => {
    expect(await fetchPreview('https://example.com/', vi.fn().mockRejectedValue(new Error('x')) as never)).toEqual({ ok: false, reason: 'unreachable' });
    expect(await fetchPreview('https://example.com/', vi.fn().mockResolvedValue(new Response('', { status: 404 })) as never)).toEqual({ ok: false, reason: 'unreachable' });
  });
  it('gövdeyi 512 KB ile keser', async () => {
    const big = `<title>Baş</title>${'a'.repeat(2 * 1024 * 1024)}<meta property="og:title" content="Geç">`;
    const r = await fetchPreview('https://example.com/', vi.fn().mockResolvedValue(html(big)) as never);
    expect(r).toMatchObject({ ok: true, preview: { title: 'Baş' } });
  });
  it('zaman aşımında iptal eder', async () => {
    vi.useFakeTimers();
    const f = vi.fn().mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new Error('abort')))));
    const p = fetchPreview('https://example.com/', f as never);
    await vi.advanceTimersByTimeAsync(5100);
    expect(await p).toEqual({ ok: false, reason: 'unreachable' });
    vi.useRealTimers();
  });
});

describe('parseHtml / clean', () => {
  const page = new URL('https://example.com/dir/page');
  it('og etiketlerini çıkarır, görseli https ile sınırlar', () => {
    const p = parseHtml(
      `<head><title>Yedek</title><meta property="og:title" content="Başlık &amp; Ek"><meta property="og:site_name" content="Site"><meta name="description" content="Açıklama"><meta property="og:image" content="/img/a.png"><link rel="icon" href="//cdn.example.com/f.ico"></head>`,
      page,
    );
    expect(p).toEqual({ title: 'Başlık & Ek', site: 'Site', description: 'Açıklama', image: 'https://example.com/img/a.png', icon: 'https://cdn.example.com/f.ico' });
  });
  it('http, javascript ve data görselini düşürür', () => {
    for (const img of ['http://example.com/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAA', 'https://u:p@example.com/a.png'])
      expect(parseHtml(`<meta property="og:image" content="${img}">`, page).image, img).toBeUndefined();
  });
  it('başlıkta etiket ve betik kalmaz, uzunluk kısalır', () => {
    const p = parseHtml(`<script>var x="<title>sahte</title>"</script><title>  <b>Merhaba</b>\n <img src=x onerror=alert(1)> dünya  </title><meta name="description" content="${'x'.repeat(1000)}">`, page);
    expect(p.title).toBe('Merhaba dünya');
    expect(p.description!.length).toBeLessThanOrEqual(300);
  });
  it('clean: varlık çözülünce çıkan etiketi de atar', () => {
    expect(clean('&lt;script&gt;alert(1)&lt;/script&gt;Selam', 100)).toBe('alert(1) Selam');
    expect(clean('a\u0000b\u202ec', 100)).toBe('a b c');
    expect(clean('   ', 10)).toBeUndefined();
  });
});

describe('handlePreview', () => {
  const memory = () => {
    const m = new Map<string, Response>();
    return { match: async (r: Request) => m.get(r.url)?.clone(), put: async (r: Request, res: Response) => void m.set(r.url, res) } as unknown as Cache;
  };
  const req = (u: string) => new URL(`https://app.test/api/preview?url=${encodeURIComponent(u)}`);
  it('geçersiz ve özel adrese 400', async () => {
    const limit = vi.fn().mockResolvedValue(null);
    for (const u of ['http://127.0.0.1/', 'file:///etc/passwd', '']) expect((await handlePreview(req(u), { limit })).status).toBe(400);
    expect(limit).not.toHaveBeenCalled();
  });
  it('sınır aşılınca 429, getirme yok', async () => {
    const f = vi.fn();
    const res = await handlePreview(req('https://example.com/'), { limit: async () => new Response('{}', { status: 429 }), fetchImpl: f as never });
    expect(res.status).toBe(429);
    expect(f).not.toHaveBeenCalled();
  });
  it('önbellekten verir, ikinci istek ağa gitmez ve sınıra saymaz', async () => {
    const f = vi.fn().mockImplementation(async () => html('<title>Merhaba</title>'));
    const limit = vi.fn().mockResolvedValue(null);
    const cache = memory();
    const a = await handlePreview(req('https://example.com/#x'), { limit, fetchImpl: f as never, cache });
    expect(await a.json()).toEqual({ preview: { title: 'Merhaba', site: 'example.com' } });
    const b = await handlePreview(req('https://example.com/'), { limit, fetchImpl: f as never, cache });
    expect((await b.json() as { preview: { title: string } }).preview.title).toBe('Merhaba');
    expect(f).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledTimes(1);
  });
  it('başarısızlıkta preview null döner', async () => {
    const res = await handlePreview(req('https://example.com/'), { limit: async () => null, fetchImpl: vi.fn().mockRejectedValue(new Error('x')) as never });
    expect(await res.json()).toEqual({ preview: null, reason: 'unreachable' });
  });
});
