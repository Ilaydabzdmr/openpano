// Kimlik: Authorization: Bearer <JWT> (HS256). Yerelde jetonu /api/dev/login üretir; canlıda Supabase Auth
// aynı biçimde (sub, email, user_metadata) jeton verir. İmza `JWT_SECRET` ile doğrulanır.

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

/** Geçerli jetonda kullanıcı, değilse null. */
export const verifyJwt = async (token: string, secret: string): Promise<User | null> => {
  const parts = token.split('.');
  if (parts.length !== 3 || !secret) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(fromB64u(parts[0])));
    if (header.alg !== 'HS256') return null;
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), fromB64u(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const c = JSON.parse(new TextDecoder().decode(fromB64u(parts[1])));
    if (typeof c.sub !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(c.sub)) return null;
    if (typeof c.exp !== 'number' || c.exp < Date.now() / 1000) return null;
    const meta = (c.user_metadata ?? {}) as Record<string, unknown>;
    const email = typeof c.email === 'string' ? c.email : null;
    const name = [c.name, meta.full_name, email].find((v) => typeof v === 'string' && v) as string | undefined;
    return { id: c.sub, name: (name ?? 'Üye').slice(0, 80), email, avatarUrl: typeof meta.avatar_url === 'string' ? meta.avatar_url : undefined };
  } catch {
    return null;
  }
};

/** İstekten kullanıcı: başlık ya da WebSocket alt protokolü (`bearer.<jwt>`). */
export const userFromRequest = async (req: Request, secret: string): Promise<User | null> => {
  const auth = req.headers.get('Authorization');
  let token = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) {
    const sub = req.headers.get('Sec-WebSocket-Protocol')?.split(',').map((p) => p.trim()).find((p) => p.startsWith('bearer.'));
    token = sub ? sub.slice(7) : null;
  }
  return token ? verifyJwt(token, secret) : null;
};
