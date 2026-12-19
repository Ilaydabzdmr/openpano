// İletişim formu: doğrulama ve uç mantığı. Saklama InboxDO'da (worker/inbox.ts); burası Workers'a bağımlı
// olmadığı için birim testle sınanır.

export const SUBJECTS = ['genel', 'silme', 'hata'] as const;
export type Subject = (typeof SUBJECTS)[number];

export const MAX_NAME = 80;
export const MAX_EMAIL = 200;
export const MAX_MESSAGE = 2000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type Contact = { name: string; email: string; subject: Subject; message: string };
export type ContactRow = Contact & { id: number; at: number; userId: string | null; read: boolean };

export type Parsed = { kind: 'ok'; contact: Contact } | { kind: 'spam' } | { kind: 'bad'; reason: string };

/** Form gövdesini doğrular. `website` gizli honeypot alanıdır: insan doldurmaz, doluysa sessizce atılır. */
export const parseContact = (body: Record<string, unknown> | null): Parsed => {
  if (!body) return { kind: 'bad', reason: 'bad body' };
  if (typeof body.website === 'string' && body.website !== '') return { kind: 'spam' };
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const subject = body.subject;
  if (name.length > MAX_NAME) return { kind: 'bad', reason: 'name too long' };
  if (!email || email.length > MAX_EMAIL || !EMAIL.test(email)) return { kind: 'bad', reason: 'bad email' };
  if (!SUBJECTS.includes(subject as Subject)) return { kind: 'bad', reason: 'bad subject' };
  if (!message) return { kind: 'bad', reason: 'message required' };
  if (message.length > MAX_MESSAGE) return { kind: 'bad', reason: 'message too long' };
  return { kind: 'ok', contact: { name, email, subject: subject as Subject, message } };
};

/** Gelen kutusu yalnız sahibe açık: JWT'deki e-posta, secret'taki sahip e-postasıyla (büyük/küçük harf duyarsız) eşleşmeli. */
export const isOwner = (userEmail: string | null | undefined, ownerEmail: string | undefined): boolean =>
  !!ownerEmail && !!userEmail && userEmail.trim().toLowerCase() === ownerEmail.trim().toLowerCase();

/** InboxDO'nun dışa açtığı yüzey (testte sahte ile değiştirilir). */
export interface Inbox {
  add(c: Contact, userId: string | null): Promise<number | null>;
  list(): Promise<ContactRow[]>;
  markRead(id: number, read: boolean): Promise<boolean>;
  remove(id: number): Promise<boolean>;
}

export type ContactEnv = { OWNER_EMAIL?: string };
type Who = { id: string; email: string | null } | null;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * POST /api/contact (girişsiz; giriş varsa kimlik kaydedilir) ve sahibe özel GET/PATCH/DELETE.
 * `rate` aşımda 429 yanıtı döndürür (yalnız POST için çağrılır).
 */
export const handleContact = async (req: Request, env: ContactEnv, inbox: Inbox, who: Who, rate: () => Promise<Response | null>): Promise<Response> => {
  const id = /^\/api\/contact\/(\d{1,12})$/.exec(new URL(req.url).pathname)?.[1];
  if (req.method === 'POST' && !id) {
    const over = await rate();
    if (over) return over;
    let body: Record<string, unknown> | null = null;
    try {
      const v = await req.json();
      body = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    const p = parseContact(body);
    if (p.kind === 'spam') return json({ ok: true });
    if (p.kind === 'bad') return json({ error: p.reason }, 400);
    const saved = await inbox.add(p.contact, who?.id ?? null);
    return saved === null ? json({ error: 'inbox full' }, 503) : json({ ok: true });
  }
  // Buradan sonrası yalnız sahibe. Secret tanımlı değilse uçlar yok sayılır.
  if (!env.OWNER_EMAIL) return json({ error: 'not found' }, 404);
  if (!who) return json({ error: 'sign in required' }, 401);
  if (!isOwner(who.email, env.OWNER_EMAIL)) return json({ error: 'forbidden' }, 403);
  if (req.method === 'GET' && !id) return json(await inbox.list());
  if (req.method === 'PATCH' && id) {
    const v = (await req.json().catch(() => null)) as { read?: unknown } | null;
    if (typeof v?.read !== 'boolean') return json({ error: 'bad body' }, 400);
    return (await inbox.markRead(Number(id), v.read)) ? json({ ok: true }) : json({ error: 'not found' }, 404);
  }
  if (req.method === 'DELETE' && id) return (await inbox.remove(Number(id))) ? json({ ok: true }) : json({ error: 'not found' }, 404);
  return json({ error: 'method not allowed' }, 405);
};
