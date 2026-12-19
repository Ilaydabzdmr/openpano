// İstek sınırı (rate limit). Yöntem: Workers Rate Limiting binding'i (wrangler `ratelimits`). Ücretsiz planda
// ek ücret ve Durable Object isteği harcamaz; sayaç Cloudflare'in kendi katmanındadır. Dezavantajı: pencere
// yalnız 10 ya da 60 sn olabilir ve sayım konuma göre yaklaşıktır; kötüye kullanımı kesmeye yeter, kesin
// kota için değil. Binding yoksa (örn. testte) sınır uygulanmaz.

export interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export type LimitKind = 'ip' | 'create' | 'write' | 'ws' | 'contact' | 'project' | 'invite' | 'upload' | 'review' | 'explore' | 'preview';

export interface LimitEnv {
  RATE_IP?: Limiter;
  RATE_CREATE?: Limiter;
  RATE_WRITE?: Limiter;
  RATE_WS?: Limiter;
  RATE_CONTACT?: Limiter;
  /** M8: proje oluştur / fork, davet oluştur / kabul, dosya yükle, yorum-review, keşfet. */
  RATE_PROJECT?: Limiter;
  RATE_INVITE?: Limiter;
  RATE_UPLOAD?: Limiter;
  RATE_REVIEW?: Limiter;
  RATE_EXPLORE?: Limiter;
  /** Bağlantı önizlemesi: sunucu dışarı istek atar, kullanıcı başına dar tutulur. */
  RATE_PREVIEW?: Limiter;
}

const BINDING = { ip: 'RATE_IP', create: 'RATE_CREATE', write: 'RATE_WRITE', ws: 'RATE_WS', contact: 'RATE_CONTACT', project: 'RATE_PROJECT', invite: 'RATE_INVITE', upload: 'RATE_UPLOAD', review: 'RATE_REVIEW', explore: 'RATE_EXPLORE', preview: 'RATE_PREVIEW' } as const;

/** wrangler'daki `period` ile aynı olmalı (Retry-After için). */
export const PERIOD_SEC = 60;

/** Sınır aşıldıysa 429 yanıtı, yoksa null. */
export const checkLimit = async (env: LimitEnv, kind: LimitKind, key: string): Promise<Response | null> => {
  const limiter = env[BINDING[kind]];
  if (!limiter) return null;
  try {
    if ((await limiter.limit({ key: `${kind}:${key}` })).success) return null;
  } catch {
    return null; // sayaç hatası kullanıcıyı kilitlemesin
  }
  return new Response(JSON.stringify({ error: 'rate limited', retryAfter: PERIOD_SEC }), {
    status: 429,
    headers: { 'Content-Type': 'application/json', 'Retry-After': String(PERIOD_SEC) },
  });
};
