// Kimlik: Authorization: Bearer <JWT>. Yerelde jetonu /api/dev/login üretir (HS256, `JWT_SECRET`).
// Canlıda Supabase Auth jeton verir (sub, email, user_metadata): yeni projeler asimetrik imza (ES256) kullanır,
// bu yüzden imza projenin JWKS adresindeki açık anahtarla doğrulanır; HS256 yolu aynen durur.

export type User = { id: string; name: string; email: string | null; avatarUrl?: string };

const enc = new TextEncoder();
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const fromB64u = (s: string) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

const hmacKey = (secret: string, usage: 'sign' | 'verify') =>
  crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);

export const signJwt = async (claims: Record<string, unknown>, secret: string, ttlSec = 7 * 24 * 3600): Promise<string> => {
  const head = b64u(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64u(enc.encode(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + ttlSec })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64u(sig)}`;
};

type Jwk = JsonWebKey & { kid?: string };
const jwksCache = new Map<string, { keys: Jwk[]; at: number }>();
const JWKS_TTL = 10 * 60 * 1000;

/** Supabase JWKS açık anahtarı (önbellekli; bilinmeyen kid gelirse bir kez yeniden çeker). */
const jwksKey = async (supabaseUrl: string, kid: string | undefined): Promise<CryptoKey | null> => {
  const find = (keys: Jwk[]) => keys.find((k) => k.kty === 'EC' && k.crv === 'P-256' && (!kid || k.kid === kid));
  let entry = jwksCache.get(supabaseUrl);
  let jwk = entry && Date.now() - entry.at < JWKS_TTL ? find(entry.keys) : undefined;
  if (!jwk) {
    const res = await fetch(`${supabaseUrl}/auth/v1/.well-known/jwks.json`);
    if (!res.ok) return null;
    entry = { keys: ((await res.json()) as { keys: Jwk[] }).keys ?? [], at: Date.now() };
    jwksCache.set(supabaseUrl, entry);
    jwk = find(entry.keys);
  }
  if (!jwk) return null;
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
};

export type AuthConfig = { secret: string; supabaseUrl?: string };

/** Geçerli jetonda kullanıcı, değilse null. */
export const verifyJwt = async (token: string, cfg: AuthConfig): Promise<User | null> => {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(fromB64u(parts[0])));
    const data = enc.encode(`${parts[0]}.${parts[1]}`);
    let ok = false;
    if (header.alg === 'HS256' && cfg.secret) {
      ok = await crypto.subtle.verify('HMAC', await hmacKey(cfg.secret, 'verify'), fromB64u(parts[2]), data);
    } else if (header.alg === 'ES256' && cfg.supabaseUrl) {
      const key = await jwksKey(cfg.supabaseUrl, header.kid);
      ok = !!key && (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64u(parts[2]), data));
    }
    if (!ok) return null;
    const c = JSON.parse(new TextDecoder().decode(fromB64u(parts[1])));
    if (typeof c.sub !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(c.sub)) return null;
    if (typeof c.exp !== 'number' || c.exp < Date.now() / 1000) return null;
    // Supabase jetonu yalnız bu projeden ve oturum açmış kullanıcı için geçerli.
    if (header.alg === 'ES256' && (c.iss !== `${cfg.supabaseUrl}/auth/v1` || c.aud !== 'authenticated')) return null;
    const meta = (c.user_metadata ?? {}) as Record<string, unknown>;
    const email = typeof c.email === 'string' ? c.email : null;
    const name = [c.name, meta.full_name, email].find((v) => typeof v === 'string' && v) as string | undefined;
    return { id: c.sub, name: (name ?? 'Member').slice(0, 80), email, avatarUrl: typeof meta.avatar_url === 'string' ? meta.avatar_url : undefined };
  } catch {
    return null;
  }
};

/** İstekten kullanıcı: başlık ya da WebSocket alt protokolü (`bearer.<jwt>`). */
export const userFromRequest = async (req: Request, cfg: AuthConfig): Promise<User | null> => {
  const auth = req.headers.get('Authorization');
  let token = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) {
    const sub = req.headers.get('Sec-WebSocket-Protocol')?.split(',').map((p) => p.trim()).find((p) => p.startsWith('bearer.'));
    token = sub ? sub.slice(7) : null;
  }
  return token ? verifyJwt(token, cfg) : null;
};
