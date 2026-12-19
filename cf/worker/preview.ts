// Bağlantı önizlemesi (SSRF korumalı). Sunucu kullanıcının verdiği adrese gider; bu yüzden her adım doğrulanır:
// yalnız http/https + 80/443, özel/loopback/link-local/metadata adresleri yok, yönlendirme elle ve en çok 3,
// 5 sn zaman aşımı, en çok 512 KB gövde, yalnız text/html. Çıktı kısaltılır ve HTML'den arındırılır.
// og:image sunucuda getirilmez; yalnız https ise adresi istemciye verilir.
//
// Bilinen sınır: Workers'ta DNS çözümlemesi yapılamaz, bu yüzden "özel IP'ye çözülen alan adı" (DNS rebinding)
// burada görülemez. Cloudflare'in kendi çıkışı da iç ağlara ve loopback'e erişemez; doğrulama bu yüzden
// yazım biçimlerini (IP/host) kapatmaya odaklanır.

export type Preview = { title?: string; site?: string; description?: string; image?: string; icon?: string };

export const MAX_REDIRECTS = 3;
export const MAX_BYTES = 512 * 1024;
export const TIMEOUT_MS = 5000;
const MAX_URL = 2000;
const LIM = { title: 200, site: 80, description: 300, image: 500 };

/* ---------- Adres doğrulama ---------- */

/** inet_aton biçimi: a, a.b, a.b.c, a.b.c.d; her parça ondalık, 0x onaltılık ya da 0 ile başlayan sekizlik. */
const parseIPv4 = (host: string): number | null => {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    let n: number;
    if (/^0x[0-9a-f]*$/i.test(p)) n = p.length === 2 ? 0 : parseInt(p.slice(2), 16);
    else if (/^0[0-7]*$/.test(p)) n = p.length === 1 ? 0 : parseInt(p, 8);
    else if (/^[1-9][0-9]*$/.test(p)) n = parseInt(p, 10);
    else return null;
    if (!Number.isFinite(n)) return null;
    nums.push(n);
  }
  const last = nums.pop()!;
  if (nums.some((n) => n > 255)) return null;
  if (last >= 256 ** (4 - nums.length)) return null;
  let value = last;
  nums.forEach((n, i) => (value += n * 256 ** (3 - i)));
  return value;
};

const inV4 = (v: number, base: string, bits: number) => {
  const b = parseIPv4(base)!;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((v & mask) >>> 0) === ((b & mask) >>> 0);
};

const V4_BLOCKED: Array<[string, number]> = [
  ['0.0.0.0', 8], // bu ağ, 0.0.0.0
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, bulut metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // ayrılmış + yayın
];

const blockedV4 = (v: number) => V4_BLOCKED.some(([b, bits]) => inV4(v, b, bits));

/** IPv6'yı 8 adet 16 bitlik gruba aç; geçersizse null. Sondaki gömülü IPv4 (::ffff:1.2.3.4) desteklenir. */
const parseIPv6 = (input: string): number[] | null => {
  let s = input.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const v = parseIPv4(tail[1]);
    if (v === null) return null;
    s = s.slice(0, -tail[1].length) + ((v >>> 16) & 0xffff).toString(16) + ':' + (v & 0xffff).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const side = (t: string) => (t === '' ? [] : t.split(':'));
  const head = side(halves[0]);
  const rest = halves.length === 2 ? side(halves[1]) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + rest.length > 7) return null;
  const groups = [...head, ...Array(halves.length === 2 ? 8 - head.length - rest.length : 0).fill('0'), ...rest];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
};

const blockedV6 = (g: number[]): boolean => {
  const v4 = (hi: number, lo: number) => blockedV4(((hi << 16) | lo) >>> 0);
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return v4(g[6], g[7]); // ::ffff:a.b.c.d ve ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4(g[6], g[7]); // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 özel
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 eski site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // dokümantasyon
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2002) return v4(g[1], g[2]); // 6to4: gömülü IPv4'e bak
  return false;
};

const BAD_SUFFIX = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home.arpa', '.intranet', '.corp'];

/** Bu ana makineye (host) gidilmemeli mi? Köşeli parantezsiz, küçük harfli hostname verilir. */
export const isBlockedHost = (rawHost: string): boolean => {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) return true;
  if (host.includes(':')) {
    const g = parseIPv6(host);
    return g === null ? true : blockedV6(g);
  }
  host = host.replace(/\.$/, '');
  if (host === 'localhost' || BAD_SUFFIX.some((s) => host.endsWith(s))) return true;
  if (host === 'metadata' || host === 'metadata.google.internal' || host === 'instance-data') return true;
  // Son etiket rakam ya da 0x ile başlıyorsa IP yazımıdır; çözülemezse güvenli tarafta kal.
  const lastLabel = host.slice(host.lastIndexOf('.') + 1);
  if (/^(0x[0-9a-f]*|\d+)$/i.test(lastLabel)) {
    const v = parseIPv4(host);
    return v === null ? true : blockedV4(v);
  }
  if (!host.includes('.')) return true; // tek etiketli iç ağ adı
  return false;
};

/** Önizleme için getirilebilir adres mi? Uygunsa normalleşmiş URL, değilse null. */
export const checkPreviewUrl = (raw: string): URL | null => {
  if (raw.length > MAX_URL) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.port !== '' && url.port !== '80' && url.port !== '443') return null;
  if (isBlockedHost(url.hostname)) return null;
  return url;
};

/* ---------- HTML çözümleme ---------- */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** Düz metne indir: etiketleri at, varlıkları çöz, denetim karakterlerini ve fazla boşluğu sil, kısalt. */
export const clean = (value: string | undefined, max: number): string | undefined => {
  if (!value) return undefined;
  let s = value.replace(/<[^>]*>/g, ' ');
  s = decode(s).replace(/<[^>]*>/g, ' ');
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

const attrs = (tag: string) => {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
};

/** Yalnız https adresi geçir; göreli adresi sayfanın adresine göre çöz. */
const httpsOnly = (value: string | undefined, base: URL): string | undefined => {
  if (!value) return undefined;
  try {
    const u = new URL(decode(value.trim()), base);
    if (u.protocol !== 'https:' || u.username || u.password) return undefined;
    const s = u.toString();
    return s.length <= LIM.image ? s : undefined;
  } catch {
    return undefined;
  }
};

export const parseHtml = (html: string, page: URL): Preview => {
  const head = html.slice(0, MAX_BYTES).replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  const meta: Record<string, string> = {};
  let icon: string | undefined;
  for (const m of head.matchAll(/<(meta|link)\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (m[1].toLowerCase() === 'meta') {
      const key = (a.property ?? a.name ?? '').toLowerCase();
      if (key && a.content !== undefined && !(key in meta)) meta[key] = a.content;
    } else if (!icon && /(^|\s)(shortcut\s+)?icon(\s|$)/i.test(a.rel ?? '') && a.href) icon = httpsOnly(a.href, page);
  }
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = clean(meta['og:title'] ?? meta['twitter:title'] ?? titleTag, LIM.title);
  const description = clean(meta['og:description'] ?? meta['twitter:description'] ?? meta.description, LIM.description);
  const site = clean(meta['og:site_name'], LIM.site) ?? clean(page.hostname.replace(/^www\./, ''), LIM.site);
  const image = httpsOnly(meta['og:image:secure_url'] ?? meta['og:image'] ?? meta['twitter:image'], page);
  const out: Preview = {};
  if (title) out.title = title;
  if (site) out.site = site;
  if (description) out.description = description;
  if (image) out.image = image;
  if (icon) out.icon = icon;
  return out;
};

/* ---------- Getirme ---------- */

const readLimited = async (res: Response, max: number): Promise<string> => {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(total + value.length > max ? value.subarray(0, max - total) : value);
    total += chunks[chunks.length - 1].length;
  }
  await reader.cancel().catch(() => undefined);
  const buf = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    buf.set(c, at);
    at += c.length;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(buf);
};

export type PreviewResult = { ok: true; preview: Preview } | { ok: false; reason: 'invalid' | 'blocked' | 'redirects' | 'unreachable' | 'not-html' };

/** Adrese git, yönlendirmeleri elle izle (her adımda yeniden doğrula), başlık/açıklama/görseli çıkar. */
export const fetchPreview = async (raw: string, fetchImpl: typeof fetch = fetch): Promise<PreviewResult> => {
  let current = checkPreviewUrl(raw);
  if (!current) return { ok: false, reason: 'blocked' };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetchImpl(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: abort.signal,
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'openpano-link-preview/1.0', 'Accept-Language': 'tr,en;q=0.8' },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('Location');
        await res.body?.cancel().catch(() => undefined);
        if (!loc) return { ok: false, reason: 'unreachable' };
        if (hop === MAX_REDIRECTS) return { ok: false, reason: 'redirects' };
        let next: URL | null = null;
        try {
          next = checkPreviewUrl(new URL(loc, current).toString());
        } catch {
          next = null;
        }
        if (!next) return { ok: false, reason: 'blocked' };
        current = next;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'unreachable' };
      }
      const type = (res.headers.get('Content-Type') ?? '').toLowerCase();
      if (!/^(text\/html|application\/xhtml\+xml)\b/.test(type)) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'not-html' };
      }
      return { ok: true, preview: parseHtml(await readLimited(res, MAX_BYTES), current) };
    }
    return { ok: false, reason: 'redirects' };
  } catch {
    return { ok: false, reason: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
};

/* ---------- Uç (endpoint) ---------- */

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const OK_TTL = 6 * 3600;
const MISS_TTL = 600;

export interface PreviewDeps {
  limit: () => Promise<Response | null>;
  fetchImpl?: typeof fetch;
  cache?: Cache | null;
}

/** GET /api/preview?url=... Girişli kullanıcı içindir. Başarısızlık da kısa süre önbelleğe alınır. */
export const handlePreview = async (url: URL, deps: PreviewDeps): Promise<Response> => {
  const target = checkPreviewUrl(url.searchParams.get('url') ?? '');
  if (!target) return json({ error: 'invalid url' }, 400);
  target.hash = '';
  const cache = deps.cache ?? null;
  const key = new Request(`https://preview.cache.invalid/?u=${encodeURIComponent(target.toString())}`);
  const hit = cache ? await cache.match(key).catch(() => undefined) : undefined;
  if (hit) return hit;
  const over = await deps.limit();
  if (over) return over;
  const result = await fetchPreview(target.toString(), deps.fetchImpl);
  const body = result.ok ? { preview: result.preview } : { preview: null, reason: result.reason };
  const ttl = result.ok ? OK_TTL : MISS_TTL;
  const res = json(body, 200, { 'Cache-Control': `private, max-age=${ttl}` });
  if (cache) await cache.put(key, new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` } })).catch(() => undefined);
  return res;
};
